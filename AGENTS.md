# AGENTS.md — Working Guide for `trafficity-mods`

This document explains the architecture, strict rules, and workflows for developing mods and the non-invasive mod loader for **Trafficity** (Steam App-ID `5185750`).

Before making changes, read:
- [docs/architecture.md](docs/architecture.md) — Electron fuses, startup flow, bundles, workers, and hooks.
- [docs/game-mechanics.md](docs/game-mechanics.md) — Verified simulation internals (satisfaction, destination selection, traffic, resource chains, save format).
- [docs/mod-ideas.md](docs/mod-ideas.md) — Specs for planned mods (Faster Simulation Speed, Intersection Blueprints).

---

## Core Rules (Non-Negotiable)

1. **NEVER commit any base-game files, extracted bundles, `.asar` archives, or `.sav` files.**
   - This repository must stay 100% publishable as clean, original code.
   - If you extract files from `app.asar` for local inspection, place them in `.cache/` or `extracted/` (both are gitignored).
2. **NEVER modify `resources/app.asar` or `Trafficity.exe` in place.**
   - Mods must be applied **non-invasively** at runtime via:
     - **Mode A (Primary):** Local HTTP Mod Proxy (`Trafficity.exe --url=http://127.0.0.1:<port>`) reading `app.asar` read-only.
     - **Mode B (Optional Steam Play integration):** A minimal `resources/app/` shim (possible because Electron fuse `OnlyLoadAppFromAsar = 0`) that wraps `../app.asar` without touching `app.asar`. Uninstall = delete `resources/app/`.
3. **Never spam the developer's telemetry/Sentry.**
   - Mode A (`--url=...`) automatically sets `isDev: true` in `electron/main.js`, which disables Sentry crash reporting.
   - If implementing Mode B (`resources/app/` shim), explicitly disable error reporting when mods are active.
4. **Patch resiliently across game updates.**
   - Trafficity uses **Parcel** with content-hashed filenames (e.g. `Router.2fbef894.js`, `car-worker.bc2585ab.js`, `happiness-worker.9776af5d.js`) and minified 5-char module IDs (e.g. `r("aZtm6",...)`, `d("bSSEG",...)`).
   - **Do NOT hardcode content hashes or Parcel module IDs** in patches.
   - Instead, match files by prefix (e.g. `/^\/Router\.[a-f0-9]+\.js$/`) and anchor patches on stable exported symbol names / string literals (e.g. `e(t.exports,"setSimSpeed",()=>...)`, `"set sim speed"`, `getOverallHappinessForBuilding`, `placeRoundabout`).
   - Always validate that every patch matched cleanly and log clear warnings if a game update changed an anchor.

---

## Local Game Paths (Windows)

- **Steam Install (default):** `C:\Program Files (x86)\Steam\steamapps\common\Trafficity`
  - Binary: `Trafficity.exe`
  - Archive: `resources\app.asar` (~688 MB; standard Chromium Pickle ASAR header, no compression)
- **Player Saves & Settings:** `%APPDATA%\Trafficity\saves\`
  - Saves are gzip-compressed JSON (`*.sav`, URL-encoded filenames like `My%20City.sav`).
  - Mod data (e.g. saved blueprints, mod configs) should be stored in a dedicated folder such as `%APPDATA%\Trafficity\mods\` (or a user-configured path) so it never collides with vanilla saves.

---

## How to Inspect `app.asar` Locally (Without Extracting 688 MB)

`app.asar` starts with a 16-byte Chromium Pickle header (`uint32`×4, where the 4th `uint32` is the UTF-8 JSON header byte length, and the 2nd `uint32` + 8 is `dataOffset`). You can read individual JS files directly by seeking to `dataOffset + Number(entry.offset)` and reading `entry.size` bytes.

Key files inside `app.asar`:
- `package.json` — Electron/Parcel config & dependencies (React 19, PixiJS 8, Express, steamworks.js).
- `electron/main.js` — Window creation, `--url` / `ELECTRON_START_URL`, Steamworks, DevTools shortcut (`5× Ctrl+Shift+J`).
- `electron/static-server.js` — Serves `dist/`, `src/dev-saves/`, and `/api/player-saves*`, `/api/player-settings`, `/api/autosave-registry`, with COOP/COEP headers (`SharedArrayBuffer` requires these!).
- `dist/index.html` — Contains `<script type="importmap">` mapping module keys to hashed filenames (`/Router.*.js`, `/car-worker.*.js`, `/happiness-worker.*.js`, `/pathfinding-worker.*.js`).
- `dist/Router.<hash>.js` — Main renderer bundle (React UI, PixiJS renderer, main sim loop, building/road placement, save/load).
- `dist/car-worker.<hash>.js` — Car movement, traffic physics, journey lifecycle.
- `dist/pathfinding-worker.<hash>.js` — Dijkstra routing & nearby destination picking.
- `dist/happiness-worker.<hash>.js` — Synthetic access happiness sampling & ambient noise diffusion.

---

## Mod Architecture Guidelines

Each mod lives in `mods/<mod-id>/`:

```text
mods/<mod-id>/
├── mod.json          # Metadata: id, name, version, description, enabled, entrypoints
├── patches.mjs       # Optional on-the-fly text/JS transforms for Router/worker/index.html
├── client.js         # Optional renderer-side script injected into the page
└── api.mjs           # Optional custom HTTP API routes (e.g. /api/mods/<mod-id>/*)
```

### Critical Technical Constraints

1. **Cross-Origin Isolation (`SharedArrayBuffer`)**:
   Trafficity relies heavily on `SharedArrayBuffer` between the renderer and Web Workers (`car-worker`, `pathfinding-worker`, `happiness-worker`). Every HTTP response served by the mod proxy **MUST** include:
   ```http
   Cross-Origin-Opener-Policy: same-origin
   Cross-Origin-Embedder-Policy: require-corp
   Cross-Origin-Resource-Policy: same-origin
   ```
2. **Same-Origin Workers**:
   Workers are loaded via `import.meta.resolve(...)` and `URL.createObjectURL(new Blob(...))` in `Router.js`. Serving transformed worker JS from the same `127.0.0.1:<port>` origin keeps workers working seamlessly.
3. **Accessing `gameState` cleanly**:
   Expose a single minimal global hook (e.g. `window.__trafficityModAPI`) via the loader's tiny `Router.js` hook so individual mods don't each have to hack into minified internals separately.

---

## Development & Testing Workflow

1. Implement/edit loader or mod code in `loader/` or `mods/<mod-id>/`.
2. Run `npm run status` to dry-run all patch anchors against `app.asar` before launching.
3. Run `npm run launch` to boot `Trafficity.exe --url=http://127.0.0.1:<port>`.
4. Press `Ctrl+Shift+J` 5 times rapidly in Trafficity to open Chromium DevTools for console logs, debugging, and live inspection.
5. Verify:
   - Zero console errors on startup and when loading a save (watch out for Parcel TDZ errors when hooking `e(t.exports, ...)` — always use lazy arrow wrappers; see [docs/architecture.md](docs/architecture.md)).
   - Vanilla saves still load and save cleanly (never corrupt save schema; keep mod state separate or backwards-compatible).
   - Launching vanilla Trafficity normally via Steam is completely unaffected.
