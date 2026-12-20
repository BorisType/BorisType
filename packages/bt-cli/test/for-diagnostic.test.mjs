import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compile, createWatchProgram } from "../build/core/building/compiler.js";
import { getTSConfig } from "../build/core/config.js";
import { logger } from "../build/core/logger.js";

for (const mode of ["single", "watch"]) {
  test(`a clean ${mode} build reports the for initializer error without attempting to write metadata`, (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "btc-for-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const compilerOptions = { target: "esnext", outDir: "./build", strict: true, types: [], skipLibCheck: true };
    writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ compilerOptions, files: ["loop.ts"] }));
    writeFileSync(join(cwd, "loop.ts"), "function probe() {\n  for (var i = 0, j = 10; i < 2; i++) {}\n  return j;\n}");
    const context = { cwd, mode, tsConfig: getTSConfig(cwd), options: { compileMode: "bare" }, files: [] };
    const success = t.mock.method(logger, "success", () => {});
    const errors = [];
    t.mock.method(logger, "error", (message) => errors.push(message));
    let result;
    if (mode === "single") {
      result = compile(context);
    } else {
      const watcher = createWatchProgram(context, (build) => (result = build));
      watcher.close();
    }
    assert.equal(result.success, false);
    assert.deepEqual(
      result.diagnostics.map((item) => item.code),
      [90019],
    );
    assert.deepEqual(result.emittedFiles, []);
    assert.match(errors.join("\n"), /loop\.ts \(2,19\).*'for' initializer/);
    assert.equal(success.mock.callCount(), 0);
    assert.equal(existsSync(join(cwd, "build", "loop.js")), false);
    assert.equal(existsSync(join(cwd, "build", ".executables.json")), false);
  });
}
