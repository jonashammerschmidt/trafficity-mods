import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import {
  isSafeId,
  readJsonBody,
  resolveContainedPath,
  safeDecodeURIComponent,
  sendJson,
  writeFileAtomic,
} from "../../loader/http-utils.mjs";

const BLUEPRINT_SCHEMA_VERSION = 1;
const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MB safety cap
const MAX_LANE_SECTIONS = 5000;
const MAX_POINTS_PER_LANE = 50000;
const MAX_JUNCTIONS = 5000;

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

function badRequest(msg) {
  return Object.assign(new Error(msg), { statusCode: 400 });
}

function isValidOptionalIndex(val, maxExclusive) {
  if (val === null || val === undefined) return true;
  return Number.isInteger(val) && val >= 0 && val < maxExclusive;
}

function validateLanePointRef(ref, laneCount, label) {
  if (!ref || typeof ref !== "object") {
    throw badRequest(`Invalid ${label}: expected object`);
  }
  if (!Number.isInteger(ref.laneSectionIdx) || ref.laneSectionIdx < 0 || ref.laneSectionIdx >= laneCount) {
    throw badRequest(`Invalid ${label}.laneSectionIdx`);
  }
  if (!Number.isInteger(ref.pointIndex) || ref.pointIndex < 0) {
    throw badRequest(`Invalid ${label}.pointIndex`);
  }
}

export function validateBlueprintPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Blueprint payload must be a JSON object");
  }
  const name = sanitizeName(body.name);
  if (!name) {
    throw badRequest("Blueprint name is required");
  }
  if (!Array.isArray(body.laneSections) || body.laneSections.length === 0) {
    throw badRequest("Blueprint must contain at least one lane section");
  }
  if (body.laneSections.length > MAX_LANE_SECTIONS) {
    throw badRequest(`Blueprint exceeds maximum of ${MAX_LANE_SECTIONS} lane sections`);
  }

  const laneCount = body.laneSections.length;
  const junctions = Array.isArray(body.junctions) ? body.junctions : [];
  if (junctions.length > MAX_JUNCTIONS) {
    throw badRequest(`Blueprint exceeds maximum of ${MAX_JUNCTIONS} junctions`);
  }
  const junctionCount = junctions.length;

  for (let i = 0; i < laneCount; i++) {
    const ls = body.laneSections[i];
    if (!ls || typeof ls !== "object") {
      throw badRequest(`Invalid lane section at index ${i}`);
    }
    if (!Array.isArray(ls.points) || ls.points.length < 2 || ls.points.length > MAX_POINTS_PER_LANE) {
      throw badRequest(`Lane section ${i} must have between 2 and ${MAX_POINTS_PER_LANE} points`);
    }
    for (let p = 0; p < ls.points.length; p++) {
      const pt = ls.points[p];
      if (
        !Array.isArray(pt) ||
        pt.length < 4 ||
        !Number.isFinite(pt[0]) ||
        !Number.isFinite(pt[1]) ||
        !Number.isFinite(pt[2]) ||
        !Number.isFinite(pt[3]) ||
        (pt.length >= 5 && !Number.isFinite(pt[4]))
      ) {
        throw badRequest(`Invalid point tuple in lane section ${i} at point ${p}`);
      }
    }

    const laneIdxFields = [
      "continuesFrom",
      "continuesTo",
      "leftGluedLaneSectionIdx",
      "rightGluedLaneSectionIdx",
      "oppositeDirectionGluedLaneSectionIdx",
      "oppositeDirectionStartGluedLaneSectionIdx",
      "oppositeDirectionEndGluedLaneSectionIdx",
    ];
    for (const field of laneIdxFields) {
      if (!isValidOptionalIndex(ls[field], laneCount)) {
        throw badRequest(`Out-of-range ${field} in lane section ${i}`);
      }
    }

    if (ls.endOnlyGluedLaneSectionIdxs !== null && ls.endOnlyGluedLaneSectionIdxs !== undefined) {
      if (typeof ls.endOnlyGluedLaneSectionIdxs !== "object" || Array.isArray(ls.endOnlyGluedLaneSectionIdxs)) {
        throw badRequest(`Invalid endOnlyGluedLaneSectionIdxs in lane section ${i}`);
      }
      for (const val of Object.values(ls.endOnlyGluedLaneSectionIdxs)) {
        if (!isValidOptionalIndex(val, laneCount)) {
          throw badRequest(`Out-of-range endOnlyGluedLaneSectionIdxs value in lane section ${i}`);
        }
      }
    }

    if (!isValidOptionalIndex(ls.junctionIdxAtStart, junctionCount)) {
      throw badRequest(`Out-of-range junctionIdxAtStart in lane section ${i}`);
    }
    if (!isValidOptionalIndex(ls.junctionIdxAtEnd, junctionCount)) {
      throw badRequest(`Out-of-range junctionIdxAtEnd in lane section ${i}`);
    }
    for (const listField of ["junctionIdsOnLeft", "junctionIdsOnRight"]) {
      if (ls[listField] !== undefined) {
        if (
          !Array.isArray(ls[listField]) ||
          ls[listField].some((ji) => !Number.isInteger(ji) || ji < 0 || ji >= junctionCount)
        ) {
          throw badRequest(`Invalid ${listField} in lane section ${i}`);
        }
      }
    }
  }

  for (let j = 0; j < junctionCount; j++) {
    const junc = junctions[j];
    if (!junc || typeof junc !== "object") {
      throw badRequest(`Invalid junction at index ${j}`);
    }
    validateLanePointRef(junc.leftTargetLanePoint, laneCount, `junction[${j}].leftTargetLanePoint`);
    validateLanePointRef(junc.rightTargetLanePoint, laneCount, `junction[${j}].rightTargetLanePoint`);
    if (!Array.isArray(junc.laneEnds) || junc.laneEnds.length === 0) {
      throw badRequest(`junction[${j}].laneEnds must be a non-empty array`);
    }
    for (let e = 0; e < junc.laneEnds.length; e++) {
      validateLanePointRef(junc.laneEnds[e], laneCount, `junction[${j}].laneEnds[${e}]`);
    }
  }

  const bounds =
    body.bounds && typeof body.bounds === "object"
      ? {
          width: Number.isFinite(Number(body.bounds.width)) ? Number(body.bounds.width) : 0,
          height: Number.isFinite(Number(body.bounds.height)) ? Number(body.bounds.height) : 0,
          minElevation: Number.isFinite(Number(body.bounds.minElevation))
            ? Number(body.bounds.minElevation)
            : 0,
          maxElevation: Number.isFinite(Number(body.bounds.maxElevation))
            ? Number(body.bounds.maxElevation)
            : 0,
        }
      : { width: 0, height: 0, minElevation: 0, maxElevation: 0 };

  const previewPolylines = Array.isArray(body.previewPolylines)
    ? body.previewPolylines.filter(
        (poly) =>
          Array.isArray(poly) &&
          poly.every(
            (pt) =>
              Array.isArray(pt) &&
              pt.length >= 2 &&
              Number.isFinite(pt[0]) &&
              Number.isFinite(pt[1])
          )
      )
    : [];

  return {
    schemaVersion: BLUEPRINT_SCHEMA_VERSION,
    name,
    laneSections: body.laneSections,
    junctions,
    bounds,
    previewPolylines,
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
      const body = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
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
      const filePath = resolveContainedPath(blueprintsDir, `${id}.json`);
      if (!filePath) {
        sendJson(res, 400, { error: "Invalid blueprint id" });
        return;
      }
      await writeFileAtomic(filePath, JSON.stringify(record, null, 2));
      sendJson(res, 201, { blueprint: toSummary(record) });
      return;
    }

    // /api/mods/road-blueprints/blueprints/:id
    const itemMatch = subPath.match(/^\/blueprints\/([^/]+)$/);
    if (itemMatch) {
      const id = safeDecodeURIComponent(itemMatch[1]);
      if (!isSafeId(id)) {
        sendJson(res, 400, { error: "Invalid blueprint id" });
        return;
      }
      const filePath = resolveContainedPath(blueprintsDir, `${id}.json`);
      if (!filePath) {
        sendJson(res, 400, { error: "Invalid blueprint id" });
        return;
      }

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
        const body = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
        const name = sanitizeName(body.name);
        if (!name) {
          sendJson(res, 400, { error: "Blueprint name is required" });
          return;
        }
        const existing = JSON.parse(await fsp.readFile(filePath, "utf8"));
        existing.name = name;
        existing.updatedAt = Date.now();
        await writeFileAtomic(filePath, JSON.stringify(existing, null, 2));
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
