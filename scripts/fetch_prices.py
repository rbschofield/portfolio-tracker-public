#!/usr/bin/env python3
"""
Fetch latest market prices for active portfolio symbols using yfinance
and write them to public/data/prices.json.

- Reads unique active symbols (remaining shares > 0) from data/transactions.json.
- Supports stocks, ETFs, and crypto symbols.
- Preserves exact tickers such as BTC-USD; if a bare crypto ticker (e.g. BTC, ETH)
  fails direct lookup, automatically retries with a `-USD` suffix and stores the
  price under the original symbol key.
"""

from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yfinance as yf

REPO_ROOT = Path(__file__).resolve().parent.parent
TRANSACTIONS_PATH = REPO_ROOT / "data" / "transactions.json"
PRICES_PATH = REPO_ROOT / "public" / "data" / "prices.json"
SHARE_EPSILON = 1e-10

COMMON_CRYPTO_BASES = {
    "BTC",
    "ETH",
    "SOL",
    "ADA",
    "DOGE",
    "XRP",
    "LTC",
    "AVAX",
    "DOT",
    "MATIC",
    "LINK",
    "UNI",
    "ATOM",
    "BCH",
    "SHIB",
    "SUI",
    "XLM",
    "HBAR",
    "TON",
    "BNB",
    "PEPE",
    "NEAR",
    "APT",
    "ARB",
    "OP",
}


def get_active_symbols(transactions: list[dict[str, Any]]) -> list[str]:
    """Compute active symbols with remaining shares > 0 chronologically."""
    ordered = sorted(
        enumerate(transactions),
        key=lambda item: (str(item[1].get("date", "")), item[0]),
    )
    shares: dict[str, float] = {}

    for _, tx in ordered:
        symbol = str(tx.get("symbol", "")).strip().upper()
        tx_type = str(tx.get("type", "")).strip().upper()
        try:
            qty = float(tx.get("quantity", 0))
        except (TypeError, ValueError):
            continue

        if not symbol or qty <= 0:
            continue

        if tx_type == "BUY":
            shares[symbol] = shares.get(symbol, 0.0) + qty
        elif tx_type == "SELL":
            remaining = shares.get(symbol, 0.0) - qty
            shares[symbol] = 0.0 if remaining <= SHARE_EPSILON else remaining

    return sorted(sym for sym, qty in shares.items() if qty > SHARE_EPSILON)


def _extract_ticker_price(ticker_symbol: str) -> float | None:
    """Attempt to retrieve the latest regular market / current price via yfinance."""
    try:
        ticker = yf.Ticker(ticker_symbol)
    except Exception as exc:
        print(f"[warn] Failed to initialize yfinance Ticker({ticker_symbol}): {exc}", file=sys.stderr)
        return None

    # 1. Fast info (quickest & reliable for equities, ETFs, and crypto)
    try:
        fast_info = ticker.fast_info
        for key in ("lastPrice", "regularMarketPrice", "previousClose"):
            val = fast_info.get(key) if hasattr(fast_info, "get") else getattr(fast_info, key, None)
            if val is not None and math.isfinite(float(val)) and float(val) > 0:
                return float(val)
    except Exception:
        pass

    # 2. Recent daily close history fallback
    try:
        hist = ticker.history(period="5d", auto_adjust=False)
        if hist is not None and not hist.empty and "Close" in hist:
            closes = hist["Close"].dropna()
            if not closes.empty:
                val = float(closes.iloc[-1])
                if math.isfinite(val) and val > 0:
                    return val
    except Exception:
        pass

    # 3. Full info fallback
    try:
        info = ticker.info or {}
        for key in ("regularMarketPrice", "currentPrice", "navPrice", "previousClose"):
            val = info.get(key)
            if val is not None and math.isfinite(float(val)) and float(val) > 0:
                return float(val)
    except Exception:
        pass

    return None


def _round_price(price: float) -> float:
    """Round prices cleanly (2 decimals for >= $1, up to 6 decimals for sub-$1 tokens)."""
    if price >= 1.0:
        return round(price, 2)
    return round(price, 6)


def fetch_symbol_price(symbol: str) -> float | None:
    """
    Fetch price for an exact symbol. If bare lookup fails and the symbol has no
    hyphen (e.g. 'BTC', 'ETH'), retry with '{symbol}-USD'.
    """
    price = _extract_ticker_price(symbol)
    if price is not None:
        return _round_price(price)

    if "-" not in symbol and "." not in symbol:
        crypto_candidate = f"{symbol}-USD"
        if symbol in COMMON_CRYPTO_BASES or len(symbol) <= 6:
            print(f"[info] Direct lookup failed for {symbol}; trying {crypto_candidate}", file=sys.stderr)
            fallback_price = _extract_ticker_price(crypto_candidate)
            if fallback_price is not None:
                return _round_price(fallback_price)

    return None


def load_existing_prices() -> dict[str, float]:
    if not PRICES_PATH.exists():
        return {}
    try:
        data = json.loads(PRICES_PATH.read_text(encoding="utf-8"))
        prices = data.get("prices", {})
        if isinstance(prices, dict):
            return {str(k).upper(): float(v) for k, v in prices.items() if isinstance(v, (int, float))}
    except Exception:
        pass
    return {}


def main() -> int:
    if not TRANSACTIONS_PATH.exists():
        print(f"[error] Transactions file not found: {TRANSACTIONS_PATH}", file=sys.stderr)
        return 1

    transactions = json.loads(TRANSACTIONS_PATH.read_text(encoding="utf-8"))
    if not isinstance(transactions, list):
        print("[error] data/transactions.json must contain a JSON array.", file=sys.stderr)
        return 1

    active_symbols = get_active_symbols(transactions)
    previous_prices = load_existing_prices()
    updated_prices: dict[str, float] = {}

    print(f"Fetching prices for {len(active_symbols)} active symbol(s): {', '.join(active_symbols) or 'none'}")

    for symbol in active_symbols:
        fetched = fetch_symbol_price(symbol)
        if fetched is not None:
            updated_prices[symbol] = fetched
            print(f"  {symbol}: ${fetched}")
        elif symbol in previous_prices:
            updated_prices[symbol] = previous_prices[symbol]
            print(
                f"  [warn] Could not fetch {symbol}; retaining previous price ${previous_prices[symbol]}",
                file=sys.stderr,
            )
        else:
            print(f"  [warn] Could not fetch price for {symbol}; UI will display N/A", file=sys.stderr)

    output = {
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "prices": dict(sorted(updated_prices.items())),
    }

    PRICES_PATH.parent.mkdir(parents=True, exist_ok=True)
    PRICES_PATH.write_text(json.dumps(output, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {PRICES_PATH.relative_to(REPO_ROOT)} at {output['updatedAt']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
