import { randomBytes } from "node:crypto";
import type { WshcmRequestOptions, WshcmValue } from "./types.js";
import { executeSource } from "./hcm/execute.js";
import type { WshcmClient } from "./client.js";
import type { DirectFileCall, DirectObjectRead, DirectPlatformCall } from "./hcm/types.js";
import { executeXQuery, type XQueryOptions, type XQueryResult } from "./xquery.js";

export interface EvaluatorInitializeOptions extends WshcmRequestOptions {
  /** @deprecated Initialization always checks the installed generation. */
  force?: boolean;
}

/** Direct Kestrel session. There is no temporary module to upload or remove. */
export class Evaluator {
  constructor(
    private readonly client: WshcmClient,
    readonly directFileCall: DirectFileCall,
    readonly directSystemReport: () => Promise<string>,
    readonly directObjectRead: DirectObjectRead,
    readonly directPlatformCall: DirectPlatformCall,
  ) {}

  async initialize(options: EvaluatorInitializeOptions = {}): Promise<void> {
    await this.client.initialize(options);
  }

  async probe(options: WshcmRequestOptions = {}): Promise<boolean> {
    await this.client.initialize(options);
    return true;
  }

  async eval(code: string, options: WshcmRequestOptions = {}): Promise<WshcmValue> {
    if (!code.trim() || !code.isWellFormed() || code.includes("\0") || Buffer.byteLength(code) > 4 * 1024 * 1024)
      throw new TypeError("Expected BorisScript source within 4 MiB");
    const result = await executeSource(this, code, options);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  /**
   * Execute XQuery once and project server XML fields to bounded ordinary data.
   * Integers remain bigint; native dates become ISO strings. Defaults to 100
   * complete rows, at most 1000 rows and 256 KiB of JSON-compatible data.
   * Row limits do not bound database work and failures are never retried.
   */
  async xquery(query: string, options: XQueryOptions = {}): Promise<XQueryResult> {
    return executeXQuery(this, query, options);
  }

  async evalCode(code: string): Promise<WshcmValue> {
    // Оборачиваем код в функцию, чтобы явно не возвращать никакого результата всего сегмента кода, даже если в коде есть return
    const randomFuncName = "__evaluator_wrapper_" + randomBytes(16).toString("hex");
    const wrappedCode = `function ${randomFuncName}() {\n${code}\n}\n${randomFuncName}();return;`;
    return this.eval(wrappedCode);
  }

  async evalExpr(expr: string): Promise<WshcmValue> {
    return this.eval(expr);
  }

  /** Compatibility for callers that previously owned a server module. */
  async close(_options?: WshcmRequestOptions): Promise<boolean> {
    return true;
  }
}
