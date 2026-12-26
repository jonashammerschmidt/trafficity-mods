# Trafficity Game Mechanics (Reverse-Engineered)

All formulas, constants, and behaviors below were verified directly from `Router.js`, `happiness-worker.js`, `car-worker.js`, and `pathfinding-worker.js` (Trafficity 1.0).

---

## 1. Residential Satisfaction

### Factors (5 total, each in `[0, 1]`)
1. `commercial` — Access to nearby commercial buildings
2. `industrial` — Access to nearby workplaces (`office` + any production building with `outputs.length > 0`)
3. `acrossMap` — Map-wide access (random destinations across the entire map)
4. `airQuality` — Air pollution at building footprint center
5. `quietness` — Road noise at building footprint center

*(Note: Consumer Goods `cpg` is **not** a residential factor — it is only a `resourceAccess:cpg` factor on Commercial buildings.)*

### Overall Satisfaction Weighting (`getOverallHappinessFromValues`)
Not an equal average! The **single lowest factor accounts for 90%**, and the average of the remaining factors accounts for **10%**:

```js
overall = min + 0.1 * (avgOfRemaining - min)
        = 0.9 * min + 0.1 * avgOfRemaining
```

### How `commercial`, `industrial`, and `acrossMap` Are Computed
They are **not** computed directly from completed car trips. Instead, `happiness-worker.js` periodically runs **synthetic Dijkstra routing samples** for each residential building:
- `commercial`: `NEARBY_ACCESS_HAPPINESS_SAMPLE_COUNT = 3` samples, round-trip cost (`out + return`) vs target **`110 s`**.
- `industrial`: `3` samples, round-trip cost vs target **`162 s`**.
- `acrossMap`: `ACROSS_MAP_HAPPINESS_SAMPLE_COUNT = 5` random map-wide candidates (commercial/office/output-industrial with available visitor capacity > 1), round-trip cost vs target `max(80 s, 0.1 * euclideanDistancePx)`.
- Smoothing: `target = current + 0.3 * (sampleMean - current)`. The displayed `currentValue` eases toward `target` with velocity (rises faster at `0.053/s`, falls slower at `0.027/s`).

### Travel Time → Satisfaction Score (`computeJourneySatisfactionFromActualTime`)
With `ratio = effectiveRoundTripSeconds / targetTimeSeconds`:
- `ratio <= 0.75` → **`1.00`**
- `0.75 < ratio <= 1.00` → linear `1.00 → 0.80`
- `1.00 < ratio <= 1.50` → linear `0.80 → 0.50`
- `1.50 < ratio < 2.00` → linear `0.50 → 0.00`
- `ratio >= 2.00` → **`0.00`**

UI color gradient (`getHappinessBarFillColorRgb`): `0.00` red → `0.25` dark yellow → `0.50` light yellow → `0.75` light green → `1.00` dark green.

---

## 2. Destination Selection (Why Cars Drive Far Away)

### Journey Type Rotation (`pickJourneyTypeByLowestTimeSpent`)
Each residential car rotates via a time-spent budget between three types (never the same type twice in a row):
1. `JOURNEY_TYPE_NEARBY_COMMERCIAL` (`0`)
2. `JOURNEY_TYPE_NEARBY_INDUSTRIAL` (`1`)
3. `JOURNEY_TYPE_ACROSS_MAP` (`2`) — intentionally picks from 5 random buildings across the entire map, weighted by available incoming visitor capacity.

### Nearby Destination Dice Roll (`fastPickDestinationNearbyWithIncomingVisitorCapacityFromStartNodes`)
Dijkstra expands strictly from nearest to farthest, but **does not automatically accept the nearest available building**. For each reachable matching building with `availableIncomingVisitorCapacity > 0`, it rolls a fixed acceptance probability `p`:

| Mode | Kind | Accept Prob `p` per Building | Max Matching Candidates |
| :--- | :--- | :---: | :---: |
| Actual Trip (`"trip"`) | Commercial | `0.12` (12%) | `30` |
| Happiness Sample (`"access-sample"`) | Commercial | `0.20` (20%) | `20` |
| Actual Trip (`"trip"`) | Industrial / Office | `0.09` (9%) | `30` |
| Happiness Sample (`"access-sample"`) | Industrial / Office | `0.15` (15%) | `20` |

- **Building size does not affect `p`:** A `large-commercial` (capacity 60) has the exact same 12%/20% roll as a `small-commercial` (capacity 10).
- If all `k` local shops are skipped (probability `(1 - p)^k`), Dijkstra keeps searching into distant towns until a roll succeeds or the 20/30 candidate cap is hit (fallback picks from collected eligible candidates).
- Full buildings (`available == 0`) still count toward the 20/30 candidate cap, but cannot be picked.

### Incoming Visitor Capacity (`getAvailableIncomingVisitorCapacity`)
`maxIncoming = 2.5 * carParkingCapacity`:
- `small-commercial`: `(5 spaces - 1 van) * 2.5 = 10`
- `medium-commercial`: `(8 spaces - 2 vans) * 2.5 = 15`
- `large-commercial`: `24 garage * 2.5 = 60`

---

## 3. Road Travel Costs & Congestion (`ParallelJourneyTokenMetadata`)

- **Lane count multiplier** on base `laneSeconds`: 1 lane = `1.40×`, 2 lanes = `1.15×`, 3+ lanes = `1.00×`.
- **Congestion & building frontage penalty** per 100-point lane bucket:
  ```js
  cost = laneSeconds * (1 + 4 * hash1 * (laneCongestion / 255) + (4/3) * hash2 * (laneFrontage / 255))
  ```
- **Real-trip jam penalty** (displayed in journey history): when `speed / maxSpeed < 0.2` (`JAM_SPEED_CUTOFF`) and `5 s` grace (`JAM_GRACE_SECONDS`) is exhausted, cars accrue up to `1.0 s/s` of `jamTimePenaltySeconds` (counted once `>= 1 s`).

---

## 4. Resource Chains & Vehicle Fleet (`aS4Aq`, `3baQI`)

- **Food chain:** `farm` / `fishery` (`10 trucks: food`) → `food-factory` (`10 vans: cpg`) → `small/medium/large-commercial`
- **Copper chain:** `copper-mine` (`10 trucks: copper`) → `copper-product-factory` (`10 vans: cpg`) → `small/medium/large-commercial`
- **Iron/Steel chain:** `iron-mine` (`10 trucks: iron`) → `steel-mill` (`10 trucks: steel`) → *(no consumer building in v1.0)*
- **Residential cars:** `small-residential` = `1 car`, `medium-residential` = `4 cars`, `large-residential` = `15 cars`.

---

## 5. Save File Format (`*.sav`)

- Gzip-compressed UTF-8 JSON (`version: 4`).
- Top-level keys: `version`, `world`, `parallelStores`, `cars`, `carPaths`.
- `parallelStores.buildingHappiness` uses packed binary format `bh2`: Base64-encoded zlib (`0x78 0x9C`) stream of little-endian records (`uint32 count`, per building: `uint32 buildingId`, 7× `{target, current, velocity}` as `int16 / 100`, visitor arrival timestamp `int32 / 100`, flags, gap histories, and 5 resource slots: `food, copper, iron, steel, cpg`).
