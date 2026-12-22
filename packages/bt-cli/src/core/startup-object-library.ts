import { readFileSync } from "node:fs";
import * as path from "node:path";
import { wshcmSchemas } from "@boristype/ws-client";

export const componentStartupInitMethod = "BtInitWithStartupObjects";
export const componentStartupActivePath = "bt-startup-objects/active.txt";
export const startupObjectApiName = "module:bt-startup-objects";
export const startupObjectInitUrl = "x-local://wt/bt-startup-objects/init.xml";

export function startupObjectIdentity(filename: string): { objectType: string; id: string } {
  const objectType = path.basename(path.dirname(path.resolve(filename)));
  const id = path.basename(filename, ".xml");
  if (
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(objectType) ||
    !filename.endsWith(".xml") ||
    !wshcmSchemas.objects.get.shape.id.safeParse(id).success
  ) {
    throw new Error("Expected <objectType>/<positive uint64 decimal ID>.xml: " + filename);
  }
  return { objectType, id };
}

/** Both entry points keep the same method for previously loaded component initializers. */
export function startupObjectLibrary(includeFields = false): string {
  const resources = path.resolve(__dirname, "../../resources");
  return [
    require.resolve("@boristype/ws-client/resources/object-open.bs"),
    require.resolve("@boristype/ws-client/resources/object-patch.bs"),
    path.join(resources, "startup-xml.bs"),
    path.join(resources, "startup-objects.bs"),
    ...(includeFields
      ? [
          require.resolve("@boristype/ws-client/resources/kestrel/release/spxml/custom-field-definitions.bs"),
          path.join(resources, "startup-custom-fields.bs"),
        ]
      : [path.join(resources, "startup-entry.bs")]),
  ]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}
