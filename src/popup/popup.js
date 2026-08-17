const STATE = {
  LOCAL_OFFLINE: 'LOCAL_OFFLINE',
  ONLINE: 'ONLINE',
  CLIENT_ERROR: 'CLIENT_ERROR',
  SERVER_ERROR: 'SERVER_ERROR',
  BLOCKED: 'BLOCKED',
  UNREACHABLE: 'UNREACHABLE',
  TIMEOUT: 'TIMEOUT',
  CHECKING: 'CHECKING',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
};

const OVERALL_STATUS = {
  [STATE.ONLINE]: { text: 'All good', tone: 'status-ok' },
  [STATE.LOCAL_OFFLINE]: { text: "You're offline", tone: 'status-muted' },
  [STATE.NOT_APPLICABLE]: { text: 'Nothing to check here', tone: 'status-muted' },
  [STATE.CHECKING]: { text: 'Checking…', tone: 'status-checking' },
  [STATE.CLIENT_ERROR]: { text: "Something's off", tone: 'status-warn' },
  [STATE.SERVER_ERROR]: { text: "Something's off", tone: 'status-error' },
  [STATE.BLOCKED]: { text: "Something's off", tone: 'status-warn' },
  [STATE.UNREACHABLE]: { text: "Something's off", tone: 'status-error' },
  [STATE.TIMEOUT]: { text: "Something's off", tone: 'status-timeout' },
};

const LOCAL_STATUS = {
  connected: { text: 'Connected', tone: 'status-ok' },
  offline: { text: 'Offline', tone: 'status-muted' },
  checking: { text: 'Checking…', tone: 'status-checking' },
  skipped: { text: 'Skipped', tone: 'status-muted' },
};

const SITE_STATUS = {
  [STATE.ONLINE]: { text: 'Reachable', tone: 'status-ok' },
  [STATE.CLIENT_ERROR]: { text: 'Client error', tone: 'status-warn' },
  [STATE.SERVER_ERROR]: { text: 'Server error', tone: 'status-error' },
  [STATE.BLOCKED]: { text: 'Blocked', tone: 'status-warn' },
  [STATE.UNREACHABLE]: { text: 'Unreachable', tone: 'status-error' },
  [STATE.TIMEOUT]: { text: 'Timed out', tone: 'status-timeout' },
  [STATE.LOCAL_OFFLINE]: { text: 'Skipped', tone: 'status-muted' },
  [STATE.NOT_APPLICABLE]: { text: 'N/A', tone: 'status-muted' },
  [STATE.CHECKING]: { text: 'Checking…', tone: 'status-checking' },
};

const ACTIVE_POLL_MS = 5000;

const emptyState = document.getElementById('empty-state');
const dashboard = document.getElementById('dashboard');
const favicon = document.getElementById('favicon');
const siteName = document.getElementById('site-name');
const overallStatus = document.getElementById('overall-status');
const localStatus = document.getElementById('local-status');
const localLatency = document.getElementById('local-latency');
const siteLabel = document.getElementById('site-label');
const siteStatus = document.getElementById('site-status');
const siteMetric = document.getElementById('site-metric');
const lastChecked = document.getElementById('last-checked');
const recheckBtn = document.getElementById('recheck-btn');

let activeTabId = null;
let activeTabUrl = null;
let activeTabFavicon = null;
let currentResult = null;
let relativeTimer = null;
let activePollTimer = null;
let checking = false;

function sendMessage(type, tabId) {
  return chrome.runtime.sendMessage({ type, tabId });
}

function formatRelative(checkedAt) {
  if (!checkedAt) {
    return 'Last checked —';
  }

  const seconds = Math.max(0, Math.floor((Date.now() - checkedAt) / 1000));
  if (seconds < 5) {
    return 'Last checked just now';
  }
  if (seconds < 60) {
    return `Last checked ${seconds}s ago`;
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `Last checked ${minutes}m ago`;
  }

  const hours = Math.floor(minutes / 60);
  return `Last checked ${hours}h ago`;
}

function setStatusEl(el, { text, tone }) {
  el.textContent = text;
  el.className = el.classList.contains('row-status') ? `row-status ${tone}` : `overall-status ${tone}`;
}

function formatLatency(latencyMs) {
  return typeof latencyMs === 'number' ? `${latencyMs} ms` : '—';
}

function formatSiteMetric(result) {
  if (!result?.tier2) {
    return '—';
  }

  const parts = [];
  if (typeof result.tier2.latencyMs === 'number') {
    parts.push(`${result.tier2.latencyMs} ms`);
  }
  if (typeof result.tier2.httpStatus === 'number') {
    parts.push(`HTTP ${result.tier2.httpStatus}`);
  }

  return parts.length > 0 ? parts.join(' · ') : '—';
}

function faviconForResult(result) {
  if (activeTabFavicon) {
    return activeTabFavicon;
  }
  if (result?.hostname) {
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(result.hostname)}&sz=32`;
  }
  return '';
}

function renderChecking() {
  emptyState.classList.add('hidden');
  dashboard.classList.remove('hidden');

  const hostname = currentResult?.hostname || 'Target Site';
  siteName.textContent = hostname;
  setStatusEl(overallStatus, OVERALL_STATUS[STATE.CHECKING]);
  setStatusEl(localStatus, LOCAL_STATUS.checking);
  localLatency.textContent = '—';
  siteLabel.textContent = hostname;
  setStatusEl(siteStatus, SITE_STATUS[STATE.CHECKING]);
  siteMetric.textContent = '—';
  lastChecked.textContent = 'Checking…';

  if (faviconForResult(currentResult)) {
    favicon.hidden = false;
    favicon.src = faviconForResult(currentResult);
  } else {
    favicon.hidden = true;
  }
}

function renderResult(result) {
  currentResult = result;

  if (result.state === STATE.NOT_APPLICABLE) {
    dashboard.classList.add('hidden');
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  dashboard.classList.remove('hidden');

  const hostname = result.hostname || 'Target Site';
  siteName.textContent = hostname;
  setStatusEl(overallStatus, OVERALL_STATUS[result.state] || OVERALL_STATUS[STATE.CHECKING]);

  if (result.state === STATE.LOCAL_OFFLINE) {
    setStatusEl(localStatus, LOCAL_STATUS.offline);
  } else if (result.tier1?.ok) {
    setStatusEl(localStatus, LOCAL_STATUS.connected);
  } else {
    setStatusEl(localStatus, LOCAL_STATUS.offline);
  }
  localLatency.textContent = formatLatency(result.tier1?.latencyMs);

  siteLabel.textContent = hostname;
  setStatusEl(siteStatus, SITE_STATUS[result.state] || SITE_STATUS[STATE.CHECKING]);
  siteMetric.textContent = formatSiteMetric(result);

  const iconUrl = faviconForResult(result);
  if (iconUrl) {
    favicon.hidden = false;
    favicon.src = iconUrl;
  } else {
    favicon.hidden = true;
  }

  updateLastChecked();
}

function updateLastChecked() {
  if (checking) {
    lastChecked.textContent = 'Checking…';
    return;
  }
  lastChecked.textContent = formatRelative(currentResult?.checkedAt);
}

function startRelativeTimer() {
  stopRelativeTimer();
  relativeTimer = setInterval(updateLastChecked, 1000);
}

function stopRelativeTimer() {
  if (relativeTimer) {
    clearInterval(relativeTimer);
    relativeTimer = null;
  }
}

function setChecking(isChecking) {
  checking = isChecking;
  recheckBtn.disabled = isChecking;
  recheckBtn.textContent = isChecking ? 'Checking…' : 'Check again';
  if (isChecking) {
    renderChecking();
  }
}

async function requestCheck(tabId, { showChecking = true } = {}) {
  if (showChecking) {
    setChecking(true);
  }

  try {
    const result = await sendMessage('RUN_CHECK', tabId);
    if (result) {
      renderResult(result);
    }
    return result;
  } finally {
    if (showChecking) {
      setChecking(false);
    }
  }
}

async function syncFromStorage(tabId) {
  if (!tabId || checking) {
    return;
  }

  try {
    const result = await sendMessage('GET_STATE', tabId);
    if (result) {
      renderResult(result);
    }
  } catch (error) {
    console.error('[SiteSense popup sync]', error);
  }
}

function startActivePolling() {
  stopActivePolling();
  activePollTimer = setInterval(() => {
    syncFromStorage(activeTabId);
  }, ACTIVE_POLL_MS);
}

function stopActivePolling() {
  if (activePollTimer) {
    clearInterval(activePollTimer);
    activePollTimer = null;
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    emptyState.classList.remove('hidden');
    dashboard.classList.add('hidden');
    return;
  }

  activeTabId = tab.id;
  activeTabUrl = tab.url || null;
  activeTabFavicon = tab.favIconUrl || null;

  const cached = await sendMessage('GET_STATE', activeTabId);
  if (cached) {
    renderResult(cached);
  } else {
    renderChecking();
    await requestCheck(activeTabId);
  }

  startRelativeTimer();
  startActivePolling();
}

recheckBtn.addEventListener('click', async () => {
  if (!activeTabId || checking) {
    return;
  }
  await requestCheck(activeTabId, { showChecking: true });
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopActivePolling();
  } else {
    startActivePolling();
    syncFromStorage(activeTabId);
  }
});

window.addEventListener('unload', () => {
  stopRelativeTimer();
  stopActivePolling();
});

init().catch((error) => {
  console.error('[SiteSense popup]', error);
  emptyState.classList.remove('hidden');
  dashboard.classList.add('hidden');
});
