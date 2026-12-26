# AGENTS.md

Zero-dependency Node.js (>=18) non-invasive mod loader and mods for **Trafficity** (Steam App-ID `5185750`, Windows).

## Commands
- `npm test` — Offline unit & integration tests (`node --test test/*.test.mjs`).
- `npm run status` — Dry-run all patch anchors and JS syntax checks against `app.asar`.
- `npm run launch` — Start local mod proxy and launch `Trafficity.exe --url=...` (`5× Ctrl+Shift+J` opens DevTools).

## Hard Boundaries
- **Zero third-party dependencies:** Use Node built-ins only; do not add npm packages.
- **No base-game assets in git:** Never commit extracted bundles, `.asar`, or `.sav` files. Put local extractions only in `.cache/` or `extracted/`.
- **Non-invasive only:** Never modify `resources/app.asar` or `Trafficity.exe` in place.
- **No Sentry telemetry:** Always launch modded via `--url` or `ELECTRON_START_URL` (sets `isDev: true` in `electron/main.js`).
- **Preserve vanilla saves:** Never alter vanilla save schemas; keep mod data under `%APPDATA%\Trafficity\mods\`.
- **Cross-Origin Isolation:** Every proxy HTTP response must keep `COOP`/`COEP`/`CORP` headers (`SharedArrayBuffer` requirement).

## Non-Obvious Conventions
- **Resilient Parcel patches:** Never hardcode content hashes or 5-char module IDs. Match bundles via `loader/patch-utils.mjs` and hook exports with `createExportHook(...)` (lazy wrappers avoid Parcel TDZ `ReferenceError`).
- **Safe APIs & persistence:** Use `loader/http-utils.mjs` (`sendJson`, `readJsonBody`, `safeDecodeURIComponent`, `isSafeId`, `resolveContainedPath`, `writeFileAtomic`) in mod API handlers. Mutating `/api/*` requests are restricted to same-origin localhost/127.0.0.1.
- **Cross-mod coordination:** Use `window.__trafficityModAPI` (`registerService`/`onService`, `isEditableTarget`, `settings`) instead of ad-hoc private fields or load-order assumptions.
- **Testable client mods:** The proxy serves sibling `.js`/`.mjs` files under `/__mods/<mod-id>/*`. Keep pure geometry/input/state logic in DOM-free modules so it is directly testable with `npm test`.

## Definition of Done
- `npm test` passes (add/update tests for loader, API, or pure mod logic changes).
- `npm run status` passes (all patch anchors match and every patched JS bundle passes syntax verification).

## Deep Dives (Read When Relevant)
- [docs/architecture.md](docs/architecture.md) — Electron fuses, ASAR layout, bundles, workers, and verified modding pitfalls.
- [docs/game-mechanics.md](docs/game-mechanics.md) — Verified simulation internals, satisfaction, routing, and save format.
- [loader/README.md](loader/README.md) — Loader component overview.
