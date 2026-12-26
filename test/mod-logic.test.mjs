import assert from "node:assert/strict";
import test from "node:test";

import { createExportHook } from "../loader/patch-utils.mjs";
import {
  applyBindingWithSwap,
  detectPreset,
  eventMatchesCombo,
  formatComboLabel,
  normalizeCombo,
} from "../mods/keybinds/logic.js";
import {
  buildChunkConstructionAction,
  buildConstructionActionForBlueprint,
  captureBlueprintFromLaneSections,
  groupBlueprintIntoGluedSegments,
} from "../mods/road-blueprints/geometry.js";

test("createExportHook wraps Parcel export in TDZ-safe lazy binding", () => {
  const hook = createExportHook({ exportName: "myFn", hookPath: "_test.myFn" });
  const src = 'e(t.exports,"myFn",()=>ab);let ab=()=>1;';
  const res = hook.transform(src);
  assert.equal(res.matched, true);
  assert.match(res.code, /window\.__trafficityModAPI\._test\.myFn=\(\.\.\._a\)=>\(ab\)\(\.\.\._a\)/);

  const miss = hook.transform("const x = 1;");
  assert.equal(miss.matched, false);
});

test("keybinds logic normalizes, matches, formats, detects presets, and swaps conflicts", () => {
  assert.equal(normalizeCombo("Shift+Ctrl+A"), "ctrl+shift+a");
  assert.equal(normalizeCombo("Ctrl++"), "ctrl++");
  assert.equal(normalizeCombo(" "), " ");
  assert.equal(formatComboLabel("ctrl+shift+tab"), "Ctrl + Shift + Tab");
  assert.equal(formatComboLabel(" "), "Space");

  assert.equal(
    eventMatchesCombo({ key: "a", ctrlKey: true, altKey: false, shiftKey: true, code: "KeyA" }, "ctrl+shift+a"),
    true
  );
  assert.equal(
    eventMatchesCombo({ key: "+", ctrlKey: false, altKey: false, shiftKey: true, code: "NumpadAdd" }, "+"),
    true
  );
  assert.equal(
    eventMatchesCombo({ key: " ", ctrlKey: false, altKey: false, shiftKey: false }, " "),
    true
  );

  const presets = { trafficityPlus: {}, reimagined: {} };
  const actions = new Map([
    ["a1", { id: "a1", held: false, presets: { trafficityPlus: "q", reimagined: "1" } }],
    ["a2", { id: "a2", held: false, presets: { trafficityPlus: "e", reimagined: "2" } }],
    ["h1", { id: "h1", held: true, presets: { trafficityPlus: "w", reimagined: "w" } }],
  ]);
  const bindings = { a1: "q", a2: "e", h1: "w" };
  assert.equal(detectPreset(actions, bindings, presets), "trafficityPlus");

  // Swapping a1 to "e" moves a2 to "q"
  applyBindingWithSwap(actions, bindings, "a1", "e");
  assert.equal(bindings.a1, "e");
  assert.equal(bindings.a2, "q");
  assert.equal(detectPreset(actions, bindings, presets), "custom");
});

test("road-blueprints geometry captures, groups, rotates, and builds chunked construction actions", () => {
  const makeLanePoints = (arr) => ({
    length: arr.length,
    x: (i) => arr[i].x,
    y: (i) => arr[i].y,
    a: (i) => arr[i].a,
    elevation: (i) => arr[i].elevation,
    curvature: (i) => arr[i].curvature || 0,
  });

  const lane1 = {
    id: 10,
    points: makeLanePoints([
      { x: 0, y: 0, a: 0, elevation: 0 },
      { x: 100, y: 0, a: 0, elevation: 0 },
    ]),
    continuesTo: 20,
    leftGluedLaneSectionId: undefined,
    rightGluedLaneSectionId: undefined,
  };
  const lane2 = {
    id: 20,
    points: makeLanePoints([
      { x: 100, y: 0, a: 0, elevation: 1 },
      { x: 200, y: 0, a: 0, elevation: 1 },
    ]),
    continuesFrom: 10,
  };

  const gs = { saveState: { junctions: {}, drivingSide: "right" } };
  const captured = captureBlueprintFromLaneSections(gs, [lane1, lane2]);
  assert.equal(captured.laneSections.length, 2);
  assert.equal(captured.bounds.minElevation, 0);
  assert.equal(captured.bounds.maxElevation, 1);
  assert.equal(captured.laneSections[0].continuesTo, 1);
  assert.equal(captured.laneSections[1].continuesFrom, 0);

  // Lower elevation segment sorted first
  const segments = groupBlueprintIntoGluedSegments(captured);
  assert.deepEqual(segments, [[0], [1]]);

  const hooks = {
    getLanePoints: () => ({ fromArray: (arr) => arr }),
    computeJunctionPathSet: () => ({ crossablePathSet: [], lockCount: 0 }),
  };

  // Full build rotated 90 degrees around (500, 500)
  const full = buildConstructionActionForBlueprint(gs, captured, 500, 500, 90, hooks);
  assert.equal(full.steps.length, 2);
  // First point was dx=-100, dy=0 -> rotated 90 deg -> x=500, y=400
  const p0 = full.steps[0].laneSection.points[0];
  assert.ok(Math.abs(p0.x - 500) < 0.01);
  assert.ok(Math.abs(p0.y - 400) < 0.01);

  // Chunked build links second chunk to already-placed first chunk
  const placed = new Map([[0, 777]]);
  const chunk = buildChunkConstructionAction(gs, captured, [1], placed, 500, 500, 0, hooks);
  assert.equal(chunk.action.steps.some((s) => s.type === "create continues link" && s.fromLaneSectionId === 777), true);
});

test("buildConstructionActionForBlueprint strips dangling draft junction refs if junction rebuild fails", () => {
  const blueprint = {
    laneSections: [
      {
        points: [
          [0, 0, 0, 0, 0],
          [50, 0, 0, 0, 0],
        ],
        continuesFrom: null,
        continuesTo: null,
        junctionIdsOnLeft: [0],
        junctionIdsOnRight: [1],
        junctionIdxAtStart: 0,
        junctionIdxAtEnd: 1,
      },
    ],
    junctions: [
      {
        direction: "left",
        isKeepClear: false,
        leftTargetLanePoint: { laneSectionIdx: 0, pointIndex: 0 },
        rightTargetLanePoint: { laneSectionIdx: 0, pointIndex: 1 },
        laneEnds: [{ laneSectionIdx: 0, pointIndex: 0 }],
      },
      {
        direction: "right",
        isKeepClear: false,
        leftTargetLanePoint: { laneSectionIdx: 0, pointIndex: 0 },
        rightTargetLanePoint: { laneSectionIdx: 0, pointIndex: 1 },
        laneEnds: [{ laneSectionIdx: 0, pointIndex: 1 }],
      },
    ],
  };

  let calls = 0;
  const hooks = {
    getLanePoints: () => ({ fromArray: (arr) => arr }),
    computeJunctionPathSet: () => {
      calls++;
      if (calls === 1) throw new Error("bad junction");
      return { crossablePathSet: {}, lockCount: 1 };
    },
  };

  const gs = { saveState: { drivingSide: "right" } };
  const action = buildConstructionActionForBlueprint(gs, blueprint, 0, 0, 0, hooks);
  const laneStep = action.steps.find((s) => s.type === "create lane section");
  const juncSteps = action.steps.filter((s) => s.type === "create junction");

  assert.equal(juncSteps.length, 1);
  assert.equal(juncSteps[0].junction.id, -2);
  assert.deepEqual(laneStep.laneSection.junctionIdsOnLeft, []);
  assert.deepEqual(laneStep.laneSection.junctionIdsOnRight, [-2]);
  assert.equal(laneStep.laneSection.junctionIdAtStart, undefined);
  assert.equal(laneStep.laneSection.junctionIdAtEnd, -2);
});
