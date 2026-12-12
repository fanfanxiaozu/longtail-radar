import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PROFILES,
  DEFAULT_WEIGHTS,
  unpackPoolFeed,
  dedupePoolRows,
  extractSecurityInfo,
  analyzeSmartMoney,
  summarizeHoldersChart,
  scoreAssetV2,
  evaluateGates,
  isMajorOrStable,
  numeric,
} from "./lib/scoring.mjs";
import { simulateRoundTrip, simulateSellExit, probeLiquidityLadder } from "./lib/jupiter.mjs";
import { getRugCheckSummary } from "./lib/rugcheck.mjs";
import { CohortAuditor } from "./lib/audit.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(ROOT, "site");
const LIB_DIR = path.join(ROOT, "lib");

const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "").trim();
    }
  }
}

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || "127.0.0.1";
const API_KEY = process.env.COINGECKO_API_KEY || "";
const API_ROOT = "https://pro-api.coingecko.com/api/v3";
const ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), "longtail-radar-data")
  : path.join(ROOT, ".data");
const auditor = new CohortAuditor({
  cohortFile: path.join(DATA_DIR, "cohort.json"),
  baselineFile: path.join(SITE, "data", "audit-baseline.json"),
});

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
};

const cgCache = new Map();
const rateBuckets = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip) || { resetAt: now + 60_000, count: 0 };
  if (now > bucket.resetAt) {
    bucket.resetAt = now + 60_000;
    bucket.count = 0;
  }
  bucket.count++;
  rateBuckets.set(ip, bucket);
  if (rateBuckets.size > 2000) rateBuckets.clear();
  return bucket.count > 180;
}

function ttlForPath(pathname) {
  if (/\/(new_pools|trending_pools|megafilter)/.test(pathname)) return 30_000;
  if (/\/token_price\//.test(pathname)) return 30_000;
  if (/\/wallets\//.test(pathname)) return 120_000;
  if (/\/(info|top_holders|holders_chart|top_traders|ohlcv|tokens\/multi)/.test(pathname)) return 5 * 60_000;
  if (/^\/rwas\//.test(pathname) || /^\/coins\//.test(pathname)) return 5 * 60_000;
  return 60_000;
}

function allowedCgPath(pathname) {
  if (pathname === "/onchain/pools/megafilter") return true;
  if (pathname === "/onchain/networks/new_pools") return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/(new_pools|trending_pools)$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/pools\/[A-Za-z0-9_-]+$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/pools\/[A-Za-z0-9_-]+\/ohlcv\/hour$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/tokens\/[A-Za-z0-9_-]+\/(info|top_holders|holders_chart|top_traders|pools)$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/tokens\/multi\/[A-Za-z0-9_,.-]+$/.test(pathname)) return true;
  if (/^\/onchain\/simple\/networks\/[A-Za-z0-9_-]+\/token_price\/[A-Za-z0-9_,.-]+$/.test(pathname)) return true;
  if (/^\/onchain\/wallets\/[A-Za-z0-9_-]+\/(pnl|balances)$/.test(pathname)) return true;
  if (pathname === "/rwas/list" || /^\/rwas\/[A-Za-z0-9_-]+$/.test(pathname)) return true;
  if (pathname === "/rwas/issuers/list" || /^\/rwas\/issuers\/[A-Za-z0-9_-]+$/.test(pathname)) return true;
  if (pathname === "/coins/categories/list" || pathname === "/coins/markets" || pathname === "/search/trending") return true;
  return false;
}

function safeParams(searchParams) {
  const out = new URLSearchParams();
  for (const [key, value] of searchParams) {
    if (!/^[a-zA-Z0-9_]+$/.test(key) || String(value).length > 800 || /[<>\\]/.test(String(value))) continue;
    out.append(key, String(value));
  }
  return out.toString();
}

async function cgFetch(pathname, params = {}, callLog = null) {
  if (!allowedCgPath(pathname)) throw new Error(`Disallowed endpoint: ${pathname}`);
  if (!API_KEY) throw new Error("COINGECKO_API_KEY not configured");

  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== "") usp.set(k, String(v));
  }
  const qs = usp.toString();
  const fullPath = pathname + (qs ? `?${qs}` : "");
  const target = API_ROOT + fullPath;
  const cached = cgCache.get(target);
  const t0 = Date.now();

  if (cached && cached.until > t0) {
    if (callLog) callLog.push({ provider: "CoinGecko", path: fullPath, status: 200, cached: true, ms: 0 });
    return JSON.parse(cached.body);
  }

  const res = await fetch(target, {
    headers: { accept: "application/json", "x-cg-pro-api-key": API_KEY },
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.text();
  const ms = Date.now() - t0;
  if (callLog) callLog.push({ provider: "CoinGecko", path: fullPath, status: res.status, cached: false, ms });

  if (!res.ok) {
    throw new Error(`CoinGecko ${res.status}: ${body.slice(0, 140)}`);
  }
  const ttl = ttlForPath(pathname);
  cgCache.set(target, { body, until: Date.now() + ttl });
  if (cgCache.size > 800) {
    const firstKey = cgCache.keys().next().value;
    cgCache.delete(firstKey);
  }
  return JSON.parse(body);
}

function jsonResponse(res, status, data) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(data));
}

async function readBody(req, maxBytes = 256_000) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return req.body ? JSON.parse(req.body) : {};
    if (Buffer.isBuffer(req.body)) return req.body.length ? JSON.parse(req.body.toString("utf8")) : {};
  }
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBytes) throw new Error("Payload too large");
  }
  return raw ? JSON.parse(raw) : {};
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const oHost = new URL(origin).host;
    const forwardedHost = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim();
    if ((req.headers.host && oHost === req.headers.host) || (forwardedHost && oHost === forwardedHost)) return true;
  } catch {
    return false;
  }
  return false;
}

async function mapConcurrent(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = idx++;
      out[cur] = await fn(items[cur], cur);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------------------------------------------------------------------------
// Composite Handlers
// ---------------------------------------------------------------------------

async function handleDiscover(url) {
  const profileId = url.searchParams.get("profile") || "early";
  const profile = PROFILES[profileId] || PROFILES.early;
  const networksParam = url.searchParams.get("networks") || "solana";
  const includeMajors = url.searchParams.get("includeMajors") === "1";
  const tradeSize = Number(url.searchParams.get("tradeSize") || 2000);
  const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);

  const minLiq = Number(url.searchParams.get("minLiquidity") || profile.minLiquidity);
  const minVol = Number(url.searchParams.get("minVolume") || profile.minVolume);
  const minTx = Number(url.searchParams.get("minTx") || profile.minTx);
  const maxAgeRaw = url.searchParams.get("maxAge");
  const maxAge = maxAgeRaw === "any" ? null : maxAgeRaw != null ? Number(maxAgeRaw) : profile.maxAge;

  const netList = networksParam.split(",").map((s) => s.trim()).filter(Boolean);
  const singleNet = netList.length === 1 ? netList[0] : null;

  const callLog = [];
  const common = { networks: networksParam, include: "base_token,dex,network", page: 1 };
  const feeds = [
    {
      name: "new pools",
      path: singleNet ? `/onchain/networks/${singleNet}/new_pools` : "/onchain/networks/new_pools",
      params: { include: common.include, page: 1 },
    },
    {
      name: "trending",
      path: singleNet ? `/onchain/networks/${singleNet}/trending_pools` : "/onchain/networks/solana/trending_pools",
      params: { include: common.include, page: 1 },
    },
    {
      name: "strategy",
      path: "/onchain/pools/megafilter",
      params: {
        ...common,
        reserve_in_usd_min: minLiq,
        h24_volume_usd_min: minVol,
        tx_count_min: minTx,
        ...(maxAge != null ? { pool_created_hour_max: maxAge } : {}),
        ...(singleNet === "solana" ? { checks: "good_gt_score" } : {}),
        sort: profile.sort,
      },
    },
    {
      name: "liquidity",
      path: "/onchain/pools/megafilter",
      params: {
        ...common,
        reserve_in_usd_min: Math.max(minLiq, 50000),
        h24_volume_usd_min: Math.max(minVol, 10000),
        tx_count_min: Math.max(minTx, 50),
        sort: "h24_volume_usd_desc",
      },
    },
  ];

  const results = await Promise.allSettled(feeds.map((f) => cgFetch(f.path, f.params, callLog)));
  const okCount = results.filter((r) => r.status === "fulfilled").length;
  if (!okCount) {
    throw new Error(results.map((r) => r.reason?.message).filter(Boolean).join("; ") || "All discovery feeds failed");
  }

  const netSet = new Set(netList);
  const rawRows = dedupePoolRows(
    feeds.flatMap((f, i) => (results[i].status === "fulfilled" ? unpackPoolFeed(results[i].value, f.name) : []))
  ).filter((r) => !netSet.size || netSet.has(r.network));

  const cleaned = includeMajors ? rawRows : rawRows.filter((r) => !r.isMajor);
  const scored = cleaned.map((r) =>
    scoreAssetV2(r, {}, profile.weights || DEFAULT_WEIGHTS, { maxSlippagePct: maxSlippage })
  );

  // Persist into survivorship-free cohort store asynchronously
  auditor.ingest(scored).catch(() => {});

  return {
    live: true,
    asOf: new Date().toISOString(),
    profile: profile.id,
    networks: networksParam,
    tradeSize,
    maxSlippage,
    feedsSucceeded: okCount,
    feedsTotal: feeds.length,
    majorsFilteredCount: rawRows.length - cleaned.length,
    assets: scored,
    apiCalls: callLog,
  };
}

function extractOhlcvCloses(ohlcvResp) {
  const list = ohlcvResp?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list) || !list.length) return null;
  const closes = list
    .map((c) => ({ ts: Number(c[0]), close: Number(c[4]) }))
    .filter((c) => Number.isFinite(c.ts) && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.ts - b.ts)
    .map((c) => c.close);
  return closes.length >= 4 ? closes : null;
}

async function handleDeepScan(body) {
  const items = Array.isArray(body?.items) ? body.items.slice(0, 8) : [];
  if (!items.length) throw new Error("No candidate items provided for deep scan");
  const tradeSize = Math.max(100, Number(body?.tradeSize || 2000));
  const maxSlippage = Number(body?.maxSlippage || 3);
  const weights = body?.weights || DEFAULT_WEIGHTS;
  const callLog = [];

  const enriched = await mapConcurrent(items, 3, async (item) => {
    const network = item.network || "solana";
    const mint = item.address || item.mint;
    const pool = item.pool || "";
    if (!mint) return item;

    const [infoRes, holdersRes, ohlcvRes, rcRes, jupRes] = await Promise.allSettled([
      cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/info`, {}, callLog),
      cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/top_holders`, { holders: 20 }, callLog),
      pool
        ? cgFetch(`/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/hour`, { aggregate: 1, limit: 24, currency: "usd" }, callLog)
        : Promise.resolve(null),
      network === "solana" ? getRugCheckSummary(mint) : Promise.resolve({ available: false }),
      network === "solana" ? simulateRoundTrip(mint, tradeSize) : Promise.resolve({ probed: false }),
    ]);

    const infoVal = infoRes.status === "fulfilled" ? infoRes.value : null;
    const holdersVal = holdersRes.status === "fulfilled" ? holdersRes.value : null;
    const ohlcvCloses = ohlcvRes.status === "fulfilled" ? extractOhlcvCloses(ohlcvRes.value) : null;
    const rcVal = rcRes.status === "fulfilled" ? rcRes.value : { available: false };
    const jupVal = jupRes.status === "fulfilled" ? jupRes.value : { probed: false };

    if (network === "solana") {
      callLog.push({
        provider: "RugCheck",
        path: `/v1/tokens/${mint}/report/summary`,
        status: rcVal.available ? 200 : "ERR",
        cached: Boolean(rcVal.cached),
        ms: 0,
      });
      callLog.push({
        provider: "Jupiter",
        path: `/swap/v1/quote (RT $${tradeSize})`,
        status: jupVal.buyable ? 200 : "ERR",
        cached: Boolean(jupVal.cached),
        ms: 0,
      });
    }

    const security = extractSecurityInfo(infoVal, holdersVal, pool);
    return scoreAssetV2(
      { ...item, ...(ohlcvCloses ? { ohlcvCloses } : {}) },
      { security, rugcheck: rcVal, jupiter: jupVal },
      weights,
      { maxSlippagePct: maxSlippage }
    );
  });

  auditor.ingest(enriched).catch(() => {});

  return {
    asOf: new Date().toISOString(),
    tradeSize,
    maxSlippage,
    items: enriched,
    apiCalls: callLog,
  };
}

async function handleSparklines(body) {
  const items = Array.isArray(body?.items) ? body.items.slice(0, 12) : [];
  if (!items.length) return { sparklines: {}, apiCalls: [] };
  const callLog = [];
  const sparklines = {};
  await mapConcurrent(items, 4, async (item) => {
    const net = item.network || "solana";
    const pool = item.pool || "";
    if (!item.id || !pool) return;
    try {
      const resp = await cgFetch(
        `/onchain/networks/${encodeURIComponent(net)}/pools/${encodeURIComponent(pool)}/ohlcv/hour`,
        { aggregate: 1, limit: 24, currency: "usd" },
        callLog
      );
      const closes = extractOhlcvCloses(resp);
      if (closes) sparklines[item.id] = closes;
    } catch {
      // Fall back silently to multi-horizon anchors
    }
  });
  return { sparklines, apiCalls: callLog };
}

async function handleTearsheet(network, mint, url) {
  const pool = url.searchParams.get("pool") || "";
  const tradeSize = Math.max(100, Number(url.searchParams.get("tradeSize") || 2000));
  const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);
  const callLog = [];

  const [infoRes, holdersRes, chartHoldersRes, tradersRes, poolRes, ohlcvRes, priceRes, rcRes, jupLadderRes] =
    await Promise.allSettled([
      cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/info`, {}, callLog),
      cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/top_holders`, { holders: 20 }, callLog),
      cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/holders_chart`, { days: 7 }, callLog),
      cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/top_traders`, { traders: 20, sort: "realized_pnl_usd_desc" }, callLog),
      pool
        ? cgFetch(`/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}`, { include: "base_token,dex,network" }, callLog)
        : Promise.resolve(null),
      pool
        ? cgFetch(`/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/hour`, { aggregate: 1, limit: 48, currency: "usd" }, callLog)
        : Promise.resolve(null),
      cgFetch(`/onchain/simple/networks/${encodeURIComponent(network)}/token_price/${encodeURIComponent(mint)}`, {}, callLog),
      network === "solana" ? getRugCheckSummary(mint) : Promise.resolve({ available: false }),
      network === "solana" ? probeLiquidityLadder(mint, tradeSize, maxSlippage) : Promise.resolve(null),
    ]);

  const info = infoRes.status === "fulfilled" ? infoRes.value : null;
  const holders = holdersRes.status === "fulfilled" ? holdersRes.value : null;
  const holdersChartRaw = chartHoldersRes.status === "fulfilled" ? chartHoldersRes.value : null;
  const traders = tradersRes.status === "fulfilled" ? tradersRes.value : null;
  const poolRaw = poolRes.status === "fulfilled" ? poolRes.value : null;
  const ohlcvRaw = ohlcvRes.status === "fulfilled" ? ohlcvRes.value : null;
  const priceRaw = priceRes.status === "fulfilled" ? priceRes.value : null;
  const rugcheck = rcRes.status === "fulfilled" ? rcRes.value : { available: false };
  const jupLadder = jupLadderRes.status === "fulfilled" ? jupLadderRes.value : null;

  if (network === "solana") {
    callLog.push({
      provider: "RugCheck",
      path: `/v1/tokens/${mint}/report/summary`,
      status: rugcheck.available ? 200 : "ERR",
      cached: Boolean(rugcheck.cached),
      ms: 0,
    });
    if (jupLadder) {
      callLog.push({
        provider: "Jupiter",
        path: `/swap/v1/quote (4-tier ladder up to $10K)`,
        status: jupLadder.targetQuote?.buyable ? 200 : "ERR",
        cached: false,
        ms: 0,
      });
    }
  }

  const security = extractSecurityInfo(info, holders, pool);
  const isRwa = Boolean(security.gtCategories?.includes("tokenized-stocks"));
  const holdersSummary = summarizeHoldersChart(holdersChartRaw);

  // Pull up to 3 top non-bot profitable trader wallet PnLs
  const baseSmart = analyzeSmartMoney(traders, holders, {}, mint, isRwa);
  const walletPnls = {};
  if (baseSmart.wallets.length && network === "solana") {
    await Promise.all(
      baseSmart.wallets.slice(0, 3).map(async (w) => {
        try {
          walletPnls[w.address] = await cgFetch(
            `/onchain/wallets/${encodeURIComponent(w.address)}/pnl`,
            { networks: network, sort: "total_buy_usd_desc", per_page: 50 },
            callLog
          );
        } catch {
          // Ignore single wallet failure
        }
      })
    );
  }
  const smartMoney = analyzeSmartMoney(traders, holders, walletPnls, mint, isRwa);

  const cgTokenPriceUsd = numeric(priceRaw?.data?.attributes?.token_prices?.[mint.toLowerCase()] ?? priceRaw?.data?.attributes?.token_prices?.[mint]);
  const ohlcvList = (ohlcvRaw?.data?.attributes?.ohlcv_list || [])
    .map((c) => ({ ts: Number(c[0]) * 1000, open: Number(c[1]), high: Number(c[2]), low: Number(c[3]), close: Number(c[4]), vol: Number(c[5] || 0) }))
    .filter((c) => Number.isFinite(c.ts) && c.close > 0)
    .sort((a, b) => a.ts - b.ts);

  // Compute live Jupiter execution price vs CoinGecko price divergence if decimals available
  let jupExecSpreadPct = null;
  const dec = numeric(info?.data?.attributes?.decimals);
  if (cgTokenPriceUsd > 0 && dec != null && jupLadder?.targetQuote?.buyable && jupLadder.targetQuote.outTokenAmount) {
    const outTokens = Number(jupLadder.targetQuote.outTokenAmount) / 10 ** dec;
    if (outTokens > 0) {
      const execBuyPrice = jupLadder.targetQuote.usdAmount / outTokens;
      jupExecSpreadPct = Math.round(((execBuyPrice - cgTokenPriceUsd) / cgTokenPriceUsd) * 10000) / 100;
    }
  }

  const unpackedPool = poolRaw?.data
    ? unpackPoolFeed({ data: [poolRaw.data], included: poolRaw.included || [] }, "pool")[0] || null
    : null;
  const infoAttr = info?.data?.attributes || {};
  const asset = unpackedPool || {
    id: `${network}:${mint}`,
    network,
    address: mint,
    pool: pool || "",
    poolName: infoAttr.symbol ? `${infoAttr.symbol} / ?` : mint.slice(0, 6),
    name: infoAttr.name || infoAttr.symbol || "Token",
    symbol: infoAttr.symbol || "TOKEN",
    dex: "Solana DEX",
    priceUsd: cgTokenPriceUsd,
    liquidity: numeric(infoAttr.total_reserve_in_usd),
    volume24h: numeric(infoAttr.volume_usd?.h24),
    fdv: numeric(infoAttr.fdv_usd),
    marketCap: numeric(infoAttr.market_cap_usd),
    liqToFdv: null,
    turnover: null,
    txPerTrader1h: null,
    ageHours: null,
    gtScore: security.gtScore,
    isMajor: isMajorOrStable(infoAttr.symbol, mint),
  };

  return {
    network,
    mint,
    pool,
    asset,
    cgTokenPriceUsd,
    jupExecSpreadPct,
    security,
    rugcheck,
    jupiterLadder: jupLadder,
    holdersSummary,
    ohlcv: ohlcvList,
    smartMoney,
    apiCalls: callLog,
  };
}

function toRawUnitsString(balance, decimals = 9) {
  const num = Number(balance);
  if (!Number.isFinite(num) || num <= 0) return "0";
  const dec = Math.max(0, Math.min(18, Math.floor(Number(decimals) || 0)));
  const [mant, expStr] = num.toExponential(12).split("e");
  const digits = mant.replace(".", "");
  const shift = Number(expStr) - 12 + dec;
  if (shift >= 0) {
    return (BigInt(digits) * 10n ** BigInt(shift)).toString();
  }
  const cut = digits.length + shift;
  if (cut <= 0) return "0";
  return BigInt(digits.slice(0, cut)).toString();
}

async function handleWalletXray(address, url) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    throw new Error("Invalid Solana wallet address (expected base58 public key)");
  }
  const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);
  const callLog = [];

  const [balRes, pnlRes] = await Promise.all([
    cgFetch(`/onchain/wallets/${encodeURIComponent(address)}/balances`, { networks: "solana" }, callLog),
    cgFetch(`/onchain/wallets/${encodeURIComponent(address)}/pnl`, { networks: "solana", sort: "total_buy_usd_desc", per_page: 50 }, callLog).catch(() => null),
  ]);

  const attr = balRes?.data?.attributes || {};
  const rawBalances = attr.balances || [];
  const pnlAttr = pnlRes?.data?.attributes || {};
  const pnlByMint = new Map((pnlAttr.token_stats || []).map((s) => [s.address, s]));

  const holdings = rawBalances.map((b) => {
    const isNative = b.token_type === "native";
    const mint = isNative ? "So11111111111111111111111111111111111111112" : b.address;
    const pnl = pnlByMint.get(mint) || null;
    const balance = numeric(b.balance) || 0;
    const decimals = numeric(b.decimals) ?? 9;
    const valueUsd = numeric(b.value_usd);
    const priceUsd = numeric(b.price_usd);
    const reserveUsd = numeric(b.total_reserve_in_usd);
    return {
      mint,
      isNative,
      symbol: b.symbol || "?",
      name: b.name || b.symbol || "Unknown",
      decimals,
      balance,
      priceUsd,
      valueUsd,
      unpricedSpam: !isNative && valueUsd === null,
      change24h: numeric(b.h24_price_change_percentage),
      reserveUsd,
      isMajor: isNative || isMajorOrStable(b.symbol, mint),
      realizedPnlUsd: pnl ? numeric(pnl.realized_pnl_usd) : null,
      unrealizedPnlUsd: pnl ? numeric(pnl.unrealized_pnl_usd) : null,
      image: null,
      rugcheck: null,
      exitQuote: null,
      gateVerdict: isNative || isMajorOrStable(b.symbol, mint) ? "PASS" : "UNCHECKED",
      gateFlags: [],
    };
  });

  // Fetch multi-token metadata (logos + categories) for up to 30 holdings
  const mintsToFetch = [...new Set(holdings.map((h) => h.mint).filter(Boolean))].slice(0, 30);
  if (mintsToFetch.length) {
    try {
      const multi = await cgFetch(
        `/onchain/networks/solana/tokens/multi/${mintsToFetch.join(",")}`,
        {},
        callLog
      );
      const byAddr = new Map((multi?.data || []).map((t) => [t.attributes?.address, t.attributes || {}]));
      for (const h of holdings) {
        const meta = byAddr.get(h.mint);
        const img = meta?.image_url || meta?.image || null;
        if (img && !/missing\.png/i.test(img)) h.image = img;
      }
    } catch {
      // Metadata optional
    }
  }

  // Deep check top 8 non-major priced holdings (RugCheck + Jupiter actual sell-side exit simulation)
  const riskCandidates = holdings
    .filter((h) => !h.isMajor && !h.unpricedSpam && (h.valueUsd || 0) >= 1)
    .sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0))
    .slice(0, 8);

  await mapConcurrent(riskCandidates, 3, async (h) => {
    const rawUnitsStr = toRawUnitsString(h.balance, h.decimals);
    const [rc, sell, info] = await Promise.all([
      getRugCheckSummary(h.mint),
      rawUnitsStr !== "0" ? simulateSellExit(h.mint, rawUnitsStr) : Promise.resolve({ sellable: false }),
      cgFetch(`/onchain/networks/solana/tokens/${encodeURIComponent(h.mint)}/info`, {}, callLog).catch(() => null),
    ]);
    h.rugcheck = rc;
    h.exitQuote = sell;
    const sec = extractSecurityInfo(info, null, "");
    const gateEval = evaluateGates(
      {
        liquidity: h.reserveUsd,
        fdv: null,
        liqToFdv: null,
        txPerTrader1h: null,
        turnover: null,
        ageHours: null,
      },
      {
        security: sec,
        rugcheck: rc,
        jupiter: sell.sellable
          ? {
              probed: true,
              usdAmount: h.valueUsd,
              buyable: true,
              sellable: true,
              roundTripLossPct: sell.priceImpactPct || 0,
              hiddenTaxPct: 0,
            }
          : { probed: true, buyable: true, sellable: false, error: sell.error },
      },
      { maxSlippagePct: maxSlippage }
    );
    h.gateVerdict = gateEval.verdict;
    h.gateFlags = [...gateEval.blockedReasons, ...gateEval.warnings];
    if (sell.depthExceeded && h.gateVerdict === "BLOCKED" && gateEval.blockedReasons.every((r) => r.startsWith("G6:"))) {
      h.gateVerdict = "CAUTION";
      h.gateFlags = ["Position exceeds single-tx DEX depth (split/TWAP exit needed)", ...gateEval.warnings];
    }
  });

  const priced = holdings.filter((h) => h.valueUsd != null);
  const totalValueUsd = numeric(attr.total_value_usd) ?? priced.reduce((s, h) => s + (h.valueUsd || 0), 0);
  const highRiskHoldings = riskCandidates.filter((h) => h.gateVerdict === "BLOCKED");
  const highRiskExposureUsd = highRiskHoldings.reduce((s, h) => s + (h.valueUsd || 0), 0);

  let totalExitValueUsd = 0;
  let totalCheckedValueUsd = 0;
  let oversizedPositionsCount = 0;
  for (const h of riskCandidates) {
    if (h.valueUsd > 0 && h.exitQuote?.sellable) {
      totalCheckedValueUsd += h.valueUsd;
      totalExitValueUsd += Math.min(h.valueUsd, h.exitQuote.outUsd || 0);
    } else if (h.exitQuote?.depthExceeded) {
      oversizedPositionsCount++;
    }
  }
  const estLiquidationCostUsd = Math.max(0, totalCheckedValueUsd - totalExitValueUsd);

  return {
    address,
    totalValueUsd: Math.round(totalValueUsd * 100) / 100,
    totalHoldings: holdings.length,
    unpricedSpamCount: holdings.filter((h) => h.unpricedSpam).length,
    highRiskCount: highRiskHoldings.length,
    highRiskExposureUsd: Math.round(highRiskExposureUsd * 100) / 100,
    oversizedPositionsCount,
    checkedLongTailUsd: Math.round(totalCheckedValueUsd * 100) / 100,
    estLiquidationCostUsd: Math.round(estLiquidationCostUsd * 100) / 100,
    totalRealizedPnlUsd: numeric(pnlAttr.total_realized_pnl_usd),
    totalUnrealizedPnlUsd: numeric(pnlAttr.total_unrealized_pnl_usd),
    holdings,
    apiCalls: callLog,
  };
}

const SOLANA_RWA_IDS = [
  "nvidia",
  "tesla",
  "apple",
  "circle-internet-group",
  "spdr-s-p-500-etf-trust",
  "invesco-qqq-etf",
  "gold",
  "microsoft",
  "amazon",
];

async function handleRwaSolana(url) {
  const tradeSize = Math.max(500, Number(url.searchParams.get("tradeSize") || 5000));
  const callLog = [];

  const rwaResponses = await mapConcurrent(SOLANA_RWA_IDS, 4, async (id) => {
    try {
      return await cgFetch(`/rwas/${id}`, { tokens: "true", tokenized_market_data: "true" }, callLog);
    } catch {
      return null;
    }
  });

  const solTokens = [];
  for (const rwa of rwaResponses.filter(Boolean)) {
    const refPrice = numeric(rwa.tokenized_market_data?.current_price);
    for (const tok of rwa.tokens || []) {
      const mint = tok.platforms?.solana;
      if (!mint) continue;
      solTokens.push({
        rwaId: rwa.id,
        rwaName: rwa.name,
        rwaSymbol: (rwa.symbol || "").toUpperCase(),
        assetType: rwa.asset_type || "stock",
        refPriceUsd: refPrice,
        refChange24h: numeric(rwa.tokenized_market_data?.price_change_percentage_24h),
        tokenId: tok.id,
        tokenName: tok.name,
        tokenSymbol: (tok.symbol || "").toUpperCase(),
        mint,
      });
    }
  }

  const uniqueMints = [...new Set(solTokens.map((t) => t.mint))].slice(0, 30);
  const poolByMint = new Map();
  if (uniqueMints.length) {
    const multi = await cgFetch(
      `/onchain/networks/solana/tokens/multi/${uniqueMints.join(",")}`,
      { include: "top_pools" },
      callLog
    );
    const incPools = new Map((multi?.included || []).map((p) => [p.id, p]));
    for (const row of multi?.data || []) {
      const a = row.attributes || {};
      const topPoolId = row.relationships?.top_pools?.data?.[0]?.id;
      const topPool = topPoolId ? incPools.get(topPoolId) : null;
      const pa = topPool?.attributes || {};
      const img = a.image_url && !/missing\.png/i.test(a.image_url) ? a.image_url : null;
      poolByMint.set(a.address, {
        image: img,
        poolAddress: pa.address || null,
        poolName: pa.name || null,
        dex: topPool?.relationships?.dex?.data?.id || null,
        poolPriceUsd: numeric(pa.base_token_price_usd ?? a.price_usd),
        liquidityUsd: numeric(pa.reserve_in_usd),
        volume24hUsd: numeric(pa.volume_usd?.h24),
        change24h: numeric(pa.price_change_percentage?.h24),
      });
    }
  }

  const merged = solTokens
    .map((t) => {
      const p = poolByMint.get(t.mint) || {};
      const spreadPct =
        p.poolPriceUsd > 0 && t.refPriceUsd > 0
          ? Math.round(((p.poolPriceUsd - t.refPriceUsd) / t.refPriceUsd) * 10000) / 100
          : null;
      return { ...t, ...p, spreadPct, jupiterQuote: null };
    })
    .filter((t) => (t.liquidityUsd || 0) > 1000)
    .sort((a, b) => (b.volume24hUsd || 0) - (a.volume24hUsd || 0));

  // Probe Jupiter round-trip slippage on top 8 liquid Solana RWA tokens
  await mapConcurrent(merged.slice(0, 8), 3, async (row) => {
    row.jupiterQuote = await simulateRoundTrip(row.mint, tradeSize);
  });

  return {
    asOf: new Date().toISOString(),
    tradeSize,
    assets: merged,
    apiCalls: callLog,
  };
}

// ---------------------------------------------------------------------------
// Static & Raw Proxy
// ---------------------------------------------------------------------------

async function sendStatic(res, pathname) {
  const cleanPath = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  let target;
  if (cleanPath.startsWith("/lib/")) {
    target = path.join(ROOT, cleanPath);
    if (!target.startsWith(LIB_DIR + path.sep)) {
      res.writeHead(404).end("Not found");
      return;
    }
  } else {
    target = path.join(SITE, cleanPath);
    if (!target.startsWith(SITE + path.sep)) {
      res.writeHead(404).end("Not found");
      return;
    }
  }
  try {
    let file = target;
    if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
    const ext = path.extname(file);
    res.writeHead(200, {
      "content-type": TYPES[ext] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
  }
}

async function handleRawCgProxy(res, url) {
  const pathname = url.pathname.slice("/api/cg".length);
  if (!allowedCgPath(pathname)) {
    return jsonResponse(res, 404, { error: "Endpoint not in the local allowlist" });
  }
  if (!API_KEY) {
    return jsonResponse(res, 503, { error: "COINGECKO_API_KEY not configured" });
  }
  const query = safeParams(url.searchParams);
  const target = API_ROOT + pathname + (query ? `?${query}` : "");
  const cached = cgCache.get(target);
  if (cached && cached.until > Date.now()) {
    res.writeHead(200, { "content-type": "application/json", "x-radar-cache": "hit" }).end(cached.body);
    return;
  }
  try {
    const upstream = await fetch(target, {
      headers: { accept: "application/json", "x-cg-pro-api-key": API_KEY },
      signal: AbortSignal.timeout(15000),
    });
    const body = await upstream.text();
    if (upstream.ok) cgCache.set(target, { body, until: Date.now() + ttlForPath(pathname) });
    res
      .writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") || "application/json",
        "cache-control": "no-store",
      })
      .end(body);
  } catch (err) {
    jsonResponse(res, 502, { error: err.message || "Upstream error" });
  }
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------

export async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || "local";

  if (url.pathname.startsWith("/api/") && rateLimited(ip)) {
    return jsonResponse(res, 429, { error: "Rate limit exceeded; please slow down." });
  }

  try {
    if (req.method === "GET" && url.pathname === "/api/status") {
      return jsonResponse(res, 200, {
        live: Boolean(API_KEY),
        name: "LongTail Radar",
        version: "2.0",
        features: { jupiter: true, rugcheck: true, audit: true, walletXray: true, rwa: true },
      });
    }

    if (req.method === "GET" && url.pathname === "/api/discover") {
      if (!API_KEY) return jsonResponse(res, 503, { error: "Live CoinGecko key not configured" });
      return jsonResponse(res, 200, await handleDiscover(url));
    }

    if (req.method === "POST" && url.pathname === "/api/deep-scan") {
      if (!originAllowed(req)) return jsonResponse(res, 403, { error: "Origin not allowed" });
      if (!API_KEY) return jsonResponse(res, 503, { error: "Live CoinGecko key not configured" });
      const body = await readBody(req);
      return jsonResponse(res, 200, await handleDeepScan(body));
    }

    if (req.method === "POST" && url.pathname === "/api/sparklines") {
      if (!originAllowed(req)) return jsonResponse(res, 403, { error: "Origin not allowed" });
      if (!API_KEY) return jsonResponse(res, 503, { error: "Live CoinGecko key not configured" });
      const body = await readBody(req);
      return jsonResponse(res, 200, await handleSparklines(body));
    }

    const tearMatch = url.pathname.match(/^\/api\/token\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/tearsheet$/);
    if (req.method === "GET" && tearMatch) {
      if (!API_KEY) return jsonResponse(res, 503, { error: "Live CoinGecko key not configured" });
      return jsonResponse(res, 200, await handleTearsheet(tearMatch[1], tearMatch[2], url));
    }

    if (req.method === "GET" && url.pathname === "/api/jupiter/probe") {
      const mint = url.searchParams.get("mint") || "";
      const tradeSize = Math.max(100, Number(url.searchParams.get("tradeSize") || 2000));
      const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);
      if (!mint) return jsonResponse(res, 400, { error: "Missing mint" });
      return jsonResponse(res, 200, await probeLiquidityLadder(mint, tradeSize, maxSlippage));
    }

    if (req.method === "GET" && url.pathname === "/api/audit/cohort") {
      return jsonResponse(res, 200, await auditor.getReport());
    }

    if (req.method === "POST" && url.pathname === "/api/audit/resolve") {
      if (!originAllowed(req)) return jsonResponse(res, 403, { error: "Origin not allowed" });
      if (!API_KEY) return jsonResponse(res, 503, { error: "Live CoinGecko key not configured" });
      const body = await readBody(req).catch(() => ({}));
      const result = await auditor.resolvePending((p, q) => cgFetch(p, q), {
        tradeSizeUsd: Number(body?.tradeSize || 2000),
        maxPools: Number(body?.maxPools || 20),
      });
      return jsonResponse(res, 200, result);
    }

    const walletMatch = url.pathname.match(/^\/api\/wallet\/([^/]+)\/xray$/);
    if (req.method === "GET" && walletMatch) {
      if (!API_KEY) return jsonResponse(res, 503, { error: "Live CoinGecko key not configured" });
      let decodedAddr = walletMatch[1];
      try { decodedAddr = decodeURIComponent(decodedAddr); } catch {}
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(decodedAddr)) {
        return jsonResponse(res, 400, { error: "Invalid Solana wallet address (expected base58 public key)" });
      }
      return jsonResponse(res, 200, await handleWalletXray(decodedAddr, url));
    }

    if (req.method === "GET" && url.pathname === "/api/rwa/solana") {
      if (!API_KEY) return jsonResponse(res, 503, { error: "Live CoinGecko key not configured" });
      return jsonResponse(res, 200, await handleRwaSolana(url));
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/cg/")) {
      return handleRawCgProxy(res, url);
    }

    if (req.method !== "GET") {
      return jsonResponse(res, 405, { error: "Method not allowed" });
    }
    return sendStatic(res, url.pathname);
  } catch (err) {
    return jsonResponse(res, 500, { error: err.message || "Internal server error" });
  }
}

const isDirectMain =
  !process.env.VERCEL && path.basename(process.argv[1] || "") === "server.mjs";

if (isDirectMain) {
  http.createServer(handleRequest).listen(PORT, HOST, () => {
    console.log(`LongTail Radar v2: http://${HOST}:${PORT}`);
    console.log(API_KEY ? "Data: live CoinGecko Analyst API + Jupiter + RugCheck" : "Data: demo fallback mode (set COINGECKO_API_KEY in .env for live mode)");
  });
}
