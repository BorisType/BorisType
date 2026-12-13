import { createHash } from "node:crypto";
import { kestrelManifestSha256 } from "./kestrel-pin.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { WshcmClient } from "../../client.js";
import type { WshcmRequestOptions } from "../../types.js";
import { buildScript } from "../load.js";
import { loadBundle, matchesArtifact } from "./bundle.js";
import { compareVersions } from "./contracts.js";
import { parseCarrier, verifyBootstrap } from "./runtime.js";

const resources = new URL("../../../resources/", import.meta.url);
const releaseDirectory = new URL("kestrel/", resources);
const mvid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const version = z.string().regex(/^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}$/);
const schema = z.strictObject({
  version,
  buildId: mvid,
  files: z
    .array(z.strictObject({ path: z.string(), bytes: z.number().int().min(1).max(2097152), sha256: z.string().regex(/^[a-f0-9]{64}$/) }))
    .max(32),
});
const receipt = z.strictObject({
  status: z.enum(["active", "busy", "restart_required"]),
  installedVersion: version,
  installedBuildId: mvid,
  changed: z.boolean(),
});

const admission = `var btInstallUser = tools.get_cur_user();
if (btInstallUser == undefined || btInstallUser == null || btInstallUser.Name != 'collaborator' ||
    !btInstallUser.access.is_arm_admin.Value || btInstallUser.access.access_role.Value != 'admin')
    throw 'CLI installation requires an authenticated full administrator';`;

async function loadManifest() {
  const data = await readFile(new URL("manifest.json", releaseDirectory));
  if (createHash("sha256").update(data).digest("hex") !== kestrelManifestSha256)
    throw new Error("Unrecognized bundled Kestrel release manifest");
  const manifest = schema.parse(JSON.parse(data.toString("utf8")));
  const names = [
    "package.json",
    "spxml/component.xml",
    "spxml/component.js",
    "release/BorisType.CliLoader.V1.dll",
    "release/BorisType.CliTransport.V" + manifest.version + ".dll",
    ...[
      "access.bs",
      "read-form.bs",
      "object-types.bs",
      "object-data-types.bs",
      "custom-field-definitions.bs",
      "run-agent.bs",
      "package-operation.bs",
      "objects.bs",
      "xquery.bs",
    ].map((name) => "release/spxml/" + name),
  ];
  if (
    manifest.files.length !== names.length ||
    manifest.files.some(({ path }) => !names.includes(path)) ||
    new Set(manifest.files.map((f) => f.path)).size !== names.length
  )
    throw new Error("Unexpected files in bundled Kestrel release");
  return manifest;
}

/** The release provided by the installed npm package. */
export async function getBundledKestrelIdentity() {
  const { version, buildId } = await loadManifest();
  return { version, buildId };
}

/** Publish only this npm package's fixed transport; the caller confirms activation over HTTP. */
export async function provisionKestrelComponent(soap: WshcmClient, options: WshcmRequestOptions = {}) {
  await soap.initialize(options);
  const evaluator = soap.createEvaluator();
  let preparedVersion: string | undefined;
  try {
    await evaluator.initialize(options);
    if ((await evaluator.eval(admission + "\nreturn true;", options)) !== true)
      throw new Error("CLI installation requires an authenticated full administrator");
    const manifest = await loadManifest();
    const payload: Record<string, string> = {};
    for (const file of manifest.files) {
      const bytes = await readFile(new URL(file.path, releaseDirectory));
      if (!matchesArtifact(bytes, file)) throw new Error("Kestrel release hash mismatch: " + file.path);
      payload[file.path] = bytes.toString("base64");
    }
    const runtime = await loadBundle(fileURLToPath(new URL("dotnet/", resources)));
    const admin = { eval: (script: string) => evaluator.eval(admission + "\n" + script, options) };
    await verifyBootstrap(admin, ".boristype-runtime", runtime.manifest.bootstrap, runtime.bootstrapPayload, null);
    const script = buildScript(await readFile(new URL("kestrel-stage.bs", resources), "utf8"), {
      helper: runtime.manifest.bootstrap.id,
      manifest: JSON.stringify(manifest),
      payload: JSON.stringify(payload),
    });
    const status = receipt.parse(parseCarrier(await admin.eval(script), 4096));
    const difference = compareVersions(status.installedVersion, manifest.version);
    if (difference < 0 || (difference === 0 && status.installedBuildId !== manifest.buildId))
      throw new Error("HCM did not confirm the bundled Kestrel release");
    preparedVersion = status.installedVersion;
    return status;
  } finally {
    if (!(await evaluator.close(options)) && preparedVersion)
      throw new Error("Kestrel " + preparedVersion + " is installed. Cleanup of the temporary HCM installer session was not confirmed.");
  }
}
