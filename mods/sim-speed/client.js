const HOTKEY_SPEEDS = {
  "3": 4,
  "4": 8,
  "5": 16,
};

function isEditableTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

window.addEventListener("keydown", (event) => {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
  if (isEditableTarget(event.target)) return;

  const speed = HOTKEY_SPEEDS[event.key];
  if (!speed) return;

  const api = window.__trafficityModAPI;
  if (!api) return;
  const gs = api.getGameState();
  if (!gs || gs.isModalDialogOpen) return;

  event.preventDefault();
  api.setSimSpeed(speed, { unpause: true });
});

// Live effective speed sampler (game seconds elapsed per real second)
let lastRealMs = performance.now();
let lastGameSec = null;
let measuredMultiplier = 0;

setInterval(() => {
  const api = window.__trafficityModAPI;
  const gs = api && api.getGameState ? api.getGameState() : null;
  const now = performance.now();
  const buf = gs && gs.saveState && gs.saveState.gameTimeBuffer;
  if (!buf) {
    lastGameSec = null;
    measuredMultiplier = 0;
    lastRealMs = now;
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
}, 1000);

if (window.__trafficityModAPI) {
  window.__trafficityModAPI.simSpeedMod = {
    speeds: [1, 2, 4, 8, 16],
    setSpeed(speed) {
      return window.__trafficityModAPI.setSimSpeed(speed, { unpause: true });
    },
    getStats() {
      const gs = window.__trafficityModAPI.getGameState();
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
}

console.info("[mod:sim-speed] Loaded (speeds: 1x/2x/4x/8x/16x, hotkeys: 3=4x, 4=8x, 5=16x)");
