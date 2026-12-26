const ROUTER_BUNDLE_RE = /^\/Router\.[a-f0-9]+\.js$/;

/**
 * Minimal, resilient Router.js hooks for mods/keybinds:
 * 1. Expose setActiveKeyBindings so held-key bindings (WASD, zoom, snapping)
 *    stay synced with Trafficity's native ticker loop without duplicating discrete keys.
 * 2. Expose resetAreaDeleteInteraction so toggling delete shape/scope cleanly
 *    resets active drag/brush state.
 */
export const patches = [
  {
    name: "expose-vanilla-keybindings-setter",
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      const re = /(e\(t\.exports,"setActiveKeyBindings",\(\)=>([A-Za-z0-9_$]+)\))/;
      if (!re.test(code)) {
        return { code, matched: false, reason: "setActiveKeyBindings export anchor not found" };
      }
      const patched = code.replace(
        re,
        '$1,(window.__trafficityModAPI=window.__trafficityModAPI||{},window.__trafficityModAPI._setVanillaKeyBindings=(..._a)=>($2)(..._a))'
      );
      return { code: patched, matched: true };
    },
  },
  {
    name: "expose-resetAreaDeleteInteraction",
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      const re = /(e\(t\.exports,"resetAreaDeleteInteraction",\(\)=>([A-Za-z0-9_$]+)\))/;
      if (!re.test(code)) {
        return { code, matched: false, reason: "resetAreaDeleteInteraction export anchor not found" };
      }
      const patched = code.replace(
        re,
        '$1,(window.__trafficityModAPI=window.__trafficityModAPI||{},window.__trafficityModAPI._resetAreaDeleteInteraction=(..._a)=>($2)(..._a))'
      );
      return { code: patched, matched: true };
    },
  },
];
