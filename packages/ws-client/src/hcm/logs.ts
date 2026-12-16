import { z } from "zod";
import { DownloadSource } from "../downloader.js";
import type { WshcmEvaluator } from "./types.js";

const windowBytes = 64 * 1024;
const nameSchema = z
  .string()
  .max(255)
  .regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.log$/iu);
export const logSchemas = {
  list: z.strictObject({ prefix: z.string().max(255).optional() }),
  read: z.strictObject({
    name: nameSchema.describe("Exact file name from wshcm_list_logs, never a path"),
    contains: z.string().min(1).max(512).optional().describe("Case-sensitive literal substring"),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: z.number().int().nonnegative().optional().describe("Byte offset from next. Omit for the tail, pass 0 for the beginning"),
  }),
};

export class WshcmLogs {
  private readonly source: DownloadSource;
  constructor(evaluator: WshcmEvaluator) {
    this.source = new DownloadSource({ evaluator, path: "x-local://Logs/" });
  }

  async list(input: z.input<typeof logSchemas.list> = {}) {
    const { prefix = "" } = logSchemas.list.parse(input);
    const directory = await this.source.info([]);
    if (directory.kind !== "directory") throw new Error("Expected the HCM Logs directory");
    const names = directory.names.filter((n) => n.startsWith(prefix) && nameSchema.safeParse(n).success).sort();
    return { names: names.slice(0, 500), truncated: names.length > 500 };
  }

  async read(input: z.input<typeof logSchemas.read>) {
    const { name, contains, limit, cursor } = logSchemas.read.parse(input);
    const entry = await this.source.info([name]);
    if (entry.kind !== "file") throw new Error("Expected a regular HCM log file");
    const { size } = entry;
    if (cursor !== undefined && cursor > size) throw new Error("Log was truncated. Start a new read without cursor.");
    const tail = cursor === undefined;
    const start = cursor ?? Math.max(0, size - windowBytes);
    const end = Math.min(start + windowBytes, size);
    const bytes = end > start ? await this.source.readChunk([name], start, end) : Buffer.alloc(0);
    const lines: string[] = [];
    let offset = 0;
    // The suffix may begin in the middle of a line or a UTF-8 sequence.
    if (tail && start > 0) offset = bytes.indexOf(10) + 1;
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    while (offset < bytes.length) {
      const lf = bytes.indexOf(10, offset);
      // Leave a split line for the next page if we can advance.
      if (lf < 0 && end < size && offset > 0) break;
      let line = decoder.decode(bytes.subarray(offset, lf < 0 ? bytes.length : lf)).replace(/\r$/, "");
      if (start + offset === 0) line = line.replace(/^\uFEFF/, "");
      offset = lf < 0 ? bytes.length : lf + 1;
      if (contains !== undefined && !line.includes(contains)) continue;
      lines.push(line);
      if (!tail && lines.length === limit) break;
    }
    const next = start + offset;
    return { name, size, start, next, more: next < size, omitted: tail && (start > 0 || lines.length > limit), lines: lines.slice(-limit) };
  }
}
