import { createExportHook } from "../../loader/patch-utils.mjs";

/**
 * Minimal, resilient Router.js hooks for mods/keybinds:
 * 1. Expose setActiveKeyBindings so held-key bindings (WASD, zoom, snapping)
 *    stay synced with Trafficity's native ticker loop without duplicating discrete keys.
 * 2. Expose resetAreaDeleteInteraction so toggling delete shape/scope cleanly
 *    resets active drag/brush state.
 */
export const patches = [
  createExportHook({
    name: "expose-vanilla-keybindings-setter",
    exportName: "setActiveKeyBindings",
    hookPath: "_setVanillaKeyBindings",
  }),
  createExportHook({
    name: "expose-resetAreaDeleteInteraction",
    exportName: "resetAreaDeleteInteraction",
    hookPath: "_resetAreaDeleteInteraction",
  }),
];
