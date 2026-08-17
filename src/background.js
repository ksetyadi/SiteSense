// SiteSense service worker
//
// Check result object (per tab):
// {
//   state: "ONLINE",
//   badge: "UP",
//   color: "#1DB954",
//   tier1: { ok: true, endpoint: "cloudflare", latencyMs: 42 },
//   tier2: { ok: true, httpStatus: 200, method: "HEAD", latencyMs: 88 },
//   url: "https://example.com/path",
//   hostname: "example.com",
//   checkedAt: 1737000000000
// }
//
// Message protocol (Phase 5+):
// GET_STATE  popup -> SW  { tabId }  -> latest stored result or null
// RUN_CHECK  popup -> SW  { tabId }  -> fresh result after both tiers run

// ---------------------------------------------------------------------------
// STATE MAPPING — single source of truth for badge text and colors
// ---------------------------------------------------------------------------

const STATE = Object.freeze({
  LOCAL_OFFLINE: 'LOCAL_OFFLINE',
  ONLINE: 'ONLINE',
  CLIENT_ERROR: 'CLIENT_ERROR',
  SERVER_ERROR: 'SERVER_ERROR',
  BLOCKED: 'BLOCKED',
  UNREACHABLE: 'UNREACHABLE',
  TIMEOUT: 'TIMEOUT',
  CHECKING: 'CHECKING',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
});

/** @type {Record<string, { badge: string, color: string }>} */
const STATE_META = Object.freeze({
  [STATE.LOCAL_OFFLINE]: { badge: 'NO', color: '#6B7280' },
  [STATE.ONLINE]: { badge: 'UP', color: '#1DB954' },
  [STATE.CLIENT_ERROR]: { badge: '4XX', color: '#F59E0B' },
  [STATE.SERVER_ERROR]: { badge: '5XX', color: '#EF4444' },
  [STATE.BLOCKED]: { badge: 'BLK', color: '#F59E0B' },
  [STATE.UNREACHABLE]: { badge: 'DN', color: '#EF4444' },
  [STATE.TIMEOUT]: { badge: 'TO', color: '#F97316' },
  [STATE.CHECKING]: { badge: '··', color: '#6B7280' },
  [STATE.NOT_APPLICABLE]: { badge: '', color: '' },
});

/**
 * @param {string} state
 * @param {{ ok: boolean, endpoint: string | null, latencyMs: number | null }} tier1
 * @param {{ ok: boolean, httpStatus: number | null, method: string, latencyMs: number | null } | null} tier2
 * @param {string | null} url
 * @param {string | null} hostname
 * @param {number} checkedAt
 */
function buildResult(state, tier1, tier2, url, hostname, checkedAt) {
  const meta = STATE_META[state];
  return {
    state,
    badge: meta.badge,
    color: meta.color,
    tier1,
    tier2,
    url,
    hostname,
    checkedAt,
  };
}

function buildCheckingResult(url, hostname) {
  return buildResult(
    STATE.CHECKING,
    { ok: false, endpoint: null, latencyMs: null },
    null,
    url,
    hostname,
    Date.now(),
  );
}

// ---------------------------------------------------------------------------
// CHECKS
// ---------------------------------------------------------------------------

const TIER1 = {
  CLOUDFLARE_URL: 'https://1.1.1.1/cdn-cgi/trace',
  GOOGLE_URL: 'https://www.gstatic.com/generate_204',
  TIMEOUT_MS: 5000,
};

const TIER2 = {
  TIMEOUT_MS: 5000,
};

/** @type {Map<number, Promise<object>>} */
const inFlightChecks = new Map();

/** Consecutive Tier 1 failure cycles; reset on any successful endpoint hit. */
let tier1ConsecutiveFailures = 0;

/**
 * @param {string | undefined} url
 * @returns {{ applicable: boolean, url: string | null, hostname: string | null }}
 */
function parseTabUrl(url) {
  if (!url) {
    return { applicable: false, url: null, hostname: null };
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { applicable: false, url, hostname: parsed.hostname || null };
    }
    return { applicable: true, url, hostname: parsed.hostname };
  } catch {
    return { applicable: false, url, hostname: null };
  }
}

/**
 * Fetch a reachability endpoint with a timeout.
 * @param {string} url
 * @param {number} [timeoutMs]
 * @returns {Promise<{ ok: boolean, latencyMs: number | null }>}
 */
async function fetchWithTimeout(url, timeoutMs = TIER1.TIMEOUT_MS) {
  const start = performance.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
    });
    const latencyMs = Math.round(performance.now() - start);
    return { ok: response.ok, latencyMs };
  } catch {
    return { ok: false, latencyMs: null };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Fetch a target site with method, status, timeout, and error classification.
 * @param {string} url
 * @param {'HEAD' | 'GET'} method
 * @param {number} [timeoutMs]
 */
async function fetchSiteCheck(url, method, timeoutMs = TIER2.TIMEOUT_MS) {
  const start = performance.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method,
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'follow',
    });
    const latencyMs = Math.round(performance.now() - start);
    return {
      httpStatus: response.status,
      ok: response.ok,
      latencyMs,
      method,
      timedOut: false,
      networkError: false,
    };
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'AbortError';
    const latencyMs = Math.round(performance.now() - start);
    return {
      httpStatus: null,
      ok: false,
      latencyMs: timedOut ? null : latencyMs,
      method,
      timedOut,
      networkError: !timedOut,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Tier 1 — local connectivity baseline.
 * @returns {Promise<{ ok: boolean, endpoint: string | null, latencyMs: number | null }>}
 */
async function checkTier1() {
  if (!navigator.onLine) {
    tier1ConsecutiveFailures += 1;
    return {
      ok: tier1ConsecutiveFailures < 2,
      endpoint: null,
      latencyMs: null,
    };
  }

  const cloudflare = await fetchWithTimeout(TIER1.CLOUDFLARE_URL);
  if (cloudflare.ok) {
    tier1ConsecutiveFailures = 0;
    return {
      ok: true,
      endpoint: 'cloudflare',
      latencyMs: cloudflare.latencyMs,
    };
  }

  const google = await fetchWithTimeout(TIER1.GOOGLE_URL);
  if (google.ok) {
    tier1ConsecutiveFailures = 0;
    return {
      ok: true,
      endpoint: 'google',
      latencyMs: google.latencyMs,
    };
  }

  tier1ConsecutiveFailures += 1;
  return {
    ok: tier1ConsecutiveFailures < 2,
    endpoint: null,
    latencyMs: null,
  };
}

/**
 * @param {{ httpStatus: number | null, ok: boolean, latencyMs: number | null, method: string, timedOut: boolean, networkError: boolean }} probe
 * @returns {{ state: string, tier2: { ok: boolean, httpStatus: number | null, method: string, latencyMs: number | null } }}
 */
function classifyTier2Probe(probe) {
  const tier2 = {
    ok: probe.ok,
    httpStatus: probe.httpStatus,
    method: probe.method,
    latencyMs: probe.latencyMs,
  };

  if (probe.timedOut) {
    return { state: STATE.TIMEOUT, tier2: { ...tier2, ok: false, httpStatus: null, latencyMs: null } };
  }

  if (probe.networkError) {
    return { state: STATE.UNREACHABLE, tier2: { ...tier2, ok: false, httpStatus: null } };
  }

  if (probe.ok) {
    return { state: STATE.ONLINE, tier2 };
  }

  if (probe.httpStatus >= 500) {
    return { state: STATE.SERVER_ERROR, tier2: { ...tier2, ok: false } };
  }

  if (probe.httpStatus >= 400) {
    return { state: STATE.CLIENT_ERROR, tier2: { ...tier2, ok: false } };
  }

  return { state: STATE.CLIENT_ERROR, tier2: { ...tier2, ok: false } };
}

/**
 * Tier 2 — target site health.
 * HEAD first; GET fallback only when HEAD returns 403 or 405.
 *
 * @param {string} url
 * @returns {Promise<{ state: string, tier2: { ok: boolean, httpStatus: number | null, method: string, latencyMs: number | null } }>}
 */
async function checkTier2(url) {
  const head = await fetchSiteCheck(url, 'HEAD');

  if (head.timedOut || head.networkError || head.ok || head.httpStatus >= 500 || (head.httpStatus >= 400 && head.httpStatus !== 403 && head.httpStatus !== 405)) {
    return classifyTier2Probe(head);
  }

  // HEAD returned 403 or 405 — try GET before deciding the site is blocked.
  const get = await fetchSiteCheck(url, 'GET');

  if ((get.httpStatus === 403 || get.httpStatus === 405) && !get.ok) {
    return {
      state: STATE.BLOCKED,
      tier2: {
        ok: false,
        httpStatus: get.httpStatus,
        method: 'GET',
        latencyMs: get.latencyMs,
      },
    };
  }

  return classifyTier2Probe(get);
}

/**
 * Run Tier 1 then Tier 2 for a tab and return the full result object.
 * Persists to session storage and updates the per-tab badge.
 * Skips duplicate in-flight checks for the same tab.
 * @param {number} tabId
 */
async function runCheck(tabId) {
  const existing = inFlightChecks.get(tabId);
  if (existing) {
    return existing;
  }

  const checkPromise = runCheckInternal(tabId).finally(() => {
    inFlightChecks.delete(tabId);
  });

  inFlightChecks.set(tabId, checkPromise);
  return checkPromise;
}

/**
 * @param {number} tabId
 */
async function runCheckInternal(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const { applicable, url, hostname } = parseTabUrl(tab.url);
  const checkedAt = Date.now();
  const tier1 = await checkTier1();

  let result;

  if (!applicable) {
    result = buildResult(STATE.NOT_APPLICABLE, tier1, null, url, hostname, checkedAt);
  } else if (!tier1.ok) {
    result = buildResult(STATE.LOCAL_OFFLINE, tier1, null, url, hostname, checkedAt);
  } else {
    const tier2Result = await checkTier2(url);
    result = buildResult(tier2Result.state, tier1, tier2Result.tier2, url, hostname, checkedAt);
  }

  await setStoredResult(tabId, result);
  await updateBadge(tabId, result);
  return result;
}

async function runActiveTabCheck() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    return null;
  }

  return runCheck(tab.id);
}

/**
 * Phase 9 test matrix — callable from the service worker console:
 *   runPhase9TestMatrix()
 */
async function runPhase9TestMatrix() {
  const fixtures = [
    { label: 'healthy (example.com)', url: 'https://example.com', expected: STATE.ONLINE },
    { label: '5xx (httpbingo.org/status/500)', url: 'https://httpbingo.org/status/500', expected: STATE.SERVER_ERROR },
    { label: '4xx (httpbingo.org/status/404)', url: 'https://httpbingo.org/status/404', expected: STATE.CLIENT_ERROR },
    { label: 'blocked (httpbingo.org/status/405)', url: 'https://httpbingo.org/status/405', expected: STATE.BLOCKED },
    { label: 'unreachable (invalid TLD)', url: 'https://this-domain-does-not-exist-12345.invalid', expected: STATE.UNREACHABLE },
    { label: 'timeout (httpbingo.org/delay/6)', url: 'https://httpbingo.org/delay/6', expected: STATE.TIMEOUT },
    { label: 'not applicable (chrome://)', url: 'chrome://extensions', expected: STATE.NOT_APPLICABLE },
  ];

  console.log('[SiteSense] Running Phase 9 test matrix...');
  const healthyTier1 = { ok: true, endpoint: 'cloudflare', latencyMs: 1 };
  let passed = 0;
  let failed = 0;

  for (const fixture of fixtures) {
    let result;

    if (fixture.expected === STATE.NOT_APPLICABLE) {
      const parsed = parseTabUrl(fixture.url);
      result = buildResult(STATE.NOT_APPLICABLE, healthyTier1, null, parsed.url, parsed.hostname, Date.now());
    } else {
      const tier2Result = await checkTier2(fixture.url);
      result = buildResult(
        tier2Result.state,
        healthyTier1,
        tier2Result.tier2,
        fixture.url,
        new URL(fixture.url).hostname,
        Date.now(),
      );
    }

    const ok = result.state === fixture.expected;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${fixture.label}: expected=${fixture.expected}, got=${result.state}`, result);
    if (ok) {
      passed += 1;
    } else {
      failed += 1;
    }
  }

  console.log(`[SiteSense] Phase 9 matrix: ${passed} passed, ${failed} failed`);
  console.log('[SiteSense] Manual browser checks: see TESTING.md rows 1–11');
}

globalThis.runPhase9TestMatrix = runPhase9TestMatrix;
globalThis.runPhase3FixtureTests = runPhase9TestMatrix;
globalThis.runCheck = runCheck;

// ---------------------------------------------------------------------------
// STORAGE — per-tab session cache
// ---------------------------------------------------------------------------

const STORAGE_PREFIX = 'tab:';

function storageKey(tabId) {
  return `${STORAGE_PREFIX}${tabId}`;
}

/**
 * @param {number} tabId
 * @returns {Promise<object | null>}
 */
async function getStoredResult(tabId) {
  const key = storageKey(tabId);
  const data = await chrome.storage.session.get(key);
  return data[key] ?? null;
}

/**
 * @param {number} tabId
 * @param {object} result
 */
async function setStoredResult(tabId, result) {
  await chrome.storage.session.set({ [storageKey(tabId)]: result });
}

/**
 * @param {number} tabId
 */
async function removeStoredResult(tabId) {
  await chrome.storage.session.remove(storageKey(tabId));
}

// ---------------------------------------------------------------------------
// BADGE — per-tab toolbar indicator
// ---------------------------------------------------------------------------

/**
 * @param {number} tabId
 * @param {{ state: string, badge: string, color: string }} result
 */
async function updateBadge(tabId, result) {
  if (result.state === STATE.NOT_APPLICABLE) {
    await chrome.action.setBadgeText({ text: '', tabId });
    return;
  }

  await chrome.action.setBadgeText({ text: result.badge, tabId });
  await chrome.action.setBadgeBackgroundColor({ color: result.color, tabId });
}

// ---------------------------------------------------------------------------
// TABS — badge repaint on switch, cleanup on close
// ---------------------------------------------------------------------------

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  ensurePolling();

  const stored = await getStoredResult(activeInfo.tabId);
  if (stored) {
    await updateBadge(activeInfo.tabId, stored);
    return;
  }

  try {
    await runCheck(activeInfo.tabId);
  } catch (error) {
    console.warn('[SiteSense] Check failed on tab activation:', error);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.active) {
    return;
  }

  ensurePolling();
  runCheck(tabId).catch((error) => {
    console.warn('[SiteSense] Check failed on tab update:', error);
  });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await removeStoredResult(tabId);
});

// ---------------------------------------------------------------------------
// MESSAGING — popup <-> service worker
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  ensurePolling();

  if (message.type === 'GET_STATE') {
    getStoredResult(message.tabId).then(sendResponse);
    return true;
  }

  if (message.type === 'RUN_CHECK') {
    runCheck(message.tabId)
      .then(sendResponse)
      .catch((error) => {
        console.error('[SiteSense] RUN_CHECK failed:', error);
        sendResponse(null);
      });
    return true;
  }

  return false;
});

// ---------------------------------------------------------------------------
// POLLING — 5s setInterval while the service worker is alive
// ---------------------------------------------------------------------------

const POLL_MS = 5000;

/** @type {ReturnType<typeof setInterval> | null} */
let pollTimer = null;

function ensurePolling() {
  if (pollTimer !== null) {
    return;
  }

  pollTimer = setInterval(() => {
    runActiveTabCheck().catch((error) => {
      console.warn('[SiteSense] Poll failed:', error);
    });
  }, POLL_MS);
}

async function startPolling() {
  ensurePolling();
  await runActiveTabCheck();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
  console.log('SiteSense installed');
  startPolling().catch((error) => {
    console.error('[SiteSense] Failed to start polling:', error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  startPolling().catch((error) => {
    console.error('[SiteSense] Failed to start polling:', error);
  });
});
