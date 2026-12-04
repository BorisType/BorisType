import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

const probe = fileURLToPath(new URL("../probes/HttpMapping/Cli/", import.meta.url));
const run = promisify(execFile);

test("packaged direct query keeps UTF-8 identity and its installed entry point returns a typed JSON page", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "boristype-query-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const program = join(out, "input.xq");
  const query = "for $x in cost_centers return $x/Fields('id')\r\n";
  await writeFile(program, "\uFEFF" + query);
  const { stdout } = await run(process.execPath, [join(probe, "prepare-query.mjs"), program, out]);
  const digest = createHash("sha256").update(query).digest("hex");
  assert.equal(stdout.trim(), digest);
  assert.equal(await readFile(join(out, "spxml", "queries", digest + ".xq"), "utf8"), query);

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
