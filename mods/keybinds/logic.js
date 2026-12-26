export const MODIFIER_KEYS = new Set(["shift", "control", "alt", "meta", "os", "altgraph"]);
export const UNBINDABLE_KEYS = new Set([
  "escape",
  "meta",
  "os",
  "contextmenu",
  "dead",
  "unidentified",
  "process",
]);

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

export function normalizeSingleKey(rawKey) {
  if (!rawKey) return "";
  const k = rawKey.toLowerCase();
  if (k === "add") return "+";
  if (k === "subtract") return "-";
  return k;
}

export function formatCanonicalCombo(mods, key) {
  const ordered = [];
  if (mods.includes("ctrl") || mods.includes("control")) ordered.push("ctrl");
  if (mods.includes("alt")) ordered.push("alt");
  if (mods.includes("shift")) ordered.push("shift");
  if (!key) return "";
  return ordered.length ? `${ordered.join("+")}+${key}` : key;
}

export function normalizeCombo(combo) {
  if (!combo || typeof combo !== "string") return "";
  if (combo === " ") return " ";
  const trimmed = combo.trim();
  if (!trimmed) return "";
  if (trimmed === "+") return "+";
  const parts = trimmed.split("+");
  if (trimmed.endsWith("++")) {
    const mods = parts.slice(0, -2).map((p) => p.toLowerCase());
    return formatCanonicalCombo(mods, "+");
  }
  const key = normalizeSingleKey(parts[parts.length - 1]);
  const mods = parts.slice(0, -1).map((p) => p.toLowerCase());
  return formatCanonicalCombo(mods, key);
}

export function comboFromKeyboardEvent(e, heldOnly = false) {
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
  const isShiftedSymbol = key === "+" || key === "?" || key === "!";
  if (e.shiftKey && !isShiftedSymbol) mods.push("shift");
  return formatCanonicalCombo(mods, key);
}

export function eventMatchesCombo(e, combo) {
  if (!combo) return false;
  const norm = normalizeCombo(combo);
  if (!norm) return false;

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

  if (Boolean(e.ctrlKey || e.metaKey) !== reqCtrl) return false;
  if (Boolean(e.altKey) !== reqAlt) return false;

  const evKey = normalizeSingleKey(e.key);
  if (mainKey === "+") {
    return evKey === "+" || e.code === "NumpadAdd" || (e.code === "BracketRight" && evKey === "+");
  }
  if (mainKey === "-") {
    return (evKey === "-" || e.code === "NumpadSubtract") && Boolean(e.shiftKey) === reqShift;
  }

  if (Boolean(e.shiftKey) !== reqShift) return false;
  if (evKey === mainKey) return true;
  if (/^[0-9]$/.test(mainKey) && e.code === `Digit${mainKey}`) return true;
  return false;
}

export function formatComboLabel(combo) {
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

export function getPresetBindings(actions, presetId, presets) {
  const pid = presets[presetId] ? presetId : "trafficityPlus";
  const map = {};
  for (const [id, action] of actions) {
    map[id] = normalizeCombo((action.presets && action.presets[pid]) || "");
  }
  return map;
}

export function matchesPreset(actions, presetId, bindings, presets) {
  const expected = getPresetBindings(actions, presetId, presets);
  for (const id of actions.keys()) {
    if (normalizeCombo(bindings[id] || "") !== expected[id]) return false;
  }
  return true;
}

export function detectPreset(actions, bindings, presets) {
  if (matchesPreset(actions, "reimagined", bindings, presets)) return "reimagined";
  if (matchesPreset(actions, "trafficityPlus", bindings, presets)) return "trafficityPlus";
  return "custom";
}

/**
 * Sets a binding on `bindings` (mutating in-place) and swaps with any conflicting
 * action of the same held/discrete kind.
 */
export function applyBindingWithSwap(actions, bindings, actionId, combo) {
  const action = actions.get(actionId);
  if (!action) return false;
  const norm = normalizeCombo(combo);
  if (norm) {
    const prev = bindings[actionId] || "";
    for (const [otherId, otherAction] of actions) {
      if (otherId !== actionId && Boolean(otherAction.held) === Boolean(action.held)) {
        if (normalizeCombo(bindings[otherId] || "") === norm) {
          bindings[otherId] = prev;
        }
      }
    }
  }
  bindings[actionId] = norm;
  return true;
}
