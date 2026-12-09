import { isUtf8 } from "node:buffer";
import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { componentStartupActivePath, componentStartupInitMethod } from "../startup-object-library.js";
import { publishObjectRelease } from "./startup-objects.js";
import { writeIfChanged } from "./utils/write.js";
import type { PackageInfo } from "./types.js";

export function readNativeJs(file: string): string {
  const data = fs.readFileSync(file);
  if (!isUtf8(data)) throw new Error("Expected UTF-8 in component initializer: " + file);
  return data.toString("utf8");
}

/** Insert at the start of the native init body, preserving the component library's scope and its other methods. */
export function componentInitWithObjects(source: string, rootUrl: string): string {
  const tree = ts.createSourceFile("component.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  // The component handler can keep the previous library loaded after an upload.
  // Push calls this entry so a pre-migration init cannot report a successful import.
  if (tree.statements.some((s) => ts.isFunctionDeclaration(s) && s.name?.text === componentStartupInitMethod))
    throw new Error(`Component defines reserved startup method ${componentStartupInitMethod}: ${rootUrl}`);
  const pushEntry = `\nfunction ${componentStartupInitMethod}() { init(); }\n`;
  const init = tree.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === "init" && !!statement.body,
  );
  const pointer = JSON.stringify(rootUrl + "/" + componentStartupActivePath);
  const base = JSON.stringify(rootUrl + "/" + path.posix.dirname(componentStartupActivePath) + "/");
  // Pick a local that can't shadow anything in a supplied init.
  let release = "__btcObjectRelease";
  while (source.includes(release)) release += "_";
  const hook = `\n  if (LdsIsServer) {
    var ${release} = LoadFileData(UrlToFilePath(${pointer}));
    if (${release} != "") {
      ${release} = ${base} + ${release};
      OpenCodeLib(${release} + "/loader.js").BtLoadStartupObjects([${release} + "/objects"]);
    }
  }\n`;
  if (!init?.body) return source + "\nfunction init() {" + hook + "}\n" + pushEntry;
  let offset = init.body.getStart(tree) + 1;
  for (const statement of init.body.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    offset = statement.end;
  }
  return source.slice(0, offset) + hook + source.slice(offset) + pushEntry;
}

export function linkComponentObjects(target: string, objects: NonNullable<PackageInfo["componentObjects"]>) {
  const pointer = path.join(target, componentStartupActivePath);
  const dir = path.dirname(pointer);
  if (objects.files.size) {
    publishObjectRelease(dir, objects.files, objects.previous, path.basename(pointer), (hash) => hash);
  } else {
    // An overlay can leave the former release on the node. Retire it for the loaded init as well.
    writeIfChanged(pointer, "");
    if (objects.previous) fs.rmSync(path.join(dir, objects.previous), { recursive: true, force: true });
  }
}
