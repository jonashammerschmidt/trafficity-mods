import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AsarReader } from "../loader/asar-reader.mjs";
import { createSyntheticAsar } from "./helpers.mjs";

test("AsarReader reads files, directories, and blocks traversal", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "trafficity-asar-test-"));
  const asarPath = path.join(tmpDir, "test.asar");
  try {
    await createSyntheticAsar(asarPath, {
      "dist/index.html": "<html><body>hello</body></html>",
      "dist/empty.txt": "",
      "src/dev-saves/alpha.json": '{"ok":true}',
    });

    const reader = await AsarReader.open(asarPath);
    assert.equal(reader.isFile("dist/index.html"), true);
    assert.equal(reader.isDirectory("dist"), true);
    assert.deepEqual(reader.listDir("src/dev-saves"), ["alpha.json"]);
    assert.equal(await reader.readText("dist/index.html"), "<html><body>hello</body></html>");
    assert.equal((await reader.readFile("dist/empty.txt")).length, 0);

    // Path traversal & missing files
    assert.equal(reader.exists("dist/../dist/index.html"), false);
    assert.equal(reader.isFile("../secret"), false);
    await assert.rejects(() => reader.readFile("dist/missing.js"), { code: "ENOENT" });

    // Closed handle guard
    await reader.close();
    await assert.rejects(() => reader.readFile("dist/index.html"), /closed/i);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test("AsarReader rejects corrupt pickle headers", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "trafficity-asar-bad-"));
  const asarPath = path.join(tmpDir, "corrupt.asar");
  try {
    const bad = Buffer.alloc(16);
    bad.writeUInt32LE(4, 0);
    bad.writeUInt32LE(10, 4); // headerSize smaller than jsonByteLength + 8
    bad.writeUInt32LE(4, 8);
    bad.writeUInt32LE(99999, 12);
    await fsp.writeFile(asarPath, bad);

    await assert.rejects(() => AsarReader.open(asarPath), /Invalid ASAR header lengths/);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
