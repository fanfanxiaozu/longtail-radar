/**
 * Live Jupiter Quote v1 round-trip execution simulator & slippage ladder.
 * Uses public Jupiter lite-api (zero API key required).
 */

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_DECIMALS = 6;
const JUP_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";

const quoteCache = new Map();
const QUOTE_TTL_MS = 20_000;

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "LongTailRadar/2.0" },
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    const err = new Error(`Jupiter HTTP ${res.status}: ${txt.slice(0, 240)}`);
    err.status = res.status;
    try {
      const parsed = JSON.parse(txt);
      err.errorCode = parsed?.errorCode || null;
      err.jupError = parsed?.error || null;
    } catch {}
    throw err;
  }
  return await res.json();
}

function formatJupiterError(err) {
  const code = String(err?.errorCode || "").toUpperCase();
  const msg = String(err?.jupError || err?.message || "");
  if (
    code === "ROUTE_PLAN_DOES_NOT_CONSUME_ALL_THE_AMOUNT" ||
    /does not consume all the amount|ROUTE_PLAN_DOES_NOT_CON|exceeds|too large/i.test(msg)
  ) {
    return "Size exceeds instant DEX depth (split exit required)";
  }
  if (code === "TOKEN_NOT_TRADABLE" || /not tradable/i.test(msg)) {
    return "Not tradable on Jupiter (dead pool / delisted)";
  }
  if (
    code === "NO_ROUTES_FOUND" ||
    code === "COULD_NOT_FIND_ANY_ROUTE" ||
    /no routes found|could not find any route/i.test(msg)
  ) {
    return "No active DEX liquidity route (illiquid / drained)";
  }
  if (code === "CIRCULAR_ARBITRAGE_IS_DISABLED") {
    return "Unsupported swap route";
  }
  if (err?.status === 429 || /429|rate limit/i.test(msg)) {
    return "Jupiter rate-limited — retry shortly";
  }
  if (err?.name === "TimeoutError" || /abort|timed? ?out/i.test(msg)) {
    return "Jupiter quote timed out";
  }
  if (err?.jupError) {
    return String(err.jupError).slice(0, 120);
  }
  return "DEX quote unavailable";
}

/**
 * Simulate USDC -> tokenMint -> USDC round-trip at `usdAmount`.
 */
export async function simulateRoundTrip(tokenMint, usdAmount = 2000, slippageBps = 500) {
  const amt = Math.max(50, Math.round(Number(usdAmount) || 2000));
  const key = `${tokenMint}:${amt}:${slippageBps}`;
  const cached = quoteCache.get(key);
  if (cached && cached.until > Date.now()) {
    return { ...cached.data, cached: true };
  }

  if (!tokenMint || tokenMint === USDC_MINT) {
    const trivial = {
      probed: true,
      usdAmount: amt,
      buyable: true,
      sellable: true,
      outTokenAmount: String(amt * 10 ** USDC_DECIMALS),
      backUsd: amt,
      roundTripLossPct: 0,
      buyImpactPct: 0,
      sellImpactPct: 0,
      hiddenTaxPct: 0,
      effectiveBuyPriceUsd: 1,
      routes: ["USDC"],
      error: null,
    };
    return trivial;
  }

  const inRaw = Math.round(amt * 10 ** USDC_DECIMALS);
  const baseOut = {
    probed: true,
    usdAmount: amt,
    buyable: false,
    sellable: false,
    outTokenAmount: null,
    backUsd: null,
    roundTripLossPct: null,
    buyImpactPct: null,
    sellImpactPct: null,
    hiddenTaxPct: 0,
    effectiveBuyPriceUsd: null,
    routes: [],
    error: null,
  };

  try {
    const buyUrl = `${JUP_QUOTE_URL}?inputMint=${USDC_MINT}&outputMint=${encodeURIComponent(tokenMint)}&amount=${inRaw}&slippageBps=${slippageBps}`;
    const buy = await fetchJson(buyUrl);
    if (!buy?.outAmount || Number(buy.outAmount) <= 0) {
      baseOut.error = "No Jupiter buy route";
      quoteCache.set(key, { data: baseOut, until: Date.now() + QUOTE_TTL_MS });
      return baseOut;
    }

    baseOut.buyable = true;
    baseOut.outTokenAmount = String(buy.outAmount);
    baseOut.buyImpactPct = Math.abs(Number(buy.priceImpactPct || 0)) * 100;
    const buyRoutes = (buy.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean);

    const sellUrl = `${JUP_QUOTE_URL}?inputMint=${encodeURIComponent(tokenMint)}&outputMint=${USDC_MINT}&amount=${encodeURIComponent(buy.outAmount)}&slippageBps=${slippageBps}`;
    let sell;
    try {
      sell = await fetchJson(sellUrl);
    } catch (sellErr) {
      baseOut.sellable = false;
      baseOut.routes = [...new Set(buyRoutes)];
      baseOut.error = formatJupiterError(sellErr);
      quoteCache.set(key, { data: baseOut, until: Date.now() + QUOTE_TTL_MS });
      return baseOut;
    }

    if (!sell?.outAmount || Number(sell.outAmount) <= 0) {
      baseOut.sellable = false;
      baseOut.routes = [...new Set(buyRoutes)];
      baseOut.error = "Sell quote returned zero USDC";
      quoteCache.set(key, { data: baseOut, until: Date.now() + QUOTE_TTL_MS });
      return baseOut;
    }

    const backUsd = Number(sell.outAmount) / 10 ** USDC_DECIMALS;
    const sellImpactPct = Math.abs(Number(sell.priceImpactPct || 0)) * 100;
    const roundTripLossPct = Math.max(0, (1 - backUsd / amt) * 100);
    // Estimate unexplained friction beyond reported price impact + ~0.6% standard swap fees
    const hiddenTaxPct = Math.max(0, roundTripLossPct - (baseOut.buyImpactPct + sellImpactPct) - 0.6);
    const sellRoutes = (sell.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean);

    const result = {
      ...baseOut,
      sellable: true,
      backUsd: Math.round(backUsd * 100) / 100,
      roundTripLossPct: Math.round(roundTripLossPct * 1000) / 1000,
      buyImpactPct: Math.round(baseOut.buyImpactPct * 1000) / 1000,
      sellImpactPct: Math.round(sellImpactPct * 1000) / 1000,
      hiddenTaxPct: Math.round(hiddenTaxPct * 1000) / 1000,
      routes: [...new Set([...buyRoutes, ...sellRoutes])],
      error: null,
    };
    quoteCache.set(key, { data: result, until: Date.now() + QUOTE_TTL_MS });
    return result;
  } catch (err) {
    baseOut.error = formatJupiterError(err);
    quoteCache.set(key, { data: baseOut, until: Date.now() + 10_000 });
    return baseOut;
  }
}

/**
 * Simulate selling an existing token balance (`rawAmount` in base units) to USDC.
 */
export async function simulateSellExit(tokenMint, rawAmount, slippageBps = 500) {
  if (!tokenMint || !rawAmount || Number(rawAmount) <= 0) {
    return { sellable: false, error: "Invalid balance" };
  }
  if (tokenMint === USDC_MINT) {
    return { sellable: true, outUsd: Number(rawAmount) / 1e6, priceImpactPct: 0, routes: ["USDC"] };
  }
  try {
    const sellUrl = `${JUP_QUOTE_URL}?inputMint=${encodeURIComponent(tokenMint)}&outputMint=${USDC_MINT}&amount=${encodeURIComponent(String(rawAmount))}&slippageBps=${slippageBps}`;
    const sell = await fetchJson(sellUrl);
    if (!sell?.outAmount || Number(sell.outAmount) <= 0) {
      return { sellable: false, outUsd: 0, priceImpactPct: null, error: "No exit route" };
    }
    return {
      sellable: true,
      outUsd: Number(sell.outAmount) / 10 ** USDC_DECIMALS,
      priceImpactPct: Math.round(Math.abs(Number(sell.priceImpactPct || 0)) * 100000) / 1000,
      routes: [...new Set((sell.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean))],
      error: null,
    };
  } catch (err) {
    const depthExceeded =
      err?.errorCode === "ROUTE_PLAN_DOES_NOT_CONSUME_ALL_THE_AMOUNT" ||
      /does not consume all the amount|ROUTE_PLAN_DOES_NOT_CON|exceeds|too large/i.test(err?.message || "");
    return {
      sellable: false,
      depthExceeded,
      outUsd: 0,
      priceImpactPct: null,
      error: depthExceeded ? "Size exceeds instant DEX depth (split exit required)" : formatJupiterError(err),
    };
  }
}

/**
 * Probe 4+ size tiers ($500, $2K, $5K, $10K, plus custom targetUsd) and compute Safe Max Size.
 */
export async function probeLiquidityLadder(tokenMint, targetUsd = 2000, maxSlippagePct = 3) {
  const tiers = [...new Set([500, 2000, 5000, 10000, Math.round(Number(targetUsd) || 2000)])]
    .filter((n) => n >= 50)
    .sort((a, b) => a - b);

  // Run sequentially in pairs to stay polite to Jupiter lite-api
  const results = [];
  for (let i = 0; i < tiers.length; i += 2) {
    const batch = tiers.slice(i, i + 2);
    const res = await Promise.all(batch.map((amt) => simulateRoundTrip(tokenMint, amt)));
    results.push(...res);
  }

  const targetResult = results.find((r) => r.usdAmount === Math.round(Number(targetUsd) || 2000)) || results[0];
  let safeMaxSizeUsd = 0;

  const valid = results.filter((r) => r.buyable && r.sellable && r.roundTripLossPct != null);
  if (valid.length) {
    const budget = Number(maxSlippagePct) || 3;
    const within = valid.filter((r) => r.roundTripLossPct <= budget);
    if (within.length === 0) {
      // Scale proportionally below smallest tier if close, else 0
      const smallest = valid[0];
      if (smallest.roundTripLossPct > 0 && smallest.roundTripLossPct < budget * 2) {
        safeMaxSizeUsd = Math.max(0, Math.round((smallest.usdAmount * budget) / smallest.roundTripLossPct));
      } else {
        safeMaxSizeUsd = 0;
      }
    } else if (within.length === valid.length) {
      safeMaxSizeUsd = valid[valid.length - 1].usdAmount;
    } else {
      const lo = within[within.length - 1];
      const hi = valid[within.length];
      if (hi && hi.roundTripLossPct > lo.roundTripLossPct) {
        const frac = (budget - lo.roundTripLossPct) / (hi.roundTripLossPct - lo.roundTripLossPct);
        safeMaxSizeUsd = Math.round(lo.usdAmount + frac * (hi.usdAmount - lo.usdAmount));
      } else {
        safeMaxSizeUsd = lo.usdAmount;
      }
    }
  }

  return {
    mint: tokenMint,
    targetUsd: Math.round(Number(targetUsd) || 2000),
    maxSlippagePct: Number(maxSlippagePct) || 3,
    safeMaxSizeUsd,
    targetQuote: targetResult,
    ladder: results,
  };
}
