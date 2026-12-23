import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WshcmUploader } from "@boristype/ws-client";
import { logger } from "../build/core/logger.js";
import { uploadDist } from "../build/core/pushing/upload.js";

test("push recommends a restart only after replacing the startup code on the server", async (t) => {
  const warnings = t.mock.method(logger, "warning", () => {});
  const file = { relative: "wt/bt-startup-objects/loader.js", action: "update", size: 1 };
  t.mock.method(WshcmUploader.prototype, "prepareIncremental", async () => ({ changed: 1, bytes: 1, files: [file] }));
  t.mock.method(WshcmUploader.prototype, "upload", async () => {});
  t.mock.method(WshcmUploader.prototype, "finish", async () => [file.relative]);
  await uploadDist({}, "dist", undefined, true);
  file.action = "create";
  await uploadDist({}, "dist");
  file.action = "update";
  file.relative = "wt/bt-startup-objects/objects/cost_center/42.xml";
  await uploadDist({}, "dist");
  assert.equal(warnings.mock.callCount(), 0);
  for (const root of ["wt", "components/sample"]) {
    file.relative = root + "/bt-startup-objects/loader.js";
    await uploadDist({}, "dist");
  }
  assert.equal(warnings.mock.callCount(), 2);
  for (const call of warnings.mock.calls) assert.match(call.arguments[0], /restart HCM/i);
});

test(
  "direct push rejects a symlink in place of dist or inside dist before starting an upload",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "btc-push-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const dist = join(dir, "dist");
    const linked = join(dir, "linked");
    await mkdir(dist);
    await symlink(dist, linked);
    const evaluator = { directFileCall: () => assert.fail("Unexpected remote request") };
    await assert.rejects(uploadDist(evaluator, linked), /directory|unsupported/i);
    await assert.rejects(uploadDist(evaluator, linked + "/"), /directory|unsupported/i);
    await symlink(linked, join(dist, "child"));
    await assert.rejects(uploadDist(evaluator, dist), /unsupported/i);
  },
);
