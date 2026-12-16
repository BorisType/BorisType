import { inspectResource, type ResourceInspection } from "./resources.js";
import { WshcmRuntimeError } from "./runtime/contracts.js";
import { WshcmRuntime, type WshcmRuntimeOptions } from "./runtime/runtime.js";
import type { z } from "zod";
import { WshcmCache } from "./cache.js";
import { WshcmLogs } from "./logs.js";
import { WshcmFiles } from "./files.js";
import { WshcmPackages, type WshcmPackageOptions } from "./packages/service.js";
import { TransferFiles } from "./transfer-files.js";
import { WshcmObjects, WshcmPageTypes } from "./objects.js";
import { WshcmCustomFieldDefinitions } from "./custom-fields.js";
import { executeXQuery } from "./xquery.js";
import { getSystemInfo, type SystemInfoResult } from "./system-info.js";
import { executeBorisScript, type ExecutionResult } from "./execute.js";
import { runAgent, type RunAgentInput, type RunAgentResult } from "./run-agent.js";
import type { XQueryResult } from "../xquery.js";
import type { wshcmSchemas } from "./schemas.js";
import type { WshcmEvaluator } from "./types.js";

/** Shared HCM operations. The caller owns the evaluator's initialization and lifecycle. */
export class WshcmApi {
  readonly cache: WshcmCache;
  readonly logs: WshcmLogs;
  readonly files: WshcmFiles;
  readonly objects: WshcmObjects;
  readonly pageTypes: WshcmPageTypes;
  readonly customFields: WshcmCustomFieldDefinitions;
  readonly packages: WshcmPackages;
  readonly runtime: WshcmRuntime;

  constructor(
    private readonly evaluator: WshcmEvaluator,
    runtimeOptions: WshcmRuntimeOptions = {},
    localOptions: WshcmPackageOptions = {},
  ) {
    this.runtime = new WshcmRuntime(evaluator, runtimeOptions);
    this.cache = new WshcmCache(evaluator);
    this.logs = new WshcmLogs(evaluator);
    this.files = new WshcmFiles({
      directFileCall: evaluator.directFileCall,
      eval: async (code) => {
        const status = await this.runtime.requireReady();
        if (status.expected?.id !== "BorisType.FileSystem" || status.expected.apiVersion !== 2) {
          throw new WshcmRuntimeError({ ...status, status: "blocked", reason: "UnexpectedComponent" });
        }
        return evaluator.eval(code);
      },
    });
    this.objects = new WshcmObjects(evaluator, new TransferFiles(localOptions));
    this.pageTypes = new WshcmPageTypes(evaluator);
    this.customFields = new WshcmCustomFieldDefinitions(evaluator);
    this.packages = new WshcmPackages(evaluator, localOptions);
  }

  /** Return bounded typed rows: integers are bigint, reals number, native dates ISO strings. */
  xquery(input: z.input<typeof wshcmSchemas.xquery>): Promise<XQueryResult> {
    return executeXQuery(this.evaluator, input);
  }

  /** Read the native About report; includeReport opts into the full unredacted text. */
  systemInfo(input: z.input<typeof wshcmSchemas.systemInfo> = {}): Promise<SystemInfoResult> {
    return getSystemInfo(this.evaluator, input);
  }

  /** Compare LoadUrlData with the same node's file. The provider may populate SQL on read. */
  inspectResource(input: z.input<typeof wshcmSchemas.inspectResource>): Promise<ResourceInspection> {
    return inspectResource(this.evaluator, input);
  }

  /** Execute BorisScript once and project its return value, including XML documents. */
  execute(input: z.input<typeof wshcmSchemas.execute>): Promise<ExecutionResult> {
    return executeBorisScript(this.evaluator, input);
  }

  /** Launch an existing agent with an optional bounded wait for its thread to end. */
  runAgent(input: RunAgentInput): Promise<RunAgentResult> {
    return runAgent(this.evaluator, input);
  }
}
