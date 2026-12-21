import { z } from "zod";
import { callManagedFile } from "./managed-files.js";
import { deleteResponse, editResponse, listResponse, readResponse, writeResponse } from "./file-contract.js";
import { searchResponse } from "./search-contract.js";
import { ReadState } from "./read-state.js";
import { fileTextSchemas, wshcmSchemas } from "./schemas.js";
import type { FileMethod, WshcmEvaluator } from "./types.js";

type Input<K extends keyof typeof wshcmSchemas.files> = z.input<(typeof wshcmSchemas.files)[K]>;
type TextInput<K extends keyof typeof fileTextSchemas> = z.input<(typeof fileTextSchemas)[K]>;
const mkdirResponse = z.strictObject({ apiVersion: z.literal(2), created: z.boolean() });
const moveResponse = z.strictObject({ apiVersion: z.literal(2), moved: z.literal(true) });
const infoResponse = z
  .strictObject({
    apiVersion: z.literal(2),
    name: z.string(),
    isDirectory: z.boolean(),
    sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    modifiedUtc: z.iso.datetime(),
  })
  .refine((data) => data.isDirectory === (data.sizeBytes === undefined));

/** Physical server files with bounded UTF-8 transport and per-instance read grants. */
export class WshcmFiles {
  private readonly reads = new ReadState();
  constructor(private readonly evaluator: Pick<WshcmEvaluator, "directFileCall">) {}

  /** Read the text and byte metadata without creating or updating a read grant. */
  async readText(input: TextInput<"read">) {
    const { path, ...options } = fileTextSchemas.read.parse(input);
    return this.reads.run([path], () => callManagedFile(this.evaluator, "ReadJson", path, options, readResponse));
  }

  /** Create or overwrite UTF-8 text with an optional byte-hash check on overwrite. */
  async writeText(input: TextInput<"write">) {
    const { path, ...options } = fileTextSchemas.write.parse(input);
    return this.reads.run([path], () => this.mutate("WriteTextJson", path, options, writeResponse));
  }

  /** Apply exact replacements to the file, optionally previewing or checking its hash. */
  async editText(input: TextInput<"edit">) {
    const { path, ...options } = fileTextSchemas.edit.parse(input);
    return this.reads.run([path], () => this.mutate("EditTextJson", path, options, editResponse, options.dryRun));
  }

  async read(input: Input<"read">) {
    const { path, startLine, endLine, readToken } = wshcmSchemas.files.read.parse(input);
    return this.reads.run([path], async () => {
      if (readToken !== undefined) this.reads.require(path, readToken);
      const data = await callManagedFile(this.evaluator, "ReadJson", path, { startLine, endLine }, readResponse);
      return { ...data, readToken: this.reads.record(path, data, readToken) };
    });
  }

  async write(input: Input<"write">) {
    const { path, content, mode, readToken } = wshcmSchemas.files.write.parse(input);
    return this.reads.run([path], async () => {
      const snapshot = mode === "overwrite" ? this.reads.require(path, readToken!, undefined, true) : undefined;
      return this.mutate("WriteJson", path, { content, mode, expectedSha256: snapshot?.sha256 }, writeResponse);
    });
  }

  async edit(input: Input<"edit">) {
    const { path, readToken, edits, dryRun, expectedSha256 } = wshcmSchemas.files.edit.parse(input);
    return this.reads.run([path], async () => {
      const snapshot = this.reads.require(path, readToken, expectedSha256);
      return this.mutate(
        "EditJson",
        path,
        { edits, dryRun, expectedSha256: snapshot.sha256, allowedRanges: snapshot.ranges },
        editResponse,
        dryRun,
      );
    });
  }

  // Caller holds the read queue. Even a lost mutation response invalidates this URL's grant.
  private async mutate<T>(method: FileMethod, path: string, options: object, response: z.ZodType<T>, dryRun = false): Promise<T> {
    try {
      return await callManagedFile(this.evaluator, method, path, options, response);
    } finally {
      if (!dryRun) this.reads.invalidate(path);
    }
  }

  async list(input: Input<"list">) {
    const { path } = wshcmSchemas.files.list.parse(input);
    return callManagedFile(this.evaluator, "ListJson", path, {}, listResponse);
  }

  async delete(input: Input<"delete">) {
    const { path } = wshcmSchemas.files.delete.parse(input);
    return this.reads.run([path], () => this.mutate("DeleteJson", path, {}, deleteResponse));
  }

  async mkdir(input: Input<"mkdir">) {
    const { path } = wshcmSchemas.files.mkdir.parse(input);
    return this.reads.run(null, () => callManagedFile(this.evaluator, "CreateDirectoryJson", path, {}, mkdirResponse));
  }

  async move(input: Input<"move">) {
    const { source, destination } = wshcmSchemas.files.move.parse(input);
    return this.reads.run([source, destination], async () => {
      try {
        return await callManagedFile(this.evaluator, "MoveJson", source, { destination }, moveResponse);
      } finally {
        this.reads.invalidate(source);
        this.reads.invalidate(destination);
      }
    });
  }

  async info(input: Input<"info">) {
    const { path } = wshcmSchemas.files.info.parse(input);
    return callManagedFile(this.evaluator, "InfoJson", path, {}, infoResponse);
  }

  async search(input: Input<"search">) {
    const { path, ...request } = wshcmSchemas.files.search.parse(input);
    const result = await callManagedFile(this.evaluator, "FindJson", path, request, searchResponse);
    if (Buffer.byteLength(JSON.stringify({ root: path, ...result }), "utf8") > 262144) {
      // Account for the URL envelope in the final UTF-8 output budget.
      const matches: typeof result.matches = [];
      let bytes = Buffer.byteLength(JSON.stringify({ root: path, ...result, matches, limitReason: "output" }), "utf8");
      for (const match of result.matches) {
        const size = Buffer.byteLength(JSON.stringify(match), "utf8") + (matches.length ? 1 : 0);
        if (bytes + size > 262144) break;
        matches.push(match);
        bytes += size;
      }
      return { root: path, ...result, matches, limitReason: "output" as const };
    }
    return { root: path, ...result };
  }
}
