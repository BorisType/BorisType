import { createHash, randomBytes } from "node:crypto";
import { kestrelTransportId, kestrelManifestSha256 } from "./kestrel-pin.js";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { InstallerSoap } from "../../installer-soap.js";
import type { WshcmRequestOptions } from "../../types.js";
import { buildScript } from "../load.js";
import { matchesArtifact } from "./bundle.js";
import { parseCarrier, verifyBootstrap } from "./runtime.js";

export const kestrelLibraries: readonly string[] = [
  "access.bs",
  "read-form.bs",
  "object-types.bs",
  "object-data-types.bs",
  "custom-field-definitions.bs",
  "run-agent.bs",
  "package-operation.bs",
  "objects.bs",
  "xquery.bs",
];

const resources = new URL("../../../resources/", import.meta.url);
const releaseDirectory = new URL("kestrel/", resources);
const mvid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const revision = z.number().int().positive().max(2147483647);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const transportKey = z.union([digest, z.string().regex(/^v[1-9][0-9]*$/)]);
export const transportStatus = z
  .strictObject({
    filesRoot: z.literal("x-local://"),
    transportId: z.literal(kestrelTransportId),
    buildId: mvid,
    // A newer loader can add diagnostics while it continues to serve this transport.
    runtime: z.object({
      registration: z.enum(["hot", "startup"]),
      restart: z.enum(["none", "recommended", "required"]),
      loader: z.object({ active: revision, installed: revision }),
      installed: z.array(transportKey),
      loaded: z.array(transportKey),
      disabled: z.array(transportKey),
    }),
  })
  .refine(
    ({ transportId, runtime }) =>
      runtime.installed.includes(transportId) &&
      runtime.loaded.includes(transportId) &&
      !runtime.disabled.includes(transportId) &&
      runtime.restart ===
        (runtime.loader.active !== runtime.loader.installed ? "required" : runtime.registration === "hot" ? "recommended" : "none"),
  );
export type TransportStatus = z.infer<typeof transportStatus>;
const schema = z.strictObject({
  transportId: z.literal(kestrelTransportId),
  loaderRevision: revision,
  loaderBuildId: mvid,
  buildId: mvid,
  files: z.array(z.strictObject({ path: z.string(), bytes: z.number().int().min(1).max(2097152), sha256: digest })).max(32),
});
const receipt = z.strictObject({
  status: z.enum(["active", "restart_required"]),
  installedTransportId: digest,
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
    "BorisType.CliLoader.V" + manifest.loaderRevision + ".dll",
    "release/BorisType.CliTransport." + manifest.transportId + ".dll",
    ...kestrelLibraries.map((name) => "release/spxml/" + name),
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
  const { transportId, buildId } = await loadManifest();
  return { transportId, buildId };
}

// Each uploaded entry point contains one fixed package action and accepts no code from callers.
// File existence is checked even if Datex has cached a compiled module after deletion.
async function runOnce(soap: InstallerSoap, action: string, options: WshcmRequestOptions) {
  const url = `x-local://wt/bt_install_${randomBytes(16).toString("hex")}.bs`;
  const source = `"META:ALLOW-CALL-FROM-CLIENT:1"
function run() {
  var btSelf = UrlToFilePath("${url}");
  var btAge = DateDiff(Date(), GetFileModDate(btSelf));
  DeleteFile(btSelf);
  if (btAge < 0 || btAge > 120) throw "Expired CLI installer";
  ${admission}
  ${action}
}

"META:ALLOW-CALL-FROM-CLIENT:1"
function drop_self() {
  var path = UrlToFilePath("${url}");
  if (FilePathExists(path)) DeleteFile(path);
  return true;
}`;
  try {
    const uploaded = await soap.callMethod("tools", "put_url_text_server", [url, source], options);
    // HCM 2025.2 returns a typed undefined. Never run a module after a negative or malformed acknowledgement.
    if (uploaded !== undefined && uploaded !== true) throw new Error("HCM rejected the Kestrel installer upload");
    return await soap.callMethod(url, "run", [], options);
  } catch (cause) {
    // Only cleanup may be repeated. Preserve the original error for live activation confirmation.
    await soap.callMethod(url, "drop_self", [], options).catch(() => undefined);
    throw cause;
  }
}

/** Publish only this npm package's fixed transport; the caller confirms activation over HTTP. */
export async function stageKestrelComponent(soap: InstallerSoap, options: WshcmRequestOptions = {}) {
  await soap.initialize(options);
  const admin = { eval: (script: string) => runOnce(soap, script, options) };
  if ((await admin.eval("return true;")) !== true) throw new Error("CLI installation requires an authenticated full administrator");
  const manifest = await loadManifest();
  const payload: Record<string, string> = {};
  for (const file of manifest.files) {
    const bytes = await readFile(new URL(file.path, releaseDirectory));
    if (!matchesArtifact(bytes, file)) throw new Error("Kestrel release hash mismatch: " + file.path);
    payload[file.path] = bytes.toString("base64");
  }
  const helper = await verifyBootstrap(admin);
  const script = buildScript(await readFile(new URL("kestrel-stage.bs", resources), "utf8"), {
    helper,
    manifest: JSON.stringify(manifest),
    payload: JSON.stringify(payload),
  });
  const status = receipt.parse(parseCarrier(await admin.eval(script), 4096));
  if (status.installedTransportId !== manifest.transportId || status.installedBuildId !== manifest.buildId)
    throw new Error("HCM did not confirm the bundled Kestrel release");
  return status;
}
