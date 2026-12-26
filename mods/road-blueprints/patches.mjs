const ROUTER_BUNDLE_RE = /^\/Router\.[a-f0-9]+\.js$/;

/**
 * Helper to create a safe, TDZ-proof Parcel export hook patch.
 * Always wraps the target identifier in a lazy getter/arrow function so
 * Parcel's hoisted `e(t.exports, "name", () => varName)` never hits TDZ.
 */
function createExportHook(exportName, hookKey, isClassOrValue = false) {
  return {
    name: `expose-${exportName}`,
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      const re = new RegExp(`(e\\(t\\.exports,"${exportName}",\\(\\)\\s*=>\\s*([A-Za-z0-9_$]+)\\))`);
      if (!re.test(code)) {
        return {
          code,
          matched: false,
          reason: `${exportName} export anchor not found in Router.js`,
        };
      }
      const binding = isClassOrValue
        ? `()=>$2`
        : `(..._a)=>($2)(..._a)`;
      const patched = code.replace(
        re,
        `$1,(window.__trafficityModAPI=window.__trafficityModAPI||{},window.__trafficityModAPI._roadBlueprints=window.__trafficityModAPI._roadBlueprints||{},window.__trafficityModAPI._roadBlueprints.${hookKey}=${binding})`
      );
      return { code: patched, matched: true };
    },
  };
}

export const patches = [
  createExportHook("LanePoints", "getLanePoints", true),
  createExportHook("confirmDraftConstruction", "confirmDraftConstruction"),
  createExportHook("evaluateDraftRoadPlacement", "evaluateDraftRoadPlacement"),
  createExportHook("getConstructionActionCost", "getConstructionActionCost"),
  createExportHook("createGraphicsFromConstructionAction", "createGraphicsFromConstructionAction"),
  createExportHook("renderPreviewFromGraphicsUpdateSteps", "renderPreviewFromGraphicsUpdateSteps"),
  createExportHook("clearDraftPreviewGraphics", "clearDraftPreviewGraphics"),
  createExportHook("computeJunctionPathSet", "computeJunctionPathSet"),
  createExportHook("hasUnlimitedMoney", "hasUnlimitedMoney"),
  createExportHook("renderRoadPlacementOverlapHighlights", "renderRoadPlacementOverlapHighlights"),
  createExportHook("clearRoadPlacementOverlapHighlights", "clearRoadPlacementOverlapHighlights"),
  createExportHook("setBuildingConflictHighlightIds", "setBuildingConflictHighlightIds"),
  {
    name: "guard-updateDraftLanePreview",
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      // Prevent Trafficity's main loop from clearing draft preview graphics every frame
      // while Road Blueprints placement mode is active, and invoke our per-frame tick instead.
      const re = /(\(0,[A-Za-z0-9_$]+\.updateDraftLanePreview\)\(([A-Za-z0-9_$]+\(\))\))/;
      if (!re.test(code)) {
        return {
          code,
          matched: false,
          reason: "updateDraftLanePreview main-loop call site not found in Router.js",
        };
      }
      const patched = code.replace(
        re,
        "(window.__trafficityModAPI&&window.__trafficityModAPI._roadBlueprintsActive?(window.__trafficityModAPI._roadBlueprintsTick&&window.__trafficityModAPI._roadBlueprintsTick($2)):$1)"
      );
      return { code: patched, matched: true };
    },
  },
];
