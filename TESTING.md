# SiteSense — Test Plan (Phase 9)

## Automated tests (run locally)

From the repo root:

```bash
node tests/run-tests.mjs
```

This validates state-machine logic, Tier 2 classification, and live HTTP fixtures against `example.com` and `httpbingo.org`.

In the extension **service worker console** (after loading unpacked):

```js
runPhase9TestMatrix()
```

---

## Manual browser checklist

These require Chrome or Edge with the unpacked extension loaded.

| # | Scenario | Steps | Expected |
|---|---|---|---|
| 1 | Healthy site | Visit `https://example.com` | Badge `UP` (green), popup "All good", latency shown |
| 2 | Local offline | DevTools → Network → **Offline**, click "Check again" **twice** | Badge `NO` (gray), "You're offline", Tier 2 skipped |
| 3 | Slow network | DevTools → Network → **Slow 3G**, visit `https://httpbingo.org/delay/6` | Badge `TO` (orange), no hung/checking forever |
| 4 | Server error | Visit `https://httpbingo.org/status/500` | Badge `5XX` (red) |
| 5 | Client error | Visit `https://httpbingo.org/status/404` | Badge `4XX` (amber) |
| 6 | Blocked probe | Visit `https://httpbingo.org/status/405` | Badge `BLK` (amber), **not** `DN` |
| 7 | DNS failure | Visit `https://this-domain-does-not-exist-12345.invalid` | Badge `DN` (red) |
| 8 | Internal page | Open `chrome://extensions` | No badge, popup "Nothing to check here" |
| 9 | Tab switching | Open tabs for example.com (UP) and httpbingo.org/status/404 (4XX), switch between them | Badge updates instantly per tab, no stale state |
| 10 | SW wake / poll | Visit a site, wait 30s+ idle, switch tab or navigate | Badge refreshes after SW wakes (5s poll restarts on tab events) |
| 11 | Popup rapid open/close | Open/close popup 10× quickly on one tab | No console errors, no stuck "Checking…" state |

---

## v1 definition of done

- [ ] `node tests/run-tests.mjs` exits 0
- [ ] Manual rows 1–11 verified in Chrome or Edge
- [ ] `README.md` install steps work for a fresh load
- [ ] Phase 7 (content script) and Phase 8 (Firefox) deferred
