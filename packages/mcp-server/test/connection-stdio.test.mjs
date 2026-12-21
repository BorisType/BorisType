import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { getBundledKestrelIdentity } from "@boristype/ws-client";
import { liveTransport } from "../../ws-client/test/helpers/kestrel.mjs";
import { TransferFiles } from "../../ws-client/build/hcm/transfer-files.js";
import { PackageArtifactStore } from "../../ws-client/build/hcm/packages/artifacts.js";
import { objectPackage } from "../../ws-client/test/helpers/package-fixtures.mjs";

const cli = fileURLToPath(new URL("../build/cli.js", import.meta.url));
const identity = await getBundledKestrelIdentity();
const root = "/api/boristype/builds/" + identity.transportId + "/";
const ready = (res) => res.writeHead(200, { "x-boristype-transport": "1" }).end(JSON.stringify(liveTransport(identity)));
async function openSession(t, port, ...args) {
  const errors = [];
  const client = new Client({ name: "connection-test", version: "1" }, { supportedProtocolVersions: ["2025-11-25"] });
  client.onerror = (err) => errors.push(err);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, "--host", "127.0.0.1", "--port", String(port), "--password", "fixture-password", ...args],
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  t.after(async () => {
    await client.close();
    assert.doesNotMatch(stderr, /fixture-password|private-cookie|secret-body/);
    assert.deepEqual(errors, []);
  });
  await client.connect(transport, { timeout: 5000 });
  async function call(name, args, expectError = false) {
    const response = await client.callTool({ name, arguments: args });
    assert.equal(response.isError === true, expectError, response.content[0].text);
    return JSON.parse(response.content[0].text);
  }
  return { client, call, transport, stderr: () => stderr };
}

test(
  "stdio shares readiness and never repeats execution on timeout, authentication failure or a lost reply",
  { timeout: 15000 },
  async (t) => {
    const paths = [];
    let state = "offline";
    const server = createServer(async (req, res) => {
      assert.ok(req.url.startsWith(root));
      assert.equal(req.headers.cookie, undefined);
      const route = req.url.slice(root.length);
      paths.push(route);
      if (state === "offline") return res.writeHead(503).end("secret-body");
      if (state === "timeout") return;
      if (state === "denied") return res.writeHead(403).end("secret-body");
      if (route === "status") {
        await delay(25);
        return ready(res);
      }
      assert.equal(route, "execute");
      const chunks = [];
      for await (const bytes of req) chunks.push(bytes);
      const { code } = JSON.parse(Buffer.concat(chunks));
      if (state === "lost") return res.destroy();
      res
        .writeHead(200, { "x-boristype-platform": "1", "set-cookie": "test=private-cookie" })
        .end(JSON.stringify({ ok: true, value: { integer: code.match(/[0-9]+/)[0] } }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const { client, call } = await openSession(t, server.address().port, "--connection-timeout-ms", "500");
    const execute = (i, error = false) => call("wshcm_execute", { code: "return " + i + ";" }, error);
    assert.ok((await client.listTools()).tools.some((t) => t.name === "wshcm_execute"));
    assert.deepEqual(paths, []);
    for (const [mode, kind] of [
      ["offline", "http"],
      ["timeout", "timeout"],
      ["denied", "authentication"],
    ]) {
      state = mode;
      const error = await execute(1, true);
      assert.equal(error.connection.state, kind);
      assert.equal(error.executionStatus, "not_started");
      assert.doesNotMatch(JSON.stringify(error), /secret-body|fixture-password/);
      assert.deepEqual(paths.splice(0), ["status"]);
      await client.ping();
    }
    state = "ready";
    const replies = await Promise.all([execute(1), execute(2)]);
    assert.deepEqual(
      replies.map((r) => r.value),
      [1, 2],
    );
    assert.deepEqual(paths.splice(0), ["status", "execute", "execute"]);
    for (const [mode, kind, status] of [
      ["denied", "authentication", "not_started"],
      ["lost", "network", "unknown"],
    ]) {
      state = mode;
      const error = await execute(3, true);
      assert.equal(error.executionStatus, status);
      assert.equal(error.connection.state, kind);
      assert.deepEqual(paths.splice(0), ["execute"]);
      state = "ready";
      assert.equal((await execute(4)).value, 4);
      assert.deepEqual(paths.splice(0), ["status", "execute"]);
    }
    await client.close();
    assert.deepEqual(paths, []);
  },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  test("stdio closes on " + signal + " without a cleanup request", { timeout: 7000 }, async (t) => {
    const paths = [];
    const server = createServer((req, res) => {
      paths.push(req.url);
      if (req.url === root + "status") return ready(res);
      res.writeHead(200, { "x-boristype-system-info": "1" }).end(JSON.stringify("WT version: fixture"));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const { client, transport, call } = await openSession(t, server.address().port);
    await call("wshcm_get_system_info", {});
    const closed = new Promise((resolve) => (client.onclose = resolve));
    process.kill(transport.pid, signal);
    await closed;
    assert.deepEqual(paths, [root + "status", root + "system/info"]);
  });
}

test("CLI isolates ZIP capture even when a new inspection fails before dispatch", { timeout: 5000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bt-cli-artifacts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifactDirectory = join(root, "private artifacts");
  const source = join(root, "outside-store.zip");
  const bytes = objectPackage();
  await writeFile(source, bytes);
  const store = new PackageArtifactStore(artifactDirectory);
  const exported = await store.capture(source);
  const before = await readdir(artifactDirectory);
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(503).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const shared = join(root, "shared");
  const packages = join(shared, "packages");
  const project = join(root, "project");
  await Promise.all([mkdir(packages, { recursive: true }), mkdir(project)]);
  const { client, call } = await openSession(
    t,
    server.address().port,
    "--package-artifact-directory",
    artifactDirectory,
    "--shared-directory",
    shared,
    "--project-directory",
    project,
  );
  for (const [file, localPath] of [
    [join(project, "root.zip"), "root.zip"],
    [join(packages, "in.zip"), join(packages, "in.zip")],
  ]) {
    await writeFile(file, "invalid");
    const rejected = await call("wshcm_inspect_package", { localPath }, true);
    assert.equal(rejected.code, "InvalidPackage");
  }
  const denied = await call("wshcm_inspect_package", { localPath: source }, true);
  assert.equal(denied.code, "ImportPathDenied");
  assert.equal(denied.status, "not_attempted");
  assert.deepEqual(requests, []);
  const error = await call("wshcm_inspect_package", { artifactId: exported.artifactId }, true);
  assert.equal(error.error.code, "HcmUnavailable");
  assert.equal(error.artifact, undefined);
  assert.equal(error.artifactId, undefined);
  assert.deepEqual(requests, ["/api/boristype/builds/" + (await getBundledKestrelIdentity()).transportId + "/status"]);

  const additions = (await readdir(artifactDirectory)).filter((file) => !before.includes(file));
  assert.equal(additions.length, 2);
  const sidecar = additions.find((file) => file.endsWith(".json"));
  const { artifactId, localPath, sha256 } = JSON.parse(await readFile(join(artifactDirectory, sidecar), "utf8"));
  assert.notEqual(artifactId, exported.artifactId);
  assert.equal(localPath, join(artifactDirectory, artifactId + ".zip"));
  assert.equal(sha256, exported.sha256);
  assert.deepEqual(await readFile(localPath), bytes);

  const staged = join(packages, "source.zip");
  await writeFile(staged, bytes);
  const allowed = await call("wshcm_inspect_package", { localPath: staged }, true);
  assert.equal(allowed.error.code, "HcmUnavailable");

  await client.close();
  await rm(artifactDirectory, { recursive: true });
  await assert.rejects(readdir(artifactDirectory), { code: "ENOENT" });
  assert.deepEqual(await readFile(source), bytes);
});

test("stdio startup cleans only expired shared publications, including after a restart", async (t) => {
  const sharedDirectory = await mkdtemp(join(tmpdir(), "bt-stdio-expiry-"));
  t.after(() => rm(sharedDirectory, { recursive: true, force: true }));
  const files = new TransferFiles({ sharedDirectory });
  const publish = async () => files.publish(await files.destination("objects"), { xml: "<agent/>" });
  const oldTime = t.mock.method(Date, "now", () => Date.parse("2020-01-01"));
  let expired;
  try {
    expired = await publish();
  } finally {
    oldTime.mock.restore();
  }
  const fresh = await publish();
  const session = await openSession(t, 1, "--shared-directory", sharedDirectory);
  await session.client.close();
  assert.equal(session.stderr(), "");
  await assert.rejects(readFile(expired.path), { code: "ENOENT" });
  assert.equal(await readFile(fresh.path, "utf8"), "<agent/>");
});

test("CLI EOF before any tool makes zero backend requests", { timeout: 5000 }, async (t) => {
  const server = createServer((_req, res) => {
    res.end();
    assert.fail("Unexpected backend request");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { client, stderr } = await openSession(t, server.address().port);
  await client.close();
  assert.equal(stderr(), "");
});

test(
  "stdio defaults to Kestrel, checks status offline, honors manual install and uses direct calls without an evaluator",
  { timeout: 9000 },
  async (t) => {
    const expected = await getBundledKestrelIdentity();
    const base = "/api/boristype/builds/" + expected.transportId;
    const paths = [];
    let state = 404;
    const http = createServer((req, res) => {
      paths.push(req.url);
      assert.equal(req.headers.cookie, undefined);
      if (req.url === base + "/status") {
        if (state !== 200) return res.writeHead(state).end();
        return res.writeHead(200, { "x-boristype-transport": "1" }).end(JSON.stringify(liveTransport(expected, true)));
      }
      if (req.url === base + "/system/info") {
        return res.writeHead(200, { "x-boristype-system-info": "1" }).end(JSON.stringify("WT version: fixture"));
      }
      res.writeHead(500).end();
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    t.after(() => http.close());
    const { client, call, stderr } = await openSession(t, http.address().port, "--transport-install", "manual");
    const tools = await client.listTools();
    assert.equal(tools.tools.find((t) => t.name === "wshcm_runtime_diagnostics").annotations.readOnlyHint, true);
    assert.equal(tools.tools.find((t) => t.name === "wshcm_runtime_status").annotations.readOnlyHint, true);
    assert.deepEqual(paths, []);
    assert.equal((await call("wshcm_runtime_status", {})).status, "missing");
    const failure = await call("wshcm_get_system_info", {}, true);
    assert.match(failure.error.message, /btc transport install/);
    assert.deepEqual(paths, [base + "/status", base + "/status"]);
    state = 200;
    const info = await call("wshcm_get_system_info", {});
    assert.equal(info.summary.hcmVersion, "fixture");
    assert.deepEqual(await call("wshcm_runtime_status", {}), { status: "active", ...liveTransport(expected, true) });
    await client.close();
    assert.match(stderr(), /restart_recommended/);
    assert.deepEqual(paths.slice(2), [base + "/status", base + "/system/info", base + "/status"]);
  },
);

test("invalid connection options fail before starting stdio", () => {
  for (const args of [
    ["--connection-timeout-ms", "0"],
    ["--connection-timeout-ms", "1.2"],
    ["--port", "80junk"],
    ["--transport", "http"],
    ["--transport", "soap"],
    ["--transport-install", "always"],
    ["--host", "user:secret@localhost"],
  ]) {
    const proc = spawnSync(process.execPath, [cli, ...args], { input: "", encoding: "utf8", timeout: 4000 });
    assert.equal(proc.status, 1);
    assert.equal(proc.stdout, "");
    assert.match(proc.stderr, /must be|invalid/i);
    assert.doesNotMatch(proc.stderr, /user:secret/);
  }
});

test("CLI rejects a relative package artifact directory before stdio starts", () => {
  const proc = spawnSync(process.execPath, [cli, "--package-artifact-directory", "relative/path"], {
    input: "",
    encoding: "utf8",
    timeout: 4000,
  });
  assert.equal(proc.status, 1);
  assert.equal(proc.stdout, "");
  assert.match(proc.stderr, /Artifact directory must be absolute/);
});

test("CLI recovers when a previously refused TCP port begins serving HCM", { timeout: 10000 }, async (t) => {
  const server = createServer(async (req, res) => {
    if (req.url === root + "status") return ready(res);
    assert.equal(req.url, root + "system/info");
    res.writeHead(200, { "x-boristype-system-info": "1" }).end(JSON.stringify("WT version: late"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { client, call } = await openSession(t, port);
  const offline = await call("wshcm_get_system_info", {}, true);
  assert.equal(offline.connection.state, "network");
  await client.ping();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  assert.equal((await call("wshcm_get_system_info", {})).summary.hcmVersion, "late");
  await client.close();
});
