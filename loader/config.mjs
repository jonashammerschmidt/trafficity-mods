import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, "..");
export const MODS_DIR = path.join(REPO_ROOT, "mods");

function readLoaderVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version ? pkg.version : "0.1.0";
  } catch {
    return "0.1.0";
  }
}

export const LOADER_VERSION = readLoaderVersion();

const DEFAULT_STEAM_PATHS = [
  "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Trafficity",
  "C:\\Program Files\\Steam\\steamapps\\common\\Trafficity",
  "D:\\SteamLibrary\\steamapps\\common\\Trafficity",
  "E:\\SteamLibrary\\steamapps\\common\\Trafficity",
];

function readLocalConfig() {
  const cfgPath = path.join(REPO_ROOT, "local.config.json");
  if (!fs.existsSync(cfgPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (err) {
    console.warn(`[mod-loader] Failed to parse local.config.json: ${err.message}`);
    return {};
  }
}

export function resolveAsarPath(gameDir) {
  const resourcesDir = path.join(gameDir, "resources");
  const primary = path.join(resourcesDir, "app.asar");
  if (fs.existsSync(primary)) return primary;
  const original = path.join(resourcesDir, "app.original.asar");
  if (fs.existsSync(original)) return original;
  return null;
}

function findTrafficityInSteamVdf() {
  const vdfCandidates = [
    "C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf",
    "C:\\Program Files\\Steam\\steamapps\\libraryfolders.vdf",
  ];
  for (const vdfPath of vdfCandidates) {
    if (!fs.existsSync(vdfPath)) continue;
    try {
      const text = fs.readFileSync(vdfPath, "utf8");
      const matches = text.matchAll(/"path"\s+"([^"]+)"/g);
      for (const m of matches) {
        const libPath = m[1].replace(/\\\\/g, "\\");
        const candidate = path.join(libPath, "steamapps", "common", "Trafficity");
        if (resolveAsarPath(candidate)) {
          return candidate;
        }
      }
    } catch {
      // ignore VDF read errors
    }
  }
  return null;
}

export function resolveGameDir(cliGameDir = null) {
  const localCfg = readLocalConfig();
  const candidates = [
    cliGameDir,
    process.env.TRAFFICITY_DIR,
    localCfg.gameDir,
    ...DEFAULT_STEAM_PATHS,
  ].filter(Boolean);

  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    if (resolveAsarPath(resolved)) {
      return resolved;
    }
  }

  const fromVdf = findTrafficityInSteamVdf();
  if (fromVdf) return fromVdf;

  throw new Error(
    "Could not locate Trafficity installation (resources/app.asar). " +
      "Pass --game-dir=<path>, set TRAFFICITY_DIR, or create local.config.json with { \"gameDir\": \"...\" }."
  );
}

export function resolveModsDataDir() {
  if (process.env.TRAFFICITY_MODS_DATA_DIR) {
    return path.resolve(process.env.TRAFFICITY_MODS_DATA_DIR);
  }
  if (process.env.APPDATA) {
    return path.join(process.env.APPDATA, "Trafficity", "mods");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Trafficity", "mods");
  }
  return path.join(os.homedir(), ".local", "share", "Trafficity", "mods");
}
