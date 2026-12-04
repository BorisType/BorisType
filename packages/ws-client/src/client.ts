import { createHash } from "node:crypto";
import * as https from "https";
import * as http from "http";
import type { WshcmClientOptions, WshcmRequestOptions } from "./types.js";
import { UnauthorizedError, WshcmDispatchError, WshcmRequestError, WshcmSoapFault } from "./exceptions.js";
import { renderRequest, parseResponse, encodeArguments, parseResultValue } from "./soap-utils.js";
import { Evaluator } from "./evaluator.js";
import type { DirectFileCall, DirectObjectRead, DirectPlatformCall, DirectScriptCall } from "./hcm/types.js";

// ============================================================================
// Main WSHCM Client
// ============================================================================

/** Таймаут HTTP-запросов по умолчанию (30 секунд) */
const kestrelMedia = "application/vnd.boristype.call.v1+json";
const DEFAULT_REQUEST_TIMEOUT = 30_000;

/**
 * Клиент для работы с WebSoft HCM через SP-XML API
 *
 * @example
 * ```typescript
 * const client = new WshcmClient({
 *   overHttps: false,
 *   host: 'localhost',
 *   port: 8080,
 *   username: 'admin',
 *   password: 'password'
 * });
 *
 * await client.initialize();
 * const result = await client.callMethod<string>('tools', 'some_method', ['arg1', 'arg2']);
 *
 * const evaluator = client.createEvaluator();
 * await evaluator.initialize();
 * // ... use evaluator ...
 * await evaluator.close();
 * ```
 */
export class WshcmClient {
  private readonly transport: "soap" | "kestrel";
  private baseUrl: string;
  private username: string;
  private password: string;
  private cookies = new Map<string, string>();
  private isHttps: boolean;
  private requestTimeout: number;

  /**
   * Создает новый экземпляр WSHCM-клиента
   * @param options - опции подключения
   */
  constructor(options: WshcmClientOptions) {
    this.transport = options.transport ?? "soap";
    if (this.transport !== "soap" && this.transport !== "kestrel") throw new RangeError("Unknown HCM transport");
    this.isHttps = options.overHttps;
    this.baseUrl = `${options.overHttps ? "https" : "http"}://${options.host}:${options.port}`;
    this.username = options.username;
    this.password = options.password;
    this.requestTimeout = options.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT;
  }

  /**
   * Инициализирует клиент и проверяет авторизацию
   * Должен быть вызван после создания экземпляра
   */
  async initialize(options: WshcmRequestOptions = {}): Promise<void> {
    // Start a fresh authenticated session even if the previous cookie is now refused.
    this.cookies = new Map();
    if (this.transport === "kestrel") {
      await this.getTransportStatus(options);
      return;
    }
    const { status } = await this.makeRequest("/spxml_web/main.htm", "GET", options);
    if (status !== 200) throw new WshcmRequestError("http", `HCM returned HTTP ${status}`, status);
  }

  /** Authenticated configuration of the answering Kestrel node. */
  async getTransportStatus(options: WshcmRequestOptions = {}): Promise<{ filesRoot: string }> {
    if (this.transport !== "kestrel") throw new Error("Direct transport status requires Kestrel");
    const { status, data, headers } = await this.makeRequest("/api/boristype/v1/status", "GET", options);
    if (headers["x-boristype-transport"] !== "1")
      throw new WshcmRequestError("http", "Kestrel transport v1 unavailable. Install the component and restart this HCM node.", status);
    if (status !== 200) throw new WshcmRequestError("http", `Direct .NET status returned HTTP ${status}`, status);
    const result = JSON.parse(data);
    if (typeof result?.filesRoot !== "string") throw new WshcmRequestError("http", "Invalid Kestrel status response", status);
    return { filesRoot: result.filesRoot };
  }

  /**
   * Вызывает метод через SP-XML API
   * SOAP integer возвращается как bigint, real — как number. Параметр T только
   * утверждает тип в TypeScript; он не преобразует и не проверяет результат.
   * @template T - ожидаемый вызывающим кодом тип возвращаемого значения
   * @param lib - библиотека/модуль (например, "tools", или URL модуля)
   * @param method - имя метода
   * @param methodArgs - массив аргументов метода
   * @returns результат выполнения метода
   */
  async callMethod<T = any>(lib: string, method: string, methodArgs: any[] = [], options: WshcmRequestOptions = {}): Promise<T> {
    if (this.transport === "kestrel") {
      const body = JSON.stringify({ lib, method, args: encodeArguments(methodArgs) });
      const { status, data, headers } = await this.makeRequest(
        "/api/spxml/CallMethod",
        "POST",
        options,
        { accept: kestrelMedia, "content-type": kestrelMedia, "x-spxml-client": "SP-XML Web client 1.0" },
        body,
      );
      if (headers["x-boristype-transport"] !== "1")
        throw new WshcmRequestError("http", "Missing Kestrel transport v1 response. Verify the answering node before retrying.", status);
      const success = status >= 200 && status < 300;
      let reply;
      try {
        reply = JSON.parse(data);
      } catch {
        throw new WshcmRequestError("http", `Invalid Kestrel response (HTTP ${status})`, status);
      }
      if (typeof reply?.fault === "string") throw new WshcmSoapFault(reply.fault);
      if (!success) {
        const detail = reply?.error === "UnsupportedNativeResult" ? ": unsupported or malformed native result" : "";
        throw new WshcmRequestError("http", `HCM returned HTTP ${status}${detail}`, status);
      }
      return parseResultValue(reply?.result) as T;
    }
    const headers = {
      accept: "*/*",
      "accept-language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
      "cache-control": "no-cache",
      "content-type": "application/soap+xml; charset=UTF-8",
      pragma: "no-cache",
      "x-spxml-client": "SP-XML Web client 1.0",
    };

    const body = renderRequest(lib, method, methodArgs);
    const response = await this.makeRequest("/api/spxml/CallMethod", "POST", options, headers, body);
    if (response.status < 200 || response.status >= 300) {
      try {
        parseResponse(response.data);
      } catch (error) {
        if (error instanceof WshcmSoapFault) throw error;
      }
      throw new WshcmRequestError("http", `HCM returned HTTP ${response.status}`, response.status);
    }
    return parseResponse(response.data) as T;
  }

  /**
   * Создаёт новый Evaluator для выполнения произвольного кода на сервере.
   *
   * Вызывающий код отвечает за lifecycle evaluator-а:
   * вызов `initialize()` перед использованием и `close()` после завершения.
   *
   * @returns новый экземпляр Evaluator
   */
  createEvaluator(): Evaluator {
    return this.transport === "kestrel"
      ? new Evaluator(this, this.callFile, this.runInstalledScript, this.getSystemReport, this.readPlatformObject, this.callPlatform)
      : new Evaluator(this);
  }

  private readonly callPlatform: DirectPlatformCall = async (route, input) => {
    if (!["objects/mutate", "xquery", "agents/run", "custom-fields", "packages"].includes(route))
      throw new WshcmDispatchError("Unknown direct platform operation", false);
    const payload = JSON.stringify(input);
    let response;
    try {
      response = await this.makeRequest("/api/boristype/v1/" + route, "POST", {}, { "content-type": "application/json" }, payload);
    } catch (cause) {
      if (cause instanceof UnauthorizedError) throw new WshcmDispatchError(cause.message, false, { cause });
      throw cause;
    }
    const { status, data, headers } = response;
    if (headers["x-boristype-platform"] !== "1")
      throw new WshcmRequestError(
        "http",
        "Missing direct API response. Check the installed Kestrel component and restart the HCM node.",
        status,
      );
    if (status !== 200) {
      if (headers["x-boristype-dispatch"] === "not-attempted")
        throw new WshcmDispatchError(`Direct ${route} request rejected (HTTP ${status})`, false);
      throw new WshcmRequestError("http", `Direct ${route} request failed (HTTP ${status})`, status);
    }
    return data;
  };

  private readonly readPlatformObject: DirectObjectRead = async (operation, input) => {
    const { status, headers, data } = await this.makeRequest(
      "/api/boristype/v1/objects/read",
      "POST",
      {},
      { "content-type": "application/json" },
      JSON.stringify({ ...input, operation }),
    );
    if (headers["x-boristype-object-read"] !== "1")
      throw new WshcmRequestError(
        "http",
        "Direct object reads unavailable. Update the Kestrel component and restart this HCM node.",
        status,
      );
    if (status !== 200) throw new WshcmRequestError("http", `Direct object read returned HTTP ${status}`, status);
    return data;
  };

  private readonly getSystemReport = async (): Promise<string> => {
    const { status, headers, data } = await this.makeRequest("/api/boristype/v1/system/info", "GET", {});
    if (headers["x-boristype-system-info"] !== "1")
      throw new WshcmRequestError(
        "http",
        "Direct system information unavailable. Update the Kestrel component and restart this HCM node.",
        status,
      );
    if (status === 422) throw new WshcmRequestError("http", "System information report exceeds 256 KiB UTF-8", status);
    if (status !== 200) throw new WshcmRequestError("http", `Direct system information returned HTTP ${status}`, status);
    return data;
  };

  /** Preview local XML or apply the byte-identical declaration in the active btc deployment. */
  async applyProjectObject(objectType: string, id: string, bytes: Uint8Array, dryRun: boolean): Promise<string> {
    if (this.transport !== "kestrel") throw new Error("Applying a deployed declaration directly requires Kestrel");
    if (bytes.length < 1 || bytes.length > 262144) throw new RangeError("Expected a project object of 1 byte to 256 KiB");
    const source = dryRun
      ? { xml: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }
      : { sha256: createHash("sha256").update(bytes).digest("hex") };
    const { status, headers, data } = await this.makeRequest(
      "/api/boristype/v1/objects/apply",
      "POST",
      {},
      { "content-type": "application/json" },
      JSON.stringify({ objectType, id, dryRun, ...source }),
    );
    if (headers["x-boristype-objects"] !== "1") throw new WshcmRequestError("http", "Direct .NET object API unavailable", status);
    if (status === 404 || status === 409)
      throw new WshcmDispatchError(
        "No matching declaration in the active btc deployment (HTTP " + status + "). Deploy the local XML first.",
        false,
      );
    if (status !== 200) throw new WshcmRequestError("http", "Direct .NET object API returned HTTP " + status, status);
    return data;
  }

  private readonly runInstalledScript: DirectScriptCall = async (source) => {
    const digest = createHash("sha256").update(source, "utf8").digest("hex");
    let response;
    try {
      response = await this.makeRequest("/api/boristype/v1/scripts/" + digest, "POST", {}, {});
    } catch (error) {
      if (error instanceof UnauthorizedError) throw new WshcmDispatchError(error.message, false, { cause: error });
      throw error;
    }
    const { status, headers, data } = response;
    if (headers["x-boristype-scripts"] !== "1") throw new WshcmRequestError("http", "Missing direct .NET script response", status);
    if (status === 404)
      throw new WshcmDispatchError(
        "This script revision is not installed on the answering HCM node (HTTP 404). Prepare and deploy it, or select SOAP for an ad hoc script.",
        false,
      );
    if (status === 502)
      throw new WshcmRequestError("http", "Installed script failed to load or return a result. Check the HCM node log.", status);
    if (status !== 200) throw new WshcmRequestError("http", `Direct .NET script API returned HTTP ${status}`, status);
    return JSON.parse(data);
  };

  private readonly callFile: DirectFileCall = async (method, path, options) => {
    const { status, headers, data } = await this.makeRequest(
      "/api/boristype/v1/files",
      "POST",
      {},
      { "content-type": "application/json" },
      JSON.stringify({ method, path, options }),
    );
    if (headers["x-boristype-files"] !== "1")
      throw new WshcmRequestError("http", "Direct .NET file API unavailable on this HCM node", status);
    if (status !== 200) throw new WshcmRequestError("http", `Direct .NET file API returned HTTP ${status}`, status);
    return JSON.parse(data);
  };

  /**
   * Выполняет HTTP-запрос
   * @param path - путь запроса
   * @param method - HTTP-метод
   * @param headers - заголовки
   * @param body - тело запроса
   * @returns статус-код или тело ответа
   */
  private makeRequest(
    path: string,
    method: string,
    request: WshcmRequestOptions,
    headers: Record<string, string> = {},
    body?: string,
  ): Promise<{ status: number; data: string; headers: http.IncomingHttpHeaders }> {
    return new Promise((resolve, reject) => {
      const deadline = request.timeoutMs;
      if (deadline !== undefined && (!Number.isSafeInteger(deadline) || deadline <= 0))
        throw new RangeError("timeoutMs must be a positive safe integer");
      const url = new URL(this.baseUrl + path);
      const auth = Buffer.from(`${this.username}:${this.password}`).toString("base64");

      const allHeaders: Record<string, string> = {
        ...headers,
        Authorization: `Basic ${auth}`,
      };

      // Responses already in flight belong to their original session.
      const cookies = this.cookies;
      if (this.transport === "soap" && cookies.size > 0) {
        allHeaders["Cookie"] = [...cookies.values()].join("; ");
      }

      if (body) {
        allHeaders["Content-Length"] = Buffer.byteLength(body).toString();
      }

      const options: http.RequestOptions = {
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port,
        path: url.pathname + url.search,
        method: method,
        headers: allHeaders,
        timeout: deadline === undefined ? this.requestTimeout : 0,
      };

      const lib = this.isHttps ? https : http;
      const req = lib.request(options, (res) => {
        const status = res.statusCode ?? 500;
        if (status === 401 || status === 403) {
          const message =
            status === 403 && path === "/api/boristype/v1/files"
              ? "Direct file access denied (HTTP 403). Check the full administrator role, server file root, and symbolic links."
              : `HCM authentication failed (HTTP ${status})`;
          reject(new UnauthorizedError(message, status));
          res.destroy();
          return;
        }
        // Сохраняем cookies
        for (const header of this.transport === "soap" ? (res.headers["set-cookie"] ?? []) : []) {
          const cookie = header.split(";", 1)[0];
          const separator = cookie.indexOf("=");
          if (separator > 0) cookies.set(cookie.slice(0, separator), cookie);
        }

        // Keep incomplete UTF-8 sequences between HTTP chunks instead of decoding each Buffer separately.
        res.setEncoding("utf8");
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });

        res.on("error", networkFailure);
        res.on("end", () => resolve({ status, data, headers: res.headers }));
      });
      function networkFailure(cause: Error) {
        reject(new WshcmRequestError("network", "Request failed: HCM connection lost or unavailable", undefined, { cause }));
      }
      const timeout = () => {
        reject(new WshcmRequestError("timeout", `Request timed out after ${deadline ?? this.requestTimeout}ms: ${method} ${path}`));
        req.destroy();
      };
      // Node coerces delays above a signed 32-bit interval to 1 ms.
      let timer: NodeJS.Timeout | undefined;
      function scheduleDeadline(remaining: number) {
        const interval = Math.min(remaining, 2147483647);
        timer = setTimeout(remaining > interval ? () => scheduleDeadline(remaining - interval) : timeout, interval);
      }
      if (deadline !== undefined) scheduleDeadline(deadline);
      req.on("close", () => clearTimeout(timer));
      req.on("timeout", timeout);
      req.on("error", networkFailure);

      if (body) {
        req.write(body);
      }

      req.end();
    });
  }
}
