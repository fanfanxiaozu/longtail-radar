import { $, $$, apiJson, showToast } from "./api.js";
import { initScanner } from "./scanner.js";
import { initAudit } from "./audit.js";
import { initWallet } from "./wallet.js";
import { initRwa } from "./rwa.js";
import { initArb } from "./arb.js";
import { openTearsheet, closeTearsheet, exportCurrentRiskMemo } from "./tearsheet.js";
import { PROFILES } from "/lib/scoring.mjs";

const DEFAULT_TITLE = "LongTail Radar — Solana Pre-Trade Risk & Execution Terminal";

const appState = {
  view: "scanner",
  live: false,
  profile: "early",
  networks: "solana",
  includeMajors: false,
  tradeSize: 2000,
  maxSlippage: 3,
  minLiquidity: PROFILES.early.minLiquidity,
  minVolume: PROFILES.early.minVolume,
  minTx: PROFILES.early.minTx,
  weights: { ...PROFILES.early.weights },
  verdictFilter: "all",
  search: "",
  sort: "verdict",
  assets: [],
  feedsSucceeded: 0,
  majorsFilteredCount: 0,
  scannerLoaded: false,
  currentTokenTarget: null,
};

async function bootstrap() {
  document.addEventListener(
    "load",
    (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.closest(".asset-icon")) return;
      img.classList.add("loaded");
      img.closest(".asset-icon")?.classList.add("has-img");
    },
    true
  );
  document.addEventListener(
    "error",
    (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.closest(".asset-icon")) return;
      img.remove();
    },
    true
  );

  const params = new URLSearchParams(window.location.search);
  const urlTradeSize = Number(params.get("tradeSize"));
  const urlMaxSlip = Number(params.get("maxSlippage"));
  if ([500, 2000, 5000, 10000].includes(urlTradeSize)) {
    appState.tradeSize = urlTradeSize;
    if ($("#globalTradeSize")) $("#globalTradeSize").value = String(urlTradeSize);
  }
  if ([1, 3, 5, 10].includes(urlMaxSlip)) {
    appState.maxSlippage = urlMaxSlip;
    if ($("#globalMaxSlippage")) $("#globalMaxSlippage").value = String(urlMaxSlip);
  }

  try {
    const status = await apiJson("/api/status");
    appState.live = Boolean(status.live);
  } catch {
    appState.live = false;
  }

  const badge = $("#modeBadge");
  if (badge) {
    badge.classList.toggle("live", appState.live);
    badge.innerHTML = `<i></i> ${appState.live ? "LIVE DATA" : "DEMO DATA"}`;
  }

  let scanner;
  const audit = initAudit(appState);
  const wallet = initWallet(appState);
  const rwa = initRwa(appState);
  const arb = initArb(appState);

  function openTokenStandalone(target, pushUrl = null) {
    appState.view = "token";
    appState.currentTokenTarget = target;
    if (pushUrl) {
      try { window.history.pushState({ view: "token" }, "", pushUrl); } catch {}
    }
    $$(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === "scanner"));
    $$(".view-panel").forEach((p) => {
      p.hidden = p.id !== "tearsheetPanel";
    });
    openTearsheet(target, appState, (updated) => {
      const idx = appState.assets.findIndex((x) => x.id === updated.id);
      if (idx >= 0) {
        appState.assets[idx] = updated;
        scanner.applyAndRender();
      }
    });
  }

  scanner = initScanner(appState, {
    onOpenToken: (asset, url) => openTokenStandalone(asset, url),
  });

  function switchView(view, opts = {}) {
    closeTearsheet();
    if (view !== "arb") arb.stopAutoPoll();
    appState.view = view;
    appState.currentTokenTarget = null;
    document.title = DEFAULT_TITLE;
    if (window.location.search.includes("view=") && !opts.keepQuery) {
      try { window.history.pushState({ view }, "", "/"); } catch {}
    }
    $$(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
    $$(".view-panel").forEach((p) => {
      p.hidden = p.id !== `view-${view}`;
    });
    scanner.syncCompareDock?.();
    if (view === "scanner" && !appState.scannerLoaded) {
      appState.scannerLoaded = true;
      scanner.refreshScanner();
    }
    if (view === "audit") audit.loadAudit();
    if (view === "wallet") {
      if (opts.walletAddress) wallet.inspectWallet(opts.walletAddress);
      else wallet.ensureLoaded();
    }
    if (view === "rwa") rwa.loadRwa();
    if (view === "arb") arb.ensureLoaded();
  }

  $$(".nav-tab").forEach((btn) =>
    btn.addEventListener("click", () => switchView(btn.dataset.view))
  );
  $$("[data-view-link]").forEach((link) =>
    link.addEventListener("click", (e) => {
      e.preventDefault();
      switchView(link.dataset.viewLink);
    })
  );
  $("#tsBackBtn")?.addEventListener("click", () => switchView("scanner"));
  $("#tsExportMemoBtn")?.addEventListener("click", () => exportCurrentRiskMemo());
  $("#tsCopyLinkBtn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      showToast("Shareable tearsheet link copied");
    } catch {
      showToast("Copy link from address bar");
    }
  });

  $("#globalTradeSize")?.addEventListener("change", (e) => {
    appState.tradeSize = Number(e.target.value) || 2000;
    if (appState.view === "scanner") scanner.refreshScanner();
    if (appState.view === "token" && appState.currentTokenTarget) openTokenStandalone(appState.currentTokenTarget);
    if (appState.view === "rwa") rwa.loadRwa();
    if (appState.view === "arb") arb.loadArb();
  });

  $("#globalMaxSlippage")?.addEventListener("change", (e) => {
    appState.maxSlippage = Number(e.target.value) || 3;
    if (appState.view === "scanner") scanner.refreshScanner();
    if (appState.view === "token" && appState.currentTokenTarget) openTokenStandalone(appState.currentTokenTarget);
    if (appState.view === "wallet" && $("#walletAddressInput")?.value?.trim()) $("#walletScanBtn")?.click();
  });

  window.addEventListener("popstate", () => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("view") === "token" && p.get("mint")) {
      openTokenStandalone({
        network: p.get("network") || "solana",
        mint: p.get("mint"),
        pool: p.get("pool") || "",
        demoId: p.get("demoId") || "",
      });
    } else if (p.get("view") === "wallet" && p.get("address")) {
      switchView("wallet", { keepQuery: true, walletAddress: p.get("address") });
    } else {
      switchView("scanner");
    }
  });

  $("#refreshBtn")?.addEventListener("click", () => {
    if (appState.view === "scanner") scanner.refreshScanner();
    else if (appState.view === "token" && appState.currentTokenTarget) openTokenStandalone(appState.currentTokenTarget);
    else if (appState.view === "audit") audit.loadAudit();
    else if (appState.view === "rwa") rwa.loadRwa();
    else if (appState.view === "arb") arb.loadArb();
    else if (appState.view === "wallet") $("#walletScanBtn")?.click();
  });

  if (params.get("view") === "token" && params.get("mint")) {
    openTokenStandalone({
      network: params.get("network") || "solana",
      mint: params.get("mint"),
      pool: params.get("pool") || "",
      demoId: params.get("demoId") || "",
    });
  } else if (params.get("view") === "wallet" && params.get("address")) {
    switchView("wallet", { keepQuery: true, walletAddress: params.get("address") });
  } else {
    appState.scannerLoaded = true;
    await scanner.refreshScanner();
  }
}

bootstrap();
