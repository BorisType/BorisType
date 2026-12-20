import { kestrelServer } from "./kestrel-server.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("btc logs lists, tails and searches without downloading a file", async (t) => {
  const replies = [{ kind: "directory", names: ["a.log", "other.log"] }];
  const content = "a\nb\n";
  for (let i = 0; i < 2; i++) replies.push({ kind: "file", size: 4, modified: "now" }, { data: Buffer.from(content).toString("base64") });
  const server = kestrelServer((_, route) => {
    assert.equal(route, "files");
    return replies.shift();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const run = async (...args) =>
    (
      await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL("../build/index.js", import.meta.url)),
        "logs",
        ...args,
        "--transport",
        "kestrel",
        "--host",
        "127.0.0.1",
        "--port",
        String(server.address().port),
      ])
    ).stdout;
  assert.equal(await run("list", "--prefix", "a"), "a.log\n");
  assert.equal(await run("tail", "a.log", "--limit", "1"), "b\n");
  const page = JSON.parse(await run("search", "a.log", "a", "--json"));
  assert.deepEqual(page.lines, ["a"]);
  assert.equal(page.next, 4);
  assert.equal(replies.length, 0);
});
