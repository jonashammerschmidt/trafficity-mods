import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import handleApi, { validateBlueprintPayload } from "../mods/road-blueprints/api.mjs";

function makeReq(method, bodyObj = null) {
  const payload = bodyObj === null ? "" : typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  const stream = Readable.from(payload ? [Buffer.from(payload, "utf8")] : []);
  stream.method = method;
  return stream;
}

function makeRes() {
  const headers = new Map();
  let body = "";
  return {
    statusCode: 200,
    setHeader(k, v) {
      headers.set(k.toLowerCase(), v);
    },
    end(chunk = "") {
      body += chunk;
    },
    json() {
      return JSON.parse(body);
    },
  };
}

const VALID_BLUEPRINT = {
  name: "Cloverleaf Exchange",
  laneSections: [
    {
      points: [
        [0, 0, 0, 0, 0],
        [50, 0, 0, 0, 0],
      ],
      continuesFrom: null,
      continuesTo: null,
    },
  ],
  junctions: [],
  bounds: { width: 50, height: 10, minElevation: 0, maxElevation: 0 },
  previewPolylines: [[[0, 0, 0], [1, 0, 0]]],
};

test("validateBlueprintPayload rejects corrupt geometry and out-of-range references", () => {
  assert.throws(() => validateBlueprintPayload({ name: "Empty", laneSections: [] }), /at least one/);
  assert.throws(
    () => validateBlueprintPayload({ name: "Short", laneSections: [{ points: [[0, 0, 0, 0]] }] }),
    /between 2/
  );
  assert.throws(
    () =>
      validateBlueprintPayload({
        name: "NaN point",
        laneSections: [
          {
            points: [
              [0, 0, 0, 0],
              [NaN, 10, 0, 0],
            ],
          },
        ],
      }),
    /Invalid point tuple/
  );
  assert.throws(
    () =>
      validateBlueprintPayload({
        name: "Bad ref",
        laneSections: [
          {
            points: [
              [0, 0, 0, 0],
              [10, 0, 0, 0],
            ],
            continuesTo: 99,
          },
        ],
      }),
    /Out-of-range continuesTo/
  );
  assert.throws(
    () =>
      validateBlueprintPayload({
        name: "Bad junction",
        laneSections: VALID_BLUEPRINT.laneSections,
        junctions: [
          {
            direction: "left",
            leftTargetLanePoint: { laneSectionIdx: 5, pointIndex: 0 },
            rightTargetLanePoint: { laneSectionIdx: 0, pointIndex: 0 },
            laneEnds: [{ laneSectionIdx: 0, pointIndex: 0 }],
          },
        ],
      }),
    /laneSectionIdx/
  );
});

test("Road Blueprints API supports full CRUD and rejects unsafe IDs", async () => {
  const modDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "trafficity-bp-api-"));
  try {
    // Create
    const createRes = makeRes();
    await handleApi(makeReq("POST", VALID_BLUEPRINT), createRes, {
      subPath: "/blueprints",
      modDataDir,
    });
    assert.equal(createRes.statusCode, 201);
    const created = createRes.json().blueprint;
    assert.equal(created.name, "Cloverleaf Exchange");

    // List
    const listRes = makeRes();
    await handleApi(makeReq("GET"), listRes, { subPath: "/blueprints", modDataDir });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().blueprints.length, 1);

    // Get by id
    const getRes = makeRes();
    await handleApi(makeReq("GET"), getRes, {
      subPath: `/blueprints/${created.id}`,
      modDataDir,
    });
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.json().blueprint.laneSections.length, 1);

    // Rename
    const patchRes = makeRes();
    await handleApi(makeReq("PATCH", { name: "Renamed Interchange" }), patchRes, {
      subPath: `/blueprints/${created.id}`,
      modDataDir,
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().blueprint.name, "Renamed Interchange");

    // Unsafe ID blocked
    const badIdRes = makeRes();
    await handleApi(makeReq("GET"), badIdRes, { subPath: "/blueprints/..%2Fsecret", modDataDir });
    assert.equal(badIdRes.statusCode, 400);

    // Delete
    const delRes = makeRes();
    await handleApi(makeReq("DELETE"), delRes, {
      subPath: `/blueprints/${created.id}`,
      modDataDir,
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(delRes.json().ok, true);
  } finally {
    await fsp.rm(modDataDir, { recursive: true, force: true });
  }
});
