import type { WshcmRequestOptions } from "./types.js";
import { WshcmClient } from "./client.js";
import type { DirectFileCall, DirectObjectRead, DirectPlatformCall, DirectScriptCall } from "./hcm/types.js";
import { executeXQuery, type XQueryOptions, type XQueryResult } from "./xquery.js";

export interface EvaluatorInitializeOptions extends WshcmRequestOptions {
  /** Upload the fixed module again at this evaluator's existing URL. */
  force?: boolean;
}

/**
 * Evaluator для выполнения произвольного BorisScript-кода на сервере
 *
 * Создает временный модуль на сервере с функциями execute и drop_self,
 * позволяя выполнять динамический код через eval.
 *
 * @example
 * ```typescript
 * const evaluator = client.createEvaluator();
 * await evaluator.initialize();
 * const result = await evaluator.eval('return 2 + 2;');
 * await evaluator.close();
 * ```
 */
export class Evaluator {
  private client: WshcmClient;
  private evalKey: string;
  /** URL of this evaluator’s temporary server module. */
  readonly moduleUrl: string;
  private initialized = false;
  private setupAttempted = false;

  /**
   * Создает новый evaluator
   * @param client - экземпляр WshcmClient
   */
  constructor(
    client: WshcmClient,
    readonly directFileCall?: DirectFileCall,
    readonly directScriptCall?: DirectScriptCall,
    readonly directSystemReport?: () => Promise<string>,
    readonly directObjectRead?: DirectObjectRead,
    readonly directPlatformCall?: DirectPlatformCall,
  ) {
    this.client = client;
    this.evalKey = "unsafe_eval_" + this.generateRandomString(32);
    this.moduleUrl = `x-local://wt/${this.evalKey}.bs`;
  }

  /**
   * Инициализирует evaluator, создавая временный модуль на сервере
   */
  async initialize(options: EvaluatorInitializeOptions = {}): Promise<void> {
    if (this.initialized && !options.force) {
      return;
    }

    const content = this.getUnsafeEvalScript();
    this.setupAttempted = true;
    await this.client.callMethod("tools", "put_url_text_server", [this.moduleUrl, content], options);
    this.initialized = true;
  }

  /** Check only this module, including after an unacknowledged setup request. */
  async probe(options: WshcmRequestOptions = {}): Promise<boolean> {
    const value = await this.client.callMethod(this.moduleUrl, "execute", ["return 1;"], options);
    if (value !== 1n && value !== 1) return false;
    this.initialized = true;
    return true;
  }

  /**
   * Выполняет произвольный BorisScript-код на сервере
   * @param code - код для выполнения
   * @returns результат выполнения
   */
  async eval(code: string, options: WshcmRequestOptions = {}): Promise<any> {
    if (!this.initialized) {
      await this.initialize(options);
    }
    return this.client.callMethod(this.moduleUrl, "execute", [code], options);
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

  async evalCode(code: string): Promise<any> {
    // Оборачиваем код в функцию, чтобы явно не возвращать никакого результата всего сегмента кода, даже если в коде есть return
    const randomFuncName = "__evaluator_wrapper_" + this.generateRandomString(32);
    const wrappedCode = `function ${randomFuncName}() {\n${code}\n}\n${randomFuncName}();return;`;
    return this.eval(wrappedCode);
  }

  async evalExpr(expr: string): Promise<any> {
    return this.eval(expr);
  }

  /**
   * Закрывает evaluator и удаляет временный модуль с сервера
   * @returns true если удаление успешно, false в противном случае
   */
  async close(options: WshcmRequestOptions = {}): Promise<boolean> {
    if (!this.setupAttempted) {
      return false;
    }
    try {
      const result = await this.client.callMethod(this.moduleUrl, "drop_self", [], options);
      this.initialized = false;
      if (result === true) this.setupAttempted = false;
      return result === true;
    } catch {
      return false;
    }
  }

  /**
   * Генерирует случайную строку заданной длины
   */
  private generateRandomString(length: number): string {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let result = "";
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }

  /**
   * Возвращает содержимое временного модуля unsafe_eval.bs
   */
  private getUnsafeEvalScript(): string {
    return `"META:ALLOW-CALL-FROM-CLIENT:1"
function execute(code) {
    return eval(code);
}

"META:ALLOW-CALL-FROM-CLIENT:1"
function drop_self() {
    try {
        DeleteFile("${this.moduleUrl}");
        return true;
    } catch (err) {
        return false;
    }
}`;
  }
}
