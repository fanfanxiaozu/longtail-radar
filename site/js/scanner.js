import { $, $$, esc, fmtUsd, fmtNum, fmtPct, ageLabel, apiJson, showToast, renderTokenIcon } from "./api.js";
import { renderRealMiniTrend } from "./charts.js";
import { openTearsheet, closeTearsheet, buildTearsheetUrl } from "./tearsheet.js";
import { PROFILES, scoreAssetV2 } from "/lib/scoring.mjs";

const VERDICT_RANK = { PASS: 0, CAUTION: 1, BLOCKED: 2 };

export function initScanner(appState, { onOpenToken } = {}) {
  let discoverSeq = 0;
  let searchSeq = 0;
  let autoAddrTimer = null;
  let onchainState = { active: false, loading: false, query: "", mode: "", results: [] };
  const compareMap = new Map();

  function setScannerLoading(active, text = "") {
    const el = $("#scannerLoading");
    const wrap = $("#scannerTableWrap");
    if (el) el.hidden = !active;
    if (wrap) wrap.classList.toggle("is-loading", Boolean(active));
    if (text) {
      const txtEl = $("#scannerLoadingText");
      if (txtEl) txtEl.textContent = text;
    }
    if (active) {
      const empty = $("#scannerEmpty");
      if (empty) empty.hidden = true;
    }
  }

  function allKnownAssets() {
    return [...(onchainState.results || []), ...(appState.assets || [])];
  }

  function syncCompareEntries() {
    const byId = new Map();
    for (const a of appState.assets || []) byId.set(a.id, a);
    for (const a of onchainState.results || []) byId.set(a.id, a);
    for (const id of [...compareMap.keys()]) {
      if (byId.has(id)) compareMap.set(id, byId.get(id));
    }
    renderCompareDock();
  }

  function getFloorEligible() {
    if (onchainState.active) {
      return onchainState.results || [];
    }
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
    $("#kpiSource").textContent = onchainState.active
      ? `On-chain lookup (${onchainState.mode || "search"}) · ${appState.networks}`
      : appState.live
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
            <td class="cmp-col"><input type="checkbox" class="cmp-check" data-cmp-id="${esc(a.id)}" ${compareMap.has(a.id) ? "checked" : ""} aria-label="Select ${esc(a.symbol)} for comparison"></td>
            <td>
              <div class="asset-info">
                <span class="asset-icon">${icon}</span>
                <span class="asset-name">
                  <a class="row-open-link" href="${esc(rowUrl)}" target="_blank" rel="noopener noreferrer"><strong>${esc(a.name)} <i>${esc(a.symbol)}</i>${a.rugcheck?.isToken2022 ? `<span class="tag-mini">T22</span>` : ""}${a.overextended ? `<span class="tag-mini fomo">FOMO</span>` : ""}</strong></a>
                  <small>${esc(a.network)} · ${esc(a.dex)} · ${ageLabel(a.ageHours)} · feeds: ${esc((a.sources || []).join("+"))}</small>
                </span>
              </div>
            </td>
            <td class="verdict-cell">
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
    const isLoading = Boolean($("#scannerLoading") && !$("#scannerLoading").hidden);
    $("#scannerEmpty").hidden = isLoading || rows.length > 0;
    const emptyAction = $("#emptyOnchainAction");
    if (emptyAction) {
      emptyAction.hidden = !(rows.length === 0 && !onchainState.active && appState.live && appState.search.trim().length >= 2);
    }
    const baseCount = onchainState.active ? onchainState.results.length : appState.assets.length;
    $("#scannerFooterCount").textContent = onchainState.active
      ? `Showing ${rows.length} of ${baseCount} on-chain search matches`
      : `Showing ${rows.length} of ${baseCount} Solana-first candidates`;

    $$("#scannerRows input.cmp-check").forEach((cb) => {
      cb.addEventListener("change", (e) => {
        e.stopPropagation();
        const id = cb.dataset.cmpId;
        if (cb.checked) {
          if (compareMap.size >= 3) {
            cb.checked = false;
            showToast("Select up to 3 tokens for side-by-side comparison");
            return;
          }
          const found = allKnownAssets().find((x) => x.id === id);
          if (found) compareMap.set(id, found);
        } else {
          compareMap.delete(id);
        }
        renderCompareDock();
      });
    });

    $$("#scannerRows tr").forEach((tr) => {
      tr.addEventListener("click", (e) => {
        if (e.target.closest("a, input, label, button, .cmp-col")) return;
        const asset = allKnownAssets().find((x) => x.id === tr.dataset.id);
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
    renderCompareDock();
  }

  function renderCompareDock() {
    const dock = $("#compareDock");
    if (!dock) return;
    if (compareMap.size === 0 || appState.view !== "scanner") {
      dock.hidden = true;
      return;
    }
    dock.hidden = false;
    const chipsEl = $("#compareDockChips");
    if (chipsEl) {
      chipsEl.innerHTML = [...compareMap.values()]
        .map(
          (a) =>
            `<span class="cmp-chip">${esc(a.symbol || "?")} <span class="verdict-pill ${esc(a.verdict)}" style="padding:1px 5px;font-size:9px">${esc(a.verdict)}</span><button type="button" data-rm-cmp="${esc(a.id)}" aria-label="Remove ${esc(a.symbol)}">×</button></span>`
        )
        .join("");
      $$("[data-rm-cmp]", chipsEl).forEach((btn) =>
        btn.addEventListener("click", () => {
          compareMap.delete(btn.dataset.rmCmp);
          applyAndRender();
        })
      );
    }
    const countEl = $("#compareDockCount");
    if (countEl) countEl.textContent = `${compareMap.size}/3`;
    const openBtn = $("#compareOpenBtn");
    if (openBtn) {
      openBtn.disabled = compareMap.size < 2;
      openBtn.textContent = compareMap.size < 2 ? "Select 1 more pool" : "⚡ Compare Side-by-Side";
    }
  }

  function gateCell(asset, gateId) {
    const g = (asset.gates || []).find((x) => x.id === gateId);
    if (!g) return `<span class="gate-badge unknown">n/a</span>`;
    return `<span class="gate-badge ${esc(g.status)}">${esc(g.status)}</span><div class="cell-sub">${esc(g.detail || "")}</div>`;
  }

  function renderCompareTable(items) {
    const modalBody = $("#compareModalBody");
    if (!modalBody) return;
    const eligibleWinners = items.filter((a) => a.verdict !== "BLOCKED");
    const ranked = [...(eligibleWinners.length ? eligibleWinners : items)].sort(
      (a, b) =>
        (b.scores?.quality ?? 0) - (a.scores?.quality ?? 0) ||
        (a.jupiter?.roundTripLossPct ?? 999) - (b.jupiter?.roundTripLossPct ?? 999)
    );
    const winner = eligibleWinners.length ? ranked[0] : null;
    const winnerBanner = winner
      ? `<div class="cmp-verdict-banner"><strong>Execution Desk Winner: ${esc(winner.name)} (${esc(winner.symbol)})</strong> — Verdict <span class="verdict-pill ${esc(winner.verdict)}">${esc(winner.verdict)}</span> · Quality <strong>${winner.scores?.quality ?? "—"}/100</strong>${winner.jupiter?.sellable && winner.jupiter.roundTripLossPct != null ? ` · Jupiter $${appState.tradeSize} RT cost <strong>${winner.jupiter.roundTripLossPct.toFixed(2)}%</strong>` : ""}</div>`
      : `<div class="notice danger"><strong>All compared candidates failed hard anti-rug gates (BLOCKED).</strong> Avoid deploying capital to any of these pools.</div>`;

    const headers = items
      .map((a) => {
        const isWin = winner && a.id === winner.id;
        return `<th class="${isWin ? "cmp-winner" : ""}">${esc(a.name)} <i>(${esc(a.symbol)})</i>${isWin ? ` <span class="tag-mini" style="background:#173d2e;color:#34d399">BEST PICK</span>` : ""}</th>`;
      })
      .join("");

    const metricRows = [
      ["Verdict & Score", (a) => `<span class="verdict-pill ${esc(a.verdict)}">${esc(a.verdict)}</span> <span style="margin-left:6px"><strong>${a.scores?.quality ?? "—"}/100</strong></span>`],
      ["Data Coverage", (a) => `${a.scores?.confidence ?? "—"}%`],
      ["Pool Liquidity · Liq/FDV", (a) => `${fmtUsd(a.liquidity)} · ${a.liqToFdv != null ? `${(a.liqToFdv * 100).toFixed(1)}%` : "FDV n/a"}`],
      [`Jupiter RT ($${appState.tradeSize})`, (a) => (a.jupiter?.probed ? (a.jupiter.sellable && a.jupiter.roundTripLossPct != null ? `<strong class="${a.jupiter.roundTripLossPct <= appState.maxSlippage ? "text-lime" : "text-amber"}">${a.jupiter.roundTripLossPct.toFixed(2)}%</strong>` : `<strong class="text-red">${esc(a.jupiter.error || "Unsellable")}</strong>`) : `<span class="text-muted">Not probed</span>`)],
      ["1h / 6h / 24h Return", (a) => `${fmtPct(a.change1h)} / ${fmtPct(a.change6h)} / ${fmtPct(a.change24h)}`],
      ["Wash Check (tx/wallet)", (a) => (a.txPerTrader1h != null ? `${a.txPerTrader1h.toFixed(1)} tx/w · ${a.uniqueBuyers1h ?? 0}B/${a.uniqueSellers1h ?? 0}S` : `${fmtNum(a.tx24h)} txns`)],
      ["4 Pillars (D / V / R / SM)", (a) => `${a.scores?.demand ?? "—"} / ${a.scores?.valuation ?? "—"} / ${a.scores?.resilience ?? "—"} / ${a.scores?.smart ?? "—"}`],
      ["G1 · Authorities & T22", (a) => gateCell(a, "G1")],
      ["G2 · LP Lock & RugCheck", (a) => gateCell(a, "G2")],
      ["G3 · Top-10 & Dev", (a) => gateCell(a, "G3")],
      ["G5 · Liq/FDV Overhang", (a) => gateCell(a, "G5")],
      ["G6 · Jupiter Exit", (a) => gateCell(a, "G6")],
      [
        "Open Full Audit",
        (a) =>
          `<a class="ext-link" href="${esc(buildTearsheetUrl({ network: a.network, mint: a.address, pool: a.pool, demoId: appState.live ? "" : a.id }, appState))}" target="_blank" rel="noopener noreferrer">Open Tearsheet ↗</a>`,
      ],
    ];

    const bodyHtml = metricRows
      .map(
        ([label, fn]) => `
        <tr>
          <td class="cmp-metric-col">${esc(label)}</td>
          ${items.map((a) => `<td class="${winner && a.id === winner.id ? "cmp-winner" : ""}">${fn(a)}</td>`).join("")}
        </tr>`
      )
      .join("");

    modalBody.innerHTML = `
      ${winnerBanner}
      <div class="table-wrap">
        <table class="cmp-table">
          <thead><tr><th class="cmp-metric-col">METRIC / HARD GATE</th>${headers}</tr></thead>
          <tbody>${bodyHtml}</tbody>
        </table>
      </div>
    `;
  }

  async function openCompareModal() {
    const items = [...compareMap.values()];
    if (items.length < 2) {
      showToast("Select at least 2 pools to compare");
      return;
    }
    const modal = $("#compareModal");
    const modalBody = $("#compareModalBody");
    if (!modal || !modalBody) return;
    modal.hidden = false;

    const needEnrich = appState.live && items.some((a) => !a.jupiter?.probed && a.network === "solana");
    if (needEnrich) {
      modalBody.innerHTML = `<div class="detail-loading"><span class="spinner"></span> Running live CoinGecko, RugCheck &amp; Jupiter comparison checks…</div>`;
      try {
        const res = await apiJson("/api/deep-scan", {
          method: "POST",
          body: JSON.stringify({
            items,
            tradeSize: appState.tradeSize,
            maxSlippage: appState.maxSlippage,
            weights: appState.weights,
          }),
        });
        const byId = new Map((res.items || []).map((i) => [i.id, i]));
        for (const [id, cur] of compareMap.entries()) {
          if (byId.has(id)) compareMap.set(id, byId.get(id));
        }
        appState.assets = appState.assets.map((a) => byId.get(a.id) || a);
        onchainState.results = onchainState.results.map((a) => byId.get(a.id) || a);
        applyAndRender();
      } catch (err) {
        showToast(`Comparison enrichment partial: ${err.message}`);
      }
    }
    renderCompareTable([...compareMap.values()]);
  }

  function clearOnchainSearch({ keepInput = false } = {}) {
    searchSeq++;
    clearTimeout(autoAddrTimer);
    onchainState = { active: false, loading: false, query: "", mode: "", results: [] };
    const banner = $("#onchainSearchBanner");
    if (banner) banner.hidden = true;
    if (!keepInput) {
      appState.search = "";
      const input = $("#searchInput");
      if (input) input.value = "";
    }
    applyAndRender();
  }

  async function runOnchainSearch(rawQuery) {
    const q = String(rawQuery || "").trim();
    if (q.length < 2) {
      showToast("Enter at least 2 characters, a symbol, or a Solana Mint/Pool CA");
      return;
    }
    if (!appState.live) {
      showToast("On-chain global lookup requires live CoinGecko API mode");
      return;
    }
    const mySeq = ++searchSeq;
    const btn = $("#onchainSearchBtn");
    setScannerLoading(true, `Searching Solana on-chain pools for "${q}" & probing RugCheck + Jupiter…`);
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Searching…";
    }
    try {
      const qs = new URLSearchParams({
        q,
        networks: appState.networks,
        tradeSize: String(appState.tradeSize),
        maxSlippage: String(appState.maxSlippage),
      }).toString();
      const data = await apiJson(`/api/search?${qs}`);
      if (mySeq !== searchSeq) return;
      onchainState = {
        active: true,
        loading: false,
        query: q,
        mode: data.mode || "keyword",
        results: data.assets || [],
      };
      appState.verdictFilter = "all";
      $$(".verdict-tabs .tab").forEach((b) => b.classList.toggle("active", b.dataset.verdict === "all"));
      const banner = $("#onchainSearchBanner");
      const textEl = $("#onchainSearchText");
      if (banner && textEl) {
        banner.hidden = false;
        textEl.textContent = `On-Chain Lookup (${onchainState.mode}): "${q}" — ${onchainState.results.length} pool${onchainState.results.length === 1 ? "" : "s"} scored via G1–G6 (local floor filters bypassed)`;
      }
      setScannerLoading(false);
      syncCompareEntries();
      applyAndRender();
      void hydrateTopSparklines(8, discoverSeq);
    } catch (err) {
      if (mySeq !== searchSeq) return;
      showToast(`On-chain search failed: ${err.message}`);
    } finally {
      if (mySeq === searchSeq) {
        setScannerLoading(false);
        if (btn) {
          btn.disabled = false;
          btn.textContent = "On-Chain ↵";
        }
      }
    }
  }

  async function refreshScanner() {
    const mySeq = ++discoverSeq;
    const notice = $("#globalNotice");
    const refreshBtn = $("#refreshBtn");
    refreshBtn.disabled = true;
    notice.hidden = true;
    clearOnchainSearch({ keepInput: false });
    setScannerLoading(true, "Scanning Solana CoinGecko feeds & evaluating Hard Risk Gates G1–G6…");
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
        setScannerLoading(false);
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
      setScannerLoading(false);
      applyAndRender();

      // Auto-verify Top 6 visible Solana candidates + hydrate 24h OHLCV sparklines for top rows
      if (appState.networks === "solana") {
        void runDeepScan(6, { silent: true, seq: mySeq }).then(() => hydrateTopSparklines(12, mySeq));
      } else {
        void hydrateTopSparklines(12, mySeq);
      }
    } catch (err) {
      if (mySeq !== discoverSeq) return;
      setScannerLoading(false);
      notice.hidden = false;
      notice.className = "notice danger";
      notice.textContent = `Discovery error: ${err.message}`;
    } finally {
      if (mySeq === discoverSeq) {
        setScannerLoading(false);
        refreshBtn.disabled = false;
      }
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
      onchainState.results = (onchainState.results || []).map((a) => {
        if (map[a.id]) {
          changed = true;
          return { ...a, ohlcvCloses: map[a.id] };
        }
        return a;
      });
      if (changed) {
        syncCompareEntries();
        applyAndRender();
      }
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
      onchainState.results = (onchainState.results || []).map((a) => byId.get(a.id) || a);
      syncCompareEntries();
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
    clearTimeout(autoAddrTimer);
    if (!appState.search.trim() && onchainState.active) {
      clearOnchainSearch({ keepInput: true });
      return;
    }
    if (onchainState.active) {
      onchainState = { active: false, loading: false, query: "", mode: "", results: [] };
      const banner = $("#onchainSearchBanner");
      if (banner) banner.hidden = true;
    }
    applyAndRender();
    const trimmed = appState.search.trim();
    if (appState.live && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed) && getFloorEligible().length === 0) {
      autoAddrTimer = setTimeout(() => {
        if (appState.search.trim() === trimmed) void runOnchainSearch(trimmed);
      }, 280);
    }
  });
  $("#searchInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runOnchainSearch(appState.search);
    }
  });
  $("#onchainSearchBtn")?.addEventListener("click", () => void runOnchainSearch(appState.search));
  $("#emptyOnchainLookupBtn")?.addEventListener("click", () => void runOnchainSearch(appState.search));
  $("#clearOnchainSearchBtn")?.addEventListener("click", () => clearOnchainSearch());

  $("#compareOpenBtn")?.addEventListener("click", () => void openCompareModal());
  $("#compareClearBtn")?.addEventListener("click", () => {
    compareMap.clear();
    applyAndRender();
  });
  $("#compareCloseBtn")?.addEventListener("click", () => {
    const m = $("#compareModal");
    if (m) m.hidden = true;
  });
  $("#compareModal")?.addEventListener("click", (e) => {
    if (e.target.id === "compareModal") e.target.hidden = true;
  });
  window.addEventListener("keydown", (e) => {
    const m = $("#compareModal");
    if (e.key === "Escape" && m && !m.hidden) m.hidden = true;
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

  return { refreshScanner, applyAndRender, syncCompareDock: renderCompareDock };
}
