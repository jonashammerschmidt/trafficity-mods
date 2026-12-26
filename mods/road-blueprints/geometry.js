export const DEG_TO_RAD = Math.PI / 180;

export function normalizeAngle(rad) {
  let a = rad;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

export function normalizeDeg(deg) {
  let d = ((deg % 360) + 360) % 360;
  if (d === 360) d = 0;
  return d;
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

export function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function collectRoundaboutLaneSectionIds(saveState) {
  const ids = new Set();
  const roundabouts = saveState && saveState.roundabouts;
  if (!roundabouts) return ids;
  for (const rb of Object.values(roundabouts)) {
    if (!rb) continue;
    if (Array.isArray(rb.laneSectionIds)) {
      for (const id of rb.laneSectionIds) ids.add(id);
    }
    if (Array.isArray(rb.ringLaneSectionIds)) {
      for (const id of rb.ringLaneSectionIds) ids.add(id);
    }
    if (rb.network && Array.isArray(rb.network.laneSectionIds)) {
      for (const id of rb.network.laneSectionIds) ids.add(id);
    }
  }
  return ids;
}

export function findLaneSectionsInWorldRect(gs, minX, minY, maxX, maxY) {
  const saveState = gs.saveState;
  const allLanes = saveState.laneSections || {};
  const roundaboutLaneIds = collectRoundaboutLaneSectionIds(saveState);
  const matched = [];

  for (const ls of Object.values(allLanes)) {
    if (!ls || !ls.points || ls.points.length === 0) continue;
    if (roundaboutLaneIds.has(ls.id)) continue;

    const pts = ls.points;
    const len = pts.length;
    let insideCount = 0;
    for (let i = 0; i < len; i++) {
      const x = pts.x(i);
      const y = pts.y(i);
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
        insideCount++;
      }
    }
    if (insideCount > 0 && insideCount * 2 >= len) {
      matched.push(ls);
    }
  }
  return matched;
}

export function captureBlueprintFromLaneSections(gs, selectedLanes) {
  if (!selectedLanes || selectedLanes.length === 0) return null;

  const saveState = gs.saveState;
  const selectedLaneIds = new Set(selectedLanes.map((ls) => ls.id));
  const laneIdToLocalIdx = new Map();
  selectedLanes.forEach((ls, idx) => laneIdToLocalIdx.set(ls.id, idx));

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let minElevation = Infinity;
  let maxElevation = -Infinity;

  for (const ls of selectedLanes) {
    const pts = ls.points;
    for (let i = 0; i < pts.length; i++) {
      const x = pts.x(i);
      const y = pts.y(i);
      const el = pts.elevation(i);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (el < minElevation) minElevation = el;
      if (el > maxElevation) maxElevation = el;
    }
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);

  const allJunctions = saveState.junctions || {};
  const includedJunctions = [];
  const junctionIdToLocalIdx = new Map();

  for (const j of Object.values(allJunctions)) {
    if (!j || !j.leftTargetLanePoint || !j.rightTargetLanePoint || !Array.isArray(j.laneEnds)) {
      continue;
    }
    if (!selectedLaneIds.has(j.leftTargetLanePoint.laneSectionId)) continue;
    if (!selectedLaneIds.has(j.rightTargetLanePoint.laneSectionId)) continue;
    if (j.laneEnds.length === 0) continue;
    if (!j.laneEnds.every((e) => selectedLaneIds.has(e.laneSectionId))) continue;

    const localIdx = includedJunctions.length;
    junctionIdToLocalIdx.set(j.id, localIdx);
    includedJunctions.push({
      direction: j.direction,
      isKeepClear: Boolean(j.isKeepClear),
      leftTargetLanePoint: {
        laneSectionIdx: laneIdToLocalIdx.get(j.leftTargetLanePoint.laneSectionId),
        pointIndex: j.leftTargetLanePoint.pointIndex,
      },
      rightTargetLanePoint: {
        laneSectionIdx: laneIdToLocalIdx.get(j.rightTargetLanePoint.laneSectionId),
        pointIndex: j.rightTargetLanePoint.pointIndex,
      },
      laneEnds: j.laneEnds.map((e) => ({
        laneSectionIdx: laneIdToLocalIdx.get(e.laneSectionId),
        pointIndex: e.pointIndex,
      })),
    });
  }

  const mapLane = (id) =>
    id !== undefined && laneIdToLocalIdx.has(id) ? laneIdToLocalIdx.get(id) : null;
  const mapJunc = (id) =>
    id !== undefined && junctionIdToLocalIdx.has(id) ? junctionIdToLocalIdx.get(id) : null;

  const mapEndOnly = (obj) => {
    if (!obj || typeof obj !== "object") return null;
    const out = {};
    let any = false;
    for (const k of [
      "frontLeft",
      "frontRight",
      "backLeft",
      "backRight",
      "frontOppositeDirection",
      "backOppositeDirection",
    ]) {
      const mapped = mapLane(obj[k]);
      if (mapped !== null) {
        out[k] = mapped;
        any = true;
      }
    }
    return any ? out : null;
  };

  const serializedLanes = [];
  const previewPolylines = [];
  const maxDim = Math.max(width, height, 1);

  for (const ls of selectedLanes) {
    const pts = ls.points;
    const pointTuples = [];
    const poly = [];
    const stride = Math.max(1, Math.floor(pts.length / 18));

    for (let i = 0; i < pts.length; i++) {
      const dx = pts.x(i) - centerX;
      const dy = pts.y(i) - centerY;
      const a = pts.a(i);
      const el = pts.elevation(i);
      const curv = pts.curvature(i);
      pointTuples.push([round2(dx), round2(dy), round4(a), round2(el), round4(curv)]);

      if (i === 0 || i === pts.length - 1 || i % stride === 0) {
        poly.push([round4(dx / maxDim), round4(dy / maxDim), Math.round(el)]);
      }
    }

    previewPolylines.push(poly);

    const junctionIdsOnLeft = Array.isArray(ls.junctionIdsOnLeft)
      ? ls.junctionIdsOnLeft.map(mapJunc).filter((v) => v !== null)
      : [];
    const junctionIdsOnRight = Array.isArray(ls.junctionIdsOnRight)
      ? ls.junctionIdsOnRight.map(mapJunc).filter((v) => v !== null)
      : [];

    serializedLanes.push({
      points: pointTuples,
      continuesFrom: mapLane(ls.continuesFrom),
      continuesTo: mapLane(ls.continuesTo),
      leftGluedLaneSectionIdx: mapLane(ls.leftGluedLaneSectionId),
      rightGluedLaneSectionIdx: mapLane(ls.rightGluedLaneSectionId),
      oppositeDirectionGluedLaneSectionIdx: mapLane(ls.oppositeDirectionGluedLaneSectionId),
      oppositeDirectionStartGluedLaneSectionIdx: mapLane(
        ls.oppositeDirectionStartGluedLaneSectionId
      ),
      oppositeDirectionEndGluedLaneSectionIdx: mapLane(ls.oppositeDirectionEndGluedLaneSectionId),
      endOnlyGluedLaneSectionIdxs: mapEndOnly(ls.endOnlyGluedLaneSectionIds),
      junctionIdsOnLeft,
      junctionIdsOnRight,
      junctionIdxAtStart: mapJunc(ls.junctionIdAtStart),
      junctionIdxAtEnd: mapJunc(ls.junctionIdAtEnd),
    });
  }

  return {
    laneSections: serializedLanes,
    junctions: includedJunctions,
    bounds: {
      width: Math.round(width),
      height: Math.round(height),
      minElevation: Math.round(minElevation),
      maxElevation: Math.round(maxElevation),
    },
    previewPolylines,
  };
}

export function transformBlueprintPoints(srcPoints, centerX, centerY, angleRad) {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const ptsArr = new Array(srcPoints.length);
  for (let p = 0; p < srcPoints.length; p++) {
    const tuple = srcPoints[p];
    const dx = tuple[0];
    const dy = tuple[1];
    ptsArr[p] = {
      x: centerX + dx * cos - dy * sin,
      y: centerY + dx * sin + dy * cos,
      a: normalizeAngle(tuple[2] + angleRad),
      elevation: tuple[3],
      curvature: tuple[4] || 0,
    };
  }
  return ptsArr;
}

function buildEndOnlyLinks(endOnlySrc, resolveLaneId) {
  if (!endOnlySrc || typeof endOnlySrc !== "object") return undefined;
  return {
    frontLeft: resolveLaneId(endOnlySrc.frontLeft),
    frontRight: resolveLaneId(endOnlySrc.frontRight),
    backLeft: resolveLaneId(endOnlySrc.backLeft),
    backRight: resolveLaneId(endOnlySrc.backRight),
    frontOppositeDirection: resolveLaneId(endOnlySrc.frontOppositeDirection),
    backOppositeDirection: resolveLaneId(endOnlySrc.backOppositeDirection),
  };
}

function createDraftLaneSection({
  src,
  id,
  LanePoints,
  centerX,
  centerY,
  angleRad,
  resolveLaneId,
  resolveJuncId,
}) {
  const ptsArr = transformBlueprintPoints(src.points, centerX, centerY, angleRad);
  return {
    id,
    points: LanePoints.fromArray(ptsArr),
    continuesFrom: resolveLaneId(src.continuesFrom),
    continuesTo: resolveLaneId(src.continuesTo),
    merges: [],
    turnsLeftOnTo: [],
    turnsRightOnTo: [],
    receivesLeftTurnFrom: [],
    receivesRightTurnFrom: [],
    leftGluedLaneSectionId: resolveLaneId(src.leftGluedLaneSectionIdx),
    rightGluedLaneSectionId: resolveLaneId(src.rightGluedLaneSectionIdx),
    oppositeDirectionGluedLaneSectionId: resolveLaneId(src.oppositeDirectionGluedLaneSectionIdx),
    oppositeDirectionStartGluedLaneSectionId: resolveLaneId(
      src.oppositeDirectionStartGluedLaneSectionIdx
    ),
    oppositeDirectionEndGluedLaneSectionId: resolveLaneId(
      src.oppositeDirectionEndGluedLaneSectionIdx
    ),
    endOnlyGluedLaneSectionIds: buildEndOnlyLinks(src.endOnlyGluedLaneSectionIdxs, resolveLaneId),
    junctionIdsOnLeft:
      resolveJuncId && Array.isArray(src.junctionIdsOnLeft)
        ? src.junctionIdsOnLeft.map(resolveJuncId).filter((v) => v !== undefined)
        : [],
    junctionIdsOnRight:
      resolveJuncId && Array.isArray(src.junctionIdsOnRight)
        ? src.junctionIdsOnRight.map(resolveJuncId).filter((v) => v !== undefined)
        : [],
    junctionIdAtStart: resolveJuncId ? resolveJuncId(src.junctionIdxAtStart) : undefined,
    junctionIdAtEnd: resolveJuncId ? resolveJuncId(src.junctionIdxAtEnd) : undefined,
  };
}

export function buildConstructionActionForBlueprint(
  gs,
  blueprint,
  centerX,
  centerY,
  rotationDeg,
  hooks
) {
  if (!hooks || typeof hooks.getLanePoints !== "function") {
    throw new Error("Road Blueprints hooks are not initialized");
  }
  const LanePoints = hooks.getLanePoints();
  const angleRad = rotationDeg * DEG_TO_RAD;
  const toDraftId = (idx) => (idx !== null && idx !== undefined ? -(idx + 1) : undefined);

  const steps = [];
  const draftLaneMap = {};

  for (let i = 0; i < blueprint.laneSections.length; i++) {
    const src = blueprint.laneSections[i];
    const id = toDraftId(i);
    const laneSection = createDraftLaneSection({
      src,
      id,
      LanePoints,
      centerX,
      centerY,
      angleRad,
      resolveLaneId: toDraftId,
      resolveJuncId: toDraftId,
    });
    draftLaneMap[id] = laneSection;
    steps.push({
      type: "create lane section",
      isProhibited: false,
      laneSection,
    });
  }

  const junctions = Array.isArray(blueprint.junctions) ? blueprint.junctions : [];
  const createdDraftJunctionIds = new Set();
  for (let j = 0; j < junctions.length; j++) {
    const srcJ = junctions[j];
    const draftJuncId = toDraftId(j);
    const baseJunction = {
      id: draftJuncId,
      direction: srcJ.direction,
      isKeepClear: Boolean(srcJ.isKeepClear),
      leftTargetLanePoint: {
        laneSectionId: toDraftId(srcJ.leftTargetLanePoint.laneSectionIdx),
        pointIndex: srcJ.leftTargetLanePoint.pointIndex,
      },
      rightTargetLanePoint: {
        laneSectionId: toDraftId(srcJ.rightTargetLanePoint.laneSectionIdx),
        pointIndex: srcJ.rightTargetLanePoint.pointIndex,
      },
      laneEnds: srcJ.laneEnds.map((e) => ({
        laneSectionId: toDraftId(e.laneSectionIdx),
        pointIndex: e.pointIndex,
      })),
    };

    try {
      const { crossablePathSet, lockCount } = hooks.computeJunctionPathSet(
        baseJunction,
        draftLaneMap,
        gs.saveState.drivingSide
      );
      createdDraftJunctionIds.add(draftJuncId);
      steps.push({
        type: "create junction",
        junction: {
          ...baseJunction,
          crossablePathSet,
          lockCount,
        },
      });
    } catch (err) {
      console.warn("[road-blueprints] Skipping internal junction rebuild:", err);
    }
  }

  // Ensure no lane section references a skipped draft junction ID (remap would throw).
  if (createdDraftJunctionIds.size < junctions.length) {
    for (const ls of Object.values(draftLaneMap)) {
      if (ls.junctionIdsOnLeft.length > 0) {
        ls.junctionIdsOnLeft = ls.junctionIdsOnLeft.filter((id) =>
          createdDraftJunctionIds.has(id)
        );
      }
      if (ls.junctionIdsOnRight.length > 0) {
        ls.junctionIdsOnRight = ls.junctionIdsOnRight.filter((id) =>
          createdDraftJunctionIds.has(id)
        );
      }
      if (ls.junctionIdAtStart !== undefined && !createdDraftJunctionIds.has(ls.junctionIdAtStart)) {
        ls.junctionIdAtStart = undefined;
      }
      if (ls.junctionIdAtEnd !== undefined && !createdDraftJunctionIds.has(ls.junctionIdAtEnd)) {
        ls.junctionIdAtEnd = undefined;
      }
    }
  }

  return {
    exists: true,
    steps,
  };
}

export function groupBlueprintIntoGluedSegments(blueprint) {
  const n = blueprint.laneSections.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    if (a === null || a === undefined || b === null || b === undefined) return;
    if (a < 0 || a >= n || b < 0 || b >= n) return;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (let i = 0; i < n; i++) {
    const s = blueprint.laneSections[i];
    union(i, s.leftGluedLaneSectionIdx);
    union(i, s.rightGluedLaneSectionIdx);
    union(i, s.oppositeDirectionGluedLaneSectionIdx);
    union(i, s.oppositeDirectionStartGluedLaneSectionIdx);
    union(i, s.oppositeDirectionEndGluedLaneSectionIdx);
    if (s.endOnlyGluedLaneSectionIdxs) {
      for (const v of Object.values(s.endOnlyGluedLaneSectionIdxs)) {
        union(i, v);
      }
    }
  }

  const groupsMap = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!groupsMap.has(root)) groupsMap.set(root, []);
    groupsMap.get(root).push(i);
  }

  const segments = Array.from(groupsMap.values()).map((indices) => {
    let minElev = Infinity;
    let sumDist = 0;
    let count = 0;
    for (const idx of indices) {
      const pts = blueprint.laneSections[idx].points;
      if (pts.length > 0) {
        const mid = pts[Math.floor(pts.length / 2)];
        if (mid[3] < minElev) minElev = mid[3];
        sumDist += Math.hypot(mid[0], mid[1]);
        count++;
      }
    }
    return {
      indices,
      minElev: Number.isFinite(minElev) ? minElev : 0,
      avgDist: count > 0 ? sumDist / count : 0,
    };
  });

  segments.sort((a, b) => a.minElev - b.minElev || a.avgDist - b.avgDist);
  return segments.map((s) => s.indices);
}

export function buildChunkConstructionAction(
  gs,
  blueprint,
  segmentIndicesList,
  placedLaneIdByIdx,
  centerX,
  centerY,
  rotationDeg,
  hooks
) {
  const LanePoints = hooks.getLanePoints();
  const angleRad = rotationDeg * DEG_TO_RAD;

  const chunkIdxSet = new Set(segmentIndicesList);
  const draftIdByIdx = new Map();
  let nextDraftId = -1;
  for (const idx of segmentIndicesList) {
    draftIdByIdx.set(idx, nextDraftId--);
  }

  const resolveLaneId = (idx) => {
    if (idx === null || idx === undefined) return undefined;
    if (placedLaneIdByIdx.has(idx)) return placedLaneIdByIdx.get(idx);
    if (draftIdByIdx.has(idx)) return draftIdByIdx.get(idx);
    return undefined;
  };

  const steps = [];
  const createdStepByIdx = [];
  const reverseContinuesToFix = [];

  for (const idx of segmentIndicesList) {
    const src = blueprint.laneSections[idx];
    const draftId = draftIdByIdx.get(idx);
    const laneSection = createDraftLaneSection({
      src,
      id: draftId,
      LanePoints,
      centerX,
      centerY,
      angleRad,
      resolveLaneId,
      resolveJuncId: null,
    });

    const step = {
      type: "create lane section",
      isProhibited: false,
      laneSection,
    };
    steps.push(step);
    createdStepByIdx.push({ idx, step });

    if (
      src.continuesFrom !== null &&
      src.continuesFrom !== undefined &&
      placedLaneIdByIdx.has(src.continuesFrom)
    ) {
      steps.push({
        type: "create continues link",
        fromLaneSectionId: placedLaneIdByIdx.get(src.continuesFrom),
        toLaneSectionId: draftId,
      });
    }

    if (
      src.continuesTo !== null &&
      src.continuesTo !== undefined &&
      placedLaneIdByIdx.has(src.continuesTo) &&
      !chunkIdxSet.has(src.continuesTo)
    ) {
      reverseContinuesToFix.push({
        existingToId: placedLaneIdByIdx.get(src.continuesTo),
        newFromIdx: idx,
      });
    }
  }

  return {
    action: { exists: true, steps },
    createdStepByIdx,
    reverseContinuesToFix,
  };
}
