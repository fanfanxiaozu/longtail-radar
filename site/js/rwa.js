import { $, esc, fmtUsd, fmtPct, shortAddr, apiJson, renderTokenIcon } from "./api.js";

export function initRwa(appState) {
  let rwaSeq = 0;

  async function loadRwa() {
    const out = $("#rwaContent");
    if (!out) return;
    if (!appState.live) {
      out.innerHTML = `<div class="notice">Solana RWA Spread Desk requires live CoinGecko API mode (configured in <code>.env</code>).</div>`;
      return;
    }

    const mySeq = ++rwaSeq;
    const probeSize = Math.max(500, appState.tradeSize);
    out.innerHTML = `<div class="detail-loading"><span class="spinner"></span> Fetching CoinGecko /rwas/* issuers, Solana pools &amp; ${fmtUsd(probeSize)} Jupiter spreads…</div>`;
    try {
      const data = await apiJson(`/api/rwa/solana?tradeSize=${probeSize}`);
      if (mySeq !== rwaSeq) return;
      const assets = data.assets || [];

      const rows = assets
        .map((a) => {
          const sp = a.spreadPct;
          const spCls = sp == null ? "text-muted" : Math.abs(sp) > 1.5 ? "text-amber" : "text-lime";
          const jq = a.jupiterQuote;
          const jupCell = jq?.sellable
            ? `<span class="cell-main">${jq.roundTripLossPct.toFixed(2)}% RT</span><span class="cell-sub">${esc((jq.routes || []).join(" → ") || "Jupiter")}</span>`
            : jq?.probed
              ? `<span class="cell-main text-red">Route N/A</span><span class="cell-sub bad">${esc(jq.error || "No exit route")}</span>`
              : `<span class="cell-sub">Not probed</span>`;

          const icon = renderTokenIcon(a.image, a.tokenSymbol || "R");

          return `
            <tr>
              <td>
                <div class="asset-info">
                  <span class="asset-icon">${icon}</span>
                  <span class="asset-name">
                    <strong>${esc(a.tokenName)} <i>${esc(a.tokenSymbol)}</i></strong>
                    <small>${esc(a.rwaName)} (${esc(a.rwaSymbol)}) · ${esc(shortAddr(a.mint))}</small>
                  </span>
                </div>
              </td>
              <td><span class="verdict-pill PASS">ISSUER RWA</span><span class="cell-sub">Mint/Freeze compliance-exempt</span></td>
              <td class="mono">${fmtUsd(a.poolPriceUsd)}<span class="cell-sub">Ref: ${fmtUsd(a.refPriceUsd)}</span></td>
              <td class="mono ${spCls}"><strong>${sp != null ? fmtPct(sp, 2) : "—"}</strong><span class="cell-sub">Solana pool vs CG ref</span></td>
              <td class="mono">${fmtUsd(a.liquidityUsd)}<span class="cell-sub">Vol 24h ${fmtUsd(a.volume24hUsd)}</span></td>
              <td>${jupCell}</td>
              <td class="mono"><a class="ext-link" href="https://jup.ag/swap/USDC-${encodeURIComponent(a.mint)}" target="_blank" rel="noopener noreferrer">Jupiter ↗</a></td>
            </tr>
          `;
        })
        .join("");

      out.innerHTML = `
        <div class="notice info">
          Tokenized stocks &amp; gold keep issuer mint/freeze authorities for regulatory compliance. Watch <strong>Solana Pool vs Reference Spread</strong> (especially outside US equity hours) and <strong>Jupiter RT Slippage</strong> before trading.
        </div>
        <div class="table-wrap">
          <table class="asset-table">
            <thead>
              <tr>
                <th>SOLANA RWA TOKEN</th>
                <th>COMPLIANCE</th>
                <th>SOLANA POOL · REF PRICE</th>
                <th>DEX SPREAD</th>
                <th>SOLANA DEPTH · VOL</th>
                <th>JUPITER (${fmtUsd(data.tradeSize)})</th>
                <th>TRADE</th>
              </tr>
            </thead>
            <tbody>${rows || `<tr><td colspan="7" class="text-muted">No Solana RWA pools returned.</td></tr>`}</tbody>
          </table>
        </div>
        <div class="table-footer">
          <span>${assets.length} active Solana RWA issuer tokens across NVIDIA, Tesla, Apple, Circle, SPY, QQQ, Gold, Microsoft, Amazon</span>
          <span>Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener noreferrer">CoinGecko</a> · Jupiter v1</span>
        </div>
      `;
    } catch (err) {
      if (mySeq !== rwaSeq) return;
      out.innerHTML = `<div class="notice danger">RWA Spread Desk error: ${esc(err.message)}</div>`;
    }
  }

  return { loadRwa };
}
