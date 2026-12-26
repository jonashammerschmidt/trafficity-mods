import {
  CAR_WORKER_BUNDLE_RE,
  ROUTER_BUNDLE_RE,
  WORKER_COUNT_BUNDLES_RE,
} from "../../loader/patch-utils.mjs";

function hasBalancedBraces(snippet) {
  let depth = 0;
  let inStr = null;
  let escaped = false;
  for (let i = 0; i < snippet.length; i++) {
    const ch = snippet[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === inStr) {
        inStr = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && inStr === null;
}

export const patches = [
  {
    name: "uncap-car-worker-promotion-passes",
    match: CAR_WORKER_BUNDLE_RE,
    transform(code) {
      // Allow promotionPassesPerTick to scale up to 6 for larger high-speed sim steps (8x/16x)
      // instead of vanilla's clamp at 2 (designed for 2x / 33.33ms).
      const re =
        /Math\.max\(1,([A-Za-z0-9_$]+),Math\.min\(Math\.ceil\(([A-Za-z0-9_$]+)\*([A-Za-z0-9_$]+)\.MAXIMUM_POSSIBLE_CAR_MAX_SPEED\/\(1e3\*([A-Za-z0-9_$]+)\.LANE_POINT_SPACING\)\),2\)\)/;
      if (!re.test(code)) {
        return { code, matched: false, reason: "promotionPassesPerTick clamp anchor not found in car-worker" };
      }
      return {
        code: code.replace(
          re,
          "Math.max(1,$1,Math.min(Math.ceil($2*$3.MAXIMUM_POSSIBLE_CAR_MAX_SPEED/(1e3*$4.LANE_POINT_SPACING)),6))"
        ),
        matched: true,
      };
    },
  },
  {
    name: "scale-car-workers-to-cpu",
    match: WORKER_COUNT_BUNDLES_RE,
    transform(code) {
      // Scale hardcoded CAR_WORKER_COUNT=3 to use more CPU cores on multi-core machines
      // (up to 8 car workers, leaving headroom for main thread, pathfinding & happiness workers).
      const re =
        /e\(t\.exports,"CAR_WORKER_COUNT",\(\)=>([A-Za-z0-9_$]+)\),e\(t\.exports,"PATHFINDING_WORKER_COUNT",\(\)=>([A-Za-z0-9_$]+)\),e\(t\.exports,"HAPPINESS_WORKER_COUNT",\(\)=>([A-Za-z0-9_$]+)\);let \1=3,\2=2,\3=2/;
      const m = code.match(re);
      if (!m) {
        return { code, matched: false, reason: "CAR_WORKER_COUNT constant module not found" };
      }
      const [fullMatch, carVar, pfVar, hapVar] = m;
      const replacement =
        `e(t.exports,"CAR_WORKER_COUNT",()=>${carVar}),e(t.exports,"PATHFINDING_WORKER_COUNT",()=>${pfVar}),e(t.exports,"HAPPINESS_WORKER_COUNT",()=>${hapVar});` +
        `let _hc=(typeof navigator!=="undefined"&&navigator.hardwareConcurrency)||4,` +
        `${carVar}=Math.max(3,Math.min(8,_hc-2)),${pfVar}=Math.max(2,Math.min(4,Math.floor(_hc/4))),${hapVar}=2`;
      return {
        code: code.replace(fullMatch, replacement),
        matched: true,
      };
    },
  },
  {
    name: "skip-render-sync-on-substeps",
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      // Skip expensive visual/UI/cursor work on invisible intermediate sub-steps (__modIsSubStep === true):
      // 1. carRenderSnapshot.capture()
      // 2. The ~21KB mouse-hover / road-construction / draft-preview UI block between postMessage("frame") and `let f=nE();`
      // 3. syncCarGraphicsFromMetadata()
      // Visual sync still runs once per rendered animation frame on "ticker-frame".
      const captureRe =
        /([A-Za-z0-9_$]+)\(\)\.carRenderSnapshot\.capture\(\1\(\)\.saveState\.parallelResidentMetadata\)/;
      const uiPreviewBlockRe =
        /(let [A-Za-z0-9_$]+=[A-Za-z0-9_$]+\.current%600==0,[A-Za-z0-9_$]+=[A-Za-z0-9_$]+\?performance\.now\(\):0;)([\s\S]{1000,30000}?)(let [A-Za-z0-9_$]+=[A-Za-z0-9_$]+\(\);if\("pollution"===([A-Za-z0-9_$]+)\(\)\.saveState\.viewMode\))/;
      const syncRe =
        /\(0,([A-Za-z0-9_$]+)\.syncCarGraphicsFromMetadata\)\(([A-Za-z0-9_$]+)\(\)\)/;

      if (!captureRe.test(code)) {
        return { code, matched: false, reason: "carRenderSnapshot.capture anchor not found" };
      }
      const uiPreviewMatch = code.match(uiPreviewBlockRe);
      if (!uiPreviewMatch) {
        return { code, matched: false, reason: "UI preview block anchor not found" };
      }
      if (!hasBalancedBraces(uiPreviewMatch[2])) {
        return { code, matched: false, reason: "UI preview block has unbalanced braces" };
      }
      if (!syncRe.test(code)) {
        return { code, matched: false, reason: "syncCarGraphicsFromMetadata anchor not found" };
      }

      let patched = code.replace(
        captureRe,
        "($1().__modTickStart=performance.now(),$1().__modIsSubStep||$1().carRenderSnapshot.capture($1().saveState.parallelResidentMetadata))"
      );
      patched = patched.replace(
        uiPreviewBlockRe,
        "$1if(!$4().__modIsSubStep){$2}$3"
      );
      patched = patched.replace(
        syncRe,
        "($2().__modIsSubStep||(0,$1.syncCarGraphicsFromMetadata)($2()))"
      );

      // Track full worker+main tick duration on completion (canStartNextFrame=!0)
      const completeRe =
        /(([A-Za-z0-9_$]+)\(\)\.canStartNextFrame=!0,([A-Za-z0-9_$]+)\(\))/;
      if (completeRe.test(patched)) {
        patched = patched.replace(
          completeRe,
          "($2().__modTickStart&&($2().__modAvgTickMs=($2().__modAvgTickMs||0)*.9+(performance.now()-$2().__modTickStart)*.1),$1)"
        );
      }

      // Track main-thread sync duration of n7
      const mainEndRe =
        /(let ([A-Za-z0-9_$]+)=Math\.max\(0,performance\.now\(\)-([A-Za-z0-9_$]+)-([A-Za-z0-9_$]+)\);([A-Za-z0-9_$]+)\(\4,\2,!1\))/;
      if (mainEndRe.test(patched)) {
        patched = patched.replace(
          mainEndRe,
          "$1;let _mgs=window.__trafficityModAPI&&window.__trafficityModAPI.getGameState&&window.__trafficityModAPI.getGameState();_mgs&&_mgs.__modTickStart&&(_mgs.__modAvgMainMs=(_mgs.__modAvgMainMs||0)*.9+(performance.now()-_mgs.__modTickStart)*.1)"
        );
      }

      return { code: patched, matched: true };
    },
  },
  {
    name: "physics-safe-early-tick-substepping",
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      // Anchor on the worker-driven early-tick continuation callback:
      // im=()=>{if(t||nE())return;let e=nk().simSpeed;if(!(0,tH.shouldStartTickEarly)(n6,e))return;let n=(0,tH.getEarlyTickSimDeltaMS)(n6,n9,e),i=n6;n6=0,n7(e,n,i,n9,ig,"ticker-early-tick")}
      const earlyTickRe =
        /([A-Za-z0-9_$]+)=\(\)=>\{if\(([A-Za-z0-9_$]+)\|\|([A-Za-z0-9_$]+)\(\)\)return;let ([A-Za-z0-9_$]+)=([A-Za-z0-9_$]+)\(\)\.simSpeed;if\(!\(0,([A-Za-z0-9_$]+)\.shouldStartTickEarly\)\(([A-Za-z0-9_$]+),\4\)\)return;let ([A-Za-z0-9_$]+)=\(0,\6\.getEarlyTickSimDeltaMS\)\(\7,([A-Za-z0-9_$]+),\4\),([A-Za-z0-9_$]+)=\7;\7=0,([A-Za-z0-9_$]+)\(\4,\8,\10,\9,([A-Za-z0-9_$]+),"ticker-early-tick"\)\}/;

      const m = code.match(earlyTickRe);
      if (!m) {
        return {
          code,
          matched: false,
          reason: "ticker-early-tick callback anchor not found in Router bundle",
        };
      }

      const [
        fullMatch,
        fnName,
        unmountedVar,
        isPausedFn,
        speedVar,
        getGsFn,
        simHelperMod,
        backlogVar,
        earlyDeltaVar,
        lastFrameMsVar,
        realDeltaVar,
        stepTickFn,
        noopPerfFn,
      ] = m;

      const replacement =
        `${fnName}=()=>{` +
        `if(${unmountedVar}||${isPausedFn}())return;` +
        `let ${speedVar}=${getGsFn}().simSpeed;` +
        `if(${speedVar}>2){` +
        `let _ms=${speedVar}>8?1e3/12:${speedVar}>4?1e3/20:1e3/30;` +
        `if(${backlogVar}*${speedVar}<16)return;` +
        `let _gs=${getGsFn}(),_el=performance.now()-(_gs.__modSimFrameStart||0),_st=_gs.__modSimSubSteps||0,_mx=Math.max(4,Math.ceil(${speedVar}*2));` +
        `if(_el>=28||_st>=_mx){if(${backlogVar}>4*${lastFrameMsVar})${backlogVar}=4*${lastFrameMsVar};return}` +
        `let _sd=Math.min(${backlogVar}*${speedVar},_ms),_ru=_sd/${speedVar};` +
        `${backlogVar}=Math.max(0,${backlogVar}-_ru),_gs.__modSimSubSteps=_st+1,_gs.__modIsSubStep=!0;` +
        `${stepTickFn}(2,_sd,_ru,${lastFrameMsVar},${noopPerfFn},"ticker-early-tick");return}` +
        `if(!(0,${simHelperMod}.shouldStartTickEarly)(${backlogVar},${speedVar}))return;` +
        `let ${earlyDeltaVar}=(0,${simHelperMod}.getEarlyTickSimDeltaMS)(${backlogVar},${lastFrameMsVar},${speedVar}),${realDeltaVar}=${backlogVar};` +
        `${backlogVar}=0,${getGsFn}().__modIsSubStep=!1,${stepTickFn}(${speedVar},${earlyDeltaVar},${realDeltaVar},${lastFrameMsVar},${noopPerfFn},"ticker-early-tick")}`;

      return {
        code: code.replace(fullMatch, replacement),
        matched: true,
      };
    },
  },
  {
    name: "physics-safe-ticker-frame-budget",
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      // Anchor on the main PixiJS ticker-frame dispatch:
      // let b=nk().simSpeed,L=(0,tH.getSimDeltaMS)(e.deltaMS,n6,b);n6=0,n7(b,L,e.deltaMS,e.deltaMS,v,"ticker-frame")
      const tickerFrameRe =
        /let ([A-Za-z0-9_$]+)=([A-Za-z0-9_$]+)\(\)\.simSpeed,([A-Za-z0-9_$]+)=\(0,([A-Za-z0-9_$]+)\.getSimDeltaMS\)\(([A-Za-z0-9_$]+)\.deltaMS,([A-Za-z0-9_$]+),\1\);\6=0,([A-Za-z0-9_$]+)\(\1,\3,\5\.deltaMS,\5\.deltaMS,([A-Za-z0-9_$]+),"ticker-frame"\)/;

      const m = code.match(tickerFrameRe);
      if (!m) {
        return {
          code,
          matched: false,
          reason: "ticker-frame dispatch anchor not found in Router bundle",
        };
      }

      const [
        fullMatch,
        speedVar,
        getGsFn,
        simDeltaVar,
        simHelperMod,
        tickerEventVar,
        backlogVar,
        stepTickFn,
        perfCbVar,
      ] = m;

      const replacement =
        `let ${speedVar}=${getGsFn}().simSpeed;` +
        `if(${speedVar}>2){` +
        `let _ms=${speedVar}>8?1e3/12:${speedVar}>4?1e3/20:1e3/30;` +
        `let _gs=${getGsFn}(),_tr=Math.min(${tickerEventVar}.deltaMS+${backlogVar},200),_sd=Math.min(_tr*${speedVar},_ms),_ru=_sd/${speedVar};` +
        `${backlogVar}=Math.max(0,_tr-_ru),_gs.__modSimFrameStart=performance.now(),_gs.__modSimSubSteps=1,_gs.__modIsSubStep=!1;` +
        `${stepTickFn}(2,_sd,_ru,${tickerEventVar}.deltaMS,${perfCbVar},"ticker-frame")` +
        `}else{` +
        `let ${simDeltaVar}=(0,${simHelperMod}.getSimDeltaMS)(${tickerEventVar}.deltaMS,${backlogVar},${speedVar});` +
        `${backlogVar}=0,${getGsFn}().__modIsSubStep=!1,${stepTickFn}(${speedVar},${simDeltaVar},${tickerEventVar}.deltaMS,${tickerEventVar}.deltaMS,${perfCbVar},"ticker-frame")}`;

      return {
        code: code.replace(fullMatch, replacement),
        matched: true,
      };
    },
  },
  {
    name: "speed-control-ui-buttons",
    match: ROUTER_BUNDLE_RE,
    transform(code) {
      // Anchor on the top-right-pause-control GameMultiButton component:
      // let t=e.isPaused?0:2===e.simSpeed?2:1;return(0,r.jsx)("div",{className:"top-right-pause-control",...,children:(0,r.jsx)(s.GameMultiButton,{size:"medium",options:u,selectedIndex:t,onSelect:t=>{e.gameState.saveState.pauseStateBuffer[0]=+(0===t),1===t?(0,a.setSimSpeed)(e.gameState,1):2===t&&(0,a.setSimSpeed)(e.gameState,2),e.gameState.requestUiRefresh()}})
      const uiRe =
        /let ([A-Za-z0-9_$]+)=([A-Za-z0-9_$]+)\.isPaused\?0:2===\2\.simSpeed\?2:1;(return\(0,[A-Za-z0-9_$]+\.jsx\)\("div",\{className:"top-right-pause-control",[\s\S]{0,600}?GameMultiButton,\{size:"medium",options:)([A-Za-z0-9_$]+)(,selectedIndex:\1,onSelect:)([A-Za-z0-9_$]+)=>\{\2\.gameState\.saveState\.pauseStateBuffer\[0\]=\+\(0===\6\),1===\6\?\(0,([A-Za-z0-9_$]+)\.setSimSpeed\)\(\2\.gameState,1\):2===\6&&\(0,\7\.setSimSpeed\)\(\2\.gameState,2\),\2\.gameState\.requestUiRefresh\(\)\}/;

      const m = code.match(uiRe);
      if (!m) {
        return {
          code,
          matched: false,
          reason: "top-right-pause-control GameMultiButton anchor not found in Router bundle",
        };
      }

      const [
        fullMatch,
        idxVar,
        propsVar,
        middlePrefix,
        optionsVar,
        onSelectPrefix,
        selArg,
        simMod,
      ] = m;

      const replacement =
        `let ${idxVar}=${propsVar}.isPaused?0:16===${propsVar}.simSpeed?5:8===${propsVar}.simSpeed?4:4===${propsVar}.simSpeed?3:2===${propsVar}.simSpeed?2:1;` +
        `${middlePrefix}[...${optionsVar},{icon:"4×"},{icon:"8×"},{icon:"16×"}]` +
        `${onSelectPrefix}${selArg}=>{let _sp=[0,1,2,4,8,16][${selArg}]??1;${propsVar}.gameState.saveState.pauseStateBuffer[0]=+(0===${selArg}),_sp>0&&(0,${simMod}.setSimSpeed)(${propsVar}.gameState,_sp),${propsVar}.gameState.requestUiRefresh()}`;

      return {
        code: code.replace(fullMatch, replacement),
        matched: true,
      };
    },
  },
];
