# LongTail Radar

> **Solana pre-trade anti-rug scanner, live Jupiter execution-sizing, and survivorship-free OHLCV audit terminal powered by CoinGecko API.**

- **Hackathon:** Long Tail: a CoinGecko API Hackathon on Solana (1–15 Dec 2026)
- **Track:** Trading & Financial Markets
- **Live Demo:** https://longtail-radar-ctj.pages.dev
- **Demo Video (≤ 3 min):** _Add your public YouTube / Loom / X video link here_

---

## Why LongTail Radar?

Long-tail traders on Solana face three recurring traps that standard DEX screeners hide:
1. **Fake safety:** Revoked mint/freeze authority on paper, while LP tokens remain unlocked (`lpLockedPct < 50%`) or Token-2022 extensions hide transfer fees / permanent delegates.
2. **Illusion of liquidity:** A pool showing `$50K` TVL may suffer `12%–25%` real round-trip slippage (or zero exit route) when actually swapped for `$2,000–$5,000` on Jupiter.
3. **Survivorship-biased analytics:** Screeners drop rugged or collapsed tokens as soon as they fall off trending pages, overstating strategy win rates.

LongTail Radar combines **18 CoinGecko Analyst API endpoints** with **live Jupiter v1 quotes** and **RugCheck LP/Token-2022 verification** inside a zero-dependency Node.js + Cloudflare Pages terminal.

> **Disclaimer:** Scores, Hard Gates (`PASS` / `CAUTION` / `BLOCKED`), and audit metrics are local quantitative heuristics computed by LongTail Radar—not CoinGecko fields, safety guarantees, or financial advice. The app is strictly read-only and never submits transactions.

---

## Core Modules

1. **Pre-Trade Anti-Rug Scanner (`Scanner`):**
   - Filters out majors, wrapped tokens, and stablecoins (`SOL`, `WSOL`, `USDC`, `USDT`, LSTs) so every preset targets genuine long-tail Solana markets.
   - Evaluates **6 Hard Risk Gates (G1–G6)**: Contract/Mint/Freeze/Token-2022 (`G1`), RugCheck LP lock & danger flags (`G2`), Ex-LP Top-10 & Dev concentration (`G3`), Wash-trade `tx/wallet` & turnover anomalies (`G4`), Low-float / High-FDV overhang (`G5`), and Live Jupiter sellability & hidden-tax detection (`G6`). Any failure triggers **`BLOCKED`**.
   - Ranks eligible candidates with a 4-pillar orthogonal score: **Organic Demand & Growth** (with an anti-FOMO curve), **Valuation & Depth (`Liq/FDV`)**, **Execution & Anti-Rug Resilience**, and **Smart Money Conviction**, alongside independent **Data Coverage (%)**.
   - Includes **Universal Solana On-Chain Lookup**: paste *any* Solana Mint CA, Pool Address, or token symbol to query CoinGecko globally across all Solana DEX pools (`/tokens/{mint}/pools`, `/pools/{pool}`, `/onchain/search/pools`), score through `G1`–`G6`, and open its full Tearsheet—even if not in trending feeds.
   - Includes **⚡ Deep Scan Top 8** to batch-enrich top candidates and a **Side-by-Side Compare Battle Card** to benchmark up to 3 tokens simultaneously across Hard Gates, `Liq/FDV`, `$2K` Jupiter RT cost, and pillar scores.

2. **Pre-Trade Tearsheet, OHLC Candlesticks & Position Sizer:**
   - Click any token to inspect the 6-gate matrix, **4-tier Jupiter Liquidity Ladder (`$500` → `$10K`)** with automatic **`Max Safe Position Size`** calculation for your slippage budget, CoinGecko-vs-Jupiter execution spread, **interactive OHLC Candlesticks + Volume Histogram** with **`5m / 15m / 1h` timeframe switching** (auto-selecting minute candles for newborn `<12h` pools), **Live On-Chain Trade Tape & Order Flow** (buy/sell USD pressure, whale clips, bot churn flag, and 1-click **`X-Ray ↗`** jump into any trader wallet), **7-day Holder Growth anomaly detector**, **non-bot Smart Money Conviction**, **`⇩ Risk Memo` Markdown export**, and a live **API Call Inspector**.

3. **Survivorship-Free OHLCV Auditor (`Audit`):**
   - Retains tracked Solana pools even after they crash or fall off trending feeds, settling `+1h / +6h / +24h` returns and max drawdowns directly via CoinGecko hourly OHLCV net of estimated DEX fees & slippage.
   - Displays an **A/B Comparison** (`Unfiltered Discovery` vs `Hard-Gate PASS` vs `Hard-Gate Blocked Traps`), a verifiable **Blocked Rug & Crash Hall of Shame**, and unbiased **Spearman Rank IC** across the 4 scoring pillars.

4. **Solana Wallet Risk X-Ray (`Wallet X-Ray`):**
   - Supports **read-only Phantom connection** (`window.solana.connect`, zero signatures), custom address lookup, and curated real Solana trader presets.
   - Audits portfolio exposure to `BLOCKED` tokens, flags unvalued look-alike spam (`value_usd === null`), distinguishes cold/transfer wallets from active DEX traders, and computes **`NET REALIZABLE CASH-OUT`** (mark value minus unsellable trapped bags and live Jupiter liquidation slippage).

5. **Solana RWA Spread Desk (`Solana RWA`):**
   - Tracks tokenized equities, ETFs, and gold on Solana (xStocks, Ondo, Backpack, Securitize, Paxos) via `/rwas/{id}` + `/onchain/networks/solana/tokens/multi/{mints}`, measuring **Solana DEX pool price spread vs CoinGecko aggregate reference price** and `$5K` Jupiter round-trip cost while applying issuer-aware compliance rules.

---

## How CoinGecko API is used

CoinGecko API drives every discovery feed, token safety check, historical chart, wallet audit, and RWA comparison in the product. All API requests are proxied server-side by `server.mjs` with tiered TTL caching and strict endpoint allowlisting—the API key never reaches the browser.

| CoinGecko Endpoint | Product Role |
|---|---|
| `GET /onchain/networks/{network}/new_pools` | Discover freshly launched Solana pools |
| `GET /onchain/networks/{network}/trending_pools` | Capture organic short-term Solana momentum |
| `GET /onchain/pools/megafilter` | Screen Solana pools by liquidity, volume, txns, and `good_gt_score` |
| `GET /onchain/search/pools` | Global cross-DEX pool search by token symbol or name |
| `GET /onchain/networks/{network}/tokens/{address}/pools` | Direct Mint CA lookup mapping any SPL / Token-2022 mint to active pools |
| `GET /onchain/networks/{network}/pools/{pool}` | Direct Pool Address lookup & live Tearsheet pool hydration |
| `GET /onchain/networks/{network}/tokens/{address}/info` | Inspect Mint/Freeze authority, honeypot flag, GT Score, dev share |
| `GET /onchain/networks/{network}/tokens/{address}/top_holders` | Calculate ex-LP Top-10 holder concentration (`G3`) |
| `GET /onchain/networks/{network}/tokens/{address}/holders_chart` | Analyze 7-day holder count growth & airdrop spike anomalies |
| `GET /onchain/networks/{network}/tokens/{address}/top_traders` | Identify top profitable traders & filter bots/airdrop insiders |
| `GET /onchain/networks/{network}/pools/{pool}/ohlcv/hour` | Render hourly OHLCV candlesticks, drawdowns & Survivorship-Free Audit |
| `GET /onchain/networks/{network}/pools/{pool}/ohlcv/minute` | Power `5m` / `15m` candlesticks & auto-chart `<12h` newborn pools |
| `GET /onchain/networks/{network}/pools/{pool}/trades` | Live Trade Tape, buy/sell USD flow, whale clips & bot churn detection |
| `GET /onchain/simple/networks/{network}/token_price/{addresses}` | Cross-check CoinGecko spot price against live Jupiter execution price |
| `GET /onchain/networks/{network}/tokens/multi/{addresses}` | Batch-fetch metadata, logos & top pools for Wallet X-Ray and RWA Desk |
| `GET /onchain/wallets/{address}/balances` | Load Solana wallet holdings & spot unpriced look-alike tokens |
| `GET /onchain/wallets/{address}/pnl` | Evaluate Smart Money track records & active trader realized/unrealized PnL |
| `GET /rwas/{id}` | Retrieve tokenized equity/gold reference prices and Solana mints |

---

## How Solana is used

1. **Solana-First On-Chain Discovery:** All four scanner feeds default to `networks=solana` and filter out SPL base pairs (`WSOL`, `USDC`, `USDT`, LSTs) to isolate long-tail SPL & Token-2022 pools across Raydium, Orca, Meteora, and PumpSwap.
2. **Live Jupiter v1 Execution Sizing:** `lib/jupiter.mjs` queries `https://lite-api.jup.ag/swap/v1/quote` for two-way `USDC → Token → USDC` quotes across `$500`, `$2,000`, `$5,000`, and `$10,000` to detect unsellable traps, hidden transfer taxes, price divergence vs CoinGecko, and exact `Max Safe Position Size`.
3. **RugCheck LP Lock & Token-2022 Inspection:** `lib/rugcheck.mjs` queries `https://api.rugcheck.xyz/v1/tokens/{mint}/report/summary` to verify LP lock percentages (`lpLockedPct`), Token-2022 program IDs (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`), and on-chain danger flags.
4. **Read-Only Phantom Wallet X-Ray:** Connects to Phantom (`window.solana`) strictly to read the public key—no transaction signing—and computes live exit slippage on real Solana SPL holdings.
5. **Solana Tokenized RWA Pools:** Tracks Solana mints for tokenized equities and commodities (`NVDAx`, `TSLAx`, `AAPLx`, `SPYx`, `QQQx`, `PAXG`, etc.) and compares Solana DEX pool execution against aggregate reference prices.

---

## Screenshots

### 1. Pre-Trade Anti-Rug Scanner (`Scanner`)
Deduplicated Solana-first feeds filtered through 6 Hard Risk Gates (`G1`–`G6`), live Jupiter round-trip verification, `Liq/FDV` depth ratios, and real 24h OHLCV sparklines.

![Pre-Trade Anti-Rug Scanner](docs/screenshots/scanner.png)

### 2. Pre-Trade Tearsheet, Candlesticks, Trade Tape & Position Sizer
Standalone token inspection view with the 6-Gate Anti-Rug Matrix, 4-tier Jupiter Liquidity Ladder (`$500`–`$10K` & custom size re-probe), `5m / 15m / 1h` CoinGecko OHLCV candlesticks + volume bars, Live On-Chain Trade Tape with 1-click `X-Ray ↗` trader jumps, 7-day Holder Growth anomaly detector, Smart Money conviction, `⇩ Risk Memo` Markdown export, and live API Call Inspector.

![Pre-Trade Tearsheet & Jupiter Position Sizer](docs/screenshots/tearsheet.png)

### 3. Survivorship-Free OHLCV Auditor (`Audit Proof`)
Retains tracked Solana pools even after crashes or trending drops, comparing `Unfiltered Discovery` vs `Hard-Gate PASS` vs `Hard-Gate Blocked Traps` via live CoinGecko hourly OHLCV candles and Spearman Rank IC.

![Survivorship-Free OHLCV Auditor](docs/screenshots/audit.png)

### 4. Solana Wallet Risk X-Ray (`Wallet X-Ray`)
Read-only portfolio audit measuring `BLOCKED` rug/trap exposure, unpriced look-alike spam, and real Jupiter exit liquidity vs paper mark values.

![Solana Wallet Risk X-Ray](docs/screenshots/wallet-xray.png)

### 5. Solana RWA Spread & Execution Desk (`Solana RWA`)
Tracks tokenized equities, ETFs, and commodities on Solana (`NVDAx`, `TSLAx`, `SPYx`, `QQQx`, `CRCLx`) and measures DEX pool spread vs CoinGecko aggregate reference prices plus Jupiter round-trip slippage.

![Solana RWA Spread Desk](docs/screenshots/solana-rwa.png)

---

## Local Setup

Requirements: **Node.js 18+** (zero external npm dependencies).

```sh
cp .env.example .env
# Add your CoinGecko Analyst API key to .env (COINGECKO_API_KEY=...)
npm start
```

Open **<http://127.0.0.1:4173>**.

- Without `COINGECKO_API_KEY`, the app starts in clearly labeled **Demo Mode** (`site/data/demo.json`) and still serves the read-only survivorship-free cohort baseline (`site/data/audit-baseline.json`).
- Verify syntax across all server & client modules with `npm run check`.
- Run the automated real-browser E2E test suite across all views with `npm run test:e2e`.

---

## Public Live Demo Deployment

Ready-to-deploy configs are included for **Cloudflare Pages** ([functions/api/[[path]].js](functions/api/%5B%5Bpath%5D%5D.js) + [cf-build.mjs](scripts/cf-build.mjs), zero credit card / phone verification), **Vercel** ([vercel.json](vercel.json) + [api/index.mjs](api/index.mjs)), [Render](render.yaml), and Docker ([Dockerfile](Dockerfile)):

- **Cloudflare Pages (Recommended):** Create a **Pages** project connected to this GitHub repo (`fanfanxiaozu/longtail-radar`), set Build command `node scripts/cf-build.mjs`, Build output directory `site`, add `COINGECKO_API_KEY=<your_key>` under Environment Variables, and deploy.
- **Vercel:** Import the GitHub repo in Vercel, add `COINGECKO_API_KEY=<your_key>` under Environment Variables, and deploy.
- **Render / Docker:** Set `HOST=0.0.0.0` and `COINGECKO_API_KEY=<your_key>` as a secret environment variable on your hosting platform.
- Never commit `.env` or expose `COINGECKO_API_KEY` in client files.

---

## Attribution & Credits

- Market and on-chain data provided by [CoinGecko](https://www.coingecko.com), following the [CoinGecko Attribution Guide](https://brand.coingecko.com/resources/attribution-guide).
- Execution routing quotes via [Jupiter](https://jup.ag); Solana LP & risk summaries via [RugCheck](https://rugcheck.xyz).
- Architecture and Solana endpoint conventions learned from the [Long Tail Builder Kit](https://github.com/cg-growth/content/tree/main/hackathon-kits/long-tail-builder-kit), with an original product design, Hard-Gate engine, Jupiter position sizer, survivorship-free OHLCV auditor, wallet X-Ray, and RWA spread desk built for this hackathon.
