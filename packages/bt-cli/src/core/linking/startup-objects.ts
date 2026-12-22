import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseCustomFieldDeclaration, type CustomFieldDeclaration } from "@boristype/ws-client";
import {
  componentStartupActivePath,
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

/** An empty string records a retired release for subsequent clean overlay builds. */
export function previousStartupRelease(dist: string): string | undefined {
  const init = readIfPresent(path.join(dist, outputPath, "init.xml"));
  const active = init.match(/<!-- btc: startup objects ([0-9a-f]{64}) -->\s*$/)?.[1];
  if (active) return active;
  if (readIfPresent(path.join(dist, "source/api_ext.xml")).trimEnd().endsWith(clearedMarker)) return "";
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
      files.set(objectType + "/" + file.name, filename);
    }
  }
}

function collectCustomFields(project: string, plans: CustomFieldDeclaration[], scopes: Map<string, string>) {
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
        plans.push(parseCustomFieldDeclaration(filename, new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(filename))));
      } catch (error) {
        throw new Error(`Invalid custom field declaration ${filename}: ${error}`, { cause: error });
      }
    }
  }
}

/** Assign each declaration to its installer before copying any output. */
export function planStartupObjects(ctx: LinkingContext, packages: PackageInfo[]) {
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
    const releases = new Map<StartupFiles, CustomFieldDeclaration[]>();
    for (const [dir, files] of owners) {
      collectObjectFiles(dir, files, ids);
      const plans = releases.get(files) ?? [];
      collectCustomFields(dir, plans, scopes);
      releases.set(files, plans);
    }
    for (const [files, plans] of releases) {
      if (!plans.length) continue;
      plans.sort((a, b) => {
        const left = a.scope.objectType + "/" + (a.scope.templateId ?? "common");
        const right = b.scope.objectType + "/" + (b.scope.templateId ?? "common");
        return left < right ? -1 : left > right ? 1 : 0;
      });
      const data = Buffer.from(JSON.stringify(plans));
      if (data.length > 2097152) throw new Error("Custom field startup plan exceeds 2 MiB");
      files.set("custom-fields.json", data);
    }
  }
  // A partial dev relink only regenerates the application entry for the last full release.
  for (const pkg of packages) {
    if (pkg.packageType !== "component") continue;
    const files = owners.get(pkg.projectPath)!;
    const pointer = path.join(ctx.distPath, pkg.targetPath, componentStartupActivePath);
    const directory = path.dirname(pointer);
    const previous = fs.existsSync(pointer) ? fs.readFileSync(pointer, "utf8") : undefined;
    if (!files.size && previous === undefined && (ctx.devMode || !explicitlyEmpty(pkg.projectPath))) continue;
    if (fs.existsSync(directory) && (previous === undefined || (previous !== "" && !/^[a-f0-9]{64}$/.test(previous))))
      throw new Error("Startup objects output already exists: " + directory);
    pkg.componentObjects = { files, previous };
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
  previous: string | undefined,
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
      checkStartupTarget(source, target, path.dirname(path.join(ownerPath, componentStartupActivePath)));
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
  previous: string | undefined,
  global: ReturnType<typeof planStartupObjects>,
): string | undefined {
  const { files } = global;
  if (files.size === 0 && previous === undefined && !global.explicitlyEmpty) return undefined;

  const reserved = path.join(ctx.distPath, outputPath);
  if (files.size === 0) {
    if (previous && previousStartupRelease(ctx.distPath) === previous) {
      fs.rmSync(path.join(reserved, previous), { recursive: true, force: true });
      fs.rmSync(path.join(reserved, "init.xml"));
      if (!fs.readdirSync(reserved).length) fs.rmdirSync(reserved);
    }
    // An overlay upload needs a replacement registry even when this was its only entry.
    if (template && !ctx.apiExtEntries.length) return undefined; // The project supplied a complete replacement.
    if (!template && !ctx.apiExtEntries.length && !global.explicitlyEmpty && ctx.linkedPackages.some(({ info }) => info.componentObjects)) {
      const filename = path.join(ctx.distPath, "source/api_ext.xml");
      const retired = removeStartupRegistration(readIfPresent(filename), previous === "");
      if (retired === "") fs.rmSync(filename);
      return retired || undefined;
    }
    const registry = buildApiExt(ctx.apiExtEntries, template);
    return ctx.apiExtEntries.length || template ? registry : registry + "\n" + clearedMarker + "\n";
  }

  if (fs.existsSync(reserved) && !previousStartupRelease(ctx.distPath)) {
    throw new Error("Startup objects output already exists: " + reserved);
  }
  const registry = buildApiExt(ctx.apiExtEntries, template, { name: startupObjectApiName, libs: [startupObjectInitUrl] });
  publishObjectRelease(reserved, files, previous, "init.xml", (release) => {
    const url = baseUrl + "/" + release;
    const init = xmlBuilder.build({
      "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
      "SPXML-INLINE-FORM": {
        OnInit: {
          "@_PROPERTY": "1",
          "@_EXPR": `if (LdsIsServer) { OpenCodeLib('${url}/loader.js').BtLoadStartupObjects(['${url}/objects']); }`,
        },
      },
    });
    return init + `\n<!-- btc: startup objects ${release} -->\n`;
  });
  return registry;
}

/** Publish immutable data first, then switch the owner's entry to that release. */
export function publishObjectRelease(
  reserved: string,
  files: StartupFiles,
  previous: string | undefined,
  entry: string,
  entryContent: (release: string) => string,
) {
  fs.mkdirSync(path.dirname(reserved), { recursive: true });
  const loader = startupObjectLibrary(files.has("custom-fields.json"));
  // Build outside the published directory. A reader or a retry sees a complete release.
  const staging = fs.mkdtempSync(path.join(path.dirname(reserved), ".btc-startup-"));
  try {
    const tree = path.join(staging, "release");
    const hash = createHash("sha256").update(loader);
    for (const name of [...files.keys()].sort()) {
      const source = files.get(name)!;
      const data = typeof source === "string" ? fs.readFileSync(source) : source;
      hash.update("\0" + name + "\0").update(createHash("sha256").update(data).digest());
      const dest = path.join(tree, "objects", name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    }
    fs.writeFileSync(path.join(tree, "loader.js"), loader);
    const release = hash.digest("hex");
    fs.renameSync(tree, path.join(staging, release));
    fs.writeFileSync(path.join(staging, entry), entryContent(release));
    if (!fs.existsSync(reserved)) {
      fs.renameSync(staging, reserved);
    } else {
      const dest = path.join(reserved, release);
      if (!fs.existsSync(dest)) fs.renameSync(path.join(staging, release), dest);
      fs.renameSync(path.join(staging, entry), path.join(reserved, entry));
      if (previous && previous !== release) fs.rmSync(path.join(reserved, previous), { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
