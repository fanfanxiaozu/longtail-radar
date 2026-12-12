/**
 * Survivorship-Free OHLCV Cohort Auditor.
 * Tracks discovered Solana pools (never pruning pools that fall off trending lists),
 * resolves forward/historical outcomes directly via CoinGecko pool OHLCV candles,
 * deducts realistic DEX fee + slippage friction, and produces an A/B comparison
 * of Unfiltered Discovery vs Hard-Gate Protected selection.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

function rankValues(values) {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const ranks = new Array(values.length);
  for (let i = 0; i < order.length; ) {
    let j = i + 1;
    while (j < order.length && order[j].value === order[i].value) j++;
    const rank = (i + j - 1) / 2;
    for (let k = i; k < j; k++) ranks[order[k].index] = rank;
    i = j;
  }
  return ranks;
}

export function spearman(xs, ys) {
  if (xs.length < 4 || xs.length !== ys.length) return null;
  const a = rankValues(xs);
  const b = rankValues(ys);
  const meanA = a.reduce((s, x) => s + x, 0) / a.length;
  const meanB = b.reduce((s, x) => s + x, 0) / b.length;
  const cov = a.reduce((s, x, i) => s + (x - meanA) * (b[i] - meanB), 0);
  const denA = Math.sqrt(a.reduce((s, x) => s + (x - meanA) ** 2, 0));
  const denB = Math.sqrt(b.reduce((s, x) => s + (x - meanB) ** 2, 0));
  return denA && denB ? Math.round((cov / (denA * denB)) * 1000) / 1000 : 0;
}

function median(arr) {
  if (!arr.length) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mean(arr) {
  if (!arr.length) return null;
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

export function estimateFrictionPct(liquidityUsd, tradeSizeUsd = 2000) {
  const liq = Math.max(1000, Number(liquidityUsd) || 10000);
  const size = Math.max(100, Number(tradeSizeUsd) || 2000);
  // 0.50% standard DEX fees (buy+sell) + simplified CPMM/CLMM round-trip price impact
  const impact = Math.min(0.25, (2 * size) / liq);
  return Math.round((0.005 + impact) * 10000) / 10000;
}

export function computeOhlcvMetrics(ohlcvList, entryPriceOverride, liquidityUsd, tradeSizeUsd = 2000, afterMs = 0) {
  if (!Array.isArray(ohlcvList) || ohlcvList.length < 2) return null;
  const sorted = ohlcvList
    .map((c) => ({
      tsMs: Number(c[0]) * 1000,
      open: Number(c[1]),
      high: Number(c[2]),
      low: Number(c[3]),
      close: Number(c[4]),
      volume: Number(c[5] || 0),
    }))
    .filter((c) => Number.isFinite(c.tsMs) && c.close > 0 && c.low > 0)
    .sort((a, b) => a.tsMs - b.tsMs);

  const windowCandles = afterMs > 0 ? sorted.filter((c) => c.tsMs >= afterMs - 3600_000) : sorted.slice(-25);
  const series = windowCandles.length >= 2 ? windowCandles : sorted;
  if (series.length < 2) return null;

  const first = series[0];
  const p0 = entryPriceOverride > 0 ? entryPriceOverride : first.open > 0 ? first.open : first.close;
  if (!(p0 > 0)) return null;

  const p1h = series[Math.min(1, series.length - 1)].close;
  const p6h = series[Math.min(6, series.length - 1)].close;
  const pEnd = series[series.length - 1].close;

  // Compute max drawdown from entry or subsequent intraday peak
  let peak = p0;
  let maxDd = 0;
  let minLow = p0;
  for (const c of series) {
    if (c.high > peak) peak = c.high;
    if (c.low < minLow) minLow = c.low;
    const ddFromPeak = (c.low - peak) / peak;
    if (ddFromPeak < maxDd) maxDd = ddFromPeak;
  }
  const ddFromEntry = (minLow - p0) / p0;
  const worstDd = Math.max(-1, Math.min(maxDd, ddFromEntry));

  const r1h = p1h / p0 - 1;
  const r6h = p6h / p0 - 1;
  const r24h = pEnd / p0 - 1;
  const friction = estimateFrictionPct(liquidityUsd, tradeSizeUsd);
  const netR24h = Math.max(-1, r24h - friction);
  const collapsed = worstDd <= -0.6 || r24h <= -0.7;

  return {
    at: Date.now(),
    candlesCount: series.length,
    entryPriceUsd: p0,
    latestPriceUsd: pEnd,
    r1h: Math.round(r1h * 10000) / 10000,
    r6h: Math.round(r6h * 10000) / 10000,
    r24h: Math.round(r24h * 10000) / 10000,
    maxDrawdown24h: Math.round(worstDd * 10000) / 10000,
    estFriction: friction,
    netR24h: Math.round(netR24h * 10000) / 10000,
    collapsed,
  };
}

function statsForGroup(items) {
  if (!items.length) {
    return {
      count: 0,
      rugCollapseRate: null,
      winRate: null,
      medianNet24h: null,
      meanNet24h: null,
      avgMaxDrawdown: null,
    };
  }
  const nets = items.map((i) => i.resolved.netR24h).filter(Number.isFinite);
  const dds = items.map((i) => i.resolved.maxDrawdown24h).filter(Number.isFinite);
  const collapsed = items.filter((i) => i.resolved.collapsed).length;
  const wins = nets.filter((v) => v > 0).length;
  return {
    count: items.length,
    rugCollapseRate: Math.round((collapsed / items.length) * 1000) / 10,
    winRate: nets.length ? Math.round((wins / nets.length) * 1000) / 10 : null,
    medianNet24h: nets.length ? Math.round(median(nets) * 1000) / 10 : null,
    meanNet24h: nets.length ? Math.round(mean(nets) * 1000) / 10 : null,
    avgMaxDrawdown: dds.length ? Math.round(mean(dds) * 1000) / 10 : null,
  };
}

export function summarizeAuditReport(entries = [], meta = {}) {
  const resolved = entries.filter((e) => e.resolved && Number.isFinite(e.resolved.netR24h));
  const gateCleared = resolved.filter((e) => e.entryVerdict !== "BLOCKED");
  const gatePass = resolved.filter((e) => e.entryVerdict === "PASS");
  const gateBlocked = resolved.filter((e) => e.entryVerdict === "BLOCKED");

  const worstBlocked = [...gateBlocked]
    .sort((a, b) => (a.resolved.maxDrawdown24h ?? 0) - (b.resolved.maxDrawdown24h ?? 0))
    .slice(0, 10);

  const bestCleared = [...gateCleared]
    .sort((a, b) => (b.resolved.netR24h ?? -1) - (a.resolved.netR24h ?? -1))
    .slice(0, 8);

  const nets = resolved.map((e) => e.resolved.netR24h);
  const rankIC = {
    sampleSize: resolved.length,
    demand: spearman(resolved.map((e) => e.entryScores?.demand ?? 50), nets),
    valuation: spearman(resolved.map((e) => e.entryScores?.valuation ?? 50), nets),
    resilience: spearman(resolved.map((e) => e.entryScores?.resilience ?? 50), nets),
    quality: spearman(resolved.map((e) => e.entryScores?.quality ?? 50), nets),
  };

  return {
    updatedAt: meta.updatedAt || Date.now(),
    source: meta.source || "live-cohort",
    note:
      meta.note ||
      "Survivorship-free cohort: includes pools that later crashed or dropped off trending lists, settled via CoinGecko hourly pool OHLCV net of estimated DEX fees & slippage.",
    totalTracked: entries.length,
    resolvedCount: resolved.length,
    abComparison: {
      unfiltered: statsForGroup(resolved),
      gateCleared: statsForGroup(gateCleared),
      gatePassOnly: statsForGroup(gatePass),
      gateBlocked: statsForGroup(gateBlocked),
    },
    worstBlocked,
    bestCleared,
    rankIC,
    recentEntries: [...resolved].sort((a, b) => (b.resolved?.at || 0) - (a.resolved?.at || 0)).slice(0, 30),
  };
}

export class CohortAuditor {
  constructor({ cohortFile, baselineFile }) {
    this.cohortFile = cohortFile;
    this.baselineFile = baselineFile;
    this.entries = new Map();
    this.updatedAt = null;
    this.writeQueue = Promise.resolve();
    this.ready = this.load();
  }

  async load() {
    try {
      const raw = await readFile(this.cohortFile, "utf8");
      const parsed = JSON.parse(raw);
      for (const item of parsed.entries || []) {
        if (item?.id) this.entries.set(item.id, item);
      }
      this.updatedAt = parsed.updatedAt || Date.now();
      if (this.entries.size > 0) return;
    } catch {
      // Fallback to committed baseline snapshot on fresh clone / deploy
    }
    try {
      const baseRaw = await readFile(this.baselineFile, "utf8");
      const base = JSON.parse(baseRaw);
      for (const item of base.entries || []) {
        if (item?.id) this.entries.set(item.id, item);
      }
      this.updatedAt = base.updatedAt || Date.now();
    } catch {
      // Empty baseline until first live seed
    }
  }

  async persist() {
    await this.ready;
    const now = Date.now();
    const arr = [...this.entries.values()]
      .filter((e) => now - (e.capturedAt || 0) <= 30 * 24 * 60 * 60_000)
      .slice(-500);
    this.entries = new Map(arr.map((e) => [e.id, e]));
    this.updatedAt = now;
    const payload = JSON.stringify({ updatedAt: now, entries: arr }, null, 2);
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.cohortFile), { recursive: true });
      const tmp = `${this.cohortFile}.tmp`;
      await writeFile(tmp, payload);
      await rename(tmp, this.cohortFile);
    });
    await this.writeQueue;
  }

  async ingest(rows = []) {
    await this.ready;
    const now = Date.now();
    let added = 0;
    for (const r of rows) {
      if (r.network !== "solana" || !r.pool || !r.address || r.isMajor) continue;
      if (!(r.priceUsd > 0) || !(r.liquidity > 0)) continue;
      const id = `solana:${r.pool}`;
      const existing = this.entries.get(id);
      if (!existing) {
        this.entries.set(id, {
          id,
          network: "solana",
          pool: r.pool,
          mint: r.address,
          symbol: r.symbol,
          name: r.name,
          dex: r.dex,
          capturedAt: now,
          entryPriceUsd: r.priceUsd,
          entryLiquidityUsd: r.liquidity,
          entryFdvUsd: r.fdv,
          entryVolume24hUsd: r.volume24h,
          entryTxPerTrader1h: r.txPerTrader1h,
          entryLiqToFdv: r.liqToFdv,
          entryVerdict: r.verdict || "CAUTION",
          entryGateReasons: [...(r.blockedReasons || []), ...(r.warnings || [])].slice(0, 4),
          entryScores: r.scores || { demand: 50, valuation: 50, resilience: 50, smart: 50, quality: 50 },
          resolved: null,
        });
        added++;
      } else if (
        r.verdict === "BLOCKED" &&
        existing.entryVerdict !== "BLOCKED" &&
        now - existing.capturedAt < 20 * 60_000
      ) {
        // Update initial verdict if deep scan shortly after capture uncovered a hard-gate trap
        existing.entryVerdict = "BLOCKED";
        existing.entryGateReasons = [...(r.blockedReasons || [])].slice(0, 4);
        existing.entryScores = r.scores || existing.entryScores;
      }
    }
    if (added > 0) await this.persist();
    return added;
  }

  async resolvePending(cgFetch, { tradeSizeUsd = 2000, maxPools = 18 } = {}) {
    await this.ready;
    const now = Date.now();
    const candidates = [...this.entries.values()]
      .filter((e) => !e.resolved || now - e.resolved.at > 2 * 60 * 60_000)
      .slice(-maxPools);

    let updated = 0;
    for (let i = 0; i < candidates.length; i += 4) {
      const batch = candidates.slice(i, i + 4);
      await Promise.all(
        batch.map(async (entry) => {
          try {
            const resp = await cgFetch(
              `/onchain/networks/solana/pools/${encodeURIComponent(entry.pool)}/ohlcv/hour`,
              { aggregate: 1, limit: 48, currency: "usd" }
            );
            const list = resp?.data?.attributes?.ohlcv_list || [];
            // If entry is newer than 2h, audit its real trailing 24h OHLCV window so we still get valid non-survivorship stats
            const useAfter = now - entry.capturedAt >= 3 * 3600_000 ? entry.capturedAt : 0;
            const overridePrice = useAfter > 0 ? entry.entryPriceUsd : 0;
            const metrics = computeOhlcvMetrics(list, overridePrice, entry.entryLiquidityUsd, tradeSizeUsd, useAfter);
            if (metrics) {
              entry.resolved = metrics;
              updated++;
            }
          } catch {
            // Keep unresolved if pool OHLCV is unavailable
          }
        })
      );
    }
    if (updated > 0) await this.persist();
    return { updated, report: await this.getReport() };
  }

  async getReport() {
    await this.ready;
    return summarizeAuditReport([...this.entries.values()], {
      updatedAt: this.updatedAt,
      source: "cohort-auditor",
    });
  }
}
