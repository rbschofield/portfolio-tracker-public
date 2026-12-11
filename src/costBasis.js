/**
 * Weighted Average Cost Basis Engine
 *
 * Computes active holdings and portfolio summary metrics by replaying
 * transactions chronologically (date ascending, preserving array order for ties).
 */

export const SHARE_EPSILON = 1e-10;
export const MAX_QTY_DECIMALS = 8;

/**
 * Normalizes a ticker symbol (trimmed + uppercased).
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSymbol(raw) {
  return String(raw || '').trim().toUpperCase();
}

/**
 * Formats a share/crypto quantity up to 8 decimals without trailing zeroes.
 * @param {number} value
 * @returns {string}
 */
export function formatQuantity(value) {
  if (!Number.isFinite(value)) return '0';
  const rounded = Number(value.toFixed(MAX_QTY_DECIMALS));
  if (Math.abs(rounded) <= SHARE_EPSILON) return '0';
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: MAX_QTY_DECIMALS,
  });
}

/**
 * Returns a chronologically sorted copy of transactions (date ASC, then original order).
 * @param {Array<object>} transactions
 * @returns {Array<object>}
 */
export function sortTransactionsChronologically(transactions) {
  return (transactions || [])
    .map((tx, index) => ({ tx, index }))
    .sort((a, b) => {
      const dateCmp = String(a.tx.date || '').localeCompare(String(b.tx.date || ''));
      if (dateCmp !== 0) return dateCmp;
      return a.index - b.index;
    })
    .map((entry) => entry.tx);
}

/**
 * Computes weighted average cost basis holdings and totals.
 *
 * Rules:
 * - BUY:  totalCost += qty * price; totalShares += qty; avgCostBasis = totalCost / totalShares
 * - SELL: totalCost -= qty * avgCostBasis; totalShares -= qty (avgCostBasis unchanged;
 *         if totalShares <= 0, reset totalShares = 0 and totalCost = 0)
 *
 * @param {Array<object>} transactions
 * @param {Record<string, number>} [pricesMap={}]
 */
export function computePortfolio(transactions, pricesMap = {}) {
  const ordered = sortTransactionsChronologically(transactions);
  const positions = new Map();

  for (const tx of ordered) {
    const symbol = normalizeSymbol(tx.symbol);
    const type = String(tx.type || '').toUpperCase();
    const qty = Number(tx.quantity);
    const price = Number(tx.price);

    if (!symbol || !Number.isFinite(qty) || qty <= 0) continue;

    if (!positions.has(symbol)) {
      positions.set(symbol, {
        symbol,
        totalShares: 0,
        totalCost: 0,
        avgCostBasis: 0,
      });
    }

    const pos = positions.get(symbol);

    if (type === 'BUY') {
      if (!Number.isFinite(price) || price < 0) continue;
      pos.totalCost += qty * price;
      pos.totalShares += qty;
      pos.avgCostBasis = pos.totalShares > SHARE_EPSILON ? pos.totalCost / pos.totalShares : 0;
    } else if (type === 'SELL') {
      pos.totalCost -= qty * pos.avgCostBasis;
      pos.totalShares -= qty;
      if (pos.totalShares <= SHARE_EPSILON) {
        pos.totalShares = 0;
        pos.totalCost = 0;
        pos.avgCostBasis = 0;
      }
    }
  }

  const holdings = [];
  const heldSharesBySymbol = {};
  let totalCostBasis = 0;
  let totalPortfolioValue = 0;
  let totalUnrealizedGainLoss = 0;
  let pricedCostBasis = 0;
  const unpricedSymbols = [];

  for (const pos of positions.values()) {
    if (pos.totalShares <= SHARE_EPSILON) {
      continue;
    }

    heldSharesBySymbol[pos.symbol] = pos.totalShares;

    const rawPrice = pricesMap && Object.prototype.hasOwnProperty.call(pricesMap, pos.symbol)
      ? Number(pricesMap[pos.symbol])
      : NaN;
    const currentPrice = Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : null;
    const marketValue = currentPrice !== null ? pos.totalShares * currentPrice : null;
    const unrealizedGainLoss = marketValue !== null ? marketValue - pos.totalCost : null;
    const unrealizedGainLossPct =
      unrealizedGainLoss !== null && pos.totalCost > SHARE_EPSILON
        ? (unrealizedGainLoss / pos.totalCost) * 100
        : null;

    totalCostBasis += pos.totalCost;

    if (marketValue !== null) {
      totalPortfolioValue += marketValue;
      totalUnrealizedGainLoss += unrealizedGainLoss;
      pricedCostBasis += pos.totalCost;
    } else {
      // Unpriced holdings contribute cost basis to total value so newly added
      // tickers do not artificially display a 100% loss before prices.json updates.
      totalPortfolioValue += pos.totalCost;
      unpricedSymbols.push(pos.symbol);
    }

    holdings.push({
      symbol: pos.symbol,
      shares: pos.totalShares,
      avgCostBasis: pos.avgCostBasis,
      totalCostBasis: pos.totalCost,
      currentPrice,
      marketValue,
      unrealizedGainLoss,
      unrealizedGainLossPct,
    });
  }

  holdings.sort((a, b) => {
    const valA = a.marketValue ?? a.totalCostBasis;
    const valB = b.marketValue ?? b.totalCostBasis;
    if (Math.abs(valB - valA) > 1e-6) return valB - valA;
    return a.symbol.localeCompare(b.symbol);
  });

  const totalUnrealizedGainLossPct =
    pricedCostBasis > SHARE_EPSILON ? (totalUnrealizedGainLoss / pricedCostBasis) * 100 : null;

  return {
    holdings,
    heldSharesBySymbol,
    summary: {
      totalPortfolioValue,
      totalCostBasis,
      totalUnrealizedGainLoss,
      totalUnrealizedGainLossPct,
      unpricedSymbols,
    },
  };
}

/**
 * Validates that a transaction ledger never sells more shares than held at any point.
 * @param {Array<object>} transactions
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateLedger(transactions) {
  const ordered = sortTransactionsChronologically(transactions);
  const sharesBySymbol = new Map();

  for (const tx of ordered) {
    const symbol = normalizeSymbol(tx.symbol);
    const type = String(tx.type || '').toUpperCase();
    const qty = Number(tx.quantity);
    const current = sharesBySymbol.get(symbol) || 0;

    if (type === 'BUY') {
      sharesBySymbol.set(symbol, current + qty);
    } else if (type === 'SELL') {
      if (qty > current + SHARE_EPSILON) {
        return {
          valid: false,
          error: `SELL of ${formatQuantity(qty)} ${symbol} on ${tx.date} exceeds available shares (${formatQuantity(current)} held).`,
        };
      }
      const next = current - qty;
      sharesBySymbol.set(symbol, next <= SHARE_EPSILON ? 0 : next);
    }
  }

  return { valid: true };
}

/**
 * Validates a new trade before adding it to the transaction ledger.
 * @param {Array<object>} existingTransactions
 * @param {object} trade
 * @returns {{ valid: boolean, error?: string, normalizedTrade?: object }}
 */
export function validateNewTrade(existingTransactions, trade) {
  const symbol = normalizeSymbol(trade.symbol);
  const type = String(trade.type || '').toUpperCase();
  const date = String(trade.date || '').trim();
  const qtyStr = String(trade.quantity ?? '').trim();
  const quantity = Number(qtyStr);
  const price = Number(trade.price);

  if (!symbol) {
    return { valid: false, error: 'Enter a ticker symbol (e.g., AAPL, VOO, BTC-USD).' };
  }
  if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(symbol)) {
    return {
      valid: false,
      error: 'Symbol can only include letters, numbers, dots, and hyphens (e.g., BTC-USD, BRK.B).',
    };
  }
  if (type !== 'BUY' && type !== 'SELL') {
    return { valid: false, error: 'Trade type must be BUY or SELL.' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { valid: false, error: 'Choose a valid trade date (YYYY-MM-DD).' };
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { valid: false, error: 'Quantity must be greater than 0.' };
  }

  const decimalPart = qtyStr.includes('.') ? qtyStr.split('.')[1] : '';
  if (decimalPart.length > MAX_QTY_DECIMALS) {
    return {
      valid: false,
      error: `Quantity supports at most ${MAX_QTY_DECIMALS} decimal places.`,
    };
  }

  if (!Number.isFinite(price) || price <= 0) {
    return { valid: false, error: 'Price per unit must be greater than $0.' };
  }

  const normalizedTrade = {
    id:
      trade.id ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? `tx-${crypto.randomUUID().slice(0, 8)}`
        : `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    symbol,
    type,
    date,
    quantity: Number(quantity.toFixed(MAX_QTY_DECIMALS)),
    price,
  };

  if (type === 'SELL') {
    const { heldSharesBySymbol } = computePortfolio(existingTransactions);
    const heldNow = heldSharesBySymbol[symbol] || 0;
    if (heldNow <= SHARE_EPSILON) {
      return {
        valid: false,
        error: `Cannot sell ${symbol}: you currently hold 0 shares.`,
      };
    }
    if (normalizedTrade.quantity > heldNow + SHARE_EPSILON) {
      return {
        valid: false,
        error: `Cannot sell ${formatQuantity(normalizedTrade.quantity)} ${symbol}: you only hold ${formatQuantity(heldNow)}.`,
      };
    }

    const ledgerCheck = validateLedger([...existingTransactions, normalizedTrade]);
    if (!ledgerCheck.valid) {
      return ledgerCheck;
    }
  }

  return { valid: true, normalizedTrade };
}

/**
 * Validates whether deleting a transaction leaves the remaining ledger valid.
 * @param {Array<object>} existingTransactions
 * @param {string} txId
 * @returns {{ valid: boolean, error?: string, nextTransactions?: Array<object> }}
 */
export function validateTradeDeletion(existingTransactions, txId) {
  const nextTransactions = existingTransactions.filter((tx) => tx.id !== txId);
  const ledgerCheck = validateLedger(nextTransactions);
  if (!ledgerCheck.valid) {
    return {
      valid: false,
      error:
        'Cannot delete this BUY trade because a later SELL depends on these shares. Delete the SELL trade first.',
    };
  }
  return { valid: true, nextTransactions };
}
