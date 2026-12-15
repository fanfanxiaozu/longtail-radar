import { $, $$, esc, fmtUsd, fmtPct, shortAddr, apiJson, showToast, renderTokenIcon } from "./api.js";

const LEDGER_KEY = "longtail_paper_arb_v1";

function loadLedger() {
  try {
    const raw = localStorage.getItem(LEDGER_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLedger(items) {
  try {
    localStorage.setItem(LEDGER_KEY, JSON.stringify(items.slice(0, 200)));
  } catch {
    // Ignore quota errors
  }
}

function fmtPrice(p) {
  if (p == null || !Number.isFinite(Number(p))) return "—";
  const v = Number(p);
  if (v >= 1) return `$${v.toFixed(4)}`;
  if (v >= 0.01) return `$${v.toFixed(5)}`;
  return `$${v.toPrecision(4)}`;
}

function fmtDuration(ms) {
  if (!ms || ms < 2000) return "New";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

function playAlertChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
    setTimeout(() => ctx.close().catch(() => {}), 300);
  } catch {
    // Ignore audio context restriction
  }
}

function fmtMicroUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "$0.00";
  if (Math.abs(n) >= 1) return fmtUsd(n);
  if (Math.abs(n) >= 0.01) return `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(3)}`;
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(4)}`;
}

export function initArb(appState) {
  let arbSeq = 0;
  let crossSeq = 0;
  let cexFeeBps = 10;
  let gasTier = "fast";
  let jitoTipPct = 25;
  let alertMinPct = 0.5;
  let autoPollTimer = null;
  let soundEnabled = false;
  let activeSubTab = "cex";
  let lastCexData = null;
  let lastCrossData = null;
  let loadedOnce = false;
  let scanningCex = false;
  let scanningCross = false;
  const expandedKeys = new Set();

  const seenMap = new Map();
  let ledger = loadLedger();

  function updatePersistence(keysAndPcts) {
    const now = Date.now();
    const activeKeys = new Set();
    for (const { key, netPct } of keysAndPcts) {
      if (!key || netPct == null || netPct <= 0) continue;
      activeKeys.add(key);
      const prev = seenMap.get(key);
      if (prev) {
        prev.polls += 1;
        prev.lastSeenMs = now;
        prev.peakNetPct = Math.max(prev.peakNetPct, netPct);
      } else {
        seenMap.set(key, { firstSeenMs: now, lastSeenMs: now, polls: 1, peakNetPct: netPct });
      }
    }
    for (const k of [...seenMap.keys()]) {
      if (!activeKeys.has(k)) seenMap.delete(k);
    }
  }

  function persistenceInfo(key) {
    const rec = seenMap.get(key);
    if (!rec) return { label: "—", ms: 0, polls: 0 };
    const ms = Math.max(0, rec.lastSeenMs - rec.firstSeenMs);
    return {
      label: ms < 2000 && rec.polls <= 1 ? "New" : `${fmtDuration(ms)} · ${rec.polls}×`,
      ms,
      polls: rec.polls,
    };
  }

  function logPaperTrade(trade) {
    ledger.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      ...trade,
    });
    saveLedger(ledger);
    render();
    const sign = trade.netUsd >= 0 ? "+" : "";
    showToast(`Paper executed ${trade.symbol} (${trade.direction}): ${sign}${fmtUsd(trade.netUsd)} est.`);
  }

  function syncSubtabCounts() {
    const cCount = $("#arbTabCexCount");
    const xCount = $("#arbTabCrossCount");
    const lCount = $("#arbTabLedgerCount");
    if (cCount) cCount.textContent = String(lastCexData?.opportunities?.length || 0);
    if (xCount) {
      const n = (lastCrossData?.crossPoolOpps?.length || 0) + (lastCrossData?.rwaArbOpps?.length || 0);
      xCount.textContent = String(n);
    }
    if (lCount) lCount.textContent = String(ledger.length);
  }

  function renderKpis() {
    const cexOpps = lastCexData?.opportunities || [];
    const crossOpps = lastCrossData?.crossPoolOpps || [];
    const rwaOpps = lastCrossData?.rwaArbOpps || [];

    const allPositive = [
      ...cexOpps.filter((o) => (o.best?.netPct ?? -1) > 0).map((o) => ({ netPct: o.best.netPct, netUsd: o.best.netUsd, key: o.key, sym: o.symbol })),
      ...crossOpps.filter((o) => (o.netSpreadPct ?? -1) > 0).map((o) => ({ netPct: o.netSpreadPct, netUsd: o.netUsd, key: o.key, sym: o.symbol })),
      ...rwaOpps.filter((o) => (o.netSpreadPct ?? -1) > 0).map((o) => ({ netPct: o.netSpreadPct, netUsd: o.netUsd, key: o.key, sym: o.symbol })),
    ].sort((a, b) => b.netPct - a.netPct);

    const best = allPositive[0] || null;
    const persistMsList = [...seenMap.values()].map((r) => Math.max(0, r.lastSeenMs - r.firstSeenMs));
    const avgPersist = persistMsList.length ? persistMsList.reduce((s, v) => s + v, 0) / persistMsList.length : 0;

    const totalPaperUsd = ledger.reduce((s, t) => s + (Number(t.netUsd) || 0), 0);
    const wins = ledger.filter((t) => (Number(t.netUsd) || 0) > 0).length;

    return `
      <section class="metric-strip" style="margin-top:0">
        <div><span class="metric-label">NET PROFITABLE SPREADS</span><strong class="${allPositive.length ? "text-lime" : ""}">${allPositive.length}</strong><small>Net positive after CEX fee, Jupiter slippage, Priority Fee &amp; Jito Tip</small></div>
        <div><span class="metric-label">BEST NET OPPORTUNITY</span><strong class="${best ? "text-lime" : "text-muted"}">${best ? `${fmtPct(best.netPct, 2)} (${esc(best.sym)})` : "0.00%"}</strong><small>${best ? `Est. ${fmtUsd(best.netUsd)} on ${fmtUsd(appState.tradeSize)}` : `No net-positive spread ≥ $0 at ${fmtUsd(appState.tradeSize)}`}</small></div>
        <div><span class="metric-label">AVG OPPORTUNITY PERSISTENCE</span><strong>${seenMap.size ? fmtDuration(avgPersist) : "—"}</strong><small>${seenMap.size} active spread${seenMap.size === 1 ? "" : "s"} tracked across polls</small></div>
        <div><span class="metric-label">PAPER ARB LEDGER PNL</span><strong class="${totalPaperUsd > 0 ? "text-lime" : totalPaperUsd < 0 ? "text-red" : ""}">${totalPaperUsd >= 0 ? "+" : ""}${fmtUsd(totalPaperUsd)}</strong><small>${ledger.length} simulated trades · ${ledger.length ? `${Math.round((wins / ledger.length) * 100)}% win rate` : "Click Paper Execute on any row"}</small></div>
      </section>
    `;
  }

  function renderGasTelemetryBar() {
    const gm =
      (activeSubTab === "cross" ? lastCrossData?.gasModel : lastCexData?.gasModel) ||
      lastCexData?.gasModel ||
      lastCrossData?.gasModel;
    if (!gm) return "";
    const tierLabel = String(gm.gasTier || gasTier).toUpperCase();
    const rpcLabel = gm.liveRpc ? "Live Solana RPC" : "RPC Est. Fallback";
    const rpcCls = gm.liveRpc ? "text-lime" : "text-amber";
    const tipText =
      Number(gm.jitoTipPct) > 0
        ? `${gm.jitoTipPct}% profit (floor ${fmtMicroUsd(gm.jitoFloorUsd)})`
        : "0% (Standard RPC only)";
    const rbBps = lastCexData?.rebalanceBps ?? 2;

    return `
      <div class="arb-fee-strip" title="RPC P50 ${gm.rpcP50 ?? 5000} · P75 ${gm.rpcP75 ?? 25000} · P90 ${gm.rpcP90 ?? 100000} µLamports/CU">
        <div class="arb-fee-pill">
          <span>SOLANA RPC · SOL PRICE</span>
          <strong class="${rpcCls}">${esc(rpcLabel)} · $${Number(gm.solPriceUsd || 180).toFixed(2)}</strong>
          <small>Base 5k lamports · ${(gm.cuLimit || 250000).toLocaleString()} CU cap</small>
        </div>
        <div class="arb-fee-pill">
          <span>Priority Fee (${esc(tierLabel)})</span>
          <strong>${Number(gm.microLamportsPerCu || 0).toLocaleString()} µL/CU · ${fmtMicroUsd(gm.fixedGasUsd)}</strong>
          <small>${Number(gm.fixedGasPct || 0).toFixed(4)}% of ${fmtUsd(appState.tradeSize)} order</small>
        </div>
        <div class="arb-fee-pill">
          <span>Jito Tip (MEV Bundle)</span>
          <strong>${esc(tipText)}</strong>
          <small>${Number(gm.jitoTipPct) > 0 ? "Revert-protected bundle auction" : "Subject to revert gas burn"}</small>
        </div>
        <div class="arb-fee-pill">
          <span>CEX REBALANCE AMORTIZED</span>
          <strong>${rbBps} bps (${(rbBps / 100).toFixed(2)}%)</strong>
          <small>Covers periodic withdrawal/inventory sync</small>
        </div>
      </div>
    `;
  }

  function renderBreakdownWaterfall(bd, mode = "cex") {
    if (!bd) return "";
    const venueFeeLabel = mode === "cex" ? "− CEX Taker Fee" : "− Jupiter RT & AMM";
    const venueFeePct = mode === "cex" ? bd.cexFeePct : bd.dexFrictionPct;
    const venueFeeUsd = mode === "cex" ? bd.cexFeeUsd : bd.dexFrictionUsd;
    const isPos = Number(bd.netPct) > 0;
    const guardLabel = Number(bd.netPct) >= 0.3 ? "PASS PROFIT GUARD" : isPos ? "THIN MARGIN" : "BLOCKED (< $0 NET)";
    const totalCls = isPos ? "" : "neg";

    return `
      <div class="arb-waterfall">
        <div class="arb-wf-item">
          <span>Gross Spread</span>
          <strong class="text-lime">${fmtPct(bd.grossPct, 2)} (${fmtUsd(bd.grossUsd)})</strong>
        </div>
        <div class="arb-wf-item">
          <span>${venueFeeLabel}</span>
          <strong class="text-red">-${Number(venueFeePct || 0).toFixed(2)}% (-${fmtUsd(venueFeeUsd)})</strong>
        </div>
        ${
          mode === "cex"
            ? `<div class="arb-wf-item">
                <span>− CEX Rebalance</span>
                <strong class="text-red">-${Number(bd.rebalancePct || 0).toFixed(2)}% (-${fmtUsd(bd.rebalanceUsd)})</strong>
              </div>`
            : ""
        }
        <div class="arb-wf-item">
          <span>− Solana Priority Fee</span>
          <strong class="text-red">-${Number(bd.priorityGasPct || 0).toFixed(3)}% (-${fmtMicroUsd(bd.priorityGasUsd)})</strong>
        </div>
        <div class="arb-wf-item">
          <span>− Jito MEV Tip</span>
          <strong class="text-red">-${Number(bd.jitoTipPctOfTrade || 0).toFixed(3)}% (-${fmtMicroUsd(bd.jitoTipUsd)})</strong>
        </div>
        <div class="arb-wf-item arb-wf-total ${totalCls}">
          <span>= Net Profit (${guardLabel})</span>
          <strong class="${isPos ? "text-lime" : "text-red"}">${fmtPct(bd.netPct, 2)} (${bd.netUsd >= 0 ? "+" : ""}${fmtUsd(bd.netUsd)})</strong>
        </div>
      </div>
    `;
  }

  function renderCexTable() {
    if (!lastCexData) {
      return `<div class="detail-loading"><span class="spinner"></span> Scanning CEX tickers &amp; Jupiter execution quotes…</div>`;
    }
    const rows = lastCexData.opportunities || [];
    const html = rows
      .map((o) => {
        const b = o.best;
        const icon = renderTokenIcon(o.image, o.symbol);
        const pInfo = persistenceInfo(o.key);
        const netCls = b?.netPct >= 0.3 ? "text-lime" : b?.netPct > 0 ? "text-amber" : "text-muted";
        const isOpen = expandedKeys.has(o.key);
        const bd = b?.costBreakdown;
        return `
          <tr>
            <td>
              <div class="asset-info">
                <span class="asset-icon">${icon}</span>
                <span class="asset-name">
                  <strong>${esc(o.name)} <i>${esc(o.symbol)}</i></strong>
                  <small>${o.cexVenueCount} active CEX pairs · Jup RT ${o.jupRtPct != null ? `${o.jupRtPct.toFixed(2)}%` : "n/a"}</small>
                </span>
              </div>
            </td>
            <td><span class="arb-badge ${esc(o.status)}">${esc(o.status.replace("_", " "))}</span><span class="cell-sub">${esc(b?.direction || "Route N/A")}</span></td>
            <td class="mono">${b ? `<strong>${esc(b.buyVenue)}</strong>` : "—"}<span class="cell-sub">${b ? `${fmtPrice(b.buyPrice)}${b.cexPair && b.direction.startsWith("CEX") ? ` · ${esc(b.cexPair)}` : ""}` : ""}</span></td>
            <td class="mono">${b ? `<strong>${esc(b.sellVenue)}</strong>` : "—"}<span class="cell-sub">${b ? `${fmtPrice(b.sellPrice)}${b.cexPair && b.direction.startsWith("DEX") ? ` · ${esc(b.cexPair)}` : ""}` : ""}</span></td>
            <td class="mono">${b ? fmtPct(b.grossPct, 2) : "—"}<span class="cell-sub">${bd ? `Total cost ${bd.totalCostPct.toFixed(2)}%` : `Fee ${(cexFeeBps / 100).toFixed(2)}% + gas`}</span></td>
            <td class="mono ${netCls}"><strong>${b ? fmtPct(b.netPct, 2) : "—"}</strong><span class="cell-sub">${b ? `${b.netUsd >= 0 ? "+" : ""}${fmtUsd(b.netUsd)} @ ${fmtUsd(lastCexData.tradeSize)}` : ""}</span></td>
            <td><span class="persist-pill">${esc(pInfo.label)}</span></td>
            <td>
              <div style="display:flex;gap:6px;align-items:center">
                <button type="button" class="arb-cost-btn ${isOpen ? "active" : ""}" data-arb-breakdown="${esc(o.key)}" ${!bd ? "disabled" : ""}>${isOpen ? "Cost ▴" : "Cost ▾"}</button>
                <button type="button" class="paper-btn" data-paper-cex="${esc(o.coinId)}" ${!b ? "disabled" : ""}>⚡ Paper Execute</button>
              </div>
            </td>
          </tr>
          ${isOpen && bd ? `<tr class="arb-breakdown-row"><td colspan="8">${renderBreakdownWaterfall(bd, "cex")}</td></tr>` : ""}
        `;
      })
      .join("");

    return `
      <div class="notice info">
        <strong>Two-Sided Inventory Hedged Arbitrage:</strong> Compares live Jupiter v1 Solana execution price (for your exact <strong>${fmtUsd(lastCexData.tradeSize)}</strong> order) against clean CEX top-of-book ask/bid, deducting <strong>${cexFeeBps} bps</strong> CEX fee, <strong>${lastCexData.rebalanceBps ?? 2} bps</strong> rebalance, live Solana Priority Fee, and <strong>${jitoTipPct}%</strong> Jito MEV Tip.
      </div>
      <div class="table-wrap">
        <table class="asset-table">
          <thead>
            <tr>
              <th>SOLANA ASSET</th>
              <th>SIGNAL · DIRECTION</th>
              <th>BUY VENUE &amp; PRICE</th>
              <th>SELL VENUE &amp; PRICE</th>
              <th>GROSS SPREAD</th>
              <th>NET SPREAD · EST. PNL</th>
              <th>PERSISTENCE</th>
              <th>SIMULATE</th>
            </tr>
          </thead>
          <tbody>${html || `<tr><td colspan="8" class="text-muted">No CEX–DEX opportunities scanned yet.</td></tr>`}</tbody>
        </table>
      </div>
    `;
  }

  function renderCrossPoolTable() {
    if (!lastCrossData) {
      return `<div class="detail-loading"><span class="spinner"></span> Scanning Solana multi-DEX pools &amp; RWA reference spreads…</div>`;
    }
    const poolRows = (lastCrossData.crossPoolOpps || [])
      .map((o) => {
        const icon = renderTokenIcon(o.image, o.symbol);
        const pInfo = persistenceInfo(o.key);
        const netCls = o.netSpreadPct >= 0.3 ? "text-lime" : o.netSpreadPct > 0 ? "text-amber" : "text-muted";
        const isOpen = expandedKeys.has(o.key);
        const bd = o.costBreakdown;
        return `
          <tr>
            <td>
              <div class="asset-info">
                <span class="asset-icon">${icon}</span>
                <span class="asset-name">
                  <strong>${esc(o.name)} <i>${esc(o.symbol)}</i></strong>
                  <small>${o.poolCount} pools compared · ${esc(shortAddr(o.mint))}</small>
                </span>
              </div>
            </td>
            <td><span class="arb-badge ${esc(o.status)}">${esc(o.status.replace("_", " "))}</span></td>
            <td class="mono"><strong>${esc(o.buyPool.dex)}</strong><span class="cell-sub">${fmtPrice(o.buyPool.priceUsd)} · Liq ${fmtUsd(o.buyPool.liquidity)}</span></td>
            <td class="mono"><strong>${esc(o.sellPool.dex)}</strong><span class="cell-sub">${fmtPrice(o.sellPool.priceUsd)} · Liq ${fmtUsd(o.sellPool.liquidity)}</span></td>
            <td class="mono">${fmtPct(o.grossSpreadPct, 2)}<span class="cell-sub">Jup ${o.dexFrictionPct.toFixed(2)}% + gas/tip</span></td>
            <td class="mono ${netCls}"><strong>${fmtPct(o.netSpreadPct, 2)}</strong><span class="cell-sub">${o.netUsd >= 0 ? "+" : ""}${fmtUsd(o.netUsd)}</span></td>
            <td><span class="persist-pill">${esc(pInfo.label)}</span></td>
            <td>
              <div style="display:flex;gap:6px;align-items:center">
                <button type="button" class="arb-cost-btn ${isOpen ? "active" : ""}" data-arb-breakdown="${esc(o.key)}" ${!bd ? "disabled" : ""}>${isOpen ? "Cost ▴" : "Cost ▾"}</button>
                <button type="button" class="paper-btn" data-paper-xpool="${esc(o.key)}">⚡ Paper Execute</button>
              </div>
            </td>
          </tr>
          ${isOpen && bd ? `<tr class="arb-breakdown-row"><td colspan="8">${renderBreakdownWaterfall(bd, "dex")}</td></tr>` : ""}
        `;
      })
      .join("");

    const rwaRows = (lastCrossData.rwaArbOpps || [])
      .map((r) => {
        const icon = renderTokenIcon(r.image, r.symbol);
        const pInfo = persistenceInfo(r.key);
        const netCls = (r.netSpreadPct ?? -1) >= 0.3 ? "text-lime" : (r.netSpreadPct ?? -1) > 0 ? "text-amber" : "text-muted";
        const isOpen = expandedKeys.has(r.key);
        const bd = r.costBreakdown;
        return `
          <tr>
            <td>
              <div class="asset-info">
                <span class="asset-icon">${icon}</span>
                <span class="asset-name">
                  <strong>${esc(r.name)}</strong>
                  <small>${esc(r.dex)} · Liq ${fmtUsd(r.liquidityUsd)}</small>
                </span>
              </div>
            </td>
            <td><span class="arb-badge ${esc(r.status)}">${esc(r.status.replace("_", " "))}</span><span class="cell-sub">${esc(r.direction)}</span></td>
            <td class="mono">${fmtPrice(r.poolPriceUsd)}<span class="cell-sub">Ref: ${fmtPrice(r.refPriceUsd)}</span></td>
            <td class="mono">${fmtPct(r.grossSpreadPct, 2)}<span class="cell-sub">Jup RT: ${r.jupRtPct != null ? `${r.jupRtPct.toFixed(2)}%` : "n/a"}</span></td>
            <td class="mono ${netCls}"><strong>${r.netSpreadPct != null ? fmtPct(r.netSpreadPct, 2) : "—"}</strong><span class="cell-sub">${r.netUsd != null ? `${r.netUsd >= 0 ? "+" : ""}${fmtUsd(r.netUsd)}` : ""}</span></td>
            <td><span class="persist-pill">${esc(pInfo.label)}</span></td>
            <td>
              <div style="display:flex;gap:6px;align-items:center">
                <button type="button" class="arb-cost-btn ${isOpen ? "active" : ""}" data-arb-breakdown="${esc(r.key)}" ${!bd ? "disabled" : ""}>${isOpen ? "Cost ▴" : "Cost ▾"}</button>
                <button type="button" class="paper-btn" data-paper-rwa="${esc(r.key)}" ${r.netSpreadPct == null ? "disabled" : ""}>⚡ Paper Execute</button>
              </div>
            </td>
          </tr>
          ${isOpen && bd ? `<tr class="arb-breakdown-row"><td colspan="7">${renderBreakdownWaterfall(bd, "dex")}</td></tr>` : ""}
        `;
      })
      .join("");

    return `
      <h3 style="margin:6px 0 10px;font:600 15px var(--display)">Solana Multi-DEX Pool Dislocations <span class="ts-card-sub">Lowest vs Highest pool (${fmtUsd(lastCrossData.tradeSize)})</span></h3>
      <div class="table-wrap" style="margin-bottom:22px">
        <table class="asset-table">
          <thead>
            <tr>
              <th>SOLANA TOKEN</th>
              <th>SIGNAL</th>
              <th>CHEAPEST POOL (BUY)</th>
              <th>RICHEST POOL (SELL)</th>
              <th>GROSS · JUP FRICTION</th>
              <th>NET SPREAD · PNL</th>
              <th>PERSISTENCE</th>
              <th>SIMULATE</th>
            </tr>
          </thead>
          <tbody>${poolRows || `<tr><td colspan="8" class="text-muted">No multi-pool dislocations detected above $20K liquidity.</td></tr>`}</tbody>
        </table>
      </div>

      <h3 style="margin:6px 0 10px;font:600 15px var(--display)">Solana RWA Statistical Dislocations <span class="ts-card-sub">Solana Pool vs CoinGecko Aggregate Reference (Net of Jupiter RT)</span></h3>
      <div class="table-wrap">
        <table class="asset-table">
          <thead>
            <tr>
              <th>SOLANA RWA ASSET</th>
              <th>SIGNAL · BIAS</th>
              <th>SOLANA POOL · REF</th>
              <th>GROSS · JUP RT</th>
              <th>NET ARB · EST. PNL</th>
              <th>PERSISTENCE</th>
              <th>SIMULATE</th>
            </tr>
          </thead>
          <tbody>${rwaRows || `<tr><td colspan="7" class="text-muted">No active RWA pools found.</td></tr>`}</tbody>
        </table>
      </div>
    `;
  }

  function renderLedger() {
    const rows = ledger
      .map(
        (t) => `
        <tr>
          <td class="mono">${esc(new Date(t.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }))}</td>
          <td><span class="tag-mini">${esc(t.strategy)}</span></td>
          <td><strong>${esc(t.symbol)}</strong><span class="cell-sub">${esc(t.direction)}</span></td>
          <td class="mono">${esc(t.buyVenue)}<span class="cell-sub">${fmtPrice(t.buyPrice)}</span></td>
          <td class="mono">${esc(t.sellVenue)}<span class="cell-sub">${fmtPrice(t.sellPrice)}</span></td>
          <td class="mono">${fmtUsd(t.sizeUsd)}</td>
          <td class="mono ${t.netPct >= 0 ? "text-lime" : "text-red"}"><strong>${fmtPct(t.netPct, 2)}</strong><span class="cell-sub">${t.netUsd >= 0 ? "+" : ""}${fmtUsd(t.netUsd)}</span></td>
          <td class="mono">${esc(t.persistenceLabel || "New")}</td>
        </tr>`
      )
      .join("");

    return `
      <div class="arb-ledger-actions">
        <span class="text-muted" style="font-size:12px">Saved locally in browser storage (read-only paper execution log — zero real transactions sent).</span>
        <div style="display:flex;gap:8px">
          <button id="arbExportCsvBtn" class="secondary-button" type="button" ${ledger.length ? "" : "disabled"}>⇩ Export CSV</button>
          <button id="arbClearLedgerBtn" class="icon-button" type="button" ${ledger.length ? "" : "disabled"}>Clear Ledger</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="asset-table">
          <thead>
            <tr>
              <th>TIMESTAMP</th>
              <th>STRATEGY</th>
              <th>ASSET · DIRECTION</th>
              <th>BUY VENUE</th>
              <th>SELL VENUE</th>
              <th>SIZE</th>
              <th>NET SPREAD · EST. PNL</th>
              <th>PERSISTENCE</th>
            </tr>
          </thead>
          <tbody>${rows || `<tr><td colspan="8" class="text-muted">No paper arbitrage trades recorded yet. Click ⚡ Paper Execute on any opportunity.</td></tr>`}</tbody>
        </table>
      </div>
    `;
  }

  function render() {
    const out = $("#arbContent");
    if (!out) return;
    syncSubtabCounts();
    let bodyHtml = "";
    if (activeSubTab === "cex") bodyHtml = renderCexTable();
    else if (activeSubTab === "cross") bodyHtml = renderCrossPoolTable();
    else bodyHtml = renderLedger();

    out.innerHTML = `${renderKpis()}${renderGasTelemetryBar()}${bodyHtml}`;

    $$("[data-arb-breakdown]", out).forEach((btn) =>
      btn.addEventListener("click", () => {
        const key = btn.dataset.arbBreakdown;
        if (!key) return;
        if (expandedKeys.has(key)) expandedKeys.delete(key);
        else expandedKeys.add(key);
        render();
      })
    );

    // Wire Paper Execute buttons
    $$("[data-paper-cex]", out).forEach((btn) =>
      btn.addEventListener("click", () => {
        const opp = (lastCexData?.opportunities || []).find((x) => x.coinId === btn.dataset.paperCex);
        if (!opp?.best) return;
        const pInfo = persistenceInfo(opp.key);
        logPaperTrade({
          strategy: "CEX-DEX",
          symbol: opp.symbol,
          direction: opp.best.direction,
          buyVenue: opp.best.buyVenue,
          sellVenue: opp.best.sellVenue,
          buyPrice: opp.best.buyPrice,
          sellPrice: opp.best.sellPrice,
          sizeUsd: lastCexData.tradeSize,
          grossPct: opp.best.grossPct,
          netPct: opp.best.netPct,
          netUsd: opp.best.netUsd,
          persistenceLabel: pInfo.label,
        });
      })
    );

    $$("[data-paper-xpool]", out).forEach((btn) =>
      btn.addEventListener("click", () => {
        const opp = (lastCrossData?.crossPoolOpps || []).find((x) => x.key === btn.dataset.paperXpool);
        if (!opp) return;
        const pInfo = persistenceInfo(opp.key);
        logPaperTrade({
          strategy: "CROSS-POOL",
          symbol: opp.symbol,
          direction: `${opp.buyPool.dex} -> ${opp.sellPool.dex}`,
          buyVenue: opp.buyPool.dex,
          sellVenue: opp.sellPool.dex,
          buyPrice: opp.buyPool.priceUsd,
          sellPrice: opp.sellPool.priceUsd,
          sizeUsd: lastCrossData.tradeSize,
          grossPct: opp.grossSpreadPct,
          netPct: opp.netSpreadPct,
          netUsd: opp.netUsd,
          persistenceLabel: pInfo.label,
        });
      })
    );

    $$("[data-paper-rwa]", out).forEach((btn) =>
      btn.addEventListener("click", () => {
        const opp = (lastCrossData?.rwaArbOpps || []).find((x) => x.key === btn.dataset.paperRwa);
        if (!opp || opp.netSpreadPct == null) return;
        const pInfo = persistenceInfo(opp.key);
        logPaperTrade({
          strategy: "RWA-ARB",
          symbol: opp.symbol,
          direction: opp.direction,
          buyVenue: opp.rawSpreadPct < 0 ? opp.dex : "Ref Benchmark",
          sellVenue: opp.rawSpreadPct < 0 ? "Ref Benchmark" : opp.dex,
          buyPrice: opp.rawSpreadPct < 0 ? opp.poolPriceUsd : opp.refPriceUsd,
          sellPrice: opp.rawSpreadPct < 0 ? opp.refPriceUsd : opp.poolPriceUsd,
          sizeUsd: lastCrossData.tradeSize,
          grossPct: opp.grossSpreadPct,
          netPct: opp.netSpreadPct,
          netUsd: opp.netUsd,
          persistenceLabel: pInfo.label,
        });
      })
    );

    $("#arbClearLedgerBtn")?.addEventListener("click", () => {
      ledger = [];
      saveLedger(ledger);
      render();
      showToast("Paper Arbitrage Ledger cleared");
    });

    $("#arbExportCsvBtn")?.addEventListener("click", () => {
      if (!ledger.length) return;
      const header = ["timestamp", "strategy", "symbol", "direction", "buy_venue", "buy_price", "sell_venue", "sell_price", "size_usd", "gross_pct", "net_pct", "net_usd", "persistence"];
      const csvRows = [
        header.join(","),
        ...ledger.map((t) =>
          [
            t.at,
            t.strategy,
            t.symbol,
            `"${String(t.direction || "").replace(/"/g, '""')}"`,
            `"${String(t.buyVenue || "").replace(/"/g, '""')}"`,
            t.buyPrice,
            `"${String(t.sellVenue || "").replace(/"/g, '""')}"`,
            t.sellPrice,
            t.sizeUsd,
            t.grossPct,
            t.netPct,
            t.netUsd,
            `"${String(t.persistenceLabel || "").replace(/"/g, '""')}"`,
          ].join(",")
        ),
      ];
      const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "LongTail-Paper-Arb-Ledger.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Exported LongTail-Paper-Arb-Ledger.csv");
    });
  }

  async function loadCrossPool({ silent = false } = {}) {
    if (!appState.live) return;
    const mySeq = ++crossSeq;
    scanningCross = true;
    try {
      const crossRes = await apiJson(`/api/arb/cross-pool?tradeSize=${appState.tradeSize}&gasTier=${encodeURIComponent(gasTier)}&jitoTipPct=${jitoTipPct}`);
      if (mySeq !== crossSeq) return;
      lastCrossData = crossRes;
      syncAllPersistence();
      if (activeSubTab === "cross" || !silent) render();
      else {
        syncSubtabCounts();
        // Refresh KPI strip smoothly with updated Cross-Pool & RWA stats
        render();
      }
    } catch (err) {
      if (mySeq !== crossSeq) return;
      if (activeSubTab === "cross") {
        const out = $("#arbContent");
        if (out) out.innerHTML = `${renderKpis()}<div class="notice danger">Cross-Pool scan failed: ${esc(err.message)}</div>`;
      }
    } finally {
      if (mySeq === crossSeq) scanningCross = false;
    }
  }

  function syncAllPersistence() {
    const allTracked = [
      ...(lastCexData?.opportunities || []).map((o) => ({ key: o.key, netPct: o.best?.netPct ?? null })),
      ...(lastCrossData?.crossPoolOpps || []).map((o) => ({ key: o.key, netPct: o.netSpreadPct ?? null })),
      ...(lastCrossData?.rwaArbOpps || []).map((o) => ({ key: o.key, netPct: o.netSpreadPct ?? null })),
    ];
    updatePersistence(allTracked);
    return allTracked;
  }

  async function loadArb({ silent = false } = {}) {
    const out = $("#arbContent");
    if (!out) return;
    if (!appState.live) {
      out.innerHTML = `<div class="notice">Arbitrage Desk requires live CoinGecko API mode (configured in <code>.env</code>).</div>`;
      return;
    }
    if (silent && scanningCex) return;
    const mySeq = ++arbSeq;
    scanningCex = true;
    const scanBtn = $("#arbScanBtn");
    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.textContent = "⏳ Scanning…";
    }
    if (!silent && !loadedOnce) {
      out.innerHTML = `<div class="detail-loading"><span class="spinner"></span> Scanning CEX–DEX order-book spreads &amp; live Jupiter v1 execution quotes…</div>`;
    }

    // Fire Cross-Pool & RWA in parallel in the background so CEX-DEX renders first without waiting
    const bgCross = loadCrossPool({ silent: activeSubTab !== "cross" });

    try {
      const cexRes = await apiJson(`/api/arb/cex-dex?tradeSize=${appState.tradeSize}&cexFeeBps=${cexFeeBps}&gasTier=${encodeURIComponent(gasTier)}&jitoTipPct=${jitoTipPct}`);
      if (mySeq !== arbSeq) return;
      loadedOnce = true;
      lastCexData = cexRes;

      const allTracked = syncAllPersistence();
      const triggered = allTracked.some((x) => x.netPct != null && x.netPct >= alertMinPct);
      if (triggered && soundEnabled) playAlertChime();

      const tsEl = $("#arbLastUpdated");
      if (tsEl) tsEl.textContent = `Last scan ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
      render();
      await bgCross;
    } catch (err) {
      if (mySeq !== arbSeq) return;
      out.innerHTML = `<div class="notice danger">Arbitrage scan failed: ${esc(err.message)}</div>`;
    } finally {
      if (mySeq === arbSeq) {
        scanningCex = false;
        if (scanBtn) {
          scanBtn.disabled = false;
          scanBtn.textContent = "↻ Scan Arb Now";
        }
      }
    }
  }

  function stopAutoPoll() {
    if (autoPollTimer) {
      clearInterval(autoPollTimer);
      autoPollTimer = null;
    }
  }

  function syncAutoPoll() {
    stopAutoPoll();
    const toggle = $("#arbAutoPollToggle");
    if (toggle?.checked && appState.view === "arb" && appState.live) {
      autoPollTimer = setInterval(() => {
        if (appState.view === "arb") void loadArb({ silent: true });
        else stopAutoPoll();
      }, 15_000);
    }
  }

  // Wire controls
  $$("#view-arb [data-arb-tab]").forEach((btn) =>
    btn.addEventListener("click", () => {
      $$("#view-arb [data-arb-tab]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeSubTab = btn.dataset.arbTab;
      render();
    })
  );

  $("#arbCexFeeSelect")?.addEventListener("change", (e) => {
    cexFeeBps = Number(e.target.value) || 0;
    void loadArb();
  });

  $("#arbGasTierSelect")?.addEventListener("change", (e) => {
    gasTier = e.target.value || "fast";
    void loadArb();
  });

  $("#arbJitoTipSelect")?.addEventListener("change", (e) => {
    jitoTipPct = Number(e.target.value) || 0;
    void loadArb();
  });

  $("#arbAlertPctSelect")?.addEventListener("change", (e) => {
    alertMinPct = Number(e.target.value) || 0.5;
  });

  $("#arbAutoPollToggle")?.addEventListener("change", () => syncAutoPoll());
  $("#arbSoundToggle")?.addEventListener("change", (e) => {
    soundEnabled = Boolean(e.target.checked);
    if (soundEnabled) playAlertChime();
  });
  $("#arbScanBtn")?.addEventListener("click", () => void loadArb());

  return {
    ensureLoaded: () => {
      syncAutoPoll();
      if (!loadedOnce) void loadArb();
      else render();
    },
    loadArb,
    stopAutoPoll,
  };
}
