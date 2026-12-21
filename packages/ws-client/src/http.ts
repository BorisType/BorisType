import * as https from "node:https";
import * as http from "node:http";
import type { WshcmClientOptions, WshcmRequestOptions } from "./types.js";
import { UnauthorizedError, WshcmRequestError } from "./exceptions.js";
const DEFAULT_REQUEST_TIMEOUT = 30_000;

export class HcmHttp {
  private baseUrl: string;
  private username: string;
  private password: string;
  protected cookies = new Map<string, string>();
  private isHttps: boolean;
  private requestTimeout: number;

  constructor(
    options: WshcmClientOptions,
    private readonly sessionCookies = false,
  ) {
    this.isHttps = options.overHttps;
    this.baseUrl = `${options.overHttps ? "https" : "http"}://${options.host}:${options.port}`;
    this.username = options.username;
    this.password = options.password;
    this.requestTimeout = options.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT;
  }

  protected async request(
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
      if (this.sessionCookies && cookies.size > 0) {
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
            status === 403 && path.endsWith("/files")
              ? "Direct file access denied (HTTP 403). Check the full administrator role, server file root, and symbolic links."
              : `HCM authentication failed (HTTP ${status})`;
          reject(new UnauthorizedError(message, status));
          res.destroy();
          return;
        }
        // Сохраняем cookies
        for (const header of this.sessionCookies ? (res.headers["set-cookie"] ?? []) : []) {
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
