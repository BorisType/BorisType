// Run during component packaging, before copying the package to the node.
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { positionals } = parseArgs({ allowPositionals: true });
if (positionals.length !== 2) throw new Error("Usage: node prepare-script.mjs <source.bs> <component-package-directory>");
const [source, destination] = positionals;
const bytes = await readFile(source);
const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
if (bytes.length > 65536 || !body.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(body))
  throw new Error("Expected a non-empty UTF-8 BorisScript program of at most 64 KiB");
const digest = createHash("sha256").update(bytes).digest("hex");
const resources = new URL("../../../../ws-client/resources/", import.meta.url);
const template = await readFile(new URL("execute.bs", resources), "utf8");
const parts = {
  projectionSource: await readFile(new URL("value-projection.bs", resources), "utf8"),
  declareSource: "_btValueJsonScalars = true;",
  scriptBody: body,
};
const compiled = template.replace(/\$\{(projectionSource|declareSource|scriptBody)\}/g, (_, key) => parts[key]);
const dir = join(destination, "spxml", "commands");
await mkdir(dir, { recursive: true });
await writeFile(
  join(dir, digest + ".bs"),
  "function BtCliExecute() { return EncodeJson(BtCliResult()); }\nfunction BtCliResult() {\n" + compiled + "\n}\n",
);
console.log(digest);
