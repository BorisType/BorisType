import { WshcmClient, WshcmException, WshcmRequestError, type Evaluator, type WshcmEvaluator } from "@boristype/ws-client";
import { HcmConnectionError, type ConnectionTarget } from "./connection-error.js";
import { defaultConnectionTimeoutMs, toWshcmClientOptions, type McpServerOptions } from "./types.js";

/** Own one session's evaluator. Prepare the selected transport on first use. */
export class ConnectionManager implements WshcmEvaluator {
  readonly client: WshcmClient;
  readonly directFileCall?: WshcmEvaluator["directFileCall"];
  readonly directObjectRead?: WshcmEvaluator["directObjectRead"];
  readonly directPlatformCall?: WshcmEvaluator["directPlatformCall"];
  readonly directSystemReport?: WshcmEvaluator["directSystemReport"];
  private readonly backend: Evaluator;
  private readonly target: ConnectionTarget;
  private readonly request;
  private authenticated = false;
  private setupAttempted = false;
  private pending?: Promise<void>;
  private closing?: Promise<void>;

  constructor(options: McpServerOptions) {
    this.client = new WshcmClient(toWshcmClientOptions(options));
    this.backend = this.client.createEvaluator();
    this.directFileCall = this.direct(this.backend.directFileCall);
    this.directObjectRead = this.direct(this.backend.directObjectRead);
    this.directPlatformCall = this.direct(this.backend.directPlatformCall);
    this.directSystemReport = this.direct(this.backend.directSystemReport);
    this.request = { timeoutMs: options.connectionTimeoutMs ?? defaultConnectionTimeoutMs };
    this.target = { host: options.host, port: options.port, https: options.https };
  }

  private checkOpen() {
    if (this.closing) throw new HcmConnectionError(this.target, undefined, false, true);
  }

  private async connect() {
    this.checkOpen();
    if (this.authenticated) return;
    // The SDK shares Kestrel preparation across concurrent requests.
    try {
      await this.client.initialize(this.request);
      this.authenticated = true;
    } catch (cause) {
      throw new HcmConnectionError(this.target, cause, false);
    }
  }

  /** Direct calls need transport readiness only. Retry preparation on the next call, never replay a write. */
  private direct<Args extends unknown[], Result>(call?: (...args: Args) => Promise<Result>) {
    if (!call) return undefined;
    return async (...args: Args) => {
      await this.connect();
      this.checkOpen();
      try {
        return await call(...args);
      } catch (cause) {
        if (!(cause instanceof WshcmRequestError)) throw cause;
        this.authenticated = false;
        throw new HcmConnectionError(this.target, cause, cause.kind !== "authentication");
      }
    };
  }

  private async prepare() {
    await this.connect();
    this.checkOpen();
    if (!this.setupAttempted) {
      this.setupAttempted = true;
      await this.backend.initialize(this.request);
    }
    this.checkOpen();
    try {
      if (await this.backend.probe(this.request)) return;
    } catch (cause) {
      // A failed HTTP exchange does not establish a problem with the owned module.
      if (!(cause instanceof WshcmException) || cause instanceof WshcmRequestError) throw cause;
    }
    this.checkOpen();
    await this.backend.initialize({ ...this.request, force: true });
    this.checkOpen();
    if (!(await this.backend.probe(this.request))) throw new Error("Unexpected evaluator probe result");
  }

  async eval(code: string): Promise<unknown> {
    this.checkOpen();
    this.pending ??= this.prepare()
      .catch((cause) => {
        this.authenticated = false;
        if (cause instanceof HcmConnectionError) throw cause;
        throw new HcmConnectionError(this.target, cause, false);
      })
      .finally(() => {
        this.pending = undefined;
      });
    await this.pending;
    this.checkOpen();
    try {
      return await this.backend.eval(code);
    } catch (cause) {
      if (!(cause instanceof WshcmRequestError)) throw cause;
      this.authenticated = false;
      throw new HcmConnectionError(this.target, cause, true);
    }
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      await this.pending?.catch(() => undefined);
      if (this.setupAttempted && !(await this.backend.close(this.request))) {
        throw new Error("Temporary WSHCM evaluator cleanup was not confirmed");
      }
    });
    return this.closing;
  }
}
