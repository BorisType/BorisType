import { WshcmClient, WshcmDispatchError, WshcmRequestError, type WshcmEvaluator } from "@boristype/ws-client";
import { HcmConnectionError, type ConnectionTarget } from "./connection-error.js";
import { defaultConnectionTimeoutMs, toWshcmClientOptions, type McpServerOptions } from "./types.js";

/** Own one session's evaluator. Prepare the selected transport on first use. */
export class ConnectionManager implements WshcmEvaluator {
  readonly client: WshcmClient;
  readonly directFileCall: WshcmEvaluator["directFileCall"];
  readonly directObjectRead: WshcmEvaluator["directObjectRead"];
  readonly directPlatformCall: WshcmEvaluator["directPlatformCall"];
  readonly directSystemReport: WshcmEvaluator["directSystemReport"];
  private readonly target: ConnectionTarget;
  private readonly request;
  private authenticated = false;
  private pending?: Promise<void>;
  private closing?: Promise<void>;

  constructor(options: McpServerOptions) {
    this.client = new WshcmClient(toWshcmClientOptions(options));
    const backend = this.client.createEvaluator();
    this.directFileCall = this.direct(backend.directFileCall);
    this.directObjectRead = this.direct(backend.directObjectRead);
    this.directPlatformCall = this.direct(backend.directPlatformCall);
    this.directSystemReport = this.direct(backend.directSystemReport);
    this.request = { timeoutMs: options.connectionTimeoutMs ?? defaultConnectionTimeoutMs };
    this.target = { host: options.host, port: options.port, https: options.https };
  }

  private checkOpen() {
    if (this.closing) throw new HcmConnectionError(this.target, undefined, false, true);
  }

  private async connect() {
    this.checkOpen();
    if (this.authenticated) return;
    this.pending ??= this.client
      .initialize(this.request)
      .then(() => {
        this.authenticated = true;
      })
      .catch((cause) => {
        throw new HcmConnectionError(this.target, cause, false);
      })
      .finally(() => {
        this.pending = undefined;
      });
    await this.pending;
  }

  /** Direct calls need transport readiness only. Retry preparation on the next call, never replay a write. */
  private direct<Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) {
    return async (...args: Args) => {
      await this.connect();
      this.checkOpen();
      try {
        return await call(...args);
      } catch (cause) {
        const request = cause instanceof WshcmDispatchError ? cause.cause : cause;
        if (!(request instanceof WshcmRequestError)) throw cause;
        this.authenticated = false;
        throw new HcmConnectionError(
          this.target,
          request,
          cause instanceof WshcmDispatchError ? cause.dispatched : request.kind !== "authentication",
        );
      }
    };
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      await this.pending?.catch(() => undefined);
    });
    return this.closing;
  }
}
