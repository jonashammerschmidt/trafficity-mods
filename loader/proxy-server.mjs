import fsp from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { AsarReader } from "./asar-reader.mjs";
import { MODS_DIR, resolveAsarPath, resolveGameDir, resolveModsDataDir } from "./config.mjs";
import { isAllowedMutatingRequest, safeDecodeURIComponent, sendJson } from "./http-utils.mjs";
import { ModManager } from "./mod-manager.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_RUNTIME_PATH = path.join(__dirname, "client-runtime.js");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

const TEXT_EXTENSIONS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".map"]);

function setIsolationHeaders(res) {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
}

function normalizeUrlSubpath(rawPath) {
  const decoded = safeDecodeURIComponent(rawPath);
  if (decoded === null) return null;
  const normalized = path.posix.normalize("/" + decoded.replace(/\\/g, "/"));
  if (normalized.includes("..")) return null;
  return normalized.replace(/^\/+/, "");
}

/**
 * Loads Trafficity's own player-saves/store.js directly in-memory from app.asar
 * so save/settings/autosave endpoints match the installed game version 1:1
 * without duplicating or committing any base-game code.
 */
async function loadPlayerSavesStoreFromAsar(asarReader) {
  const code = await asarReader.readText("player-saves/store.js");
  const mod = { exports: {} };
  const requireFromHere = createRequire(import.meta.url);
  const wrapped = `(function(exports, require, module, __filename, __dirname) {\n${code}\n})`;
  const fn = vm.runInThisContext(wrapped, { filename: "app.asar/player-saves/store.js" });
  fn(mod.exports, requireFromHere, mod, "app.asar/player-saves/store.js", "app.asar/player-saves");
  return mod.exports;
}

export async function startModProxy(options = {}) {
  const gameDir = resolveGameDir(options.gameDir);
  const asarPath = resolveAsarPath(gameDir);
  if (!asarPath) {
    throw new Error(`Could not find resources/app.asar or resources/app.original.asar in ${gameDir}`);
  }
  const modsDir = options.modsDir || MODS_DIR;
  const modsDataDir = options.modsDataDir || resolveModsDataDir();
  const port = options.port ?? 0;

  const asarReader = await AsarReader.open(asarPath);
  let saveStore;
  let modManager;
  try {
    saveStore = options.saveStore || (await loadPlayerSavesStoreFromAsar(asarReader));
    modManager = new ModManager(modsDir, modsDataDir);
    await modManager.loadAll();
  } catch (err) {
    await asarReader.close();
    throw err;
  }

  // Cache patched bundle text per urlPath so spawning multiple workers doesn't
  // repeatedly re-read and re-transform multi-megabyte bundles from app.asar.
  const patchedBundleCache = new Map();
  let actualPort = port;

  const listDevSaveIds = () =>
    asarReader
      .listDir("src/dev-saves")
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .sort();

  const sendAsarFile = async (res, asarRelPath, urlPathForPatches = null) => {
    const ext = path.posix.extname(asarRelPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    setIsolationHeaders(res);
    res.setHeader("Content-Type", contentType);

    if (
      urlPathForPatches &&
      TEXT_EXTENSIONS.has(ext) &&
      modManager.hasPatchesFor(urlPathForPatches)
    ) {
      let patchedCode = patchedBundleCache.get(urlPathForPatches);
      if (patchedCode === undefined) {
        const source = await asarReader.readText(asarRelPath);
        const { code } = modManager.applyPatches(urlPathForPatches, source);
        patchedCode = code;
        patchedBundleCache.set(urlPathForPatches, patchedCode);
      }
      res.setHeader("Cache-Control", "no-store");
      res.end(patchedCode);
      return;
    }

    const data = await asarReader.readFile(asarRelPath);
    res.end(data);
  };

  const requestListener = async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      setIsolationHeaders(res);

      // Protect all state-mutating API endpoints from cross-origin / DNS-rebinding calls
      if (url.pathname.startsWith("/api/") && !isAllowedMutatingRequest(req, actualPort)) {
        sendJson(res, 403, { error: "Forbidden origin or host" });
        return;
      }

      // 1. Mod loader & custom mod APIs
      if (
        url.pathname === "/api/mods" ||
        url.pathname.startsWith("/api/mods/") ||
        url.pathname.startsWith("/api/mod-settings/")
      ) {
        const handled = await modManager.handleApi(req, res, url);
        if (handled) return;
      }

      // 2. Shared loader client runtime
      if (url.pathname === "/__loader/runtime.js" && req.method === "GET") {
        const js = await fsp.readFile(CLIENT_RUNTIME_PATH, "utf8");
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(js);
        return;
      }

      // 3. Mod client scripts & sibling ES modules (served fresh from disk for fast reload iteration)
      const modAssetMatch = url.pathname.match(/^\/__mods\/([^/]+)\/(.+)$/);
      if (modAssetMatch && req.method === "GET") {
        const modId = safeDecodeURIComponent(modAssetMatch[1]);
        const subPath = normalizeUrlSubpath(modAssetMatch[2]);
        const assetFile =
          modId && subPath ? modManager.resolveModModulePath(modId, subPath) : null;
        if (!assetFile) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("Mod script not found");
          return;
        }
        const js = await fsp.readFile(assetFile, "utf8");
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(js);
        return;
      }

      // 4. Vanilla Trafficity APIs (exact same contract as electron/static-server.js)
      if (url.pathname === "/api/dev-saves") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(listDevSaveIds()));
        return;
      }

      if (url.pathname === "/api/player-settings") {
        await saveStore.handlePlayerSettingsApi(req, res, url);
        return;
      }

      if (url.pathname === "/api/autosave-registry") {
        await saveStore.handleAutosaveRegistryApi(req, res, url);
        return;
      }

      if (
        url.pathname === "/api/player-saves" ||
        url.pathname.startsWith("/api/player-saves/")
      ) {
        await saveStore.handlePlayerSavesApi(req, res, url);
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: "API endpoint not found" });
        return;
      }

      if (url.pathname.startsWith("/dev-saves/")) {
        const sub = normalizeUrlSubpath(url.pathname.slice("/dev-saves/".length));
        const asarRel = sub ? `src/dev-saves/${sub}` : null;
        if (!asarRel || !asarReader.isFile(asarRel)) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }
        await sendAsarFile(res, asarRel);
        return;
      }

      // 5. Static frontend & worker bundles from dist/ inside app.asar (with SPA fallback)
      const rel = url.pathname === "/" ? "index.html" : normalizeUrlSubpath(url.pathname);
      let asarRel = rel ? `dist/${rel}` : "dist/index.html";
      let patchUrlPath = url.pathname === "/" ? "/index.html" : url.pathname;

      if (asarReader.isDirectory(asarRel)) {
        asarRel = `${asarRel}/index.html`;
        patchUrlPath = "/index.html";
      }

      if (!asarReader.isFile(asarRel)) {
        asarRel = "dist/index.html";
        patchUrlPath = "/index.html";
      }

      await sendAsarFile(res, asarRel, patchUrlPath);
    } catch (err) {
      console.error("[mod-loader] Request error:", err);
      if (!res.headersSent) {
        res.statusCode = 500;
        setIsolationHeaders(res);
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
      }
      res.end("Internal Server Error");
    }
  };

  const server = http.createServer(requestListener);

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
  } catch (err) {
    await asarReader.close();
    throw err;
  }

  const addr = server.address();
  actualPort = typeof addr === "object" && addr ? addr.port : port;
  const baseUrl = `http://127.0.0.1:${actualPort}`;

  const close = async () => {
    await new Promise((resolve) => server.close(() => resolve()));
    await asarReader.close();
  };

  return {
    server,
    url: baseUrl,
    port: actualPort,
    gameDir,
    asarPath,
    asarReader,
    modManager,
    close,
  };
}
