# Trafficity Technical Architecture (Reverse-Engineered)

Verified against **Trafficity 1.0** (Steam App-ID `5185750`, Build ID `27507912`, `07f3ce4a8f`).

## 1. Runtime & Electron Configuration

- **Engine:** Electron + React 19 + PixiJS 8.9.1 + Web Workers (`SharedArrayBuffer`), bundled with Parcel.
- **Electron Fuses** (verified in `Trafficity.exe`, sentinel `dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX`, v1, `101100011`):
  - `RunAsNode` (`0`): `1` (enabled)
  - `EnableCookieEncryption` (`1`): `0`
  - `EnableNodeOptionsEnvironmentVariable` (`2`): `1` (enabled)
  - `EnableNodeCliInspectArguments` (`3`): `1` (enabled)
  - **`EnableEmbeddedAsarIntegrityValidation` (`4`): `0` (DISABLED)**
  - **`OnlyLoadAppFromAsar` (`5`): `0` (DISABLED)**
  - `LoadBrowserProcessSpecificV8Snapshot` (`6`): `0`
  - `GrantFileProtocolExtraPrivileges` (`7`): `1`
- **Built-in DevTools Hotkey:** Press `Ctrl+Shift+J` **5 times** (each within 1500 ms, no auto-repeat) to toggle Chromium DevTools (`electron/main.js`).

## 2. Startup & Server Flow

In `electron/main.js`:
```js
const devUrl = getDevUrl(); // reads --url=<URL> or process.env.ELECTRON_START_URL
if (devUrl) {
    await createWindow(devUrl);
} else {
    const rootDir = app.getAppPath();
    prodServer = await startStaticServer(rootDir);
    await createWindow(prodServer.url);
}
```

When launched with `--url=http://127.0.0.1:<port>`:
- `electron/main.js` skips starting its internal static server and loads the provided URL directly in `BrowserWindow` (with `preload.js` still attached, so `window.trafficityDesktop` and Steam achievements still work!).
- `startCrashReporting({ isDev: getDevUrl() !== null, ... })` automatically disables Sentry crash reporting.
- Single-instance lock is bypassed so a modded dev instance can run cleanly.

In `electron/static-server.js`, the local server handles:
- `GET /api/dev-saves` — lists `src/dev-saves/*.json`
- `GET/PUT /api/player-settings` — `%APPDATA%\Trafficity\saves\settings.json`
- `GET/PUT /api/autosave-registry` — `%APPDATA%\Trafficity\saves\autosaves.json`
- `GET/PUT/DELETE /api/player-saves` & `/api/player-saves/<name>` — `%APPDATA%\Trafficity\saves\*.sav` / `*.meta` / `*.png`
- `GET /dev-saves/*` — serves built-in dev saves
- Static files from `dist/` (fallback to `dist/index.html`)
- **Required headers on ALL responses** (for `SharedArrayBuffer`):
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp`
  - `Cross-Origin-Resource-Policy: same-origin`

## 3. Frontend & Worker Bundles

**Local paths (Windows):** Default Steam install is `C:\Program Files (x86)\Steam\steamapps\common\Trafficity` (`resources\app.asar`, ~688 MB uncompressed). `app.asar` starts with a 16-byte Chromium Pickle header (`uint32`×4: 2nd `uint32` + 8 = `dataOffset`, 4th `uint32` = header JSON byte length); `loader/asar-reader.mjs` reads slices directly without extracting.

`dist/index.html` defines a `<script type="importmap">` mapping Parcel IDs to hashed files:
- `dist/transit-city-game.<hash>.js` (~442 KB) — Entry point.
- `dist/Router.<hash>.js` (~3.65 MB) — Main React UI, PixiJS rendering, road/building tools, save/load, main loop, `setSimSpeed`.
  - Parcel module wrapper in `Router.js`: `r("<5-char-id>", function(t, n) { ... })`
- `dist/car-worker.<hash>.js` (~1.56 MB) — Car simulation, traffic movement, lane switching, journey lifecycle.
- `dist/pathfinding-worker.<hash>.js` (~1.56 MB) — Dijkstra routing (`fastPlanJourney`) and nearby destination picking (`fastPickDestinationNearbyWithIncomingVisitorCapacityFromStartNodes`).
- `dist/happiness-worker.<hash>.js` (~1.57 MB) — Synthetic access happiness sampling (`computeNearbyAccessHappinessSuggestion`, `computeAcrossMapAccessHappinessSuggestion`) and ambient noise diffusion.
  - Parcel module wrapper in worker bundles: `d("<5-char-id>", function(t, n) { ... })`

## 4. Key Modding Hooks Already Identified

### Simulation Speed (`simSpeed`)
- Stored on `gameState.simSpeed` (default `1`).
- Vanilla UI only exposes Pause (`saveState.pauseStateBuffer[0] = 1`), Normal (`simSpeed = 1`), and Fast (`simSpeed = 2`).
- `setSimSpeed(gameState, n)` updates `gameState.simSpeed` and posts `{ type: "set sim speed", simSpeed: n }` to all `gameState.happinessWorkers`.
- Main tick delta helper caps single-step delta at `1000 / 30` ms (`33.33 ms`) — to go faster than 2× safely without breaking car physics/locks, run multiple fixed-step simulation ticks per animation frame (sub-stepping) rather than inflating `dt`.

### Road & Intersection Structures (for Blueprints)
- World road data in `saveState`:
  - `laneSections` (map of `laneSectionId -> { points, continuesFrom, continuesTo, leftGluedLaneSectionId, rightGluedLaneSectionId, oppositeDirectionGluedLaneSectionId, junctionIdAtEnd, intersectionIdAtEnd, junctionIdsOnLeft, junctionIdsOnRight, ... }`)
  - `junctions` (map of `junctionId -> { direction, leftTargetLanePoint, rightTargetLanePoint, crossablePathSet, ... }`)
  - `intersections` (map of `intersectionId -> { roadEnds, phaseIds, phases, ... }`)
  - `roundabouts`
- Reference implementations already in `Router.js`:
  - `placeRoundabout` — multi-segment road prefab placement + preview.
  - Rectangle area-delete tool — selecting road/building elements within a bounding box.
  - `batchWorkerWorldSync` — syncing world deltas (`laneSections`, `junctions`, `intersections`) to all workers atomically.

## 5. Verified Modding Notes & Pitfalls

- **Parcel Export Temporal Dead Zone (TDZ):**
  Parcel emits `e(t.exports, "fnName", () => l); let ..., l = ...;`. Never reference `l` eagerly at the `e(t.exports, ...)` line or `Router.js` will throw `ReferenceError: Cannot access 'l' before initialization` (blank screen). Always wrap captured exports in a lazy arrow function: `(...a) => (l)(...a)`.
- **Exposing `gameState` & PixiJS `app`:**
  `attachVideoRecorderHost(r)` in `Router.js` receives `{ getGameState, getApp }` on world load and is a stable anchor for binding `window.__trafficityModAPI`.
- **Reusing `player-saves/store.js` without copying base-game code:**
  `player-saves/store.js` inside `app.asar` depends only on Node built-ins (`node:*`). Load it read-only in-memory via `vm.runInThisContext` with a CommonJS wrapper (not `vm.runInNewContext`, which causes cross-realm `Buffer`/`Array` issues).
- **`GameMultiButton` in `.top-right-pause-control` (34 px height):**
  `.game-button-icon-square` always occupies `34×34 px` for `option.icon`. Passing `option.label` without `icon` pushes text below the 34 px container so the button appears empty; use `{ icon: "..." }` for compact top-bar buttons.
- **Worker Counts & Sub-Stepping Performance:**
  - `CAR_WORKER_COUNT` (`3`), `PATHFINDING_WORKER_COUNT` (`2`), and `HAPPINESS_WORKER_COUNT` (`2`) live in a shared constant module across `Router`, `car-worker`, and `pathfinding-worker`. All spawning, partitioning, `MessageChannel` port-binding, and `pendingWorkers` barriers read them dynamically, so scaling `CAR_WORKER_COUNT` up to `min(8, hardwareConcurrency - 2)` is safe.
  - The main simulation tick (`n7`) includes a ~21 KB mouse-hover/cursor/road-preview block plus `carRenderSnapshot.capture` and `syncCarGraphicsFromMetadata`. Skipping these on intermediate `ticker-early-tick` sub-steps keeps main-thread sub-step time under ~1 ms.
  - `car-worker` computes `promotionPassesPerTick` dynamically from `dt` (`Math.ceil(dtMs * MAXIMUM_POSSIBLE_CAR_MAX_SPEED / (1000 * LANE_POINT_SPACING))`) but clamps it to `2` for vanilla `2×` (`33.33 ms`). Raising that clamp (e.g. to `6`) is required for larger `dt` steps (`50 ms` / `83.33 ms`).
