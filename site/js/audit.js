import { $, esc, fmtUsd, fmtPct, shortAddr, apiJson, showToast } from "./api.js";

function renderAbCard(title, badge, stats, cls = "") {
  const s = stats || {};
  return `
    <article class="ab-card ${cls}">
      <h3><span>${esc(title)}</span><span class="verdict-pill ${cls === "highlight" ? "PASS" : cls === "danger" ? "BLOCKED" : "CAUTION"}">${esc(badge)}</span></h3>
      <div class="ab-stats">
        <div class="ab-stat"><span>SAMPLE POOLS</span><strong>${s.count ?? 0}</strong></div>
        <div class="ab-stat"><span>RUG / -60% DD RATE</span><strong class="${(s.rugCollapseRate ?? 0) > 20 ? "text-red" : "text-lime"}">${s.rugCollapseRate != null ? `${s.rugCollapseRate}%` : "—"}</strong></div>
        <div class="ab-stat"><span>MEDIAN 24H NET</span><strong class="${(s.medianNet24h ?? 0) >= 0 ? "text-lime" : "text-red"}">${s.medianNet24h != null ? fmtPct(s.medianNet24h) : "—"}</strong></div>
        <div class="ab-stat"><span>AVG MAX DRAWDOWN</span><strong class="text-amber">${s.avgMaxDrawdown != null ? fmtPct(s.avgMaxDrawdown) : "—"}</strong></div>
      </div>
    </article>
  `;
}

function renderAuditReport(report) {
  const container = $("#auditContent");
  if (!container) return;
  if (!report || !report.resolvedCount) {
    container.innerHTML = `<div class="notice">No resolved OHLCV cohort entries yet. Click <strong>Resolve Cohort via Live OHLCV</strong> to audit tracked Solana pools.</div>`;
    return;
  }

  $("#auditTimestamp").textContent = `${report.resolvedCount} resolved / ${report.totalTracked} tracked · updated ${new Date(report.updatedAt).toLocaleString()}`;
  const ab = report.abComparison || {};
  const ic = report.rankIC || {};

  const blockedRows = (report.worstBlocked || [])
    .map((e) => {
      const r = e.resolved || {};
      return `
        <tr>
          <td>
            <div class="asset-name">
              <strong>${esc(e.symbol)}</strong>
              <small>${esc(e.dex || "Solana DEX")} · ${esc(shortAddr(e.pool))}</small>
            </div>
          </td>
          <td><span class="verdict-pill BLOCKED">BLOCKED</span><span class="cell-sub bad">${esc((e.entryGateReasons || []).join(" · ") || "Hard gate fail")}</span></td>
          <td class="mono">${fmtUsd(e.entryLiquidityUsd)}</td>
          <td class="mono text-red"><strong>${fmtPct((r.maxDrawdown24h ?? 0) * 100)}</strong></td>
          <td class="mono ${r.netR24h >= 0 ? "text-lime" : "text-red"}">${fmtPct((r.netR24h ?? 0) * 100)}</td>
          <td class="mono"><a class="ext-link" href="https://www.geckoterminal.com/solana/pools/${encodeURIComponent(e.pool)}" target="_blank" rel="noopener noreferrer">Verify Pool ↗</a></td>
        </tr>
      `;
    })
    .join("");

  const clearedRows = (report.bestCleared || [])
    .map((e) => {
      const r = e.resolved || {};
      return `
        <tr>
          <td>
            <div class="asset-name">
              <strong>${esc(e.symbol)}</strong>
              <small>${esc(e.dex || "Solana DEX")} · ${esc(shortAddr(e.pool))}</small>
            </div>
          </td>
          <td><span class="verdict-pill ${esc(e.entryVerdict)}">${esc(e.entryVerdict)}</span><span class="cell-sub">${esc((e.entryGateReasons || []).join(" · ") || "Passed checked gates")}</span></td>
          <td class="mono">${fmtUsd(e.entryLiquidityUsd)}</td>
          <td class="mono text-amber">${fmtPct((r.maxDrawdown24h ?? 0) * 100)}</td>
          <td class="mono ${r.netR24h >= 0 ? "text-lime" : "text-red"}"><strong>${fmtPct((r.netR24h ?? 0) * 100)}</strong></td>
          <td class="mono"><a class="ext-link" href="https://www.geckoterminal.com/solana/pools/${encodeURIComponent(e.pool)}" target="_blank" rel="noopener noreferrer">Verify Pool ↗</a></td>
        </tr>
      `;
    })
    .join("");

  const icFmt = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(3));

  container.innerHTML = `
    <div class="notice info">${esc(report.note)}</div>

    <div class="ab-grid">
      ${renderAbCard("Unfiltered Discovery", "Baseline", ab.unfiltered, "")}
      ${renderAbCard("Hard-Gate PASS", "Protected", ab.gatePassOnly?.count ? ab.gatePassOnly : ab.gateCleared, "highlight")}
      ${renderAbCard("Hard-Gate Blocked Traps", "Rejected", ab.gateBlocked, "danger")}
    </div>

    <div class="ic-strip">
      <div class="ic-box"><span>SPEARMAN IC · DEMAND</span><strong>${icFmt(ic.demand)}</strong></div>
      <div class="ic-box"><span>SPEARMAN IC · VALUATION</span><strong>${icFmt(ic.valuation)}</strong></div>
      <div class="ic-box"><span>SPEARMAN IC · RESILIENCE</span><strong>${icFmt(ic.resilience)}</strong></div>
      <div class="ic-box"><span>SPEARMAN IC · COMPOSITE (N=${ic.sampleSize || 0})</span><strong>${icFmt(ic.quality)}</strong></div>
    </div>

    <div class="section-heading" style="margin-top:10px">
      <div>
        <span class="section-index">BLOCKED RUG &amp; CRASH HALL OF SHAME</span>
        <h2 style="font:600 22px var(--display);margin:0">Pools intercepted by Hard Gates G1–G6</h2>
      </div>
    </div>
    <div class="table-wrap" style="margin-bottom:26px">
      <table class="asset-table">
        <thead><tr><th>POOL</th><th>GATE TRIGGERED</th><th>ENTRY LIQUIDITY</th><th>24H MAX DRAWDOWN</th><th>24H NET RETURN</th><th>ON-CHAIN PROOF</th></tr></thead>
        <tbody>${blockedRows || `<tr><td colspan="6" class="text-muted">No blocked pools in current cohort yet.</td></tr>`}</tbody>
      </table>
    </div>

    <div class="section-heading">
      <div>
        <span class="section-index">GATE-CLEARED OUTCOMES</span>
        <h2 style="font:600 22px var(--display);margin:0">Non-blocked cohort performance (net of fee + slippage)</h2>
      </div>
    </div>
    <div class="table-wrap">
      <table class="asset-table">
        <thead><tr><th>POOL</th><th>ENTRY VERDICT</th><th>ENTRY LIQUIDITY</th><th>24H MAX DRAWDOWN</th><th>24H NET RETURN</th><th>ON-CHAIN PROOF</th></tr></thead>
        <tbody>${clearedRows || `<tr><td colspan="6" class="text-muted">No cleared pools resolved yet.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

export function initAudit(appState) {
  let auditSeq = 0;

  async function loadAudit() {
    const mySeq = ++auditSeq;
    const container = $("#auditContent");
    if (container) container.innerHTML = `<div class="detail-loading"><span class="spinner"></span> Loading survivorship-free OHLCV audit cohort…</div>`;
    try {
      const report = await apiJson("/api/audit/cohort");
      if (mySeq !== auditSeq) return;
      renderAuditReport(report);
    } catch (err) {
      if (mySeq !== auditSeq) return;
      if (container) container.innerHTML = `<div class="notice danger">Failed to load audit cohort: ${esc(err.message)}</div>`;
    }
  }

  $("#runAuditBtn")?.addEventListener("click", async () => {
    if (!appState.live) {
      showToast("Live OHLCV resolution requires CoinGecko API key");
      return;
    }
    const btn = $("#runAuditBtn");
    btn.disabled = true;
    btn.textContent = "⏳ Resolving OHLCV candles…";
    try {
      const res = await apiJson("/api/audit/resolve", {
        method: "POST",
        body: JSON.stringify({ tradeSize: appState.tradeSize, maxPools: 20 }),
      });
      renderAuditReport(res.report);
      showToast(`Resolved ${res.updated} pools via CoinGecko hourly OHLCV`);
    } catch (err) {
      showToast(`Audit resolve failed: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "↻ Resolve Cohort via Live OHLCV";
    }
  });

  return { loadAudit };
}
