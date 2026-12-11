/**
 * GitHub REST API client for Git-native persistence of `data/transactions.json`,
 * reading live `public/data/prices.json`, and triggering the price-update workflow.
 */

const CONFIG_STORAGE_KEY = 'portfolio_tracker_github_config_v1';
const GITHUB_API_BASE = 'https://api.github.com';
const TRANSACTIONS_PATH = 'data/transactions.json';
const PRICES_PATH = 'public/data/prices.json';
const WORKFLOW_FILE = 'update-prices.yml';

/**
 * Loads GitHub sync settings from localStorage.
 * @returns {{ owner: string, repo: string, branch: string, token: string }}
 */
export function loadGitHubConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { owner: '', repo: '', branch: 'main', token: '' };
    const parsed = JSON.parse(raw);
    return {
      owner: String(parsed.owner || '').trim(),
      repo: String(parsed.repo || '').trim(),
      branch: String(parsed.branch || 'main').trim() || 'main',
      token: String(parsed.token || '').trim(),
    };
  } catch {
    return { owner: '', repo: '', branch: 'main', token: '' };
  }
}

/**
 * Saves GitHub sync settings to localStorage.
 * @param {{ owner: string, repo: string, branch?: string, token: string }} config
 */
export function saveGitHubConfig(config) {
  const sanitized = {
    owner: String(config.owner || '').trim(),
    repo: String(config.repo || '').trim(),
    branch: String(config.branch || 'main').trim() || 'main',
    token: String(config.token || '').trim(),
  };
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(sanitized));
  return sanitized;
}

/**
 * Clears GitHub sync settings (returns app to Local Demo Mode).
 */
export function clearGitHubConfig() {
  localStorage.removeItem(CONFIG_STORAGE_KEY);
}

/**
 * Returns true if owner, repo, and PAT are all present.
 * @param {{ owner?: string, repo?: string, token?: string }} config
 */
export function isGitHubConfigured(config) {
  return Boolean(config?.owner?.trim() && config?.repo?.trim() && config?.token?.trim());
}

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeBase64Utf8(base64) {
  const cleaned = String(base64 || '').replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function buildHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

async function parseGitHubError(response, context) {
  let detail = '';
  try {
    const body = await response.json();
    detail = body?.message || '';
  } catch {
    detail = response.statusText || '';
  }

  if (response.status === 401) {
    return new Error(`GitHub authentication failed (${context}). Verify your Personal Access Token.`);
  }
  if (response.status === 403) {
    return new Error(
      `GitHub permission denied (${context}). Ensure your fine-grained PAT has Contents (Read & Write) and Actions (Read & Write) for this repository.`
    );
  }
  if (response.status === 404) {
    return new Error(
      `GitHub resource not found (${context}). Check owner, repo, branch, and file path.`
    );
  }
  return new Error(`GitHub API error ${response.status} (${context})${detail ? `: ${detail}` : ''}`);
}

async function getFileFromRepo(config, filePath) {
  const { owner, repo, branch, token } = config;
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
    repo
  )}/contents/${filePath}?ref=${encodeURIComponent(branch || 'main')}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(token),
    cache: 'no-store',
  });

  if (response.status === 404) {
    return { exists: false, sha: null, content: null };
  }
  if (!response.ok) {
    throw await parseGitHubError(response, `read ${filePath}`);
  }

  const data = await response.json();
  const decoded = decodeBase64Utf8(data.content);
  return { exists: true, sha: data.sha, content: decoded };
}

/**
 * Fetches `data/transactions.json` directly from GitHub so changes appear immediately.
 * @param {{ owner: string, repo: string, branch: string, token: string }} config
 * @returns {Promise<{ transactions: Array<object>, sha: string | null }>}
 */
export async function fetchTransactionsFromGitHub(config) {
  const file = await getFileFromRepo(config, TRANSACTIONS_PATH);
  if (!file.exists) {
    return { transactions: [], sha: null };
  }
  const parsed = JSON.parse(file.content);
  if (!Array.isArray(parsed)) {
    throw new Error('data/transactions.json must contain a JSON array.');
  }
  return { transactions: parsed, sha: file.sha };
}

/**
 * Commits updated `data/transactions.json` to GitHub via the Contents API.
 * Retries once automatically on 409 SHA conflict.
 *
 * @param {{ owner: string, repo: string, branch: string, token: string }} config
 * @param {Array<object>} transactions
 * @param {string} commitMessage
 * @param {string | null} [knownSha=null]
 */
export async function commitTransactionsToGitHub(config, transactions, commitMessage, knownSha = null) {
  const { owner, repo, branch, token } = config;
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
    repo
  )}/contents/${TRANSACTIONS_PATH}`;

  const serialized = `${JSON.stringify(transactions, null, 2)}\n`;
  const encodedContent = encodeBase64Utf8(serialized);

  const attemptPut = async (sha) => {
    const payload = {
      message: commitMessage,
      content: encodedContent,
      branch: branch || 'main',
    };
    if (sha) {
      payload.sha = sha;
    }
    return fetch(url, {
      method: 'PUT',
      headers: buildHeaders(token),
      body: JSON.stringify(payload),
    });
  };

  let sha = knownSha;
  if (!sha) {
    const current = await getFileFromRepo(config, TRANSACTIONS_PATH);
    sha = current.sha;
  }

  let response = await attemptPut(sha);

  if (response.status === 409) {
    const latest = await getFileFromRepo(config, TRANSACTIONS_PATH);
    response = await attemptPut(latest.sha);
  }

  if (!response.ok) {
    throw await parseGitHubError(response, `commit ${TRANSACTIONS_PATH}`);
  }

  const data = await response.json();
  return {
    sha: data?.content?.sha || null,
    commitUrl: data?.commit?.html_url || null,
  };
}

/**
 * Fetches `public/data/prices.json` directly from GitHub for instant freshness after Actions runs.
 * @param {{ owner: string, repo: string, branch: string, token: string }} config
 */
export async function fetchPricesFromGitHub(config) {
  const file = await getFileFromRepo(config, PRICES_PATH);
  if (!file.exists) {
    return null;
  }
  const parsed = JSON.parse(file.content);
  return {
    updatedAt: parsed?.updatedAt || null,
    prices: parsed?.prices && typeof parsed.prices === 'object' ? parsed.prices : {},
  };
}

/**
 * Dispatches `.github/workflows/update-prices.yml` via GitHub Actions API.
 * @param {{ owner: string, repo: string, branch: string, token: string }} config
 */
export async function triggerPriceUpdateWorkflow(config) {
  const { owner, repo, branch, token } = config;
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
    repo
  )}/actions/workflows/${WORKFLOW_FILE}/dispatches`;

  const response = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(token),
    body: JSON.stringify({ ref: branch || 'main' }),
  });

  if (!response.ok) {
    throw await parseGitHubError(response, 'trigger update-prices.yml');
  }

  return { ok: true };
}
