/** Mirror of check logic from src/background.js for automated tests (no chrome APIs). */

export const STATE = Object.freeze({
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

export const STATE_META = Object.freeze({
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

export const TIER1 = {
  CLOUDFLARE_URL: 'https://1.1.1.1/cdn-cgi/trace',
  GOOGLE_URL: 'https://www.gstatic.com/generate_204',
  TIMEOUT_MS: 5000,
};

export const TIER2 = {
  TIMEOUT_MS: 5000,
};

export function parseTabUrl(url) {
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

export function buildResult(state, tier1, tier2, url, hostname, checkedAt) {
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

export async function fetchWithTimeout(url, timeoutMs = TIER1.TIMEOUT_MS) {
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

export async function fetchSiteCheck(url, method, timeoutMs = TIER2.TIMEOUT_MS) {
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

export function classifyTier2Probe(probe) {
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

export async function checkTier2(url) {
  const head = await fetchSiteCheck(url, 'HEAD');

  if (
    head.timedOut
    || head.networkError
    || head.ok
    || head.httpStatus >= 500
    || (head.httpStatus >= 400 && head.httpStatus !== 403 && head.httpStatus !== 405)
  ) {
    return classifyTier2Probe(head);
  }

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

export function createTier1Checker(initialOnline = true) {
  let consecutiveFailures = 0;

  return async function checkTier1() {
    if (!initialOnline) {
      consecutiveFailures += 1;
      return {
        ok: consecutiveFailures < 2,
        endpoint: null,
        latencyMs: null,
      };
    }

    const cloudflare = await fetchWithTimeout(TIER1.CLOUDFLARE_URL);
    if (cloudflare.ok) {
      consecutiveFailures = 0;
      return { ok: true, endpoint: 'cloudflare', latencyMs: cloudflare.latencyMs };
    }

    const google = await fetchWithTimeout(TIER1.GOOGLE_URL);
    if (google.ok) {
      consecutiveFailures = 0;
      return { ok: true, endpoint: 'google', latencyMs: google.latencyMs };
    }

    consecutiveFailures += 1;
    return {
      ok: consecutiveFailures < 2,
      endpoint: null,
      latencyMs: null,
    };
  };
}

export async function runCheckForUrl(url, checkTier1) {
  const { applicable, url: parsedUrl, hostname } = parseTabUrl(url);
  const checkedAt = Date.now();
  const tier1 = await checkTier1();

  if (!applicable) {
    return buildResult(STATE.NOT_APPLICABLE, tier1, null, parsedUrl, hostname, checkedAt);
  }

  if (!tier1.ok) {
    return buildResult(STATE.LOCAL_OFFLINE, tier1, null, parsedUrl, hostname, checkedAt);
  }

  const tier2Result = await checkTier2(parsedUrl);
  return buildResult(tier2Result.state, tier1, tier2Result.tier2, parsedUrl, hostname, checkedAt);
}
