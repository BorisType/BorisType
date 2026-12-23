import * as fs from "node:fs";
import * as path from "node:path";
import { parseCustomFieldDeclaration } from "@boristype/ws-client";
import {
  startupLoaderPath,
  startupObjectApiName,
  startupObjectInitUrl,
  startupObjectIdentity,
  startupObjectLibrary,
} from "../startup-object-library.js";
import { xmlBuilder, xmlBuilderKeepEmpty, xmlParser } from "../utils/xml.js";
import { buildApiExt } from "./generators/api-ext.js";
import type { LinkingContext, PackageInfo, StartupFiles } from "./types.js";

const outputPath = "wt/bt-startup-objects";
const baseUrl = "x-local://" + outputPath;
const clearedMarker = "<!-- btc: removed startup objects -->";

function readIfPresent(filename: string): string {
  return fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(filename, "utf8") : "";
}

const loaderMarker = "// btc: startup objects\n";

function isGenerated(directory: string): boolean {
  return readIfPresent(path.join(directory, "loader.js")).startsWith(loaderMarker);
}

/** false records a retired registration for subsequent clean overlay builds. */
export function previousStartupRelease(dist: string): boolean | undefined {
  if (isGenerated(path.join(dist, outputPath))) return true;
  if (readIfPresent(path.join(dist, "source/api_ext.xml")).trimEnd().endsWith(clearedMarker)) return false;
  return undefined;
}

function declarationTypes(project: string, directory: "objects" | "custom-fields"): fs.Dirent<string>[] | undefined {
  const root = path.join(project, directory);
  const stat = directory === "objects" ? fs.statSync(root, { throwIfNoEntry: false }) : fs.lstatSync(root, { throwIfNoEntry: false });
  if (directory === "custom-fields" && stat && !stat.isDirectory())
    throw new Error("Expected a custom-fields directory without links: " + root);
  if (stat?.isDirectory()) return fs.readdirSync(root, { withFileTypes: true });
  return undefined;
}

function explicitlyEmpty(project: string): boolean {
  return (["objects", "custom-fields"] as const).some((directory) =>
    declarationTypes(project, directory)?.every((entry) => entry.isFile() && entry.name === ".gitkeep"),
  );
}

export function isObjectsOnlyProject(project: string): boolean {
  return (
    explicitlyEmpty(project) ||
    !!declarationTypes(project, "objects")?.some((type) => type.isDirectory()) ||
    !!declarationTypes(project, "custom-fields") ||
    previousStartupRelease(path.join(project, "dist")) !== undefined
  );
}

function collectObjectFiles(project: string, files: StartupFiles, ids: Map<string, string>) {
  for (const type of declarationTypes(project, "objects") ?? []) {
    if (!type.isDirectory()) continue;
    const typePath = path.join(project, "objects", type.name);
    for (const file of fs.readdirSync(typePath, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".xml")) continue;
      const filename = path.join(typePath, file.name);
      const { objectType, id } = startupObjectIdentity(filename);
      if (ids.has(id)) throw new Error(`Duplicate startup object ID ${id}: ${ids.get(id)} and ${filename}`);
      ids.set(id, filename);
      files.set("objects/" + objectType + "/" + file.name, filename);
    }
  }
}

function collectCustomFields(project: string, files: StartupFiles, scopes: Map<string, string>, size: number) {
  for (const type of declarationTypes(project, "custom-fields") ?? []) {
    const dir = path.join(project, "custom-fields", type.name);
    if (type.isFile() && type.name === ".gitkeep") continue;
    if (!type.isDirectory()) throw new Error("Expected a custom field owner directory: " + dir);
    for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
      const filename = path.join(dir, file.name);
      if (file.isFile() && file.name === ".gitkeep") continue;
      if (!file.isFile() || !file.name.endsWith(".xml")) throw new Error("Expected a custom field XML file: " + filename);
      const key = type.name + "/" + file.name;
      if (scopes.has(key)) throw new Error(`Duplicate custom field scope ${key}: ${scopes.get(key)} and ${filename}`);
      scopes.set(key, filename);
      try {
        if (fs.statSync(filename).size > 262144) throw new Error("Custom field XML exceeds 256 KiB");
        const bytes = fs.readFileSync(filename);
        const plan = parseCustomFieldDeclaration(filename, new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        size += Buffer.byteLength(JSON.stringify(plan)) + (size > 2 ? 1 : 0);
        if (size > 2097152) throw new Error("Custom field startup plan exceeds 2 MiB");
        files.set("custom-fields/" + key, bytes);
      } catch (error) {
        throw new Error(`Invalid custom field declaration ${filename}: ${error}`, { cause: error });
      }
    }
  }
  return size;
}

/** Assign each declaration to its installer before copying any output. */
export function planStartupObjects(ctx: LinkingContext, packages: PackageInfo[], clean = false) {
  const global: StartupFiles = new Map();
  const owners = new Map<string, StartupFiles>();
  for (const pkg of packages) {
    if (pkg.packageType === "component") owners.set(pkg.projectPath, new Map());
    else if (pkg.packageType === "standalone") owners.set(pkg.projectPath, global);
  }
  // A project's loose XML belongs to global startup. A component root omitted
  // from linking.packages is a different owner and must not leak into that set.
  const root = ctx.projectPath;
  if (!owners.has(root) && (declarationTypes(root, "objects") || declarationTypes(root, "custom-fields"))) {
    const manifest = readIfPresent(path.join(root, "package.json"));
    if (!manifest || JSON.parse(manifest)?.["ws:package"] !== "component") owners.set(root, global);
  }
  if (!ctx.devMode) {
    const ids = new Map<string, string>();
    const scopes = new Map<string, string>();
    const fieldSizes = new Map<StartupFiles, number>();
    for (const [dir, files] of owners) {
      collectObjectFiles(dir, files, ids);
      fieldSizes.set(files, collectCustomFields(dir, files, scopes, fieldSizes.get(files) ?? 2));
    }
  }
  // A partial dev relink only regenerates the application entry for the last full release.
  for (const pkg of packages) {
    if (pkg.packageType !== "component") continue;
    const files = owners.get(pkg.projectPath)!;
    const directory = path.dirname(path.join(ctx.distPath, pkg.targetPath, startupLoaderPath));
    const previous = isGenerated(directory);
    if (!files.size && !previous && (ctx.devMode || !explicitlyEmpty(pkg.projectPath))) continue;
    if (!clean && fs.existsSync(directory) && !previous) throw new Error("Startup objects output already exists: " + directory);
    pkg.componentObjects = { files, enabled: ctx.devMode ? previous : files.size > 0 };
  }
  return { files: global, explicitlyEmpty: owners.get(root) === global && explicitlyEmpty(root) };
}

function inside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel);
}

function sourceForOutput(source: string, target: string, file: string): string | undefined {
  if (!inside(target, file)) return undefined;
  const candidate = path.join(source, path.relative(target, file));
  return fs.existsSync(candidate) ? candidate : undefined;
}

export type PackageOutput = { info: PackageInfo | null; source: string; target: string };

/** Validate all writers to managed paths and resolve the registry template before modifying dist. */
export function prepareStartupRegistry(
  ctx: LinkingContext,
  outputs: PackageOutput[],
  global: ReturnType<typeof planStartupObjects>,
  previous: boolean | undefined,
  clean?: boolean,
): string | undefined {
  const owners = outputs.flatMap(({ info }) => (info?.componentObjects ? [info] : []));
  const hasStartup = owners.length || global.files.size || global.explicitlyEmpty || previous !== undefined;
  if (!hasStartup) return;

  const reserved = path.join(ctx.distPath, outputPath);
  let template: string | undefined;
  for (const { info, source, target: relativeTarget } of outputs) {
    const target = path.join(ctx.distPath, relativeTarget);
    if (global.files.size || (previous && !clean)) checkStartupTarget(source, target, reserved);
    for (const owner of owners) {
      const ownerPath = path.join(ctx.distPath, owner.targetPath);
      if (info && info !== owner && target === ownerPath) throw new Error("Duplicate component destination: " + owner.targetPath);
      checkStartupTarget(source, target, path.dirname(path.join(ownerPath, startupLoaderPath)));
      if (info !== owner) {
        for (const name of [owner.wsName, "component"]) {
          for (const ext of [".js", ".xml"]) {
            const filename = path.join(ownerPath, "spxml", name + ext);
            if (sourceForOutput(source, target, filename))
              throw new Error(`Conflicting component SPXML at ${filename}. Include its initializer in the component source directory.`);
          }
        }
      }
    }
    if (!ctx.devMode) {
      const file = sourceForOutput(source, target, path.join(ctx.distPath, "source/api_ext.xml"));
      if (file) template = fs.readFileSync(file, "utf8");
    }
  }
  // A mapped registry is installed on every clean build. Fix its source before retiring its local init.
  if (previous && !global.files.size && owners.length && template && removeStartupRegistration(template) !== undefined)
    throw new Error(`Remove the former ${startupObjectApiName} entry from the mapped source/api_ext.xml before migrating this release.`);
  return template;
}

function checkStartupTarget(source: string, target: string, reserved: string): void {
  if (inside(reserved, target) || sourceForOutput(source, target, reserved))
    throw new Error("Startup objects output collision: " + target + " overlaps " + reserved);
}

/** Return the registry without the former managed entry, or an empty string when only that entry existed. */
function removeStartupRegistration(raw: string, previouslyCleared = false): string | undefined {
  if (!raw) return;
  const doc = xmlParser.parse(raw);
  const apis = doc.api_ext?.apis;
  const entries = [apis?.api ?? []].flat();
  const keep = entries.filter((api) => {
    const libs = [api.libs?.lib ?? []].flat();
    return !(api.name === startupObjectApiName && libs.length === 1 && libs[0].path === startupObjectInitUrl);
  });
  if (keep.length === entries.length && !(previouslyCleared && raw.trimEnd().endsWith(clearedMarker))) return;
  if (apis && typeof apis === "object") {
    if (keep.length) apis.api = keep;
    else delete apis.api;
  }
  const hasContent = Object.keys(doc.api_ext ?? {}).some((name) => name !== "apis") || Object.keys(apis ?? {}).length > 0;
  return hasContent ? xmlBuilderKeepEmpty.build(doc) : "";
}

/** Returns the deployment registry when installing or retiring an object release. */
export function linkStartupObjects(
  ctx: LinkingContext,
  template: string | undefined,
  previous: boolean | undefined,
  global: ReturnType<typeof planStartupObjects>,
): string | undefined {
  const { files } = global;
  if (files.size === 0 && previous === undefined && !global.explicitlyEmpty) return undefined;

  const reserved = path.join(ctx.distPath, outputPath);
  if (files.size === 0) {
    if (previous && isGenerated(reserved)) fs.rmSync(reserved, { recursive: true, force: true });
    // An overlay upload needs a replacement registry even when this was its only entry.
    if (template && !ctx.apiExtEntries.length) return undefined; // The project supplied a complete replacement.
    if (!template && !ctx.apiExtEntries.length && !global.explicitlyEmpty && ctx.linkedPackages.some(({ info }) => info.componentObjects)) {
      const filename = path.join(ctx.distPath, "source/api_ext.xml");
      const retired = removeStartupRegistration(readIfPresent(filename), previous === false);
      if (retired === "") fs.rmSync(filename);
      return retired || undefined;
    }
    const registry = buildApiExt(ctx.apiExtEntries, template);
    return ctx.apiExtEntries.length || template ? registry : registry + "\n" + clearedMarker + "\n";
  }

  const registry = buildApiExt(ctx.apiExtEntries, template, { name: startupObjectApiName, libs: [startupObjectInitUrl] });
  const init = xmlBuilder.build({
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    "SPXML-INLINE-FORM": {
      OnInit: {
        "@_PROPERTY": "1",
        "@_EXPR": `if (LdsIsServer) { OpenCodeLib('${baseUrl}/loader.js').BtLoadStartupObjects(['${baseUrl}/objects'], '${baseUrl}/custom-fields'); }`,
      },
    },
  });
  publishStartupFiles(reserved, files, init);
  return registry;
}

/** Replace only the CLI-owned local output. Upload overlays do not remove old remote XML. */
export function publishStartupFiles(reserved: string, files: StartupFiles, init?: string) {
  const parent = path.dirname(reserved);
  fs.mkdirSync(parent, { recursive: true });
  const previous = fs.existsSync(reserved);
  if (previous && !isGenerated(reserved)) throw new Error("Startup objects output already exists: " + reserved);
  if (!files.size) {
    if (previous) fs.rmSync(reserved, { recursive: true });
    return;
  }
  const stage = fs.mkdtempSync(path.join(parent, ".btc-startup-"));
  const next = path.join(stage, "next");
  const backup = path.join(stage, "previous");
  try {
    for (const [name, source] of files) {
      const dest = path.join(next, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (typeof source === "string") fs.copyFileSync(source, dest);
      else fs.writeFileSync(dest, source);
    }
    fs.writeFileSync(path.join(next, "loader.js"), loaderMarker + startupObjectLibrary());
    if (init) fs.writeFileSync(path.join(next, "init.xml"), init);
    if (previous) fs.renameSync(reserved, backup);
    try {
      fs.renameSync(next, reserved);
    } catch (error) {
      if (previous) fs.renameSync(backup, reserved);
      throw error;
    }
  } finally {
    if (fs.existsSync(reserved) || !fs.existsSync(backup)) fs.rmSync(stage, { recursive: true, force: true });
  }
}
