import { stripVTControlCharacters } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { DownloadSource } from "../downloader.js";
import type { WshcmEvaluator } from "./types.js";

const windowBytes = 64 * 1024;
const nameSchema = z
  .string()
  .max(255)
  .regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.log$/iu)
  .refine((n) => !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(n));
export const logSchemas = {
  list: z.strictObject({ prefix: z.string().max(255).optional() }),
  read: z.strictObject({
    name: nameSchema.describe("Exact file name from wshcm_list_logs, never a path"),
    contains: z.string().min(1).max(512).optional().describe("Case-sensitive literal substring"),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: z.number().int().nonnegative().optional().describe("Byte offset from next. Omit for the tail, pass 0 for the beginning"),
  }),
};

const credential =
  /\b(?:authorization|cookie|password|passwd|pwd|secret|client_secret|(?:access[_-]?|refresh[_-]?)?token|api[_-]?key)["']?\s*[:=]|\bbearer\s+\S/i;
const dated = /^(.+)_\d{4}-\d\d-\d\d\.log$/;
type LogRead = z.input<typeof logSchemas.read>;

function displayLine(text: string) {
  const clean = stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
  return credential.test(clean) ? "[redacted]" : clean;
}

export class WshcmLogs {
  private readonly source: DownloadSource;
  constructor(evaluator: WshcmEvaluator) {
    this.source = new DownloadSource({ evaluator, path: "x-local://Logs/" });
  }

  async list(input: z.input<typeof logSchemas.list> = {}) {
    const { prefix = "" } = logSchemas.list.parse(input);
    const names = await this.names(prefix);
    return { names: names.slice(0, 500), truncated: names.length > 500 };
  }

  private async names(prefix: string) {
    const directory = await this.source.info([]);
    if (directory.kind !== "directory") throw new Error("Expected the HCM Logs directory");
    return directory.names.filter((n) => n.startsWith(prefix) && nameSchema.safeParse(n).success).sort();
  }

  async read(input: LogRead) {
    const page = await this.page(logSchemas.read.parse(input));
    if (page.changed) throw new Error("Log was truncated. Start a new read without cursor.");
    return page.result;
  }

  /** Follow the same category on one node. Keep the overlap private to this iterator. */
  async *follow(input: LogRead, signal: AbortSignal) {
    const request = logSchemas.read.parse(input);
    const category = dated.exec(request.name)?.[1];
    let previous: Buffer | undefined;
    let rotation: "date" | "truncated" | "replaced" | undefined;
    while (!signal.aborted) {
      const { result, overlap, changed } = await this.page(request, previous, true);
      if (changed) {
        rotation = changed;
        request.cursor = 0;
        previous = undefined;
        continue;
      }
      if (!previous || request.cursor !== result.next) yield { ...result, rotation };
      if (signal.aborted) return;
      previous = Buffer.from(overlap);
      request.cursor = result.next;
      rotation = undefined;
      if (result.more) continue;
      if (category && result.next === result.size) {
        const next = (await this.names(category + "_")).find((n) => n > request.name && dated.exec(n)?.[1] === category);
        if (next) {
          request.name = next;
          request.cursor = 0;
          previous = undefined;
          rotation = "date";
          continue;
        }
      }
      try {
        await delay(1000, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
  }

  private async page({ name, contains, limit, cursor }: z.output<typeof logSchemas.read>, previous?: Buffer, follow = false) {
    const entry = await this.source.info([name]);
    if (entry.kind !== "file") throw new Error("Expected a regular HCM log file");
    const { size } = entry;
    const tail = cursor === undefined;
    const start = cursor ?? (size > windowBytes ? size - windowBytes + 1 : 0);
    if (start > size) return { changed: "truncated" as const };
    // Include the preceding newline or the previous poll's last bytes in the same bounded request.
    const from = !follow && start === size ? size : Math.max(0, start - (previous?.length || 1));
    const end = Math.min(from + windowBytes, size);
    const bytes = end > from ? await this.source.readChunk([name], from, end) : Buffer.alloc(0);
    let offset = start - from;
    if (previous?.length && !bytes.subarray(0, offset).equals(previous)) return { changed: "replaced" as const };
    let omitted = tail && start > 0;
    if (offset > 0 && bytes[offset - 1] !== 10 && offset < bytes.length) {
      const lf = bytes.indexOf(10, offset);
      offset = lf < 0 ? bytes.length : lf + 1;
      omitted = true;
    }
    const lines: string[] = [];
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let pending = false;
    while (offset < bytes.length) {
      const lf = bytes.indexOf(10, offset);
      if (lf < 0 && (end < size || follow)) {
        if (end === size && bytes.length < windowBytes) pending = true;
        else if (from + offset === start) {
          // One record exceeds a page. Skip it, including its continuation on later pages.
          offset = bytes.length;
          omitted = true;
        }
        break;
      }
      let line = decoder.decode(bytes.subarray(offset, lf < 0 ? bytes.length : lf)).replace(/\r$/, "");
      if (from + offset === 0) line = line.replace(/^\uFEFF/, "");
      offset = lf < 0 ? bytes.length : lf + 1;
      line = displayLine(line);
      if (contains !== undefined && !line.includes(contains)) continue;
      lines.push(line);
      if (!tail && lines.length === limit) break;
    }
    const next = from + offset;
    const result = {
      name,
      size,
      start,
      next,
      more: !pending && next < size,
      omitted: omitted || lines.length > limit,
      lines: lines.slice(-limit),
    };
    return { result, overlap: bytes.subarray(Math.max(0, offset - 32), offset) };
  }
}
