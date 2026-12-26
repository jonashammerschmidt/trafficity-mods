# Planned Mods

## 1. More Simulation Speeds (`mods/more-simulation-speeds`)
**Goal:** Allow running the simulation significantly faster than vanilla's `2×` cap (e.g. `4×`, `8×`, `16×`, or configurable).

**Technical Approach:**
- Extend the speed selector UI (and add hotkeys like `3`, `4`, `5`) to support higher `simSpeed` multipliers.
- **Physics safety:** Do **not** simply multiply `dt` beyond the `1000 / 30 ms` cap (which breaks collision locks, lane changes, and traffic lights). Instead, execute multiple standard simulation sub-steps per frame while keeping `happinessWorkers` synced via `setSimSpeed`.
- Add a soft frame-budget guard so huge cities gracefully slow down instead of freezing the UI.

---

## 2. Intersection Blueprints (`mods/blueprints`)
**Goal:** Select a built intersection/interchange, save it as a reusable blueprint, and place rotated copies onto free terrain.

**Technical Approach (MVP — Version 1):**
1. **Capture Tool:** Drag a selection rectangle (reusing the UX pattern of the rectangle delete tool) to capture all `laneSections`, `junctions`, `intersections` (including traffic light phases), and `roundabouts` inside the box.
2. **Normalization & Storage:** Normalize coordinates relative to the selection center and save as clean JSON via a custom mod loader endpoint (`/api/mods/blueprints`) into `%APPDATA%\Trafficity\mods\blueprints\`.
3. **Placement & Rotation:**
   - Pick a saved blueprint from a lightweight overlay panel.
   - Render a PixiJS ghost preview following the cursor with rotation (`R` / scroll wheel) and validity checks.
   - On click (on free terrain), remap all internal IDs (`nextLaneSectionId`, `nextIntersectionPhaseId`, junction/intersection IDs, glued/continuation links), transform positions/angles, commit to `saveState`, and trigger `batchWorkerWorldSync` so `car-worker`, `pathfinding-worker`, and `happiness-worker` stay in sync.
   - Players connect the open road stubs with the normal road tool (avoiding fragile auto-merging in v1).
