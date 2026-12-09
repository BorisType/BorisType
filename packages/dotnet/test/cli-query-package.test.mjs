import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

const probe = fileURLToPath(new URL("../probes/HttpMapping/Cli/", import.meta.url));
const run = promisify(execFile);

test("direct query entry point receives the original text and returns a typed JSON page", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "boristype-query-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const query = "sql:SELECT code, COUNT(*) FROM dbo.groups GROUP BY code\r\n";
  const library = join(out, "xquery.bs");
  await run(process.execPath, [join(probe, "assemble-query.mjs"), library]);
  const source = await readFile(library, "utf8");
  const context = {
    input: query,
    XQuery: (value) => {
      assert.equal(value, query);
      return [9007199254740993n, 42n];
    },
    ArrayRange: (items, offset, count) => items.slice(offset, offset + count),
    ArraySelectAll: (items) => items,
    ArrayCount: (items) => items.length,
    DataType: (value) => {
      if (typeof value === "bigint") return "integer";
      if (typeof value === "number") return "real";
      return value === null ? "null" : typeof value;
    },
    ObjectType: (value) => (Array.isArray(value) ? "JsArray" : "JsObject"),
    GetObjectProperty: (value, key) => value[key],
    StrSignedInt: String,
    StrLowerCase: (value) => value.toLowerCase(),
    StrCharCount: (text) => [...text].length,
    EncodeJson: (value) => JSON.stringify(value, (_, item) => (typeof item === "bigint" ? JSON.rawJSON(String(item)) : item)),
  };
  const result = runInNewContext(source + "\nBtQueryJson(input, 1)", context);
  assert.deepEqual(JSON.parse(result), { rows: [{ integer: "9007199254740993" }], returnedRows: 1, truncated: true, limitReason: "rows" });

  // This row fits the shared output budget before JSON adds an integer tag for every value.
  const values = Array(5000).fill(1n);
  context.XQuery = () => [{ values }];
  const raw = runInNewContext(source + "\nBtQueryRows(input, 1)", context);
  assert.equal(raw.returnedRows, 1);
  assert.equal(raw.truncated, false);
  const page = JSON.parse(runInNewContext(source + "\nBtQueryJson(input, 1)", context));
  assert.equal(page.truncated, raw.truncated);
  assert.equal(page.returnedRows, raw.returnedRows);
  assert.deepEqual(page.rows[0].entries[0], ['"values"', values.map(() => ({ integer: "1" }))]);

  context.XQuery = () => [[null, undefined, 1.5, NaN, Infinity, -Infinity]];
  const special = JSON.parse(runInNewContext(source + "\nBtQueryJson(input, 1)", context));
  assert.deepEqual(special.rows, [
    [null, { special: "undefined" }, 1.5, { special: "NaN" }, { special: "Infinity" }, { special: "-Infinity" }],
  ]);
});
