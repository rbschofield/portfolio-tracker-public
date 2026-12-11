import {
  computePortfolio,
  formatQuantity,
  normalizeSymbol,
  validateNewTrade,
  validateTradeDeletion,
} from './costBasis.js';
import {
  clearGitHubConfig,
  commitTransactionsToGitHub,
  fetchPricesFromGitHub,
  fetchTransactionsFromGitHub,
  isGitHubConfigured,
  loadGitHubConfig,
  saveGitHubConfig,
  triggerPriceUpdateWorkflow,
} from './githubApi.js';

const DEMO_TRANSACTIONS_KEY = 'portfolio_tracker_demo_transactions_v1';

const state = {
  transactions: [],
  transactionsSha: null,
  prices: {},
  pricesUpdatedAt: null,
  githubConfig: loadGitHubConfig(),
  isBusy: false,
  toastTimer: null,
};

const dom = {
  modeBadge: document.getElementById('mode-badge'),
  refreshBtn: document.getElementById('refresh-btn'),
  settingsBtn: document.getElementById('settings-btn'),
  totalValue: document.getElementById('total-value'),
  totalCost: document.getElementById('total-cost'),
  totalGain: document.getElementById('total-gain'),
  totalGainPct: document.getElementById('total-gain-pct'),
  pricesUpdated: document.getElementById('prices-updated'),
  unpricedNote: document.getElementById('unpriced-note'),
  openTradeBtn: document.getElementById('open-trade-btn'),
  holdingsCount: document.getElementById('holdings-count'),
  holdingsList: document.getElementById('holdings-list'),
  historyCount: document.getElementById('history-count'),
  historyList: document.getElementById('history-list'),
  tradeModal: document.getElementById('trade-modal'),
  tradeForm: document.getElementById('trade-form'),
  tradeSymbol: document.getElementById('trade-symbol'),
  tradeDate: document.getElementById('trade-date'),
  tradeQuantity: document.getElementById('trade-quantity'),
  tradePrice: document.getElementById('trade-price'),
  tradeTotalPreview: document.getElementById('trade-total-preview'),
  tradeError: document.getElementById('trade-error'),
  tradeSubmitBtn: document.getElementById('trade-submit-btn'),
  sellSymbolChips: document.getElementById('sell-symbol-chips'),
  heldSharesHint: document.getElementById('held-shares-hint'),
  settingsModal: document.getElementById('settings-modal'),
  settingsForm: document.getElementById('settings-form'),
  ghOwner: document.getElementById('gh-owner'),
  ghRepo: document.getElementById('gh-repo'),
  ghBranch: document.getElementById('gh-branch'),
  ghToken: document.getElementById('gh-token'),
  settingsError: document.getElementById('settings-error'),
  settingsSaveBtn: document.getElementById('settings-save-btn'),
  settingsDisconnectBtn: document.getElementById('settings-disconnect-btn'),
  resetDemoBtn: document.getElementById('reset-demo-btn'),
  toast: document.getElementById('toast'),
};

function getTodayIsoLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatCurrency(amount, { signed = false, maxDecimals = 2 } = {}) {
  if (!Number.isFinite(amount)) return 'N/A';
  const abs = Math.abs(amount);
  const minDecimals = 2;
  const formatted = abs.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: minDecimals,
    maximumFractionDigits: Math.max(minDecimals, maxDecimals),
  });
  if (amount < -1e-9) return `-${formatted}`;
  if (signed && amount > 1e-9) return `+${formatted}`;
  return formatted;
}

function formatUnitPrice(price) {
  if (!Number.isFinite(price)) return 'N/A';
  const maxDecimals = price > 0 && price < 1 ? 6 : 2;
  return formatCurrency(price, { signed: false, maxDecimals });
}

function formatPercent(pct) {
  if (!Number.isFinite(pct)) return '';
  const sign = pct > 1e-9 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function formatTimestamp(isoString) {
  if (!isoString) return 'Not yet fetched';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  return dt.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, isError = false) {
  clearTimeout(state.toastTimer);
  dom.toast.textContent = message;
  dom.toast.classList.toggle('is-error', isError);
  dom.toast.hidden = false;
  state.toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 3600);
}

function loadDemoTransactionsFromStorage() {
  try {
    const raw = localStorage.getItem(DEMO_TRANSACTIONS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function saveDemoTransactionsToStorage(transactions) {
  localStorage.setItem(DEMO_TRANSACTIONS_KEY, JSON.stringify(transactions));
}

async function fetchStaticTransactions() {
  const res = await fetch(`/data/transactions.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to load /data/transactions.json (${res.status})`);
  const parsed = await res.json();
  return Array.isArray(parsed) ? parsed : [];
}

async function fetchStaticPrices() {
  const res = await fetch(`/data/prices.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return { updatedAt: null, prices: {} };
  const parsed = await res.json();
  return {
    updatedAt: parsed?.updatedAt || null,
    prices: parsed?.prices && typeof parsed.prices === 'object' ? parsed.prices : {},
  };
}

function ensureTransactionIds(list) {
  return list.map((tx, idx) => ({
    ...tx,
    id: tx.id || `tx-${tx.date || '0'}-${normalizeSymbol(tx.symbol)}-${idx}`,
    symbol: normalizeSymbol(tx.symbol),
    type: String(tx.type || 'BUY').toUpperCase(),
    quantity: Number(tx.quantity),
    price: Number(tx.price),
  }));
}

async function loadInitialData() {
  const configured = isGitHubConfigured(state.githubConfig);

  // 1. Load transactions (GitHub API when configured, otherwise localStorage seeded from static file)
  if (configured) {
    try {
      const result = await fetchTransactionsFromGitHub(state.githubConfig);
      state.transactions = ensureTransactionIds(result.transactions);
      state.transactionsSha = result.sha;
    } catch (err) {
      showToast(err.message, true);
      try {
        state.transactions = ensureTransactionIds(await fetchStaticTransactions());
      } catch {
        state.transactions = [];
      }
    }
  } else {
    const stored = loadDemoTransactionsFromStorage();
    if (stored !== null) {
      state.transactions = ensureTransactionIds(stored);
    } else {
      try {
        const seeded = ensureTransactionIds(await fetchStaticTransactions());
        state.transactions = seeded;
        saveDemoTransactionsToStorage(seeded);
      } catch {
        state.transactions = [];
      }
    }
  }

  // 2. Load prices (prefer GitHub latest when configured, fallback to static /data/prices.json)
  await reloadPrices({ triggerWorkflow: false, silent: true });
  render();
}

async function reloadPrices({ triggerWorkflow = false, silent = false } = {}) {
  const configured = isGitHubConfigured(state.githubConfig);
  let triggered = false;

  dom.refreshBtn.disabled = true;
  dom.refreshBtn.classList.add('is-spinning');

  try {
    if (triggerWorkflow && configured) {
      await triggerPriceUpdateWorkflow(state.githubConfig);
      triggered = true;
    }

    let priceData = null;
    if (configured) {
      try {
        priceData = await fetchPricesFromGitHub(state.githubConfig);
      } catch {
        priceData = null;
      }
    }
    if (!priceData) {
      priceData = await fetchStaticPrices();
    }

    state.prices = priceData.prices || {};
    state.pricesUpdatedAt = priceData.updatedAt || null;
    render();

    if (!silent) {
      if (triggered) {
        showToast('Prices reloaded & GitHub Actions update triggered (~30s).');
      } else {
        showToast('Prices refreshed.');
      }
    }
  } catch (err) {
    if (!silent) {
      showToast(err.message || 'Could not refresh prices.', true);
    }
  } finally {
    dom.refreshBtn.disabled = false;
    dom.refreshBtn.classList.remove('is-spinning');
  }
}

async function persistTransactions(nextTransactions, commitMessage) {
  const configured = isGitHubConfigured(state.githubConfig);

  if (configured) {
    const result = await commitTransactionsToGitHub(
      state.githubConfig,
      nextTransactions,
      commitMessage,
      state.transactionsSha
    );
    state.transactionsSha = result.sha;
    state.transactions = nextTransactions;
  } else {
    saveDemoTransactionsToStorage(nextTransactions);
    state.transactions = nextTransactions;
  }
}

function renderModeBadge() {
  const configured = isGitHubConfigured(state.githubConfig);
  if (configured) {
    dom.modeBadge.textContent = `${state.githubConfig.owner}/${state.githubConfig.repo}`;
    dom.modeBadge.classList.add('is-synced');
  } else {
    dom.modeBadge.textContent = 'Local Demo';
    dom.modeBadge.classList.remove('is-synced');
  }
}

function render() {
  renderModeBadge();

  const { holdings, summary } = computePortfolio(state.transactions, state.prices);

  // Summary Card
  dom.totalValue.textContent = formatCurrency(summary.totalPortfolioValue);
  dom.totalCost.textContent = formatCurrency(summary.totalCostBasis);

  const gainVal = summary.totalUnrealizedGainLoss;
  const gainSignClass =
    gainVal > 1e-9 ? 'is-positive' : gainVal < -1e-9 ? 'is-negative' : 'is-neutral';
  const gainPillClass =
    gainVal > 1e-9 ? 'pill-positive' : gainVal < -1e-9 ? 'pill-negative' : 'pill-neutral';

  dom.totalGain.textContent = formatCurrency(gainVal, { signed: true });
  dom.totalGain.className = `stat-value tabular ${gainSignClass}`;

  const pctText = formatPercent(summary.totalUnrealizedGainLossPct);
  dom.totalGainPct.textContent = pctText;
  dom.totalGainPct.className = `gain-pct tabular ${gainPillClass}`;
  dom.totalGainPct.hidden = !pctText;

  dom.pricesUpdated.textContent = `Prices last updated: ${formatTimestamp(state.pricesUpdatedAt)}`;

  if (summary.unpricedSymbols.length > 0) {
    dom.unpricedNote.textContent = `Awaiting price: ${summary.unpricedSymbols.join(', ')}`;
    dom.unpricedNote.hidden = false;
  } else {
    dom.unpricedNote.hidden = true;
  }

  // Active Holdings
  dom.holdingsCount.textContent = String(holdings.length);
  if (holdings.length === 0) {
    dom.holdingsList.innerHTML =
      '<div class="empty-state">No active holdings yet. Tap <strong>+ Add Trade</strong> to log your first buy.</div>';
  } else {
    dom.holdingsList.innerHTML = holdings
      .map((h) => {
        const hasPrice = h.currentPrice !== null;
        const pnl = h.unrealizedGainLoss;
        const pnlClass = !hasPrice
          ? 'is-neutral'
          : pnl > 1e-9
          ? 'is-positive'
          : pnl < -1e-9
          ? 'is-negative'
          : 'is-neutral';
        const pillClass = !hasPrice
          ? 'pill-neutral'
          : pnl > 1e-9
          ? 'pill-positive'
          : pnl < -1e-9
          ? 'pill-negative'
          : 'pill-neutral';

        const pnlDollarText = hasPrice ? formatCurrency(pnl, { signed: true }) : 'N/A';
        const pnlPctText = hasPrice ? formatPercent(h.unrealizedGainLossPct) : 'Pending';
        const sharesLabel = `${formatQuantity(h.shares)} ${h.shares === 1 ? 'share' : 'shares'}`;

        return `
          <article class="holding-card" role="listitem" data-symbol="${escapeHtml(h.symbol)}">
            <div class="holding-top">
              <div class="holding-identity">
                <div class="holding-symbol">${escapeHtml(h.symbol)}</div>
                <div class="holding-shares tabular">${escapeHtml(sharesLabel)}</div>
              </div>
              <div class="holding-pnl">
                <div class="holding-pnl-dollar tabular ${pnlClass}">${escapeHtml(pnlDollarText)}</div>
                <span class="holding-pnl-pct tabular ${pillClass}">${escapeHtml(pnlPctText)}</span>
              </div>
            </div>
            <div class="holding-metrics">
              <div class="metric-cell">
                <span class="metric-label">Avg Cost</span>
                <span class="metric-value tabular">${escapeHtml(formatUnitPrice(h.avgCostBasis))}</span>
              </div>
              <div class="metric-cell">
                <span class="metric-label">Total Cost</span>
                <span class="metric-value tabular">${escapeHtml(formatCurrency(h.totalCostBasis))}</span>
              </div>
              <div class="metric-cell">
                <span class="metric-label">Current Price</span>
                <span class="metric-value tabular">${escapeHtml(
                  hasPrice ? formatUnitPrice(h.currentPrice) : 'N/A'
                )}</span>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // Transaction History (newest first)
  dom.historyCount.textContent = String(state.transactions.length);
  if (state.transactions.length === 0) {
    dom.historyList.innerHTML = '<div class="empty-state">No transactions recorded yet.</div>';
  } else {
    const newestFirst = state.transactions
      .map((tx, idx) => ({ tx, idx }))
      .sort((a, b) => {
        const cmp = String(b.tx.date || '').localeCompare(String(a.tx.date || ''));
        if (cmp !== 0) return cmp;
        return b.idx - a.idx;
      })
      .map((entry) => entry.tx);

    dom.historyList.innerHTML = newestFirst
      .map((tx) => {
        const isBuy = tx.type === 'BUY';
        const total = Number(tx.quantity) * Number(tx.price);
        return `
          <div class="tx-row">
            <div class="tx-main">
              <div class="tx-head">
                <span class="tx-badge ${isBuy ? 'tx-badge-buy' : 'tx-badge-sell'}">${escapeHtml(
                  tx.type
                )}</span>
                <span class="tx-symbol">${escapeHtml(tx.symbol)}</span>
                <span class="tx-date tabular">${escapeHtml(tx.date)}</span>
              </div>
              <div class="tx-sub tabular">
                ${escapeHtml(formatQuantity(tx.quantity))} &times; ${escapeHtml(
                  formatUnitPrice(tx.price)
                )} = <strong>${escapeHtml(formatCurrency(total))}</strong>
              </div>
            </div>
            <button
              type="button"
              class="delete-btn"
              data-delete-tx="${escapeHtml(tx.id)}"
              aria-label="Delete ${escapeHtml(tx.type)} ${escapeHtml(tx.symbol)} on ${escapeHtml(
                tx.date
              )}"
              title="Delete trade"
            >
              <svg
                class="icon-svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
              </svg>
            </button>
          </div>
        `;
      })
      .join('');
  }
}

/* Trade Modal Helpers */
function getSelectedTradeType() {
  const checked = dom.tradeForm.querySelector('input[name="type"]:checked');
  return checked ? checked.value : 'BUY';
}

function updateTradeFormUI() {
  const type = getSelectedTradeType();
  const symbol = normalizeSymbol(dom.tradeSymbol.value);
  const { heldSharesBySymbol } = computePortfolio(state.transactions, state.prices);

  dom.tradeSubmitBtn.textContent = `Save ${type} Trade`;

  // Show quick-pick chips of held symbols when SELL is selected
  const heldSymbols = Object.keys(heldSharesBySymbol).sort();
  if (type === 'SELL' && heldSymbols.length > 0) {
    dom.sellSymbolChips.innerHTML = heldSymbols
      .map(
        (sym) =>
          `<button type="button" class="symbol-chip" data-pick-symbol="${escapeHtml(sym)}">${escapeHtml(
            sym
          )} (${escapeHtml(formatQuantity(heldSharesBySymbol[sym]))})</button>`
      )
      .join('');
    dom.sellSymbolChips.hidden = false;
  } else {
    dom.sellSymbolChips.hidden = true;
  }

  // Show held share hint
  if (type === 'SELL' && symbol) {
    const available = heldSharesBySymbol[symbol] || 0;
    dom.heldSharesHint.textContent = `Currently held: ${formatQuantity(available)} ${symbol}`;
    dom.heldSharesHint.hidden = false;
  } else {
    dom.heldSharesHint.hidden = true;
  }

  // Live total preview
  const qty = Number(dom.tradeQuantity.value);
  const price = Number(dom.tradePrice.value);
  const total = Number.isFinite(qty) && Number.isFinite(price) && qty > 0 && price > 0 ? qty * price : 0;
  dom.tradeTotalPreview.textContent = formatCurrency(total);
}

function openTradeModal() {
  dom.tradeForm.reset();
  dom.tradeDate.value = getTodayIsoLocal();
  dom.tradeError.hidden = true;
  dom.tradeError.textContent = '';
  updateTradeFormUI();
  dom.tradeModal.hidden = false;
  dom.tradeSymbol.focus();
}

function closeModal(modalEl) {
  modalEl.hidden = true;
}

function openSettingsModal() {
  const cfg = state.githubConfig;
  dom.ghOwner.value = cfg.owner || '';
  dom.ghRepo.value = cfg.repo || '';
  dom.ghBranch.value = cfg.branch || 'main';
  dom.ghToken.value = cfg.token || '';
  dom.settingsError.hidden = true;
  dom.settingsError.textContent = '';

  const configured = isGitHubConfigured(cfg);
  dom.settingsDisconnectBtn.hidden = !configured;
  dom.resetDemoBtn.hidden = configured;

  dom.settingsModal.hidden = false;
}

/* Event Handlers */
dom.openTradeBtn.addEventListener('click', openTradeModal);
dom.settingsBtn.addEventListener('click', openSettingsModal);
dom.modeBadge.addEventListener('click', openSettingsModal);
dom.refreshBtn.addEventListener('click', () => reloadPrices({ triggerWorkflow: true }));

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-close-modal');
    const modalEl = document.getElementById(targetId);
    if (modalEl) closeModal(modalEl);
  });
});

[dom.tradeModal, dom.settingsModal].forEach((backdrop) => {
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) closeModal(backdrop);
  });
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeModal(dom.tradeModal);
    closeModal(dom.settingsModal);
  }
});

dom.tradeSymbol.addEventListener('input', () => {
  const start = dom.tradeSymbol.selectionStart;
  const end = dom.tradeSymbol.selectionEnd;
  dom.tradeSymbol.value = dom.tradeSymbol.value.toUpperCase();
  if (start !== null && end !== null) {
    dom.tradeSymbol.setSelectionRange(start, end);
  }
  dom.tradeError.hidden = true;
  updateTradeFormUI();
});

dom.tradeQuantity.addEventListener('input', () => {
  dom.tradeError.hidden = true;
  updateTradeFormUI();
});

dom.tradePrice.addEventListener('input', () => {
  dom.tradeError.hidden = true;
  updateTradeFormUI();
});

dom.tradeForm.querySelectorAll('input[name="type"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    dom.tradeError.hidden = true;
    updateTradeFormUI();
  });
});

dom.sellSymbolChips.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-pick-symbol]');
  if (!chip) return;
  dom.tradeSymbol.value = chip.getAttribute('data-pick-symbol') || '';
  dom.tradeError.hidden = true;
  updateTradeFormUI();
  dom.tradeQuantity.focus();
});

dom.tradeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.isBusy) return;

  const candidate = {
    symbol: dom.tradeSymbol.value,
    type: getSelectedTradeType(),
    date: dom.tradeDate.value,
    quantity: dom.tradeQuantity.value,
    price: dom.tradePrice.value,
  };

  const validation = validateNewTrade(state.transactions, candidate);
  if (!validation.valid) {
    dom.tradeError.textContent = validation.error;
    dom.tradeError.hidden = false;
    return;
  }

  const nextTransactions = [...state.transactions, validation.normalizedTrade];
  const tx = validation.normalizedTrade;
  const commitMsg = `trade: ${tx.type} ${formatQuantity(tx.quantity)} ${tx.symbol} @ $${tx.price}`;

  state.isBusy = true;
  dom.tradeSubmitBtn.disabled = true;
  dom.tradeSubmitBtn.textContent = isGitHubConfigured(state.githubConfig)
    ? 'Committing to GitHub...'
    : 'Saving...';

  try {
    await persistTransactions(nextTransactions, commitMsg);
    closeModal(dom.tradeModal);
    render();
    showToast(
      isGitHubConfigured(state.githubConfig)
        ? `Committed ${tx.type} ${formatQuantity(tx.quantity)} ${tx.symbol} to GitHub.`
        : `Saved ${tx.type} ${formatQuantity(tx.quantity)} ${tx.symbol} (Local Demo).`
    );
  } catch (err) {
    dom.tradeError.textContent = err.message || 'Failed to save trade.';
    dom.tradeError.hidden = false;
  } finally {
    state.isBusy = false;
    dom.tradeSubmitBtn.disabled = false;
    updateTradeFormUI();
  }
});

dom.historyList.addEventListener('click', async (event) => {
  const btn = event.target.closest('[data-delete-tx]');
  if (!btn || state.isBusy) return;

  const txId = btn.getAttribute('data-delete-tx');
  const target = state.transactions.find((t) => t.id === txId);
  if (!target) return;

  const check = validateTradeDeletion(state.transactions, txId);
  if (!check.valid) {
    showToast(check.error, true);
    return;
  }

  state.isBusy = true;
  btn.disabled = true;

  try {
    const commitMsg = `trade: delete ${target.type} ${formatQuantity(target.quantity)} ${target.symbol} (${target.date})`;
    await persistTransactions(check.nextTransactions, commitMsg);
    render();
    showToast(
      isGitHubConfigured(state.githubConfig)
        ? `Deleted ${target.symbol} trade & committed to GitHub.`
        : `Deleted ${target.symbol} trade.`
    );
  } catch (err) {
    showToast(err.message || 'Failed to delete trade.', true);
  } finally {
    state.isBusy = false;
    btn.disabled = false;
  }
});

dom.settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.isBusy) return;

  const owner = dom.ghOwner.value.trim();
  const repo = dom.ghRepo.value.trim();
  const branch = dom.ghBranch.value.trim() || 'main';
  const token = dom.ghToken.value.trim();

  if (!owner || !repo || !token) {
    dom.settingsError.textContent =
      'Enter GitHub Owner, Repository, and Fine-Grained PAT (or use Local Demo Mode).';
    dom.settingsError.hidden = false;
    return;
  }

  const nextConfig = { owner, repo, branch, token };
  state.isBusy = true;
  dom.settingsSaveBtn.disabled = true;
  dom.settingsSaveBtn.textContent = 'Connecting...';
  dom.settingsError.hidden = true;

  try {
    const result = await fetchTransactionsFromGitHub(nextConfig);
    state.githubConfig = saveGitHubConfig(nextConfig);
    state.transactions = ensureTransactionIds(result.transactions);
    state.transactionsSha = result.sha;
    await reloadPrices({ triggerWorkflow: false, silent: true });
    closeModal(dom.settingsModal);
    render();
    showToast(`Connected to ${owner}/${repo}.`);
  } catch (err) {
    dom.settingsError.textContent = err.message || 'Could not connect to GitHub repository.';
    dom.settingsError.hidden = false;
  } finally {
    state.isBusy = false;
    dom.settingsSaveBtn.disabled = false;
    dom.settingsSaveBtn.textContent = 'Save & Sync GitHub';
  }
});

dom.settingsDisconnectBtn.addEventListener('click', async () => {
  clearGitHubConfig();
  state.githubConfig = loadGitHubConfig();
  state.transactionsSha = null;
  closeModal(dom.settingsModal);
  await loadInitialData();
  showToast('Switched to Local Demo Mode.');
});

dom.resetDemoBtn.addEventListener('click', async () => {
  localStorage.removeItem(DEMO_TRANSACTIONS_KEY);
  closeModal(dom.settingsModal);
  await loadInitialData();
  showToast('Demo sample trades restored.');
});

// Boot
loadInitialData();
