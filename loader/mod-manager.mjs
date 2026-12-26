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
      name: "expose-settings-panel",
      match: ROUTER_BUNDLE_RE,
      transform(code) {
        // Anchor 1: Bind React runtime (+ i18n t) and intercept subpage routing in SettingsPanel
        const subpageRe =
          /(let\{framed:([A-Za-z0-9_$]+)=!1,onBack:[A-Za-z0-9_$]+[^;]*?\[([A-Za-z0-9_$]+),([A-Za-z0-9_$]+)\]=\(0,([A-Za-z0-9_$]+)\.useState\)\("main"\)[\s\S]*?\(0,([A-Za-z0-9_$]+)\.useMenuEscape\)[\s\S]*?)(return"keyBindings"===\3\?\(0,([A-Za-z0-9_$]+)\.jsx\)\(([A-Za-z0-9_$]+)\.KeyBindingsPanel,\{framed:\2,onBack:\(\)=>\{\4\("main"\)\}\}\):)/;
        if (!subpageRe.test(code)) {
          return { code, matched: false, reason: "SettingsPanel subpage anchor not found" };
        }
        const i18nMatch = code.match(/\(0,([A-Za-z0-9_$]+)\.t\)\("settings\.reportProblem\.open"\)/);
        const i18nVar = i18nMatch ? i18nMatch[1] : null;
        const tBinding = i18nVar ? `,t:${i18nVar}.t` : "";

        let patched = code.replace(
          subpageRe,
          (_, prefix, framedVar, viewVar, setViewVar, reactVar, escVar, origReturn, jsxVar) =>
            `${prefix}(window.__trafficityModAPI&&window.__trafficityModAPI._bindSettingsRuntime&&window.__trafficityModAPI._bindSettingsRuntime({React:${reactVar},jsx:${jsxVar}.jsx,jsxs:${jsxVar}.jsxs,useMenuEscape:${escVar}.useMenuEscape${tBinding}}));if(window.__trafficityModAPI&&window.__trafficityModAPI._getSettingsPage&&window.__trafficityModAPI._getSettingsPage(${viewVar})){return(0,${jsxVar}.jsx)(window.__trafficityModAPI._ModSettingsSubpage,{pageId:${viewVar},framed:${framedVar},onBack:()=>{${setViewVar}("main")}});}${origReturn}`
        );

        // Anchor 2: Append registered mod settings pages to the main SettingsPanel list
        const listTailRe =
          /(children:\(0,[A-Za-z0-9_$]+\.t\)\("settings\.reportProblem\.open"\)\}\)\]\}\)\}\))(\]\}\),\s*[A-Za-z0-9_$]+&&\(0,[A-Za-z0-9_$]+\.jsx\)\("div",\{className:"save-menu-status")/;
        if (!listTailRe.test(patched)) {
          return { code, matched: false, reason: "SettingsPanel list tail anchor not found" };
        }
        // Extract setViewVar, jsxVar, busyVar from SettingsPanel context
        const mSub = code.match(subpageRe);
        const setViewVar = mSub[4];
        const jsxVar = mSub[8];
        const mDisabled = code.match(/settings\.reportProblem\.open"\)[\s\S]{0,120}/);
        const busyMatch = code.match(/disabled:null!==([A-Za-z0-9_$]+),onClick:\(\)=>\{[^}]*\},children:\(0,[A-Za-z0-9_$]+\.t\)\("settings\.reportProblem\.open"\)/);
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

  // --- Shared Settings API for Mods ---
  const settingsPages = new Map();
  let settingsRuntime = null;
  const settingsChangeListeners = new Set();

  api._bindSettingsRuntime = function(rt) {
    if (!settingsRuntime) settingsRuntime = rt;
  };
  api._getSettingsPage = function(id) {
    return settingsPages.get(id) || null;
  };
  api._renderSettingsMenuEntries = function(setView, jsxRuntime, busy) {
    const entries = Array.from(settingsPages.values())
      .filter((p) => p && p.id && p.id !== "keyBindings")
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || String(a.title).localeCompare(String(b.title)));
    if (!entries.length) return [];
    return entries.map((page) =>
      jsxRuntime.jsx(
        "div",
        {
          className: "main-menu-action-button save-browser-list-item",
          children: jsxRuntime.jsxs("div", {
            className: "save-browser-list-item-main",
            children: [
              jsxRuntime.jsx("span", {
                className: "save-browser-list-item-name",
                children: page.title || page.id,
              }),
              jsxRuntime.jsx("button", {
                type: "button",
                className: "main-menu-action-button settings-inline-action settings-inline-action--tall",
                disabled: null !== busy,
                onClick: () => setView(page.id),
                children: page.buttonLabel || "Open",
              }),
            ],
          }),
        },
        "mod-settings-" + page.id
      )
    );
  };
  api._ModSettingsSubpage = function(props) {
    const rt = settingsRuntime;
    const page = settingsPages.get(props.pageId);
    if (!rt || !page) return null;
    const { React, jsx, jsxs, useMenuEscape } = rt;
    const bodyRef = React.useRef(null);
    const [escapeEnabled, setEscapeEnabled] = React.useState(true);
    useMenuEscape(props.onBack, { enabled: escapeEnabled });
    React.useEffect(() => {
      const el = bodyRef.current;
      if (!el || typeof page.render !== "function") return;
      el.innerHTML = "";
      let cleanup = null;
      try {
        cleanup = page.render(el, {
          onBack: props.onBack,
          framed: Boolean(props.framed),
          setEscapeEnabled,
          api,
        });
      } catch (err) {
        console.error("[trafficity-mod-loader] Settings page render error:", page.id, err);
        el.textContent = "Failed to render settings page: " + (err && err.message ? err.message : String(err));
      }
      return () => {
        if (typeof cleanup === "function") {
          try { cleanup(); } catch (err) { console.error("[trafficity-mod-loader] Settings page cleanup error:", err); }
        }
        el.innerHTML = "";
      };
    }, [props.pageId, props.onBack, props.framed]);
    return jsxs("div", {
      className: props.framed ? "settings-panel settings-panel--framed" : "settings-panel",
      children: [
        jsx("div", {
          className: "save-browser-header",
          children: jsxs("div", {
            className: "save-browser-header-left",
            children: [
              jsx("button", {
                type: "button",
                className: "save-browser-back",
                onClick: props.onBack,
                "aria-label": "Back",
                children: jsx("svg", {
                  className: "save-browser-back-icon",
                  viewBox: "0 0 24 24",
                  "aria-hidden": "true",
                  focusable: "false",
                  children: jsx("path", {
                    d: "M15.5 4.5L8 12l7.5 7.5",
                    fill: "none",
                    stroke: "currentColor",
                    strokeWidth: "3.5",
                    strokeLinecap: "square",
                    strokeLinejoin: "miter",
                  }),
                }),
              }),
              jsx("div", {
                className: "menu-dialog-title save-browser-title",
                children: page.title || page.id,
              }),
            ],
          }),
        }),
        jsx("div", {
          className: "settings-body ui-wheel-scroll",
          ref: bodyRef,
        }),
      ],
    });
  };
  api.settings = {
    t(key, fallback) {
      if (settingsRuntime && typeof settingsRuntime.t === "function") {
        try {
          const val = settingsRuntime.t(key);
          if (typeof val === "string" && val && val !== key) return val;
        } catch {}
      }
      return fallback !== undefined ? fallback : key;
    },
    ui: {
      createStepperRow({ label, valueLabel, onPrev, onNext, prevLabel = "Previous", nextLabel = "Next" }) {
        const row = document.createElement("div");
        row.className = "main-menu-action-button save-browser-list-item";
        const main = document.createElement("div");
        main.className = "save-browser-list-item-main";
        const nameSpan = document.createElement("span");
        nameSpan.className = "save-browser-list-item-name";
        nameSpan.textContent = label;

        const picker = document.createElement("div");
        picker.className = "settings-language-picker";

        const makeArrowBtn = (dir, ariaLabel, handler) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "main-menu-action-button settings-inline-action settings-inline-action--tall settings-square-action";
          btn.setAttribute("aria-label", ariaLabel);
          const dPath = dir === "prev" ? "M7.25 2.75L4 6l3.25 3.25" : "M4.75 2.75L8 6 4.75 9.25";
          btn.innerHTML = '<svg class="settings-square-action-icon" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="' + dPath + '" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
          btn.addEventListener("click", (ev) => {
            ev.currentTarget.blur();
            if (typeof handler === "function") handler();
          });
          return btn;
        };

        const valueSpan = document.createElement("span");
        valueSpan.className = "settings-language-name";
        valueSpan.textContent = valueLabel;

        picker.append(
          makeArrowBtn("prev", prevLabel, onPrev),
          valueSpan,
          makeArrowBtn("next", nextLabel, onNext)
        );
        main.append(nameSpan, picker);
        row.appendChild(main);
        return row;
      },
      createToggleRow({ label, checked, onToggle }) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "main-menu-action-button save-browser-list-item";
        const main = document.createElement("div");
        main.className = "save-browser-list-item-main";
        const nameSpan = document.createElement("span");
        nameSpan.className = "save-browser-list-item-name";
        nameSpan.textContent = label;

        const tick = document.createElement("span");
        tick.className = checked ? "settings-tick settings-tick--checked" : "settings-tick";
        tick.setAttribute("aria-hidden", "true");
        tick.innerHTML = checked
          ? '<svg class="settings-tick-icon settings-tick-icon--checked" width="36.527" height="32" viewBox="0 0 36.527 32" fill="none" xmlns="http://www.w3.org/2000/svg" focusable="false"><path d="M31.8701 0L0 0L0 32L32 32L32 14.0122L30 16.0122L30 30L2 30L2 2L29.8701 2L31.8701 0Z" fill="none"></path><path d="M2 28L2 2L29.8701 2L31.8701 0L0 0L0 32L32 32L32 14.0122L30 16.0122L30 30L2 30L2 28Z" fill="currentColor" fill-rule="evenodd"></path><path d="M0 0L16 0L16 6L0 6L0 0Z" fill="currentColor" fill-rule="evenodd" transform="matrix(0.707 0.707 -0.707 0.707 8.243 12)"></path><path d="M0 0L6 0L5.99988 30L-0.00012207 30L0 0Z" fill="currentColor" fill-rule="evenodd" transform="matrix(0.707 0.707 -0.707 0.707 32.284 2)"></path></svg>'
          : '<svg class="settings-tick-icon" width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" focusable="false"><path d="M32 0L0 0L0 32L32 32L32 0ZM2 30L2 2L30 2L30 30L2 30Z" fill="currentColor" fill-rule="evenodd"></path></svg>';

        main.append(nameSpan, tick);
        btn.appendChild(main);
        btn.addEventListener("click", (ev) => {
          ev.currentTarget.blur();
          if (typeof onToggle === "function") onToggle(!checked);
        });
        return btn;
      },
    },
    registerPage(pageDef) {
      if (!pageDef || !pageDef.id || typeof pageDef.render !== "function") {
        throw new Error("settings.registerPage requires { id, render }");
      }
      settingsPages.set(pageDef.id, pageDef);
      for (const cb of settingsChangeListeners) {
        try { cb(); } catch {}
      }
      return () => {
        settingsPages.delete(pageDef.id);
      };
    },
    unregisterPage(id) {
      settingsPages.delete(id);
    },
    getPage(id) {
      return settingsPages.get(id) || null;
    },
    async load(modId, defaults = {}) {
      try {
        const resp = await fetch("/api/mod-settings/" + encodeURIComponent(modId), { cache: "no-store" });
        if (!resp.ok) return { ...defaults };
        const data = await resp.json();
        return data && typeof data === "object" ? { ...defaults, ...data } : { ...defaults };
      } catch {
        return { ...defaults };
      }
    },
    async save(modId, data) {
      const resp = await fetch("/api/mod-settings/" + encodeURIComponent(modId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data ?? {}),
      });
      if (!resp.ok) throw new Error("Failed to save settings for " + modId + " (HTTP " + resp.status + ")");
      return true;
    },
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

    const settingsMatch = url.pathname.match(/^\/api\/mod-settings\/([^/]+)$/);
    if (settingsMatch) {
      const rawModId = decodeURIComponent(settingsMatch[1]);
      if (!/^[a-zA-Z0-9._-]+$/.test(rawModId)) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Invalid modId" }));
        return true;
      }
      const modDataDir = path.join(this.modsDataDir, rawModId);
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
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(data));
        return true;
      }

      if (req.method === "PUT") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const bodyText = Buffer.concat(chunks).toString("utf8");
        let parsed;
        try {
          parsed = JSON.parse(bodyText || "{}");
        } catch {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "Invalid JSON body" }));
          return true;
        }
        await fsp.mkdir(modDataDir, { recursive: true });
        await fsp.writeFile(settingsPath, JSON.stringify(parsed, null, 2), "utf8");
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: true }));
        return true;
      }

      res.statusCode = 405;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Method not allowed" }));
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
