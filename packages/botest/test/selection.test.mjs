import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { selectSuites } from "../build/tester.js";

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "botest-selection-"));
after(() => rmSync(root, { recursive: true, force: true }));

function addSuite(name, tests, files, disabled = false) {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "_suite.json"), JSON.stringify({ name, tests, disabled }));
  for (const file of files) writeFileSync(join(dir, file), "botest.assertOk();");
}

addSuite("alpha", { "a.test.js": "A", "b.test.js": "B", "missing.test.js": "Missing" }, ["a.test.js", "b.test.js", "extra.test.js"]);
addSuite("beta", { "c.test.js": "C" }, ["c.test.js"]);
addSuite("empty", {}, []);
addSuite("disabled", { "off.test.js": "Off" }, ["off.test.js"], true);

function selected(...filters) {
  return selectSuites(root, filters)
    .flatMap((suite) => Object.values(suite.tests))
    .sort();
}

test("full selection includes only registered, built tests from enabled suites", () => {
  assert.deepEqual(selected(), ["A", "B", "C"]);
  assert.deepEqual(selected("alpha", "empty", "disabled"), ["A", "B"]);
});

test("suite and file filters form a union with no duplicate runs", () => {
  assert.deepEqual(selected("alpha\\b.test.js"), ["B"]);
  assert.deepEqual(selected("alpha", "alpha/a.test.js", "beta/c.test.js", "alpha"), ["A", "B", "C"]);
});

function expectFailure(dir, ...filters) {
  const result = spawnSync(process.execPath, [cli, dir, ...filters, "--node-check"], {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /ALL TESTS PASSED|Node.js Validation|Tests:/);
  return result.stderr;
}

test("CLI reports every unresolved suite or file before running even a matching suite", () => {
  assert.match(expectFailure(root, "typo"), /Unknown.*typo/);
  assert.match(expectFailure(root, "alpha/typo.test.js"), /alpha\/typo\.test\.js/);
  const errors = expectFailure(root, "alpha", "unknown", "alpha/extra.test.js", "alpha/missing.test.js");
  for (const filter of ["unknown", "alpha/extra.test.js", "alpha/missing.test.js"]) assert.ok(errors.includes(filter), errors);
});

test("CLI rejects zero runnable tests with or without explicit filters", () => {
  assert.match(expectFailure(root, "empty", "disabled"), /No tests selected/);
  assert.match(expectFailure(join(root, "empty")), /No tests selected/);
});
