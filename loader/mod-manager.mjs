import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROUTER_BUNDLE_RE = /^\/Router\.[a-f0-9]+\.js$/;

/**
 * Built-in core loader patches:
 * 1. Expose window.__trafficityModAPI from Router.js via stable symbol anchors
 *    (attachVideoRecorderHost & setSimSpeed), so individual mods never have to
 *    hack into minified internals separately.
 * 2. Inject loader metadata and enabled mod client scripts into /index.html.
 */
function createCorePatches(loadedMods) {
  const clientModIds = loadedMods
    .filter((m) => m.enabled && m.hasClient)
    .map((m) => m.id);

  const publicModList = loadedMods.map((m) => ({
    id: m.id,
    name: m.name,
    version: m.version,
    description: m.description,
    enabled: m.enabled,
  }));

  return [
    {
      modId: "@loader/core",
      name: "expose-mod-api-host",
      match: ROUTER_BUNDLE_RE,
      transform(code) {
        // Anchor on the stable call site where Router attaches { getGameState, getApp } to the video recorder host.
        const pattern =
          /(\(0,[A-Za-z0-9_$]+\.attachVideoRecorderHost\)\(([A-Za-z0-9_$]+)\))/;
        if (!pattern.test(code)) {
          return { code, matched: false, reason: "attachVideoRecorderHost anchor not found" };
        }
        const patched = code.replace(
          pattern,
          "($1,(window.__trafficityModAPI=window.__trafficityModAPI||{},window.__trafficityModAPI._bindHost&&window.__trafficityModAPI._bindHost($2)))"
        );
        return { code: patched, matched: true };
      },
    },
    {
      modId: "@loader/core",
      name: "expose-setSimSpeed",
      match: ROUTER_BUNDLE_RE,
      transform(code) {
        // Anchor on the stable setSimSpeed export inside the sim-speed helper module.
        const pattern =
          /(e\(t\.exports,"setSimSpeed",\(\)=>([A-Za-z0-9_$]+)\))/;
        if (!pattern.test(code)) {
          return { code, matched: false, reason: 'setSimSpeed export anchor not found' };
        }
        const patched = code.replace(
          pattern,
          '$1,(window.__trafficityModAPI=window.__trafficityModAPI||{},window.__trafficityModAPI._bindSetSimSpeed=(..._a)=>($2)(..._a))'
        );
        return { code: patched, matched: true };
      },
    },
    {
      modId: "@loader/core",
      name: "inject-client-scripts",
      match: /^\/(?:index\.html)?$/,
      transform(html) {
        if (!html.includes("</body>")) {
          return { code: html, matched: false, reason: "</body> tag not found in index.html" };
        }

        const bootstrapScript = `<script>
(function() {
  const listeners = new Set();
  let currentHost = null;
  const api = (window.__trafficityModAPI = window.__trafficityModAPI || {});
  api.version = "0.1.0";
  api.mods = ${JSON.stringify(publicModList)};
  api._bindHost = function(host) {
    currentHost = host;
    for (const cb of listeners) {
      try { cb(api); } catch (err) { console.error("[trafficity-mod-loader] onGameReady listener error:", err); }
    }
  };
  api.getGameState = function() {
    try { return currentHost && currentHost.getGameState ? currentHost.getGameState() : null; } catch { return null; }
  };
  api.getApp = function() {
    try { return currentHost && currentHost.getApp ? currentHost.getApp() : null; } catch { return null; }
  };
  api.getSimSpeed = function() {
    const gs = api.getGameState();
    return gs ? gs.simSpeed : 1;
  };
  api.setSimSpeed = function(speed, opts) {
    const gs = api.getGameState();
    if (!gs) return false;
    const unpause = !opts || opts.unpause !== false;
    if (unpause && gs.saveState && gs.saveState.pauseStateBuffer) {
      gs.saveState.pauseStateBuffer[0] = 0;
    }
    if (typeof api._bindSetSimSpeed === "function") {
      api._bindSetSimSpeed(gs, speed);
    } else {
      gs.simSpeed = speed;
      const msg = { type: "set sim speed", simSpeed: speed };
      if (Array.isArray(gs.happinessWorkers)) {
        for (const w of gs.happinessWorkers) w.postMessage(msg);
      }
      if (typeof gs.requestUiRefresh === "function") gs.requestUiRefresh();
    }
    if (typeof gs.requestUiRefresh === "function") gs.requestUiRefresh();
    return true;
  };
  api.isPaused = function() {
    const gs = api.getGameState();
    return Boolean(gs && gs.saveState && gs.saveState.pauseStateBuffer && gs.saveState.pauseStateBuffer[0] === 1);
  };
  api.setPaused = function(paused) {
    const gs = api.getGameState();
    if (!gs || !gs.saveState || !gs.saveState.pauseStateBuffer) return false;
    gs.saveState.pauseStateBuffer[0] = paused ? 1 : 0;
    if (typeof gs.requestUiRefresh === "function") gs.requestUiRefresh();
    return true;
  };
  api.onGameReady = function(cb) {
    if (typeof cb !== "function") return () => {};
    listeners.add(cb);
    if (api.getGameState()) {
      try { cb(api); } catch (err) { console.error("[trafficity-mod-loader] onGameReady listener error:", err); }
    }
    return () => listeners.delete(cb);
  };
  console.info("[trafficity-mod-loader] Initialized with", api.mods.filter(m => m.enabled).length, "enabled mod(s)");
})();
</script>`;

        const modTags = clientModIds
          .map((id) => `<script type="module" src="/__mods/${encodeURIComponent(id)}/client.js"></script>`)
          .join("\n");

        const patched = html.replace("</body>", `${bootstrapScript}\n${modTags}\n</body>`);
        return { code: patched, matched: true };
      },
    },
  ];
}

function matchesTarget(match, urlPath) {
  if (typeof match === "string") return urlPath === match;
  if (match instanceof RegExp) return match.test(urlPath);
  if (typeof match === "function") return Boolean(match(urlPath));
  return false;
}

export class ModManager {
  constructor(modsDir, modsDataDir) {
    this.modsDir = modsDir;
    this.modsDataDir = modsDataDir;
    this.mods = [];
    this.patches = [];
    this.apiHandlers = new Map();
    this.patchReport = [];
  }

  async loadAll() {
    this.mods = [];
    this.patches = [];
    this.apiHandlers.clear();
    this.patchReport = [];

    if (fs.existsSync(this.modsDir)) {
      const entries = await fsp.readdir(this.modsDir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const modDir = path.join(this.modsDir, entry.name);
        const manifestPath = path.join(modDir, "mod.json");
        if (!fs.existsSync(manifestPath)) continue;

        let manifest;
        try {
          manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
        } catch (err) {
          console.warn(`[mod-loader] Skipping ${entry.name}: invalid mod.json (${err.message})`);
          continue;
        }

        const id = manifest.id || entry.name;
        const enabled = manifest.enabled !== false;
        const clientPath = path.join(modDir, manifest.client || "client.js");
        const patchesPath = path.join(modDir, manifest.patches || "patches.mjs");
        const apiPath = path.join(modDir, manifest.api || "api.mjs");

        const modInfo = {
          id,
          name: manifest.name || id,
          version: manifest.version || "0.1.0",
          description: manifest.description || "",
          enabled,
          dir: modDir,
          clientPath: fs.existsSync(clientPath) ? clientPath : null,
          hasClient: fs.existsSync(clientPath),
          patchesPath: fs.existsSync(patchesPath) ? patchesPath : null,
          apiPath: fs.existsSync(apiPath) ? apiPath : null,
        };

        this.mods.push(modInfo);

        if (!enabled) continue;

        if (modInfo.patchesPath) {
          const modModule = await import(pathToFileURL(modInfo.patchesPath).href);
          const exported = modModule.patches || modModule.default || [];
          const list = Array.isArray(exported) ? exported : [exported];
          for (const p of list) {
            if (!p || typeof p.transform !== "function" || !p.match) {
              console.warn(`[mod-loader] Invalid patch entry in mod "${id}"`);
              continue;
            }
            this.patches.push({
              modId: id,
              name: p.name || "unnamed-patch",
              match: p.match,
              transform: p.transform,
            });
          }
        }

        if (modInfo.apiPath) {
          const apiModule = await import(pathToFileURL(modInfo.apiPath).href);
          const handler = apiModule.handleApi || apiModule.default;
          if (typeof handler === "function") {
            this.apiHandlers.set(id, handler);
          }
        }
      }
    }

    // Core loader patches run first so mods can rely on window.__trafficityModAPI.
    this.patches = [...createCorePatches(this.mods), ...this.patches];
  }

  hasPatchesFor(urlPath) {
    return this.patches.some((p) => matchesTarget(p.match, urlPath));
  }

  applyPatches(urlPath, sourceText) {
    let current = sourceText;
    const results = [];

    for (const patch of this.patches) {
      if (!matchesTarget(patch.match, urlPath)) continue;

      try {
        const res = patch.transform(current, { urlPath, modId: patch.modId });
        if (typeof res === "string") {
          const changed = res !== current;
          current = res;
          results.push({
            modId: patch.modId,
            name: patch.name,
            urlPath,
            matched: changed,
            reason: changed ? null : "transform returned unchanged text",
          });
          if (!changed) {
            console.warn(
              `[mod-loader] WARNING: Patch "${patch.modId}:${patch.name}" did not modify ${urlPath}`
            );
          }
        } else if (res && typeof res === "object") {
          if (typeof res.code === "string") current = res.code;
          const matched = Boolean(res.matched);
          results.push({
            modId: patch.modId,
            name: patch.name,
            urlPath,
            matched,
            reason: res.reason || null,
          });
          if (!matched) {
            console.warn(
              `[mod-loader] WARNING: Patch "${patch.modId}:${patch.name}" failed to match on ${urlPath}: ${res.reason || "anchor mismatch"}`
            );
          } else {
            console.log(`[mod-loader] Applied patch "${patch.modId}:${patch.name}" to ${urlPath}`);
          }
        }
      } catch (err) {
        console.error(
          `[mod-loader] ERROR in patch "${patch.modId}:${patch.name}" on ${urlPath}:`,
          err
        );
        results.push({
          modId: patch.modId,
          name: patch.name,
          urlPath,
          matched: false,
          reason: err.message,
        });
      }
    }

    // Record latest results per patch key
    for (const r of results) {
      const idx = this.patchReport.findIndex(
        (x) => x.modId === r.modId && x.name === r.name && x.urlPath === r.urlPath
      );
      if (idx >= 0) this.patchReport[idx] = r;
      else this.patchReport.push(r);
    }

    return { code: current, results };
  }

  getClientFilePath(modId) {
    const mod = this.mods.find((m) => m.id === modId && m.enabled && m.clientPath);
    return mod ? mod.clientPath : null;
  }

  async handleApi(req, res, url) {
    if (url.pathname === "/api/mods" && req.method === "GET") {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({
          loaderVersion: "0.1.0",
          mods: this.mods.map((m) => ({
            id: m.id,
            name: m.name,
            version: m.version,
            description: m.description,
            enabled: m.enabled,
            hasClient: m.hasClient,
            hasPatches: Boolean(m.patchesPath),
            hasApi: Boolean(m.apiPath),
          })),
          patches: this.patchReport,
        })
      );
      return true;
    }

    const match = url.pathname.match(/^\/api\/mods\/([^/]+)(\/.*)?$/);
    if (!match) return false;

    const modId = decodeURIComponent(match[1]);
    const subPath = match[2] || "/";
    const handler = this.apiHandlers.get(modId);
    if (!handler) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: `No API handler registered for mod "${modId}"` }));
      return true;
    }

    const modDataDir = path.join(this.modsDataDir, modId);
    await handler(req, res, { url, subPath, modId, modDataDir });
    return true;
  }
}
