import {
  STATE,
  STATE_META,
  classifyTier2Probe,
  parseTabUrl,
  checkTier2,
  runCheckForUrl,
  createTier1Checker,
} from './check-logic.mjs';

const FIXTURES = {
  healthy: 'https://example.com',
  serverError: 'https://httpbingo.org/status/500',
  clientError: 'https://httpbingo.org/status/404',
  blocked: 'https://httpbingo.org/status/405',
  unreachable: 'https://this-domain-does-not-exist-12345.invalid',
  timeout: 'https://httpbingo.org/delay/6',
  internal: 'chrome://extensions',
};

let passed = 0;
let failed = 0;

function assert(condition, label, detail = '') {
  if (condition) {
    console.log(`PASS ${label}`);
    passed += 1;
    return;
  }
  console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  failed += 1;
}

function testUnitClassification() {
  console.log('\n== Unit: classifyTier2Probe ==');

  assert(
    classifyTier2Probe({ ok: true, httpStatus: 200, latencyMs: 10, method: 'HEAD', timedOut: false, networkError: false }).state === STATE.ONLINE,
    '2xx → ONLINE',
  );
  assert(
    classifyTier2Probe({ ok: false, httpStatus: 404, latencyMs: 10, method: 'HEAD', timedOut: false, networkError: false }).state === STATE.CLIENT_ERROR,
    '404 → CLIENT_ERROR',
  );
  assert(
    classifyTier2Probe({ ok: false, httpStatus: 500, latencyMs: 10, method: 'HEAD', timedOut: false, networkError: false }).state === STATE.SERVER_ERROR,
    '500 → SERVER_ERROR',
  );
  assert(
    classifyTier2Probe({ ok: false, httpStatus: null, latencyMs: null, method: 'HEAD', timedOut: true, networkError: false }).state === STATE.TIMEOUT,
    'abort → TIMEOUT',
  );
  assert(
    classifyTier2Probe({ ok: false, httpStatus: null, latencyMs: 5, method: 'HEAD', timedOut: false, networkError: true }).state === STATE.UNREACHABLE,
    'network error → UNREACHABLE',
  );
}

function testUnitParseTabUrl() {
  console.log('\n== Unit: parseTabUrl ==');

  assert(parseTabUrl('https://example.com').applicable === true, 'https URL applicable');
  assert(parseTabUrl('chrome://extensions').applicable === false, 'chrome:// not applicable');
  assert(parseTabUrl('file:///tmp/x').applicable === false, 'file:// not applicable');
  assert(parseTabUrl(undefined).applicable === false, 'missing URL not applicable');
}

function testUnitStateMeta() {
  console.log('\n== Unit: STATE_META badges ==');

  assert(STATE_META[STATE.ONLINE].badge === 'UP', 'ONLINE badge UP');
  assert(STATE_META[STATE.LOCAL_OFFLINE].badge === 'NO', 'LOCAL_OFFLINE badge NO');
  assert(STATE_META[STATE.BLOCKED].badge === 'BLK', 'BLOCKED badge BLK');
  assert(STATE_META[STATE.NOT_APPLICABLE].badge === '', 'NOT_APPLICABLE empty badge');
}

function testUnitLocalOfflineSkipsTier2() {
  console.log('\n== Unit: LOCAL_OFFLINE skips Tier 2 ==');

  const offlineTier1 = async () => ({ ok: false, endpoint: null, latencyMs: null });
  return runCheckForUrl(FIXTURES.healthy, offlineTier1).then((result) => {
    assert(result.state === STATE.LOCAL_OFFLINE, 'LOCAL_OFFLINE when tier1 fails');
    assert(result.tier2 === null, 'Tier 2 skipped when offline');
    assert(result.badge === 'NO', 'LOCAL_OFFLINE gray NO badge');
  });
}

function testUnitInFlightDedup() {
  console.log('\n== Unit: in-flight dedup pattern ==');

  const inFlight = new Map();
  let runs = 0;

  async function runOnce() {
    const existing = inFlight.get(1);
    if (existing) {
      return existing;
    }

    const promise = (async () => {
      runs += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return 'done';
    })().finally(() => inFlight.delete(1));

    inFlight.set(1, promise);
    return promise;
  }

  return Promise.all([runOnce(), runOnce(), runOnce(), runOnce(), runOnce()]).then((results) => {
    assert(runs === 1, 'parallel calls share one in-flight check');
    assert(results.every((value) => value === 'done'), 'all callers receive same result');
  });
}

async function testIntegrationTier2(label, url, expectedState) {
  const result = await checkTier2(url);
  assert(
    result.state === expectedState,
    label,
    `expected ${expectedState}, got ${result.state}`,
  );
}

async function testIntegrationMatrix() {
  console.log('\n== Integration: Tier 2 live URLs ==');

  await testIntegrationTier2('healthy site → ONLINE', FIXTURES.healthy, STATE.ONLINE);
  await testIntegrationTier2('5xx → SERVER_ERROR', FIXTURES.serverError, STATE.SERVER_ERROR);
  await testIntegrationTier2('4xx → CLIENT_ERROR', FIXTURES.clientError, STATE.CLIENT_ERROR);
  await testIntegrationTier2('405 HEAD+GET → BLOCKED (not DN)', FIXTURES.blocked, STATE.BLOCKED);
  await testIntegrationTier2('invalid TLD → UNREACHABLE', FIXTURES.unreachable, STATE.UNREACHABLE);
  await testIntegrationTier2('slow response → TIMEOUT', FIXTURES.timeout, STATE.TIMEOUT);
}

async function testIntegrationFullCheck() {
  console.log('\n== Integration: full runCheckForUrl ==');

  const checkTier1 = createTier1Checker(true);
  const healthy = await runCheckForUrl(FIXTURES.healthy, checkTier1);
  assert(healthy.state === STATE.ONLINE, 'full check healthy → ONLINE');
  assert(typeof healthy.tier1.latencyMs === 'number', 'healthy check shows tier1 latency');
  assert(typeof healthy.tier2?.latencyMs === 'number', 'healthy check shows tier2 latency');

  const internal = await runCheckForUrl(FIXTURES.internal, checkTier1);
  assert(internal.state === STATE.NOT_APPLICABLE, 'chrome:// → NOT_APPLICABLE');
  assert(internal.badge === '', 'NOT_APPLICABLE has no badge text');
}

async function main() {
  console.log('SiteSense Phase 9 automated test matrix\n');

  testUnitClassification();
  testUnitParseTabUrl();
  testUnitStateMeta();
  await testUnitLocalOfflineSkipsTier2();
  await testUnitInFlightDedup();
  await testIntegrationMatrix();
  await testIntegrationFullCheck();

  console.log(`\nResults: ${passed} passed, ${failed} failed`);

  if (failed > 0) {
    process.exit(1);
  }

  console.log('\nManual browser checks still required — see TESTING.md');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
