import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

export function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

export function safeDecodeURIComponent(raw) {
  if (typeof raw !== "string") return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function isSafeId(id) {
  return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id);
}

/**
 * Resolves segments under rootDir and returns the absolute path only if it stays
 * strictly inside rootDir. Returns null on path traversal attempts.
 */
export function resolveContainedPath(rootDir, ...segments) {
  const base = path.resolve(rootDir);
  const target = path.resolve(base, ...segments);
  const rel = path.relative(base, target);
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return target;
}

export async function readJsonBody(req, { maxBytes = 1024 * 1024 } = {}) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Request body too large"), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { statusCode: 400 });
  }
}

const writeQueues = new Map();

/**
 * Serializes concurrent writes to the same file path and writes atomically
 * via a sibling temp file + rename so partial/corrupt JSON is never persisted.
 */
export function writeFileAtomic(filePath, content) {
  const resolved = path.resolve(filePath);
  const prev = writeQueues.get(resolved) || Promise.resolve();

  const next = prev
    .catch(() => {})
    .then(async () => {
      const dir = path.dirname(resolved);
      await fsp.mkdir(dir, { recursive: true });
      const tmpPath = `${resolved}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      try {
        await fsp.writeFile(tmpPath, content, "utf8");
        try {
          await fsp.rename(tmpPath, resolved);
        } catch (err) {
          // On Windows, AV or concurrent readers can transiently return EPERM/EBUSY on rename.
          if (err && (err.code === "EPERM" || err.code === "EBUSY" || err.code === "EACCES")) {
            await new Promise((r) => setTimeout(r, 25));
            await fsp.rename(tmpPath, resolved);
          } else {
            throw err;
          }
        }
      } catch (err) {
        await fsp.rm(tmpPath, { force: true }).catch(() => {});
        throw err;
      }
    });

  const tracked = next.finally(() => {
    if (writeQueues.get(resolved) === tracked) {
      writeQueues.delete(resolved);
    }
  });
  writeQueues.set(resolved, tracked);
  return tracked;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Validates that state-mutating requests originate from the local proxy itself
 * (blocks cross-site CSRF and DNS rebinding attacks against 127.0.0.1).
 */
export function isAllowedMutatingRequest(req, expectedPort) {
  if (!MUTATING_METHODS.has((req.method || "").toUpperCase())) return true;

  const allowedHosts = new Set([`127.0.0.1:${expectedPort}`, `localhost:${expectedPort}`]);
  const host = String(req.headers.host || "").toLowerCase();
  if (host && !allowedHosts.has(host)) {
    return false;
  }

  const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      const originHost = parsed.host.toLowerCase();
      if (parsed.protocol !== "http:" || !allowedHosts.has(originHost)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}
