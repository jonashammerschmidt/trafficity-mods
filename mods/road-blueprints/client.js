(() => {
  const MOD_ID = "road-blueprints";
  const API_BASE = `/api/mods/${MOD_ID}`;
  const DEG_TO_RAD = Math.PI / 180;

  const api = (window.__trafficityModAPI = window.__trafficityModAPI || {});

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const state = {
    trayOpen: false,
    mode: "idle", // "idle" | "selecting" | "naming" | "placing"
    blueprints: [],
    loadingList: false,
    errorMessage: "",
    statusMessage: "",

    // Inline rename state
    renamingId: null,

    // Selection marquee state
    dragStartScreen: null,
    dragCurrentScreen: null,
    pendingCapture: null,

    // Placement state
    activeBlueprint: null,
    activeBlueprintCost: 0,
    rotationDeg: 0,
    mouseScreen: null,
    lastTransformKey: "",
    previewBuiltForBlocked: null, // null | false | true
    evalTimerId: 0,
    evalPending: false,
    lastEvalTime: 0,
    lastEvaluation: null,
    placingBusy: false,
    buildProgress: null, // { done, total, name }

    // Right-click drag vs click detection
    rightDownPos: null,
  };

  let toolbarBtnWrap = null;
  let toolbarBtnEl = null;
  let tooltipEl = null;
  let trayShellEl = null;
  let toastEl = null;
  let overlayCanvas = null;
  let overlayCtx = null;
  let gameCanvas = null;
  let toolbarObserver = null;

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  function getGameState() {
    return typeof api.getGameState === "function" ? api.getGameState() : null;
  }

  function getApp() {
    return typeof api.getApp === "function" ? api.getApp() : null;
  }

  function getHooks() {
    return api._roadBlueprints || null;
  }

  function isEditableTarget(target) {
    if (!target || !(target instanceof Element)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
  }

  function normalizeAngle(rad) {
    let a = rad;
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a <= -Math.PI) a += 2 * Math.PI;
    return a;
  }

  function normalizeDeg(deg) {
    let d = ((deg % 360) + 360) % 360;
    if (d === 360) d = 0;
    return d;
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function round4(n) {
    return Math.round(n * 10000) / 10000;
  }

  function formatMoney(amount) {
    const val = Math.round(Number(amount) || 0);
    return "$" + val.toLocaleString("en-US");
  }

  function screenToWorld(gs, screenX, screenY) {
    const zoom = gs.saveState.cameraZoom || 1;
    const pos = gs.mapContainer.position;
    return {
      x: (screenX - pos.x) / zoom,
      y: (screenY - pos.y) / zoom,
    };
  }

  function worldToScreen(gs, worldX, worldY) {
    const zoom = gs.saveState.cameraZoom || 1;
    const pos = gs.mapContainer.position;
    return {
      x: worldX * zoom + pos.x,
      y: worldY * zoom + pos.y,
    };
  }

  function getGameCanvas() {
    const app = getApp();
    if (app && app.canvas instanceof HTMLCanvasElement) return app.canvas;
    if (gameCanvas && document.contains(gameCanvas)) return gameCanvas;
    const canvases = document.querySelectorAll("canvas");
    for (const c of canvases) {
      if (c.id !== "rb-selection-overlay") return c;
    }
    return null;
  }

  function getCanvasLocalCoords(canvas, clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }

  function getToolbarRow() {
    return document.querySelector(".road-toolbar-buttons-row--fit");
  }

  function getToolbarChrome() {
    const row = getToolbarRow();
    return row ? row.closest(".road-toolbar-chrome") : null;
  }

  // ---------------------------------------------------------------------------
  // Server API calls
  // ---------------------------------------------------------------------------
  async function fetchBlueprintList() {
    state.loadingList = true;
    renderTray();
    try {
      const res = await fetch(`${API_BASE}/blueprints`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.blueprints = Array.isArray(data.blueprints) ? data.blueprints : [];
      state.errorMessage = "";
    } catch (err) {
      state.errorMessage = `Failed to load blueprints: ${err.message}`;
    } finally {
      state.loadingList = false;
      renderTray();
    }
  }

  async function fetchBlueprintById(id) {
    const res = await fetch(`${API_BASE}/blueprints/${encodeURIComponent(id)}`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data.blueprint;
  }

  async function saveBlueprintToServer(payload) {
    const res = await fetch(`${API_BASE}/blueprints`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data.blueprint;
  }

  async function renameBlueprintOnServer(id, name) {
    const res = await fetch(`${API_BASE}/blueprints/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data.blueprint;
  }

  async function deleteBlueprintOnServer(id) {
    const res = await fetch(`${API_BASE}/blueprints/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Blueprint Capture (Selection -> Normalized JSON)
  // ---------------------------------------------------------------------------
  function collectRoundaboutLaneSectionIds(saveState) {
    const ids = new Set();
    const roundabouts = saveState && saveState.roundabouts;
    if (!roundabouts) return ids;
    for (const rb of Object.values(roundabouts)) {
      if (!rb) continue;
      if (Array.isArray(rb.laneSectionIds)) {
        for (const id of rb.laneSectionIds) ids.add(id);
      }
      if (Array.isArray(rb.ringLaneSectionIds)) {
        for (const id of rb.ringLaneSectionIds) ids.add(id);
      }
      if (rb.network && Array.isArray(rb.network.laneSectionIds)) {
        for (const id of rb.network.laneSectionIds) ids.add(id);
      }
    }
    return ids;
  }

  function findLaneSectionsInWorldRect(gs, minX, minY, maxX, maxY) {
    const saveState = gs.saveState;
    const allLanes = saveState.laneSections || {};
    const roundaboutLaneIds = collectRoundaboutLaneSectionIds(saveState);
    const matched = [];

    for (const ls of Object.values(allLanes)) {
      if (!ls || !ls.points || ls.points.length === 0) continue;
      if (roundaboutLaneIds.has(ls.id)) continue;

      const pts = ls.points;
      const len = pts.length;
      let insideCount = 0;
      for (let i = 0; i < len; i++) {
        const x = pts.x(i);
        const y = pts.y(i);
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          insideCount++;
        }
      }
      if (insideCount > 0 && insideCount * 2 >= len) {
        matched.push(ls);
      }
    }
    return matched;
  }

  function captureBlueprintFromLaneSections(gs, selectedLanes) {
    if (!selectedLanes || selectedLanes.length === 0) return null;

    const saveState = gs.saveState;
    const selectedLaneIds = new Set(selectedLanes.map((ls) => ls.id));
    const laneIdToLocalIdx = new Map();
    selectedLanes.forEach((ls, idx) => laneIdToLocalIdx.set(ls.id, idx));

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let minElevation = Infinity;
    let maxElevation = -Infinity;

    for (const ls of selectedLanes) {
      const pts = ls.points;
      for (let i = 0; i < pts.length; i++) {
        const x = pts.x(i);
        const y = pts.y(i);
        const el = pts.elevation(i);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (el < minElevation) minElevation = el;
        if (el > maxElevation) maxElevation = el;
      }
    }

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);

    const allJunctions = saveState.junctions || {};
    const includedJunctions = [];
    const junctionIdToLocalIdx = new Map();

    for (const j of Object.values(allJunctions)) {
      if (!j || !j.leftTargetLanePoint || !j.rightTargetLanePoint || !Array.isArray(j.laneEnds)) {
        continue;
      }
      if (!selectedLaneIds.has(j.leftTargetLanePoint.laneSectionId)) continue;
      if (!selectedLaneIds.has(j.rightTargetLanePoint.laneSectionId)) continue;
      if (j.laneEnds.length === 0) continue;
      if (!j.laneEnds.every((e) => selectedLaneIds.has(e.laneSectionId))) continue;

      const localIdx = includedJunctions.length;
      junctionIdToLocalIdx.set(j.id, localIdx);
      includedJunctions.push({
        direction: j.direction,
        isKeepClear: Boolean(j.isKeepClear),
        leftTargetLanePoint: {
          laneSectionIdx: laneIdToLocalIdx.get(j.leftTargetLanePoint.laneSectionId),
          pointIndex: j.leftTargetLanePoint.pointIndex,
        },
        rightTargetLanePoint: {
          laneSectionIdx: laneIdToLocalIdx.get(j.rightTargetLanePoint.laneSectionId),
          pointIndex: j.rightTargetLanePoint.pointIndex,
        },
        laneEnds: j.laneEnds.map((e) => ({
          laneSectionIdx: laneIdToLocalIdx.get(e.laneSectionId),
          pointIndex: e.pointIndex,
        })),
      });
    }

    const mapLane = (id) =>
      id !== undefined && laneIdToLocalIdx.has(id) ? laneIdToLocalIdx.get(id) : null;
    const mapJunc = (id) =>
      id !== undefined && junctionIdToLocalIdx.has(id) ? junctionIdToLocalIdx.get(id) : null;

    const mapEndOnly = (obj) => {
      if (!obj || typeof obj !== "object") return null;
      const out = {};
      let any = false;
      for (const k of [
        "frontLeft",
        "frontRight",
        "backLeft",
        "backRight",
        "frontOppositeDirection",
        "backOppositeDirection",
      ]) {
        const mapped = mapLane(obj[k]);
        if (mapped !== null) {
          out[k] = mapped;
          any = true;
        }
      }
      return any ? out : null;
    };

    const serializedLanes = [];
    const previewPolylines = [];
    const maxDim = Math.max(width, height, 1);

    for (const ls of selectedLanes) {
      const pts = ls.points;
      const pointTuples = [];
      const poly = [];
      const stride = Math.max(1, Math.floor(pts.length / 18));

      for (let i = 0; i < pts.length; i++) {
        const dx = pts.x(i) - centerX;
        const dy = pts.y(i) - centerY;
        const a = pts.a(i);
        const el = pts.elevation(i);
        const curv = pts.curvature(i);
        pointTuples.push([round2(dx), round2(dy), round4(a), round2(el), round4(curv)]);

        if (i === 0 || i === pts.length - 1 || i % stride === 0) {
          poly.push([round4(dx / maxDim), round4(dy / maxDim), Math.round(el)]);
        }
      }

      previewPolylines.push(poly);

      const junctionIdsOnLeft = Array.isArray(ls.junctionIdsOnLeft)
        ? ls.junctionIdsOnLeft.map(mapJunc).filter((v) => v !== null)
        : [];
      const junctionIdsOnRight = Array.isArray(ls.junctionIdsOnRight)
        ? ls.junctionIdsOnRight.map(mapJunc).filter((v) => v !== null)
        : [];

      serializedLanes.push({
        points: pointTuples,
        continuesFrom: mapLane(ls.continuesFrom),
        continuesTo: mapLane(ls.continuesTo),
        leftGluedLaneSectionIdx: mapLane(ls.leftGluedLaneSectionId),
        rightGluedLaneSectionIdx: mapLane(ls.rightGluedLaneSectionId),
        oppositeDirectionGluedLaneSectionIdx: mapLane(ls.oppositeDirectionGluedLaneSectionId),
        oppositeDirectionStartGluedLaneSectionIdx: mapLane(
          ls.oppositeDirectionStartGluedLaneSectionId
        ),
        oppositeDirectionEndGluedLaneSectionIdx: mapLane(ls.oppositeDirectionEndGluedLaneSectionId),
        endOnlyGluedLaneSectionIdxs: mapEndOnly(ls.endOnlyGluedLaneSectionIds),
        junctionIdsOnLeft,
        junctionIdsOnRight,
        junctionIdxAtStart: mapJunc(ls.junctionIdAtStart),
        junctionIdxAtEnd: mapJunc(ls.junctionIdAtEnd),
      });
    }

    return {
      laneSections: serializedLanes,
      junctions: includedJunctions,
      bounds: {
        width: Math.round(width),
        height: Math.round(height),
        minElevation: Math.round(minElevation),
        maxElevation: Math.round(maxElevation),
      },
      previewPolylines,
    };
  }

  // ---------------------------------------------------------------------------
  // Blueprint -> ConstructionAction (Rotation + Translation + Draft IDs)
  // ---------------------------------------------------------------------------
  function buildConstructionActionForBlueprint(gs, blueprint, centerX, centerY, rotationDeg) {
    const hooks = getHooks();
    if (!hooks || typeof hooks.getLanePoints !== "function") {
      throw new Error("Road Blueprints hooks are not initialized");
    }
    const LanePoints = hooks.getLanePoints();
    const angleRad = rotationDeg * DEG_TO_RAD;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);

    const laneDraftId = (idx) => (idx !== null && idx !== undefined ? -(idx + 1) : undefined);
    const juncDraftId = (idx) => (idx !== null && idx !== undefined ? -(idx + 1) : undefined);

    const steps = [];
    const draftLaneMap = {};

    for (let i = 0; i < blueprint.laneSections.length; i++) {
      const src = blueprint.laneSections[i];
      const id = laneDraftId(i);
      const ptsArr = new Array(src.points.length);

      for (let p = 0; p < src.points.length; p++) {
        const tuple = src.points[p];
        const dx = tuple[0];
        const dy = tuple[1];
        const a = tuple[2];
        const el = tuple[3];
        const curv = tuple[4] || 0;
        ptsArr[p] = {
          x: centerX + dx * cos - dy * sin,
          y: centerY + dx * sin + dy * cos,
          a: normalizeAngle(a + angleRad),
          elevation: el,
          curvature: curv,
        };
      }

      const endOnlySrc = src.endOnlyGluedLaneSectionIdxs;
      let endOnlyGluedLaneSectionIds;
      if (endOnlySrc && typeof endOnlySrc === "object") {
        endOnlyGluedLaneSectionIds = {
          frontLeft: laneDraftId(endOnlySrc.frontLeft),
          frontRight: laneDraftId(endOnlySrc.frontRight),
          backLeft: laneDraftId(endOnlySrc.backLeft),
          backRight: laneDraftId(endOnlySrc.backRight),
          frontOppositeDirection: laneDraftId(endOnlySrc.frontOppositeDirection),
          backOppositeDirection: laneDraftId(endOnlySrc.backOppositeDirection),
        };
      }

      const laneSection = {
        id,
        points: LanePoints.fromArray(ptsArr),
        continuesFrom: laneDraftId(src.continuesFrom),
        continuesTo: laneDraftId(src.continuesTo),
        merges: [],
        turnsLeftOnTo: [],
        turnsRightOnTo: [],
        receivesLeftTurnFrom: [],
        receivesRightTurnFrom: [],
        leftGluedLaneSectionId: laneDraftId(src.leftGluedLaneSectionIdx),
        rightGluedLaneSectionId: laneDraftId(src.rightGluedLaneSectionIdx),
        oppositeDirectionGluedLaneSectionId: laneDraftId(src.oppositeDirectionGluedLaneSectionIdx),
        oppositeDirectionStartGluedLaneSectionId: laneDraftId(
          src.oppositeDirectionStartGluedLaneSectionIdx
        ),
        oppositeDirectionEndGluedLaneSectionId: laneDraftId(
          src.oppositeDirectionEndGluedLaneSectionIdx
        ),
        endOnlyGluedLaneSectionIds,
        junctionIdsOnLeft: Array.isArray(src.junctionIdsOnLeft)
          ? src.junctionIdsOnLeft.map(juncDraftId).filter((v) => v !== undefined)
          : [],
        junctionIdsOnRight: Array.isArray(src.junctionIdsOnRight)
          ? src.junctionIdsOnRight.map(juncDraftId).filter((v) => v !== undefined)
          : [],
        junctionIdAtStart: juncDraftId(src.junctionIdxAtStart),
        junctionIdAtEnd: juncDraftId(src.junctionIdxAtEnd),
      };

      draftLaneMap[id] = laneSection;
      steps.push({
        type: "create lane section",
        isProhibited: false,
        laneSection,
      });
    }

    const junctions = Array.isArray(blueprint.junctions) ? blueprint.junctions : [];
    for (let j = 0; j < junctions.length; j++) {
      const srcJ = junctions[j];
      const baseJunction = {
        id: juncDraftId(j),
        direction: srcJ.direction,
        isKeepClear: Boolean(srcJ.isKeepClear),
        leftTargetLanePoint: {
          laneSectionId: laneDraftId(srcJ.leftTargetLanePoint.laneSectionIdx),
          pointIndex: srcJ.leftTargetLanePoint.pointIndex,
        },
        rightTargetLanePoint: {
          laneSectionId: laneDraftId(srcJ.rightTargetLanePoint.laneSectionIdx),
          pointIndex: srcJ.rightTargetLanePoint.pointIndex,
        },
        laneEnds: srcJ.laneEnds.map((e) => ({
          laneSectionId: laneDraftId(e.laneSectionIdx),
          pointIndex: e.pointIndex,
        })),
      };

      try {
        const { crossablePathSet, lockCount } = hooks.computeJunctionPathSet(
          baseJunction,
          draftLaneMap,
          gs.saveState.drivingSide
        );
        steps.push({
          type: "create junction",
          junction: {
            ...baseJunction,
            crossablePathSet,
            lockCount,
          },
        });
      } catch (err) {
        console.warn("[road-blueprints] Skipping internal junction rebuild:", err);
      }
    }

    return {
      exists: true,
      steps,
    };
  }

  // ---------------------------------------------------------------------------
  // Preview & Placement Execution (GPU-transformed PixiJS containers)
  // ---------------------------------------------------------------------------
  function getPreviewTransformContainers(gs) {
    const layers = gs && gs.layers;
    if (!layers) return [];
    const out = [];
    const addLevel = (lvl) => {
      if (!lvl) return;
      if (lvl.sidewalks) out.push(lvl.sidewalks);
      if (lvl.tarmac) out.push(lvl.tarmac);
      if (lvl.markings) out.push(lvl.markings);
      if (lvl.giveWayLines) out.push(lvl.giveWayLines);
      if (lvl.shadows) out.push(lvl.shadows);
    };
    if (Array.isArray(layers.lanePreviewLevels)) {
      for (const lvl of layers.lanePreviewLevels) addLevel(lvl);
    }
    if (Array.isArray(layers.laneOverlayPreviewLevels)) {
      for (const lvl of layers.laneOverlayPreviewLevels) addLevel(lvl);
    }
    if (layers.previewShadows) out.push(layers.previewShadows);
    if (layers.shadowsFromMidLevelRoads && layers.shadowsFromMidLevelRoads.previewShadows) {
      out.push(layers.shadowsFromMidLevelRoads.previewShadows);
    }
    if (layers.shadowsFromHighLevelRoads && layers.shadowsFromHighLevelRoads.previewShadows) {
      out.push(layers.shadowsFromHighLevelRoads.previewShadows);
    }
    if (layers.shadowsFromVeryHighLevelRoads && layers.shadowsFromVeryHighLevelRoads.previewShadows) {
      out.push(layers.shadowsFromVeryHighLevelRoads.previewShadows);
    }
    return out;
  }

  function setPreviewContainersTransform(gs, worldX, worldY, angleRad) {
    for (const c of getPreviewTransformContainers(gs)) {
      if (c && c.position) {
        c.position.set(worldX, worldY);
        c.rotation = angleRad;
      }
    }
  }

  function resetPreviewContainersTransform(gs) {
    setPreviewContainersTransform(gs, 0, 0, 0);
  }

  function buildStaticPreviewMesh(gs, isBlocked) {
    const hooks = getHooks();
    if (!gs || !gs.saveState || !hooks || !state.activeBlueprint) return;

    // Build preview geometry ONCE at local origin (0, 0), rotation = 0.
    // Moving/rotating the blueprint then only updates PixiJS container transforms on the GPU.
    const originAction = buildConstructionActionForBlueprint(gs, state.activeBlueprint, 0, 0, 0);
    state.activeBlueprintCost = hooks.getConstructionActionCost(
      originAction,
      gs.saveState.laneSections
    );

    resetPreviewContainersTransform(gs);
    hooks.clearDraftPreviewGraphics(gs);
    const gfxSteps = hooks.createGraphicsFromConstructionAction(gs, originAction);
    const laneIds = new Set();
    for (const s of originAction.steps) {
      if (s.type === "create lane section") laneIds.add(s.laneSection.id);
    }
    hooks.renderPreviewFromGraphicsUpdateSteps(gs, gfxSteps, isBlocked, laneIds, true);
    state.previewBuiltForBlocked = Boolean(isBlocked);
  }

  function clearGamePreview() {
    clearTimeout(state.evalTimerId);
    state.evalTimerId = 0;
    state.evalPending = false;
    state.previewBuiltForBlocked = null;
    state.lastEvaluation = null;
    state.lastTransformKey = "";

    const gs = getGameState();
    const hooks = getHooks();
    if (!gs || !hooks) return;
    try {
      resetPreviewContainersTransform(gs);
      hooks.clearDraftPreviewGraphics && hooks.clearDraftPreviewGraphics(gs);
      hooks.clearRoadPlacementOverlapHighlights && hooks.clearRoadPlacementOverlapHighlights(gs);
      hooks.setBuildingConflictHighlightIds && hooks.setBuildingConflictHighlightIds(gs, []);
      gs.draftConstructionCost = null;
      gs.draftRoadPlacementBlockedReason = null;
    } catch (err) {
      console.warn("[road-blueprints] Error clearing preview:", err);
    }
  }

  function schedulePlacementPreview(forceEval = false) {
    if (state.mode !== "placing" || !state.activeBlueprint) return;
    if (forceEval) {
      state.lastTransformKey = "";
      state.lastEvalTime = 0;
    }
    updatePreviewTransformNow();
  }

  function updatePreviewTransformNow(gsOverride = null) {
    if (state.mode !== "placing" || !state.activeBlueprint || state.placingBusy) return;
    const gs = gsOverride || getGameState();
    const hooks = getHooks();
    if (!gs || !gs.saveState || !hooks) return;

    const screenPos =
      state.mouseScreen ||
      (gs.mousePosition && Number.isFinite(gs.mousePosition.x) ? gs.mousePosition : null);
    if (!screenPos) return;

    const world = screenToWorld(gs, screenPos.x, screenPos.y);
    const angleRad = state.rotationDeg * DEG_TO_RAD;

    // Ensure the static preview mesh is built once at (0, 0)
    if (state.previewBuiltForBlocked === null) {
      try {
        buildStaticPreviewMesh(gs, false);
      } catch (err) {
        console.error("[road-blueprints] Failed to build preview mesh:", err);
        return;
      }
    }

    // Instant GPU transform update (zero geometry rebuild!)
    setPreviewContainersTransform(gs, world.x, world.y, angleRad);

    // Keep Trafficity's native MouseTooltip populated every frame (Router clears
    // draftConstructionCost at the end of each frame when cursorMode is "default")
    const unlimited = hooks.hasUnlimitedMoney(gs.saveState.difficultyMode);
    if (state.lastEvaluation) {
      gs.draftConstructionCost = state.lastEvaluation.unlimited ? null : state.lastEvaluation.cost;
      gs.draftRoadPlacementBlockedReason = state.lastEvaluation.isBlocked
        ? state.lastEvaluation.blockedReason
        : null;
    } else if (!unlimited && state.activeBlueprintCost > 0) {
      gs.draftConstructionCost = state.activeBlueprintCost;
      gs.draftRoadPlacementBlockedReason = null;
    }

    const key = `${Math.round(world.x)}:${Math.round(world.y)}:${state.rotationDeg}`;
    if (key === state.lastTransformKey) return;
    state.lastTransformKey = key;

    // Debounce/throttle heavy collision evaluation so mouse movement stays silky smooth
    const now = performance.now();
    const minInterval = state.activeBlueprint.laneSections.length > 40 ? 150 : 80;
    const elapsed = now - state.lastEvalTime;

    clearTimeout(state.evalTimerId);
    if (elapsed >= minInterval) {
      state.evalTimerId = setTimeout(() => evaluatePlacementAtCurrentPose(gs, world.x, world.y), 16);
    } else {
      state.evalTimerId = setTimeout(
        () => evaluatePlacementAtCurrentPose(gs, world.x, world.y),
        minInterval - elapsed
      );
    }
  }

  function evaluatePlacementAtCurrentPose(gs, worldX, worldY) {
    state.evalTimerId = 0;
    if (state.mode !== "placing" || !state.activeBlueprint || state.placingBusy) return null;
    const hooks = getHooks();
    if (!gs || !gs.saveState || !hooks) return null;

    state.lastEvalTime = performance.now();
    const rotationDeg = state.rotationDeg;

    try {
      const action = buildConstructionActionForBlueprint(
        gs,
        state.activeBlueprint,
        worldX,
        worldY,
        rotationDeg
      );
      const placement = hooks.evaluateDraftRoadPlacement(gs, action);
      const cost = state.activeBlueprintCost || hooks.getConstructionActionCost(action, gs.saveState.laneSections);
      const unlimited = hooks.hasUnlimitedMoney(gs.saveState.difficultyMode);
      const canAfford = unlimited || gs.saveState.money >= cost;
      const isBlocked = Boolean(placement && placement.isPlacementBlocked) || !canAfford;

      let blockedReason = "";
      if (placement && placement.isPlacementBlocked) {
        blockedReason = placement.blockedReasonLabel || "Cannot place here";
      } else if (!canAfford) {
        blockedReason = `Not enough money (${formatMoney(cost)})`;
      }

      // Only rebuild the static preview mesh when valid <-> blocked color actually flips
      if (state.previewBuiltForBlocked !== isBlocked) {
        buildStaticPreviewMesh(gs, isBlocked);
        setPreviewContainersTransform(gs, worldX, worldY, rotationDeg * DEG_TO_RAD);
      }

      hooks.clearRoadPlacementOverlapHighlights && hooks.clearRoadPlacementOverlapHighlights(gs);
      hooks.setBuildingConflictHighlightIds &&
        hooks.setBuildingConflictHighlightIds(
          gs,
          (placement && placement.buildingConflictIds) || []
        );
      if (placement && placement.overlaps && hooks.renderRoadPlacementOverlapHighlights) {
        hooks.renderRoadPlacementOverlapHighlights(gs, action, placement.overlaps);
      }

      const evalRes = {
        worldX,
        worldY,
        rotationDeg,
        isBlocked,
        blockedReason,
        cost,
        unlimited,
        canAfford,
      };
      state.lastEvaluation = evalRes;
      gs.draftConstructionCost = unlimited ? null : cost;
      gs.draftRoadPlacementBlockedReason = isBlocked ? blockedReason : null;
      renderTray();
      return evalRes;
    } catch (err) {
      console.error("[road-blueprints] Evaluation error:", err);
      const evalRes = {
        worldX,
        worldY,
        rotationDeg,
        isBlocked: true,
        blockedReason: "Preview failed: " + (err && err.message ? err.message : String(err)),
        cost: state.activeBlueprintCost || 0,
        canAfford: false,
      };
      state.lastEvaluation = evalRes;
      renderTray();
      return evalRes;
    }
  }

  // ---------------------------------------------------------------------------
  // Progressive Piece-by-Piece Builder (keeps game responsive on large blueprints)
  // ---------------------------------------------------------------------------
  function groupBlueprintIntoGluedSegments(blueprint) {
    const n = blueprint.laneSections.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const union = (a, b) => {
      if (a === null || a === undefined || b === null || b === undefined) return;
      if (a < 0 || a >= n || b < 0 || b >= n) return;
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };

    for (let i = 0; i < n; i++) {
      const s = blueprint.laneSections[i];
      union(i, s.leftGluedLaneSectionIdx);
      union(i, s.rightGluedLaneSectionIdx);
      union(i, s.oppositeDirectionGluedLaneSectionIdx);
      union(i, s.oppositeDirectionStartGluedLaneSectionIdx);
      union(i, s.oppositeDirectionEndGluedLaneSectionIdx);
      if (s.endOnlyGluedLaneSectionIdxs) {
        for (const v of Object.values(s.endOnlyGluedLaneSectionIdxs)) {
          union(i, v);
        }
      }
    }

    const groupsMap = new Map();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      if (!groupsMap.has(root)) groupsMap.set(root, []);
      groupsMap.get(root).push(i);
    }

    // Sort segments: lower elevation first (ground roads before bridges), then outward from center
    const segments = Array.from(groupsMap.values()).map((indices) => {
      let minElev = Infinity;
      let sumDist = 0;
      let count = 0;
      for (const idx of indices) {
        const pts = blueprint.laneSections[idx].points;
        if (pts.length > 0) {
          const mid = pts[Math.floor(pts.length / 2)];
          if (mid[3] < minElev) minElev = mid[3];
          sumDist += Math.hypot(mid[0], mid[1]);
          count++;
        }
      }
      return {
        indices,
        minElev: Number.isFinite(minElev) ? minElev : 0,
        avgDist: count > 0 ? sumDist / count : 0,
      };
    });

    segments.sort((a, b) => a.minElev - b.minElev || a.avgDist - b.avgDist);
    return segments.map((s) => s.indices);
  }

  function buildChunkConstructionAction(
    gs,
    blueprint,
    segmentIndicesList,
    placedLaneIdByIdx,
    centerX,
    centerY,
    rotationDeg
  ) {
    const hooks = getHooks();
    const LanePoints = hooks.getLanePoints();
    const angleRad = rotationDeg * DEG_TO_RAD;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);

    const chunkIdxSet = new Set(segmentIndicesList);
    const draftIdByIdx = new Map();
    let nextDraftId = -1;
    for (const idx of segmentIndicesList) {
      draftIdByIdx.set(idx, nextDraftId--);
    }

    const resolveLaneId = (idx) => {
      if (idx === null || idx === undefined) return undefined;
      if (placedLaneIdByIdx.has(idx)) return placedLaneIdByIdx.get(idx);
      if (draftIdByIdx.has(idx)) return draftIdByIdx.get(idx);
      return undefined;
    };

    const steps = [];
    const createdStepByIdx = [];
    const reverseContinuesToFix = []; // { existingToId, newFromIdx }

    for (const idx of segmentIndicesList) {
      const src = blueprint.laneSections[idx];
      const draftId = draftIdByIdx.get(idx);
      const ptsArr = new Array(src.points.length);

      for (let p = 0; p < src.points.length; p++) {
        const tuple = src.points[p];
        ptsArr[p] = {
          x: centerX + tuple[0] * cos - tuple[1] * sin,
          y: centerY + tuple[0] * sin + tuple[1] * cos,
          a: normalizeAngle(tuple[2] + angleRad),
          elevation: tuple[3],
          curvature: tuple[4] || 0,
        };
      }

      const endOnlySrc = src.endOnlyGluedLaneSectionIdxs;
      let endOnlyGluedLaneSectionIds;
      if (endOnlySrc && typeof endOnlySrc === "object") {
        endOnlyGluedLaneSectionIds = {
          frontLeft: resolveLaneId(endOnlySrc.frontLeft),
          frontRight: resolveLaneId(endOnlySrc.frontRight),
          backLeft: resolveLaneId(endOnlySrc.backLeft),
          backRight: resolveLaneId(endOnlySrc.backRight),
          frontOppositeDirection: resolveLaneId(endOnlySrc.frontOppositeDirection),
          backOppositeDirection: resolveLaneId(endOnlySrc.backOppositeDirection),
        };
      }

      const continuesFromId = resolveLaneId(src.continuesFrom);
      const continuesToId = resolveLaneId(src.continuesTo);

      const laneSection = {
        id: draftId,
        points: LanePoints.fromArray(ptsArr),
        continuesFrom: continuesFromId,
        continuesTo: continuesToId,
        merges: [],
        turnsLeftOnTo: [],
        turnsRightOnTo: [],
        receivesLeftTurnFrom: [],
        receivesRightTurnFrom: [],
        leftGluedLaneSectionId: resolveLaneId(src.leftGluedLaneSectionIdx),
        rightGluedLaneSectionId: resolveLaneId(src.rightGluedLaneSectionIdx),
        oppositeDirectionGluedLaneSectionId: resolveLaneId(src.oppositeDirectionGluedLaneSectionIdx),
        oppositeDirectionStartGluedLaneSectionId: resolveLaneId(
          src.oppositeDirectionStartGluedLaneSectionIdx
        ),
        oppositeDirectionEndGluedLaneSectionId: resolveLaneId(
          src.oppositeDirectionEndGluedLaneSectionIdx
        ),
        endOnlyGluedLaneSectionIds,
        junctionIdsOnLeft: [],
        junctionIdsOnRight: [],
        junctionIdAtStart: undefined,
        junctionIdAtEnd: undefined,
      };

      const step = {
        type: "create lane section",
        isProhibited: false,
        laneSection,
      };
      steps.push(step);
      createdStepByIdx.push({ idx, step });

      // If continuesFrom already exists in the world (from an earlier chunk), link it via native step
      if (src.continuesFrom !== null && src.continuesFrom !== undefined && placedLaneIdByIdx.has(src.continuesFrom)) {
        steps.push({
          type: "create continues link",
          fromLaneSectionId: placedLaneIdByIdx.get(src.continuesFrom),
          toLaneSectionId: draftId,
        });
      }

      // If continuesTo already exists in the world (from an earlier chunk), back-link its continuesFrom after commit
      if (
        src.continuesTo !== null &&
        src.continuesTo !== undefined &&
        placedLaneIdByIdx.has(src.continuesTo) &&
        !chunkIdxSet.has(src.continuesTo)
      ) {
        reverseContinuesToFix.push({
          existingToId: placedLaneIdByIdx.get(src.continuesTo),
          newFromIdx: idx,
        });
      }
    }

    return {
      action: { exists: true, steps },
      createdStepByIdx,
      reverseContinuesToFix,
    };
  }

  function commitInternalJunctionsAfterChunks(gs, blueprint, placedLaneIdByIdx) {
    const junctions = Array.isArray(blueprint.junctions) ? blueprint.junctions : [];
    if (junctions.length === 0) return;
    const hooks = getHooks();
    const steps = [];
    const createdJuncSteps = [];

    for (let j = 0; j < junctions.length; j++) {
      const srcJ = junctions[j];
      const leftId = placedLaneIdByIdx.get(srcJ.leftTargetLanePoint.laneSectionIdx);
      const rightId = placedLaneIdByIdx.get(srcJ.rightTargetLanePoint.laneSectionIdx);
      if (leftId === undefined || rightId === undefined) continue;

      const laneEnds = [];
      let allEndsPresent = true;
      for (const e of srcJ.laneEnds) {
        const lid = placedLaneIdByIdx.get(e.laneSectionIdx);
        if (lid === undefined) {
          allEndsPresent = false;
          break;
        }
        laneEnds.push({ laneSectionId: lid, pointIndex: e.pointIndex });
      }
      if (!allEndsPresent) continue;

      const draftJuncId = -(j + 1);
      const baseJunction = {
        id: draftJuncId,
        direction: srcJ.direction,
        isKeepClear: Boolean(srcJ.isKeepClear),
        leftTargetLanePoint: { laneSectionId: leftId, pointIndex: srcJ.leftTargetLanePoint.pointIndex },
        rightTargetLanePoint: { laneSectionId: rightId, pointIndex: srcJ.rightTargetLanePoint.pointIndex },
        laneEnds,
      };

      try {
        const { crossablePathSet, lockCount } = hooks.computeJunctionPathSet(
          baseJunction,
          gs.saveState.laneSections,
          gs.saveState.drivingSide
        );
        const step = {
          type: "create junction",
          junction: { ...baseJunction, crossablePathSet, lockCount },
        };
        steps.push(step);
        createdJuncSteps.push({ jIdx: j, step });
      } catch (err) {
        console.warn("[road-blueprints] Skipping internal junction commit:", err);
      }
    }

    if (steps.length === 0) return;
    hooks.confirmDraftConstruction(gs, { exists: true, steps });

    // Restore laneSection junction back-references for the newly created junctions
    const placedJuncIdByIdx = new Map();
    for (const { jIdx, step } of createdJuncSteps) {
      placedJuncIdByIdx.set(jIdx, step.junction.id);
    }

    let touched = false;
    for (let i = 0; i < blueprint.laneSections.length; i++) {
      const src = blueprint.laneSections[i];
      const realLaneId = placedLaneIdByIdx.get(i);
      const ls = realLaneId !== undefined ? gs.saveState.laneSections[realLaneId] : null;
      if (!ls) continue;

      if (Array.isArray(src.junctionIdsOnLeft) && src.junctionIdsOnLeft.length > 0) {
        const mapped = src.junctionIdsOnLeft
          .map((ji) => placedJuncIdByIdx.get(ji))
          .filter((id) => id !== undefined);
        if (mapped.length > 0) {
          ls.junctionIdsOnLeft = Array.from(new Set([...(ls.junctionIdsOnLeft || []), ...mapped]));
          touched = true;
        }
      }
      if (Array.isArray(src.junctionIdsOnRight) && src.junctionIdsOnRight.length > 0) {
        const mapped = src.junctionIdsOnRight
          .map((ji) => placedJuncIdByIdx.get(ji))
          .filter((id) => id !== undefined);
        if (mapped.length > 0) {
          ls.junctionIdsOnRight = Array.from(new Set([...(ls.junctionIdsOnRight || []), ...mapped]));
          touched = true;
        }
      }
      if (src.junctionIdxAtStart !== null && src.junctionIdxAtStart !== undefined) {
        const jid = placedJuncIdByIdx.get(src.junctionIdxAtStart);
        if (jid !== undefined) {
          ls.junctionIdAtStart = jid;
          touched = true;
        }
      }
      if (src.junctionIdxAtEnd !== null && src.junctionIdxAtEnd !== undefined) {
        const jid = placedJuncIdByIdx.get(src.junctionIdxAtEnd);
        if (jid !== undefined) {
          ls.junctionIdAtEnd = jid;
          touched = true;
        }
      }
    }

    if (touched && typeof gs.saveState.batchWorkerWorldSync === "function") {
      gs.saveState.batchWorkerWorldSync(() => {
        gs.saveState.updateWorldState(
          gs.saveState.laneSections,
          gs.saveState.junctions,
          gs.saveState.intersections
        );
      });
    }
  }

  function confirmPlacementAtCursor(keepPlacing) {
    if (state.mode !== "placing" || !state.activeBlueprint || state.placingBusy) return;
    const gs = getGameState();
    const hooks = getHooks();
    if (!gs || !gs.saveState || !hooks) return;

    const screenPos =
      state.mouseScreen ||
      (gs.mousePosition && Number.isFinite(gs.mousePosition.x) ? gs.mousePosition : null);
    if (!screenPos) return;

    const world = screenToWorld(gs, screenPos.x, screenPos.y);
    clearTimeout(state.evalTimerId);
    state.evalTimerId = 0;

    // Always run an exact validation at the click coordinate
    const evalRes = evaluatePlacementAtCurrentPose(gs, world.x, world.y);
    if (!evalRes || evalRes.isBlocked) {
      flashToast(
        evalRes && evalRes.blockedReason ? evalRes.blockedReason : "Cannot place here",
        true
      );
      return;
    }

    const blueprint = state.activeBlueprint;
    const segments = groupBlueprintIntoGluedSegments(blueprint);

    // Small blueprints build in a single instant frame
    if (blueprint.laneSections.length <= 8 || segments.length <= 1) {
      try {
        const freshAction = buildConstructionActionForBlueprint(
          gs,
          blueprint,
          evalRes.worldX,
          evalRes.worldY,
          evalRes.rotationDeg
        );
        clearGamePreview();
        hooks.confirmDraftConstruction(gs, freshAction);
        if (typeof gs.requestUiRefresh === "function") gs.requestUiRefresh();
        flashToast(`Placed "${blueprint.name}"`);
        if (keepPlacing) schedulePlacementPreview(true);
        else setMode("idle", { keepTrayOpen: false });
      } catch (err) {
        console.error("[road-blueprints] Failed to confirm blueprint placement:", err);
        flashToast(`Placement failed: ${err && err.message ? err.message : String(err)}`, true);
        schedulePlacementPreview(true);
      }
      return;
    }

    // Large blueprints: build piece-by-piece across animation frames so the game stays
    // responsive and the player watches the interchange construct itself smoothly!
    clearGamePreview();
    state.placingBusy = true;
    state.buildProgress = { done: 0, total: segments.length, name: blueprint.name };
    renderTray();

    const placedLaneIdByIdx = new Map();
    let segCursor = 0;
    let needsFinalWorkerSync = false;
    const FRAME_BUDGET_MS = 14;

    const finishBuild = (error) => {
      state.placingBusy = false;
      state.buildProgress = null;
      if (typeof gs.requestUiRefresh === "function") gs.requestUiRefresh();

      if (error) {
        console.error("[road-blueprints] Progressive placement error:", error);
        flashToast(`Placement interrupted: ${error.message || String(error)}`, true);
      } else {
        flashToast(`Placed "${blueprint.name}"`);
      }

      if (!error && keepPlacing && state.mode === "placing") {
        schedulePlacementPreview(true);
        renderTray();
      } else {
        setMode("idle", { keepTrayOpen: false });
      }
    };

    const runNextFrame = () => {
      if (!gs || !gs.saveState) {
        finishBuild(new Error("Game state unavailable"));
        return;
      }

      const frameStart = performance.now();

      try {
        while (segCursor < segments.length) {
          const segIndices = segments[segCursor];
          const { action, createdStepByIdx, reverseContinuesToFix } =
            buildChunkConstructionAction(
              gs,
              blueprint,
              segIndices,
              placedLaneIdByIdx,
              evalRes.worldX,
              evalRes.worldY,
              evalRes.rotationDeg
            );

          hooks.confirmDraftConstruction(gs, action);

          for (const { idx, step } of createdStepByIdx) {
            placedLaneIdByIdx.set(idx, step.laneSection.id);
          }

          for (const { existingToId, newFromIdx } of reverseContinuesToFix) {
            const newFromId = placedLaneIdByIdx.get(newFromIdx);
            const targetLs = gs.saveState.laneSections[existingToId];
            if (targetLs && newFromId !== undefined && targetLs.continuesFrom !== newFromId) {
              targetLs.continuesFrom = newFromId;
              needsFinalWorkerSync = true;
            }
          }

          segCursor++;

          // Yield to let PixiJS render this piece once we exceed our 14ms frame budget
          if (performance.now() - frameStart >= FRAME_BUDGET_MS) {
            break;
          }
        }

        state.buildProgress = { done: segCursor, total: segments.length, name: blueprint.name };
        renderTray();

        if (segCursor < segments.length) {
          requestAnimationFrame(runNextFrame);
        } else {
          // Final frame: commit any internal junctions & sync reverse continuesFrom links
          requestAnimationFrame(() => {
            try {
              commitInternalJunctionsAfterChunks(gs, blueprint, placedLaneIdByIdx);
              if (needsFinalWorkerSync && typeof gs.saveState.batchWorkerWorldSync === "function") {
                gs.saveState.batchWorkerWorldSync(() => {
                  gs.saveState.updateWorldState(
                    gs.saveState.laneSections,
                    gs.saveState.junctions,
                    gs.saveState.intersections
                  );
                });
              }
              finishBuild(null);
            } catch (err) {
              finishBuild(err);
            }
          });
        }
      } catch (err) {
        finishBuild(err);
      }
    };

    requestAnimationFrame(runNextFrame);
  }

  // ---------------------------------------------------------------------------
  // Selection Overlay Rendering (2D Canvas on top of Pixi canvas)
  // ---------------------------------------------------------------------------
  function ensureOverlayCanvas() {
    if (overlayCanvas && document.contains(overlayCanvas)) return overlayCanvas;
    overlayCanvas = document.createElement("canvas");
    overlayCanvas.id = "rb-selection-overlay";
    overlayCanvas.style.cssText =
      "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9990;display:none;";
    document.body.appendChild(overlayCanvas);
    overlayCtx = overlayCanvas.getContext("2d");
    return overlayCanvas;
  }

  function clearOverlayCanvas() {
    if (!overlayCanvas || !overlayCtx) return;
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    overlayCanvas.style.display = "none";
  }

  function drawSelectionOverlay() {
    const c = ensureOverlayCanvas();
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    c.style.display = "block";
    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overlayCtx.clearRect(0, 0, w, h);

    if (!state.dragStartScreen || !state.dragCurrentScreen) return;

    const gs = getGameState();
    const canvas = getGameCanvas();
    if (!gs || !canvas) return;
    const rect = canvas.getBoundingClientRect();

    const sx1 = Math.min(state.dragStartScreen.x, state.dragCurrentScreen.x);
    const sy1 = Math.min(state.dragStartScreen.y, state.dragCurrentScreen.y);
    const sx2 = Math.max(state.dragStartScreen.x, state.dragCurrentScreen.x);
    const sy2 = Math.max(state.dragStartScreen.y, state.dragCurrentScreen.y);

    const w1 = screenToWorld(gs, sx1, sy1);
    const w2 = screenToWorld(gs, sx2, sy2);
    const matched = findLaneSectionsInWorldRect(
      gs,
      Math.min(w1.x, w2.x),
      Math.min(w1.y, w2.y),
      Math.max(w1.x, w2.x),
      Math.max(w1.y, w2.y)
    );

    overlayCtx.lineCap = "round";
    overlayCtx.lineJoin = "round";
    for (const ls of matched) {
      const pts = ls.points;
      if (pts.length < 2) continue;
      const el = Math.round(pts.elevation(0));
      overlayCtx.strokeStyle = el > 0 ? "rgba(56, 162, 248, 0.95)" : "rgba(53, 178, 222, 0.85)";
      overlayCtx.lineWidth = Math.max(2, 3.5 * Math.min(1.5, gs.saveState.cameraZoom || 1));
      overlayCtx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const sp = worldToScreen(gs, pts.x(i), pts.y(i));
        const vx = sp.x + rect.left;
        const vy = sp.y + rect.top;
        if (i === 0) overlayCtx.moveTo(vx, vy);
        else overlayCtx.lineTo(vx, vy);
      }
      overlayCtx.stroke();
    }

    const vx1 = sx1 + rect.left;
    const vy1 = sy1 + rect.top;
    const vw = sx2 - sx1;
    const vh = sy2 - sy1;

    overlayCtx.fillStyle = "rgba(53, 178, 222, 0.14)";
    overlayCtx.fillRect(vx1, vy1, vw, vh);
    overlayCtx.strokeStyle = "#329cc7";
    overlayCtx.lineWidth = 2;
    overlayCtx.setLineDash([6, 4]);
    overlayCtx.strokeRect(vx1, vy1, vw, vh);
    overlayCtx.setLineDash([]);

    const label = `${matched.length} lane${matched.length === 1 ? "" : "s"}`;
    overlayCtx.font = "600 12px Lexend, Geologica, system-ui, sans-serif";
    const textW = overlayCtx.measureText(label).width;
    const bx = vx1;
    const by = Math.max(8, vy1 - 26);
    overlayCtx.fillStyle = "rgba(15, 23, 42, 0.88)";
    overlayCtx.fillRect(bx, by, textW + 16, 22);
    overlayCtx.fillStyle = matched.length > 0 ? "#e0f2fe" : "#fca5a5";
    overlayCtx.fillText(label, bx + 8, by + 15);
  }

  // ---------------------------------------------------------------------------
  // Mode Transitions
  // ---------------------------------------------------------------------------
  function setMode(nextMode, { keepTrayOpen = false } = {}) {
    if (state.mode === "placing") {
      clearGamePreview();
      state.activeBlueprint = null;
    }
    if (state.mode === "selecting") {
      state.dragStartScreen = null;
      state.dragCurrentScreen = null;
      clearOverlayCanvas();
    }
    if (state.mode === "naming" && nextMode !== "naming") {
      state.pendingCapture = null;
    }

    state.mode = nextMode;
    state.renamingId = null;
    api._roadBlueprintsActive = nextMode === "placing";

    if (nextMode === "idle" && !keepTrayOpen) {
      state.trayOpen = false;
    } else if (nextMode !== "idle") {
      state.trayOpen = true;
    }

    const gs = getGameState();
    if (gs && (state.trayOpen || nextMode !== "idle")) {
      if (typeof gs.setCursorMode === "function" && gs.cursorMode && gs.cursorMode.mode !== "default") {
        gs.setCursorMode({ mode: "default" });
      }
    }

    syncToolbarButtonState();
    renderTray();
  }

  function openBlueprintTray() {
    const gs = getGameState();
    if (!gs || !gs.saveState) return;
    if (typeof gs.setCursorMode === "function") {
      gs.setCursorMode({ mode: "default" });
    }
    state.trayOpen = true;
    state.mode = "idle";
    state.renamingId = null;
    fetchBlueprintList();
    syncToolbarButtonState();
    renderTray();
  }

  function toggleBlueprintTray() {
    const gs = getGameState();
    if (!gs || gs.isModalDialogOpen) return;
    if (state.trayOpen || state.mode !== "idle") {
      setMode("idle", { keepTrayOpen: false });
    } else {
      openBlueprintTray();
    }
  }

  function startSelectionMode() {
    const gs = getGameState();
    if (!gs || !gs.saveState) return;
    setMode("selecting");
  }

  async function startPlacementMode(blueprintSummary) {
    const gs = getGameState();
    if (!gs || !gs.saveState) return;
    try {
      const full = await fetchBlueprintById(blueprintSummary.id);
      if (!full || !Array.isArray(full.laneSections) || full.laneSections.length === 0) {
        throw new Error("Blueprint is empty");
      }
      setMode("placing");
      state.activeBlueprint = full;
      state.rotationDeg = 0;
      renderTray();
      if (state.mouseScreen) {
        schedulePlacementPreview(true);
      }
    } catch (err) {
      flashToast(`Failed to load blueprint: ${err.message}`, true);
    }
  }

  function rotatePlacement(deltaDeg) {
    if (state.mode !== "placing") return;
    state.rotationDeg = normalizeDeg(state.rotationDeg + deltaDeg);
    renderTray();
    schedulePlacementPreview(true);
  }

  let toastTimer = 0;
  function flashToast(msg, isError = false) {
    state.statusMessage = msg;
    state.errorMessage = isError ? msg : "";
    renderToast();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (state.statusMessage === msg) {
        state.statusMessage = "";
        state.errorMessage = "";
        renderToast();
      }
    }, 2800);
  }

  // ---------------------------------------------------------------------------
  // Native-Style Bottom Bar & Above-Toolbar Controls UI
  // ---------------------------------------------------------------------------
  function injectStyles() {
    if (document.getElementById("rb-mod-styles")) return;
    const style = document.createElement("style");
    style.id = "rb-mod-styles";
    style.textContent = `
      .rb-tray-anchor {
        position: fixed;
        left: 50%;
        bottom: 96px;
        transform: translateX(-50%);
        z-index: 9992;
        max-width: min(92vw, 760px);
        pointer-events: auto;
        font-family: var(--font-family, Lexend, Geologica, system-ui, sans-serif);
        transition: opacity 0.12s ease, transform 0.12s ease;
      }
      .rb-tray-shell {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 8px;
        max-width: min(92vw, 760px);
        overflow: visible;
      }
      .rb-tray-strip {
        display: flex;
        align-items: center;
        gap: 6px;
        overflow-x: auto;
        max-width: min(74vw, 600px);
        padding: 1px 2px;
        scrollbar-width: thin;
      }
      .rb-tray-empty {
        font-size: 12.5px;
        opacity: 0.65;
        padding: 0 8px;
        white-space: nowrap;
      }
      .rb-bp-tile {
        position: relative;
        flex-shrink: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        width: 74px;
        padding: 4px 4px 3px;
        border-radius: 6px;
        border: 1px solid var(--border-gray, rgba(0, 0, 0, 0.12));
        background: transparent;
        color: inherit;
        cursor: pointer;
        font-family: inherit;
        transition: background 0.1s ease, border-color 0.1s ease;
      }
      .rb-bp-tile:hover {
        background: var(--hover-background, rgba(0, 0, 0, 0.06));
        border-color: var(--selected-outline, #329cc7);
      }
      .rb-bp-tile.rb-tile-active {
        background: var(--selected-fill, #b9ebff);
        border-color: var(--selected-outline, #329cc7);
      }
      .rb-bp-thumb {
        width: 44px;
        height: 44px;
        display: block;
      }
      .rb-bp-name {
        width: 100%;
        font-size: 10.5px;
        font-weight: 500;
        line-height: 1.2;
        text-align: center;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-top: 2px;
      }
      .rb-bp-actions {
        position: absolute;
        top: 2px;
        right: 2px;
        display: flex;
        gap: 2px;
        opacity: 0;
        transition: opacity 0.1s ease;
      }
      .rb-bp-tile:hover .rb-bp-actions {
        opacity: 1;
      }
      .rb-mini-icon-btn {
        width: 18px;
        height: 18px;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 4px;
        border: 1px solid var(--ui-chrome-border, rgba(0, 0, 0, 0.25));
        background: var(--ui-tooltip-bg, rgba(255, 255, 255, 0.94));
        color: inherit;
        font-size: 10px;
        line-height: 1;
        cursor: pointer;
      }
      .rb-mini-icon-btn:hover {
        border-color: var(--selected-outline, #329cc7);
        background: var(--selected-fill, #b9ebff);
      }
      .rb-mini-icon-btn.rb-danger:hover {
        border-color: #dc2626;
        background: rgba(239, 68, 68, 0.2);
        color: #dc2626;
      }
      .rb-inline-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 2px 4px;
        font-size: 12.5px;
        white-space: nowrap;
      }
      .rb-label-muted {
        opacity: 0.7;
        font-size: 12px;
      }
      .rb-blocked-text {
        color: #ef4444;
        font-weight: 600;
      }
      .rb-cost-text {
        font-weight: 600;
        color: var(--selected-outline, #329cc7);
      }
      .rb-input {
        width: 200px;
        padding: 5px 8px;
        border-radius: 6px;
        border: 1px solid var(--ui-chrome-border, rgba(0, 0, 0, 0.3));
        background: var(--ui-tooltip-bg, rgba(255, 255, 255, 0.9));
        color: inherit;
        font-family: inherit;
        font-size: 12.5px;
        outline: none;
      }
      .rb-input:focus {
        border-color: var(--selected-outline, #329cc7);
        box-shadow: 0 0 0 1px var(--selected-outline, #329cc7);
      }
      .rb-ctrl-btn {
        height: 28px;
        padding: 0 10px;
        border-radius: 6px;
        border: 1px solid var(--border-gray, rgba(0, 0, 0, 0.15));
        background: transparent;
        color: inherit;
        font-family: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
      }
      .rb-ctrl-btn:hover {
        background: var(--hover-background, rgba(0, 0, 0, 0.06));
        border-color: var(--ui-chrome-border, rgba(0, 0, 0, 0.3));
      }
      .rb-ctrl-btn.rb-primary {
        background: var(--selected-fill, #b9ebff);
        border-color: var(--selected-outline, #329cc7);
        font-weight: 600;
      }
      .rb-seg-group {
        display: inline-flex;
        align-items: center;
        border-radius: 6px;
        border: 1px solid var(--border-gray, rgba(0, 0, 0, 0.16));
        overflow: hidden;
      }
      .rb-seg-btn {
        height: 26px;
        padding: 0 8px;
        border: none;
        border-right: 1px solid var(--border-gray, rgba(0, 0, 0, 0.12));
        background: transparent;
        color: inherit;
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
      }
      .rb-seg-btn:last-child {
        border-right: none;
      }
      .rb-seg-btn:hover {
        background: var(--hover-background, rgba(0, 0, 0, 0.06));
      }
      .rb-seg-value {
        min-width: 38px;
        text-align: center;
        font-size: 12px;
        font-weight: 600;
        padding: 0 6px;
        border-right: 1px solid var(--border-gray, rgba(0, 0, 0, 0.12));
      }
      .rb-toast {
        position: fixed;
        left: 50%;
        bottom: 168px;
        transform: translateX(-50%);
        z-index: 9996;
        padding: 5px 12px;
        font-family: var(--font-family, Lexend, Geologica, system-ui, sans-serif);
        font-size: 12px;
        font-weight: 500;
        pointer-events: none;
        display: none;
      }
      .rb-toast.rb-toast-error {
        color: #ef4444;
      }
      .rb-tooltip {
        position: fixed;
        z-index: 9998;
        pointer-events: none;
        display: none;
        white-space: nowrap;
      }
    `;
    document.head.appendChild(style);
  }

  function createBlueprintToolbarIconSvg() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "road-toolbar-tool-icon");
    svg.setAttribute("viewBox", "0 0 44 44");
    svg.setAttribute("width", "42");
    svg.setAttribute("height", "42");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");

    // Trafficity-style colored flat-vector architectural blueprint sheet with a white highway interchange diagram
    svg.innerHTML =
      // Blueprint paper body (with folded top-right corner)
      `<path d="M8 6.5C8 5.12 9.12 4 10.5 4H28.5L36 11.5V37.5C36 38.88 34.88 40 33.5 40H10.5C9.12 40 8 38.88 8 37.5V6.5Z" fill="#2A78BA"/>` +
      // Subtle bottom edge depth
      `<path d="M8 36.5V37.5C8 38.88 9.12 40 10.5 40H33.5C34.88 40 36 38.88 36 37.5V36.5C36 37.88 34.88 39 33.5 39H10.5C9.12 39 8 37.88 8 36.5Z" fill="#1C588C"/>` +
      // Faint blueprint grid lines
      `<path d="M13 8V36M19 8V36M25 8V36M31 14V36M10 14H34M10 20H34M10 26H34M10 32H34" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="0.9"/>` +
      // Folded corner flap
      `<path d="M28.5 4V9.5C28.5 10.6 29.4 11.5 30.5 11.5H36L28.5 4Z" fill="#8CCAF7"/>` +
      // Fold shadow under flap
      `<path d="M28.5 11.5L36 11.5L36 13.3L28.5 11.5Z" fill="#1B5587" fill-opacity="0.45"/>` +
      // Highway interchange drawn in crisp white blueprint ink:
      // Lower vertical highway (split under the bridge)
      `<path d="M22 12V19M22 27V34" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round"/>` +
      // Curved cloverleaf ramps
      `<path d="M22 15.5C26.5 15.5 28.5 18 28.5 23" stroke="#FFFFFF" stroke-opacity="0.88" stroke-width="1.65" stroke-linecap="round"/>` +
      `<path d="M22 30.5C17.5 30.5 15.5 28 15.5 23" stroke="#FFFFFF" stroke-opacity="0.88" stroke-width="1.65" stroke-linecap="round"/>` +
      // Upper horizontal bridge highway (with subtle blue gap outline so overpass reads clearly)
      `<path d="M11.5 23H32.5" stroke="#2A78BA" stroke-width="5.2" stroke-linecap="round"/>` +
      `<path d="M11.5 23H32.5" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round"/>`;
    return svg;
  }

  function buildThumbnailSvg(polylines) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "-0.58 -0.58 1.16 1.16");
    svg.setAttribute("class", "rb-bp-thumb");

    if (Array.isArray(polylines)) {
      const sorted = polylines
        .map((poly) => ({ poly, el: poly.length > 0 ? poly[0][2] || 0 : 0 }))
        .sort((a, b) => a.el - b.el);

      for (const { poly, el } of sorted) {
        if (poly.length < 2) continue;
        const path = document.createElementNS(svgNS, "polyline");
        path.setAttribute("points", poly.map((p) => `${p[0]},${p[1]}`).join(" "));
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", el > 0 ? "var(--selected-outline, #329cc7)" : "currentColor");
        path.setAttribute("stroke-opacity", el > 0 ? "1" : "0.72");
        path.setAttribute("stroke-width", "0.055");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        svg.appendChild(path);
      }
    }
    return svg;
  }

  function ensureFloatingContainers() {
    injectStyles();

    if (!tooltipEl || !document.contains(tooltipEl)) {
      tooltipEl = document.createElement("div");
      tooltipEl.className = "top-pack-progress-inner toolbar-button-tooltip rb-tooltip";
      tooltipEl.textContent = "Road Blueprints (B)";
      document.body.appendChild(tooltipEl);
    }

    if (!trayShellEl || !document.contains(trayShellEl)) {
      trayShellEl = document.createElement("div");
      trayShellEl.className = "rb-tray-anchor";
      trayShellEl.style.display = "none";
      document.body.appendChild(trayShellEl);
    }

    if (!toastEl || !document.contains(toastEl)) {
      toastEl = document.createElement("div");
      toastEl.className = "top-pack-progress-inner toolbar-button-tooltip rb-toast";
      document.body.appendChild(toastEl);
    }
  }

  function showNativeTooltip(anchorEl, text) {
    ensureFloatingContainers();
    tooltipEl.textContent = text;
    tooltipEl.style.display = "block";
    const anchorRect = anchorEl.getBoundingClientRect();
    const tipRect = tooltipEl.getBoundingClientRect();
    tooltipEl.style.left = `${Math.round(anchorRect.left + anchorRect.width / 2 - tipRect.width / 2)}px`;
    tooltipEl.style.top = `${Math.round(anchorRect.top - tipRect.height - 8)}px`;
  }

  function hideNativeTooltip() {
    if (tooltipEl) tooltipEl.style.display = "none";
  }

  function ensureToolbarButtonMounted() {
    const row = getToolbarRow();
    if (!row) return false;

    const existing = row.querySelector('[data-rb-toolbar-btn="true"]');
    if (existing) {
      toolbarBtnWrap = existing;
      toolbarBtnEl = existing.querySelector("button");
      return true;
    }

    injectStyles();
    ensureFloatingContainers();

    const wrap = document.createElement("div");
    wrap.className = "game-multi-button game-multi-button-size-large toolbar-shrinkable-button";
    wrap.setAttribute("data-rb-toolbar-btn", "true");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "game-multi-button-option";

    const square = document.createElement("div");
    square.className = "game-button-icon-square";
    square.style.width = "var(--game-button-icon-square-width, 62px)";
    square.style.height = "var(--game-button-icon-square-height, 62px)";

    const content = document.createElement("div");
    content.className = "game-button-icon-content";
    content.appendChild(createBlueprintToolbarIconSvg());

    square.appendChild(content);
    btn.appendChild(square);
    wrap.appendChild(btn);

    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideNativeTooltip();
      toggleBlueprintTray();
    });
    wrap.addEventListener("mouseenter", () => {
      if (!state.trayOpen) showNativeTooltip(wrap, "Road Blueprints (B)");
    });
    wrap.addEventListener("mouseleave", hideNativeTooltip);

    // Insert right after Keep Clear (at the end of the road tools section, before the divider)
    const keepClearBtn = row.querySelector('[data-tutorial-target="keep-clear"]');
    const keepClearWrap = keepClearBtn ? keepClearBtn.closest(".game-multi-button") : null;
    if (keepClearWrap && keepClearWrap.parentNode === row) {
      row.insertBefore(wrap, keepClearWrap.nextSibling);
    } else {
      const firstDivider = row.querySelector(".road-toolbar-buttons-divider");
      if (firstDivider) row.insertBefore(wrap, firstDivider);
      else row.appendChild(wrap);
    }

    toolbarBtnWrap = wrap;
    toolbarBtnEl = btn;
    syncToolbarButtonState();
    return true;
  }

  function syncToolbarButtonState() {
    if (!toolbarBtnEl) return;
    const active = state.trayOpen || state.mode !== "idle";
    toolbarBtnEl.classList.toggle("game-multi-button-option-selected", active);
  }

  function positionTrayAboveToolbar() {
    if (!trayShellEl) return;
    const chrome = getToolbarChrome();
    if (!chrome) return;
    const rect = chrome.getBoundingClientRect();
    const bottomPx = Math.max(80, Math.round(window.innerHeight - rect.top + 12));
    trayShellEl.style.bottom = `${bottomPx}px`;
    trayShellEl.style.left = `${Math.round(rect.left + rect.width / 2)}px`;
  }

  function renderToast() {
    ensureFloatingContainers();
    if (!state.statusMessage) {
      toastEl.style.display = "none";
      return;
    }
    const chrome = getToolbarChrome();
    const trayVisible = trayShellEl && trayShellEl.style.display !== "none";
    const baseBottom = chrome ? Math.round(window.innerHeight - chrome.getBoundingClientRect().top) : 84;
    toastEl.style.bottom = `${baseBottom + (trayVisible ? 98 : 16)}px`;
    toastEl.textContent = state.statusMessage;
    toastEl.classList.toggle("rb-toast-error", Boolean(state.errorMessage));
    toastEl.style.display = "block";
  }

  function renderTray() {
    ensureFloatingContainers();
    syncToolbarButtonState();

    const gs = getGameState();
    const inWorld = Boolean(gs && gs.saveState && gs.mapContainer);
    if (!inWorld || (!state.trayOpen && state.mode === "idle")) {
      trayShellEl.style.display = "none";
      return;
    }

    positionTrayAboveToolbar();
    trayShellEl.style.display = "block";
    trayShellEl.innerHTML = "";

    const shell = document.createElement("div");
    shell.className = "top-pack-progress-inner top-chrome-control-shell road-toolbar-chrome rb-tray-shell";
    shell.addEventListener("mousedown", (e) => e.stopPropagation());
    shell.addEventListener("click", (e) => e.stopPropagation());

    // --- Mode: Selecting roads ---
    if (state.mode === "selecting") {
      const row = document.createElement("div");
      row.className = "rb-inline-row";

      const txt = document.createElement("span");
      txt.textContent = "Drag a box over roads to save";
      row.appendChild(txt);

      const hint = document.createElement("span");
      hint.className = "rb-label-muted";
      hint.textContent = "Right-click or Esc to cancel";
      row.appendChild(hint);

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "rb-ctrl-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => setMode("idle", { keepTrayOpen: true }));
      row.appendChild(cancelBtn);

      shell.appendChild(row);
      trayShellEl.appendChild(shell);
      return;
    }

    // --- Mode: Naming captured blueprint ---
    if (state.mode === "naming" && state.pendingCapture) {
      const cap = state.pendingCapture;
      const row = document.createElement("div");
      row.className = "rb-inline-row";

      const previewSvg = buildThumbnailSvg(cap.previewPolylines);
      previewSvg.style.width = "32px";
      previewSvg.style.height = "32px";
      row.appendChild(previewSvg);

      const elevText =
        cap.bounds.minElevation === cap.bounds.maxElevation
          ? `L${cap.bounds.minElevation}`
          : `L${cap.bounds.minElevation}–L${cap.bounds.maxElevation}`;
      const meta = document.createElement("span");
      meta.className = "rb-label-muted";
      meta.textContent = `${cap.laneSections.length} lanes · ${elevText}`;
      row.appendChild(meta);

      const input = document.createElement("input");
      input.type = "text";
      input.className = "rb-input";
      input.placeholder = "Blueprint name...";
      input.maxLength = 80;
      row.appendChild(input);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "rb-ctrl-btn rb-primary";
      saveBtn.textContent = "Save";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "rb-ctrl-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => setMode("idle", { keepTrayOpen: true }));

      const doSave = async () => {
        const name = input.value.trim();
        if (!name) {
          input.focus();
          return;
        }
        saveBtn.disabled = true;
        try {
          await saveBlueprintToServer({ name, ...cap });
          state.pendingCapture = null;
          state.mode = "idle";
          await fetchBlueprintList();
          flashToast(`Saved "${name}"`);
        } catch (err) {
          flashToast(`Save failed: ${err.message}`, true);
          saveBtn.disabled = false;
        }
      };

      saveBtn.addEventListener("click", doSave);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          doSave();
        }
      });

      row.appendChild(saveBtn);
      row.appendChild(cancelBtn);
      shell.appendChild(row);
      trayShellEl.appendChild(shell);
      setTimeout(() => input.focus(), 0);
      return;
    }

    // --- Mode: Placing blueprint ---
    if (state.mode === "placing" && state.activeBlueprint) {
      const ev = state.lastEvaluation;
      const row = document.createElement("div");
      row.className = "rb-inline-row";

      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "rb-ctrl-btn";
      backBtn.textContent = "←";
      backBtn.title = "Back to blueprints";
      backBtn.addEventListener("click", () => setMode("idle", { keepTrayOpen: true }));
      row.appendChild(backBtn);

      const title = document.createElement("span");
      title.style.fontWeight = "600";
      title.textContent = state.activeBlueprint.name;
      row.appendChild(title);

      const rotGroup = document.createElement("div");
      rotGroup.className = "rb-seg-group";

      const addSeg = (label, delta, titleTxt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "rb-seg-btn";
        b.textContent = label;
        b.title = titleTxt;
        b.addEventListener("click", () => rotatePlacement(delta));
        rotGroup.appendChild(b);
      };
      addSeg("-90°", -90, "Rotate -90° (Q)");
      addSeg("-15°", -15, "Rotate -15° (Shift+R)");

      const degVal = document.createElement("span");
      degVal.className = "rb-seg-value";
      degVal.textContent = `${state.rotationDeg}°`;
      rotGroup.appendChild(degVal);

      addSeg("+15°", 15, "Rotate +15° (R)");
      addSeg("+90°", 90, "Rotate +90° (E)");
      row.appendChild(rotGroup);

      if (state.placingBusy) {
        const busySpan = document.createElement("span");
        busySpan.className = "rb-cost-text";
        if (state.buildProgress && state.buildProgress.total > 0) {
          const pct = Math.round((state.buildProgress.done / state.buildProgress.total) * 100);
          busySpan.textContent = `Building ${pct}% (${state.buildProgress.done}/${state.buildProgress.total})`;
        } else {
          busySpan.textContent = "Building...";
        }
        row.appendChild(busySpan);
      } else if (ev) {
        const statusSpan = document.createElement("span");
        if (ev.isBlocked) {
          statusSpan.className = "rb-blocked-text";
          statusSpan.textContent = ev.blockedReason || "Blocked";
        } else {
          statusSpan.className = "rb-cost-text";
          statusSpan.textContent = ev.unlimited ? "Free" : formatMoney(ev.cost);
        }
        row.appendChild(statusSpan);
      }

      const hint = document.createElement("span");
      hint.className = "rb-label-muted";
      hint.textContent = "R/Q/E rotate · Shift+Click stamp";
      row.appendChild(hint);

      shell.appendChild(row);
      trayShellEl.appendChild(shell);
      return;
    }

    // --- Mode: Inline renaming an existing blueprint ---
    if (state.renamingId) {
      const target = state.blueprints.find((b) => b.id === state.renamingId);
      if (target) {
        const row = document.createElement("div");
        row.className = "rb-inline-row";

        const lbl = document.createElement("span");
        lbl.className = "rb-label-muted";
        lbl.textContent = "Rename:";
        row.appendChild(lbl);

        const input = document.createElement("input");
        input.type = "text";
        input.className = "rb-input";
        input.value = target.name;
        input.maxLength = 80;
        row.appendChild(input);

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "rb-ctrl-btn rb-primary";
        saveBtn.textContent = "Save";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "rb-ctrl-btn";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", () => {
          state.renamingId = null;
          renderTray();
        });

        const commit = async () => {
          const next = input.value.trim();
          if (!next || next === target.name) {
            state.renamingId = null;
            renderTray();
            return;
          }
          saveBtn.disabled = true;
          try {
            await renameBlueprintOnServer(target.id, next);
            state.renamingId = null;
            await fetchBlueprintList();
          } catch (err) {
            flashToast(`Rename failed: ${err.message}`, true);
            saveBtn.disabled = false;
          }
        };

        saveBtn.addEventListener("click", commit);
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            state.renamingId = null;
            renderTray();
          }
        });

        row.appendChild(saveBtn);
        row.appendChild(cancelBtn);
        shell.appendChild(row);
        trayShellEl.appendChild(shell);
        setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
        return;
      }
      state.renamingId = null;
    }

    // --- Mode: Idle Tray (Save button + horizontal blueprint tiles) ---
    const saveTile = document.createElement("button");
    saveTile.type = "button";
    saveTile.className = "rb-bp-tile";
    saveTile.style.width = "66px";
    saveTile.innerHTML =
      `<svg class="rb-bp-thumb" viewBox="0 0 36 36" fill="none">` +
      `<rect x="6" y="6" width="24" height="24" rx="4" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3.5 2.5" opacity="0.7"/>` +
      `<path d="M18 12v12M12 18h12" stroke="var(--selected-outline, #329cc7)" stroke-width="2.4" stroke-linecap="round"/>` +
      `</svg>` +
      `<div class="rb-bp-name">Save new</div>`;
    saveTile.addEventListener("click", () => startSelectionMode());
    saveTile.addEventListener("mouseenter", () =>
      showNativeTooltip(saveTile, "Capture roads into a new blueprint")
    );
    saveTile.addEventListener("mouseleave", hideNativeTooltip);
    shell.appendChild(saveTile);

    const divider = document.createElement("div");
    divider.className = "road-toolbar-buttons-divider";
    divider.style.height = "46px";
    shell.appendChild(divider);

    const strip = document.createElement("div");
    strip.className = "rb-tray-strip";

    if (state.loadingList && state.blueprints.length === 0) {
      const empty = document.createElement("div");
      empty.className = "rb-tray-empty";
      empty.textContent = "Loading...";
      strip.appendChild(empty);
    } else if (state.blueprints.length === 0) {
      const empty = document.createElement("div");
      empty.className = "rb-tray-empty";
      empty.textContent = "No blueprints yet — click Save new to capture an interchange";
      strip.appendChild(empty);
    } else {
      for (const bp of state.blueprints) {
        strip.appendChild(buildBlueprintTile(bp));
      }
    }

    shell.appendChild(strip);
    trayShellEl.appendChild(shell);
  }

  function buildBlueprintTile(bp) {
    const tile = document.createElement("div");
    tile.className = "rb-bp-tile";
    tile.setAttribute("role", "button");
    tile.tabIndex = 0;

    tile.appendChild(buildThumbnailSvg(bp.previewPolylines));

    const nameEl = document.createElement("div");
    nameEl.className = "rb-bp-name";
    nameEl.textContent = bp.name;
    tile.appendChild(nameEl);

    const actions = document.createElement("div");
    actions.className = "rb-bp-actions";

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "rb-mini-icon-btn";
    renameBtn.textContent = "✎";
    renameBtn.title = "Rename";
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideNativeTooltip();
      state.renamingId = bp.id;
      renderTray();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "rb-mini-icon-btn rb-danger";
    delBtn.textContent = "×";
    delBtn.title = "Delete";
    delBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      hideNativeTooltip();
      try {
        await deleteBlueprintOnServer(bp.id);
        await fetchBlueprintList();
        flashToast(`Deleted "${bp.name}"`);
      } catch (err) {
        flashToast(`Delete failed: ${err.message}`, true);
      }
    });

    actions.appendChild(renameBtn);
    actions.appendChild(delBtn);
    tile.appendChild(actions);

    const b = bp.bounds || {};
    const elevText =
      b.minElevation === b.maxElevation
        ? `L${b.minElevation ?? 0}`
        : `L${b.minElevation ?? 0}–L${b.maxElevation ?? 0}`;
    const tipText = `${bp.name} (${bp.laneSectionCount || 0} lanes · ${elevText})`;

    tile.addEventListener("click", () => {
      hideNativeTooltip();
      startPlacementMode(bp);
    });
    tile.addEventListener("mouseenter", () => showNativeTooltip(tile, tipText));
    tile.addEventListener("mouseleave", hideNativeTooltip);

    return tile;
  }

  // ---------------------------------------------------------------------------
  // Canvas & Keyboard Event Wiring
  // ---------------------------------------------------------------------------
  function isEventOnGameCanvas(target) {
    const canvas = getGameCanvas();
    return Boolean(canvas && target === canvas);
  }

  function onPointerDownCapture(e) {
    // Auto-close the blueprint tray when clicking anywhere outside the tray & toolbar button
    if (state.trayOpen && state.mode === "idle") {
      const target = e.target;
      const inTray = Boolean(trayShellEl && target instanceof Node && trayShellEl.contains(target));
      const inBtn = Boolean(
        toolbarBtnWrap && target instanceof Node && toolbarBtnWrap.contains(target)
      );
      if (!inTray && !inBtn) {
        setMode("idle", { keepTrayOpen: false });
      }
      return;
    }

    if (state.mode !== "selecting" && state.mode !== "placing") return;
    if (!isEventOnGameCanvas(e.target)) return;

    if (e.button === 2) {
      state.rightDownPos = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.button !== 0) return;

    const canvas = getGameCanvas();
    const pos = getCanvasLocalCoords(canvas, e.clientX, e.clientY);

    if (state.mode === "selecting") {
      e.preventDefault();
      e.stopPropagation();
      state.dragStartScreen = pos;
      state.dragCurrentScreen = pos;
      drawSelectionOverlay();
      return;
    }

    if (state.mode === "placing") {
      e.preventDefault();
      e.stopPropagation();
      state.mouseScreen = pos;
      confirmPlacementAtCursor(e.shiftKey);
    }
  }

  function onPointerMoveCapture(e) {
    const canvas = getGameCanvas();
    if (canvas) {
      state.mouseScreen = getCanvasLocalCoords(canvas, e.clientX, e.clientY);
    }

    if (state.mode === "selecting" && state.dragStartScreen) {
      e.preventDefault();
      e.stopPropagation();
      state.dragCurrentScreen = state.mouseScreen;
      drawSelectionOverlay();
      return;
    }

    if (state.mode === "placing") {
      schedulePlacementPreview(false);
    }
  }

  function onPointerUpCapture(e) {
    if (e.button === 2 && state.rightDownPos) {
      const dist = Math.hypot(e.clientX - state.rightDownPos.x, e.clientY - state.rightDownPos.y);
      state.rightDownPos = null;
      if (dist < 6 && (state.mode === "selecting" || state.mode === "placing")) {
        e.preventDefault();
        e.stopPropagation();
        setMode("idle", { keepTrayOpen: false });
        return;
      }
    }

    if (state.mode === "selecting" && e.button === 0 && state.dragStartScreen) {
      e.preventDefault();
      e.stopPropagation();

      const canvas = getGameCanvas();
      const endPos = canvas
        ? getCanvasLocalCoords(canvas, e.clientX, e.clientY)
        : state.dragCurrentScreen;
      const startPos = state.dragStartScreen;
      state.dragStartScreen = null;
      state.dragCurrentScreen = null;
      clearOverlayCanvas();

      const gs = getGameState();
      if (!gs || !endPos) {
        setMode("idle", { keepTrayOpen: true });
        return;
      }

      const w1 = screenToWorld(gs, Math.min(startPos.x, endPos.x), Math.min(startPos.y, endPos.y));
      const w2 = screenToWorld(gs, Math.max(startPos.x, endPos.x), Math.max(startPos.y, endPos.y));
      const matched = findLaneSectionsInWorldRect(
        gs,
        Math.min(w1.x, w2.x),
        Math.min(w1.y, w2.y),
        Math.max(w1.x, w2.x),
        Math.max(w1.y, w2.y)
      );

      if (matched.length === 0) {
        flashToast("No roads found in selection box.", true);
        setMode("idle", { keepTrayOpen: true });
        return;
      }

      const captured = captureBlueprintFromLaneSections(gs, matched);
      state.pendingCapture = captured;
      setMode("naming");
    }
  }

  function onWheelCapture(e) {
    if (state.mode !== "placing") return;
    if (e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 5 : 15;
      rotatePlacement(e.deltaY > 0 ? step : -step);
    } else {
      setTimeout(() => schedulePlacementPreview(true), 16);
    }
  }

  function onKeyDownCapture(e) {
    if (isEditableTarget(e.target)) {
      if (e.key === "Escape" && (state.mode === "naming" || state.renamingId)) {
        e.preventDefault();
        e.stopPropagation();
        state.renamingId = null;
        setMode("idle", { keepTrayOpen: true });
      }
      return;
    }

    if (e.key === "Escape") {
      if (state.mode !== "idle" || state.trayOpen) {
        e.preventDefault();
        e.stopPropagation();
        setMode("idle", { keepTrayOpen: false });
        return;
      }
    }

    if (state.mode === "placing" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "r") {
        e.preventDefault();
        e.stopPropagation();
        rotatePlacement(e.shiftKey ? -15 : 15);
        return;
      }
      if (k === "q") {
        e.preventDefault();
        e.stopPropagation();
        rotatePlacement(-90);
        return;
      }
      if (k === "e") {
        e.preventDefault();
        e.stopPropagation();
        rotatePlacement(90);
        return;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Keybinds Integration & Lifecycle Sync
  // ---------------------------------------------------------------------------
  const keybindsModEnabled =
    Array.isArray(api.mods) && api.mods.some((m) => m.id === "keybinds" && m.enabled);

  if (keybindsModEnabled) {
    const register = (def) => {
      if (api.keybinds && typeof api.keybinds.registerAction === "function") {
        api.keybinds.registerAction(def);
      } else {
        api._pendingKeybindActions = api._pendingKeybindActions || [];
        api._pendingKeybindActions.push(def);
      }
    };

    register({
      id: "road-blueprints:togglePanel",
      modId: MOD_ID,
      category: "tools",
      label: "Toggle Road Blueprints",
      presets: { trafficityPlus: "b", reimagined: "b" },
      run: () => toggleBlueprintTray(),
    });

    const inputGuard = {
      shouldYieldKeyDown(event) {
        if (state.mode !== "placing" && state.mode !== "selecting") return false;
        if (event.key === "Escape") return true;
        if (state.mode === "placing" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const k = event.key.toLowerCase();
          return k === "r" || k === "q" || k === "e";
        }
        return false;
      },
      shouldYieldWheel() {
        return state.mode === "placing";
      },
    };
    if (api.keybinds && typeof api.keybinds.registerInputGuard === "function") {
      api.keybinds.registerInputGuard(inputGuard);
    } else {
      api._pendingKeybindInputGuards = api._pendingKeybindInputGuards || [];
      api._pendingKeybindInputGuards.push(inputGuard);
    }
  } else {
    window.addEventListener("keydown", (e) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (isEditableTarget(e.target)) return;
      if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleBlueprintTray();
      }
    });
  }

  window.addEventListener("pointerdown", onPointerDownCapture, true);
  window.addEventListener("pointermove", onPointerMoveCapture, true);
  window.addEventListener("pointerup", onPointerUpCapture, true);
  window.addEventListener("wheel", onWheelCapture, { capture: true, passive: false });
  window.addEventListener("keydown", onKeyDownCapture, true);
  window.addEventListener("resize", () => {
    if (state.trayOpen) positionTrayAboveToolbar();
  });

  function syncWithGameUi() {
    const gs = getGameState();
    const inWorld = Boolean(gs && gs.saveState && gs.mapContainer);

    if (!inWorld) {
      if (state.trayOpen || state.mode !== "idle") {
        setMode("idle", { keepTrayOpen: false });
      }
      hideNativeTooltip();
      return;
    }

    ensureToolbarButtonMounted();

    // If user switched to any vanilla tool (road placement, grid, roundabout, delete, etc.),
    // automatically exit blueprint mode just like switching between native tools.
    if (
      (state.trayOpen || state.mode !== "idle") &&
      gs.cursorMode &&
      gs.cursorMode.mode &&
      gs.cursorMode.mode !== "default"
    ) {
      setMode("idle", { keepTrayOpen: false });
    } else if (state.trayOpen) {
      positionTrayAboveToolbar();
    }
  }

  function startToolbarObserver() {
    if (toolbarObserver) return;
    toolbarObserver = new MutationObserver(() => {
      if (getToolbarRow() && !document.querySelector('[data-rb-toolbar-btn="true"]')) {
        ensureToolbarButtonMounted();
      }
    });
    toolbarObserver.observe(document.body, { childList: true, subtree: true });
  }

  if (typeof api.onGameReady === "function") {
    api.onGameReady(() => {
      ensureFloatingContainers();
      startToolbarObserver();
      syncWithGameUi();
      fetchBlueprintList();
    });
  }
  setInterval(syncWithGameUi, 250);

  api._roadBlueprintsActive = false;
  api._roadBlueprintsTick = (gs) => {
    if (state.mode === "placing" && state.activeBlueprint) {
      updatePreviewTransformNow(gs);
    }
  };

  api.roadBlueprints = {
    openPanel: openBlueprintTray,
    startSelection: startSelectionMode,
    cancel: () => setMode("idle", { keepTrayOpen: false }),
    getState: () => ({ ...state }),
  };

  console.log("[road-blueprints] Mod client initialized (native bottom-bar UI).");
})();
