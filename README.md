# trafficity-mods

A non-invasive, zero-dependency mod loader and mod collection for **Trafficity** (Steam App ID `5185750`).

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Platform: Windows](https://img.shields.io/badge/platform-Windows-lightgrey)

> **Safe by design:** No base-game files are bundled, `resources/app.asar` is never modified, and Sentry crash reporting is automatically disabled while modded.

## Included Mods

| Mod | Description |
| :--- | :--- |
| **Extended Keybinds & Presets** (`keybinds`) | Adds shortcuts for all roads, tools, and options with *Trafficity+*, *Reimagined*, and *Custom* presets. |
| **More Simulation Speeds** (`more-simulation-speeds`) | Adds 4x, 8x, and 16x simulation speeds with physics-safe sub-stepping, a frame-budget guard, UI buttons, and hotkeys (`3`/`4`/`5` in the default *Trafficity+* preset). |
| **Road Blueprints** (`road-blueprints`) | Save and place custom road & highway interchange layouts locally (roads and elevations only — no roundabouts, traffic lights, or buildings), with live preview, rotation (`R`/`Q`/`E`), collision/cost checks, and hotkey (`B`). |

## Quick Start

Requires **Trafficity** (Steam) and **Node.js 18+** (no `npm install` needed).

### Run Modded (Recommended)

```bash
git clone https://github.com/jonashammerschmidt/trafficity-mods.git
cd trafficity-mods
npm run launch
```

Starts a local HTTP mod proxy on `127.0.0.1` that reads `resources/app.asar` read-only, applies enabled mod patches in memory, and launches `Trafficity.exe --url=...`.

### Steam "Play" Button Integration (Optional)

```bash
npm run install-shim
```

Creates a minimal `resources/app/` shim and renames `resources/app.asar` to `app.original.asar` (unmodified) so Steam's **Play** button starts the mod proxy in-process. Pass `--vanilla` in Steam's Launch Options to run unmodded, re-run `npm run install-shim` after a game update, or run `npm run uninstall-shim` to restore vanilla.

## Commands

| Command | Description |
| :--- | :--- |
| `npm run launch` | Start the local mod proxy and launch Trafficity |
| `npm run serve` | Start only the mod proxy (for development) |
| `npm run status` | Check installation/shim status and dry-run all mod patches against `app.asar` |
| `npm run install-shim` | Install the `resources/app/` Steam shim |
| `npm run uninstall-shim` | Remove the Steam shim and restore `resources/app.asar` |

## Creating a Mod & Documentation

Mods live in `mods/<mod-id>/` with a `mod.json` manifest and optional `patches.mjs`, `client.js`, and `api.mjs` files.

- [AGENTS.md](AGENTS.md) — Modding guidelines and patch conventions
- [docs/architecture.md](docs/architecture.md) — Electron fuses, bundles, workers, and hooks
- [docs/game-mechanics.md](docs/game-mechanics.md) — Verified simulation internals

## License & Disclaimer

Distributed under the [MIT License](LICENSE). This is an unofficial community project not affiliated with Onramp Games; no copyrighted game assets or binaries are redistributed.
