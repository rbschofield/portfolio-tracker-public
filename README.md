# Portfolio Tracker

A lightweight, mobile-first personal investment tracker designed to live in a **private GitHub repository**, run statically on **Cloudflare Pages** or **Vercel**, and install cleanly on iPhone via Safari's **Add to Home Screen** (PWA).

## Features

- **Git-Native Persistence:** Stores trades in `data/transactions.json` and latest prices in `public/data/prices.json`.
- **Weighted Average Cost Basis Engine:** Replays `BUY` and `SELL` trades chronologically (`src/costBasis.js`), supporting fractional shares and crypto up to 8 decimal places, with over-sell validation.
- **Direct iPhone Trade Logging:** Commits new or deleted trades straight to `data/transactions.json` using the GitHub REST API and a browser-stored fine-grained PAT.
- **Local Demo / Offline Mode:** Works immediately out of the box via `localStorage` without configuring a GitHub token.
- **Automated Price Updates:** GitHub Actions runs `scripts/fetch_prices.py` (`yfinance`) every 30 minutes during US market hours, every 4 hours on weekends for crypto, whenever `data/transactions.json` changes, or on demand via the app's **Refresh Prices** button.

---

## 1. Local macOS Setup

Prerequisites: Node.js 18+ (install via Homebrew with `brew install node`) and Python 3.10+ (optional, for testing the price fetcher locally).

```bash
# 1. Install frontend dependencies
npm install

# 2. Start local Vite dev server (accessible on localhost and your local LAN)
npm run dev

# 3. Build production bundle (outputs to dist/, including dist/data/transactions.json)
npm run build
```

### Optional: Run the Price Fetcher Locally

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python scripts/fetch_prices.py
```

---

## 2. Create a Fine-Grained GitHub PAT

To add/delete trades and trigger price updates from your iPhone:

1. Push this project to a **private GitHub repository** (default branch `main`).
2. In GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
3. Set **Repository access** to **Only select repositories** and choose only this private portfolio repo.
4. Under **Repository permissions**, grant:
   - **Contents:** `Read and write` (reads and commits `data/transactions.json` and reads `public/data/prices.json`)
   - **Actions:** `Read and write` (triggers `.github/workflows/update-prices.yml` from the Refresh Prices button)
   - *(Metadata: Read-only is selected automatically.)*
5. Generate the token, open the app on your iPhone, tap the **Settings** gear icon, and enter your **GitHub Owner**, **Repository**, **Branch** (`main`), and **PAT**.
   - The PAT is saved only in your browser's `localStorage` and is never written to the repository.

---

## 3. Deploy Privately to Cloudflare Pages or Vercel

### Option A: Cloudflare Pages + Cloudflare Access (Recommended)

1. Go to **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
2. Select your private GitHub repository.
3. Configure the build:
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
4. Deploy. Every commit to `main` (including trades and price updates) automatically redeploys in seconds.
5. **Lock down access:** In **Zero Trust → Access → Applications**, create a **Self-hosted** application for your `*.pages.dev` (or custom) domain and add an **Allow** policy limited to your own email address (One-Time PIN or Google/Apple login).

### Option B: Vercel + Vercel Authentication

1. Import your private GitHub repository in **Vercel → Add New Project**.
2. Confirm settings:
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Deploy.
4. **Lock down access:** Under **Project Settings → Deployment Protection**, enable **Vercel Authentication** (or **Password Protection**) so only you can view the deployed URL.

### Install on iPhone Home Screen

1. Open your deployed URL in **iPhone Safari**.
2. Tap the **Share** button → **Add to Home Screen** → **Add**.
3. Launch **Portfolio** from your Home Screen for a full-screen, dark-mode-ready app experience.
