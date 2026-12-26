export const ROUTER_BUNDLE_RE = /^\/Router\.[a-f0-9]+\.js$/;
export const CAR_WORKER_BUNDLE_RE = /^\/car-worker\.[a-f0-9]+\.js$/;
export const PATHFINDING_WORKER_BUNDLE_RE = /^\/pathfinding-worker\.[a-f0-9]+\.js$/;
export const WORKER_COUNT_BUNDLES_RE = /^\/(?:Router|car-worker|pathfinding-worker)\.[a-f0-9]+\.js$/;

/**
 * Creates a safe, TDZ-proof Parcel export hook patch.
 * Always wraps the target identifier in a lazy getter/arrow function so
 * Parcel's hoisted `e(t.exports, "name", () => varName)` never hits TDZ.
 */
export function createExportHook({
  exportName,
  hookPath,
  isClassOrValue = false,
  match = ROUTER_BUNDLE_RE,
  name = `expose-${exportName}`,
}) {
  if (!exportName || !hookPath) {
    throw new Error("createExportHook requires exportName and hookPath");
  }
  const pathParts = String(hookPath).split(".").filter(Boolean);
  if (pathParts.length === 0) {
    throw new Error("createExportHook requires a non-empty hookPath");
  }

  const initSteps = ["window.__trafficityModAPI=window.__trafficityModAPI||{}"];
  let cursor = "window.__trafficityModAPI";
  for (let i = 0; i < pathParts.length - 1; i++) {
    cursor = `${cursor}.${pathParts[i]}`;
    initSteps.push(`${cursor}=${cursor}||{}`);
  }
  const targetExpr = `${cursor}.${pathParts[pathParts.length - 1]}`;
  const binding = isClassOrValue ? "()=>$2" : "(..._a)=>($2)(..._a)";

  return {
    name,
    match,
    transform(code) {
      const escaped = exportName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(e\\(t\\.exports,"${escaped}",\\(\\)\\s*=>\\s*([A-Za-z0-9_$]+)\\))`);
      if (!re.test(code)) {
        return {
          code,
          matched: false,
          reason: `${exportName} export anchor not found`,
        };
      }
      const patched = code.replace(re, `$1,(${initSteps.join(",")},${targetExpr}=${binding})`);
      return { code: patched, matched: true };
    },
  };
}
