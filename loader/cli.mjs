import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { AsarReader } from "./asar-reader.mjs";
import { MODS_DIR, resolveAsarPath, resolveGameDir, resolveModsDataDir } from "./config.mjs";
import { ModManager } from "./mod-manager.mjs";
import { startModProxy } from "./proxy-server.mjs";
import { getShimStatus, installShim, uninstallShim } from "./shim.mjs";

function parseArgs(argv) {
  const args = { command: argv[0] || "launch", port: 0, gameDir: null, noLaunch: false };
  for (const arg of argv.slice(1)) {
    if (arg.startsWith("--port=")) {
      args.port = Number(arg.slice("--port=".length)) || 0;
    } else if (arg.startsWith("--game-dir=")) {
      args.gameDir = arg.slice("--game-dir=".length);
    } else if (arg === "--no-launch") {
      args.noLaunch = true;
    }
  }
  return args;
}

function printModsSummary(mods) {
  const enabled = mods.filter((m) => m.enabled);
  console.log(`[mod-loader] Discovered ${mods.length} mod(s), ${enabled.length} enabled:`);
  for (const m of mods) {
    const state = m.enabled ? "ENABLED " : "DISABLED";
    console.log(`  - [${state}] ${m.id} (${m.name} v${m.version})`);
  }
}

function verifyJsSyntax(code, label) {
  try {
    new vm.Script(code, { filename: label });
    return { ok: true };
  } catch (err) {
    // Classic vm.Script rejects ES module syntax (import/export/import.meta);
    // fall back to `node --check` on a temporary .mjs file for ESM bundles.
    if (
      err instanceof SyntaxError &&
      /(?:Cannot use import|Unexpected token 'export'|import\.meta)/.test(err.message)
    ) {
      const tmpPath = path.join(os.tmpdir(), `trafficity-syntax-check-${process.pid}-${Date.now()}.mjs`);
      try {
        fs.writeFileSync(tmpPath, code, "utf8");
        execFileSync(process.execPath, ["--check", tmpPath], { stdio: "pipe" });
        return { ok: true };
      } catch (checkErr) {
        const stderr = checkErr.stderr ? String(checkErr.stderr).trim().split("\n")[0] : checkErr.message;
        return { ok: false, reason: stderr || "ESM syntax check failed" };
      } finally {
        try {
          fs.unlinkSync(tmpPath);
        } catch {}
      }
    }
    return { ok: false, reason: err.message };
  }
}

async function runStatus(args) {
  const gameDir = resolveGameDir(args.gameDir);
  const asarPath = resolveAsarPath(gameDir);
  const exePath = path.join(gameDir, "Trafficity.exe");
  const shim = getShimStatus(gameDir);

  console.log(`[mod-loader] Game directory : ${gameDir}`);
  console.log(`[mod-loader] Trafficity.exe : ${fs.existsSync(exePath) ? "OK" : "MISSING"}`);
  console.log(
    `[mod-loader] Game archive   : ${asarPath ? `OK (${path.basename(asarPath)}, read-only)` : "MISSING"}`
  );
  console.log(
    `[mod-loader] Steam shim     : ${
      shim.active
        ? `ACTIVE (${shim.shimDir})`
        : shim.installed && shim.shadowedByAsar
          ? `SHADOWED BY NEW app.asar (re-run "npm run install-shim")`
          : shim.foreign
            ? `UNKNOWN DIRECTORY (${shim.shimDir})`
            : "NOT INSTALLED"
    }`
  );

  const asarReader = await AsarReader.open(asarPath);
  let failed = 0;
  let total = 0;
  let syntaxFailed = 0;

  try {
    const modManager = new ModManager(MODS_DIR, resolveModsDataDir());
    await modManager.loadAll();
    printModsSummary(modManager.mods);

    const distFiles = asarReader
      .listDir("dist")
      .filter((f) => /\.(html|js|css)$/.test(f))
      .map((f) => `/${f}`);

    console.log("\n[mod-loader] Dry-running all patches against app.asar bundles...");

    for (const urlPath of distFiles) {
      if (!modManager.hasPatchesFor(urlPath)) continue;
      const source = await asarReader.readText(`dist${urlPath}`);
      const { code, results } = modManager.applyPatches(urlPath, source);
      for (const r of results) {
        total++;
        if (!r.matched) failed++;
        const tag = r.matched ? "PASS" : "FAIL";
        console.log(`  [${tag}] ${r.modId}:${r.name} -> ${r.urlPath}${r.reason ? ` (${r.reason})` : ""}`);
      }
      if (/\.(?:js|mjs)$/.test(urlPath)) {
        const syn = verifyJsSyntax(code, urlPath);
        if (!syn.ok) {
          syntaxFailed++;
          console.log(`  [FAIL] syntax-check -> ${urlPath} (${syn.reason})`);
        } else {
          console.log(`  [PASS] syntax-check -> ${urlPath}`);
        }
      }
    }
  } finally {
    await asarReader.close();
  }

  console.log(`\n[mod-loader] Patch verification: ${total - failed}/${total} passed.`);
  if (failed > 0 || syntaxFailed > 0) {
    process.exitCode = 1;
  }
}

async function runLaunch(args) {
  const proxy = await startModProxy({
    port: args.port,
    gameDir: args.gameDir,
  });

  console.log(`[mod-loader] Game directory : ${proxy.gameDir}`);
  console.log(`[mod-loader] Proxy URL      : ${proxy.url}`);
  printModsSummary(proxy.modManager.mods);

  let shuttingDown = false;
  const shutdown = async (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[mod-loader] Shutting down (${reason})...`);
    await proxy.close();
  };

  process.on("SIGINT", async () => {
    await shutdown("SIGINT");
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    await shutdown("SIGTERM");
    process.exit(0);
  });

  if (args.noLaunch || args.command === "serve") {
    console.log(`[mod-loader] Running in proxy-only mode. Launch Trafficity with:`);
    console.log(`  "${path.join(proxy.gameDir, "Trafficity.exe")}" --url=${proxy.url}`);
    return;
  }

  const exePath = path.join(proxy.gameDir, "Trafficity.exe");
  if (!fs.existsSync(exePath)) {
    await shutdown("missing Trafficity.exe");
    throw new Error(`Trafficity.exe not found at ${exePath}`);
  }

  console.log(`[mod-loader] Spawning Trafficity.exe --url=${proxy.url}`);
  console.log(`[mod-loader] Tip: Press Ctrl+Shift+J 5 times in-game to toggle DevTools.`);

  const child = spawn(exePath, [`--url=${proxy.url}`], {
    cwd: proxy.gameDir,
    stdio: "inherit",
    windowsHide: false,
  });

  child.on("error", async (err) => {
    console.error(`[mod-loader] Failed to launch Trafficity.exe: ${err.message}`);
    await shutdown("spawn error");
    process.exit(1);
  });

  child.on("exit", async (code, signal) => {
    await shutdown(`Trafficity exited (code=${code}, signal=${signal})`);
    process.exit(code ?? 0);
  });
}

async function runInstallShim(args) {
  const gameDir = resolveGameDir(args.gameDir);
  const result = await installShim(gameDir);
  console.log(
    `[mod-loader] ${result.updated ? "Updated" : "Installed"} Steam shim at: ${result.shimDir}`
  );
  if (result.renamedAsar) {
    console.log(`[mod-loader] Renamed resources/app.asar -> resources/app.original.asar (unmodified).`);
  }
  console.log(`[mod-loader] Mod loader repo : ${result.repoRoot}`);
  console.log(`[mod-loader] You can now launch Trafficity directly from Steam.`);
  console.log(`[mod-loader] Tip: Pass --vanilla in Steam launch options to temporarily run unmodded, or run "npm run uninstall-shim" to restore vanilla.`);
}

async function runUninstallShim(args) {
  const gameDir = resolveGameDir(args.gameDir);
  const result = await uninstallShim(gameDir);
  if (result.removed) {
    console.log(`[mod-loader] Removed Steam shim: ${result.shimDir}`);
    if (result.restoredAsar) {
      console.log(`[mod-loader] Restored resources/app.original.asar -> resources/app.asar.`);
    }
    console.log(`[mod-loader] Trafficity will now launch vanilla from Steam.`);
  } else {
    console.log(`[mod-loader] Steam shim is not installed (${result.shimDir}).`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "status" || args.command === "check") {
    await runStatus(args);
  } else if (args.command === "launch" || args.command === "serve") {
    await runLaunch(args);
  } else if (args.command === "install-shim") {
    await runInstallShim(args);
  } else if (args.command === "uninstall-shim") {
    await runUninstallShim(args);
  } else {
    console.log("Usage:");
    console.log("  node loader/cli.mjs launch         [--port=<port>] [--game-dir=<path>] [--no-launch]");
    console.log("  node loader/cli.mjs serve          [--port=<port>] [--game-dir=<path>]");
    console.log("  node loader/cli.mjs status         [--game-dir=<path>]");
    console.log("  node loader/cli.mjs install-shim   [--game-dir=<path>]");
    console.log("  node loader/cli.mjs uninstall-shim [--game-dir=<path>]");
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[mod-loader] Fatal error:", err);
  process.exit(1);
});
