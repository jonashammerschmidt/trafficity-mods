# trafficity-mods

A **non-invasive mod loader & mod collection** for **Trafficity** (Steam App-ID `5185750`).

> **Zero base-game files are included or modified.**
> This repository contains only original loader/mod code and documentation. Your Steam installation (`resources/app.asar`) remains completely untouched.

## Why Trafficity Is Cleanly Moddable

Trafficity is an Electron + React + PixiJS desktop app whose Electron binary (`Trafficity.exe`) ships with:

- `EnableEmbeddedAsarIntegrityValidation = 0` (off)
- `OnlyLoadAppFromAsar = 0` (off)
- Native `--url=<http-url>` / `ELECTRON_START_URL` support in `electron/main.js`
- Built-in Chromium DevTools toggle (`Ctrl+Shift+J` pressed 5 times within 1.5 s per press)

This allows two completely non-destructive ways to load mods without ever modifying `resources/app.asar`:

1. **Local Mod Proxy (`--url` mode, recommended for development & zero Steam-folder changes):**
   A lightweight local Node.js HTTP server reads original assets **read-only** from your installed `resources/app.asar`, applies enabled mod patches/injections on the fly in memory, and launches `Trafficity.exe --url=http://127.0.0.1:<port>`.
   - Automatically disables Sentry crash reporting (`isDev: true`), so modded sessions never send error reports to the game's developer.
   - Instant iteration: edit a mod file and reload.
2. **Optional `resources/app/` Shim (for normal Steam "Play" launches):**
   Because `OnlyLoadAppFromAsar` is `0`, Electron checks `resources/app/` before `resources/app.asar`. A tiny bootstrapper in `resources/app/` can wrap `app.asar`'s `static-server.js` with the exact same mod middleware — while leaving `app.asar` 100% untouched. Uninstalling is simply deleting `resources/app/`.

## Repository Structure

```text
trafficity-mods/
├── AGENTS.md               # Guide & rules for AI coding agents working in this repo
├── README.md               # This file
├── package.json            # Scripts & project metadata
├── loader/                 # Non-invasive mod loader & patch pipeline (to be implemented)
├── mods/                   # Self-contained mods (e.g. more-simulation-speeds, blueprints)
└── docs/
    ├── architecture.md     # Electron startup, fuses, bundles, workers & modding hooks
    ├── game-mechanics.md   # Reverse-engineered simulation formulas & rules
    └── mod-ideas.md        # Planned features (faster simulation, intersection blueprints)
```

## Disclaimer

This is an unofficial fan/modding project not affiliated with Onramp Games. No copyrighted game assets or binaries are redistributed in this repository.
