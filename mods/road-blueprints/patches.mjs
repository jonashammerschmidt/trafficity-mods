import { ROUTER_BUNDLE_RE, createExportHook } from "../../loader/patch-utils.mjs";

const hook = (exportName, hookKey, isClassOrValue = false) =>
  createExportHook({
    exportName,
    hookPath: `_roadBlueprints.${hookKey}`,
    isClassOrValue,
  });

export const patches = [
  hook("LanePoints", "getLanePoints", true),
  hook("confirmDraftConstruction", "confirmDraftConstruction"),
  hook("runRecordedPlayerAction", "runRecordedPlayerAction"),
  hook("evaluateDraftRoadPlacement", "evaluateDraftRoadPlacement"),
  hook("getConstructionActionCost", "getConstructionActionCost"),
  hook("createGraphicsFromConstructionAction", "createGraphicsFromConstructionAction"),
  hook("renderPreviewFromGraphicsUpdateSteps", "renderPreviewFromGraphicsUpdateSteps"),
  hook("clearDraftPreviewGraphics", "clearDraftPreviewGraphics"),
  hook("computeJunctionPathSet", "computeJunctionPathSet"),
  hook("hasUnlimitedMoney", "hasUnlimitedMoney"),
  hook("renderRoadPlacementOverlapHighlights", "renderRoadPlacementOverlapHighlights"),
  hook("clearRoadPlacementOverlapHighlights", "clearRoadPlacementOverlapHighlights"),
  hook("setBuildingConflictHighlightIds", "setBuildingConflictHighlightIds"),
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
