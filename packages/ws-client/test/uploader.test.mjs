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
