/**
 * Shared quantitative scoring, universe hygiene, Hard Risk Gates (G1–G6),
 * and Smart Money conviction engine for LongTail Radar v2.
 * Pure ES module (zero Node/DOM APIs).
 */

export const SKIP_BASE_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // WSOL
  "11111111111111111111111111111111", // Native SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // JitoSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", // JLP
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC (Portal)
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // WETH (Portal)
]);

export const SKIP_BASE_SYMBOLS = new Set([
  "SOL", "WSOL", "USDC", "USDT", "USDG", "PYUSD", "USDS", "DAI", "FDUSD",
  "TUSD", "USD1", "JLP", "MSOL", "JITOSOL", "BSOL", "WBTC", "WETH", "ETH",
  "BTC", "CBETH", "CBBTC", "STSOL", "EURC",
]);

export const PROFILES = {
  early: {
    id: "early",
    label: "Early Gem",
    desc: "Fresh Solana pools (1h–7d) filtered by anti-rug hard gates and organic buyer breadth.",
    minLiquidity: 10000,
    minVolume: 2000,
    minTx: 20,
    maxAge: 168,
    sort: "pool_created_at_desc",
    weights: { demand: 35, valuation: 20, resilience: 25, smart: 20 },
  },
  organic: {
    id: "organic",
    label: "Organic Growth",
    desc: "Pools > 24h old with sustained buyer breadth, anti-FOMO momentum, and healthy Liq/FDV.",
    minLiquidity: 25000,
    minVolume: 10000,
    minTx: 80,
    maxAge: null,
    sort: "h6_trending",
    weights: { demand: 30, valuation: 25, resilience: 25, smart: 20 },
  },
  liquid: {
    id: "liquid",
    label: "Deep Liquid",
    desc: "Higher-depth Solana pools ($100K+ TVL) designed for larger size with tight exit slippage.",
    minLiquidity: 100000,
    minVolume: 50000,
    minTx: 150,
    maxAge: null,
    sort: "h24_volume_usd_desc",
    weights: { demand: 20, valuation: 35, resilience: 30, smart: 15 },
  },
};

export const DEFAULT_WEIGHTS = { demand: 30, valuation: 25, resilience: 25, smart: 20 };

export function numeric(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function clamp(value, low = 0, high = 100) {
  return Math.max(low, Math.min(high, value));
}

export function isMajorOrStable(symbol = "", mint = "") {
  if (mint && SKIP_BASE_MINTS.has(mint)) return true;
  const sym = String(symbol || "").trim().toUpperCase();
  return SKIP_BASE_SYMBOLS.has(sym);
}

export function ageHours(created) {
  if (!created) return null;
  const ms = Date.now() - new Date(created).getTime();
  const h = ms / 3_600_000;
  return Number.isFinite(h) && h >= 0 ? h : null;
}

function getFirst(obj, keys) {
  for (const k of keys) {
    if (obj?.[k] !== undefined && obj?.[k] !== null && obj?.[k] !== "") return obj[k];
  }
  return null;
}

function relationId(row, key) {
  return row?.relationships?.[key]?.data?.id || null;
}

function attrs(row) {
  return row?.attributes || {};
}

/**
 * Unpack a CoinGecko pool object + included map into normalized internal asset shape.
 */
export function normalizePoolRow(pool, includedMap, source) {
  const a = attrs(pool);
  const baseId = relationId(pool, "base_token") || "";
  const base = attrs(includedMap.get(baseId));
  const netKey = relationId(pool, "network");
  const network = netKey || attrs(includedMap.get(netKey)).identifier || "solana";
  const dexId = relationId(pool, "dex");
  const dex = attrs(includedMap.get(dexId)).name || dexId || "DEX";

  const inferredAddress =
    network !== "unknown" && baseId.startsWith(`${network}_`)
      ? baseId.slice(network.length + 1)
      : baseId.includes("_")
        ? baseId.slice(baseId.indexOf("_") + 1)
        : "";
  const address = base.address || inferredAddress || "";
  const symbol = base.symbol || a.name?.split(" / ")[0]?.trim() || "TOKEN";

  const tx = a.transactions || {};
  const h1 = tx.h1 || {};
  const h6 = tx.h6 || {};
  const h24 = tx.h24 || {};

  const buys1h = numeric(h1.buys);
  const sells1h = numeric(h1.sells);
  const uniqueBuyers1h = numeric(h1.buyers ?? h1.buys);
  const uniqueSellers1h = numeric(h1.sellers ?? h1.sells);

  const buyers6h = numeric(h6.buyers ?? h6.buys);
  const sellers6h = numeric(h6.sellers ?? h6.sells);
  const buys24h = numeric(h24.buys);
  const sells24h = numeric(h24.sells);
  const tx24h = buys24h != null && sells24h != null ? buys24h + sells24h : null;

  const liquidity = numeric(a.reserve_in_usd);
  const volume1h = numeric(a.volume_usd?.h1);
  const volume6h = numeric(a.volume_usd?.h6);
  const volume24h = numeric(a.volume_usd?.h24);
  const fdv = numeric(a.fdv_usd);
  const marketCap = numeric(a.market_cap_usd);
  const priceUsd = numeric(a.base_token_price_usd ?? a.token_price_usd);

  const change5m = numeric(a.price_change_percentage?.m5);
  const change15m = numeric(a.price_change_percentage?.m15);
  const change30m = numeric(a.price_change_percentage?.m30);
  const change1h = numeric(a.price_change_percentage?.h1);
  const change6h = numeric(a.price_change_percentage?.h6);
  const change24h = numeric(a.price_change_percentage?.h24);

  const created = a.pool_created_at || a.created_at || null;
  const age = ageHours(created);
  const gtRaw = getFirst(base, ["gt_score", "geckoterminal_score"]) ?? getFirst(a, ["gt_score", "geckoterminal_score"]);
  const gtScore = numeric(gtRaw);

  const turnover = liquidity > 0 && volume24h != null ? volume24h / liquidity : null;
  const liqToFdv = liquidity > 0 && fdv > 0 ? liquidity / fdv : null;

  const totalTx1h = buys1h != null && sells1h != null ? buys1h + sells1h : null;
  const totalTraders1h =
    uniqueBuyers1h != null && uniqueSellers1h != null ? uniqueBuyers1h + uniqueSellers1h : null;
  const txPerTrader1h =
    totalTx1h != null && totalTraders1h != null && totalTraders1h > 0
      ? totalTx1h / totalTraders1h
      : null;

  const rawImg = String(base.image_url || base.image || "");
  const cleanImg = /^https?:\/\//i.test(rawImg) && !/missing(_[a-z]+)?\.png/i.test(rawImg) ? rawImg : "";

  const row = {
    id: `${network}:${address || a.address || pool.id}`,
    network,
    address,
    coinId: base.coingecko_coin_id ? String(base.coingecko_coin_id) : null,
    pool: a.address || "",
    poolName: a.name || `${symbol} / ?`,
    name: base.name || symbol,
    symbol,
    image: cleanImg,
    dex,
    priceUsd,
    liquidity,
    volume1h,
    volume6h,
    volume24h,
    fdv,
    marketCap,
    liqToFdv,
    turnover,
    change5m,
    change15m,
    change30m,
    change1h,
    change6h,
    change24h,
    created,
    ageHours: age,
    tx24h,
    buys1h,
    sells1h,
    uniqueBuyers1h,
    uniqueSellers1h,
    buyers6h,
    sellers6h,
    txPerTrader1h,
    gtScore,
    isMajor: isMajorOrStable(symbol, address),
    source,
    sources: [source],
  };
  row.trajectory = buildRealTrajectory(row);
  return row;
}

export function unpackPoolFeed(response, source) {
  const inc = new Map((response?.included || []).map((item) => [item.id, item]));
  return (response?.data || [])
    .filter((row) => attrs(row).reserve_in_usd != null)
    .map((row) => normalizePoolRow(row, inc, source));
}

export function dedupePoolRows(rows) {
  const map = new Map();
  for (const row of rows) {
    const network = row.network || "solana";
    const identity = row.address || row.pool;
    if (!identity) continue;
    const key = `${network}:${identity}`;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, row);
      continue;
    }
    const best = (row.liquidity ?? 0) > (prev.liquidity ?? 0) ? row : prev;
    const sources = [...new Set([...(prev.sources || []), ...(row.sources || [])].filter(Boolean))];
    map.set(key, { ...best, sources });
  }
  return [...map.values()];
}

/**
 * Reconstruct authentic relative price points ONLY from real CoinGecko percentage changes.
 * Returns null if fewer than 2 real horizons exist (never fabricates fake waves).
 */
export function buildRealTrajectory(a) {
  const horizons = [
    ["-24h", a.change24h],
    ["-6h", a.change6h],
    ["-1h", a.change1h],
    ["-30m", a.change30m],
    ["-15m", a.change15m],
    ["-5m", a.change5m],
  ];
  const anchors = [];
  for (const [label, pct] of horizons) {
    if (pct != null && 1 + pct / 100 > 0) {
      anchors.push({ label, val: 1 / (1 + pct / 100) });
    }
  }
  anchors.push({ label: "now", val: 1 });
  return anchors.length >= 3 ? anchors : null;
}

/**
 * Normalize CoinGecko token info + top_holders into clean security fields.
 */
export function extractSecurityInfo(infoResp, holdersResp, poolAddress = "") {
  const ia = attrs(infoResp?.data);
  const authorityBool = (v) => {
    if (v === undefined || v === null || v === "" || String(v).toLowerCase() === "unknown") return null;
    const s = String(v).toLowerCase();
    if (["no", "none", "false", "0", "revoked", "disabled"].includes(s)) return false;
    return true;
  };
  const hpRaw = getFirst(ia, ["is_honeypot", "honeypot"]);
  const honeypot =
    hpRaw === true || String(hpRaw).toLowerCase() === "true" || String(hpRaw).toLowerCase() === "yes"
      ? true
      : hpRaw === false || String(hpRaw).toLowerCase() === "false" || String(hpRaw).toLowerCase() === "no"
        ? false
        : null;

  const holderRows =
    holdersResp?.data?.attributes?.holders ||
    (Array.isArray(holdersResp?.data) ? holdersResp.data : []);
  const lpRe = /\bLP\b|liquidity|pool|raydium|orca|meteora|whirlpool|pump\.fun|burn|dead|vault/i;
  let top10ExLp = null;
  if (Array.isArray(holderRows) && holderRows.length) {
    const filtered = holderRows.filter(
      (h) => h.address !== poolAddress && !lpRe.test(`${h.label || ""} ${h.name || ""}`)
    );
    const sum = filtered
      .slice(0, 10)
      .reduce((acc, h) => acc + (numeric(getFirst(attrs(h), ["percentage", "balance_percentage", "percent_of_total_supply"]) ?? h.percentage) || 0), 0);
    if (Number.isFinite(sum) && sum > 0) top10ExLp = Math.min(100, Math.round(sum * 100) / 100);
  }

  const rawTop10Val = numeric(
    getFirst(ia, ["top_10_holders_percentage", "top_holders_percentage", "top_10_holder_percentage"]) ??
      ia.holders?.distribution_percentage?.top_10
  );
  const rawTop10 = rawTop10Val != null ? Math.min(100, rawTop10Val) : null;

  return {
    available: Boolean(infoResp?.data),
    gtScore: numeric(getFirst(ia, ["gt_score", "geckoterminal_score"])),
    gtVerified: Boolean(getFirst(ia, ["gt_verified", "is_verified"])),
    gtCategories: Array.isArray(ia.gt_category_ids) ? ia.gt_category_ids : [],
    mintAuthority: authorityBool(getFirst(ia, ["mint_authority", "mint_authority_address"])),
    freezeAuthority: authorityBool(getFirst(ia, ["freeze_authority", "freeze_authority_address"])),
    honeypot,
    holdersCount: numeric(ia.holders?.count ?? getFirst(ia, ["holder_count", "total_holders"])),
    top10Pct: top10ExLp ?? rawTop10,
    top10ExLp: top10ExLp != null,
    developerPct: numeric(getFirst(ia, ["developer_holding_percentage", "developer_percentage", "dev_holding_percentage"])),
    coingeckoCoinId: ia.coingecko_coin_id || null,
  };
}

/**
 * Evaluate Hard Risk Gates G1–G6.
 * Any "fail" forces verdict = "BLOCKED".
 */
export function evaluateGates(asset, enrichment = {}, opts = {}) {
  const maxSlippagePct = Number(opts.maxSlippagePct ?? 3);
  const sec = enrichment.security || null;
  const rc = enrichment.rugcheck || null;
  const jup = enrichment.jupiter || null;
  const isRwa =
    Boolean(opts.isRwa) ||
    Boolean(sec?.gtCategories?.includes("tokenized-stocks")) ||
    Boolean(asset?.isRwa);

  const gates = [];
  const blockedReasons = [];
  const warnings = [];

  // G1: Contract & Authorities (+ Token-2022 danger checks from RugCheck)
  const dangerousToken2022 = (rc?.risks || []).filter(
    (r) =>
      r.level === "danger" &&
      /permanent.?delegate|transfer.?hook|transfer.?fee|honeypot|freeze|mint/i.test(
        `${r.name} ${r.description || ""}`
      )
  );
  let g1Status = "unknown";
  let g1Detail = "Run deep scan or open tearsheet to verify mint/freeze & Token-2022";
  if (sec?.available || rc?.available) {
    if (sec?.honeypot === true) {
      g1Status = "fail";
      g1Detail = "Flagged as honeypot";
      blockedReasons.push("G1: Flagged as honeypot");
    } else if (!isRwa && (sec?.mintAuthority === true || sec?.freezeAuthority === true)) {
      g1Status = "fail";
      const active = [sec?.mintAuthority ? "Mint" : "", sec?.freezeAuthority ? "Freeze" : ""].filter(Boolean).join(" & ");
      g1Detail = `${active} authority active`;
      blockedReasons.push(`G1: ${active} authority still active`);
    } else if (!isRwa && dangerousToken2022.length > 0) {
      g1Status = "fail";
      g1Detail = dangerousToken2022.map((r) => r.name).join("; ");
      blockedReasons.push(`G1: ${dangerousToken2022[0].name}`);
    } else if (isRwa) {
      g1Status = sec?.gtVerified ? "pass" : "warn";
      g1Detail = "Issuer-controlled RWA token (mint/freeze exempted for compliance)";
      if (g1Status === "warn") warnings.push("G1: RWA issuer not GT-verified");
    } else if (sec?.mintAuthority === false && sec?.freezeAuthority === false) {
      g1Status = "pass";
      g1Detail = rc?.isToken2022
        ? "Mint & Freeze revoked · Token-2022 (no dangerous extensions)"
        : "Mint & Freeze revoked · Standard SPL";
    } else {
      g1Status = "warn";
      g1Detail = "Authority status partially unknown";
      warnings.push("G1: Authority status incomplete");
    }
  }
  gates.push({ id: "G1", name: "Contract & Authorities", status: g1Status, detail: g1Detail, source: "CoinGecko + RugCheck" });

  // G2: Solana LP Lock & RugCheck Risk Matrix
  let g2Status = "unknown";
  let g2Detail = "RugCheck LP lock & risk report not loaded yet";
  if (rc?.available) {
    const dangerRisks = (rc.risks || []).filter((r) => {
      if (r.level !== "danger") return false;
      if (isRwa && /mint|freeze|top.?10|holder/i.test(r.name || "")) return false;
      return true;
    });
    const lp = numeric(rc.lpLockedPct);
    const isFresh = asset.ageHours != null && asset.ageHours < 168;
    if (dangerRisks.length > 0 && /lp|unlocked|rug|liquidity/i.test(dangerRisks.map((d) => d.name).join(" "))) {
      g2Status = "fail";
      g2Detail = `${dangerRisks[0].name}${lp != null ? ` (LP locked ${lp.toFixed(1)}%)` : ""}`;
      blockedReasons.push(`G2: ${dangerRisks[0].name}`);
    } else if (!isRwa && lp != null && isFresh && lp < 50) {
      g2Status = "fail";
      g2Detail = `Fresh pool with only ${lp.toFixed(1)}% LP locked (< 50% threshold)`;
      blockedReasons.push(`G2: Only ${lp.toFixed(1)}% LP locked on <7d pool`);
    } else if (!isRwa && dangerRisks.length > 0) {
      g2Status = "fail";
      g2Detail = dangerRisks.map((d) => d.name).slice(0, 2).join(" · ");
      blockedReasons.push(`G2: RugCheck danger — ${dangerRisks[0].name}`);
    } else if (lp != null && lp < 50) {
      g2Status = "warn";
      g2Detail = `LP locked ${lp.toFixed(1)}% · RugCheck score ${rc.scoreNormalised ?? "n/a"}`;
      warnings.push(`G2: LP locked ${lp.toFixed(1)}%`);
    } else {
      g2Status = "pass";
      g2Detail = `${lp != null ? `LP locked ${lp.toFixed(1)}%` : "No LP danger"} · RugCheck norm ${rc.scoreNormalised ?? "n/a"}`;
    }
  }
  gates.push({ id: "G2", name: "Solana LP & RugCheck", status: g2Status, detail: g2Detail, source: "RugCheck API" });

  // G3: Holder Concentration & Developer Share
  let g3Status = "unknown";
  let g3Detail = "Top-10 holder concentration not loaded yet";
  if (sec?.available) {
    const top10 = sec.top10Pct;
    const dev = sec.developerPct;
    const limit = isRwa ? 90 : 50;
    if (!isRwa && dev != null && dev > 15) {
      g3Status = "fail";
      g3Detail = `Developer holds ${dev.toFixed(1)}% (> 15% limit)`;
      blockedReasons.push(`G3: Dev holding ${dev.toFixed(1)}%`);
    } else if (top10 != null && top10 > limit) {
      g3Status = "fail";
      g3Detail = `Top-10 ${sec.top10ExLp ? "ex-LP " : ""}hold ${top10.toFixed(1)}% (> ${limit}% limit)`;
      blockedReasons.push(`G3: Top-10 concentration ${top10.toFixed(1)}%`);
    } else if (top10 != null && !isRwa && top10 > 35) {
      g3Status = "warn";
      g3Detail = `Top-10 ${sec.top10ExLp ? "ex-LP " : ""}hold ${top10.toFixed(1)}% (elevated)`;
      warnings.push(`G3: Top-10 ${top10.toFixed(1)}%`);
    } else if (top10 != null) {
      g3Status = "pass";
      g3Detail = `Top-10 ${sec.top10ExLp ? "ex-LP " : ""}${top10.toFixed(1)}%${dev != null ? ` · Dev ${dev.toFixed(1)}%` : ""}`;
    } else {
      g3Status = "warn";
      g3Detail = "Top-10 holder percentage unavailable";
      warnings.push("G3: Holder concentration unavailable");
    }
  }
  gates.push({ id: "G3", name: "Concentration & Dev", status: g3Status, detail: g3Detail, source: "CoinGecko Holders" });

  // G4: Wash-Trading & Bot Churn (available immediately from pool row!)
  let g4Status = "pass";
  let g4Detail = "Organic transaction-to-trader ratio";
  const tpt = asset.txPerTrader1h;
  const traders1h =
    asset.uniqueBuyers1h != null && asset.uniqueSellers1h != null
      ? asset.uniqueBuyers1h + asset.uniqueSellers1h
      : null;
  const turn = asset.turnover;
  if (tpt != null && tpt > 15 && (traders1h ?? 999) < 40) {
    g4Status = "fail";
    g4Detail = `Wash pattern: ${tpt.toFixed(1)} tx/trader across only ${traders1h} 1h wallets`;
    blockedReasons.push(`G4: Wash trading (${tpt.toFixed(1)} tx/wallet)`);
  } else if (turn != null && turn > 25 && (asset.uniqueBuyers1h ?? 999) < 30) {
    g4Status = "fail";
    g4Detail = `Extreme turnover ${turn.toFixed(1)}x with thin buyer count (${asset.uniqueBuyers1h} buyers/1h)`;
    blockedReasons.push(`G4: Extreme turnover (${turn.toFixed(1)}x)`);
  } else if ((tpt != null && tpt > 8) || (turn != null && turn > 12)) {
    g4Status = "warn";
    g4Detail = `${tpt != null ? `${tpt.toFixed(1)} tx/trader` : "Turnover"} ${turn != null ? `· ${turn.toFixed(1)}x turnover` : ""}`;
    warnings.push("G4: Elevated turnover/churn");
  } else if (tpt == null && turn == null) {
    g4Status = "warn";
    g4Detail = "1h trader breakdown unavailable";
  } else {
    g4Detail = `${tpt != null ? `${tpt.toFixed(1)} tx/wallet (1h)` : "n/a"} · ${turn != null ? `${turn.toFixed(1)}x turnover` : "n/a"}`;
  }
  gates.push({ id: "G4", name: "Wash-Trade Filter", status: g4Status, detail: g4Detail, source: "CoinGecko Pool Txns" });

  // G5: Low-Float / High-FDV Overhang & Severe Price Collapse (available immediately!)
  let g5Status = "pass";
  let g5Detail = "Healthy pool depth relative to FDV";
  const c24 = numeric(asset.change24h);
  const c6 = numeric(asset.change6h);
  if (!isRwa && ((c24 != null && c24 <= -70) || (c6 != null && c6 <= -60))) {
    const collapseText = c24 != null && c24 <= -70 ? `${c24.toFixed(1)}% 24h` : `${c6.toFixed(1)}% 6h`;
    g5Status = "fail";
    g5Detail = `Severe price collapse (${collapseText})${asset.liqToFdv != null ? ` · Liq/FDV ${(asset.liqToFdv * 100).toFixed(2)}%` : ""}`;
    blockedReasons.push(`G5: Severe collapse (${collapseText})`);
  } else if (asset.liqToFdv == null) {
    g5Status = "warn";
    g5Detail = "FDV unavailable; cannot verify float overhang";
  } else if (!isRwa && asset.liqToFdv < 0.008 && (asset.fdv ?? 0) > 10_000_000) {
    g5Status = "fail";
    g5Detail = `Liq/FDV only ${(asset.liqToFdv * 100).toFixed(2)}% on $${Math.round(asset.fdv / 1e6)}M FDV`;
    blockedReasons.push(`G5: Extreme FDV overhang (Liq/FDV ${(asset.liqToFdv * 100).toFixed(2)}%)`);
  } else if (!isRwa && asset.liqToFdv < 0.02) {
    g5Status = "warn";
    g5Detail = `Thin Liq/FDV (${(asset.liqToFdv * 100).toFixed(2)}%)`;
    warnings.push(`G5: Thin Liq/FDV ${(asset.liqToFdv * 100).toFixed(2)}%`);
  } else {
    g5Detail = `Liq/FDV ${(asset.liqToFdv * 100).toFixed(2)}%`;
  }
  if (!isRwa && c24 != null && c24 <= -45 && g5Status !== "fail") {
    g5Status = "warn";
    g5Detail = `Heavy 24h drawdown (${c24.toFixed(1)}%)${asset.liqToFdv != null ? ` · Liq/FDV ${(asset.liqToFdv * 100).toFixed(2)}%` : ""}`;
    warnings.push(`G5: Heavy 24h drawdown (${c24.toFixed(1)}%)`);
  }
  gates.push({ id: "G5", name: "Valuation / Depth Ratio", status: g5Status, detail: g5Detail, source: "CoinGecko Pool" });

  // G6: Live Jupiter Round-Trip Exit Trap
  let g6Status = "unknown";
  let g6Detail = "Run deep scan or open tearsheet to probe live Jupiter exit route";
  if (jup?.probed) {
    if (!jup.buyable || !jup.sellable) {
      g6Status = "fail";
      g6Detail = jup.error || "No two-way Jupiter swap route (possible sell-block)";
      blockedReasons.push("G6: Unsellable on Jupiter");
    } else if (jup.hiddenTaxPct > 4) {
      g6Status = "fail";
      g6Detail = `Hidden transfer/sell friction ~${jup.hiddenTaxPct.toFixed(1)}% (RT ${jup.roundTripLossPct.toFixed(2)}%)`;
      blockedReasons.push(`G6: Hidden tax/friction ${jup.roundTripLossPct.toFixed(1)}%`);
    } else if (jup.roundTripLossPct > 15) {
      g6Status = "fail";
      g6Detail = `Severe ${jup.roundTripLossPct.toFixed(2)}% round-trip loss at $${jup.usdAmount}`;
      blockedReasons.push(`G6: ${jup.roundTripLossPct.toFixed(1)}% round-trip slippage`);
    } else if (jup.roundTripLossPct > maxSlippagePct) {
      g6Status = "warn";
      g6Detail = `RT friction ${jup.roundTripLossPct.toFixed(2)}% exceeds ${maxSlippagePct}% budget (size down)`;
      warnings.push(`G6: Slippage ${jup.roundTripLossPct.toFixed(2)}% > ${maxSlippagePct}%`);
    } else {
      g6Status = "pass";
      g6Detail = `RT friction ${jup.roundTripLossPct.toFixed(2)}% at $${jup.usdAmount} (sellable)`;
    }
  }
  gates.push({ id: "G6", name: "Jupiter Exit Execution", status: g6Status, detail: g6Detail, source: "Jupiter v1 Quote" });

  const hasFail = gates.some((g) => g.status === "fail");
  const deepUnverified = g1Status === "unknown" && g2Status === "unknown" && g6Status === "unknown";
  let verdict = "PASS";
  if (hasFail) verdict = "BLOCKED";
  else if (
    deepUnverified ||
    g6Status === "warn" ||
    (!isRwa && c24 != null && c24 <= -45) ||
    warnings.length >= 2 ||
    (g1Status === "unknown" && g6Status === "unknown")
  ) verdict = "CAUTION";

  return { verdict, gates, blockedReasons, warnings };
}

/**
 * Parse CoinGecko top_traders + top_holders + optional wallet PnLs into Smart Money verdict.
 */
export function analyzeSmartMoney(tradersResp, holdersResp, walletPnls = {}, tokenAddress = "", isRwa = false) {
  const rows = tradersResp?.data?.attributes?.traders || [];
  if (!tradersResp?.data) {
    return { available: false, score: 50, verdict: "none", summaryText: "Top-trader data unavailable or not yet loaded.", wallets: [] };
  }
  const holderRows = holdersResp?.data?.attributes?.holders || (Array.isArray(holdersResp?.data) ? holdersResp.data : []);
  const heldMap = new Map(holderRows.map((h) => [h.address, numeric(h.amount ?? attrs(h).amount) || 0]));

  const botCutoff = isRwa ? 5000 : 1500;
  const normalized = rows.map((t) => {
    const buys = Number(t.total_buy_count || 0);
    const sells = Number(t.total_sell_count || 0);
    const bal = numeric(t.token_balance) ?? 0;
    const heldBal = heldMap.get(t.address) || 0;
    return {
      address: t.address,
      realizedUsd: numeric(t.realized_pnl_usd) || 0,
      unrealizedUsd: numeric(t.unrealized_pnl_usd),
      balance: bal > 0 ? bal : heldBal,
      buys,
      sells,
      botTag: /bot|market.?maker|mev/i.test(`${t.type || ""} ${t.label || ""}`),
    };
  });

  const realTraders = normalized.filter((r) => !r.botTag && r.buys > 0 && r.buys + r.sells <= botCutoff);
  const profitable = realTraders.filter((r) => r.realizedUsd > 0);
  const picked = profitable.slice(0, 5).map((r) => {
    const pnl = walletPnls[r.address]?.data?.attributes || null;
    const stats = pnl?.token_stats || [];
    const tokenStat = stats.find((s) => s.address?.toLowerCase() === tokenAddress.toLowerCase());
    const open = r.balance > 0 || (tokenStat && numeric(tokenStat.unrealized_pnl_usd) != null);
    const stance = open ? (r.buys > r.sells * 1.5 ? "accumulating" : "holding") : r.sells > 0 ? "exited" : "holding";
    let label = "profitable";
    if (pnl) {
      const sold = stats.filter((s) => (s.total_sell_count || 0) > 0);
      const wins = sold.filter((s) => (numeric(s.realized_pnl_usd) || 0) > 0).length;
      const wr = sold.length ? wins / sold.length : 0;
      const tot = numeric(pnl.total_realized_pnl_usd) || 0;
      if ((pnl.total_tokens || 0) > 3000) label = "high_churn";
      else if (sold.length >= 5 && wr >= 0.6 && tot > 0) label = "proven_trader";
      else if (tot <= 0) label = "unprofitable";
    }
    return {
      address: r.address,
      tokenRealizedUsd: r.realizedUsd,
      buys: r.buys,
      sells: r.sells,
      stance,
      open,
      label,
      walletRealizedUsd: pnl ? numeric(pnl.total_realized_pnl_usd) : null,
    };
  });

  if (!picked.length) {
    return {
      available: true,
      score: 45,
      verdict: "none",
      summaryText: `No non-bot profitable top traders (${normalized.length} raw rows scanned).`,
      scanned: normalized.length,
      likelyBots: normalized.filter((r) => r.botTag || r.buys + r.sells > botCutoff).length,
      wallets: [],
    };
  }

  const stillIn = picked.filter((w) => w.stance !== "exited").length;
  const adding = picked.filter((w) => w.stance === "accumulating").length;
  const exited = picked.length - stillIn;
  let verdict = "split";
  let summaryText = `Smart money split: ${stillIn}/${picked.length} profitable traders still holding, ${exited} exited.`;
  if (stillIn === 0) {
    verdict = "exited";
    summaryText = `Smart money exited: all ${picked.length} top profitable traders closed out.`;
  } else if (exited === 0 && adding > 0) {
    verdict = "buying";
    summaryText = `Smart money net buying: ${adding}/${picked.length} profitable traders accumulating, 0 exited.`;
  } else if (exited === 0) {
    verdict = "holding";
    summaryText = `Smart money holding: ${stillIn}/${picked.length} profitable traders remain positioned.`;
  }

  const stancePts = { accumulating: 1, holding: 0.5, exited: -1 };
  const avgStance = picked.reduce((s, w) => s + (stancePts[w.stance] || 0), 0) / picked.length;
  const holdBonus = realTraders.length ? (realTraders.filter((r) => r.balance > 0).length / realTraders.length) * 30 : 15;
  const score = Math.round(clamp(50 + avgStance * 35 + (holdBonus - 15)));

  return {
    available: true,
    score,
    verdict,
    summaryText,
    scanned: normalized.length,
    likelyBots: normalized.filter((r) => r.botTag || r.buys + r.sells > botCutoff).length,
    wallets: picked,
  };
}

/**
 * Summarize 7-day holder chart (`[[iso, count], ...]`) into growth metrics.
 */
export function summarizeHoldersChart(resp) {
  const list = resp?.data?.attributes?.token_holders_list;
  if (!Array.isArray(list) || list.length < 2) return null;
  const clean = list
    .map(([t, c]) => ({ at: t, ts: Date.parse(t), count: Number(c) }))
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.count) && p.count >= 0)
    .sort((a, b) => a.ts - b.ts);
  if (clean.length < 2) return null;

  const start = clean[0].count;
  const end = clean[clean.length - 1].count;
  const startAt = clean[0].at;
  const endAt = clean[clean.length - 1].at;
  const netPct = start > 0 ? ((end - start) / start) * 100 : null;

  // Detect abrupt single-burst holder sprays (<= 2h window jump >= +30% and >= +50 holders)
  let maxJumpPct = 0;
  let maxJumpAbs = 0;
  let maxJumpAt = null;
  let afterIdx = -1;
  let left = 0;
  for (let i = 1; i < clean.length; i++) {
    while (left < i - 1 && clean[i].ts - clean[left].ts > 7_200_000) left++;
    const base = clean[left].count;
    const diff = clean[i].count - base;
    if (base > 0 && diff > 0) {
      const pct = (diff / base) * 100;
      if (pct > maxJumpPct) {
        maxJumpPct = pct;
        maxJumpAbs = diff;
        maxJumpAt = clean[i].at;
        afterIdx = i;
      }
    }
  }

  let spikeAnomaly = { detected: false };
  if (maxJumpPct >= 30 && maxJumpAbs >= 50 && afterIdx >= 0) {
    const postBase = clean[afterIdx].count;
    const postGrowthPct = postBase > 0 ? ((end - postBase) / postBase) * 100 : 0;
    const tailShare = (clean.length - 1 - afterIdx) / Math.max(1, clean.length - 1);
    spikeAnomaly = {
      detected: true,
      jumpPct: Math.round(maxJumpPct * 10) / 10,
      jumpAbs: maxJumpAbs,
      at: maxJumpAt,
      postGrowthPct: Math.round(postGrowthPct * 10) / 10,
      flatAfter: tailShare >= 0.2 && Math.abs(postGrowthPct) < 8,
    };
  }

  // Downsample to ~48 points while preserving spike endpoints
  const step = Math.max(1, Math.floor(clean.length / 48));
  const sampled = clean
    .filter((_, i) => i % step === 0 || i === clean.length - 1 || i === afterIdx || i === afterIdx - 1)
    .map(({ at, ts, count }) => ({ at, ts, count }));

  let upSteps = 0;
  for (let i = 1; i < sampled.length; i++) if (sampled[i].count >= sampled[i - 1].count) upSteps++;
  const monotonicRatio = sampled.length > 1 ? upSteps / (sampled.length - 1) : 0.5;
  return { points: sampled, rawCount: clean.length, start, end, startAt, endAt, netPct, monotonicRatio, spikeAnomaly };
}

/**
 * Full 4-pillar Quality Score + Hard Gates + Data Coverage.
 */
export function scoreAssetV2(asset, enrichment = {}, weights = DEFAULT_WEIGHTS, opts = {}) {
  const sec = enrichment.security || null;
  const rc = enrichment.rugcheck || null;
  const jup = enrichment.jupiter || null;
  const hc = enrichment.holdersSummary || null;
  const sm = enrichment.smartMoney || null;

  // 1. Organic Demand & Holder Growth (Anti-FOMO curve)
  const b1 = asset.uniqueBuyers1h ?? 0;
  const s1 = asset.uniqueSellers1h ?? 0;
  const total1h = b1 + s1;
  const buyShare1h = total1h > 0 ? b1 / total1h : null;
  const breadth = total1h > 0 ? clamp((Math.log10(total1h) / Math.log10(500)) * 100) : null;
  const balanceScore = buyShare1h != null ? clamp(((buyShare1h - 0.3) / 0.4) * 100) : null;

  // Anti-FOMO curve on 6h price change: sweet spot [+5%, +55%], penalize > +150% overextension
  let fomoScore = null;
  let overextended = false;
  if (asset.change6h != null) {
    const c = asset.change6h;
    if (c >= 5 && c <= 55) fomoScore = 88;
    else if (c > 55 && c <= 120) fomoScore = clamp(88 - (c - 55) * 0.6, 45, 88);
    else if (c > 120) {
      fomoScore = clamp(45 - (c - 120) * 0.25, 15, 45);
      overextended = true;
    } else if (c >= -5 && c < 5) fomoScore = 65 + c * 2;
    else fomoScore = clamp(55 + c * 0.9, 10, 55);
  }

  let holderGrowthScore = null;
  if (hc && hc.netPct != null) {
    const growthPart = clamp(50 + hc.netPct * 2.5, 10, 98);
    const monoPart = hc.monotonicRatio * 100;
    holderGrowthScore = 0.6 * growthPart + 0.4 * monoPart;
    if (hc.spikeAnomaly?.detected) holderGrowthScore = Math.min(35, holderGrowthScore);
  }

  const demandParts = [
    [balanceScore, 0.3],
    [breadth, 0.25],
    [fomoScore, 0.25],
    [holderGrowthScore, 0.2],
  ].filter(([v]) => v != null);
  let demandScore = demandParts.length
    ? Math.round(
        demandParts.reduce((s, [v, w]) => s + v * w, 0) /
          demandParts.reduce((s, [, w]) => s + w, 0)
      )
    : 50;
  if (asset.change24h != null && asset.change24h <= -70) {
    demandScore = Math.min(demandScore, 20);
  } else if (asset.change24h != null && asset.change24h <= -45) {
    demandScore = Math.min(demandScore, 40);
  }

  // 2. Valuation & Depth Health (actually uses FDV & Liq/FDV!)
  const depthScore = asset.liquidity > 0 ? clamp((Math.log10(asset.liquidity) - 3.3) * 32) : 0;
  let liqFdvScore = 50;
  if (asset.liqToFdv != null) {
    const r = asset.liqToFdv;
    if (r >= 0.05 && r <= 0.35) liqFdvScore = 95;
    else if (r > 0.35) liqFdvScore = 82;
    else if (r >= 0.02) liqFdvScore = 70;
    else if (r >= 0.008) liqFdvScore = 40;
    else liqFdvScore = 15;
  }
  let turnScore = 50;
  if (asset.turnover != null) {
    const t = asset.turnover;
    if (t >= 0.3 && t <= 6) turnScore = 90;
    else if (t > 6 && t <= 12) turnScore = 65;
    else if (t > 12) turnScore = clamp(65 - (t - 12) * 2.5, 15, 65);
    else turnScore = clamp((t / 0.3) * 75, 20, 75);
  }
  const valuationScore = Math.round(0.45 * depthScore + 0.3 * liqFdvScore + 0.25 * turnScore);

  // 3. Execution & Anti-Rug Resilience
  const gtVal = sec?.gtScore ?? asset.gtScore;
  const gtPart = gtVal != null ? clamp(gtVal) : null;
  const rcPart = rc?.available && rc.scoreNormalised != null ? clamp(100 - rc.scoreNormalised) : null;
  const lpPart = rc?.available && rc.lpLockedPct != null ? clamp(rc.lpLockedPct) : null;
  let execPart = null;
  if (jup?.probed) {
    if (!jup.sellable) execPart = 0;
    else execPart = clamp(100 - jup.roundTripLossPct * 8);
  }
  const resParts = [
    [gtPart, 0.3],
    [rcPart, 0.25],
    [lpPart, 0.2],
    [execPart, 0.25],
  ].filter(([v]) => v != null);
  const resilienceScore = resParts.length
    ? Math.round(
        resParts.reduce((s, [v, w]) => s + v * w, 0) /
          resParts.reduce((s, [, w]) => s + w, 0)
      )
    : 45;

  // 4. Smart Money Conviction
  const smartScore = sm?.available ? sm.score : 50;

  // Data Coverage (0–100)
  const checks = [
    asset.liquidity != null,
    asset.volume24h != null,
    asset.fdv != null,
    asset.txPerTrader1h != null,
    gtVal != null,
    sec?.available && sec.mintAuthority != null,
    sec?.available && sec.top10Pct != null,
    Boolean(rc?.available),
    Boolean(jup?.probed),
    Boolean(hc),
  ];
  const confidence = Math.round((checks.filter(Boolean).length / checks.length) * 100);

  const w = { ...DEFAULT_WEIGHTS, ...weights };
  const wSum = (w.demand || 0) + (w.valuation || 0) + (w.resilience || 0) + (w.smart || 0) || 100;
  const qualityScore = Math.round(
    clamp(
      (demandScore * w.demand +
        valuationScore * w.valuation +
        resilienceScore * w.resilience +
        smartScore * w.smart) /
        wSum
    )
  );

  const gateResult = evaluateGates(asset, enrichment, opts);
  const hasRealDeep = Boolean(sec?.available || rc?.available || jup?.probed);
  if (hasRealDeep && confidence < 55 && gateResult.verdict === "PASS") {
    gateResult.verdict = "CAUTION";
    gateResult.warnings.push(`Data coverage ${confidence}% (< 55%)`);
  }

  return {
    ...asset,
    ohlcvCloses: asset.ohlcvCloses || null,
    overextended,
    scores: {
      demand: demandScore,
      valuation: valuationScore,
      resilience: resilienceScore,
      smart: smartScore,
      quality: qualityScore,
      confidence,
    },
    verdict: gateResult.verdict,
    gates: gateResult.gates,
    blockedReasons: gateResult.blockedReasons,
    warnings: gateResult.warnings,
    security: sec,
    rugcheck: rc,
    jupiter: jup,
    holdersSummary: hc,
    smartMoney: sm,
  };
}
