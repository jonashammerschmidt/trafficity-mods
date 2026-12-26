# Mod Loader

Zero-dependency Node.js mod loader for Trafficity.

## Components

- `asar-reader.mjs` — Minimal read-only ASAR parser (reads header JSON once, validates header bounds, and streams requested file slices directly from `resources/app.asar` without extracting 688 MB to disk).
- `proxy-server.mjs` — Local HTTP server (`127.0.0.1:<port>`) with COOP/COEP/CORP headers (`SharedArrayBuffer`), origin checks on mutating API calls, in-memory caching for patched bundles, vanilla save/settings/autosave proxying, `/__loader/runtime.js`, `/__mods/<modId>/*` ES module serving, and `/api/mods/*` + `/api/mod-settings/*` routing.
- `mod-manager.mjs` — Discovers mods, validates manifest paths, isolates per-mod load failures, applies core + mod patches, and handles loader/settings APIs.
- `client-runtime.js` — Shared browser runtime (`window.__trafficityModAPI`) providing game/app hooks, settings UI helpers, `isEditableTarget`, and a cross-mod service registry (`registerService` / `onService`).
- `http-utils.mjs` — Shared JSON request/response helpers, strict ID & path containment checks, atomic serialized file writes, and mutating-request origin validation.
- `patch-utils.mjs` — Shared bundle regex matchers and TDZ-safe Parcel export hooks (`createExportHook`).
- `shim.mjs` — Optional minimal `resources/app/` wrapper for one-click Steam launches (never modifies `app.asar` bytes).
- `cli.mjs` — CLI entrypoint (`launch`, `serve`, `status` with syntax verification, `install-shim`, `uninstall-shim`).
