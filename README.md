# SiteSense Status Monitor

Internal browser extension for AIDO engineers. Answers one question at a glance: **if this site looks broken, is it my connection or their server?**

## Install (Chrome / Edge)

1. Clone or download this repository.
2. Open the extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked**.
5. Select the `src/` folder inside this repository (the folder that contains `manifest.json`).

The SiteSense icon should appear in your toolbar. Click it to open the popup.

## Verify installation

1. On the extensions page, confirm SiteSense shows no errors.
2. Open the service worker console (click **Service worker** under SiteSense) and confirm you see: `SiteSense installed`.
3. Click the toolbar icon — the popup should open with the SiteSense heading.

## Updating

Unpacked extensions do not auto-update. To pick up a new version:

1. Pull the latest code.
2. Go to `chrome://extensions` (or `edge://extensions`).
3. Click the **Reload** button on the SiteSense card.

## Browser support

- **Chrome** and **Edge** (Manifest V3) — primary targets for v1.
- Firefox is not supported in v1.

## Project structure

```
src/
├── manifest.json      # Extension manifest
├── background.js      # Service worker (checks, state, badge)
├── popup/             # Popup UI
└── icons/             # Toolbar icons
```

See [`sitesense-plan.md`](sitesense-plan.md) for the full build plan and architecture.

## Testing

```bash
node tests/run-tests.mjs
```

Manual browser checklist: [`TESTING.md`](TESTING.md)

In the service worker console after loading unpacked:

```js
runPhase9TestMatrix()
```
