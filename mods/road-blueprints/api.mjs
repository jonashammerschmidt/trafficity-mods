import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const BLUEPRINT_SCHEMA_VERSION = 1;
const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MB safety cap

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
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

function isSafeId(id) {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}

function slugifyName(name) {
  const base = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "blueprint";
}

function sanitizeName(name) {
  const trimmed = String(name || "").trim().replace(/\s+/g, " ");
  return trimmed.slice(0, 80);
}

function validateBlueprintPayload(body) {
  const name = sanitizeName(body.name);
  if (!name) {
    throw Object.assign(new Error("Blueprint name is required"), { statusCode: 400 });
  }
  if (!Array.isArray(body.laneSections) || body.laneSections.length === 0) {
    throw Object.assign(new Error("Blueprint must contain at least one lane section"), { statusCode: 400 });
  }
  const junctions = Array.isArray(body.junctions) ? body.junctions : [];
  const bounds =
    body.bounds && typeof body.bounds === "object"
      ? {
          width: Number(body.bounds.width) || 0,
          height: Number(body.bounds.height) || 0,
          minElevation: Number(body.bounds.minElevation) || 0,
          maxElevation: Number(body.bounds.maxElevation) || 0,
        }
      : { width: 0, height: 0, minElevation: 0, maxElevation: 0 };

  return {
    schemaVersion: BLUEPRINT_SCHEMA_VERSION,
    name,
    laneSections: body.laneSections,
    junctions,
    bounds,
    previewPolylines: Array.isArray(body.previewPolylines) ? body.previewPolylines : [],
  };
}

function toSummary(bp) {
  return {
    id: bp.id,
    schemaVersion: bp.schemaVersion || BLUEPRINT_SCHEMA_VERSION,
    name: bp.name,
    createdAt: bp.createdAt,
    updatedAt: bp.updatedAt,
    laneSectionCount: Array.isArray(bp.laneSections) ? bp.laneSections.length : 0,
    junctionCount: Array.isArray(bp.junctions) ? bp.junctions.length : 0,
    bounds: bp.bounds || { width: 0, height: 0, minElevation: 0, maxElevation: 0 },
    previewPolylines: Array.isArray(bp.previewPolylines) ? bp.previewPolylines : [],
  };
}

export default async function handleApi(req, res, { subPath, modDataDir }) {
  const blueprintsDir = path.join(modDataDir, "blueprints");

  try {
    // GET /api/mods/road-blueprints/blueprints
    if (subPath === "/blueprints" && req.method === "GET") {
      if (!fs.existsSync(blueprintsDir)) {
        sendJson(res, 200, { blueprints: [] });
        return;
      }
      const entries = await fsp.readdir(blueprintsDir);
      const list = [];
      for (const file of entries) {
        if (!file.endsWith(".json")) continue;
        try {
          const raw = await fsp.readFile(path.join(blueprintsDir, file), "utf8");
          const parsed = JSON.parse(raw);
          if (parsed && parsed.id && parsed.name) {
            list.push(toSummary(parsed));
          }
        } catch (err) {
          console.warn(`[road-blueprints] Skipping unreadable blueprint "${file}": ${err.message}`);
        }
      }
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      sendJson(res, 200, { blueprints: list });
      return;
    }

    // POST /api/mods/road-blueprints/blueprints
    if (subPath === "/blueprints" && req.method === "POST") {
      const body = await readJsonBody(req);
      const validated = validateBlueprintPayload(body);
      const now = Date.now();
      const shortHex = crypto.randomBytes(4).toString("hex");
      const id = `${slugifyName(validated.name)}-${shortHex}`;
      const record = {
        id,
        ...validated,
        createdAt: now,
        updatedAt: now,
      };
      await fsp.mkdir(blueprintsDir, { recursive: true });
      await fsp.writeFile(
        path.join(blueprintsDir, `${id}.json`),
        JSON.stringify(record, null, 2),
        "utf8"
      );
      sendJson(res, 201, { blueprint: toSummary(record) });
      return;
    }

    // /api/mods/road-blueprints/blueprints/:id
    const itemMatch = subPath.match(/^\/blueprints\/([^/]+)$/);
    if (itemMatch) {
      const id = decodeURIComponent(itemMatch[1]);
      if (!isSafeId(id)) {
        sendJson(res, 400, { error: "Invalid blueprint id" });
        return;
      }
      const filePath = path.join(blueprintsDir, `${id}.json`);

      if (req.method === "GET") {
        if (!fs.existsSync(filePath)) {
          sendJson(res, 404, { error: "Blueprint not found" });
          return;
        }
        const raw = await fsp.readFile(filePath, "utf8");
        sendJson(res, 200, { blueprint: JSON.parse(raw) });
        return;
      }

      if (req.method === "PATCH") {
        if (!fs.existsSync(filePath)) {
          sendJson(res, 404, { error: "Blueprint not found" });
          return;
        }
        const body = await readJsonBody(req);
        const name = sanitizeName(body.name);
        if (!name) {
          sendJson(res, 400, { error: "Blueprint name is required" });
          return;
        }
        const existing = JSON.parse(await fsp.readFile(filePath, "utf8"));
        existing.name = name;
        existing.updatedAt = Date.now();
        await fsp.writeFile(filePath, JSON.stringify(existing, null, 2), "utf8");
        sendJson(res, 200, { blueprint: toSummary(existing) });
        return;
      }

      if (req.method === "DELETE") {
        if (!fs.existsSync(filePath)) {
          sendJson(res, 404, { error: "Blueprint not found" });
          return;
        }
        await fsp.unlink(filePath);
        sendJson(res, 200, { ok: true, id });
        return;
      }

      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    const status = err && err.statusCode ? err.statusCode : 500;
    sendJson(res, status, { error: err && err.message ? err.message : String(err) });
  }
}
