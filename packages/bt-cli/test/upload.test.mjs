import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { uploadDist } from "../build/core/pushing/upload.js";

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
