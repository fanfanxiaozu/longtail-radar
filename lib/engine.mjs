/**
 * Shared Web-Standard API engine for LongTail Radar v2.
 * Zero Node.js built-ins — runs identically inside Node.js and Cloudflare Workers.
 */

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
} from "./scoring.mjs";
import { simulateRoundTrip, simulateSellExit, probeLiquidityLadder } from "./jupiter.mjs";
import { getRugCheckSummary } from "./rugcheck.mjs";

const API_ROOT = "https://pro-api.coingecko.com/api/v3";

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

export const SOLANA_ARB_UNIVERSE = [
  { coinId: "official-trump", symbol: "TRUMP", name: "OFFICIAL TRUMP", mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", decimals: 6 },
  { coinId: "raydium", symbol: "RAY", name: "Raydium", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", decimals: 6 },
  { coinId: "bonk", symbol: "BONK", name: "Bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5 },
  { coinId: "dogwifcoin", symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6 },
  { coinId: "jupiter-exchange-solana", symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
  { coinId: "pyth-network", symbol: "PYTH", name: "Pyth Network", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", decimals: 6 },
  { coinId: "jito-governance-token", symbol: "JTO", name: "Jito", mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", decimals: 9 },
  { coinId: "fartcoin", symbol: "FARTCOIN", name: "Fartcoin", mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump", decimals: 6 },
];

function ttlForPath(pathname) {
  if (/\/(new_pools|trending_pools|megafilter|trades|search\/pools)/.test(pathname) || /\/tickers$/.test(pathname)) return 25_000;
  if (/\/token_price\//.test(pathname)) return 30_000;
  if (/\/ohlcv\/minute/.test(pathname)) return 60_000;
  if (/\/wallets\//.test(pathname)) return 120_000;
  if (/\/(info|top_holders|holders_chart|top_traders|ohlcv|tokens\/multi)/.test(pathname)) return 5 * 60_000;
  if (/^\/rwas\//.test(pathname) || /^\/coins\//.test(pathname)) return 5 * 60_000;
  return 60_000;
}

function allowedCgPath(pathname) {
  if (pathname === "/onchain/pools/megafilter") return true;
  if (pathname === "/onchain/search/pools") return true;
  if (pathname === "/onchain/networks/new_pools") return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/(new_pools|trending_pools)$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/pools\/[A-Za-z0-9_-]+$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/pools\/[A-Za-z0-9_-]+\/ohlcv\/(hour|minute)$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/pools\/[A-Za-z0-9_-]+\/trades$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/tokens\/[A-Za-z0-9_-]+\/(info|top_holders|holders_chart|top_traders|pools)$/.test(pathname)) return true;
  if (/^\/onchain\/networks\/[A-Za-z0-9_-]+\/tokens\/multi\/[A-Za-z0-9_,.-]+$/.test(pathname)) return true;
  if (/^\/onchain\/simple\/networks\/[A-Za-z0-9_-]+\/token_price\/[A-Za-z0-9_,.-]+$/.test(pathname)) return true;
  if (/^\/onchain\/wallets\/[A-Za-z0-9_-]+\/(pnl|balances)$/.test(pathname)) return true;
  if (pathname === "/rwas/list" || /^\/rwas\/[A-Za-z0-9_-]+$/.test(pathname)) return true;
  if (pathname === "/rwas/issuers/list" || /^\/rwas\/issuers\/[A-Za-z0-9_-]+$/.test(pathname)) return true;
  if (pathname === "/coins/categories/list" || pathname === "/coins/markets" || pathname === "/search/trending" || pathname === "/simple/price") return true;
  if (/^\/coins\/[A-Za-z0-9_-]+\/tickers$/.test(pathname)) return true;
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

function jsonResult(status, data) {
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
    body: JSON.stringify(data),
  };
}

function getHeader(headers, name) {
  if (!headers) return "";
  const target = name.toLowerCase();
  if (headers[target] !== undefined) return String(headers[target]);
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return String(v);
  }
  return "";
}

function originAllowed(headers, allowedOrigins) {
  const origin = getHeader(headers, "origin");
  if (!origin) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  if (allowedOrigins?.has(origin)) return true;
  try {
    const oHost = new URL(origin).host;
    const host = getHeader(headers, "host");
    const forwardedHost = getHeader(headers, "x-forwarded-host").split(",")[0].trim();
    if ((host && oHost === host) || (forwardedHost && oHost === forwardedHost)) return true;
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

function parseOhlcvCandles(ohlcvResp) {
  const list = ohlcvResp?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list) || !list.length) return [];
  const byTs = new Map();
  for (const c of list) {
    const ts = Number(c[0]) * 1000;
    const open = Number(c[1]);
    const high = Number(c[2]);
    const low = Number(c[3]);
    const close = Number(c[4]);
    const vol = Math.max(0, Number(c[5] || 0));
    if (
      Number.isFinite(ts) &&
      Number.isFinite(open) && open > 0 &&
      Number.isFinite(high) && high > 0 &&
      Number.isFinite(low) && low > 0 &&
      Number.isFinite(close) && close > 0
    ) {
      byTs.set(ts, { ts, open, high, low, close, vol: Number.isFinite(vol) ? vol : 0 });
    }
  }
  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

function summarizePoolTrades(tradesResp) {
  const rows = Array.isArray(tradesResp?.data) ? tradesResp.data : [];
  if (!rows.length) {
    return { available: false, sampleCount: 0, trades: [] };
  }
  const windowRows = rows.slice(0, 60);
  let buyCount = 0;
  let sellCount = 0;
  let buyUsd = 0;
  let sellUsd = 0;
  let whaleCount = 0;
  let largestTradeUsd = 0;
  let anomalousCount = 0;
  const walletCounts = new Map();

  const normalized = windowRows.map((r) => {
    const a = r?.attributes || {};
    const kind = a.kind === "sell" ? "sell" : "buy";
    const volumeUsd = numeric(a.volume_in_usd) || 0;
    const priceUsd =
      kind === "buy"
        ? numeric(a.price_to_in_usd ?? a.price_from_in_usd)
        : numeric(a.price_from_in_usd ?? a.price_to_in_usd);
    const trader = String(a.tx_from_address || "");
    const txHash = String(a.tx_hash || "");
    const at = a.block_timestamp || null;
    const anomalous = Boolean(a.is_anomalous);
    const isWhale = volumeUsd >= 1000;

    if (kind === "buy") {
      buyCount++;
      buyUsd += volumeUsd;
    } else {
      sellCount++;
      sellUsd += volumeUsd;
    }
    if (isWhale) whaleCount++;
    if (volumeUsd > largestTradeUsd) largestTradeUsd = volumeUsd;
    if (anomalous) anomalousCount++;
    if (trader) walletCounts.set(trader, (walletCounts.get(trader) || 0) + 1);

    return {
      at,
      kind,
      volumeUsd: Math.round(volumeUsd * 100) / 100,
      priceUsd,
      trader,
      txHash,
      anomalous,
      isWhale,
    };
  });

  const totalUsd = buyUsd + sellUsd;
  const buyPressurePct = totalUsd > 0 ? Math.round((buyUsd / totalUsd) * 1000) / 10 : 50;
  const netFlowUsd = Math.round((buyUsd - sellUsd) * 100) / 100;

  let topTraderAddress = "";
  let topTraderCount = 0;
  let repeatWalletsCount = 0;
  for (const [addr, cnt] of walletCounts.entries()) {
    if (cnt >= 3) repeatWalletsCount++;
    if (cnt > topTraderCount) {
      topTraderCount = cnt;
      topTraderAddress = addr;
    }
  }
  const uniqueTraders = walletCounts.size;
  const topTraderSharePct = windowRows.length > 0 ? Math.round((topTraderCount / windowRows.length) * 1000) / 10 : 0;
  const botChurnWarning =
    windowRows.length >= 10 && (topTraderSharePct >= 30 || (uniqueTraders > 0 && uniqueTraders / windowRows.length < 0.45));

  return {
    available: true,
    sampleCount: windowRows.length,
    buyCount,
    sellCount,
    buyUsd: Math.round(buyUsd * 100) / 100,
    sellUsd: Math.round(sellUsd * 100) / 100,
    buyPressurePct,
    netFlowUsd,
    whaleCount,
    largestTradeUsd: Math.round(largestTradeUsd * 100) / 100,
    anomalousCount,
    uniqueTraders,
    topTraderAddress,
    topTraderCount,
    topTraderSharePct,
    repeatWalletsCount,
    botChurnWarning,
    trades: normalized.slice(0, 18),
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

export function createApiEngine({ getApiKey, auditor, allowedOrigins = new Set(), onDiscoverTokens = null }) {
  const cgCache = new Map();
  const rateBuckets = new Map();
  let solFeeCache = null;
  let solPriceCache = null;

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

  async function cgFetch(pathname, params = {}, callLog = null, apiKey = "") {
    if (!allowedCgPath(pathname)) throw new Error(`Disallowed endpoint: ${pathname}`);
    if (!apiKey) throw new Error("COINGECKO_API_KEY not configured");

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
      headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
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

  async function handleDiscover(url, apiKey) {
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

    const results = await Promise.allSettled(feeds.map((f) => cgFetch(f.path, f.params, callLog, apiKey)));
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

    if (auditor) auditor.ingest(scored).catch(() => {});
    if (typeof onDiscoverTokens === "function") {
      try {
        const solDiscover = scored
          .filter((r) => r.network === "solana" && r.address && r.coinId)
          .map((r) => ({
            coinId: r.coinId,
            mint: r.address,
            symbol: r.symbol,
            name: r.name,
            image: r.image || null,
            source: "scanner",
          }));
        if (solDiscover.length) onDiscoverTokens(solDiscover);
      } catch {
        // Hook failures must not break discovery
      }
    }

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

  async function handleDeepScan(body, apiKey) {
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
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/info`, {}, callLog, apiKey),
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/top_holders`, { holders: 20 }, callLog, apiKey),
        pool
          ? cgFetch(`/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/hour`, { aggregate: 1, limit: 24, currency: "usd" }, callLog, apiKey)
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

    if (auditor) auditor.ingest(enriched).catch(() => {});

    return {
      asOf: new Date().toISOString(),
      tradeSize,
      maxSlippage,
      items: enriched,
      apiCalls: callLog,
    };
  }

  async function handleSparklines(body, apiKey) {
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
          callLog,
          apiKey
        );
        const closes = extractOhlcvCloses(resp);
        if (closes) sparklines[item.id] = closes;
      } catch {
        // Fall back silently to multi-horizon anchors
      }
    });
    return { sparklines, apiCalls: callLog };
  }

  async function handleOnchainSearch(url, apiKey) {
    const q = (url.searchParams.get("q") || "").trim();
    const networksParam = url.searchParams.get("networks") || "solana";
    const tradeSize = Math.max(100, Number(url.searchParams.get("tradeSize") || 2000));
    const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);
    const singleNet = networksParam.includes(",") ? "" : networksParam;
    const callLog = [];

    const isSolBase58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q);
    let rawRows = [];
    let mode = "keyword";

    if (isSolBase58 && (!singleNet || singleNet === "solana")) {
      const [tokPoolsRes, poolRes] = await Promise.allSettled([
        cgFetch(`/onchain/networks/solana/tokens/${encodeURIComponent(q)}/pools`, { include: "base_token,dex,network", page: 1 }, callLog, apiKey),
        cgFetch(`/onchain/networks/solana/pools/${encodeURIComponent(q)}`, { include: "base_token,dex,network" }, callLog, apiKey),
      ]);
      const tokRows = tokPoolsRes.status === "fulfilled" ? unpackPoolFeed(tokPoolsRes.value, "mint lookup") : [];
      const poolRows =
        poolRes.status === "fulfilled" && poolRes.value?.data
          ? unpackPoolFeed({ data: [poolRes.value.data], included: poolRes.value.included || [] }, "pool lookup")
          : [];
      if (tokRows.length) {
        mode = "mint";
        rawRows = tokRows;
      } else if (poolRows.length) {
        mode = "pool";
        rawRows = poolRows;
      }
    }

    if (!rawRows.length) {
      const resp = await cgFetch(
        "/onchain/search/pools",
        { query: q, ...(singleNet ? { network: singleNet } : {}), include: "base_token,dex,network" },
        callLog,
        apiKey
      );
      mode = "keyword";
      rawRows = unpackPoolFeed(resp, "onchain search");
    }

    const netList = networksParam.split(",").map((s) => s.trim()).filter(Boolean);
    const netSet = new Set(netList);
    const deduped = dedupePoolRows(rawRows)
      .filter((r) => !netSet.size || netSet.has(r.network))
      .sort((a, b) => (b.liquidity ?? 0) - (a.liquidity ?? 0))
      .slice(0, 12);

    const top3 = deduped.slice(0, 3);
    const rest = deduped.slice(3).map((r) => scoreAssetV2(r, {}, DEFAULT_WEIGHTS, { maxSlippagePct: maxSlippage }));

    const enrichedTop = await mapConcurrent(top3, 3, async (item) => {
      const network = item.network || "solana";
      const mint = item.address || item.mint;
      const pool = item.pool || "";
      if (!mint) return scoreAssetV2(item, {}, DEFAULT_WEIGHTS, { maxSlippagePct: maxSlippage });

      const [infoRes, holdersRes, rcRes, jupRes] = await Promise.allSettled([
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/info`, {}, callLog, apiKey),
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/top_holders`, { holders: 20 }, callLog, apiKey),
        network === "solana" ? getRugCheckSummary(mint) : Promise.resolve({ available: false }),
        network === "solana" ? simulateRoundTrip(mint, tradeSize) : Promise.resolve({ probed: false }),
      ]);
      const infoVal = infoRes.status === "fulfilled" ? infoRes.value : null;
      const holdersVal = holdersRes.status === "fulfilled" ? holdersRes.value : null;
      const rcVal = rcRes.status === "fulfilled" ? rcRes.value : { available: false };
      const jupVal = jupRes.status === "fulfilled" ? jupRes.value : { probed: false };

      if (network === "solana") {
        callLog.push({ provider: "RugCheck", path: `/v1/tokens/${mint}/report/summary`, status: rcVal.available ? 200 : "ERR", cached: Boolean(rcVal.cached), ms: 0 });
        callLog.push({ provider: "Jupiter", path: `/swap/v1/quote (RT $${tradeSize})`, status: jupVal.buyable ? 200 : "ERR", cached: Boolean(jupVal.cached), ms: 0 });
      }
      const security = extractSecurityInfo(infoVal, holdersVal, pool);
      return scoreAssetV2(item, { security, rugcheck: rcVal, jupiter: jupVal }, DEFAULT_WEIGHTS, { maxSlippagePct: maxSlippage });
    });

    const finalRows = [...enrichedTop, ...rest];
    if (auditor && finalRows.length) auditor.ingest(finalRows).catch(() => {});

    return {
      live: true,
      asOf: new Date().toISOString(),
      query: q,
      mode,
      assets: finalRows,
      apiCalls: callLog,
    };
  }

  async function handlePoolOhlcv(network, pool, url, apiKey) {
    const tfRaw = url.searchParams.get("tf") || "1h";
    const tf = ["5m", "15m", "1h"].includes(tfRaw) ? tfRaw : "1h";
    const callLog = [];
    let path;
    let params;
    if (tf === "5m") {
      path = `/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/minute`;
      params = { aggregate: 5, limit: 60, currency: "usd" };
    } else if (tf === "15m") {
      path = `/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/minute`;
      params = { aggregate: 15, limit: 56, currency: "usd" };
    } else {
      path = `/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/hour`;
      params = { aggregate: 1, limit: 48, currency: "usd" };
    }
    const resp = await cgFetch(path, params, callLog, apiKey);
    return {
      network,
      pool,
      timeframe: tf,
      endpoint: tf === "1h" ? "/ohlcv/hour" : "/ohlcv/minute",
      candles: parseOhlcvCandles(resp),
      apiCalls: callLog,
    };
  }

  async function handleTearsheet(network, mint, url, apiKey) {
    const pool = url.searchParams.get("pool") || "";
    const tradeSize = Math.max(100, Number(url.searchParams.get("tradeSize") || 2000));
    const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);
    const callLog = [];

    const [infoRes, holdersRes, chartHoldersRes, tradersRes, poolRes, ohlcvRes, tradesRes, priceRes, rcRes, jupLadderRes] =
      await Promise.allSettled([
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/info`, {}, callLog, apiKey),
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/top_holders`, { holders: 20 }, callLog, apiKey),
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/holders_chart`, { days: 7 }, callLog, apiKey),
        cgFetch(`/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(mint)}/top_traders`, { traders: 20, sort: "realized_pnl_usd_desc" }, callLog, apiKey),
        pool
          ? cgFetch(`/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}`, { include: "base_token,dex,network" }, callLog, apiKey)
          : Promise.resolve(null),
        pool
          ? cgFetch(`/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/hour`, { aggregate: 1, limit: 48, currency: "usd" }, callLog, apiKey)
          : Promise.resolve(null),
        pool
          ? cgFetch(`/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/trades`, {}, callLog, apiKey)
          : Promise.resolve(null),
        cgFetch(`/onchain/simple/networks/${encodeURIComponent(network)}/token_price/${encodeURIComponent(mint)}`, {}, callLog, apiKey),
        network === "solana" ? getRugCheckSummary(mint) : Promise.resolve({ available: false }),
        network === "solana" ? probeLiquidityLadder(mint, tradeSize, maxSlippage) : Promise.resolve(null),
      ]);

    const info = infoRes.status === "fulfilled" ? infoRes.value : null;
    const holders = holdersRes.status === "fulfilled" ? holdersRes.value : null;
    const holdersChartRaw = chartHoldersRes.status === "fulfilled" ? chartHoldersRes.value : null;
    const traders = tradersRes.status === "fulfilled" ? tradersRes.value : null;
    const poolRaw = poolRes.status === "fulfilled" ? poolRes.value : null;
    const ohlcvRaw = ohlcvRes.status === "fulfilled" ? ohlcvRes.value : null;
    const tradesRaw = tradesRes.status === "fulfilled" ? tradesRes.value : null;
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

    const baseSmart = analyzeSmartMoney(traders, holders, {}, mint, isRwa);
    const walletPnls = {};
    if (baseSmart.wallets.length && network === "solana") {
      await Promise.all(
        baseSmart.wallets.slice(0, 3).map(async (w) => {
          try {
            walletPnls[w.address] = await cgFetch(
              `/onchain/wallets/${encodeURIComponent(w.address)}/pnl`,
              { networks: network, sort: "total_buy_usd_desc", per_page: 50 },
              callLog,
              apiKey
            );
          } catch {
            // Ignore single wallet failure
          }
        })
      );
    }
    const smartMoney = analyzeSmartMoney(traders, holders, walletPnls, mint, isRwa);

    const cgTokenPriceUsd = numeric(priceRaw?.data?.attributes?.token_prices?.[mint.toLowerCase()] ?? priceRaw?.data?.attributes?.token_prices?.[mint]);
    const unpackedPool = poolRaw?.data
      ? unpackPoolFeed({ data: [poolRaw.data], included: poolRaw.included || [] }, "pool")[0] || null
      : null;

    let ohlcvList = parseOhlcvCandles(ohlcvRaw);
    let ohlcvTimeframe = "1h";
    if (pool && ((unpackedPool?.ageHours != null && unpackedPool.ageHours < 12) || ohlcvList.length < 8)) {
      const autoTf = unpackedPool?.ageHours != null && unpackedPool.ageHours <= 2.5 ? "5m" : "15m";
      try {
        const minResp = await cgFetch(
          `/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/minute`,
          { aggregate: autoTf === "5m" ? 5 : 15, limit: 56, currency: "usd" },
          callLog,
          apiKey
        );
        const minCandles = parseOhlcvCandles(minResp);
        if (minCandles.length >= 2) {
          ohlcvList = minCandles;
          ohlcvTimeframe = autoTf;
        }
      } catch {
        // Retain hourly candles as fallback
      }
    }

    const tradeTape = summarizePoolTrades(tradesRaw);

    let jupExecSpreadPct = null;
    const dec = numeric(info?.data?.attributes?.decimals);
    if (cgTokenPriceUsd > 0 && dec != null && jupLadder?.targetQuote?.buyable && jupLadder.targetQuote.outTokenAmount) {
      const outTokens = Number(jupLadder.targetQuote.outTokenAmount) / 10 ** dec;
      if (outTokens > 0) {
        const execBuyPrice = jupLadder.targetQuote.usdAmount / outTokens;
        jupExecSpreadPct = Math.round(((execBuyPrice - cgTokenPriceUsd) / cgTokenPriceUsd) * 10000) / 100;
      }
    }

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
      ohlcvTimeframe,
      tradeTape,
      smartMoney,
      apiCalls: callLog,
    };
  }

  async function handleWalletXray(address, url, apiKey) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
      throw new Error("Invalid Solana wallet address (expected base58 public key)");
    }
    const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);
    const callLog = [];

    const [balRes, pnlRes] = await Promise.all([
      cgFetch(`/onchain/wallets/${encodeURIComponent(address)}/balances`, { networks: "solana" }, callLog, apiKey),
      cgFetch(`/onchain/wallets/${encodeURIComponent(address)}/pnl`, { networks: "solana", sort: "total_buy_usd_desc", per_page: 50 }, callLog, apiKey).catch(() => null),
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

    const mintsToFetch = [...new Set(holdings.map((h) => h.mint).filter(Boolean))].slice(0, 30);
    if (mintsToFetch.length) {
      try {
        const multi = await cgFetch(
          `/onchain/networks/solana/tokens/multi/${mintsToFetch.join(",")}`,
          {},
          callLog,
          apiKey
        );
        const byAddr = new Map((multi?.data || []).map((t) => [t.attributes?.address, t.attributes || {}]));
        for (const h of holdings) {
          const meta = byAddr.get(h.mint);
          const img = String(meta?.image_url || meta?.image || "");
          if (/^https?:\/\//i.test(img) && !/missing(_[a-z]+)?\.png/i.test(img)) h.image = img;
        }
      } catch {
        // Metadata optional
      }
    }

    const riskCandidates = holdings
      .filter((h) => !h.isMajor && !h.unpricedSpam && (h.valueUsd || 0) >= 1)
      .sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0))
      .slice(0, 8);

    await mapConcurrent(riskCandidates, 3, async (h) => {
      const rawUnitsStr = toRawUnitsString(h.balance, h.decimals);
      const [rc, sell, info] = await Promise.all([
        getRugCheckSummary(h.mint),
        rawUnitsStr !== "0" ? simulateSellExit(h.mint, rawUnitsStr) : Promise.resolve({ sellable: false }),
        cgFetch(`/onchain/networks/solana/tokens/${encodeURIComponent(h.mint)}/info`, {}, callLog, apiKey).catch(() => null),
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
    let trappedUnsellableUsd = 0;
    let trappedUnsellableCount = 0;
    for (const h of riskCandidates) {
      if (h.valueUsd > 0 && h.exitQuote?.sellable) {
        totalCheckedValueUsd += h.valueUsd;
        totalExitValueUsd += Math.min(h.valueUsd, h.exitQuote.outUsd || 0);
      } else if (h.exitQuote?.depthExceeded) {
        oversizedPositionsCount++;
      } else if (h.valueUsd > 0 && h.exitQuote && !h.exitQuote.sellable) {
        trappedUnsellableUsd += h.valueUsd;
        trappedUnsellableCount++;
      }
    }
    const estLiquidationCostUsd = Math.max(0, totalCheckedValueUsd - totalExitValueUsd);
    const netRealizableValueUsd = Math.max(0, totalValueUsd - trappedUnsellableUsd - estLiquidationCostUsd);
    const indexedPnlTokensCount = Number(pnlAttr.total_tokens || 0);
    const hasIndexedPnl = indexedPnlTokensCount > 0;

    return {
      address,
      totalValueUsd: Math.round(totalValueUsd * 100) / 100,
      netRealizableValueUsd: Math.round(netRealizableValueUsd * 100) / 100,
      trappedUnsellableUsd: Math.round(trappedUnsellableUsd * 100) / 100,
      trappedUnsellableCount,
      totalHoldings: holdings.length,
      unpricedSpamCount: holdings.filter((h) => h.unpricedSpam).length,
      highRiskCount: highRiskHoldings.length,
      highRiskExposureUsd: Math.round(highRiskExposureUsd * 100) / 100,
      oversizedPositionsCount,
      checkedLongTailUsd: Math.round(totalCheckedValueUsd * 100) / 100,
      estLiquidationCostUsd: Math.round(estLiquidationCostUsd * 100) / 100,
      hasIndexedPnl,
      indexedPnlTokensCount,
      totalRealizedPnlUsd: hasIndexedPnl ? numeric(pnlAttr.total_realized_pnl_usd) : null,
      totalUnrealizedPnlUsd: hasIndexedPnl ? numeric(pnlAttr.total_unrealized_pnl_usd) : null,
      holdings,
      apiCalls: callLog,
    };
  }

  async function handleRwaSolana(url, apiKey, opts = {}) {
    const tradeSize = Math.max(500, Number(url.searchParams.get("tradeSize") || 5000));
    const rwaIds = Array.isArray(opts.rwaIds) && opts.rwaIds.length ? opts.rwaIds : SOLANA_RWA_IDS;
    const maxJup = Math.max(1, Number(opts.maxJupiterProbes || 8));
    const callLog = [];

    const rwaResponses = await mapConcurrent(rwaIds, 6, async (id) => {
      try {
        return await cgFetch(`/rwas/${id}`, { tokens: "true", tokenized_market_data: "true" }, callLog, apiKey);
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
        callLog,
        apiKey
      );
      const incPools = new Map((multi?.included || []).map((p) => [p.id, p]));
      for (const row of multi?.data || []) {
        const a = row.attributes || {};
        const topPoolId = row.relationships?.top_pools?.data?.[0]?.id;
        const topPool = topPoolId ? incPools.get(topPoolId) : null;
        const pa = topPool?.attributes || {};
        const rawImg = String(a.image_url || "");
        const img = /^https?:\/\//i.test(rawImg) && !/missing(_[a-z]+)?\.png/i.test(rawImg) ? rawImg : null;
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

    await mapConcurrent(merged.slice(0, maxJup), 4, async (row) => {
      row.jupiterQuote = await simulateRoundTrip(row.mint, tradeSize);
    });

    return {
      asOf: new Date().toISOString(),
      tradeSize,
      assets: merged,
      apiCalls: callLog,
    };
  }

  async function fetchSolanaFeeTelemetry(apiKey, callLog) {
    const now = Date.now();

    const rpcPromise =
      solFeeCache && solFeeCache.until > now
        ? Promise.resolve(solFeeCache.value)
        : (async () => {
            const t0 = Date.now();
            try {
              const res = await fetch("https://api.mainnet-beta.solana.com", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getRecentPrioritizationFees", params: [] }),
                signal: AbortSignal.timeout(3000),
              });
              const ms = Date.now() - t0;
              const json = res.ok ? await res.json() : null;
              const allFees = (Array.isArray(json?.result) ? json.result : [])
                .map((x) => Number(x?.prioritizationFee))
                .filter((n) => Number.isFinite(n) && n >= 0);
              const nonZero = allFees.filter((n) => n > 0).sort((a, b) => a - b);
              const samples = nonZero.length ? nonZero : [...allFees].sort((a, b) => a - b);
              const pct = (arr, q) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * q))] : null);

              if (res.ok && samples.length) {
                const value = {
                  liveRpc: true,
                  rpcP50: Math.round(pct(samples, 0.5) ?? 5000),
                  rpcP75: Math.round(pct(samples, 0.75) ?? 25000),
                  rpcP90: Math.round(pct(samples, 0.9) ?? 100000),
                };
                solFeeCache = { value, until: Date.now() + 30_000 };
                if (callLog) callLog.push({ provider: "SolanaRPC", path: "getRecentPrioritizationFees", status: 200, cached: false, ms });
                return value;
              }
              if (callLog) callLog.push({ provider: "SolanaRPC", path: "getRecentPrioritizationFees", status: res.status || "ERR", cached: false, ms });
            } catch {
              const ms = Date.now() - t0;
              if (callLog) callLog.push({ provider: "SolanaRPC", path: "getRecentPrioritizationFees", status: "FALLBACK", cached: false, ms });
            }
            const fallback = { liveRpc: false, rpcP50: 5000, rpcP75: 25000, rpcP90: 100000 };
            solFeeCache = { value: fallback, until: Date.now() + 15_000 };
            return fallback;
          })();

    const pricePromise =
      solPriceCache && solPriceCache.until > now
        ? Promise.resolve(solPriceCache.value)
        : (async () => {
            try {
              const pData = await cgFetch("/simple/price", { ids: "solana", vs_currencies: "usd" }, callLog, apiKey);
              const px = numeric(pData?.solana?.usd);
              if (px && px > 0) {
                solPriceCache = { value: px, until: Date.now() + 60_000 };
                return px;
              }
            } catch {
              // Fallback SOL price if CoinGecko /simple/price fails
            }
            return solPriceCache?.value || 180;
          })();

    const [rpc, solPriceUsd] = await Promise.all([rpcPromise, pricePromise]);
    return { ...rpc, solPriceUsd };
  }

  function buildGasModel(telemetry, { tradeSize = 2000, gasTier = "fast", jitoTipPct = 25, cuLimit = 250_000 } = {}) {
    const tier = ["normal", "fast", "turbo"].includes(gasTier) ? gasTier : "fast";
    const cleanTipPct = Math.max(0, Math.min(90, Number.isFinite(Number(jitoTipPct)) ? Number(jitoTipPct) : 25));
    const solPriceUsd = Number(telemetry?.solPriceUsd) > 0 ? Number(telemetry.solPriceUsd) : 180;

    let microLamportsPerCu = Math.max(Number(telemetry?.rpcP75) || 0, 25_000);
    let jitoFloorSol = 0.0003;
    if (tier === "normal") {
      microLamportsPerCu = Math.max(Number(telemetry?.rpcP50) || 0, 5_000);
      jitoFloorSol = 0.0001;
    } else if (tier === "turbo") {
      microLamportsPerCu = Math.max(Number(telemetry?.rpcP90) || 0, 100_000);
      jitoFloorSol = 0.001;
    }

    const baseFeeSol = 5_000 / 1e9;
    const priorityFeeSol = (microLamportsPerCu * cuLimit) / 1e15;
    const round6 = (v) => Math.round(v * 1_000_000) / 1_000_000;
    const baseFeeUsd = round6(baseFeeSol * solPriceUsd);
    const priorityFeeUsd = round6(priorityFeeSol * solPriceUsd);
    const fixedGasUsd = round6(baseFeeUsd + priorityFeeUsd);
    const fixedGasPct = tradeSize > 0 ? Math.round(((fixedGasUsd / tradeSize) * 100) * 10_000) / 10_000 : 0;
    const jitoFloorUsd = round6(jitoFloorSol * solPriceUsd);

    return {
      liveRpc: Boolean(telemetry?.liveRpc),
      solPriceUsd: Math.round(solPriceUsd * 100) / 100,
      gasTier: tier,
      jitoTipPct: cleanTipPct,
      microLamportsPerCu: Math.round(microLamportsPerCu),
      cuLimit,
      baseFeeUsd,
      priorityFeeUsd,
      fixedGasUsd,
      fixedGasPct,
      jitoFloorSol,
      jitoFloorUsd,
      rpcP50: Math.round(Number(telemetry?.rpcP50) || 5000),
      rpcP75: Math.round(Number(telemetry?.rpcP75) || 25000),
      rpcP90: Math.round(Number(telemetry?.rpcP90) || 100000),
    };
  }

  function computeNetWithJito({ grossPct, tradeSize, fixedCostPct, fixedGasUsd, jitoTipPct, jitoFloorUsd }) {
    const grossUsd = (grossPct / 100) * tradeSize;
    const fixedCostUsd = (fixedCostPct / 100) * tradeSize;
    const preTipNetUsd = grossUsd - fixedCostUsd - fixedGasUsd;
    const jitoTipUsd = jitoTipPct > 0 && preTipNetUsd > 0 ? Math.min(preTipNetUsd, Math.max(jitoFloorUsd, preTipNetUsd * (jitoTipPct / 100))) : 0;
    const netUsd = preTipNetUsd - jitoTipUsd;
    const pctOfTrade = (usd) => (tradeSize > 0 ? Math.round(((usd / tradeSize) * 100) * 1000) / 1000 : 0);
    const totalCostUsd = fixedCostUsd + fixedGasUsd + jitoTipUsd;

    return {
      grossUsd: Math.round(grossUsd * 100) / 100,
      fixedCostUsd: Math.round(fixedCostUsd * 100) / 100,
      priorityGasUsd: Math.round(fixedGasUsd * 10_000) / 10_000,
      priorityGasPct: pctOfTrade(fixedGasUsd),
      jitoTipUsd: Math.round(jitoTipUsd * 10_000) / 10_000,
      jitoTipPctOfTrade: pctOfTrade(jitoTipUsd),
      totalCostUsd: Math.round(totalCostUsd * 100) / 100,
      totalCostPct: Math.round(((totalCostUsd / tradeSize) * 100) * 100) / 100,
      netUsd: Math.round(netUsd * 100) / 100,
      netPct: Math.round(((netUsd / tradeSize) * 100) * 100) / 100,
    };
  }

  function parseArbParams(url) {
    const tradeSize = Math.max(200, Number(url.searchParams.get("tradeSize") || 2000));
    const cexFeeBps = Math.max(0, Math.min(100, Number(url.searchParams.get("cexFeeBps") ?? 10)));
    const rebalanceBps = Math.max(0, Math.min(50, Number(url.searchParams.get("rebalanceBps") ?? 2)));
    const gasTier = url.searchParams.get("gasTier") || "fast";
    const jitoTipPct = Number(url.searchParams.get("jitoTipPct") ?? 25);
    return {
      tradeSize,
      cexFeeBps,
      rebalanceBps,
      gasTier,
      jitoTipPct,
      cexFeePct: cexFeeBps / 100,
      rebalancePct: rebalanceBps / 100,
    };
  }

  async function evaluateSingleCexDexToken({ tok, meta = {}, tradeSize, cexFeePct, rebalancePct, gasModel, callLog, apiKey }) {
    const rawImg = String(meta.image_url || tok.image || "");
    const image = /^https?:\/\//i.test(rawImg) && !/missing(_[a-z]+)?\.png/i.test(rawImg) ? rawImg : null;
    const decimals = numeric(meta.decimals) ?? tok.decimals ?? 6;

    const [tRes, jupRes] = await Promise.allSettled([
      cgFetch(`/coins/${encodeURIComponent(tok.coinId)}/tickers`, { include_exchange_logo: "false", depth: "true", order: "volume_desc" }, callLog, apiKey),
      simulateRoundTrip(tok.mint, tradeSize),
    ]);

    const tickersRaw = tRes.status === "fulfilled" ? tRes.value?.tickers || [] : [];
    const jup = jupRes.status === "fulfilled" ? jupRes.value : { probed: false };

    callLog.push({
      provider: "Jupiter",
      path: `/swap/v1/quote (${tok.symbol} $${tradeSize})`,
      status: jup?.buyable ? 200 : "ERR",
      cached: Boolean(jup?.cached),
      ms: 0,
    });

    const cleanCex = tickersRaw
      .filter((r) => {
        if (!r || r.is_stale || r.is_anomaly) return false;
        if (!["USDT", "USDC", "USD"].includes(r.target)) return false;
        if ((numeric(r.converted_volume?.usd) || 0) < 50_000) return false;
        const last = numeric(r.converted_last?.usd);
        if (!last || last <= 0) return false;
        const exName = String(r.market?.name || "");
        if (/raydium|orca|meteora|jupiter|pumpswap|uniswap|pancake|aerodrome/i.test(exName)) return false;
        return true;
      })
      .map((r) => {
        const lastUsd = numeric(r.converted_last?.usd);
        const spreadPct = Math.min(2, Math.max(0.02, numeric(r.bid_ask_spread_percentage) ?? 0.08));
        const buyAsk = lastUsd * (1 + spreadPct / 200);
        const sellBid = lastUsd * (1 - spreadPct / 200);
        return {
          exchange: r.market?.name || "CEX",
          identifier: r.market?.identifier || "",
          pair: `${r.base}/${r.target}`,
          lastUsd,
          buyAsk,
          sellBid,
          spreadPct,
          volUsd: numeric(r.converted_volume?.usd) || 0,
          tradeUrl: r.trade_url || null,
        };
      });

    const bestCexSell = [...cleanCex].sort((a, b) => b.sellBid - a.sellBid)[0] || null;
    const bestCexBuy = [...cleanCex].sort((a, b) => a.buyAsk - b.buyAsk)[0] || null;

    let dexBuyPrice = null;
    let dexSellPrice = null;
    if (jup?.buyable && jup?.sellable && jup?.outTokenAmount && Number(jup.outTokenAmount) > 0) {
      const outTokens = Number(jup.outTokenAmount) / 10 ** decimals;
      if (outTokens > 0) {
        dexBuyPrice = tradeSize / outTokens;
        dexSellPrice = (jup.backUsd || tradeSize) / outTokens;
      }
    }

    const evalLeg = (dir, buyVenue, sellVenue, buyPrice, sellPrice, refEx) => {
      if (!buyPrice || !sellPrice || buyPrice <= 0) return null;
      const grossPct = ((sellPrice - buyPrice) / buyPrice) * 100;
      const fixedCostPct = cexFeePct + rebalancePct;
      const bd = computeNetWithJito({
        grossPct,
        tradeSize,
        fixedCostPct,
        fixedGasUsd: gasModel.fixedGasUsd,
        jitoTipPct: gasModel.jitoTipPct,
        jitoFloorUsd: gasModel.jitoFloorUsd,
      });
      return {
        direction: dir,
        buyVenue,
        sellVenue,
        buyPrice,
        sellPrice,
        grossPct: Math.round(grossPct * 100) / 100,
        netPct: bd.netPct,
        netUsd: bd.netUsd,
        cexPair: refEx?.pair || null,
        cexVolUsd: refEx?.volUsd || null,
        cexUrl: refEx?.tradeUrl || null,
        costBreakdown: {
          grossPct: Math.round(grossPct * 100) / 100,
          grossUsd: bd.grossUsd,
          cexFeePct: Math.round(cexFeePct * 100) / 100,
          cexFeeUsd: Math.round(((cexFeePct / 100) * tradeSize) * 100) / 100,
          rebalancePct: Math.round(rebalancePct * 100) / 100,
          rebalanceUsd: Math.round(((rebalancePct / 100) * tradeSize) * 100) / 100,
          priorityGasPct: bd.priorityGasPct,
          priorityGasUsd: bd.priorityGasUsd,
          jitoTipPctOfTrade: bd.jitoTipPctOfTrade,
          jitoTipUsd: bd.jitoTipUsd,
          totalCostPct: bd.totalCostPct,
          totalCostUsd: bd.totalCostUsd,
          netPct: bd.netPct,
          netUsd: bd.netUsd,
        },
      };
    };

    const dexToCex = evalLeg("DEX -> CEX", "Jupiter (Solana)", bestCexSell?.exchange || "CEX", dexBuyPrice, bestCexSell?.sellBid, bestCexSell);
    const cexToDex = evalLeg("CEX -> DEX", bestCexBuy?.exchange || "CEX", "Jupiter (Solana)", bestCexBuy?.buyAsk, dexSellPrice, bestCexBuy);
    const candidates = [dexToCex, cexToDex].filter(Boolean).sort((a, b) => b.netPct - a.netPct);
    const best = candidates[0] || null;
    const netPct = best?.netPct ?? null;
    const status = netPct == null ? "NO_ARB" : netPct >= 0.3 ? "PROFITABLE" : netPct > 0 ? "MARGINAL" : "NO_ARB";

    return {
      key: `cexdex:${tok.mint}:${best?.direction || "none"}`,
      coinId: tok.coinId,
      symbol: tok.symbol || String(meta.symbol || "").toUpperCase() || tok.mint.slice(0, 6),
      name: tok.name || meta.name || tok.symbol || tok.coinId,
      mint: tok.mint,
      image,
      cexVenueCount: cleanCex.length,
      dexBuyPrice,
      dexSellPrice,
      jupRtPct: jup?.roundTripLossPct ?? null,
      jupRoutes: jup?.routes || [],
      best,
      alt: candidates[1] || null,
      status,
    };
  }

  async function handleArbVerifyToken(url, apiKey) {
    const coinId = (url.searchParams.get("coinId") || "").trim();
    const mint = (url.searchParams.get("mint") || "").trim();
    if (!coinId || !mint) throw new Error("Missing coinId or mint parameter");
    const symbol = (url.searchParams.get("symbol") || "").trim();
    const name = (url.searchParams.get("name") || "").trim();
    const { tradeSize, cexFeeBps, rebalanceBps, gasTier, jitoTipPct, cexFeePct, rebalancePct } = parseArbParams(url);
    const callLog = [];

    const [feeTelemetry, multiRes] = await Promise.all([
      fetchSolanaFeeTelemetry(apiKey, callLog),
      cgFetch(`/onchain/networks/solana/tokens/multi/${encodeURIComponent(mint)}`, {}, callLog, apiKey).catch(() => null),
    ]);
    const meta = multiRes?.data?.[0]?.attributes || {};
    const gasModel = buildGasModel(feeTelemetry, { tradeSize, gasTier, jitoTipPct, cuLimit: 250_000 });
    const opportunity = await evaluateSingleCexDexToken({
      tok: { coinId, mint, symbol: symbol || meta.symbol, name: name || meta.name, decimals: numeric(meta.decimals) ?? 6 },
      meta,
      tradeSize,
      cexFeePct,
      rebalancePct,
      gasModel,
      callLog,
      apiKey,
    });

    return {
      live: true,
      asOf: new Date().toISOString(),
      tradeSize,
      cexFeeBps,
      rebalanceBps,
      gasModel,
      opportunity,
      apiCalls: callLog,
    };
  }

  async function handleArbCexDex(url, apiKey) {
    const { tradeSize, cexFeeBps, rebalanceBps, gasTier, jitoTipPct, cexFeePct, rebalancePct } = parseArbParams(url);
    const callLog = [];

    const feeTelemetry = await fetchSolanaFeeTelemetry(apiKey, callLog);
    const gasModel = buildGasModel(feeTelemetry, { tradeSize, gasTier, jitoTipPct, cuLimit: 250_000 });

    const mints = SOLANA_ARB_UNIVERSE.map((t) => t.mint);
    const metaByMint = new Map();
    try {
      const multi = await cgFetch(`/onchain/networks/solana/tokens/multi/${mints.join(",")}`, {}, callLog, apiKey);
      for (const row of multi?.data || []) {
        const a = row?.attributes || {};
        if (a.address) metaByMint.set(a.address, a);
      }
    } catch {
      // Metadata optional
    }

    const opportunities = await mapConcurrent(SOLANA_ARB_UNIVERSE, 6, (tok) =>
      evaluateSingleCexDexToken({
        tok,
        meta: metaByMint.get(tok.mint) || {},
        tradeSize,
        cexFeePct,
        rebalancePct,
        gasModel,
        callLog,
        apiKey,
      })
    );

    opportunities.sort((a, b) => (b.best?.netPct ?? -999) - (a.best?.netPct ?? -999));
    const profitableCount = opportunities.filter((o) => (o.best?.netPct ?? 0) > 0).length;
    const bestNetPct = opportunities[0]?.best?.netPct ?? null;

    return {
      live: true,
      asOf: new Date().toISOString(),
      tradeSize,
      cexFeeBps,
      rebalanceBps,
      solGasPct: gasModel.fixedGasPct,
      gasModel,
      profitableCount,
      bestNetPct,
      opportunities,
      apiCalls: callLog,
    };
  }

  async function handleArbCrossPool(url, apiKey) {
    const tradeSize = Math.max(200, Number(url.searchParams.get("tradeSize") || 2000));
    const gasTier = url.searchParams.get("gasTier") || "fast";
    const jitoTipPct = Number(url.searchParams.get("jitoTipPct") ?? 25);
    const callLog = [];

    const feeTelemetry = await fetchSolanaFeeTelemetry(apiKey, callLog);
    const xpoolGasModel = buildGasModel(feeTelemetry, { tradeSize, gasTier, jitoTipPct, cuLimit: 400_000 });
    const rwaGasModel = buildGasModel(feeTelemetry, { tradeSize, gasTier, jitoTipPct, cuLimit: 250_000 });

    const targets = SOLANA_ARB_UNIVERSE.slice(0, 3).map((t) => ({ symbol: t.symbol, name: t.name, mint: t.mint, source: "liquid" }));
    try {
      const trResp = await cgFetch("/onchain/networks/solana/trending_pools", { include: "base_token,dex", page: 1 }, callLog, apiKey);
      const trRows = unpackPoolFeed(trResp, "trending").filter((r) => !r.isMajor && r.address && !targets.some((t) => t.mint === r.address));
      for (const r of trRows.slice(0, 2)) {
        targets.push({ symbol: r.symbol, name: r.name, mint: r.address, source: "trending", image: r.image });
      }
    } catch {
      // Trending optional
    }

    const crossPoolRaw = await mapConcurrent(targets, 5, async (t) => {
      const [poolsRes, jupRes] = await Promise.allSettled([
        cgFetch(`/onchain/networks/solana/tokens/${encodeURIComponent(t.mint)}/pools`, { include: "base_token,dex,network", page: 1 }, callLog, apiKey),
        simulateRoundTrip(t.mint, tradeSize),
      ]);
      const unpacked = poolsRes.status === "fulfilled" ? unpackPoolFeed(poolsRes.value, "cross-pool") : [];
      const jup = jupRes.status === "fulfilled" ? jupRes.value : { probed: false };

      const activePools = unpacked
        .filter((p) => {
          if ((p.liquidity || 0) < 25_000 || (p.volume24h || 0) < 15_000 || (p.tx24h || 0) < 40 || (p.priceUsd || 0) <= 0) return false;
          const quote = String(p.poolName || "").split("/")[1]?.trim().toUpperCase() || "";
          return ["SOL", "WSOL", "USDC", "USDT", "USD1", "USDG", "PYUSD"].includes(quote);
        })
        .sort((a, b) => a.priceUsd - b.priceUsd);

      if (activePools.length < 2) return null;
      const buyPool = activePools[0];
      const sellPool = activePools[activePools.length - 1];
      if (!buyPool || !sellPool || buyPool.pool === sellPool.pool) return null;

      const grossSpreadPct = ((sellPool.priceUsd - buyPool.priceUsd) / buyPool.priceUsd) * 100;
      if (grossSpreadPct > 15) return null; // Filter out stale-oracle / outlier pools
      const dexFrictionPct = jup?.sellable && jup?.roundTripLossPct != null ? jup.roundTripLossPct : 1.5;
      const bd = computeNetWithJito({
        grossPct: grossSpreadPct,
        tradeSize,
        fixedCostPct: dexFrictionPct,
        fixedGasUsd: xpoolGasModel.fixedGasUsd,
        jitoTipPct: xpoolGasModel.jitoTipPct,
        jitoFloorUsd: xpoolGasModel.jitoFloorUsd,
      });
      const status = bd.netPct >= 0.3 ? "PROFITABLE" : bd.netPct > 0 ? "MARGINAL" : "NO_ARB";

      return {
        key: `xpool:${t.mint}:${buyPool.pool.slice(0, 6)}-${sellPool.pool.slice(0, 6)}`,
        symbol: buyPool.symbol || t.symbol,
        name: buyPool.name || t.name,
        mint: t.mint,
        image: buyPool.image || t.image || null,
        poolCount: activePools.length,
        buyPool: { address: buyPool.pool, dex: buyPool.dex, priceUsd: buyPool.priceUsd, liquidity: buyPool.liquidity },
        sellPool: { address: sellPool.pool, dex: sellPool.dex, priceUsd: sellPool.priceUsd, liquidity: sellPool.liquidity },
        grossSpreadPct: Math.round(grossSpreadPct * 100) / 100,
        dexFrictionPct: Math.round(dexFrictionPct * 100) / 100,
        netSpreadPct: bd.netPct,
        netUsd: bd.netUsd,
        costBreakdown: {
          grossPct: Math.round(grossSpreadPct * 100) / 100,
          grossUsd: bd.grossUsd,
          dexFrictionPct: Math.round(dexFrictionPct * 100) / 100,
          dexFrictionUsd: bd.fixedCostUsd,
          priorityGasPct: bd.priorityGasPct,
          priorityGasUsd: bd.priorityGasUsd,
          jitoTipPctOfTrade: bd.jitoTipPctOfTrade,
          jitoTipUsd: bd.jitoTipUsd,
          totalCostPct: bd.totalCostPct,
          totalCostUsd: bd.totalCostUsd,
          netPct: bd.netPct,
          netUsd: bd.netUsd,
        },
        status,
      };
    });

    const crossPoolOpps = crossPoolRaw.filter(Boolean).sort((a, b) => b.netSpreadPct - a.netSpreadPct);

    let rwaArbOpps = [];
    try {
      const rwaData = await handleRwaSolana(url, apiKey, {
        rwaIds: ["nvidia", "tesla", "apple", "spdr-s-p-500-etf-trust", "invesco-qqq-etf", "gold"],
        maxJupiterProbes: 5,
      });
      if (Array.isArray(rwaData.apiCalls)) callLog.push(...rwaData.apiCalls);
      rwaArbOpps = (rwaData.assets || [])
        .filter((a) => a.spreadPct != null && a.poolPriceUsd > 0 && a.refPriceUsd > 0)
        .map((a) => {
          const grossSpreadPct = Math.abs(a.spreadPct);
          const jupRtPct = a.jupiterQuote?.sellable ? a.jupiterQuote.roundTripLossPct : null;
          const bd =
            jupRtPct != null
              ? computeNetWithJito({
                  grossPct: grossSpreadPct,
                  tradeSize,
                  fixedCostPct: jupRtPct,
                  fixedGasUsd: rwaGasModel.fixedGasUsd,
                  jitoTipPct: rwaGasModel.jitoTipPct,
                  jitoFloorUsd: rwaGasModel.jitoFloorUsd,
                })
              : null;
          const netSpreadPct = bd ? bd.netPct : null;
          const netUsd = bd ? bd.netUsd : null;
          const direction = a.spreadPct < 0 ? "Discount (Buy Solana vs Ref)" : "Premium (Sell Solana vs Ref)";
          const status = netSpreadPct == null ? "NO_ARB" : netSpreadPct >= 0.3 ? "PROFITABLE" : netSpreadPct > 0 ? "MARGINAL" : "NO_ARB";
          return {
            key: `rwa:${a.mint}:${a.spreadPct < 0 ? "disc" : "prem"}`,
            symbol: a.tokenSymbol,
            name: `${a.rwaName} (${a.tokenSymbol})`,
            mint: a.mint,
            image: a.image,
            dex: a.dex || "Solana DEX",
            poolPriceUsd: a.poolPriceUsd,
            refPriceUsd: a.refPriceUsd,
            rawSpreadPct: a.spreadPct,
            grossSpreadPct: Math.round(grossSpreadPct * 100) / 100,
            jupRtPct,
            netSpreadPct,
            netUsd,
            costBreakdown: bd
              ? {
                  grossPct: Math.round(grossSpreadPct * 100) / 100,
                  grossUsd: bd.grossUsd,
                  dexFrictionPct: Math.round(jupRtPct * 100) / 100,
                  dexFrictionUsd: bd.fixedCostUsd,
                  priorityGasPct: bd.priorityGasPct,
                  priorityGasUsd: bd.priorityGasUsd,
                  jitoTipPctOfTrade: bd.jitoTipPctOfTrade,
                  jitoTipUsd: bd.jitoTipUsd,
                  totalCostPct: bd.totalCostPct,
                  totalCostUsd: bd.totalCostUsd,
                  netPct: bd.netPct,
                  netUsd: bd.netUsd,
                }
              : null,
            direction,
            liquidityUsd: a.liquidityUsd,
            status,
          };
        })
        .sort((a, b) => (b.netSpreadPct ?? -999) - (a.netSpreadPct ?? -999));
    } catch {
      // RWA feed optional
    }

    return {
      live: true,
      asOf: new Date().toISOString(),
      tradeSize,
      gasModel: xpoolGasModel,
      rwaGasModel,
      crossPoolOpps,
      rwaArbOpps,
      apiCalls: callLog,
    };
  }

  async function handleRawCgProxy(url, apiKey) {
    const pathname = url.pathname.slice("/api/cg".length);
    if (!allowedCgPath(pathname)) {
      return jsonResult(404, { error: "Endpoint not in the local allowlist" });
    }
    if (!apiKey) {
      return jsonResult(503, { error: "COINGECKO_API_KEY not configured" });
    }
    const query = safeParams(url.searchParams);
    const target = API_ROOT + pathname + (query ? `?${query}` : "");
    const cached = cgCache.get(target);
    if (cached && cached.until > Date.now()) {
      return {
        status: 200,
        headers: { "content-type": "application/json", "x-radar-cache": "hit" },
        body: cached.body,
      };
    }
    try {
      const upstream = await fetch(target, {
        headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
        signal: AbortSignal.timeout(15000),
      });
      const body = await upstream.text();
      if (upstream.ok) cgCache.set(target, { body, until: Date.now() + ttlForPath(pathname) });
      return {
        status: upstream.status,
        headers: {
          "content-type": upstream.headers.get("content-type") || "application/json",
          "cache-control": "no-store",
        },
        body,
      };
    } catch (err) {
      return jsonResult(502, { error: err.message || "Upstream error" });
    }
  }

  async function dispatch({ method, url, headers = {}, getBody = async () => ({}), ip = "local", env = null }) {
    if (rateLimited(ip)) {
      return jsonResult(429, { error: "Rate limit exceeded; please slow down." });
    }
    const apiKey = getApiKey(env) || "";

    try {
      if (method === "GET" && url.pathname === "/api/status") {
        return jsonResult(200, {
          live: Boolean(apiKey),
          name: "LongTail Radar",
          version: "2.0",
          features: { jupiter: true, rugcheck: true, audit: true, walletXray: true, rwa: true, arb: true },
        });
      }

      if (method === "GET" && url.pathname === "/api/discover") {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        return jsonResult(200, await handleDiscover(url, apiKey));
      }

      if (method === "GET" && url.pathname === "/api/search") {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        const q = (url.searchParams.get("q") || "").trim();
        if (q.length < 2 || q.length > 120) {
          return jsonResult(400, { error: "Search query must be 2–120 characters" });
        }
        return jsonResult(200, await handleOnchainSearch(url, apiKey));
      }

      const poolOhlcvMatch = url.pathname.match(/^\/api\/pool\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/ohlcv$/);
      if (method === "GET" && poolOhlcvMatch) {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        return jsonResult(200, await handlePoolOhlcv(poolOhlcvMatch[1], poolOhlcvMatch[2], url, apiKey));
      }

      if (method === "POST" && url.pathname === "/api/deep-scan") {
        if (!originAllowed(headers, allowedOrigins)) return jsonResult(403, { error: "Origin not allowed" });
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        const body = await getBody();
        return jsonResult(200, await handleDeepScan(body, apiKey));
      }

      if (method === "POST" && url.pathname === "/api/sparklines") {
        if (!originAllowed(headers, allowedOrigins)) return jsonResult(403, { error: "Origin not allowed" });
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        const body = await getBody();
        return jsonResult(200, await handleSparklines(body, apiKey));
      }

      const tearMatch = url.pathname.match(/^\/api\/token\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/tearsheet$/);
      if (method === "GET" && tearMatch) {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        return jsonResult(200, await handleTearsheet(tearMatch[1], tearMatch[2], url, apiKey));
      }

      if (method === "GET" && url.pathname === "/api/jupiter/probe") {
        const mint = url.searchParams.get("mint") || "";
        const tradeSize = Math.max(100, Number(url.searchParams.get("tradeSize") || 2000));
        const maxSlippage = Number(url.searchParams.get("maxSlippage") || 3);
        if (!mint) return jsonResult(400, { error: "Missing mint" });
        return jsonResult(200, await probeLiquidityLadder(mint, tradeSize, maxSlippage));
      }

      if (method === "GET" && url.pathname === "/api/audit/cohort") {
        if (!auditor) return jsonResult(500, { error: "Cohort auditor not initialized" });
        return jsonResult(200, await auditor.getReport());
      }

      if (method === "POST" && url.pathname === "/api/audit/resolve") {
        if (!originAllowed(headers, allowedOrigins)) return jsonResult(403, { error: "Origin not allowed" });
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        if (!auditor) return jsonResult(500, { error: "Cohort auditor not initialized" });
        const body = await getBody().catch(() => ({}));
        const result = await auditor.resolvePending((p, q) => cgFetch(p, q, null, apiKey), {
          tradeSizeUsd: Number(body?.tradeSize || 2000),
          maxPools: Number(body?.maxPools || 20),
        });
        return jsonResult(200, result);
      }

      const walletMatch = url.pathname.match(/^\/api\/wallet\/([^/]+)\/xray$/);
      if (method === "GET" && walletMatch) {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        let decodedAddr = walletMatch[1];
        try { decodedAddr = decodeURIComponent(decodedAddr); } catch {}
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(decodedAddr)) {
          return jsonResult(400, { error: "Invalid Solana wallet address (expected base58 public key)" });
        }
        return jsonResult(200, await handleWalletXray(decodedAddr, url, apiKey));
      }

      if (method === "GET" && url.pathname === "/api/rwa/solana") {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        return jsonResult(200, await handleRwaSolana(url, apiKey));
      }

      if (method === "GET" && url.pathname === "/api/arb/verify-token") {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        return jsonResult(200, await handleArbVerifyToken(url, apiKey));
      }

      if (method === "GET" && url.pathname === "/api/arb/cex-dex") {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        return jsonResult(200, await handleArbCexDex(url, apiKey));
      }

      if (method === "GET" && url.pathname === "/api/arb/cross-pool") {
        if (!apiKey) return jsonResult(503, { error: "Live CoinGecko key not configured" });
        return jsonResult(200, await handleArbCrossPool(url, apiKey));
      }

      if (method === "GET" && url.pathname.startsWith("/api/cg/")) {
        return handleRawCgProxy(url, apiKey);
      }

      return jsonResult(404, { error: "API route not found" });
    } catch (err) {
      return jsonResult(500, { error: err.message || "Internal server error" });
    }
  }

  return { dispatch };
}
