import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("every installed script has a side-effect-free warmup that identifies its own library", async () => {
  const directory = new URL("../../ws-client/resources/kestrel/release/spxml/", import.meta.url);
  const files = await readdir(directory);
  assert.ok(files.includes("xquery.bs"));
  for (const name of files) {
    const source = await readFile(new URL(name, directory), "utf8");
    assert.equal(source.match(/function BtInitialize\(/g)?.length, 1, name);
    assert.equal(runInNewContext(source + "\nBtInitialize()", {}, { filename: name }), name);
  }
});
