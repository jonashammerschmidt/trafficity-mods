const HOTKEY_SPEEDS = {
  "3": 4,
  "4": 8,
  "5": 16,
};

const api = (window.__trafficityModAPI = window.__trafficityModAPI || {});
const keybindsModEnabled =
  Array.isArray(api.mods) && api.mods.some((m) => m.id === "keybinds" && m.enabled);

const SPEED_ACTIONS = [
  {
    id: "more-simulation-speeds:speed4x",
    modId: "more-simulation-speeds",
    category: "simulation",
    label: "Speed 4x (More Simulation Speeds)",
    presets: { trafficityPlus: "3", reimagined: "" },
    run: (_gs, modApi) => modApi.setSimSpeed(4, { unpause: true }),
  },
  {
    id: "more-simulation-speeds:speed8x",
    modId: "more-simulation-speeds",
    category: "simulation",
    label: "Speed 8x (More Simulation Speeds)",
    presets: { trafficityPlus: "4", reimagined: "" },
    run: (_gs, modApi) => modApi.setSimSpeed(8, { unpause: true }),
  },
  {
    id: "more-simulation-speeds:speed16x",
    modId: "more-simulation-speeds",
    category: "simulation",
    label: "Speed 16x (More Simulation Speeds)",
    presets: { trafficityPlus: "5", reimagined: "" },
    run: (_gs, modApi) => modApi.setSimSpeed(16, { unpause: true }),
  },
];

if (keybindsModEnabled && typeof api.onService === "function") {
  let registered = false;
  api.onService("keybinds", (keybinds) => {
    if (registered) return;
    registered = true;
    for (const def of SPEED_ACTIONS) {
      keybinds.registerAction(def);
    }
  });
} else {
  window.addEventListener("keydown", (event) => {
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    if (typeof api.isEditableTarget === "function" && api.isEditableTarget(event.target)) return;

    const speed = HOTKEY_SPEEDS[event.key];
    if (!speed) return;

    const gs = api.getGameState ? api.getGameState() : null;
    if (!gs || gs.isModalDialogOpen) return;

    event.preventDefault();
    api.setSimSpeed(speed, { unpause: true });
  });
}

// Live effective speed sampler (runs only while a game world is loaded)
let lastRealMs = performance.now();
let lastGameSec = null;
let measuredMultiplier = 0;
let samplerTimer = 0;

function sampleEffectiveSpeed() {
  const gs = api.getGameState ? api.getGameState() : null;
  const now = performance.now();
  const buf = gs && gs.saveState && gs.saveState.gameTimeBuffer;
  if (!buf) {
    lastGameSec = null;
    measuredMultiplier = 0;
    lastRealMs = now;
    if (samplerTimer) {
      clearInterval(samplerTimer);
      samplerTimer = 0;
    }
    return;
  }
  const gameSec = buf[0];
  if (lastGameSec !== null && now > lastRealMs) {
    const dtReal = (now - lastRealMs) / 1000;
    const dtGame = gameSec - lastGameSec;
    if (dtGame >= 0 && dtReal > 0.1) {
      measuredMultiplier = Math.round((dtGame / dtReal) * 10) / 10;
    }
  }
  lastGameSec = gameSec;
  lastRealMs = now;
}

if (typeof api.onGameReady === "function") {
  api.onGameReady(() => {
    lastRealMs = performance.now();
    lastGameSec = null;
    if (!samplerTimer) {
      samplerTimer = setInterval(sampleEffectiveSpeed, 1000);
    }
  });
}

api.simSpeedMod = {
  speeds: [1, 2, 4, 8, 16],
  setSpeed(speed) {
    return api.setSimSpeed(speed, { unpause: true });
  },
  getStats() {
    const gs = api.getGameState ? api.getGameState() : null;
    const targetSpeed = gs ? gs.simSpeed : 0;
    const stepCapMs = targetSpeed > 8 ? 1000 / 12 : targetSpeed > 4 ? 1000 / 20 : 1000 / 30;
    const avgTickMs = gs && gs.__modAvgTickMs ? Math.round(gs.__modAvgTickMs * 100) / 100 : 0;
    const avgMainMs = gs && gs.__modAvgMainMs ? Math.round(gs.__modAvgMainMs * 100) / 100 : 0;
    const maxTheoreticalSpeed = avgTickMs > 0 ? Math.round((stepCapMs / avgTickMs) * 10) / 10 : 0;
    return {
      targetSpeed,
      actualSpeed: measuredMultiplier,
      fps: gs ? gs.latestFps : 0,
      carWorkers: gs && Array.isArray(gs.carWorkers) ? gs.carWorkers.length : 0,
      lastSubStepsPerFrame: gs ? gs.__modSimSubSteps || 1 : 0,
      avgTickMs,
      avgMainMs,
      stepCapMs: Math.round(stepCapMs * 10) / 10,
      maxTheoreticalSpeed,
    };
  },
};

console.info(
  "[mod:more-simulation-speeds] Loaded (speeds: 1x/2x/4x/8x/16x, hotkeys: 3=4x, 4=8x, 5=16x)"
);
