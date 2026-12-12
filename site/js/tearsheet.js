import { $, esc, fmtUsd, fmtNum, fmtPct, ageLabel, apiJson, callHistory, showToast } from "./api.js";
import { mountOhlcvChart, mountHoldersChart, renderSlippageLadderHtml } from "./charts.js";
import { scoreAssetV2 } from "/lib/scoring.mjs";

let seq = 0;

function renderCallInspectorHtml() {
  if (!callHistory.length) return `<div class="call-row">No live API requests recorded in this session yet.</div>`;
  return callHistory
    .slice(0, 25)
    .map(
      (c) =>
        `<div class="call-row"><b>[${esc(c.provider || "API")} ${esc(c.status)}]</b> ${esc(c.path)} <span>${c.cached ? "(cached)" : `${c.ms || 0}ms`} · ${esc(c.at || "")}</span></div>`
    )
    .join("");
}

window.addEventListener("radar:calls", () => {
  const el = $("#tsCallLog");
  if (el) el.innerHTML = renderCallInspectorHtml();
});

export function buildTearsheetUrl({ network = "solana", mint = "", pool = "", demoId = "" }, appState) {
  const qs = new URLSearchParams({
    view: "token",
    network,
    mint,
    ...(pool ? { pool } : {}),
    tradeSize: String(appState.tradeSize || 2000),
    maxSlippage: String(appState.maxSlippage || 3),
    ...(demoId ? { demoId } : {}),
  });
  return `/?${qs.toString()}`;
}

export function closeTearsheet() {
  seq++;
  const panel = $("#tearsheetPanel");
  if (panel) panel.hidden = true;
}

export async function openTearsheet(target, appState, onAssetUpdated) {
  const mySeq = ++seq;
  const panel = $("#tearsheetPanel");
  const body = $("#tsBody");
  const loading = $("#tsLoading");
  if (!panel || !body) return;

  panel.hidden = false;
  window.scrollTo({ top: 0, behavior: "instant" });

  const isRouteTarget = !target?.scores && Boolean(target?.mint);
  let asset = isRouteTarget
    ? {
        id: target.demoId || `${target.network || "solana"}:${target.mint}`,
        network: target.network || "solana",
        address: target.mint,
        pool: target.pool || "",
        name: "Loading token…",
        symbol: target.mint.slice(0, 6),
        poolName: target.pool || target.mint.slice(0, 8),
        dex: "Solana DEX",
        ageHours: null,
      }
    : target;

  const mint = asset.address || target.mint;
  const pool = asset.pool || target.pool || "";
  const network = asset.network || target.network || "solana";

  const setHeader = (cur) => {
    document.title = `${cur.symbol || "Token"} · LongTail Radar`;
    $("#tsTitle").textContent = `${cur.name || cur.symbol} (${cur.symbol || "?"})`;
    $("#tsSubtitle").textContent = `${(cur.network || network).toUpperCase()} · ${cur.poolName || pool || mint} · ${cur.dex || "Solana DEX"} · Age ${ageLabel(cur.ageHours)}`;
  };
  setHeader(asset);

  const jupUrl = mint
    ? `https://jup.ag/swap/USDC-${encodeURIComponent(mint)}`
    : "https://jup.ag";
  const solscanUrl = mint ? `https://solscan.io/token/${encodeURIComponent(mint)}` : "https://solscan.io";
  const gtUrl = pool
    ? `https://www.geckoterminal.com/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}`
    : "https://www.geckoterminal.com";
  const rcUrl = mint ? `https://rugcheck.xyz/tokens/${encodeURIComponent(mint)}` : "https://rugcheck.xyz";

  $("#tsLinks").innerHTML = `
    <a class="ext-link" href="${jupUrl}" target="_blank" rel="noopener noreferrer">Jupiter Swap ↗</a>
    <a class="ext-link" href="${solscanUrl}" target="_blank" rel="noopener noreferrer">Solscan ↗</a>
    <a class="ext-link" href="${gtUrl}" target="_blank" rel="noopener noreferrer">GeckoTerminal ↗</a>
    <a class="ext-link" href="${rcUrl}" target="_blank" rel="noopener noreferrer">RugCheck ↗</a>
  `;

  if (!appState.live) {
    loading.hidden = true;
    if (isRouteTarget) {
      try {
        const demo = await fetch("/data/demo.json").then((r) => r.json());
        const match = (demo.assets || []).find(
          (a) => a.id === target.demoId || a.address === mint
        );
        if (match) {
          asset = scoreAssetV2(
            match,
            { security: match.demoSecurity, rugcheck: match.demoRugcheck, jupiter: match.demoJupiter },
            appState.weights,
            { maxSlippagePct: appState.maxSlippage }
          );
          setHeader(asset);
        }
      } catch {}
    }
    renderTearsheetContent(asset, null, appState, true);
    return;
  }

  loading.hidden = false;
  body.innerHTML = "";
  try {
    const qs = new URLSearchParams({
      pool,
      tradeSize: String(appState.tradeSize),
      maxSlippage: String(appState.maxSlippage),
    }).toString();
    const data = await apiJson(
      `/api/token/${encodeURIComponent(network)}/${encodeURIComponent(mint)}/tearsheet?${qs}`
    );
    if (mySeq !== seq) return;

    const baseAsset = data.asset ? { ...asset, ...data.asset } : asset;
    setHeader(baseAsset);

    const updated = scoreAssetV2(
      baseAsset,
      {
        security: data.security,
        rugcheck: data.rugcheck,
        jupiter: data.jupiterLadder?.targetQuote || null,
        holdersSummary: data.holdersSummary,
        smartMoney: data.smartMoney,
      },
      appState.weights,
      { maxSlippagePct: appState.maxSlippage }
    );
    if (onAssetUpdated) onAssetUpdated(updated);
    renderTearsheetContent(updated, data, appState, false);
  } catch (err) {
    if (mySeq !== seq) return;
    body.innerHTML = `<div class="notice danger">Could not load full tearsheet: ${esc(err.message)}</div>`;
  } finally {
    if (mySeq === seq) loading.hidden = true;
  }
}

function renderTearsheetContent(asset, liveData, appState, isDemo) {
  const body = $("#tsBody");
  const ladder = liveData?.jupiterLadder || null;
  const targetQ = ladder?.targetQuote || asset.jupiter || null;
  const sm = liveData?.smartMoney || asset.smartMoney || null;
  const gates = asset.gates || [];

  const bannerReasons =
    asset.verdict === "BLOCKED"
      ? asset.blockedReasons.join(" · ")
      : asset.verdict === "CAUTION"
        ? asset.warnings.join(" · ") || "Incomplete or cautionary checks"
        : "All checked hard gates passed within your slippage budget.";

  const spreadText =
    liveData?.jupExecSpreadPct != null
      ? `${liveData.jupExecSpreadPct > 0 ? "+" : ""}${liveData.jupExecSpreadPct.toFixed(2)}% vs CoinGecko`
      : "—";

  const safeSizeText =
    ladder?.safeMaxSizeUsd != null
      ? ladder.safeMaxSizeUsd > 0
        ? fmtUsd(ladder.safeMaxSizeUsd)
        : `< $${Math.min(500, appState.tradeSize)}`
      : isDemo
        ? "Live API required"
        : "—";

  const rtLossText =
    targetQ?.probed && targetQ.sellable && targetQ.roundTripLossPct != null
      ? `${targetQ.roundTripLossPct.toFixed(2)}%`
      : targetQ?.probed && !targetQ.sellable
        ? "UNSELLABLE"
        : "—";

  const smartRows = (sm?.wallets || [])
    .map(
      (w) => `
      <div class="wallet-row">
        <span><code>${esc(w.address.slice(0, 5))}…${esc(w.address.slice(-4))}</code> · ${esc(w.label.replace("_", " "))}</span>
        <span>${w.buys}B / ${w.sells}S · Token PnL ${fmtUsd(w.tokenRealizedUsd)} · <strong class="${w.stance === "exited" ? "text-red" : "text-lime"}">${esc(w.stance.toUpperCase())}</strong></span>
      </div>`
    )
    .join("");

  body.innerHTML = `
    <div class="ts-banner ${esc(asset.verdict)}">
      <div>
        <span class="verdict-pill ${esc(asset.verdict)}">${esc(asset.verdict)}</span>
        <span style="margin-left:10px;font-size:13px">${esc(bannerReasons)}</span>
      </div>
      <div class="mono" style="font-size:12px">
        Quality <strong>${asset.scores?.quality ?? "—"}/100</strong> · Coverage <strong>${asset.scores?.confidence ?? "—"}%</strong>
      </div>
    </div>

    <div class="ts-grid-2">
      <article class="ts-card">
        <h3>6-Gate Security &amp; Anti-Rug Matrix <span class="ts-card-sub">Any FAIL = BLOCKED</span></h3>
        <div class="gate-list">
          ${gates
            .map(
              (g) => `
            <div class="gate-item ${esc(g.status)}">
              <div>
                <strong>${esc(g.id)} · ${esc(g.name)}</strong>
                <span class="cell-sub">${esc(g.detail)} (${esc(g.source)})</span>
              </div>
              <span class="gate-badge ${esc(g.status)}">${esc(g.status)}</span>
            </div>`
            )
            .join("")}
        </div>
      </article>

      <article class="ts-card">
        <h3>Jupiter Live Execution &amp; Position Sizer <span class="ts-card-sub">Budget ≤ ${appState.maxSlippage}% RT</span></h3>
        <div class="sizer-kpis">
          <div class="sizer-kpi"><span>MAX SAFE SIZE</span><strong id="tsSafeMax">${safeSizeText}</strong></div>
          <div class="sizer-kpi"><span id="tsRtLabel">RT FRICTION (${fmtUsd(appState.tradeSize)})</span><strong id="tsRtLoss">${rtLossText}</strong></div>
          <div class="sizer-kpi"><span>JUP VS COINGECKO</span><strong>${esc(spreadText)}</strong></div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
          <label class="mono" style="font-size:11px;color:var(--muted)">Custom size ($):
            <input id="tsCustomSize" type="number" min="100" max="100000" step="100" value="${appState.tradeSize}" style="width:92px;background:var(--bg);border:1px solid var(--line2);border-radius:6px;padding:4px 7px;margin-left:4px">
          </label>
          <button id="tsReprobeBtn" class="secondary-button" type="button" ${isDemo ? "disabled" : ""}>Re-probe Jupiter</button>
          <span id="tsRoutesLabel" class="cell-sub" style="margin:0">${targetQ?.routes?.length ? `Routes: ${esc(targetQ.routes.join(" → "))}` : ""}</span>
        </div>
        <div id="tsLadderWrap">${renderSlippageLadderHtml(ladder, appState.maxSlippage)}</div>
      </article>
    </div>

    <div class="ts-grid-2">
      <article class="ts-card">
        <h3>Pool Price History (Hourly OHLCV) <span class="ts-card-sub">CoinGecko /ohlcv/hour</span></h3>
        <div id="tsOhlcvChart"></div>
      </article>

      <article class="ts-card">
        <h3>7-Day Holder Growth <span class="ts-card-sub">CoinGecko /holders_chart</span></h3>
        <div id="tsHoldersChart"></div>
      </article>
    </div>

    <div class="ts-grid-2">
      <article class="ts-card">
        <h3>Smart Money Conviction <span class="ts-card-sub">Non-bot Top Traders + Wallet PnL</span></h3>
        <p style="font-size:12px;color:var(--muted);margin-bottom:10px">${esc(sm?.summaryText || (isDemo ? "Switch to Live API mode to inspect wallet conviction." : "No smart-money rows available."))}</p>
        ${smartRows || `<p class="text-muted" style="font-size:11px">No profiled wallets for this pool.</p>`}
      </article>

      <article class="ts-card">
        <h3>API Call Inspector <span class="ts-card-sub">Zero fabricated numbers</span></h3>
        <div id="tsCallLog" class="call-log">${renderCallInspectorHtml()}</div>
      </article>
    </div>
  `;

  if (liveData?.ohlcv) {
    mountOhlcvChart($("#tsOhlcvChart"), liveData.ohlcv);
  } else {
    $("#tsOhlcvChart").innerHTML = `<p class="text-muted" style="font-size:12px">Hourly OHLCV requires live API mode.</p>`;
  }
  mountHoldersChart($("#tsHoldersChart"), liveData?.holdersSummary || asset.holdersSummary);

  $("#tsReprobeBtn")?.addEventListener("click", async () => {
    const customAmt = Math.max(100, Number($("#tsCustomSize")?.value || appState.tradeSize));
    const btn = $("#tsReprobeBtn");
    btn.disabled = true;
    btn.textContent = "Probing…";
    try {
      const probed = await apiJson(
        `/api/jupiter/probe?mint=${encodeURIComponent(asset.address)}&tradeSize=${customAmt}&maxSlippage=${appState.maxSlippage}`
      );
      $("#tsSafeMax").textContent =
        probed.safeMaxSizeUsd > 0 ? fmtUsd(probed.safeMaxSizeUsd) : `< $${Math.min(500, customAmt)}`;
      $("#tsRtLabel").textContent = `RT FRICTION (${fmtUsd(customAmt)})`;
      const tq = probed.targetQuote;
      $("#tsRtLoss").textContent =
        tq?.sellable && tq.roundTripLossPct != null ? `${tq.roundTripLossPct.toFixed(2)}%` : "UNSELLABLE";
      $("#tsRoutesLabel").textContent = tq?.routes?.length ? `Routes: ${tq.routes.join(" → ")}` : "";
      $("#tsLadderWrap").innerHTML = renderSlippageLadderHtml(probed, appState.maxSlippage);
      showToast(`Jupiter probed for $${customAmt}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "Re-probe Jupiter";
    }
  });
}
