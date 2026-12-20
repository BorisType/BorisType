import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getBundledKestrelIdentity } from "@boristype/ws-client";
import { liveTransport } from "../../ws-client/test/helpers/kestrel.mjs";

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));

async function fixture(t, replies, ...command) {
  const identity = await getBundledKestrelIdentity();
  const root = "/api/boristype/builds/" + identity.transportId;
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === root + "/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(JSON.stringify(liveTransport(identity)));
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push([req.method, req.url, JSON.parse(body)]);
    res.setHeader("X-BorisType-Platform", "1");
    res.end(JSON.stringify(replies.shift()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const run = async (...args) =>
    (
      await promisify(execFile)(process.execPath, [
        cli,
        ...command,
        ...args,
        "--transport",
        "kestrel",
        "--transport-install",
        "manual",
        "--host",
        "127.0.0.1",
        "--port",
        String(server.address().port),
      ])
    ).stdout;

  t.after(() => {
    const expected =
      command[0] === "resources"
        ? Array(2).fill(["POST", root + "/resources/inspect", { url: command[2] }])
        : [
            ["POST", root + "/cache", { kind: "page", id: "42", evict: "9" }],
            ["POST", root + "/cache", { kind: "document", id: "42", refresh: true }],
          ];
    assert.deepEqual(requests, expected);
  });
  return run;
}

test("resources inspect compares bytes without showing content unless requested", async (t) => {
  const replies = Array(2).fill({ node: "demo", logical: { status: "ok", data: "YWJj" }, physical: { status: "missing" } });
  const run = await fixture(t, replies, "resources", "inspect", "x-local://wt_data/demo.txt");
  const report = await run();
  assert.match(report, /physical missing/);
  assert.doesNotMatch(report, /abc\n/);
  const result = JSON.parse(await run("--content", "--json"));
  assert.equal(result.logical.content, "abc");
  assert.equal(result.sameBytes, null);
});

test("cache targets one document or saved page entry and shows the node", async (t) => {
  const common = { node: "demo", id: "42" };
  const run = await fixture(
    t,
    [
      {
        ...common,
        code: "page",
        useFcache: true,
        status: "evicted",
        entries: [{ cacheId: "9", siteId: "2", locale: "ru", memory: "missing" }],
      },
      { ...common, type: "cost_center", status: "refreshed", memory: "same" },
    ],
    "cache",
  );
  const page = await run("page", "42", "--evict", "9");
  assert.match(page, /Node "demo" ID 42 evicted/);
  assert.match(page, /Cache 9 site 2 locale "ru" memory missing/);
  assert.equal(JSON.parse(await run("document", "42", "--refresh", "--json")).status, "refreshed");
});

test("explicit SOAP and project defaults reject cache and resource commands before any connection", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "btc-direct-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    res.writeHead(503).end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  for (const [transport, args] of [
    ["kestrel", ["resources", "inspect", "x-local://wt/a.txt", "--transport", "soap"]],
    ["soap", ["cache", "page", "42", "--evict", "9"]],
    ["kestrel", ["cache", "document", "42", "--refresh", "--transport", "soap"]],
  ]) {
    await writeFile(join(cwd, "btconfig.properties"), `host=127.0.0.1\nport=${server.address().port}\ntransport=${transport}\n`);
    await assert.rejects(promisify(execFile)(process.execPath, [cli, ...args], { cwd, timeout: 10000 }), (e) => {
      assert.equal(e.code, 1);
      assert.equal(e.stdout, "");
      assert.match(e.stderr, /requires Kestrel|allowed choices are.*kestrel/i);
      return true;
    });
  }
  assert.equal(calls, 0);
});
