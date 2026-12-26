import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { startModProxy } from "../loader/proxy-server.mjs";
import { createSyntheticAsar } from "./helpers.mjs";

const STUB_SAVE_STORE = {
  async handlePlayerSettingsApi(_req, res) {
    res.statusCode = 200;
    res.end("{}");
  },
  async handleAutosaveRegistryApi(_req, res) {
    res.statusCode = 200;
    res.end("{}");
  },
  async handlePlayerSavesApi(_req, res) {
    res.statusCode = 200;
    res.end("[]");
  },
};

test("Mod proxy isolates broken mods, secures settings API, caches patches, and serves sibling modules", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "trafficity-proxy-test-"));
  const gameDir = path.join(tmpDir, "game");
  const modsDir = path.join(tmpDir, "mods");
  const modsDataDir = path.join(tmpDir, "data");

  try {
    await createSyntheticAsar(path.join(gameDir, "resources", "app.asar"), {
      "dist/index.html": "<!doctype html><html><body><div id='root'></div></body></html>",
      "dist/Router.abcdef12.js":
        'let x=1;(0,a.attachVideoRecorderHost)(h);e(t.exports,"setSimSpeed",()=>fn);let fn=()=>{};',
    });

    // Healthy mod with patch counter + sibling ES module
    const healthyDir = path.join(modsDir, "healthy-mod");
    await fsp.mkdir(healthyDir, { recursive: true });
    await fsp.writeFile(
      path.join(healthyDir, "mod.json"),
      JSON.stringify({ id: "healthy-mod", name: "Healthy", version: "1.0.0", enabled: true }),
      "utf8"
    );
    await fsp.writeFile(
      path.join(healthyDir, "client.js"),
      'import { helper } from "./helper.js"; console.log(helper());',
      "utf8"
    );
    await fsp.writeFile(
      path.join(healthyDir, "helper.js"),
      "export function helper() { return 42; }",
      "utf8"
    );
    await fsp.writeFile(
      path.join(healthyDir, "patches.mjs"),
      `globalThis.__testPatchRuns = 0;
export const patches = [{
  name: "count-runs",
  match: /^\\/Router\\.[a-f0-9]+\\.js$/,
  transform(code) {
    globalThis.__testPatchRuns++;
    return { code: code + "/*patched*/", matched: true };
  }
}];`,
      "utf8"
    );

    // Broken mod (syntax error in patches.mjs) — must be isolated
    const brokenDir = path.join(modsDir, "broken-mod");
    await fsp.mkdir(brokenDir, { recursive: true });
    await fsp.writeFile(
      path.join(brokenDir, "mod.json"),
      JSON.stringify({ id: "broken-mod", name: "Broken", enabled: true }),
      "utf8"
    );
    await fsp.writeFile(path.join(brokenDir, "patches.mjs"), "this is not valid js {{{", "utf8");

    // Mod with path-traversal entrypoint — must be ignored safely
    const traversalDir = path.join(modsDir, "escape-mod");
    await fsp.mkdir(traversalDir, { recursive: true });
    await fsp.writeFile(
      path.join(traversalDir, "mod.json"),
      JSON.stringify({ id: "escape-mod", client: "../../package.json", enabled: true }),
      "utf8"
    );

    const proxy = await startModProxy({
      gameDir,
      modsDir,
      modsDataDir,
      port: 0,
      saveStore: STUB_SAVE_STORE,
    });

    try {
      // 1. Isolation headers & injected runtime/mod tags
      const indexResp = await fetch(`${proxy.url}/index.html`);
      assert.equal(indexResp.status, 200);
      assert.equal(indexResp.headers.get("cross-origin-opener-policy"), "same-origin");
      assert.equal(indexResp.headers.get("cross-origin-embedder-policy"), "require-corp");
      const html = await indexResp.text();
      assert.match(html, /\/__loader\/runtime\.js/);
      assert.match(html, /\/__mods\/healthy-mod\/client\.js/);
      assert.doesNotMatch(html, /\/__mods\/broken-mod\//);
      assert.doesNotMatch(html, /\/__mods\/escape-mod\//);
      assert.match(html, /"id":"broken-mod"[^}]*"enabled":false/);

      // 2. Runtime script & sibling ES module serving (plus traversal block)
      const runtimeResp = await fetch(`${proxy.url}/__loader/runtime.js`);
      assert.equal(runtimeResp.status, 200);
      assert.match(await runtimeResp.text(), /registerService/);

      const siblingResp = await fetch(`${proxy.url}/__mods/healthy-mod/helper.js`);
      assert.equal(siblingResp.status, 200);
      assert.match(await siblingResp.text(), /return 42/);

      const blockedModFile = await fetch(`${proxy.url}/__mods/healthy-mod/mod.json`);
      assert.equal(blockedModFile.status, 404);

      const traversalModFile = await fetch(`${proxy.url}/__mods/healthy-mod/..%2F..%2Fpackage.json`);
      assert.equal(traversalModFile.status, 404);

      // 3. Patched bundle caching
      const r1 = await fetch(`${proxy.url}/Router.abcdef12.js`);
      const r2 = await fetch(`${proxy.url}/Router.abcdef12.js`);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.match(await r1.text(), /\/\*patched\*\//);
      assert.equal(globalThis.__testPatchRuns, 1);

      // 4. Path traversal & malformed URI protection on /api/mod-settings (raw HTTP path)
      const rawDotDotStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: proxy.port,
            path: "/api/mod-settings/..%2F",
            method: "PUT",
            headers: { "Content-Type": "application/json" },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode));
          }
        );
        req.on("error", reject);
        req.end(JSON.stringify({ pwned: true }));
      });
      assert.equal(rawDotDotStatus, 400);

      const rawDotDotExact = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: proxy.port,
            path: "/api/mod-settings/..hidden",
            method: "PUT",
            headers: { "Content-Type": "application/json" },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode));
          }
        );
        req.on("error", reject);
        req.end(JSON.stringify({ pwned: true }));
      });
      assert.equal(rawDotDotExact, 400);

      const badUri = await fetch(`${proxy.url}/api/mod-settings/%E0%A4%A`);
      assert.equal(badUri.status, 400);

      const unknownApi = await fetch(`${proxy.url}/api/does-not-exist`);
      assert.equal(unknownApi.status, 404);

      // 5. Cross-origin protection on mutating requests
      const csrfResp = await fetch(`${proxy.url}/api/mod-settings/healthy-mod`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://evil.example",
        },
        body: JSON.stringify({ a: 1 }),
      });
      assert.equal(csrfResp.status, 403);

      // 6. Oversized payload rejection
      const hugeResp = await fetch(`${proxy.url}/api/mod-settings/healthy-mod`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blob: "x".repeat(300 * 1024) }),
      });
      assert.equal(hugeResp.status, 413);

      // 7. Concurrent atomic writes stay valid JSON
      const writes = Array.from({ length: 10 }, (_, i) =>
        fetch(`${proxy.url}/api/mod-settings/healthy-mod`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ step: i }),
        })
      );
      const writeResults = await Promise.all(writes);
      for (const wr of writeResults) assert.equal(wr.status, 200);

      const finalSettings = await (await fetch(`${proxy.url}/api/mod-settings/healthy-mod`)).json();
      assert.equal(typeof finalSettings.step, "number");
    } finally {
      await proxy.close();
    }
  } finally {
    delete globalThis.__testPatchRuns;
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
