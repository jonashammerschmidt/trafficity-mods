# trafficity-mods

A non-invasive, zero-dependency mod loader and mod collection for **Trafficity** (Steam App ID `5185750`).

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Platform: Windows](https://img.shields.io/badge/platform-Windows-lightgrey)

> **Safe by design:** Zero base-game files are included or modified. Your game archive (`resources/app.asar`) is never modified, and Sentry crash reporting is automatically disabled while modded.

---

## Included Mods

| Mod | Description |
| :--- | :--- |
| **More Simulation Speeds** (`more-simulation-speeds`) | Adds 4x, 8x, and 16x simulation speeds with physics-safe sub-stepping, a frame-budget guard, UI buttons, and hotkeys (`3`/`4`/`5`). |
| **Extended Keybinds & Presets** (`keybinds`) | Adds shortcuts for all roads, tools, and options with *Trafficity+*, *Reimagined*, and *Custom* presets. |
| **Road Blueprints** (`road-blueprints`) | Save and place custom road & highway interchange layouts locally (roads and elevations only — no roundabouts, traffic lights, or buildings), with live preview, rotation (`R`/`Q`/`E`), collision/cost checks, and hotkey (`B`). |

---

## Quick Start

### Prerequisites

- **Trafficity** installed via Steam
- **Node.js 18+** (no `npm install` needed — zero external dependencies)

### Run Modded (Recommended)

```bash
git clone https://github.com/jonashammerschmidt/trafficity-mods.git
cd trafficity-mods
npm run launch
```

This starts a local mod proxy that reads `resources/app.asar` read-only, applies enabled mods in memory, and launches `Trafficity.exe`.

### Steam "Play" Button Integration (Optional)

If you want to launch modded directly through Steam:

```bash
npm run install-shim
```

This creates a minimal `resources/app/` shim and renames `app.asar` to `app.original.asar` without modifying its contents. You can pass `--vanilla` in Steam's Launch Options to temporarily run unmodded, or re-run `npm run install-shim` after a Steam game update.

To revert back to vanilla at any time:

```bash
npm run uninstall-shim
```

---

## Commands

| Command | Description |
| :--- | :--- |
| `npm run launch` | Start the local mod proxy and launch Trafficity |
| `npm run serve` | Start only the mod proxy (useful for development) |
| `npm run status` | Dry-run all mod patches against your installed `app.asar` |
| `npm run install-shim` | Install the non-invasive `resources/app/` Steam shim |
| `npm run uninstall-shim` | Remove the Steam shim |

---

## How It Works

Instead of patching `resources/app.asar`, the loader intercepts game assets on the fly at runtime via either:

1. **Local Mod Proxy (`--url` mode):** Serves original assets read-only from `app.asar` over `127.0.0.1` and applies mod patches in memory.
2. **Optional `resources/app/` Shim:** Renames `app.asar` to `app.original.asar` (unmodified) and runs the local mod proxy in-process so Steam's Play button boots modded directly.

For technical details on Electron fuses, bundles, workers, and hooks, see [docs/architecture.md](docs/architecture.md) and [docs/game-mechanics.md](docs/game-mechanics.md).

---

## Creating a Mod

Mods live in `mods/<mod-id>/` and consist of a `mod.json` manifest plus optional `patches.mjs`, `client.js`, and `api.mjs` files. See [AGENTS.md](AGENTS.md) and [docs/architecture.md](docs/architecture.md) for the modding guidelines and patch conventions.

---

## License

Distributed under the [MIT License](LICENSE).

## Disclaimer

This is an unofficial community project and is not affiliated with Onramp Games. No copyrighted game assets or binaries are redistributed in this repository.
