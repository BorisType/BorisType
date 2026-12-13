import { getBundledKestrelIdentity } from "../../ws-client/build/hcm/runtime/kestrel.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("btc system info displays the summary, preserves the full report on request and fails cleanly for an older component", async (t) => {
  const report = "WT version: 2025.test\r\nCluster: No\r\n///// settings\r\nfixture=Я中\r\n";
  const paths = [];
  const identity = await getBundledKestrelIdentity();
  let installed = true;
  let hot = false;
  const server = createServer((req, res) => {
    if (req.url === "/api/boristype/v2/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(
        JSON.stringify({
          filesRoot: "x-local://",
          ...identity,
          registration: hot ? "hot" : "startup",
          restart: hot ? "recommended" : "none",
          loaderApiVersion: 1,
        }),
      );
    }
    paths.push([req.method, req.url]);
    if (installed) res.setHeader("X-BorisType-System-Info", "1");
    res.end(installed ? JSON.stringify(report) : "<html>legacy HCM</html>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
  const run = (...args) =>
    promisify(execFile)(process.execPath, [
      cli,
      "system",
      "info",
      "--transport",
      "kestrel",
      "--host",
      "127.0.0.1",
      "--port",
      String(server.address().port),
      ...args,
    ]);

  const human = await run();
  assert.match(human.stdout, /HCM\s+2025\.test/);
  assert.match(human.stdout, /Cluster\s+no/i);
  assert.doesNotMatch(human.stdout, /fixture|\bnull\b/);
  assert.equal(human.stderr, "");
  hot = true;
  const { stdout, stderr } = await run("--json");
  assert.match(stderr, /restart_recommended/);
  const overview = JSON.parse(stdout);
  assert.deepEqual(Object.keys(overview), ["summary"]);
  const { summary } = overview;
  assert.equal(summary.hcmVersion, "2025.test");
  assert.equal(summary.cluster, false);
  assert.equal(summary.personalData, null);
  assert.deepEqual(JSON.parse((await run("--report", "--json")).stdout), { summary, report });
  assert.equal((await run("--report")).stdout, report);
  installed = false;
  await assert.rejects(run("--json"), (err) => err.code === 1 && err.stdout === "" && /component/i.test(err.stderr));
  assert.deepEqual(paths, Array(5).fill(["GET", "/api/boristype/v1/system/info"]));
});
