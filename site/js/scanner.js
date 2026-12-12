import { $, $$, esc, fmtUsd, fmtNum, fmtPct, ageLabel, apiJson, showToast, renderTokenIcon } from "./api.js";
import { renderRealMiniTrend } from "./charts.js";
import { openTearsheet, closeTearsheet, buildTearsheetUrl } from "./tearsheet.js";
import { PROFILES, scoreAssetV2 } from "/lib/scoring.mjs";

const VERDICT_RANK = { PASS: 0, CAUTION: 1, BLOCKED: 2 };

export function initScanner(appState, { onOpenToken } = {}) {
  let discoverSeq = 0;

  function getFloorEligible() {
    const q = appState.search.trim().toLowerCase();
    return (appState.assets || []).filter((a) => {
      if ((a.liquidity ?? 0) < appState.minLiquidity) return false;
      if ((a.volume24h ?? 0) < appState.minVolume) return false;
      if ((a.tx24h ?? 0) < appState.minTx) return false;
      if (q && !`${a.name} ${a.symbol} ${a.address} ${a.dex} ${a.pool}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function sortRows(rows) {
    return [...rows].sort((a, b) => {
      if (appState.sort === "quality") return (b.scores?.quality ?? 0) - (a.scores?.quality ?? 0);
      if (appState.sort === "liquidity") return (b.liquidity ?? 0) - (a.liquidity ?? 0);
      if (appState.sort === "volume") return (b.volume24h ?? 0) - (a.volume24h ?? 0);
      if (appState.sort === "newest") return (a.ageHours ?? 1e9) - (b.ageHours ?? 1e9);
      return (
        (VERDICT_RANK[a.verdict] ?? 9) - (VERDICT_RANK[b.verdict] ?? 9) ||
        (b.scores?.quality ?? 0) - (a.scores?.quality ?? 0)
      );
    });
  }

  function syncKpis(eligible) {
    $("#kpiTotal").textContent = eligible.length;
    $("#kpiPass").textContent = eligible.filter((a) => a.verdict === "PASS").length;
    $("#kpiBlocked").textContent = eligible.filter((a) => a.verdict === "BLOCKED").length;
    $("#kpiUpdated").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    $("#kpiSource").textContent = appState.live
      ? `${appState.feedsSucceeded || 4}/4 CoinGecko feeds · ${appState.networks}`
      : "Illustrative sample snapshot";
    $("#kpiMajorsHint").textContent = appState.majorsFilteredCount
      ? `${appState.majorsFilteredCount} major/stable pairs filtered out`
      : "Majors & stables filtered";

    $("#tabAllCount").textContent = eligible.length;
    $("#tabPassCount").textContent = eligible.filter((a) => a.verdict === "PASS").length;
    $("#tabCautionCount").textContent = eligible.filter((a) => a.verdict === "CAUTION").length;
    $("#tabBlockedCount").textContent = eligible.filter((a) => a.verdict === "BLOCKED").length;
  }

  function applyAndRender() {
    const eligible = getFloorEligible();
    syncKpis(eligible);
    const rows = sortRows(
      appState.verdictFilter === "all"
        ? eligible
        : eligible.filter((a) => a.verdict === appState.verdictFilter)
    );

    const tbody = $("#scannerRows");
    const html = rows
      .map((a) => {
        const jupSummary = a.jupiter?.probed
          ? a.jupiter.sellable && a.jupiter.roundTripLossPct != null
            ? `Jup RT ${a.jupiter.roundTripLossPct.toFixed(2)}%`
            : a.jupiter.error || "Jupiter route unavailable"
          : "Click or Deep Scan for LP & Jup";
        const reason =
          a.verdict === "BLOCKED"
            ? a.blockedReasons?.[0] || "Blocked by hard gate"
            : a.warnings?.[0] || jupSummary;
        const reasonCls = a.verdict === "BLOCKED" ? "bad" : a.warnings?.length ? "warn" : "";
        const liqFdv = a.liqToFdv != null ? `${(a.liqToFdv * 100).toFixed(1)}% Liq/FDV` : "FDV n/a";
        const wash =
          a.txPerTrader1h != null
            ? `${a.txPerTrader1h.toFixed(1)} tx/wallet${a.uniqueBuyers1h != null ? ` · ${a.uniqueBuyers1h}B/${a.uniqueSellers1h}S` : ""}`
            : `${fmtNum(a.tx24h)} txns`;
        const icon = renderTokenIcon(a.image, a.symbol);
        const ch6 = a.change6h;
        const chCls = ch6 > 0 ? "change-pos" : ch6 < 0 ? "change-neg" : "change-flat";

        const rowUrl = buildTearsheetUrl(
          {
            network: a.network,
            mint: a.address,
            pool: a.pool,
            demoId: appState.live ? "" : a.id,
          },
          appState
        );

        return `
          <tr data-id="${esc(a.id)}" class="${a.verdict === "BLOCKED" ? "row-blocked" : ""}">
            <td>
              <div class="asset-info">
                <span class="asset-icon">${icon}</span>
                <span class="asset-name">
                  <a class="row-open-link" href="${esc(rowUrl)}" target="_blank" rel="noopener noreferrer"><strong>${esc(a.name)} <i>${esc(a.symbol)}</i>${a.rugcheck?.isToken2022 ? `<span class="tag-mini">T22</span>` : ""}${a.overextended ? `<span class="tag-mini fomo">FOMO</span>` : ""}</strong></a>
                  <small>${esc(a.network)} · ${esc(a.dex)} · ${ageLabel(a.ageHours)} · feeds: ${esc((a.sources || []).join("+"))}</small>
                </span>
              </div>
            </td>
            <td>
              <span class="verdict-pill ${esc(a.verdict)}">${esc(a.verdict)}</span>
              <span class="cell-sub ${reasonCls}">${esc(reason)}</span>
            </td>
            <td>
              <span class="cell-main">${fmtUsd(a.liquidity)}</span>
              <span class="cell-sub">${a.fdv ? `FDV ${fmtUsd(a.fdv)} · ` : ""}${esc(liqFdv)}</span>
            </td>
            <td>
              <span class="cell-main">${fmtUsd(a.volume24h)}</span>
              <span class="cell-sub">${esc(wash)}</span>
            </td>
            <td>
              <div class="traj-wrap">
                <div>
                  <span class="cell-main ${chCls}">${fmtPct(ch6)} <small style="color:var(--dim);font-size:10px">(6h)</small></span>
                  <span class="cell-sub">1h ${fmtPct(a.change1h)} · 24h ${fmtPct(a.change24h)}</span>
                </div>
                ${renderRealMiniTrend(a)}
              </div>
            </td>
            <td>
              <span class="cell-main">${a.scores?.quality ?? "—"}/100</span>
              <span class="cell-sub">D ${a.scores?.demand ?? "—"} · V ${a.scores?.valuation ?? "—"} · R ${a.scores?.resilience ?? "—"} · Cov ${a.scores?.confidence ?? "—"}%</span>
            </td>
            <td class="mono text-muted"><a class="row-arrow-link" href="${esc(rowUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open Pre-Trade Tearsheet">↗</a></td>
          </tr>
        `;
      })
      .join("");

    tbody.innerHTML = html;
    $("#scannerEmpty").hidden = rows.length > 0;
    $("#scannerFooterCount").textContent = `Showing ${rows.length} of ${appState.assets.length} Solana-first candidates`;

    $$("#scannerRows tr").forEach((tr) => {
      tr.addEventListener("click", (e) => {
        if (e.target.closest("a")) return;
        const asset = appState.assets.find((x) => x.id === tr.dataset.id);
        if (!asset) return;
        const url = buildTearsheetUrl(
          {
            network: asset.network,
            mint: asset.address,
            pool: asset.pool,
            demoId: appState.live ? "" : asset.id,
          },
          appState
        );
        const win = window.open(url, "_blank");
        if (win) {
          try { win.opener = null; } catch {}
        } else {
          showToast("Popup blocked — click the token name or ↗ to open Tearsheet in a new tab");
        }
      });
    });
  }

  async function refreshScanner() {
    const mySeq = ++discoverSeq;
    const notice = $("#globalNotice");
    const refreshBtn = $("#refreshBtn");
    refreshBtn.disabled = true;
    notice.hidden = true;
    closeTearsheet();

    try {
      if (!appState.live) {
        const demo = await fetch("/data/demo.json").then((r) => r.json());
        if (mySeq !== discoverSeq) return;
        appState.assets = (demo.assets || []).map((row) =>
          scoreAssetV2(
            row,
            { security: row.demoSecurity, rugcheck: row.demoRugcheck, jupiter: row.demoJupiter },
            appState.weights,
            { maxSlippagePct: appState.maxSlippage }
          )
        );
        appState.majorsFilteredCount = 0;
        notice.hidden = false;
        notice.className = "notice";
        notice.textContent = "Demo mode: showing illustrative sample data. Add COINGECKO_API_KEY in .env for live Solana discovery, RugCheck, and Jupiter quotes.";
        applyAndRender();
        return;
      }

      const qs = new URLSearchParams({
        profile: appState.profile,
        networks: appState.networks,
        includeMajors: appState.includeMajors ? "1" : "0",
        tradeSize: String(appState.tradeSize),
        maxSlippage: String(appState.maxSlippage),
        minLiquidity: String(appState.minLiquidity),
        minVolume: String(appState.minVolume),
        minTx: String(appState.minTx),
      }).toString();

      const data = await apiJson(`/api/discover?${qs}`);
      if (mySeq !== discoverSeq) return;
      appState.assets = data.assets || [];
      appState.feedsSucceeded = data.feedsSucceeded;
      appState.majorsFilteredCount = data.majorsFilteredCount || 0;
      applyAndRender();

      // Auto-verify Top 6 visible Solana candidates + hydrate 24h OHLCV sparklines for top rows
      if (appState.networks === "solana") {
        void runDeepScan(6, { silent: true, seq: mySeq }).then(() => hydrateTopSparklines(12, mySeq));
      } else {
        void hydrateTopSparklines(12, mySeq);
      }
    } catch (err) {
      if (mySeq !== discoverSeq) return;
      notice.hidden = false;
      notice.className = "notice danger";
      notice.textContent = `Discovery error: ${err.message}`;
    } finally {
      if (mySeq === discoverSeq) refreshBtn.disabled = false;
    }
  }

  async function hydrateTopSparklines(limit = 12, seq = discoverSeq) {
    if (!appState.live || seq !== discoverSeq) return;
    const targets = sortRows(getFloorEligible())
      .filter((a) => a.pool && !a.ohlcvCloses)
      .slice(0, limit)
      .map((a) => ({ id: a.id, network: a.network, pool: a.pool }));
    if (!targets.length) return;
    try {
      const res = await apiJson("/api/sparklines", {
        method: "POST",
        body: JSON.stringify({ items: targets }),
      });
      if (seq !== discoverSeq) return;
      const map = res.sparklines || {};
      let changed = false;
      appState.assets = appState.assets.map((a) => {
        if (map[a.id]) {
          changed = true;
          return { ...a, ohlcvCloses: map[a.id] };
        }
        return a;
      });
      if (changed) applyAndRender();
    } catch {
      // Multi-horizon real trajectory remains visible as fallback
    }
  }

  async function runDeepScan(limit = 8, { silent = false, seq = discoverSeq } = {}) {
    if (!appState.live) {
      if (!silent) showToast("Deep Scan requires live CoinGecko API mode");
      return;
    }
    const ordered = sortRows(getFloorEligible());
    const pool = silent
      ? ordered.filter((a) => a.verdict !== "BLOCKED" && !a.jupiter?.probed)
      : ordered.filter((a) => a.verdict !== "BLOCKED");
    const candidates = pool.slice(0, limit);
    if (!candidates.length) {
      if (!silent) showToast("No eligible candidates to deep-scan");
      return;
    }
    const btn = $("#deepScanBtn");
    const hint = $("#deepScanHint");
    btn.disabled = true;
    btn.textContent = silent ? `⏳ Auto-verifying Top ${candidates.length}…` : `⏳ Deep scanning Top ${candidates.length}…`;
    if (hint && silent) hint.textContent = `Auto-verifying Top ${candidates.length} candidates (CoinGecko + RugCheck + Jupiter)…`;
    try {
      const res = await apiJson("/api/deep-scan", {
        method: "POST",
        body: JSON.stringify({
          items: candidates,
          tradeSize: appState.tradeSize,
          maxSlippage: appState.maxSlippage,
          weights: appState.weights,
        }),
      });
      if (seq !== discoverSeq) return;
      const byId = new Map((res.items || []).map((i) => [i.id, i]));
      appState.assets = appState.assets.map((a) => byId.get(a.id) || a);
      applyAndRender();
      if (!silent) showToast(`Deep-scanned ${res.items?.length || 0} pools (CoinGecko + RugCheck + Jupiter)`);
    } catch (err) {
      if (!silent) showToast(`Deep scan failed: ${err.message}`);
    } finally {
      if (seq === discoverSeq) {
        btn.disabled = false;
        btn.textContent = "⚡ Deep Scan Top 8 (LP + Jupiter)";
        if (hint) hint.textContent = "Runs CoinGecko Info/Holders + RugCheck LP + Jupiter RT quote";
      }
    }
  }

  // Wire controls
  $$(".verdict-tabs .tab").forEach((btn) =>
    btn.addEventListener("click", () => {
      $$(".verdict-tabs .tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      appState.verdictFilter = btn.dataset.verdict;
      applyAndRender();
    })
  );

  $("#searchInput")?.addEventListener("input", (e) => {
    appState.search = e.target.value;
    applyAndRender();
  });
  $("#sortSelect")?.addEventListener("change", (e) => {
    appState.sort = e.target.value;
    applyAndRender();
  });
  $("#networkSelect")?.addEventListener("change", (e) => {
    appState.networks = e.target.value;
    refreshScanner();
  });
  $("#includeMajorsToggle")?.addEventListener("change", (e) => {
    appState.includeMajors = e.target.checked;
    refreshScanner();
  });

  $$(".strategy-bar .strategy-preset").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = btn.dataset.profile;
      const p = PROFILES[id];
      if (!p) return;
      $$(".strategy-bar .strategy-preset").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      appState.profile = id;
      appState.minLiquidity = p.minLiquidity;
      appState.minVolume = p.minVolume;
      appState.minTx = p.minTx;
      appState.weights = { ...p.weights };
      $("#minLiqSelect").value = String(p.minLiquidity);
      $("#minVolSelect").value = String(p.minVolume);
      $("#minTxSelect").value = String(p.minTx);
      for (const [k, val] of Object.entries(p.weights)) {
        const input = document.querySelector(`[data-w="${k}"]`);
        if (input) input.value = val;
        const lbl = $(`#w${k[0].toUpperCase()}${k.slice(1)}Val`);
        if (lbl) lbl.textContent = val;
      }
      refreshScanner();
    })
  );

  ["minLiqSelect", "minVolSelect", "minTxSelect"].forEach((id) => {
    $(`#${id}`)?.addEventListener("change", () => {
      appState.minLiquidity = Number($("#minLiqSelect").value);
      appState.minVolume = Number($("#minVolSelect").value);
      appState.minTx = Number($("#minTxSelect").value);
      refreshScanner();
    });
  });

  $$("[data-w]").forEach((slider) => {
    slider.addEventListener("input", () => {
      const k = slider.dataset.w;
      appState.weights[k] = Number(slider.value);
      const lbl = $(`#w${k[0].toUpperCase()}${k.slice(1)}Val`);
      if (lbl) lbl.textContent = slider.value;
      appState.assets = appState.assets.map((a) =>
        scoreAssetV2(
          a,
          {
            security: a.security,
            rugcheck: a.rugcheck,
            jupiter: a.jupiter,
            holdersSummary: a.holdersSummary,
            smartMoney: a.smartMoney,
          },
          appState.weights,
          { maxSlippagePct: appState.maxSlippage }
        )
      );
      applyAndRender();
    });
  });

  $("#deepScanBtn")?.addEventListener("click", () => runDeepScan(8, { silent: false }));

  return { refreshScanner, applyAndRender };
}
