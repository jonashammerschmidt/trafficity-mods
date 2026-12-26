import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { getShimStatus, installShim, uninstallShim } from "../loader/shim.mjs";

test("Steam shim install, shadow detection, and uninstall lifecycle", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "trafficity-shim-test-"));
  const resourcesDir = path.join(tmpDir, "resources");
  await fsp.mkdir(resourcesDir, { recursive: true });
  await fsp.writeFile(path.join(resourcesDir, "app.asar"), "dummy-asar-v1", "utf8");

  try {
    let status = getShimStatus(tmpDir);
    assert.equal(status.installed, false);
    assert.equal(status.active, false);

    // Install shim
    const installed = await installShim(tmpDir, tmpDir);
    assert.equal(installed.renamedAsar, true);
    assert.equal(fs.existsSync(path.join(resourcesDir, "app.asar")), false);
    assert.equal(fs.existsSync(path.join(resourcesDir, "app.original.asar")), true);

    status = getShimStatus(tmpDir);
    assert.equal(status.installed, true);
    assert.equal(status.active, true);
    assert.equal(status.shadowedByAsar, false);

    // Simulate Steam update restoring a fresh app.asar
    await fsp.writeFile(path.join(resourcesDir, "app.asar"), "dummy-asar-v2", "utf8");
    status = getShimStatus(tmpDir);
    assert.equal(status.installed, true);
    assert.equal(status.active, false);
    assert.equal(status.shadowedByAsar, true);

    // Re-installing replaces stale backup with v2
    await installShim(tmpDir, tmpDir);
    assert.equal(await fsp.readFile(path.join(resourcesDir, "app.original.asar"), "utf8"), "dummy-asar-v2");

    // Uninstall restores app.asar
    const removed = await uninstallShim(tmpDir);
    assert.equal(removed.removed, true);
    assert.equal(removed.restoredAsar, true);
    assert.equal(fs.existsSync(path.join(resourcesDir, "app")), false);
    assert.equal(await fsp.readFile(path.join(resourcesDir, "app.asar"), "utf8"), "dummy-asar-v2");
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Steam shim refuses to overwrite foreign resources/app directory", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "trafficity-shim-foreign-"));
  const resourcesDir = path.join(tmpDir, "resources");
  await fsp.mkdir(path.join(resourcesDir, "app"), { recursive: true });
  await fsp.writeFile(path.join(resourcesDir, "app.asar"), "dummy", "utf8");
  await fsp.writeFile(path.join(resourcesDir, "app", "package.json"), '{"name":"other"}', "utf8");

  try {
    const status = getShimStatus(tmpDir);
    assert.equal(status.foreign, true);
    await assert.rejects(() => installShim(tmpDir, tmpDir), /Refusing to overwrite/);
    await assert.rejects(() => uninstallShim(tmpDir), /Refusing to remove/);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
