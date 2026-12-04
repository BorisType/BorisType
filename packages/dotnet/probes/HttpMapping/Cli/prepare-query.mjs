// Run while assembling the component deployment on the trusted build host.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [source, destination, extra] = process.argv.slice(2);
if (!source || !destination || extra !== undefined)
  throw new Error("Usage: node prepare-query.mjs <source.xq> <component-package-directory>");
// Match btc xquery's UTF-8/BOM handling. All other bytes, including line endings, are significant.
const query = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(source));
if (!query.trim() || query.includes("\0") || Buffer.byteLength(query) > 65536) throw new Error("Expected a nonblank query within 64 KiB");
const digest = createHash("sha256").update(query).digest("hex");
const directory = join(destination, "spxml", "queries");
await mkdir(directory, { recursive: true });
await writeFile(join(directory, digest + ".xq"), query);
console.log(digest);
