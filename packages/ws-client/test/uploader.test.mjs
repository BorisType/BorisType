import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WshcmUploader } from "../build/index.js";

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "bt-uploader-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const destination = "x-local://data_local/files";

test(
  "uploader rejects literal backslashes in manifest names before contacting either transport",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await workspace(t);
    const file = join(dir, "a\\b.xml");
    await writeFile(file, "new content");
    const empty = join(dir, "empty\\directory");
    await mkdir(empty);
    const nested = join(dir, "collection");
    await mkdir(join(nested, "sub\\dir"), { recursive: true });
    const plain = join(dir, "plain");
    await mkdir(plain);
    const literalStar = plain + "\\*";
    await writeFile(literalStar, "literal");
    const unexpected = () => assert.fail("Unexpected remote request");
    for (const op of ["eval", "directFileCall"]) {
      for (const source of [file, empty, nested, nested + "/*", literalStar]) {
        await t.test(op + " " + source, async () => {
          const uploader = new WshcmUploader({ evaluator: { [op]: unexpected }, path: source, destination });
          await assert.rejects(uploader.prepare(), /backslash|ambiguous/i);
        });
      }
    }
  },
);

test("direct upload sends one contiguous request per batch across file boundaries", async (t) => {
  const dir = await workspace(t);
  await writeFile(join(dir, "a"), "a");
  await writeFile(join(dir, "b"), "bc");
  await writeFile(join(dir, "c"), "defgh");
  const chunks = [];
  const evaluator = {
    async directFileCall(op, _, args) {
      if (op === "UploadBegin") return { id: "6b54adfc-e99f-4476-aac0-e78be0907a46" };
      assert.equal(op, "UploadChunk");
      const bytes = Buffer.from(args.data, "base64");
      chunks.push([args.offset, bytes.toString()]);
      return { received: args.offset + bytes.length };
    },
  };
  const uploader = new WshcmUploader({ evaluator, path: dir + "/*", destination, chunkSize: 4 });
  await uploader.prepare();
  const progress = [];
  await uploader.upload((sent, total) => progress.push([sent, total]));
  assert.deepEqual(chunks, [
    [0, "abc"],
    [3, "defg"],
    [7, "h"],
  ]);
  assert.deepEqual(progress, [
    [3, 8],
    [7, 8],
    [8, 8],
  ]);
});

test("incremental uploads compare hashes, skip unchanged files and report a partial publish", async (t) => {
  const dir = await workspace(t);
  await writeFile(join(dir, "same"), "a");
  await writeFile(join(dir, "empty"), "");
  await writeFile(join(dir, "update"), "bc");
  const a = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb";
  const previous = "0".repeat(64);
  const calls = [];
  const evaluator = {
    async directFileCall(method, path, args) {
      assert.equal(path, destination);
      calls.push(method);
      if (method === "UploadPlan") return [null, a, previous];
      if (method === "UploadBegin") {
        assert.deepEqual(
          args.files.map((f) => [f.relative, f.previousSha256]),
          [
            ["empty", null],
            ["update", previous],
          ],
        );
        for (const f of args.files) assert.match(f.sha256, /^[a-f0-9]{64}$/);
        return { id: "6b54adfc-e99f-4476-aac0-e78be0907a46" };
      }
      if (method === "UploadChunk") {
        assert.equal(Buffer.from(args.data, "base64").toString(), "bc");
        return { received: 2 };
      }
      assert.equal(method, "UploadFinish");
      return { error: "ContentChanged", failedIndex: 1, published: 1 };
    },
  };
  const uploader = new WshcmUploader({ evaluator, path: dir + "/*", destination });
  const plan = await uploader.prepareIncremental(true);
  assert.deepEqual(
    plan.files.map((f) => f.action),
    ["create", "unchanged", "update"],
  );
  assert.equal(plan.bytes, 2);
  assert.deepEqual(calls, ["UploadPlan"]);
  assert.deepEqual(await uploader.prepareIncremental(), plan);
  await uploader.upload();
  await assert.rejects(uploader.finish(), /ContentChanged.*update.*1.*empty/);
  await uploader.cancel();
  assert.deepEqual(calls, ["UploadPlan", "UploadPlan", "UploadBegin", "UploadChunk", "UploadFinish"]);
});

test("identical and malformed plans never start a transfer", async (t) => {
  const dir = await workspace(t);
  await writeFile(join(dir, "x"), "a");
  let reply;
  const evaluator = {
    async directFileCall(method) {
      assert.equal(method, "UploadPlan");
      return reply;
    },
  };
  const uploader = new WshcmUploader({ evaluator, path: dir + "/*", destination });
  for (reply of [[], [null, null], ["bad"]]) await assert.rejects(uploader.prepareIncremental());
  reply = ["ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"];
  assert.equal((await uploader.prepareIncremental()).changed, 0);
});

test("lost finish response reports unknown outcome and never repeats publication", async (t) => {
  const dir = await workspace(t);
  await writeFile(join(dir, "empty"), "");
  const calls = [];
  const evaluator = {
    async directFileCall(method) {
      calls.push(method);
      if (method === "UploadPlan") return [null];
      if (method === "UploadBegin") return { id: "6b54adfc-e99f-4476-aac0-e78be0907a46" };
      if (method === "UploadFinish") throw new Error("connection lost");
      assert.equal(method, "UploadCancel");
      return true;
    },
  };
  const uploader = new WshcmUploader({ evaluator, path: dir + "/*", destination });
  assert.equal((await uploader.prepareIncremental()).changed, 1);
  await uploader.upload();
  await assert.rejects(uploader.finish(), /outcome unknown/);
  await uploader.cancel();
  assert.deepEqual(calls, ["UploadPlan", "UploadBegin", "UploadFinish", "UploadCancel"]);
});
