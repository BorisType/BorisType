import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveTransport } from "../../ws-client/test/helpers/kestrel.mjs";
import { getBundledKestrelIdentity } from "../../ws-client/build/hcm/runtime/kestrel.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const transportPath = "/api/boristype/builds/" + (await getBundledKestrelIdentity()).transportId;

test("btc system info displays the summary, preserves the full report on request and fails cleanly for an older component", async (t) => {
  const report = "WT version: 2025.test\r\nCluster: No\r\n///// settings\r\nfixture=Я中\r\n";
  const paths = [];
  const identity = await getBundledKestrelIdentity();
  let installed = true;
  let hot = false;
  const server = createServer((req, res) => {
    if (req.url === transportPath + "/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(JSON.stringify(liveTransport(identity, hot)));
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
    promisify(execFile)(process.execPath, [cli, "system", "info", "--host", "127.0.0.1", "--port", String(server.address().port), ...args]);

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
  assert.deepEqual(paths, Array(5).fill(["GET", transportPath + "/system/info"]));
});

test("transport status and manual connections only probe the requested generation", async (t) => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.method, req.url]);
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const cwd = await mkdtemp(join(tmpdir(), "btc-manual-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args, "--json"], { cwd });
  const config = `host=127.0.0.1\nport=${server.address().port}\n`;
  const file = join(cwd, "btconfig.properties");
  await writeFile(file, config);
  const { stdout } = await run("transport", "status");
  assert.deepEqual(JSON.parse(stdout), { status: "missing", expected: await getBundledKestrelIdentity() });
  const missing = (e) => e.code === 1 && /btc transport install/.test(e.stderr);
  await assert.rejects(run("system", "info", "--transport-install", "manual"), missing);
  await writeFile(file, config + "transport.install=manual\n");
  await assert.rejects(run("system", "info"), missing);
  await writeFile(file, config + "transport=soap\ntransport.install=manual\n");
  await assert.rejects(run("system", "info", "--transport", "kestrel"), missing);
  assert.deepEqual(requests, Array(4).fill(["GET", transportPath + "/status"]));
  await assert.rejects(run("system", "info"), (e) => /requires Kestrel/.test(e.stderr));
  assert.deepEqual(requests.slice(4), []);
});

test("push preview and transport inspection never auto-install a missing generation", async (t) => {
  const paths = [];
  const server = createServer((req, res) => {
    paths.push([req.method, req.url]);
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const cwd = await mkdtemp(join(tmpdir(), "btc-preview-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "dist"));
  await writeFile(join(cwd, "dist", "file"), "payload");
  await writeFile(join(cwd, "btconfig.properties"), "host=127.0.0.1\nport=" + server.address().port + "\ntransport.install=auto\n");
  const run = (...args) =>
    promisify(execFile)(process.execPath, [fileURLToPath(new URL("../build/index.js", import.meta.url)), ...args], { cwd });
  await assert.rejects(
    run("push", "--dry-run", "--transport-install", "auto"),
    (e) => e.code === 1 && /btc transport install/.test(e.stderr),
  );
  for (const command of ["diagnostics", "generations"])
    await assert.rejects(run("transport", command, "--json"), (e) => e.code === 1 && /404/.test(e.stderr));
  assert.deepEqual(
    paths,
    ["/status", "/diagnostics", "/diagnostics"].map((path) => ["GET", transportPath + path]),
  );
});
