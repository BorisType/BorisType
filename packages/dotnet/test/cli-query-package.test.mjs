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
  const result = runInNewContext(source + "\nBtQueryJson(input, 1)", {
    input: query,
    XQuery: (value) => {
      assert.equal(value, query);
      return [9007199254740993n, 42n];
    },
    ArrayRange: (items, offset, count) => items.slice(offset, offset + count),
    ArraySelectAll: (items) => items,
    ArrayCount: (items) => items.length,
    DataType: (value) => (typeof value === "bigint" ? "integer" : typeof value),
    StrSignedInt: String,
    StrCharCount: (text) => [...text].length,
    EncodeJson: JSON.stringify,
  });
  assert.deepEqual(JSON.parse(result), { rows: [{ integer: "9007199254740993" }], returnedRows: 1, truncated: true, limitReason: "rows" });
});
