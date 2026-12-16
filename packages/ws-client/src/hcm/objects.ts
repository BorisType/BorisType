import { UnauthorizedError, WshcmDispatchError } from "../exceptions.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { TransferFiles, type TransferFile, type TransferLocation } from "./transfer-files.js";
import { LocalFileError } from "./local-file-access.js";
import { z } from "zod";
import type { WshcmEvaluator } from "./types.js";
import { buildScript } from "./load.js";
import { projectDeclaration, inspectObjectPatchXml, inspectObjectXml, objectRequestBytes, objectXmlBytes } from "./object-xml.js";
import { ObjectReadState, type ObjectSnapshot } from "./object-state.js";
import { compareDocuments } from "./object-diff.js";
import { editPage } from "./page-edit.js";
import { readPageTree, type PageTree } from "./page-tree.js";
import { objectLinks, walkReferences } from "./object-links.js";
import { objectByIdSchemas, wshcmSchemas } from "./schemas.js";
import { WshcmObjectDeleteError, WshcmObjectError } from "./object-error.js";
import { listObjectDataTypes, listObjectTypes, type ObjectDataTypesResult, type ObjectTypesResult } from "./object-types.js";
const revisionHelper = readFileSync(new URL("../../resources/object-revision.bs", import.meta.url), "utf8") + "\n";
const template =
  revisionHelper +
  readFileSync(new URL("../../resources/object-operation.bs", import.meta.url), "utf8") +
  "\nreturn EncodeJson(EncodeJson(BtObjectOperation(ParseJson('${request}'))));";
const pageCopyTemplate =
  readFileSync(new URL("../../resources/page-type-copy.bs", import.meta.url), "utf8") +
  "\nvar request = ParseJson('${request}');\nreturn EncodeJson(EncodeJson(BtCopyPageType(request.id, request.code, request.GetOptProperty('name', ''), false)));";
const patchHelper = readFileSync(new URL("../../resources/object-patch.bs", import.meta.url), "utf8");
const deleteTemplate =
  revisionHelper +
  readFileSync(new URL("../../resources/object-delete.bs", import.meta.url), "utf8") +
  "\nreturn EncodeJson(EncodeJson(BtDeleteObject(ParseJson('${request}'))));";
const { id: objectId } = wshcmSchemas.objects.get.shape;
const { formUrl } = wshcmSchemas.objects.getForm.shape;
const boundedXml = z
  .string()
  .max(objectXmlBytes)
  .refine((xml) => xml.isWellFormed() && Buffer.byteLength(xml, "utf8") <= objectXmlBytes);
const readResponse = z.strictObject({
  ok: z.literal(true),
  id: objectId,
  formUrl,
  root: z.string().min(1).max(256),
  xml: boundedXml,
  schemaXml: boundedXml,
});
const formResponse = z.strictObject({ ok: z.literal(true), formUrl, root: z.string().min(1).max(256), xml: boundedXml });
const saveResponse = z.strictObject({
  ok: z.literal(true),
  id: objectId,
  formUrl,
  root: z.string().min(1).max(256),
  xml: boundedXml,
  writeStatus: z.literal("saved"),
});
const copyResponse = saveResponse.pick({ ok: true, id: true, writeStatus: true });
const patchResponse = saveResponse.extend({ changed: z.boolean(), dryRun: z.boolean(), writeStatus: z.enum(["saved", "not_attempted"]) });
const patchAck = patchResponse.pick({ ok: true, id: true, writeStatus: true }).strip();
const failure = z.strictObject({
  ok: z.literal(false),
  id: z.string().max(20),
  phase: z.enum(["read", "validate", "load", "bind", "save", "readback"]),
  writeStatus: z.enum(["not_attempted", "unknown", "saved"]),
  // The carrier/envelope bounds diagnostics; truncate after parsing so a long
  // message cannot discard a valid identity/phase/save acknowledgement.
  error: z.strictObject({ code: z.string().max(100), message: z.string() }),
});
const deleteResponse = z.strictObject({ ok: z.literal(true), id: objectId, mode: z.literal("trash"), deleteStatus: z.literal("deleted") });
const deleteFailure = z.strictObject({
  ok: z.literal(false),
  id: objectId,
  phase: z.enum(["read", "validate", "delete"]),
  deleteStatus: z.enum(["not_attempted", "unknown"]),
  error: z.strictObject({ code: z.string().max(100), message: z.string() }),
});

function encodeRequest(request: Record<string, unknown>): string {
  const json = JSON.stringify(request);
  if (Buffer.byteLength(json, "utf8") > objectRequestBytes)
    throw new Error("InputLimit: XML and validation metadata exceed the 2 MiB request budget");
  return json;
}

/** Check both string carriers before parsing the native envelope. */
function decodeObjectResponse(wire: unknown): unknown {
  if (typeof wire !== "string" || Buffer.byteLength(wire, "utf8") > 4 * 1048576 * 6 + 2)
    throw new Error("Invalid platform object response carrier");
  const text: unknown = JSON.parse(wire);
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 4 * 1048576) throw new Error("Invalid platform object response size");
  return JSON.parse(text) as unknown;
}

function decodeDirectObject(json: string): unknown {
  if (Buffer.byteLength(json, "utf8") > 4 * 1048576) throw new Error("Invalid platform object response size");
  return JSON.parse(json) as unknown;
}

function snapshotFields({ formUrl, xml, schemaXml }: ObjectSnapshot) {
  return { formUrl, xml, schemaXml };
}

function byIdFields<T>(ifMatch: T) {
  return { byId: true as const, ...(ifMatch === undefined ? {} : { ifMatch }) };
}

function byIdXmlFields(inspected: ReturnType<typeof inspectObjectXml>, mode: "patch" | "replace", ifMatch?: string) {
  const hasAudit = inspected.nodes.some(({ path }) => path.length === 1 && path[0] === "doc_info");
  if (hasAudit && mode === "patch") throw new Error("doc_info is maintained by WebSoft");
  return {
    ...byIdFields(ifMatch),
    ...(inspected.formUrl === undefined ? {} : { formUrl: formUrl.parse(inspected.formUrl) }),
    ...(hasAudit ? { hasAudit } : {}),
  };
}

async function execute(evaluator: WshcmEvaluator, request: Record<string, unknown>): Promise<unknown> {
  let result: unknown;
  if (evaluator.directObjectRead && (request.operation === "get_form" || request.operation === "get_object")) {
    const json = await evaluator.directObjectRead(request.operation, request);
    result = decodeDirectObject(json);
  } else if (evaluator.directPlatformCall && (request.operation === "copy_object" || request.operation === "copy_page_type")) {
    const { operation, ...fields } = request;
    result = decodeDirectObject(
      await evaluator.directPlatformCall("objects/mutate", { mode: operation === "copy_object" ? "copy" : operation, ...fields }),
    );
  } else if (evaluator.directPlatformCall && (request.operation === "patch_object" || request.operation === "save_object")) {
    const { mode, formUrl, id, xml, dryRun, expected } = request;
    const payload = request.byId
      ? { ...byIdFields(request.ifMatch), mode, id, xml, ...(mode === "patch" ? { dryRun } : {}) }
      : { mode, formUrl, id, xml, dryRun, expected };
    result = decodeDirectObject(await evaluator.directPlatformCall("objects/mutate", payload));
  } else if (request.operation === "copy_page_type") {
    result = decodeObjectResponse(await evaluator.eval(buildScript(pageCopyTemplate, { request: JSON.stringify(request) })));
  } else {
    const operation = request.operation === "patch_object" ? patchHelper + "\n" + template : template;
    result = decodeObjectResponse(await evaluator.eval(buildScript(operation, { request: encodeRequest(request) })));
  }
  if (request.operation === "patch_object" || request.byId) {
    if (typeof result !== "object" || result === null || !("id" in result) || result.id !== request.id)
      throw new Error("Object response identity mismatch");
    if (request.dryRun && (!("writeStatus" in result) || result.writeStatus !== "not_attempted"))
      throw new Error("Inconsistent object patch preview response");
  }
  const failed = failure.safeParse(result);
  if (failed.success)
    throw new WshcmObjectError({ ...failed.data, error: { ...failed.data.error, message: failed.data.error.message.slice(0, 2000) } });
  return result;
}

type PageTypeCopyInput = z.input<typeof wshcmSchemas.pageTypes.copy>;
type CopyRequest = { operation: "copy_object"; id: string } | ({ operation: "copy_page_type" } & PageTypeCopyInput);

async function copyObject(evaluator: WshcmEvaluator, request: CopyRequest): Promise<{ id: string }> {
  try {
    const result = await execute(evaluator, request);
    const receipt = copyResponse.parse(result);
    if (receipt.id === request.id) throw new Error("Copy response returned the source object ID");
    return { id: receipt.id };
  } catch (error) {
    if (error instanceof WshcmObjectError) {
      const { id: candidateId, ...details } = error.details;
      if (!candidateId) throw new WshcmObjectError(details, { cause: error });
      if (candidateId !== request.id && objectId.safeParse(candidateId).success) throw error;
    }
    const notAttempted = error instanceof UnauthorizedError || (error instanceof WshcmDispatchError && !error.dispatched);
    throw new WshcmObjectError(
      {
        phase: "transport",
        writeStatus: notAttempted ? "not_attempted" : "unknown",
        error: { code: "TransportError", message: String(error).slice(0, 2000) },
      },
      { cause: error },
    );
  }
}

export class WshcmPageTypes {
  constructor(private readonly evaluator: WshcmEvaluator) {}

  async tree(input: z.input<typeof wshcmSchemas.pageTypes.tree>) {
    return readPageTree(this.evaluator, wshcmSchemas.pageTypes.tree.parse(input).id);
  }

  async edit(input: z.input<typeof wshcmSchemas.pageTypes.edit>, snapshot?: PageTree) {
    return editPage(this.evaluator, input, snapshot);
  }

  async copy(input: PageTypeCopyInput): Promise<{ id: string }> {
    return copyObject(this.evaluator, { operation: "copy_page_type", ...wshcmSchemas.pageTypes.copy.parse(input) });
  }
}

type Input<K extends keyof typeof wshcmSchemas.objects> = z.input<(typeof wshcmSchemas.objects)[K]>;

type ByIdInput<K extends keyof typeof objectByIdSchemas> = z.input<(typeof objectByIdSchemas)[K]>;

type XmlOptions = { outputMode?: "inline" | "file"; inputPath?: string; outputPath?: string };
type InlineXml = { xml: string };
type FileXml = { file: TransferFile };
type XmlOutput<I> = I extends { outputMode: "inline" }
  ? InlineXml
  : I extends { outputMode: "file" } | { outputPath: string } | { inputPath: string; outputMode?: "file" }
    ? FileXml
    : I extends { outputMode?: "inline"; outputPath?: undefined; inputPath?: undefined }
      ? InlineXml
      : Extract<keyof I, keyof XmlOptions> extends never
        ? InlineXml
        : InlineXml | FileXml;

/** Native XML operations; no evaluator initialization, disposal or managed file dependency. */
export class WshcmObjects {
  private readonly reads = new ObjectReadState();
  constructor(
    private readonly evaluator: WshcmEvaluator,
    private readonly files = new TransferFiles(),
  ) {}

  async references(input: Input<"references">) {
    return walkReferences(this.evaluator, wshcmSchemas.objects.references.parse(input));
  }

  async usages(input: Input<"usages">) {
    return objectLinks(this.evaluator, wshcmSchemas.objects.usages.parse(input));
  }

  private destination(input: XmlOptions) {
    if (input.outputMode === "file" || input.outputPath !== undefined || (input.inputPath !== undefined && input.outputMode !== "inline"))
      return this.files.destination("objects", input.outputPath);
    return undefined;
  }

  private async output<I, B extends InlineXml>(_input: I, body: B, destination?: TransferLocation) {
    const { xml, ...metadata } = body;
    let content: InlineXml | FileXml = { xml };
    if (destination) {
      try {
        content = { file: await this.files.publish(destination, { xml }) };
      } catch (cause) {
        throw new LocalFileError("ExportWriteError", "Could not publish XML: " + String(cause), { cause });
      }
    }
    return { ...metadata, ...(content as XmlOutput<I>) };
  }

  async getForm<I extends Input<"getForm">>(input: I) {
    const args = wshcmSchemas.objects.getForm.parse(input);
    const { formUrl } = args;
    return this.reads.run(async () => {
      try {
        const destination = await this.destination(args);
        const result = await execute(this.evaluator, { operation: "get_form", formUrl });
        const { ok: _, ...body } = formResponse.parse(result);
        return await this.output(input, body, destination);
      } catch (error) {
        if (error instanceof WshcmObjectError) throw error;
        throw new WshcmObjectError(
          {
            error: { code: error instanceof LocalFileError ? error.code : "ReadError", message: String(error).slice(0, 2000) },
            phase: "read",
            writeStatus: "not_attempted",
          },
          { cause: error },
        );
      }
    });
  }

  async get<I extends Input<"get">>(input: I) {
    const args = wshcmSchemas.objects.get.parse(input);
    return this.reads.run(async () => {
      const { snapshot, output } = await this.readObject(input, args);
      return { ...output, readToken: this.reads.record(snapshot) };
    });
  }

  async diff(input: Input<"diff">, other?: WshcmObjects) {
    const { id, xml, inputPath, againstNode } = wshcmSchemas.objects.diff.parse(input);
    if (againstNode && !other) throw new Error("No comparison node configured");
    const local = inputPath ? await this.files.readXml(inputPath) : xml;
    const source = await this.readObject({ id }, { id });
    const target = againstNode ? await other!.readObject({ id }, { id }) : undefined;
    const result = compareDocuments(source.snapshot, target?.snapshot.xml ?? local!);
    return {
      ...result,
      revision: source.output.revision,
      ...(target ? { otherRevision: target.output.revision, formsDiffer: source.snapshot.schemaXml !== target.snapshot.schemaXml } : {}),
    };
  }

  async pull(input: Input<"pull">) {
    const { id } = wshcmSchemas.objects.pull.parse(input);
    const { snapshot, output } = await this.readObject({ id }, { id });
    const { root, xml, formUrl } = snapshot;
    const declaration = projectDeclaration(xml, root, id, formUrl);
    const file = await this.files.publishDeclaration(root, id, declaration);
    return { id, root, formUrl, revision: output.revision, file };
  }

  async getById(input: ByIdInput<"get">) {
    const args = objectByIdSchemas.get.parse(input);
    return this.reads.run(async () => (await this.readObject(input, args)).output);
  }

  private async readObject<I>(input: I, args: XmlOptions & { id: string }) {
    const { id } = args;
    try {
      const destination = await this.destination(args);
      const result = await execute(this.evaluator, { operation: "get_object", id });
      const { ok: _, schemaXml, ...body } = readResponse.parse(result);
      if (body.id !== id) throw new Error("Object response identity mismatch");
      const revision = createHash("sha256")
        .update(JSON.stringify([body.formUrl, schemaXml, body.xml]))
        .digest("hex");
      return { snapshot: { ...body, schemaXml }, output: { ...(await this.output(input, body, destination)), revision } };
    } catch (error) {
      if (error instanceof WshcmObjectError) throw error;
      throw new WshcmObjectError(
        {
          error: { code: error instanceof LocalFileError ? error.code : "ReadError", message: String(error).slice(0, 2000) },
          id,
          phase: "read",
          writeStatus: "not_attempted",
        },
        { cause: error },
      );
    }
  }

  patch<I extends Input<"patch">>(input: I) {
    return this.patchObject(input, false);
  }

  patchById(input: ByIdInput<"patch">) {
    return this.patchObject(input, true);
  }

  private async patchObject<I extends Input<"patch"> | ByIdInput<"patch">>(input: I, byId: boolean) {
    return this.reads.run(async () => {
      let phase: "input" | "transport" | "readback" = "input";
      let writeStatus: "not_attempted" | "unknown" | "saved" = "not_attempted";
      let knownId: string | undefined;
      try {
        knownId = objectId.parse(input?.id);
        // Consume a grant before parsing the rest of a token-based request, even when its XML is rejected.
        const expected = byId
          ? undefined
          : this.reads.consume(
              knownId,
              wshcmSchemas.objects.patch.shape.readToken.parse("readToken" in input ? input.readToken : undefined),
            );
        const args: XmlOptions & { id: string; xml?: string; dryRun: boolean; ifMatch?: string } = byId
          ? objectByIdSchemas.patch.parse(input)
          : wshcmSchemas.objects.patch.parse(input);
        const destination = await this.destination(args);
        const xml = args.xml ?? (await this.files.readXml(args.inputPath!));
        const inspected = inspectObjectPatchXml(xml, expected ?? { id: args.id });
        const request = {
          operation: "patch_object",
          mode: "patch",
          id: args.id,
          xml,
          root: inspected.root,
          nodes: inspected.nodes,
          dryRun: args.dryRun,
          ...(expected
            ? { formUrl: expected.formUrl, expected: snapshotFields(expected) }
            : byIdXmlFields(inspected, "patch", args.ifMatch)),
        };
        if (Buffer.byteLength(JSON.stringify(request), "utf8") > objectRequestBytes)
          throw new Error("InputLimit: XML and validation metadata exceed 2 MiB");
        if (byId && !args.dryRun) this.reads.invalidate(args.id);
        phase = "transport";
        writeStatus = args.dryRun ? "not_attempted" : "unknown";
        const result = await execute(this.evaluator, request);
        const ack = patchAck.safeParse(result);
        if (ack.success) {
          phase = "readback";
          writeStatus = ack.data.writeStatus;
        }
        const { ok: _, ...body } = patchResponse.parse(result);
        if (
          (request.formUrl !== undefined && body.formUrl !== request.formUrl) ||
          body.root !== inspected.root ||
          body.dryRun !== args.dryRun ||
          (body.writeStatus === "saved") !== (body.changed && !args.dryRun)
        )
          throw new Error("Inconsistent object patch response");
        return await this.output(input, body, destination);
      } catch (error) {
        if (error instanceof WshcmObjectError) throw error;
        throw new WshcmObjectError(
          {
            error: {
              code: error instanceof LocalFileError ? error.code : phase === "input" ? "InvalidInput" : "TransportError",
              message: String(error).slice(0, 2000),
            },
            ...(knownId ? { id: knownId } : {}),
            phase,
            writeStatus: phase === "transport" && error instanceof WshcmDispatchError && !error.dispatched ? "not_attempted" : writeStatus,
          },
          { cause: error },
        );
      }
    });
  }

  listTypes(input: Input<"listTypes"> = {}): Promise<ObjectTypesResult> {
    return listObjectTypes(this.evaluator, input);
  }

  listDataTypes(input: Input<"listDataTypes"> = {}): Promise<ObjectDataTypesResult> {
    return listObjectDataTypes(this.evaluator, input);
  }

  async delete(input: Input<"delete">) {
    const { id, readToken } = wshcmSchemas.objects.delete.parse(input);
    return this.trashObject(id, { readToken });
  }

  async trashById(input: ByIdInput<"trash">) {
    const { id, ifMatch } = objectByIdSchemas.trash.parse(input);
    return this.trashObject(id, byIdFields(ifMatch));
  }

  private async trashObject(id: string, target: { readToken: string } | { byId: true; ifMatch?: string }) {
    return this.reads.run(async () => {
      let phase: "input" | "transport" | "response" = "input";
      try {
        const snapshot = "readToken" in target ? snapshotFields(this.reads.consume(id, target.readToken)) : undefined;
        if (!snapshot) this.reads.invalidate(id);
        phase = "transport";
        const direct = this.evaluator.directPlatformCall;
        const wire = direct
          ? await direct("objects/mutate", {
              mode: "trash",
              id,
              ...(snapshot ? { formUrl: snapshot.formUrl, expected: snapshot } : target),
            })
          : await this.evaluator.eval(buildScript(deleteTemplate, { request: encodeRequest({ id, ...(snapshot ?? target) }) }));
        phase = "response";
        const response = direct ? decodeDirectObject(wire as string) : decodeObjectResponse(wire);
        if (typeof response !== "object" || response === null || !("id" in response) || response.id !== id)
          throw new Error("Object deletion response identity mismatch");
        const failed = deleteFailure.safeParse(response);
        if (failed.success) {
          const { error, ...body } = failed.data;
          throw new WshcmObjectDeleteError({ ...body, error: { ...error, message: error.message.slice(0, 2000) } });
        }
        const { ok: _, ...body } = deleteResponse.parse(response);
        return body;
      } catch (error) {
        if (error instanceof WshcmObjectDeleteError) throw error;
        const notAttempted = phase === "input" || (error instanceof WshcmDispatchError && !error.dispatched);
        const message = String(error).slice(0, 2000).toWellFormed();
        const code =
          phase === "input"
            ? message.includes("ReadRequired:")
              ? "ReadRequired"
              : "InvalidInput"
            : phase === "transport"
              ? "TransportError"
              : "InvalidResponse";
        throw new WshcmObjectDeleteError(
          { id, phase, deleteStatus: notAttempted ? "not_attempted" : "unknown", error: { code, message } },
          { cause: error },
        );
      }
    });
  }

  async copy(input: Input<"copy">): Promise<{ id: string }> {
    return copyObject(this.evaluator, { operation: "copy_object", ...wshcmSchemas.objects.copy.parse(input) });
  }

  async save<I extends Input<"save">>(input: I) {
    return this.saveObject(input, wshcmSchemas.objects.save.parse(input));
  }

  async replaceById(input: ByIdInput<"replace">) {
    return this.saveObject(input, { ...objectByIdSchemas.replace.parse(input), mode: "replace", byId: true });
  }

  private async saveObject<I>(input: I, args: z.output<typeof wshcmSchemas.objects.save> & { byId?: true; ifMatch?: string }) {
    return this.reads.run(async () => {
      let phase: "input" | "transport" | "readback" = "input";
      let writeStatus: "not_attempted" | "unknown" | "saved" = "not_attempted";
      let knownId = args.id;
      try {
        const expected = args.mode === "replace" && !args.byId ? this.reads.consume(args.id!, args.readToken!) : undefined;
        const selectedForm = expected?.formUrl ?? args.formUrl;
        const destination = await this.destination(args);
        const xml = args.xml ?? (await this.files.readXml(args.inputPath!));
        const inspected = inspectObjectXml(xml, { formUrl: selectedForm, ...(args.id === undefined ? {} : { id: args.id }) });
        const request = {
          operation: "save_object",
          mode: args.mode,
          id: args.id ?? "",
          xml,
          root: inspected.root,
          nodes: inspected.nodes,
          ...(args.byId ? byIdXmlFields(inspected, "replace", args.ifMatch) : { formUrl: selectedForm }),
          ...(expected ? { expected: snapshotFields(expected) } : {}),
        };
        if (Buffer.byteLength(JSON.stringify(request), "utf8") > objectRequestBytes)
          throw new Error("InputLimit: XML and validation metadata exceed 2 MiB");
        if (args.byId) this.reads.invalidate(args.id!);
        phase = "transport";
        writeStatus = "unknown";
        const result = await execute(this.evaluator, request);
        const acknowledgement = z.object({ ok: z.literal(true), id: objectId, writeStatus: z.literal("saved") }).safeParse(result);
        if (acknowledgement.success) {
          knownId = acknowledgement.data.id;
          writeStatus = "saved";
          phase = "readback";
        }
        const { ok: _, ...body } = saveResponse.parse(result);
        if (args.mode === "replace" && body.id !== args.id) throw new Error("Saved object response identity mismatch");
        if (args.byId && (body.root !== inspected.root || (request.formUrl !== undefined && request.formUrl !== body.formUrl)))
          throw new Error("Saved object response form mismatch");
        return await this.output(input, body, destination);
      } catch (error) {
        if (error instanceof WshcmObjectError) throw error;
        throw new WshcmObjectError(
          {
            error: {
              code: error instanceof LocalFileError ? error.code : phase === "input" ? "InvalidInput" : "TransportError",
              message: String(error).slice(0, 2000),
            },
            ...(knownId ? { id: knownId } : {}),
            phase,
            writeStatus: phase === "transport" && error instanceof WshcmDispatchError && !error.dispatched ? "not_attempted" : writeStatus,
          },
          { cause: error },
        );
      }
    });
  }
}
