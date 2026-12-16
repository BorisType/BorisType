import { cacheSchemas } from "./cache.js";
import { resourceInput } from "./resources.js";
import { diffInput } from "./object-diff.js";
import { pageEditInput } from "./page-edit.js";
import { referenceInput, usageInput } from "./object-links.js";
import { logSchemas } from "./logs.js";
import { packageSchemas } from "./packages/schemas.js";
import { z } from "zod";
import { fileUrl, fileText } from "./file-contract.js";
import { searchInput } from "./search-contract.js";
import { objectXmlBytes } from "./object-xml.js";
import { objectIdSchema as objectId } from "./object-id.js";
import { objectDataTypesInputSchema, objectTypesInputSchema } from "./object-types.js";
import { runAgentInputSchema } from "./run-agent.js";
import { customFieldSchemas } from "./custom-fields.js";

const readToken = z.string().min(1).max(128);
const expectedSha256 = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/)
  .optional();
const readText = z
  .strictObject({
    path: fileUrl,
    startLine: z.number().int().min(1).max(1048577).optional(),
    endLine: z.number().int().min(1).max(1048577).optional(),
  })
  .refine((input) => input.endLine === undefined || input.endLine >= (input.startLine ?? 1));
const writeFields = {
  path: fileUrl,
  content: fileText.describe("Exact text to write; UTF-8 BOM is added"),
  mode: z.enum(["create", "overwrite"]).default("create"),
};
const editFields = {
  path: fileUrl,
  edits: z.array(z.strictObject({ oldText: fileText.refine((text) => text.length > 0), newText: fileText })).max(100),
  dryRun: z.boolean().optional().default(false),
};
const read = readText.safeExtend({ readToken: readToken.optional() });
const write = z
  .strictObject({ ...writeFields, readToken: readToken.optional() })
  .refine((input) => (input.mode === "overwrite" ? input.readToken !== undefined : input.readToken === undefined));
const edit = z.strictObject({
  ...editFields,
  readToken,
  expectedSha256: expectedSha256.describe("Optional extra check against the read token's byte hash; never replaces readToken"),
});

/** Stateless text file operations for direct SDK and CLI callers. */
export const fileTextSchemas = {
  read: readText,
  write: z
    .strictObject({ ...writeFields, expectedSha256 })
    .refine((input) => input.mode === "overwrite" || input.expectedSha256 === undefined, "expectedSha256 requires overwrite mode"),
  edit: z.strictObject({ ...editFields, expectedSha256 }),
} as const;

const list = z.strictObject({ path: fileUrl });
const deleteInput = z.strictObject({ path: fileUrl });
const mkdir = z.strictObject({ path: fileUrl });
const move = z.strictObject({ source: fileUrl, destination: fileUrl });
const info = z.strictObject({ path: fileUrl });
const formUrl = z
  .string()
  .max(2048)
  .regex(/^x-(?:local|app):\/\/[A-Za-z0-9._~!$&()+,@%/-]+\.xmd$/)
  .describe("Full local platform XMD URL; no open options or alternate database");
const boundedXml = z
  .string()
  .max(objectXmlBytes)
  .refine((xml) => xml.isWellFormed() && Buffer.byteLength(xml, "utf8") <= objectXmlBytes);
const byId = {
  id: objectId,
  ifMatch: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .toLowerCase()
    .optional(),
};

/** Stateless object operations for direct SDK and CLI callers. */
export const objectByIdSchemas = {
  get: z.strictObject({ id: objectId }),
  patch: z.strictObject({ ...byId, xml: boundedXml, dryRun: z.boolean().default(false) }),
  replace: z.strictObject({ ...byId, xml: boundedXml }),
  trash: z.strictObject(byId),
} as const;

const filePath = z.string().min(1).max(4096);
const outputFields = {
  outputMode: z.enum(["inline", "file"]).optional().describe("Return XML text or a new .xml file. File input defaults to file output."),
  outputPath: filePath.optional().describe("New .xml file inside the project or shared/objects. Implies file output."),
};
const xmlSource = {
  xml: boundedXml.optional(),
  inputPath: filePath.optional().describe("UTF-8 .xml file on the MCP host. Relative paths require one project root."),
};
function validOutput(input: { outputMode?: string; outputPath?: string }) {
  return input.outputMode !== "inline" || input.outputPath === undefined;
}
function validSource(input: { xml?: string; inputPath?: string }) {
  return (input.xml === undefined) !== (input.inputPath === undefined);
}
const outputMessage = "outputPath requires file output";
const sourceMessage = "Provide exactly one of xml or inputPath";
const patchInput = z
  .strictObject({ id: objectId, readToken: z.uuid(), ...xmlSource, ...outputFields, dryRun: z.boolean().default(false) })
  .refine(validSource, sourceMessage)
  .refine(validOutput, outputMessage);
const saveInput = z
  .strictObject({
    mode: z.enum(["create", "replace"]),
    formUrl: formUrl.optional(),
    id: objectId.optional(),
    readToken: z.uuid().optional(),
    ...xmlSource,
    ...outputFields,
  })
  .refine(validSource, sourceMessage)
  .refine(validOutput, outputMessage)
  .superRefine((input, context) => {
    if (
      input.mode === "create"
        ? input.formUrl === undefined || input.id !== undefined || input.readToken !== undefined
        : input.id === undefined || input.readToken === undefined || input.formUrl !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "create requires formUrl and forbids id/readToken; replace requires id/readToken and forbids formUrl",
      });
    }
  });
const xquery = z.strictObject({
  query: z
    .string()
    .max(65536)
    .refine(
      (query) => query.trim().length > 0 && query.isWellFormed() && !query.includes("\0") && Buffer.byteLength(query, "utf8") <= 65536,
    )
    .describe("Query passed unchanged to server-side XQuery; the sql: prefix is supported. No read-only validation."),
  maxRows: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(100)
    .describe("Returned row limit, not a database workload limit; reads up to one extra row."),
});

/** Shared SDK and MCP input contracts; defaults are applied by every SDK operation. */
export const wshcmSchemas = {
  cache: cacheSchemas,
  inspectResource: resourceInput,
  logs: logSchemas,
  packages: packageSchemas,
  customFields: customFieldSchemas,
  pageTypes: {
    edit: pageEditInput,
    tree: z.strictObject({ id: objectId }),
    copy: z.strictObject({
      id: objectId,
      code: z
        .string()
        .min(1)
        .regex(/^[A-Za-z0-9_.-]+$/)
        .describe("New unique page type code"),
      name: z
        .string()
        .min(1)
        .refine(
          (name) => name.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(name),
          "Expected XML-compatible text",
        )
        .optional()
        .describe("New page name; defaults to the source name"),
    }),
  },
  files: { read, write, edit, list, delete: deleteInput, mkdir, move, info, search: searchInput },
  objects: {
    diff: diffInput,
    pull: z.strictObject({ id: objectId }),
    references: referenceInput,
    usages: usageInput,
    listTypes: objectTypesInputSchema,
    listDataTypes: objectDataTypesInputSchema,
    getForm: z.strictObject({ formUrl, ...outputFields }).refine(validOutput, outputMessage),
    get: z.strictObject({ id: objectId, ...outputFields }).refine(validOutput, outputMessage),
    copy: z.strictObject({ id: objectId }),
    save: saveInput,
    patch: patchInput,
    delete: z.strictObject({ id: objectId, readToken: z.uuid() }),
  },
  xquery,
  runAgent: runAgentInputSchema,
  execute: z.strictObject({
    code: z
      .string()
      .max(65536)
      .refine(
        (code) =>
          code.trim().length > 0 &&
          code.isWellFormed() &&
          !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(code) &&
          Buffer.byteLength(code, "utf8") <= 65536,
      )
      .describe(
        "Server BorisScript; use return for the result. XML documents and elements use the XQuery data projection. May modify data; no cancellation or rollback guarantee.",
      ),
  }),
  systemInfo: z.strictObject({
    includeReport: z
      .boolean()
      .default(false)
      .describe("Include the complete native system information report, without additional redaction. Defaults to summary only."),
  }),
  runtimeStatus: z.strictObject({}),
} as const;
