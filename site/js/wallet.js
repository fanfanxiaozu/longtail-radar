import { $, $$, esc, fmtUsd, fmtPct, shortAddr, apiJson, showToast, renderTokenIcon } from "./api.js";

export function initWallet(appState) {
  let walletSeq = 0;

  async function inspectWallet(address) {
    const clean = (address || "").trim();
    const out = $("#walletContent");
    if (!clean) {
      showToast("Enter a Solana wallet address or pick a preset");
      return;
    }
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean)) {
      const msg = "Invalid Solana wallet address (expected 32–44 base58 characters).";
      if (out) out.innerHTML = `<div class="notice danger">${esc(msg)}</div>`;
      showToast(msg);
      return;
    }
    if (!appState.live) {
      out.innerHTML = `<div class="notice">Wallet X-Ray requires live CoinGecko API mode (configured in <code>.env</code>).</div>`;
      return;
    }
    const mySeq = ++walletSeq;
    $("#walletAddressInput").value = clean;
    $$(".wallet-presets .strategy-preset").forEach((b) =>
      b.classList.toggle("active", b.dataset.presetWallet === clean)
    );
    out.innerHTML = `<div class="detail-loading"><span class="spinner"></span> Scanning Solana balances, PnL, RugCheck &amp; Jupiter exit liquidity…</div>`;

    try {
      const data = await apiJson(
        `/api/wallet/${encodeURIComponent(clean)}/xray?maxSlippage=${appState.maxSlippage}`
      );
      if (mySeq !== walletSeq) return;
      renderWalletReport(data);
    } catch (err) {
      if (mySeq !== walletSeq) return;
      out.innerHTML = `<div class="notice danger">Wallet scan failed: ${esc(err.message)}</div>`;
    }
  }

  function renderWalletReport(data) {
    const out = $("#walletContent");
    const riskPct = data.totalValueUsd > 0 ? (data.highRiskExposureUsd / data.totalValueUsd) * 100 : 0;
    const liqCostPct = data.checkedLongTailUsd > 0 ? (data.estLiquidationCostUsd / data.checkedLongTailUsd) * 100 : 0;

    const rows = (data.holdings || [])
      .slice(0, 35)
      .map((h) => {
        const icon = renderTokenIcon(h.image, h.symbol);
        const statusCell = h.unpricedSpam
          ? `<span class="verdict-pill CAUTION">UNPRICED / LOOK-ALIKE</span><span class="cell-sub warn">CoinGecko returned null USD value</span>`
          : h.isMajor
            ? `<span class="tag-mini">MAJOR / STABLE</span>`
            : h.gateVerdict === "UNCHECKED"
              ? `<span class="tag-mini">DUST / UNCHECKED</span>`
              : `<span class="verdict-pill ${esc(h.gateVerdict)}">${esc(h.gateVerdict)}</span><span class="cell-sub ${h.gateVerdict === "BLOCKED" ? "bad" : ""}">${esc((h.gateFlags || []).slice(0, 2).join(" · ") || "Checked")}</span>`;

        const exitCell = h.isMajor
          ? `<span class="cell-sub">Major liquid asset</span>`
          : h.exitQuote?.sellable
            ? `<span class="cell-main">${fmtUsd(h.exitQuote.outUsd)}</span><span class="cell-sub">${(h.exitQuote.priceImpactPct ?? 0).toFixed(2)}% Jupiter impact</span>`
            : h.exitQuote?.depthExceeded
              ? `<span class="cell-main text-amber">SPLIT EXIT NEEDED</span><span class="cell-sub warn">Exceeds single-tx DEX depth</span>`
              : h.exitQuote
                ? `<span class="cell-main text-red">NO EXIT ROUTE</span><span class="cell-sub bad">${esc(h.exitQuote.error || "Unsellable")}</span>`
                : `<span class="cell-sub">—</span>`;

        const pnlCell =
          h.realizedPnlUsd != null || h.unrealizedPnlUsd != null
            ? `<span class="cell-main">${fmtUsd(h.unrealizedPnlUsd)} <small style="color:var(--dim)">unr</small></span><span class="cell-sub">Realized ${fmtUsd(h.realizedPnlUsd)}</span>`
            : `<span class="cell-sub">—</span>`;

        return `
          <tr>
            <td>
              <div class="asset-info">
                <span class="asset-icon">${icon}</span>
                <span class="asset-name">
                  <strong>${esc(h.name)} <i>${esc(h.symbol)}</i></strong>
                  <small>${esc(shortAddr(h.mint))}</small>
                </span>
              </div>
            </td>
            <td>${statusCell}</td>
            <td class="mono">${fmtUsd(h.valueUsd)}<span class="cell-sub">${h.balance ? h.balance.toLocaleString("en-US", { maximumFractionDigits: 4 }) : "0"} tokens</span></td>
            <td>${exitCell}</td>
            <td>${pnlCell}</td>
            <td class="mono"><a class="ext-link" href="https://solscan.io/token/${encodeURIComponent(h.mint)}" target="_blank" rel="noopener noreferrer">Solscan ↗</a></td>
          </tr>
        `;
      })
      .join("");

    const netCashOut = data.netRealizableValueUsd ?? Math.max(0, (data.totalValueUsd || 0) - (data.estLiquidationCostUsd || 0));
    const trappedUsd = data.trappedUnsellableUsd || 0;
    const pnlBlock = data.hasIndexedPnl
      ? `<strong class="${(data.totalRealizedPnlUsd ?? 0) >= 0 ? "text-lime" : "text-red"}">${fmtUsd(data.totalRealizedPnlUsd)}</strong><small>Unrealized: ${fmtUsd(data.totalUnrealizedPnlUsd)} · ${data.indexedPnlTokensCount} tokens</small>`
      : `<strong class="text-muted">Transfer / Cold</strong><small>No direct DEX swap cost-basis indexed</small>`;

    out.innerHTML = `
      <section class="metric-strip" style="margin-top:0">
        <div><span class="metric-label">NET REALIZABLE CASH-OUT</span><strong class="text-lime">${fmtUsd(netCashOut)}</strong><small>Mark ${fmtUsd(data.totalValueUsd)} · -${fmtUsd(trappedUsd)} trapped · -${fmtUsd(data.estLiquidationCostUsd)} impact (${liqCostPct.toFixed(1)}%)</small></div>
        <div><span class="metric-label">HIGH-RISK EXPOSURE (BLOCKED)</span><strong class="${data.highRiskExposureUsd > 0 ? "text-red" : "text-lime"}">${fmtUsd(data.highRiskExposureUsd)}</strong><small>${riskPct.toFixed(1)}% of portfolio · ${data.highRiskCount} blocked · ${data.unpricedSpamCount} unpriced spam</small></div>
        <div><span class="metric-label">ROUTABLE LIQUIDATION SLIPPAGE</span><strong class="text-amber">${fmtUsd(data.estLiquidationCostUsd)}</strong><small>${liqCostPct.toFixed(2)}% across ${fmtUsd(data.checkedLongTailUsd)} routable · ${data.oversizedPositionsCount || 0} oversized</small></div>
        <div><span class="metric-label">DEX REALIZED PNL</span>${pnlBlock}</div>
      </section>

      <div class="table-wrap">
        <table class="asset-table">
          <thead>
            <tr>
              <th>HOLDING</th>
              <th>RISK &amp; ANTI-RUG GATE</th>
              <th>MARK VALUE</th>
              <th>JUPITER LIVE EXIT QUOTE</th>
              <th>WALLET TOKEN PNL</th>
              <th>EXPLORER</th>
            </tr>
          </thead>
          <tbody>${rows || `<tr><td colspan="6" class="text-muted">No holdings returned for this wallet.</td></tr>`}</tbody>
        </table>
      </div>
      <div class="table-footer">
        <span>Read-only audit for <code>${esc(shortAddr(data.address))}</code> · Top 8 non-major holdings probed via RugCheck + Jupiter</span>
        <span>Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener noreferrer">CoinGecko</a> · Jupiter v1 · RugCheck</span>
      </div>
    `;
  }

  $("#walletScanBtn")?.addEventListener("click", () => inspectWallet($("#walletAddressInput")?.value));
  $("#walletAddressInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") inspectWallet($("#walletAddressInput")?.value);
  });

  $$("[data-preset-wallet]").forEach((btn) =>
    btn.addEventListener("click", () => inspectWallet(btn.dataset.presetWallet))
  );

  $("#phantomConnectBtn")?.addEventListener("click", async () => {
    const provider = window.solana;
    if (!provider?.isPhantom) {
      showToast("Phantom wallet extension not detected — paste any Solana address or click a preset");
      return;
    }
    try {
      const resp = await provider.connect({ onlyIfTrusted: false });
      const pubkey = resp?.publicKey?.toString();
      if (pubkey) {
        showToast(`Connected read-only: ${shortAddr(pubkey)}`);
        inspectWallet(pubkey);
      }
    } catch (err) {
      showToast(`Wallet connection cancelled: ${err.message}`);
    }
  });

  // Load default xStocks/meme preset silently if user switches to Wallet tab and content is empty
  return {
    inspectWallet,
    ensureLoaded: () => {
      const out = $("#walletContent");
      if (out && !out.innerHTML.trim()) {
        inspectWallet("6QJzieMYfp7yr3EdrePaQoG3Ghxs2wM98xSLRu8Xh56U");
      }
    },
  };
}
