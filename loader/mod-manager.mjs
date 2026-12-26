import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { LOADER_VERSION } from "./config.mjs";
import {
  isSafeId,
  readJsonBody,
  resolveContainedPath,
  safeDecodeURIComponent,
  sendJson,
  writeFileAtomic,
} from "./http-utils.mjs";
import { ROUTER_BUNDLE_RE, createExportHook } from "./patch-utils.mjs";

const MAX_SETTINGS_BODY_BYTES = 256 * 1024; // 256 KB safety cap for mod settings

/**
 * Built-in core loader patches:
 * 1. Expose window.__trafficityModAPI from Router.js via stable symbol anchors
 *    (attachVideoRecorderHost, setSimSpeed, SettingsPanel), so individual mods
 *    never have to hack into minified internals separately.
 * 2. Inject loader metadata, shared runtime script, and enabled mod client scripts into /index.html.
 */
function createCorePatches(loadedMods) {
  const clientModIds = loadedMods
    .filter((m) => m.enabled && m.hasClient && !m.loadError)
    .map((m) => m.id);

  const publicModList = loadedMods.map((m) => ({
    id: m.id,
    name: m.name,
    version: m.version,
    description: m.description,
    enabled: m.enabled && !m.loadError,
  }));

  const loaderMeta = {
    version: LOADER_VERSION,
    mods: publicModList,
  };

  return [
    {
      modId: "@loader/core",
      name: "expose-mod-api-host",
      match: ROUTER_BUNDLE_RE,
      transform(code) {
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
      ...createExportHook({
        exportName: "setSimSpeed",
        hookPath: "_bindSetSimSpeed",
      }),
    },
    {
      modId: "@loader/core",
      name: "expose-settings-panel",
      match: ROUTER_BUNDLE_RE,
      transform(code) {
        const subpageRe =
          /(let\{framed:([A-Za-z0-9_$]+)=!1,onBack:[A-Za-z0-9_$]+[^;]*?\[([A-Za-z0-9_$]+),([A-Za-z0-9_$]+)\]=\(0,([A-Za-z0-9_$]+)\.useState\)\("main"\)[\s\S]*?\(0,([A-Za-z0-9_$]+)\.useMenuEscape\)[\s\S]*?)(return"keyBindings"===\3\?\(0,([A-Za-z0-9_$]+)\.jsx\)\(([A-Za-z0-9_$]+)\.KeyBindingsPanel,\{framed:\2,onBack:\(\)=>\{\4\("main"\)\}\}\):)/;
        const mSub = code.match(subpageRe);
        if (!mSub) {
          return { code, matched: false, reason: "SettingsPanel subpage anchor not found" };
        }

        const setViewVar = mSub[4];
        const jsxVar = mSub[8];
        const i18nMatch = code.match(/\(0,([A-Za-z0-9_$]+)\.t\)\("settings\.reportProblem\.open"\)/);
        const i18nVar = i18nMatch ? i18nMatch[1] : null;
        const tBinding = i18nVar ? `,t:${i18nVar}.t` : "";

        let patched = code.replace(
          subpageRe,
          (_, prefix, framedVar, viewVar, svVar, reactVar, escVar, origReturn, jVar) =>
            `${prefix}(window.__trafficityModAPI&&window.__trafficityModAPI._bindSettingsRuntime&&window.__trafficityModAPI._bindSettingsRuntime({React:${reactVar},jsx:${jVar}.jsx,jsxs:${jVar}.jsxs,useMenuEscape:${escVar}.useMenuEscape${tBinding}}));if(window.__trafficityModAPI&&window.__trafficityModAPI._getSettingsPage&&window.__trafficityModAPI._getSettingsPage(${viewVar})){return(0,${jVar}.jsx)(window.__trafficityModAPI._ModSettingsSubpage,{pageId:${viewVar},framed:${framedVar},onBack:()=>{${svVar}("main")}});}${origReturn}`
        );

        const listTailRe =
          /(children:\(0,[A-Za-z0-9_$]+\.t\)\("settings\.reportProblem\.open"\)\}\)\]\}\)\}\))(\]\}\),\s*[A-Za-z0-9_$]+&&\(0,[A-Za-z0-9_$]+\.jsx\)\("div",\{className:"save-menu-status")/;
        if (!listTailRe.test(patched)) {
          return { code, matched: false, reason: "SettingsPanel list tail anchor not found" };
        }

        const busyMatch = code.match(
          /disabled:null!==([A-Za-z0-9_$]+),onClick:\(\)=>\{[^}]*\},children:\(0,[A-Za-z0-9_$]+\.t\)\("settings\.reportProblem\.open"\)/
        );
        const busyVar = busyMatch ? busyMatch[1] : "null";

        patched = patched.replace(
          listTailRe,
          `$1,...(window.__trafficityModAPI&&window.__trafficityModAPI._renderSettingsMenuEntries?window.__trafficityModAPI._renderSettingsMenuEntries(${setViewVar},${jsxVar},${busyVar}):[])$2`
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

        const safeJson = JSON.stringify(loaderMeta).replace(/</g, "\\u003c");
        const metaScript = `<script>window.__trafficityLoaderMeta=${safeJson};</script>`;
        const runtimeTag = `<script src="/__loader/runtime.js"></script>`;
        const modTags = clientModIds
          .map(
            (id) =>
              `<script type="module" src="/__mods/${encodeURIComponent(id)}/client.js"></script>`
          )
          .join("\n");

        const injected = [metaScript, runtimeTag, modTags].filter(Boolean).join("\n");
        const patched = html.replace("</body>", `${injected}\n</body>`);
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

function resolveModEntrypoint(modDir, relFile, label, modId) {
  if (!relFile || typeof relFile !== "string") return null;
  const resolved = resolveContainedPath(modDir, relFile);
  if (!resolved) {
    console.warn(
      `[mod-loader] Ignoring invalid ${label} path "${relFile}" in mod "${modId}" (must stay inside mod folder)`
    );
    return null;
  }
  return fs.existsSync(resolved) ? resolved : null;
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

    const seenIds = new Set();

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
        if (!isSafeId(id)) {
          console.warn(`[mod-loader] Skipping ${entry.name}: invalid mod id "${id}"`);
          continue;
        }
        if (seenIds.has(id)) {
          console.warn(`[mod-loader] Skipping duplicate mod id "${id}" in ${entry.name}`);
          continue;
        }
        seenIds.add(id);

        const enabled = manifest.enabled !== false;
        const clientPath = resolveModEntrypoint(modDir, manifest.client || "client.js", "client", id);
        const patchesPath = resolveModEntrypoint(modDir, manifest.patches || "patches.mjs", "patches", id);
        const apiPath = resolveModEntrypoint(modDir, manifest.api || "api.mjs", "api", id);

        const modInfo = {
          id,
          name: manifest.name || id,
          version: manifest.version || "0.1.0",
          description: manifest.description || "",
          enabled,
          loadError: null,
          dir: modDir,
          clientPath,
          hasClient: Boolean(clientPath),
          patchesPath,
          apiPath,
        };

        this.mods.push(modInfo);

        if (!enabled) continue;

        const modPatches = [];
        let modApiHandler = null;
        try {
          if (modInfo.patchesPath) {
            const modModule = await import(pathToFileURL(modInfo.patchesPath).href);
            const exported = modModule.patches || modModule.default || [];
            const list = Array.isArray(exported) ? exported : [exported];
            for (const p of list) {
              if (!p || typeof p.transform !== "function" || !p.match) {
                console.warn(`[mod-loader] Invalid patch entry in mod "${id}"`);
                continue;
              }
              modPatches.push({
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
              modApiHandler = handler;
            }
          }

          this.patches.push(...modPatches);
          if (modApiHandler) {
            this.apiHandlers.set(id, modApiHandler);
          }
        } catch (err) {
          modInfo.loadError = err && err.message ? err.message : String(err);
          console.error(`[mod-loader] Failed to load mod "${id}" (isolated):`, err);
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
    const mod = this.mods.find((m) => m.id === modId && m.enabled && !m.loadError && m.clientPath);
    return mod ? mod.clientPath : null;
  }

  resolveModModulePath(modId, relSubPath) {
    if (!isSafeId(modId)) return null;
    const mod = this.mods.find((m) => m.id === modId && m.enabled && !m.loadError);
    if (!mod) return null;
    if (relSubPath === "client.js" && mod.clientPath) {
      return mod.clientPath;
    }
    const ext = path.posix.extname(relSubPath).toLowerCase();
    if (ext !== ".js" && ext !== ".mjs") return null;
    const resolved = resolveContainedPath(mod.dir, relSubPath);
    if (!resolved || !fs.existsSync(resolved)) return null;
    return resolved;
  }

  async handleApi(req, res, url) {
    if (url.pathname === "/api/mods" && req.method === "GET") {
      sendJson(res, 200, {
        loaderVersion: LOADER_VERSION,
        mods: this.mods.map((m) => ({
          id: m.id,
          name: m.name,
          version: m.version,
          description: m.description,
          enabled: m.enabled,
          loadError: m.loadError,
          hasClient: m.hasClient,
          hasPatches: Boolean(m.patchesPath),
          hasApi: Boolean(m.apiPath),
        })),
        patches: this.patchReport,
      });
      return true;
    }

    const settingsMatch = url.pathname.match(/^\/api\/mod-settings\/([^/]+)$/);
    if (settingsMatch) {
      const rawModId = safeDecodeURIComponent(settingsMatch[1]);
      if (!isSafeId(rawModId)) {
        sendJson(res, 400, { error: "Invalid modId" });
        return true;
      }
      const modDataDir = resolveContainedPath(this.modsDataDir, rawModId);
      if (!modDataDir) {
        sendJson(res, 400, { error: "Invalid modId" });
        return true;
      }
      const settingsPath = path.join(modDataDir, "settings.json");

      if (req.method === "GET") {
        let data = {};
        try {
          if (fs.existsSync(settingsPath)) {
            data = JSON.parse(await fsp.readFile(settingsPath, "utf8"));
          }
        } catch (err) {
          console.warn(`[mod-loader] Failed to read settings for "${rawModId}": ${err.message}`);
        }
        sendJson(res, 200, data);
        return true;
      }

      if (req.method === "PUT") {
        try {
          const parsed = await readJsonBody(req, { maxBytes: MAX_SETTINGS_BODY_BYTES });
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            sendJson(res, 400, { error: "Settings payload must be a JSON object" });
            return true;
          }
          await writeFileAtomic(settingsPath, JSON.stringify(parsed, null, 2));
          sendJson(res, 200, { ok: true });
        } catch (err) {
          const status = err && err.statusCode ? err.statusCode : 500;
          sendJson(res, status, { error: err && err.message ? err.message : String(err) });
        }
        return true;
      }

      sendJson(res, 405, { error: "Method not allowed" });
      return true;
    }

    const match = url.pathname.match(/^\/api\/mods\/([^/]+)(\/.*)?$/);
    if (!match) return false;

    const modId = safeDecodeURIComponent(match[1]);
    if (!isSafeId(modId)) {
      sendJson(res, 400, { error: "Invalid modId" });
      return true;
    }
    const subPath = match[2] || "/";
    const handler = this.apiHandlers.get(modId);
    if (!handler) {
      sendJson(res, 404, { error: `No API handler registered for mod "${modId}"` });
      return true;
    }

    const modDataDir = resolveContainedPath(this.modsDataDir, modId);
    if (!modDataDir) {
      sendJson(res, 400, { error: "Invalid modId" });
      return true;
    }
    await handler(req, res, { url, subPath, modId, modDataDir });
    return true;
  }
}
