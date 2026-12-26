(function () {
  const listeners = new Set();
  const services = new Map();
  const serviceWaiters = new Map();
  let currentHost = null;

  const meta = window.__trafficityLoaderMeta || {};
  const api = (window.__trafficityModAPI = window.__trafficityModAPI || {});
  api.version = meta.version || "0.1.0";
  api.mods = Array.isArray(meta.mods) ? meta.mods : [];

  api.isEditableTarget = function (target) {
    if (!target || !(target instanceof Element)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
  };

  api.registerService = function (name, impl) {
    if (!name || typeof name !== "string") {
      throw new Error("[trafficity-mod-loader] registerService requires a non-empty service name");
    }
    services.set(name, impl);
    const waiters = serviceWaiters.get(name);
    if (waiters) {
      for (const cb of Array.from(waiters)) {
        try {
          cb(impl, api);
        } catch (err) {
          console.error(`[trafficity-mod-loader] onService("${name}") listener error:`, err);
        }
      }
    }
    return () => {
      if (services.get(name) === impl) services.delete(name);
    };
  };

  api.getService = function (name) {
    return services.has(name) ? services.get(name) : null;
  };

  api.onService = function (name, cb) {
    if (!name || typeof cb !== "function") return () => {};
    let set = serviceWaiters.get(name);
    if (!set) {
      set = new Set();
      serviceWaiters.set(name, set);
    }
    set.add(cb);
    if (services.has(name)) {
      try {
        cb(services.get(name), api);
      } catch (err) {
        console.error(`[trafficity-mod-loader] onService("${name}") listener error:`, err);
      }
    }
    return () => {
      set.delete(cb);
      if (set.size === 0) serviceWaiters.delete(name);
    };
  };

  api._bindHost = function (host) {
    currentHost = host;
    for (const cb of listeners) {
      try {
        cb(api);
      } catch (err) {
        console.error("[trafficity-mod-loader] onGameReady listener error:", err);
      }
    }
  };

  api.getGameState = function () {
    try {
      return currentHost && currentHost.getGameState ? currentHost.getGameState() : null;
    } catch {
      return null;
    }
  };

  api.getApp = function () {
    try {
      return currentHost && currentHost.getApp ? currentHost.getApp() : null;
    } catch {
      return null;
    }
  };

  api.getSimSpeed = function () {
    const gs = api.getGameState();
    return gs ? gs.simSpeed : 1;
  };

  api.setSimSpeed = function (speed, opts) {
    if (typeof speed !== "number" || !Number.isFinite(speed) || speed <= 0) return false;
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

  api.isPaused = function () {
    const gs = api.getGameState();
    return Boolean(
      gs && gs.saveState && gs.saveState.pauseStateBuffer && gs.saveState.pauseStateBuffer[0] === 1
    );
  };

  api.setPaused = function (paused) {
    const gs = api.getGameState();
    if (!gs || !gs.saveState || !gs.saveState.pauseStateBuffer) return false;
    gs.saveState.pauseStateBuffer[0] = paused ? 1 : 0;
    if (typeof gs.requestUiRefresh === "function") gs.requestUiRefresh();
    return true;
  };

  api.onGameReady = function (cb) {
    if (typeof cb !== "function") return () => {};
    listeners.add(cb);
    if (api.getGameState()) {
      try {
        cb(api);
      } catch (err) {
        console.error("[trafficity-mod-loader] onGameReady listener error:", err);
      }
    }
    return () => listeners.delete(cb);
  };

  // --- Shared Settings API for Mods ---
  const settingsPages = new Map();
  let settingsRuntime = null;

  api._bindSettingsRuntime = function (rt) {
    if (!settingsRuntime) settingsRuntime = rt;
  };

  api._getSettingsPage = function (id) {
    return settingsPages.get(id) || null;
  };

  api._renderSettingsMenuEntries = function (setView, jsxRuntime, busy) {
    const entries = Array.from(settingsPages.values())
      .filter((p) => p && p.id && p.id !== "keyBindings")
      .sort(
        (a, b) =>
          (a.order ?? 100) - (b.order ?? 100) || String(a.title).localeCompare(String(b.title))
      );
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
                className:
                  "main-menu-action-button settings-inline-action settings-inline-action--tall",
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

  api._ModSettingsSubpage = function (props) {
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
        el.textContent =
          "Failed to render settings page: " + (err && err.message ? err.message : String(err));
      }
      return () => {
        if (typeof cleanup === "function") {
          try {
            cleanup();
          } catch (err) {
            console.error("[trafficity-mod-loader] Settings page cleanup error:", err);
          }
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
      createStepperRow({
        label,
        valueLabel,
        onPrev,
        onNext,
        prevLabel = "Previous",
        nextLabel = "Next",
      }) {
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
          btn.className =
            "main-menu-action-button settings-inline-action settings-inline-action--tall settings-square-action";
          btn.setAttribute("aria-label", ariaLabel);
          const dPath = dir === "prev" ? "M7.25 2.75L4 6l3.25 3.25" : "M4.75 2.75L8 6 4.75 9.25";
          btn.innerHTML =
            '<svg class="settings-square-action-icon" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="' +
            dPath +
            '" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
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
        const resp = await fetch("/api/mod-settings/" + encodeURIComponent(modId), {
          cache: "no-store",
        });
        if (!resp.ok) return defaults === null ? null : { ...defaults };
        const data = await resp.json();
        if (data && typeof data === "object") {
          return defaults === null ? data : { ...defaults, ...data };
        }
        return defaults === null ? null : { ...defaults };
      } catch {
        return defaults === null ? null : { ...defaults };
      }
    },
    async save(modId, data) {
      const resp = await fetch("/api/mod-settings/" + encodeURIComponent(modId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data ?? {}),
      });
      if (!resp.ok) {
        throw new Error("Failed to save settings for " + modId + " (HTTP " + resp.status + ")");
      }
      return true;
    },
  };

  console.info(
    "[trafficity-mod-loader] Initialized with",
    api.mods.filter((m) => m.enabled).length,
    "enabled mod(s)"
  );
})();
