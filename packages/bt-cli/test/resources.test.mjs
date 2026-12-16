import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

async function fixture(t, replies, ...command) {
  let closed = 0;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.method === "GET") return res.end();
    let result = '<Result VALUE-TYPE="bool">1</Result>';
    if (body.includes("<MethodName>execute</MethodName>"))
      result = '<Result VALUE-TYPE="string">' + JSON.stringify(replies.shift()) + "</Result>";
    if (body.includes("<MethodName>drop_self</MethodName>")) closed++;
    res.end("<ResultData>" + result + "</ResultData>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const run = async (...args) =>
    (
      await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL("../build/index.js", import.meta.url)),
        ...command,
        ...args,
        "--transport",
        "soap",
        "--host",
        "127.0.0.1",
        "--port",
        String(server.address().port),
      ])
    ).stdout;

  t.after(() => assert.equal(closed, 2));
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
