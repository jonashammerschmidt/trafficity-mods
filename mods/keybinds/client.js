const MOD_ID = "keybinds";

const PRESETS = {
  trafficityPlus: {
    id: "trafficityPlus",
    label: "Trafficity+",
    description: "Default Trafficity bindings plus shortcuts for additional roads, tools, and options.",
    wheelElevationModifier: "alt",
    escapeCancelsTool: true,
  },
  reimagined: {
    id: "reimagined",
    label: "Reimagined",
    description: "Number keys 1–0 for roads & tools, F to delete, R for curve/tool mode, E to cycle variants, +/− for speed.",
    wheelElevationModifier: "alt",
    escapeCancelsTool: true,
  },
};

const PRESET_ORDER = ["trafficityPlus", "reimagined"];

const WHEEL_MODIFIER_OPTIONS = [
  { id: "alt", label: "Alt + Wheel" },
  { id: "shift", label: "Shift + Wheel" },
  { id: "off", label: "Off" },
];

const CATEGORIES = [
  { id: "hotbar", label: "Roads & tools" },
  { id: "tools", label: "Delete & map tools" },
  { id: "options", label: "Placement & tool options" },
  { id: "simulation", label: "Simulation speed" },
  { id: "camera", label: "Camera" },
];

const HELD_VANILLA_ACTIONS = new Set([
  "panUp",
  "panDown",
  "panLeft",
  "panRight",
  "zoomIn",
  "zoomOut",
  "disableSnapping",
]);

const ROAD_DEFINITIONS_BY_KEY = {
  "road.singleLane": "Single lane",
  "road.twoLane": "Two lane road",
  "road.fourLane": "Four lane road",
  "road.sixLane": "Six lane road",
  "road.twoLaneOneWay": "Two lane one way road",
  "road.threeLaneOneWay": "Three lane one way road",
};

const AREA_DELETE_SHAPES = ["rectangle", "smallBrush", "largeBrush"];
const AREA_DELETE_SCOPES = ["lanes", "road"];
const GRID_DENSITIES = ["narrow", "medium", "wide"];
const GRID_BLOCK_FLOWS = ["one-way", "two-way"];
const ROUNDABOUT_SIZES = ["small", "medium", "large"];
const DELETE_ELEVATION_FILTERS = ["all", "0", "1", "2", "3"];
const MAX_ROAD_ELEVATION = 3;

function selectRoadByName(gs, name) {
  const defs = gs.saveState && gs.saveState.roadDefinitions;
  if (!Array.isArray(defs) || defs.length === 0) return;
  const def = defs.find((d) => d.name === name);
  if (!def) return;
  gs.setCursorMode({ mode: "road placement", roadDefinitionName: def.name, startPoint: null });
}

function cycleRoadDefinition(gs, delta) {
  const defs = gs.saveState && gs.saveState.roadDefinitions;
  if (!Array.isArray(defs) || defs.length === 0) return;
  const cur = gs.cursorMode;
  const idx =
    cur && cur.mode === "road placement"
      ? defs.findIndex((d) => d.name === cur.roadDefinitionName)
      : -1;
  const nextIdx = idx === -1 ? 0 : (idx + delta + defs.length) % defs.length;
  gs.setCursorMode({ mode: "road placement", roadDefinitionName: defs[nextIdx].name, startPoint: null });
}

function toggleDeleteTool(gs) {
  const cur = gs.cursorMode;
  if (cur && cur.mode === "rectangle delete") {
    gs.setCursorMode(cur.prevCursorMode || { mode: "default" });
  } else {
    gs.setCursorMode({
      mode: "rectangle delete",
      prevCursorMode: cur,
      dragStartWorld: null,
      dragCurrentWorld: null,
      brushStrokeWorld: [],
      highlightedBuildingIds: new Set(),
      highlightedLaneSectionRanges: {},
    });
  }
}

function toggleEraseTrafficTool(gs) {
  const cur = gs.cursorMode;
  if (cur && cur.mode === "traffic eraser") {
    gs.setCursorMode(cur.prevCursorMode || { mode: "default" });
  } else {
    gs.setCursorMode({ mode: "traffic eraser", prevCursorMode: cur });
  }
}

function toggleUnlockTiles(gs) {
  const cur = gs.cursorMode;
  if (cur && cur.mode === "unlock tiles") {
    gs.setCursorMode({ mode: "default" });
  } else {
    gs.setCursorMode({ mode: "unlock tiles" });
  }
}

function enterRoundaboutTool(gs) {
  const zoom = gs.saveState.cameraZoom || 1;
  const x = (gs.mousePosition.x - gs.mapContainer.position.x) / zoom;
  const y = (gs.mousePosition.y - gs.mapContainer.position.y) / zoom;
  gs.setCursorMode({
    mode: "place roundabout",
    roundaboutCenter: { x, y },
    highlightedBuildingIds: new Set(),
    highlightedLaneSectionRanges: {},
  });
}

function cycleBuildMode(gs, api) {
  const mode = gs.cursorMode && gs.cursorMode.mode;
  const ss = gs.saveState;
  if (mode === "rectangle delete") {
    const idx = AREA_DELETE_SHAPES.indexOf(ss.areaDeleteShape);
    ss.areaDeleteShape = AREA_DELETE_SHAPES[(idx + 1) % AREA_DELETE_SHAPES.length];
    if (typeof api._resetAreaDeleteInteraction === "function") api._resetAreaDeleteInteraction(gs);
    gs.requestUiRefresh();
    return;
  }
  if (mode === "place roundabout") {
    if (typeof ss.roundaboutLaneCount === "number" && ss.roundaboutLaneCount >= 1 && !ROUNDABOUT_SIZES.includes(ss.roundaboutSize)) {
      ss.roundaboutLaneCount = (ss.roundaboutLaneCount % 3) + 1;
    } else {
      const idx = ROUNDABOUT_SIZES.indexOf(ss.roundaboutSize);
      ss.roundaboutSize = ROUNDABOUT_SIZES[(idx + 1) % ROUNDABOUT_SIZES.length];
      if (typeof ss.roundaboutLaneCount === "number") {
        ss.roundaboutLaneCount = (ss.roundaboutLaneCount % 3) + 1;
      }
    }
    gs.requestUiRefresh();
    return;
  }
  if (mode === "grid") {
    const idx = GRID_DENSITIES.indexOf(ss.gridPlacementDensity);
    ss.gridPlacementDensity = GRID_DENSITIES[(idx + 1) % GRID_DENSITIES.length];
    gs.requestUiRefresh();
    return;
  }
  ss.roadPlacementMode = ss.roadPlacementMode === "straight" ? "curvy" : "straight";
  gs.requestUiRefresh();
}

function cycleVariantOrScope(gs, api, delta) {
  const mode = gs.cursorMode && gs.cursorMode.mode;
  const ss = gs.saveState;
  if (mode === "rectangle delete") {
    const idx = AREA_DELETE_SCOPES.indexOf(ss.areaDeleteScope);
    ss.areaDeleteScope = AREA_DELETE_SCOPES[(idx + 1) % AREA_DELETE_SCOPES.length];
    if (typeof api._resetAreaDeleteInteraction === "function") api._resetAreaDeleteInteraction(gs);
    gs.requestUiRefresh();
    return;
  }
  if (mode === "grid") {
    const idx = GRID_BLOCK_FLOWS.indexOf(ss.gridPlacementBlockFlow);
    ss.gridPlacementBlockFlow = GRID_BLOCK_FLOWS[(idx + 1) % GRID_BLOCK_FLOWS.length];
    gs.requestUiRefresh();
    return;
  }
  cycleRoadDefinition(gs, delta);
}

function stepElevation(gs, delta) {
  const mode = gs.cursorMode && gs.cursorMode.mode;
  const ss = gs.saveState;
  if (mode === "rectangle delete") {
    const cur = String(ss.rectangleDeleteElevationFilter ?? "all");
    const idx = DELETE_ELEVATION_FILTERS.indexOf(cur);
    const nextIdx = Math.max(0, Math.min(DELETE_ELEVATION_FILTERS.length - 1, (idx === -1 ? 0 : idx) + delta));
    ss.rectangleDeleteElevationFilter = DELETE_ELEVATION_FILTERS[nextIdx];
    gs.requestUiRefresh();
    return;
  }
  const curElev = Number(ss.roadPlacementElevation || 0);
  const nextElev = Math.max(0, Math.min(MAX_ROAD_ELEVATION, curElev + delta));
  if (nextElev !== curElev) {
    ss.roadPlacementElevation = nextElev;
    gs.requestUiRefresh();
  }
}

function getAvailableSpeeds(api) {
  if (api.simSpeedMod && Array.isArray(api.simSpeedMod.speeds) && api.simSpeedMod.speeds.length > 0) {
    return api.simSpeedMod.speeds;
  }
  return [1, 2];
}

function stepSimSpeed(gs, api, delta) {
  const speeds = getAvailableSpeeds(api);
  const current = api.getSimSpeed();
  let idx = speeds.indexOf(current);
  if (idx === -1) {
    idx = speeds.findIndex((s) => s >= current);
    if (idx === -1) idx = speeds.length - 1;
  }
  const nextIdx = Math.max(0, Math.min(speeds.length - 1, idx + delta));
  api.setSimSpeed(speeds[nextIdx], { unpause: true });
}

const BUILTIN_ACTIONS = [
  // Roads & tools
  {
    id: "road.singleLane",
    category: "hotbar",
    label: "Single lane",
    presets: { trafficityPlus: "", reimagined: "1" },
    run: (gs) => selectRoadByName(gs, ROAD_DEFINITIONS_BY_KEY["road.singleLane"]),
  },
  {
    id: "road.twoLane",
    category: "hotbar",
    label: "Two-lane road",
    presets: { trafficityPlus: "", reimagined: "2" },
    run: (gs) => selectRoadByName(gs, ROAD_DEFINITIONS_BY_KEY["road.twoLane"]),
  },
  {
    id: "road.fourLane",
    category: "hotbar",
    label: "Four-lane road",
    presets: { trafficityPlus: "", reimagined: "3" },
    run: (gs) => selectRoadByName(gs, ROAD_DEFINITIONS_BY_KEY["road.fourLane"]),
  },
  {
    id: "road.sixLane",
    category: "hotbar",
    label: "Six-lane road",
    presets: { trafficityPlus: "", reimagined: "4" },
    run: (gs) => selectRoadByName(gs, ROAD_DEFINITIONS_BY_KEY["road.sixLane"]),
  },
  {
    id: "road.twoLaneOneWay",
    category: "hotbar",
    label: "Two-lane one-way road",
    presets: { trafficityPlus: "", reimagined: "5" },
    run: (gs) => selectRoadByName(gs, ROAD_DEFINITIONS_BY_KEY["road.twoLaneOneWay"]),
  },
  {
    id: "road.threeLaneOneWay",
    category: "hotbar",
    label: "Three-lane one-way road",
    presets: { trafficityPlus: "", reimagined: "6" },
    run: (gs) => selectRoadByName(gs, ROAD_DEFINITIONS_BY_KEY["road.threeLaneOneWay"]),
  },
  {
    id: "tool.grid",
    category: "hotbar",
    labelKey: "toolbar.grid",
    label: "Grid",
    presets: { trafficityPlus: "g", reimagined: "7" },
    run: (gs) => gs.setCursorMode({ mode: "grid", firstPoint: null, secondPoint: null }),
  },
  {
    id: "tool.trafficLights",
    category: "hotbar",
    labelKey: "toolbar.trafficLights",
    label: "Traffic lights",
    presets: { trafficityPlus: "t", reimagined: "8" },
    run: (gs) => gs.setCursorMode({ mode: "intersection placement" }),
  },
  {
    id: "tool.roundabout",
    category: "hotbar",
    labelKey: "toolbar.roundabout",
    label: "Roundabout",
    presets: { trafficityPlus: "o", reimagined: "9" },
    run: (gs) => enterRoundaboutTool(gs),
  },
  {
    id: "tool.keepClear",
    category: "hotbar",
    labelKey: "toolbar.keepClear",
    label: "Keep clear",
    presets: { trafficityPlus: "k", reimagined: "0" },
    run: (gs) => gs.setCursorMode({ mode: "keep clear" }),
  },

  // Delete & map tools
  {
    id: "tool.delete",
    category: "tools",
    labelKey: "toolbar.deleteRoadsBuildings",
    label: "Delete roads & buildings",
    presets: { trafficityPlus: "delete", reimagined: "f" },
    run: (gs) => toggleDeleteTool(gs),
  },
  {
    id: "tool.eraseTraffic",
    category: "tools",
    labelKey: "toolbar.eraseTraffic",
    label: "Erase traffic",
    presets: { trafficityPlus: "shift+delete", reimagined: "shift+f" },
    run: (gs) => toggleEraseTrafficTool(gs),
  },
  {
    id: "tool.unlockTiles",
    category: "tools",
    labelKey: "toolbar.unlockTiles",
    label: "Unlock tiles",
    presets: { trafficityPlus: "u", reimagined: "u" },
    run: (gs) => toggleUnlockTiles(gs),
  },
  {
    id: "tool.cancel",
    category: "tools",
    label: "Deselect tool",
    presets: { trafficityPlus: "q", reimagined: "q" },
    run: (gs) => gs.setCursorMode({ mode: "default" }),
  },

  // Placement & tool options
  {
    id: "option.buildMode",
    category: "options",
    labelKey: "keyBinding.toggleCurveMode",
    label: "Toggle curve mode",
    presets: { trafficityPlus: "e", reimagined: "r" },
    run: (gs, api) => cycleBuildMode(gs, api),
  },
  {
    id: "option.variantNext",
    category: "options",
    label: "Next road / delete scope / block flow",
    presets: { trafficityPlus: "tab", reimagined: "e" },
    run: (gs, api) => cycleVariantOrScope(gs, api, 1),
  },
  {
    id: "option.variantPrev",
    category: "options",
    label: "Previous road",
    presets: { trafficityPlus: "shift+tab", reimagined: "shift+e" },
    run: (gs, api) => cycleVariantOrScope(gs, api, -1),
  },
  {
    id: "option.elevationUp",
    category: "options",
    labelKey: "keyBinding.elevationUp",
    label: "Elevation up",
    presets: { trafficityPlus: "r", reimagined: "pageup" },
    run: (gs) => stepElevation(gs, 1),
  },
  {
    id: "option.elevationDown",
    category: "options",
    labelKey: "keyBinding.elevationDown",
    label: "Elevation down",
    presets: { trafficityPlus: "f", reimagined: "pagedown" },
    run: (gs) => stepElevation(gs, -1),
  },
  {
    id: "option.toggleSnapping",
    category: "options",
    labelKey: "toolbar.angleSnapping",
    label: "Angle snapping",
    presets: { trafficityPlus: "c", reimagined: "c" },
    run: (gs) => {
      gs.saveState.angleSnappingEnabled = !gs.saveState.angleSnappingEnabled;
      gs.requestUiRefresh();
    },
  },
  {
    id: "disableSnapping",
    category: "options",
    labelKey: "keyBinding.disableSnapping",
    label: "Disable angle snapping (hold)",
    held: true,
    presets: { trafficityPlus: "shift", reimagined: "shift" },
  },

  // Simulation speed
  {
    id: "sim.togglePause",
    category: "simulation",
    labelKey: "keyBinding.togglePause",
    label: "Pause / resume",
    presets: { trafficityPlus: " ", reimagined: " " },
    run: (gs, api) => api.setPaused(!api.isPaused()),
  },
  {
    id: "sim.speedUp",
    category: "simulation",
    label: "Speed up",
    presets: { trafficityPlus: "+", reimagined: "+" },
    run: (gs, api) => stepSimSpeed(gs, api, 1),
  },
  {
    id: "sim.speedDown",
    category: "simulation",
    label: "Speed down",
    presets: { trafficityPlus: "-", reimagined: "-" },
    run: (gs, api) => stepSimSpeed(gs, api, -1),
  },
  {
    id: "sim.speed1x",
    category: "simulation",
    labelKey: "keyBinding.speedNormal",
    label: "Normal speed",
    presets: { trafficityPlus: "1", reimagined: "" },
    run: (gs, api) => api.setSimSpeed(1, { unpause: true }),
  },
  {
    id: "sim.speed2x",
    category: "simulation",
    labelKey: "keyBinding.speedFast",
    label: "Fast speed",
    presets: { trafficityPlus: "2", reimagined: "" },
    run: (gs, api) => api.setSimSpeed(2, { unpause: true }),
  },

  // Camera
  {
    id: "panUp",
    category: "camera",
    labelKey: "keyBinding.panUp",
    label: "Pan up",
    held: true,
    presets: { trafficityPlus: "w", reimagined: "w" },
  },
  {
    id: "panDown",
    category: "camera",
    labelKey: "keyBinding.panDown",
    label: "Pan down",
    held: true,
    presets: { trafficityPlus: "s", reimagined: "s" },
  },
  {
    id: "panLeft",
    category: "camera",
    labelKey: "keyBinding.panLeft",
    label: "Pan left",
    held: true,
    presets: { trafficityPlus: "a", reimagined: "a" },
  },
  {
    id: "panRight",
    category: "camera",
    labelKey: "keyBinding.panRight",
    label: "Pan right",
    held: true,
    presets: { trafficityPlus: "d", reimagined: "d" },
  },
  {
    id: "zoomIn",
    category: "camera",
    labelKey: "keyBinding.zoomIn",
    label: "Zoom in",
    held: true,
    presets: { trafficityPlus: "x", reimagined: "x" },
  },
  {
    id: "zoomOut",
    category: "camera",
    labelKey: "keyBinding.zoomOut",
    label: "Zoom out",
    held: true,
    presets: { trafficityPlus: "z", reimagined: "z" },
  },
];

// --- Key Combo Formatting & Matching ---

const MODIFIER_KEYS = new Set(["shift", "control", "alt", "meta", "os", "altgraph"]);
const UNBINDABLE_KEYS = new Set(["escape", "meta", "os", "contextmenu", "dead", "unidentified", "process"]);

function normalizeSingleKey(rawKey) {
  if (!rawKey) return "";
  const k = rawKey.toLowerCase();
  if (k === "add") return "+";
  if (k === "subtract") return "-";
  return k;
}

function normalizeCombo(combo) {
  if (!combo || typeof combo !== "string") return "";
  if (combo === " ") return " ";
  const trimmed = combo.trim();
  if (!trimmed) return "";
  const parts = trimmed.split("+");
  // Handle literal "+" key (e.g. "+" or "ctrl++")
  if (trimmed === "+") return "+";
  if (trimmed.endsWith("++")) {
    const mods = parts.slice(0, -2).map((p) => p.toLowerCase());
    return formatCanonicalCombo(mods, "+");
  }
  const key = normalizeSingleKey(parts[parts.length - 1]);
  const mods = parts.slice(0, -1).map((p) => p.toLowerCase());
  return formatCanonicalCombo(mods, key);
}

function formatCanonicalCombo(mods, key) {
  const ordered = [];
  if (mods.includes("ctrl") || mods.includes("control")) ordered.push("ctrl");
  if (mods.includes("alt")) ordered.push("alt");
  if (mods.includes("shift")) ordered.push("shift");
  if (!key) return "";
  return ordered.length ? `${ordered.join("+")}+${key}` : key;
}

function comboFromKeyboardEvent(e, heldOnly = false) {
  const key = normalizeSingleKey(e.key);
  if (!key || UNBINDABLE_KEYS.has(key)) return null;
  if (heldOnly) {
    if (key === "control" || key === "alt" || key === "shift" || !MODIFIER_KEYS.has(key)) {
      return key;
    }
    return null;
  }
  if (MODIFIER_KEYS.has(key)) return null;
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  // Don't require Shift modifier for shifted symbol keys like "+" or "?"
  const isShiftedSymbol = key === "+" || key === "?" || key === "!";
  if (e.shiftKey && !isShiftedSymbol) mods.push("shift");
  return formatCanonicalCombo(mods, key);
}

function eventMatchesCombo(e, combo) {
  if (!combo) return false;
  const norm = normalizeCombo(combo);
  if (!norm) return false;

  // Special case: bare space
  if (norm === " ") {
    return e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
  }

  let reqCtrl = false;
  let reqAlt = false;
  let reqShift = false;
  let mainKey = norm;

  if (norm !== "+") {
    const tokens = norm.endsWith("++")
      ? [...norm.slice(0, -2).split("+"), "+"]
      : norm.split("+");
    mainKey = tokens[tokens.length - 1];
    for (let i = 0; i < tokens.length - 1; i++) {
      if (tokens[i] === "ctrl") reqCtrl = true;
      else if (tokens[i] === "alt") reqAlt = true;
      else if (tokens[i] === "shift") reqShift = true;
    }
  }

  if ((e.ctrlKey || e.metaKey) !== reqCtrl) return false;
  if (e.altKey !== reqAlt) return false;

  const evKey = normalizeSingleKey(e.key);
  // Support numpad + / - and main keyboard + / - (even when + needs Shift on US/DE layouts)
  if (mainKey === "+") {
    return (evKey === "+" || e.code === "NumpadAdd" || e.code === "BracketRight" && evKey === "+");
  }
  if (mainKey === "-") {
    return (evKey === "-" || e.code === "NumpadSubtract") && e.shiftKey === reqShift;
  }

  if (e.shiftKey !== reqShift) return false;
  if (evKey === mainKey) return true;
  if (/^[0-9]$/.test(mainKey) && e.code === `Digit${mainKey}`) return true;
  return false;
}

const KEY_LABELS = {
  " ": "Space",
  shift: "Shift",
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  tab: "Tab",
  enter: "Enter",
  backspace: "Backspace",
  delete: "Del",
  insert: "Ins",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  "+": "+",
  "-": "-",
};

function formatComboLabel(combo) {
  if (!combo) return "—";
  if (combo === " ") return "Space";
  const norm = normalizeCombo(combo);
  if (!norm) return "—";
  const tokens =
    norm === "+"
      ? ["+"]
      : norm.endsWith("++")
        ? [...norm.slice(0, -2).split("+"), "+"]
        : norm.split("+");
  return tokens
    .map((tok) => {
      if (KEY_LABELS[tok]) return KEY_LABELS[tok];
      if (/^f[0-9]{1,2}$/.test(tok) || tok.length === 1) return tok.toUpperCase();
      return tok.charAt(0).toUpperCase() + tok.slice(1);
    })
    .join(" + ");
}

function isEditableTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

// --- Core Registry & State ---

const api = (window.__trafficityModAPI = window.__trafficityModAPI || {});
const actions = new Map();
for (const action of BUILTIN_ACTIONS) {
  actions.set(action.id, action);
}

let state = {
  preset: "trafficityPlus", // "trafficityPlus" | "reimagined" | "custom"
  wheelElevationModifier: "alt", // "alt" | "shift" | "off"
  escapeCancelsTool: true,
  bindings: {},
};

let uiRefreshCallback = null;
let loadedFromDisk = false;

function getPresetBindings(presetId) {
  const pid = PRESETS[presetId] ? presetId : "trafficityPlus";
  const map = {};
  for (const [id, action] of actions) {
    map[id] = normalizeCombo((action.presets && action.presets[pid]) || "");
  }
  return map;
}

function matchesPreset(presetId, bindings) {
  const expected = getPresetBindings(presetId);
  for (const id of actions.keys()) {
    if (normalizeCombo(bindings[id] || "") !== expected[id]) return false;
  }
  return true;
}

function detectPreset(bindings) {
  if (matchesPreset("reimagined", bindings)) return "reimagined";
  if (matchesPreset("trafficityPlus", bindings)) return "trafficityPlus";
  return "custom";
}

function syncVanillaHeldBindings() {
  if (typeof api._setVanillaKeyBindings !== "function") return;
  // Sync held keys to Trafficity's native loop; clear discrete vanilla keys so
  // mods/keybinds is the single source of truth without double-firing.
  const vanillaMap = {
    panUp: state.bindings.panUp || "",
    panDown: state.bindings.panDown || "",
    panLeft: state.bindings.panLeft || "",
    panRight: state.bindings.panRight || "",
    zoomIn: state.bindings.zoomIn || "",
    zoomOut: state.bindings.zoomOut || "",
    disableSnapping: state.bindings.disableSnapping || "",
    toggleCurveMode: "",
    elevationUp: "",
    elevationDown: "",
    togglePause: "",
    speedNormal: "",
    speedFast: "",
  };
  api._setVanillaKeyBindings(vanillaMap);
}

async function persistState() {
  if (api.settings && typeof api.settings.save === "function") {
    try {
      await api.settings.save(MOD_ID, state);
    } catch (err) {
      console.warn("[mod:keybinds] Failed to persist settings:", err);
    }
  }
}

function applyPreset(presetId, save = true) {
  const preset = PRESETS[presetId];
  if (!preset) return;
  state.preset = preset.id;
  state.bindings = getPresetBindings(preset.id);
  state.wheelElevationModifier = preset.wheelElevationModifier;
  state.escapeCancelsTool = preset.escapeCancelsTool;
  syncVanillaHeldBindings();
  if (save) persistState();
  if (uiRefreshCallback) uiRefreshCallback();
}

function setBinding(actionId, combo) {
  const action = actions.get(actionId);
  if (!action) return;
  const norm = normalizeCombo(combo);
  // Swap if another action of the same kind already uses this exact combo
  if (norm) {
    const prev = state.bindings[actionId] || "";
    for (const [otherId, otherAction] of actions) {
      if (otherId !== actionId && Boolean(otherAction.held) === Boolean(action.held)) {
        if (normalizeCombo(state.bindings[otherId] || "") === norm) {
          state.bindings[otherId] = prev;
        }
      }
    }
  }
  state.bindings[actionId] = norm;
  state.preset = detectPreset(state.bindings);
  syncVanillaHeldBindings();
  persistState();
  if (uiRefreshCallback) uiRefreshCallback();
}

async function loadState() {
  const defaults = {
    preset: "trafficityPlus",
    wheelElevationModifier: "alt",
    escapeCancelsTool: true,
    bindings: getPresetBindings("trafficityPlus"),
  };
  let saved = null;
  if (api.settings && typeof api.settings.load === "function") {
    saved = await api.settings.load(MOD_ID, null);
  }
  if (saved && typeof saved === "object" && saved.bindings && typeof saved.bindings === "object") {
    const presetId = PRESETS[saved.preset] ? saved.preset : "custom";
    const base = presetId !== "custom" ? getPresetBindings(presetId) : getPresetBindings("trafficityPlus");
    const merged = { ...base };
    for (const [id, val] of Object.entries(saved.bindings)) {
      if (typeof val === "string") merged[id] = normalizeCombo(val);
    }
    state = {
      preset: presetId === "custom" ? detectPreset(merged) : presetId,
      wheelElevationModifier: ["alt", "shift", "off"].includes(saved.wheelElevationModifier)
        ? saved.wheelElevationModifier
        : "alt",
      escapeCancelsTool: saved.escapeCancelsTool !== false,
      bindings: merged,
    };
  } else {
    state = defaults;
  }
  loadedFromDisk = true;
  syncVanillaHeldBindings();
  if (uiRefreshCallback) uiRefreshCallback();
}

// --- Public Cross-Mod Registry API ---

function registerAction(actionDef) {
  if (!actionDef || !actionDef.id || (!actionDef.held && typeof actionDef.run !== "function")) {
    throw new Error("[mod:keybinds] registerAction requires { id, run } (or held: true)");
  }
  const normalized = {
    id: actionDef.id,
    modId: actionDef.modId || "custom",
    category: actionDef.category || "tools",
    label: actionDef.label || actionDef.id,
    held: Boolean(actionDef.held),
    presets: {
      trafficityPlus: normalizeCombo(actionDef.presets?.trafficityPlus || ""),
      reimagined: normalizeCombo(actionDef.presets?.reimagined || ""),
    },
    run: actionDef.run,
  };
  actions.set(normalized.id, normalized);

  // Fill in binding if not already saved
  if (state.bindings[normalized.id] === undefined) {
    const activePreset = PRESETS[state.preset] ? state.preset : "trafficityPlus";
    state.bindings[normalized.id] = normalized.presets[activePreset] || "";
  }
  if (loadedFromDisk && uiRefreshCallback) uiRefreshCallback();
  return () => {
    actions.delete(normalized.id);
    if (uiRefreshCallback) uiRefreshCallback();
  };
}

const inputGuards = new Set();

function registerInputGuard(guard) {
  if (!guard || typeof guard !== "object") return () => {};
  inputGuards.add(guard);
  return () => inputGuards.delete(guard);
}

function shouldYieldToInputGuard(methodName, event, gs) {
  for (const guard of inputGuards) {
    const fn = guard && guard[methodName];
    if (typeof fn !== "function") continue;
    try {
      if (fn(event, gs) === true) return true;
    } catch (err) {
      console.error(`[mod:keybinds] Input guard "${methodName}" error:`, err);
    }
  }
  return false;
}

api.keybinds = {
  version: "0.1.0",
  registerAction,
  registerInputGuard,
  getPreset: () => state.preset,
  setPreset: (presetId) => applyPreset(presetId, true),
  getBindings: () => ({ ...state.bindings }),
  formatComboLabel,
};

// Drain any actions queued by mods that loaded before mods/keybinds
if (Array.isArray(api._pendingKeybindActions)) {
  for (const def of api._pendingKeybindActions) {
    try {
      registerAction(def);
    } catch (err) {
      console.error("[mod:keybinds] Failed to register queued action:", err);
    }
  }
  api._pendingKeybindActions.length = 0;
}

// Drain any input guards queued by mods that loaded before mods/keybinds
if (Array.isArray(api._pendingKeybindInputGuards)) {
  for (const guard of api._pendingKeybindInputGuards) {
    try {
      registerInputGuard(guard);
    } catch (err) {
      console.error("[mod:keybinds] Failed to register queued input guard:", err);
    }
  }
  api._pendingKeybindInputGuards.length = 0;
}

// --- Global Input Handlers (Capture Phase) ---

let isCapturingKeyInSettings = false;

window.addEventListener(
  "keydown",
  (event) => {
    if (isCapturingKeyInSettings) return;
    if (isEditableTarget(event.target)) return;

    const gs = api.getGameState ? api.getGameState() : null;
    if (!gs || gs.isModalDialogOpen) return;

    // Allow other mods with active interactive modes to claim specific keys
    if (shouldYieldToInputGuard("shouldYieldKeyDown", event, gs)) return;

    // Smart Escape: cancel active tool first before opening Pause Menu
    if (event.key === "Escape" && state.escapeCancelsTool) {
      const mode = gs.cursorMode && gs.cursorMode.mode;
      const viewMode = gs.saveState && gs.saveState.viewMode;
      if (
        mode &&
        mode !== "default" &&
        mode !== "unlock tiles" &&
        viewMode === "normal" &&
        !gs.overlaysMenuOpen
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        gs.setCursorMode({ mode: "default" });
        return;
      }
      return;
    }

    // Keep Ctrl+Z / Cmd+Z untouched for Vanilla Undo
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z") {
      return;
    }

    // Ignore auto-repeat for discrete tool/speed actions (allow repeat for elevation)
    for (const [id, action] of actions) {
      if (action.held) continue;
      const combo = state.bindings[id];
      if (!combo) continue;
      if (eventMatchesCombo(event, combo)) {
        const allowRepeat = id === "option.elevationUp" || id === "option.elevationDown";
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat || allowRepeat) {
          try {
            action.run(gs, api);
          } catch (err) {
            console.error(`[mod:keybinds] Error executing action "${id}":`, err);
          }
        }
        return;
      }
    }
  },
  true
);

window.addEventListener(
  "wheel",
  (event) => {
    if (isCapturingKeyInSettings) return;
    if (state.wheelElevationModifier === "off") return;
    const wantAlt = state.wheelElevationModifier === "alt";
    const matchMod = wantAlt
      ? event.altKey && !event.ctrlKey && !event.metaKey
      : event.shiftKey && !event.ctrlKey && !event.metaKey;
    if (!matchMod) return;

    const gs = api.getGameState ? api.getGameState() : null;
    if (!gs || gs.isModalDialogOpen) return;
    if (shouldYieldToInputGuard("shouldYieldWheel", event, gs)) return;
    if (event.target instanceof Element && event.target.closest(".ui-wheel-scroll")) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const delta = event.deltaY < 0 ? 1 : -1;
    stepElevation(gs, delta);
  },
  { capture: true, passive: false }
);

// --- Native Settings Page UI (Overrides Trafficity's "Key Bindings") ---

function injectStylesOnce() {
  if (document.getElementById("mod-keybinds-styles")) return;
  const style = document.createElement("style");
  style.id = "mod-keybinds-styles";
  style.textContent = `
    .mod-kb-section-title {
      font-size: 0.8em;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      opacity: 0.7;
      padding: 12px 6px 4px;
      font-weight: 700;
    }
    .mod-kb-hint {
      font-size: 0.82em;
      opacity: 0.72;
      padding: 4px 6px 8px;
    }
    .mod-kb-btn-group {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .mod-kb-clear-btn {
      padding: 0 8px !important;
      min-width: 32px !important;
      opacity: 0.65;
    }
    .mod-kb-clear-btn:hover {
      opacity: 1;
    }
  `;
  document.head.appendChild(style);
}

function getActionLabel(action) {
  if (action.labelKey && api.settings && typeof api.settings.t === "function") {
    return api.settings.t(action.labelKey, action.label);
  }
  return action.label;
}

function renderKeybindsSettingsPage(container, ctx) {
  injectStylesOnce();
  let capturingActionId = null;

  const stopCapture = () => {
    capturingActionId = null;
    isCapturingKeyInSettings = false;
    ctx.setEscapeEnabled(true);
  };

  const onCaptureKeyDown = (e) => {
    if (!capturingActionId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;

    if (e.key === "Escape") {
      stopCapture();
      draw();
      return;
    }
    if (e.key === "Backspace" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const id = capturingActionId;
      stopCapture();
      setBinding(id, "");
      return;
    }

    const action = actions.get(capturingActionId);
    const combo = comboFromKeyboardEvent(e, Boolean(action && action.held));
    if (combo) {
      const id = capturingActionId;
      stopCapture();
      setBinding(id, combo);
    }
  };

  window.addEventListener("keydown", onCaptureKeyDown, true);

  const cyclePreset = (delta) => {
    stopCapture();
    const curIdx = PRESET_ORDER.indexOf(state.preset);
    const nextIdx =
      curIdx === -1
        ? delta > 0
          ? 0
          : PRESET_ORDER.length - 1
        : (curIdx + delta + PRESET_ORDER.length) % PRESET_ORDER.length;
    applyPreset(PRESET_ORDER[nextIdx], true);
  };

  const cycleWheelModifier = (delta) => {
    const curIdx = WHEEL_MODIFIER_OPTIONS.findIndex((o) => o.id === state.wheelElevationModifier);
    const nextIdx =
      ((curIdx === -1 ? 0 : curIdx) + delta + WHEEL_MODIFIER_OPTIONS.length) %
      WHEEL_MODIFIER_OPTIONS.length;
    state.wheelElevationModifier = WHEEL_MODIFIER_OPTIONS[nextIdx].id;
    persistState();
    draw();
  };

  const draw = () => {
    const prevList = container.querySelector(".settings-list");
    const prevListScroll = prevList ? prevList.scrollTop : 0;
    const prevContainerScroll = container.scrollTop;
    container.innerHTML = "";
    const list = document.createElement("div");
    list.className = "save-browser-list settings-list ui-wheel-scroll";

    // 1. Preset stepper (native Language-picker style)
    const presetLabel =
      state.preset === "custom"
        ? "Custom"
        : (PRESETS[state.preset] && PRESETS[state.preset].label) || "Trafficity+";
    list.appendChild(
      api.settings.ui.createStepperRow({
        label: "Preset",
        valueLabel: presetLabel,
        prevLabel: "Previous preset",
        nextLabel: "Next preset",
        onPrev: () => cyclePreset(-1),
        onNext: () => cyclePreset(1),
      })
    );

    const hint = document.createElement("div");
    hint.className = "mod-kb-hint";
    hint.textContent =
      state.preset === "reimagined"
        ? PRESETS.reimagined.description
        : state.preset === "trafficityPlus"
          ? PRESETS.trafficityPlus.description
          : "Custom bindings active. Use the arrows above to switch back to a preset, or press Backspace while rebinding to clear a key.";
    list.appendChild(hint);

    // 2. Mouse Wheel Elevation stepper (native Language-picker style)
    const curWheelOpt =
      WHEEL_MODIFIER_OPTIONS.find((o) => o.id === state.wheelElevationModifier) ||
      WHEEL_MODIFIER_OPTIONS[0];
    list.appendChild(
      api.settings.ui.createStepperRow({
        label: "Mouse wheel elevation",
        valueLabel: curWheelOpt.label,
        prevLabel: "Previous mouse wheel elevation mode",
        nextLabel: "Next mouse wheel elevation mode",
        onPrev: () => cycleWheelModifier(-1),
        onNext: () => cycleWheelModifier(1),
      })
    );

    // 3. Escape cancels active tool first (native checkbox tick style)
    list.appendChild(
      api.settings.ui.createToggleRow({
        label: "Esc cancels active tool first",
        checked: state.escapeCancelsTool,
        onToggle: (next) => {
          state.escapeCancelsTool = next;
          persistState();
          draw();
        },
      })
    );

    // 4. Categorized keybind rows
    for (const cat of CATEGORIES) {
      const catActions = Array.from(actions.values()).filter((a) => a.category === cat.id);
      if (catActions.length === 0) continue;

      const header = document.createElement("div");
      header.className = "mod-kb-section-title";
      header.textContent = cat.label;
      list.appendChild(header);

      for (const action of catActions) {
        const row = document.createElement("div");
        row.className = "main-menu-action-button save-browser-list-item";
        const main = document.createElement("div");
        main.className = "save-browser-list-item-main";
        const nameSpan = document.createElement("span");
        nameSpan.className = "save-browser-list-item-name";
        nameSpan.textContent = getActionLabel(action);

        const btnGroup = document.createElement("div");
        btnGroup.className = "mod-kb-btn-group";

        const isCapturing = capturingActionId === action.id;
        const bindBtn = document.createElement("button");
        bindBtn.type = "button";
        bindBtn.className =
          "main-menu-action-button settings-inline-action settings-inline-action--tall settings-key-binding-button";
        bindBtn.textContent = isCapturing
          ? api.settings.t("settings.keyBindings.pressKey", "Press key...")
          : formatComboLabel(state.bindings[action.id]);
        bindBtn.addEventListener("click", (ev) => {
          ev.currentTarget.blur();
          if (isCapturing) {
            stopCapture();
          } else {
            capturingActionId = action.id;
            isCapturingKeyInSettings = true;
            ctx.setEscapeEnabled(false);
          }
          draw();
        });
        btnGroup.appendChild(bindBtn);

        if (state.bindings[action.id] && !isCapturing) {
          const clearBtn = document.createElement("button");
          clearBtn.type = "button";
          clearBtn.className =
            "main-menu-action-button settings-inline-action settings-inline-action--tall mod-kb-clear-btn";
          clearBtn.textContent = "×";
          clearBtn.title = "Unbind";
          clearBtn.addEventListener("click", (ev) => {
            ev.currentTarget.blur();
            setBinding(action.id, "");
          });
          btnGroup.appendChild(clearBtn);
        }

        main.append(nameSpan, btnGroup);
        row.appendChild(main);
        list.appendChild(row);
      }
    }

    container.appendChild(list);
    if (prevListScroll) list.scrollTop = prevListScroll;
    if (prevContainerScroll) container.scrollTop = prevContainerScroll;
  };

  uiRefreshCallback = draw;
  draw();

  return () => {
    stopCapture();
    window.removeEventListener("keydown", onCaptureKeyDown, true);
    if (uiRefreshCallback === draw) uiRefreshCallback = null;
  };
}

if (api.settings && typeof api.settings.registerPage === "function") {
  api.settings.registerPage({
    id: "keyBindings",
    title: "Key Bindings",
    render: renderKeybindsSettingsPage,
  });
}

// Re-sync held bindings once the game world initializes as well
if (typeof api.onGameReady === "function") {
  api.onGameReady(() => syncVanillaHeldBindings());
}

loadState().then(() => {
  console.info(`[mod:keybinds] Loaded (preset: ${state.preset}, actions: ${actions.size})`);
});
