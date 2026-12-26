# Mod Loader Design Spec

This folder will hold the zero-dependency Node.js mod loader for Trafficity.

## Planned Components

- `asar-reader.mjs` — Minimal read-only ASAR parser (reads header JSON once, streams any requested file slice directly from `resources/app.asar` without extracting 688 MB to disk).
- `proxy-server.mjs` — Local HTTP server (`127.0.0.1:<port>`) with required COOP/COEP headers (`SharedArrayBuffer`), proxying `/api/player-saves*`, `/api/player-settings`, `/api/autosave-registry`, serving `dist/*` from `app.asar`, applying enabled `mods/*/patches.mjs` on the fly, serving `mods/*/client.js`, and mounting `mods/*/api.mjs`.
- `cli.mjs` — Entrypoint for:
  - `npm run launch` — Starts `proxy-server.mjs` and spawns `Trafficity.exe --url=http://127.0.0.1:<port>`.
  - `npm run install-shim` / `npm run uninstall-shim` — Optional minimal `resources/app/` wrapper for one-click Steam launches (never modifies `app.asar`).
