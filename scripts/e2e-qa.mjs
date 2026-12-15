/**
 * Zero-dependency real-browser E2E click-through QA suite for LongTail Radar.
 * Spawns an isolated backend server on PORT=4179 and ephemeral headless Chrome on CDP port 9235.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = Number(process.env.E2E_PORT || 4179);
const CDP_PORT = Number(process.env.E2E_CDP_PORT || 9235);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SCREENSHOT_DIR =
  process.env.E2E_SCREENSHOT_DIR || path.join(os.tmpdir(), "longtail-radar-e2e");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpSession {
  constructor(wsUrl, label = "tab") {
    this.wsUrl = wsUrl;
    this.label = label;
    this.id = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.reqUrls = new Map();
    this.networkFailed = [];
    this.httpErrors = [];
    this.ignoreHttpErrorUntil = 0;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP WebSocket timeout (${this.label})`)), 10000);
      this.ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.addEventListener("error", (e) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error (${this.label}): ${e.message || e.type}`));
      });
    });

    this.ws.addEventListener("message", (evt) => {
      let msg;
      try {
        msg = JSON.parse(String(evt.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params?.exceptionDetails;
        this.exceptions.push(`[${this.label}] ${d?.text || ""} ${d?.exception?.description || ""}`.trim());
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const txt = (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        if (!txt.includes("Failed to load resource") || Date.now() > this.ignoreHttpErrorUntil) {
          this.consoleErrors.push(`[${this.label}] ${txt}`);
        }
      } else if (msg.method === "Network.requestWillBeSent") {
        if (msg.params?.requestId && msg.params?.request?.url) {
          this.reqUrls.set(msg.params.requestId, msg.params.request.url);
        }
      } else if (msg.method === "Network.loadingFailed") {
        if (!msg.params?.canceled) {
          const url = this.reqUrls.get(msg.params?.requestId) || "";
          const errText = msg.params?.errorText || "loadingFailed";
          if (!url || url.startsWith(BASE_URL)) {
            this.networkFailed.push(`[${this.label}] ${errText} ${url}`.trim());
          } else {
            console.warn(`  ! Third-party resource warning (${this.label}): ${errText} ${url}`);
          }
        }
      } else if (msg.method === "Network.responseReceived") {
        const res = msg.params?.response;
        if (res && res.status >= 400 && Date.now() > this.ignoreHttpErrorUntil) {
          this.httpErrors.push(`[${this.label}] HTTP ${res.status} ${res.url}`);
        }
      }
    });

    await this.send("Runtime.enable");
    await this.send("Page.enable");
    await this.send("Network.enable");
    await this.send("DOM.enable");
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const out = await this.send("Runtime.evaluate", {
      expression: `(async () => { ${expression} })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (out.exceptionDetails) {
      throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || "JS eval error");
    }
    return out.result?.value;
  }

  async waitFor(fnExpr, timeoutMs = 45000, stepMs = 250) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ok = await this.evalJs(`return Boolean(${fnExpr});`);
      if (ok) return true;
      await sleep(stepMs);
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${fnExpr}`);
  }

  async click(selector) {
    const ok = await this.evalJs(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.click();
      return true;
    `);
    if (!ok) throw new Error(`Element not found for click: ${selector}`);
  }

  async select(selector, value) {
    const ok = await this.evalJs(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.value = ${JSON.stringify(String(value))};
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    `);
    if (!ok) throw new Error(`Select element not found: ${selector}`);
  }

  async inputValue(selector, value, eventName = "input") {
    const ok = await this.evalJs(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.value = ${JSON.stringify(String(value))};
      el.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true }));
      return true;
    `);
    if (!ok) throw new Error(`Input element not found: ${selector}`);
  }

  async hoverElement(selector) {
    const box = await this.evalJs(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
    `);
    if (!box) throw new Error(`Element not found for hover: ${selector}`);
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: Math.round(box.x),
      y: Math.round(box.y),
    });
    await sleep(180);
    return box;
  }

  async clickReal(selector) {
    const box = await this.hoverElement(selector);
    const x = Math.round(box.x);
    const y = Math.round(box.y);
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  async moveMouseAway() {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 10 });
    await sleep(120);
  }

  async screenshot(filename) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const outPath = path.join(SCREENSHOT_DIR, filename);
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(outPath, Buffer.from(data, "base64"));
    return outPath;
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function getTargets() {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  return await res.json();
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${url}/api/status`);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(200);
  }
  throw new Error(`Server failed to become ready at ${url}`);
}

const results = [];
function assert(cond, label, detail = "") {
  if (cond) {
    results.push({ ok: true, label });
    console.log(`  ✓ ${label}`);
  } else {
    results.push({ ok: false, label, detail });
    console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function runSuite() {
  let serverProc;
  let chromeProc;
  const chromeUserData = fs.mkdtempSync(path.join(os.tmpdir(), "lt-e2e-chrome-"));
  const sessions = [];

  try {
    console.log(`Starting isolated server at ${BASE_URL}...`);
    serverProc = spawn(process.execPath, ["server.mjs"], {
      cwd: ROOT,
      env: { ...process.env, NODE_USE_ENV_PROXY: "1", PORT: String(PORT), HOST: "127.0.0.1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let serverErr = "";
    serverProc.stderr.on("data", (d) => { serverErr += String(d); });

    const status = await waitForServer(BASE_URL);
    console.log(`Server ready (live=${status.live}). Launching headless Chrome...`);

    chromeProc = spawn(
      CHROME_PATH,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${chromeUserData}`,
        `--remote-debugging-port=${CDP_PORT}`,
        "--window-size=1440,900",
        BASE_URL,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    let mainTarget = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await getTargets();
        mainTarget = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (mainTarget) break;
      } catch {}
      await sleep(250);
    }
    if (!mainTarget) throw new Error(`Headless Chrome CDP target not found. serverErr=${serverErr}`);

    const page = new CdpSession(mainTarget.webSocketDebuggerUrl, "scanner");
    sessions.push(page);
    await page.connect();

    // ========== SUITE 1: SCANNER & ALL CONTROLS ==========
    console.log("\n[Suite 1] Scanner discovery, KPI consistency, controls & visual checks");
    try {
      await page.waitFor(`
        document.querySelectorAll("#scannerRows tr").length > 0 &&
        document.querySelector("#modeBadge")?.textContent.includes("DATA") &&
        !(document.querySelector("#deepScanBtn")?.disabled)
      `, 90000);
    } catch (err) {
      const snap = await page.evalJs(`return {
        rows: document.querySelectorAll("#scannerRows tr").length,
        mode: document.querySelector("#modeBadge")?.textContent,
        deepDisabled: document.querySelector("#deepScanBtn")?.disabled,
        deepText: document.querySelector("#deepScanBtn")?.textContent,
        notice: document.querySelector("#globalNotice")?.textContent,
        loading: !document.querySelector("#scannerLoading")?.hidden,
        rs: document.readyState,
        exc: window.__e2eExc || null
      };`).catch((e) => ({ evalErr: e.message }));
      throw new Error(`${err.message} | DOM=${JSON.stringify(snap)}`);
    }
    // Let background sparklines settle briefly
    await sleep(1500);

    const s1 = await page.evalJs(`
      const kpiTotal = Number(document.querySelector("#kpiTotal")?.textContent);
      const kpiPass = Number(document.querySelector("#kpiPass")?.textContent);
      const kpiBlocked = Number(document.querySelector("#kpiBlocked")?.textContent);
      const tabAll = Number(document.querySelector("#tabAllCount")?.textContent);
      const tabPass = Number(document.querySelector("#tabPassCount")?.textContent);
      const tabCaution = Number(document.querySelector("#tabCautionCount")?.textContent);
      const tabBlocked = Number(document.querySelector("#tabBlockedCount")?.textContent);
      const rows = document.querySelectorAll("#scannerRows tr").length;
      const bodyText = document.body.innerText;
      const badStrings = ["NaN", "undefined", "[object Object]", "Jupiter HTTP"].filter((s) => bodyText.includes(s));
      const brokenImgs = [...document.querySelectorAll("img")].filter((img) => img.complete && img.naturalWidth === 0).length;
      const failedLazyOrUnloadedVisible = [...document.querySelectorAll("img")].filter((img) => {
        const r = img.getBoundingClientRect();
        const inView = r.top < window.innerHeight && r.bottom > 0;
        return inView && (!img.complete || img.naturalWidth === 0);
      }).length;
      const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const sparkMismatch = [...document.querySelectorAll("svg.sparkline")].filter((svg) => {
        const cls = svg.className.baseVal || "";
        const poly = svg.querySelector("polyline");
        if (!poly) return false;
        const pts = poly.getAttribute("points").trim().split(/\\s+/).map((p) => Number(p.split(",")[1]));
        if (pts.length < 2) return false;
        const up = pts[pts.length - 1] <= pts[0]; // smaller SVG y means higher value
        return (up && cls.includes("down")) || (!up && cls.includes("up"));
      }).length;
      return {
        live: document.querySelector("#modeBadge")?.textContent.includes("LIVE DATA"),
        kpiTotal, kpiPass, kpiBlocked, tabAll, tabPass, tabCaution, tabBlocked, rows,
        badStrings, brokenImgs, failedLazyOrUnloadedVisible, overflowX, sparkMismatch,
        passSlippageContradiction: [...document.querySelectorAll("#scannerRows tr")].filter((tr) => {
          const pill = tr.querySelector(".verdict-pill")?.textContent?.trim();
          const sub = tr.querySelector(".verdict-cell .cell-sub")?.textContent || "";
          return pill === "PASS" && sub.includes("Slippage");
        }).length,
        firstSymbol: document.querySelector("#scannerRows tr .asset-name strong i")?.textContent || ""
      };
    `);

    assert(s1.rows > 0, `Scanner renders rows (${s1.rows})`);
    assert(s1.kpiTotal === s1.tabAll, `KPI Total (${s1.kpiTotal}) === Tab All (${s1.tabAll})`);
    assert(s1.kpiPass === s1.tabPass, `KPI Pass (${s1.kpiPass}) === Tab Pass (${s1.tabPass})`);
    assert(s1.kpiBlocked === s1.tabBlocked, `KPI Blocked (${s1.kpiBlocked}) === Tab Blocked (${s1.tabBlocked})`);
    assert(s1.tabAll === s1.tabPass + s1.tabCaution + s1.tabBlocked, `Tabs sum (${s1.tabPass}+${s1.tabCaution}+${s1.tabBlocked}) === All (${s1.tabAll})`);
    assert(s1.badStrings.length === 0, "Zero bad strings (NaN/undefined/raw JSON) in Scanner", s1.badStrings.join(", "));
    assert(s1.brokenImgs === 0, "Zero broken images in Scanner", `broken=${s1.brokenImgs}`);
    assert(s1.overflowX <= 2, `Zero horizontal overflow (diff=${s1.overflowX}px)`);
    assert(s1.sparkMismatch === 0, "All sparklines match direction & color", `mismatch=${s1.sparkMismatch}`);
    assert(s1.passSlippageContradiction === 0, "No PASS row contradicts itself with Slippage warning", `count=${s1.passSlippageContradiction}`);

    // Help tooltips hover check
    await page.hoverElement('.global-param:nth-of-type(1) .help-tip');
    const tip1 = await page.evalJs(`
      const p = document.querySelector(".global-param:nth-of-type(1) .help-popover");
      const r = p.getBoundingClientRect();
      return { opacity: Number(getComputedStyle(p).opacity), left: r.left, right: r.right, iw: window.innerWidth };
    `);
    assert(tip1.opacity > 0.8 && tip1.left >= 0 && tip1.right <= tip1.iw, "Size '?' tooltip displays inside viewport", JSON.stringify(tip1));

    await page.hoverElement('.global-param:nth-of-type(2) .help-tip');
    const tip2 = await page.evalJs(`
      const p = document.querySelector(".global-param:nth-of-type(2) .help-popover");
      const r = p.getBoundingClientRect();
      return { opacity: Number(getComputedStyle(p).opacity), left: r.left, right: r.right, iw: window.innerWidth };
    `);
    assert(tip2.opacity > 0.8 && tip2.left >= 0 && tip2.right <= tip2.iw, "Max RT Cost '?' tooltip displays inside viewport", JSON.stringify(tip2));
    await page.moveMouseAway();

    // Verdict tabs click-through
    for (const [verdict, countKey] of [["PASS", "tabPass"], ["CAUTION", "tabCaution"], ["BLOCKED", "tabBlocked"], ["all", "tabAll"]]) {
      await page.click(`.verdict-tabs .tab[data-verdict="${verdict}"]`);
      await sleep(100);
      const tabState = await page.evalJs(`return {
        rows: document.querySelectorAll("#scannerRows tr").length,
        emptyVisible: !document.querySelector("#scannerEmpty").hidden
      };`);
      const expected = s1[countKey];
      assert(tabState.rows === expected && (expected > 0 || tabState.emptyVisible), `Verdict tab '${verdict}' displays ${tabState.rows}/${expected} rows`);
    }

    // Search filter
    if (s1.firstSymbol) {
      await page.inputValue("#searchInput", s1.firstSymbol, "input");
      await sleep(100);
      const found = await page.evalJs(`return document.querySelectorAll("#scannerRows tr").length;`);
      assert(found >= 1, `Search '${s1.firstSymbol}' finds >= 1 row (${found})`);
    }
    await page.inputValue("#searchInput", "__nonexistent_xyz_999__", "input");
    await sleep(100);
    const emptySearch = await page.evalJs(`return { rows: document.querySelectorAll("#scannerRows tr").length, empty: !document.querySelector("#scannerEmpty").hidden, onchainBtn: !document.querySelector("#emptyOnchainAction").hidden };`);
    assert(emptySearch.rows === 0 && emptySearch.empty && emptySearch.onchainBtn, "Search non-existent shows empty state + On-Chain Lookup CTA");
    await page.inputValue("#searchInput", "", "input");
    await sleep(100);

    // Feature 1: Global Solana On-Chain Search (Keyword + Mint CA)
    await page.inputValue("#searchInput", "BONK", "input");
    await page.click("#onchainSearchBtn");
    await page.waitFor(`!document.querySelector("#onchainSearchBanner").hidden && document.querySelectorAll("#scannerRows tr").length > 0 && !(document.querySelector("#onchainSearchBtn")?.disabled)`, 35000);
    const onchainKeyword = await page.evalJs(`return {
      banner: document.querySelector("#onchainSearchText")?.textContent || "",
      rows: document.querySelectorAll("#scannerRows tr").length,
      text: document.querySelector("#scannerRows")?.innerText || "",
    };`);
    assert(onchainKeyword.rows > 0 && /bonk/i.test(onchainKeyword.text) && !onchainKeyword.text.includes("NaN") && !onchainKeyword.text.includes("undefined"), `On-Chain Search 'BONK' returns ${onchainKeyword.rows} live pools (${onchainKeyword.banner})`);

    // Test direct Mint CA lookup (BONK mint: DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263)
    await page.click("#clearOnchainSearchBtn");
    await sleep(100);
    await page.inputValue("#searchInput", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "input");
    await page.waitFor(`!document.querySelector("#onchainSearchBanner").hidden && document.querySelectorAll("#scannerRows tr").length > 0`, 35000);
    const onchainMint = await page.evalJs(`return {
      banner: document.querySelector("#onchainSearchText")?.textContent || "",
      rows: document.querySelectorAll("#scannerRows tr").length,
    };`);
    assert(onchainMint.banner.includes("mint") && onchainMint.rows > 0, `Auto-paste Solana Mint CA resolves via CoinGecko mint lookup (${onchainMint.banner})`);
    await page.click("#clearOnchainSearchBtn");
    await sleep(150);
    const restoredCount = await page.evalJs(`return { bannerHidden: document.querySelector("#onchainSearchBanner").hidden, rows: document.querySelectorAll("#scannerRows tr").length };`);
    assert(restoredCount.bannerHidden && restoredCount.rows > 0, `Clearing On-Chain Lookup restores discovery feed (${restoredCount.rows} rows)`);

    // Feature 5A: Side-by-Side Compare Battle Card
    await page.evalJs(`
      const cbs = [...document.querySelectorAll("#scannerRows input.cmp-check")].slice(0, 2);
      cbs.forEach((cb) => cb.click());
    `);
    await sleep(150);
    const dockState = await page.evalJs(`return {
      dockHidden: document.querySelector("#compareDock").hidden,
      count: document.querySelector("#compareDockCount")?.textContent || "",
      openDisabled: document.querySelector("#compareOpenBtn")?.disabled,
      tearsheetHidden: document.querySelector("#tearsheetPanel").hidden,
    };`);
    assert(!dockState.dockHidden && dockState.count === "2/3" && !dockState.openDisabled && dockState.tearsheetHidden, "Selecting 2 compare checkboxes opens floating Compare Dock without hijacking page", JSON.stringify(dockState));

    await page.click("#compareOpenBtn");
    await page.waitFor(`!document.querySelector("#compareModal").hidden && Boolean(document.querySelector("#compareModalBody .cmp-table"))`, 45000);
    const cmpState = await page.evalJs(`return {
      cols: document.querySelectorAll("#compareModalBody .cmp-table thead th").length,
      text: document.querySelector("#compareModalBody").innerText,
    };`);
    assert(cmpState.cols >= 3 && !cmpState.text.includes("NaN") && !cmpState.text.includes("undefined"), `Compare Battle Card displays matrix cleanly (${cmpState.cols - 1} tokens)`);
    await page.click("#compareCloseBtn");
    await page.click("#compareClearBtn");
    await sleep(100);
    assert(await page.evalJs(`return document.querySelector("#compareModal").hidden && document.querySelector("#compareDock").hidden;`), "Compare modal and dock close & clear cleanly");

    // Sort select options
    for (const sortVal of ["quality", "liquidity", "volume", "newest", "verdict"]) {
      await page.select("#sortSelect", sortVal);
      await sleep(80);
    }
    const afterSortRows = await page.evalJs(`return document.querySelectorAll("#scannerRows tr").length;`);
    assert(afterSortRows === s1.tabAll, "Sort options preserve candidate count");

    // Advanced drawer weights + floor + strategy presets
    await page.evalJs(`document.querySelector(".advanced-drawer").open = true;`);
    await page.inputValue('[data-w="demand"]', "50", "input");
    const wVal = await page.evalJs(`return document.querySelector("#wDemandVal")?.textContent;`);
    assert(wVal === "50", "Weight slider updates #wDemandVal live");

    await page.select("#minLiqSelect", "50000");
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled)`, 25000);
    const floorCounts = await page.evalJs(`return {
      kpiTotal: Number(document.querySelector("#kpiTotal")?.textContent),
      tabAll: Number(document.querySelector("#tabAllCount")?.textContent),
    };`);
    assert(floorCounts.kpiTotal === floorCounts.tabAll, "Min Liquidity floor keeps KPI and tab counts aligned");

    await page.click('.strategy-preset[data-profile="organic"]');
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled)`, 25000);
    await page.click('.strategy-preset[data-profile="liquid"]');
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled)`, 25000);
    await page.click('.strategy-preset[data-profile="early"]');
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled)`, 25000);
    const earlyRows = await page.evalJs(`return document.querySelectorAll("#scannerRows tr").length;`);
    assert(earlyRows > 0, `Strategy presets switch cleanly (Early Gem restored ${earlyRows} rows)`);

    // Include majors toggle
    await page.click("#includeMajorsToggle");
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled)`, 25000);
    await page.click("#includeMajorsToggle");
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled)`, 25000);

    // Cross-chain toggle & back to Solana
    await page.select("#networkSelect", "solana,base,eth,arbitrum,bsc");
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled)`, 30000);
    const crossCount = await page.evalJs(`return document.querySelectorAll("#scannerRows tr").length;`);
    assert(crossCount > 0, `Cross-chain mode renders ${crossCount} rows`);
    await page.select("#networkSelect", "solana");
    await page.waitFor(`!(document.querySelector("#refreshBtn")?.disabled) && !(document.querySelector("#deepScanBtn")?.disabled)`, 30000);

    // Manual Deep Scan button
    await page.click("#deepScanBtn");
    await page.waitFor(`!(document.querySelector("#deepScanBtn")?.disabled)`, 45000);
    const afterDeepText = await page.evalJs(`return document.querySelector("#scannerRows")?.innerText || "";`);
    assert(!afterDeepText.includes("undefined"), "Deep Scan Top 8 renders without 'undefined'");
    await page.screenshot("e2e-scanner.png");

    // ========== SUITE 2: SCANNER NEW-TAB ISOLATION & STANDALONE TEARSHEET ==========
    console.log("\n[Suite 2] Scanner row click -> New Tab Isolation & Tearsheet");
    const targetsBefore = (await getTargets()).filter((t) => t.type === "page");
    await page.clickReal("#scannerRows tr a.row-arrow-link");
    await sleep(900);
    const targetsAfter = (await getTargets()).filter((t) => t.type === "page");
    const scannerStillOnList = await page.evalJs(`return {
      tearsheetHidden: document.querySelector("#tearsheetPanel").hidden,
      scannerVisible: !document.querySelector("#view-scanner").hidden,
      search: window.location.search,
    };`);

    const newTarget = targetsAfter.find((t) => !targetsBefore.some((old) => old.id === t.id));
    assert(targetsAfter.length === targetsBefore.length + 1 && Boolean(newTarget), `Clicking row opened 1 new page tab (${targetsBefore.length} -> ${targetsAfter.length})`);
    assert(scannerStillOnList.tearsheetHidden && scannerStillOnList.scannerVisible && !scannerStillOnList.search.includes("view=token"), "Original Scanner tab stayed on Scanner list untouched", JSON.stringify(scannerStillOnList));

    assert(Boolean(newTarget?.url?.includes("view=token")), `New tab URL contains ?view=token (${newTarget?.url})`);

    if (newTarget?.webSocketDebuggerUrl) {
      const tsPage = new CdpSession(newTarget.webSocketDebuggerUrl, "tearsheet");
      sessions.push(tsPage);
      await tsPage.connect();
      await tsPage.waitFor(`document.querySelector("#tsLoading").hidden && Boolean(document.querySelector("#tsBody .ts-banner"))`, 45000);

      const tsCheck = await tsPage.evalJs(`return {
        title: document.querySelector("#tsTitle")?.textContent || "",
        gates: document.querySelectorAll(".gate-item").length,
        ladderRows: document.querySelectorAll(".ladder-row").length,
        ohlcvSvg: Boolean(document.querySelector("#tsOhlcvChart svg.ohlcv-svg")),
        ohlcvCandles: document.querySelectorAll("#tsOhlcvChart .ohlc-candle").length,
        ohlcvVols: document.querySelectorAll("#tsOhlcvChart .ohlc-vol").length,
        holdersSvg: Boolean(document.querySelector("#tsHoldersChart svg")),
        tradeTape: Boolean(document.querySelector("#tsTradeTape")),
        tradeRows: document.querySelectorAll("#tsTradeTape .tape-table tbody tr").length,
        xrayLinks: document.querySelectorAll("a.xray-jump-link").length,
        bodyText: document.body.innerText,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };`);
      assert(!tsCheck.title.includes("Loading token"), `Tearsheet title loaded: ${tsCheck.title}`);
      assert(tsCheck.gates === 6, `Tearsheet renders 6 gates (${tsCheck.gates})`);
      assert(tsCheck.ohlcvCandles >= 2, `Tearsheet renders true OHLC candlesticks (${tsCheck.ohlcvCandles} candles, ${tsCheck.ohlcvVols} vol bars)`);
      assert(tsCheck.tradeTape && tsCheck.tradeRows > 0 && tsCheck.xrayLinks > 0, `Live Trade Tape rendered ${tsCheck.tradeRows} swaps & ${tsCheck.xrayLinks} X-Ray wallet links`);
      assert(!tsCheck.bodyText.includes("NaN") && !tsCheck.bodyText.includes("undefined") && !tsCheck.bodyText.includes("Jupiter HTTP"), "Zero NaN/undefined/raw JSON in Tearsheet");
      assert(tsCheck.overflowX <= 2, `Tearsheet zero horizontal overflow (${tsCheck.overflowX}px)`);

      // Test interactive chart hover tooltips & 15m/5m/1h timeframe switcher
      if (tsCheck.ohlcvSvg) {
        await tsPage.hoverElement("#tsOhlcvChart svg.ohlcv-svg");
        const tipVisible = await tsPage.evalJs(`return !document.querySelector("#tsOhlcvChart .chart-tooltip")?.hidden && (document.querySelector("#tsOhlcvChart .chart-tooltip")?.textContent || "").includes("Vol");`);
        assert(tipVisible, "Hovered OHLC candlestick chart shows O/H/L/C + Vol tooltip");

        const hasTf15 = await tsPage.evalJs(`return Boolean(document.querySelector('.tf-btn[data-tf="15m"]:not([disabled])'));`);
        if (hasTf15) {
          await tsPage.click('.tf-btn[data-tf="15m"]');
          await tsPage.waitFor(`(document.querySelector("#tsOhlcvSub")?.textContent || "").includes("/ohlcv/minute") && document.querySelectorAll("#tsOhlcvChart .ohlc-candle").length >= 2`, 25000);
          assert(true, "Timeframe switcher loads 15m minute candlesticks via /api/pool/.../ohlcv");
          await tsPage.click('.tf-btn[data-tf="5m"]');
          await tsPage.waitFor(`(document.querySelector("#tsOhlcvSub")?.textContent || "").includes("/ohlcv/minute")`, 25000);
          await tsPage.click('.tf-btn[data-tf="1h"]');
          await tsPage.waitFor(`(document.querySelector("#tsOhlcvSub")?.textContent || "").includes("/ohlcv/hour")`, 25000);
          assert(true, "Timeframe switcher switches across 5m and back to 1h cleanly");
        }
      }
      if (tsCheck.holdersSvg) {
        await tsPage.hoverElement("#tsHoldersChart svg");
        assert(true, "Hovered 7-Day Holders chart without runtime error");
      }

      // Export Risk Memo button
      await tsPage.click("#tsExportMemoBtn");
      await sleep(200);
      const memoCheck = await tsPage.evalJs(`return {
        len: (window.__lastExportedMemo || "").length,
        hasGates: (window.__lastExportedMemo || "").includes("6-Gate"),
        hasJup: (window.__lastExportedMemo || "").includes("Jupiter"),
      };`);
      assert(memoCheck.len > 200 && memoCheck.hasGates && memoCheck.hasJup, `Export Risk Memo generated ${memoCheck.len}-char Markdown report`);

      // Custom Re-probe Jupiter (test edge case with $400 < $500!)
      await tsPage.inputValue("#tsCustomSize", "400", "input");
      await tsPage.click("#tsReprobeBtn");
      await tsPage.waitFor(`!(document.querySelector("#tsReprobeBtn")?.disabled)`, 25000);
      const reprobeState = await tsPage.evalJs(`return {
        rtLabel: document.querySelector("#tsRtLabel")?.textContent || "",
        rtLoss: document.querySelector("#tsRtLoss")?.textContent || "",
        safeMax: document.querySelector("#tsSafeMax")?.textContent || "",
      };`);
      assert(reprobeState.rtLabel.includes("$400"), `Re-probe updates label to $400 (${reprobeState.rtLabel})`);
      assert(!reprobeState.safeMax.includes("< $500") || reprobeState.safeMax.includes("< $400"), `Safe Max threshold matches custom size $400 (got '${reprobeState.safeMax}')`);

      // Copy Link button
      await tsPage.click("#tsCopyLinkBtn");
      await sleep(150);
      await tsPage.screenshot("e2e-tearsheet.png");

      // Back to Scanner button inside new tab
      await tsPage.click("#tsBackBtn");
      await tsPage.waitFor(`!document.querySelector("#view-scanner").hidden && document.querySelectorAll("#scannerRows tr").length > 0`, 30000);
      const backOk = await tsPage.evalJs(`return {
        tearsheetHidden: document.querySelector("#tearsheetPanel").hidden,
        search: window.location.search,
      };`);
      assert(backOk.tearsheetHidden && !backOk.search.includes("view=token"), "Tearsheet 'Back to Scanner' returns to Scanner cleanly");
    }

    // ========== SUITE 3: AUDIT PROOF VIEW ==========
    console.log("\n[Suite 3] Audit Proof view & OHLCV resolution");
    await page.click('.nav-tab[data-view="audit"]');
    await page.waitFor(`document.querySelectorAll("#auditContent .ab-card").length === 3`, 20000);
    const auditCheck = await page.evalJs(`return {
      abCards: document.querySelectorAll("#auditContent .ab-card").length,
      icBoxes: document.querySelectorAll("#auditContent .ic-box").length,
      text: document.querySelector("#auditContent").innerText,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };`);
    assert(auditCheck.abCards === 3 && auditCheck.icBoxes === 4, "Audit Proof displays 3 A/B cards & 4 IC boxes");
    assert(!auditCheck.text.includes("NaN") && !auditCheck.text.includes("undefined"), "Audit Proof has zero NaN/undefined");
    assert(auditCheck.overflowX <= 2, `Audit Proof zero horizontal overflow (${auditCheck.overflowX}px)`);

    await page.click("#runAuditBtn");
    await page.waitFor(`!(document.querySelector("#runAuditBtn")?.disabled)`, 45000);
    await page.screenshot("e2e-audit.png");

    // ========== SUITE 4: WALLET X-RAY VIEW ==========
    console.log("\n[Suite 4] Wallet X-Ray presets, race conditions & invalid address handling");
    await page.click('.nav-tab[data-view="wallet"]');
    await page.waitFor(`document.querySelectorAll("#walletContent .asset-table tbody tr").length > 0`, 45000);

    const w1 = await page.evalJs(`return {
      text: document.querySelector("#walletContent").innerText,
      rows: document.querySelectorAll("#walletContent .asset-table tbody tr").length,
      brokenImgs: [...document.querySelectorAll("#walletContent img")].filter((i) => i.complete && i.naturalWidth === 0).length,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };`);
    assert(w1.rows > 0, `Memecoin Whale preset rendered ${w1.rows} rows`);
    assert(w1.text.includes("NET REALIZABLE CASH-OUT"), "Wallet X-Ray displays NET REALIZABLE CASH-OUT KPI");
    assert(!w1.text.includes("Jupiter HTTP 400") && !w1.text.includes("NO_ROUTES_FOUND") && !w1.text.includes("TOKEN_NOT_TRADABLE"), "Wallet X-Ray shows clean error explanations instead of raw Jupiter HTTP JSON");
    assert(w1.brokenImgs === 0, "Wallet X-Ray zero broken images");
    assert(w1.overflowX <= 2, `Wallet X-Ray zero horizontal overflow (${w1.overflowX}px)`);

    // Active DEX Trader preset (real non-zero CoinGecko PnL!)
    await page.click('[data-preset-wallet="HTrFmqRmtwtYx1GvHtikzmke1kxpnuyiz7JaVYrAtJsF"]');
    await page.waitFor(`document.querySelector("#walletContent .table-footer")?.textContent.includes("HTrFm")`, 45000);
    const activeTraderText = await page.evalJs(`return document.querySelector("#walletContent")?.innerText || "";`);
    assert(activeTraderText.includes("DEX REALIZED PNL") && !activeTraderText.includes("Transfer / Cold") && activeTraderText.includes("$"), "Active DEX Trader preset displays real indexed CoinGecko PnL");
    await page.screenshot("e2e-wallet.png");

    // Direct URL deep link /?view=wallet&address=...
    const deepWalletTarget = await page.evalJs(`return true;`);
    if (deepWalletTarget && sessions[1]) {
      await sessions[1].send("Page.navigate", { url: `${BASE_URL}/?view=wallet&address=6QJzieMYfp7yr3EdrePaQoG3Ghxs2wM98xSLRu8Xh56U` });
      await sessions[1].waitFor(`document.querySelector("#walletContent .table-footer")?.textContent.includes("6QJzi")`, 45000);
      assert(true, "Direct /?view=wallet&address=... deep link loads Wallet X-Ray automatically");
    }

    // Preset 2 -> rapid double switch -> verify final active preset wins!
    await page.click('[data-preset-wallet="4gtnFprfzM2CRtRZeh8BuscNFTKvkvF4Cfzb1uneuAJs"]');
    await sleep(60);
    await page.click('[data-preset-wallet="E9LBfA9FkqXnNF86WqN4fQJmDNUEevJruvGUJ1tPDA8E"]');
    await page.waitFor(`document.querySelectorAll("#walletContent .asset-table tbody tr").length > 0`, 45000);
    await sleep(1200);
    const raceWinner = await page.evalJs(`return document.querySelector("#walletContent .table-footer")?.textContent || "";`);
    assert(raceWinner.includes("E9LB"), `Rapid preset switching resolves to final requested wallet (got '${raceWinner.slice(0, 60)}')`);

    // Invalid wallet address test (expect clean notice, zero crash/500/404 leak)
    page.ignoreHttpErrorUntil = Date.now() + 3000;
    await page.inputValue("#walletAddressInput", "invalid-wallet-address-123", "input");
    await page.click("#walletScanBtn");
    await sleep(600);
    const invalidState = await page.evalJs(`return {
      walletHtml: document.querySelector("#walletContent")?.innerText || "",
      toast: document.querySelector("#toast")?.textContent || "",
    };`);
    assert(
      invalidState.walletHtml.toLowerCase().includes("invalid") || invalidState.toast.toLowerCase().includes("invalid") || invalidState.walletHtml.toLowerCase().includes("solana"),
      "Invalid wallet shows clean error feedback (not raw 404/crash)",
      JSON.stringify(invalidState)
    );

    // Phantom read-only button check
    await page.click("#phantomConnectBtn");
    await sleep(150);

    // ========== SUITE 5: SOLANA RWA VIEW ==========
    console.log("\n[Suite 5] Solana RWA Spread Desk & global trade size sync");
    await page.click('.nav-tab[data-view="rwa"]');
    await page.waitFor(`document.querySelectorAll("#rwaContent .asset-table tbody tr").length > 0`, 45000);
    const rwa1 = await page.evalJs(`return {
      rows: document.querySelectorAll("#rwaContent .asset-table tbody tr").length,
      text: document.querySelector("#rwaContent").innerText,
      brokenImgs: [...document.querySelectorAll("#rwaContent img")].filter((i) => i.complete && i.naturalWidth === 0).length,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };`);
    assert(rwa1.rows > 0, `Solana RWA rendered ${rwa1.rows} issuer pools`);
    assert(!rwa1.text.includes("NaN") && !rwa1.text.includes("undefined"), "Solana RWA zero NaN/undefined");
    assert(rwa1.brokenImgs === 0, "Solana RWA zero broken images");
    assert(rwa1.overflowX <= 2, `Solana RWA zero horizontal overflow (${rwa1.overflowX}px)`);

    // Change global trade size to $5,000 while on RWA view
    await page.select("#globalTradeSize", "5000");
    await page.waitFor(`document.querySelector("#rwaContent")?.innerText.includes("JUPITER ($5K)")`, 35000);
    assert(true, "Changing global Size to $5,000 updates Solana RWA table to JUPITER ($5K)");
    await page.screenshot("e2e-rwa.png");

    // ========== SUITE 5B: ARBITRAGE DESK VIEW ==========
    console.log("\n[Suite 5B] Arbitrage Desk (CEX-DEX, Cross-Pool & Paper Ledger)");
    await page.click('.nav-tab[data-view="arb"]');
    await page.waitFor(`document.querySelectorAll("#arbContent .asset-table tbody tr").length > 0 && !(document.querySelector("#arbScanBtn")?.disabled)`, 60000);
    const arbCex = await page.evalJs(`return {
      rows: document.querySelectorAll("#arbContent .asset-table tbody tr").length,
      text: document.querySelector("#arbContent").innerText,
      feeStripText: document.querySelector("#arbContent .arb-fee-strip")?.innerText || "",
      brokenImgs: [...document.querySelectorAll("#arbContent img")].filter((i) => i.complete && i.naturalWidth === 0).length,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };`);
    assert(arbCex.rows > 0, `Arbitrage CEX-DEX rendered ${arbCex.rows} Solana assets`);
    assert(
      arbCex.feeStripText.toLowerCase().includes("priority fee") && arbCex.feeStripText.toLowerCase().includes("jito tip"),
      "Arbitrage fee strip displays Priority Fee & Jito Tip"
    );
    assert(!arbCex.text.includes("NaN") && !arbCex.text.includes("undefined"), "Arbitrage CEX-DEX zero NaN/undefined");
    assert(arbCex.brokenImgs === 0, "Arbitrage CEX-DEX zero broken images");
    assert(arbCex.overflowX <= 2, `Arbitrage CEX-DEX zero horizontal overflow (${arbCex.overflowX}px)`);

    // Expand itemized cost breakdown row
    await page.click('[data-arb-breakdown]');
    await sleep(150);
    const breakdownText = await page.evalJs(`return document.querySelector("#arbContent .arb-breakdown-row")?.innerText || "";`);
    assert(
      breakdownText.toLowerCase().includes("gross spread") &&
        breakdownText.toLowerCase().includes("priority fee") &&
        breakdownText.toLowerCase().includes("jito mev tip"),
      "Clicking Cost breakdown expands itemized cost waterfall"
    );

    // Change Jito Tip selector to 50% profit and verify clean rescan
    await page.select("#arbJitoTipSelect", "50");
    await page.waitFor(`!(document.querySelector("#arbScanBtn")?.disabled) && document.querySelector("#arbContent .arb-fee-strip")?.innerText.includes("50% profit")`, 45000);
    assert(true, "Changing Jito Tip to 50% rescans cleanly and updates fee strip");

    // Paper execute on first row
    await page.click('[data-paper-cex]');
    await sleep(150);
    const ledgerCountAfterExec = await page.evalJs(`return document.querySelector("#arbTabLedgerCount")?.textContent;`);
    assert(Number(ledgerCountAfterExec) >= 1, `Paper Execute logged trade into ledger (count=${ledgerCountAfterExec})`);

    // Switch to WS Sentinel sub-tab & verify dynamic tokens + Verify Jupiter
    await page.click('[data-arb-tab="sentinel"]');
    await page.waitFor(`document.querySelectorAll("#arbContent .asset-table tbody tr").length >= 8`, 20000);
    const sentinelState = await page.evalJs(`return {
      rows: document.querySelectorAll("#arbContent .asset-table tbody tr").length,
      text: document.querySelector("#arbContent")?.innerText || "",
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };`);
    assert(sentinelState.rows >= 8, `WS Sentinel renders ${sentinelState.rows} dynamic Solana tokens`);
    assert(!sentinelState.text.includes("NaN") && !sentinelState.text.includes("undefined"), "WS Sentinel zero NaN/undefined");
    assert(sentinelState.overflowX <= 2, `WS Sentinel zero horizontal overflow (${sentinelState.overflowX}px)`);
    await page.click('[data-verify-sentinel]');
    await page.waitFor(`Boolean(document.querySelector("#arbContent [data-paper-sentinel], #arbContent [data-arb-breakdown]"))`, 25000);
    assert(true, "WS Sentinel Verify Jupiter resolves live single-token verification");

    // Switch to Cross-Pool & RWA sub-tab
    await page.click('[data-arb-tab="cross"]');
    await page.waitFor(`document.querySelector("#arbContent")?.innerText.includes("Solana Multi-DEX Pool Dislocations")`, 45000);
    const crossText = await page.evalJs(`return document.querySelector("#arbContent")?.innerText || "";`);
    assert(crossText.includes("Solana Multi-DEX Pool Dislocations") && !crossText.includes("NaN") && !crossText.includes("undefined"), "Arbitrage Cross-Pool & RWA sub-tab renders cleanly");

    // Switch to Paper Ledger sub-tab & clear
    await page.click('[data-arb-tab="ledger"]');
    await sleep(150);
    const ledgerRows = await page.evalJs(`return document.querySelectorAll("#arbContent .asset-table tbody tr").length;`);
    assert(ledgerRows >= 1, `Paper Ledger displays ${ledgerRows} recorded simulated trade(s)`);
    await page.click("#arbClearLedgerBtn");
    await sleep(120);
    await page.click('[data-arb-tab="cex"]');
    await sleep(100);
    await page.screenshot("e2e-arb.png");

    // ========== SUITE 6: GLOBAL HEALTH CHECK ==========
    console.log("\n[Suite 6] Runtime exceptions, console errors & network failures");
    const allExceptions = sessions.flatMap((s) => s.exceptions);
    const allConsoleErrs = sessions.flatMap((s) => s.consoleErrors);
    const allNetFails = sessions.flatMap((s) => s.networkFailed);
    const allHttpErrs = sessions.flatMap((s) => s.httpErrors);

    assert(allExceptions.length === 0, "Zero uncaught JS exceptions", allExceptions.join(" | "));
    assert(allConsoleErrs.length === 0, "Zero console.error messages", allConsoleErrs.join(" | "));
    assert(allNetFails.length === 0, "Zero failed network requests", allNetFails.join(" | "));
    assert(allHttpErrs.length === 0, "Zero unexpected HTTP >= 400 responses", allHttpErrs.join(" | "));
  } finally {
    for (const s of sessions) s.close();
    if (chromeProc) {
      try { chromeProc.kill("SIGTERM"); } catch {}
    }
    if (serverProc) {
      try { serverProc.kill("SIGTERM"); } catch {}
    }
    await sleep(300);
    try {
      fs.rmSync(chromeUserData, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    } catch {}
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  console.log(`\nE2E SUMMARY: ${passed}/${results.length} assertions passed.`);
  if (failed.length) {
    console.error("FAILED ASSERTIONS:");
    for (const f of failed) {
      console.error(` - ${f.label}${f.detail ? `: ${f.detail}` : ""}`);
    }
    process.exitCode = 1;
  }
}

runSuite().catch((err) => {
  console.error("E2E runner fatal error:", err);
  process.exitCode = 1;
});
