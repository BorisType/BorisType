import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buildScript } from "../load.js";
import type { WshcmEvaluator } from "../types.js";
import { loadBundle, matchesArtifact } from "./bundle.js";
const bootstrapTemplate = readFileSync(new URL("../../../resources/runtime-bootstrap.bs", import.meta.url), "utf8");
const bootstrapResponse = z.strictObject({ schemaVersion: z.literal(1), files: z.record(z.string(), z.string()) });

export function parseCarrier(wire: unknown, maxBytes: number): unknown {
  if (typeof wire !== "string" || Buffer.byteLength(wire, "utf8") > maxBytes * 6 + 2) throw new Error("Invalid runtime response carrier");
  const text: unknown = JSON.parse(wire);
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("Invalid runtime response size");
  return JSON.parse(text);
}

/** Verify the exact helper bytes on the server before resolving the managed assembly. */
export async function verifyBootstrap(
  evaluator: WshcmEvaluator,
  directory = fileURLToPath(new URL("../../../resources/dotnet/", import.meta.url)),
) {
  const { bootstrap, files } = await loadBundle(directory);
  const request = {
    installationName: ".boristype-runtime",
    id: bootstrap.id,
    uploadId: randomUUID(),
    files: bootstrap.files.map((file) => ({ path: file.path, base64: files[file.path] })),
  };
  let response;
  try {
    response = bootstrapResponse.parse(
      parseCarrier(await evaluator.eval(buildScript(bootstrapTemplate, { request: JSON.stringify(request) })), 12582912),
    );
  } catch (error) {
    throw new Error("Kestrel bootstrap upload failed", { cause: error });
  }
  if (Object.keys(response.files).length !== bootstrap.files.length) throw new Error("Unexpected Kestrel bootstrap files");
  for (const file of bootstrap.files) {
    const encoded = response.files[file.path];
    if (
      encoded === undefined ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded) ||
      !matchesArtifact(Buffer.from(encoded, "base64"), file)
    )
      throw new Error("Kestrel bootstrap readback does not match packaged bytes");
  }
  return bootstrap.id;
}
