import {
  diagnostics,
  generationCall,
  generationReceipt,
  type GenerationAction,
  type GenerationResult,
  type TransportDiagnostics,
} from "./hcm/runtime/diagnostics.js";
import {
  getBundledKestrelIdentity,
  kestrelLibraries,
  stageKestrelComponent,
  transportStatus,
  type TransportStatus,
} from "./hcm/runtime/kestrel.js";
import { kestrelTransportId } from "./hcm/runtime/kestrel-pin.js";
import { HcmHttp } from "./http.js";
import { InstallerSoap } from "./installer-soap.js";
import type { WshcmClientOptions, WshcmRequestOptions } from "./types.js";
import { UnauthorizedError, WshcmDispatchError, WshcmRequestError } from "./exceptions.js";
import { Evaluator } from "./evaluator.js";
import type { DirectFileCall, DirectObjectRead, DirectPlatformCall } from "./hcm/types.js";

// ============================================================================
// Main WSHCM Client
// ============================================================================

const transportRoot = "/api/boristype/builds/" + kestrelTransportId;
const statusPath = transportRoot + "/status";
const diagnosticsPath = transportRoot + "/diagnostics";
const generationsPath = transportRoot + "/generations";
/** HCM operations use the installed Kestrel generation. */
export class WshcmClient extends HcmHttp {
  static readonly defaultTransport = "kestrel";
  private ready = false;
  private preparing?: Promise<void>;
  private readonly options: WshcmClientOptions;
  constructor(options: WshcmClientOptions) {
    super(options);
    this.options = { ...options };
    if (options.transport !== undefined && options.transport !== "kestrel")
      throw new RangeError("HCM tools require Kestrel. Remove transport=soap or select transport=kestrel.");
    if (options.transportInstall !== undefined && options.transportInstall !== "auto" && options.transportInstall !== "manual")
      throw new RangeError("Expected transport.install=auto or manual");
  }

  async initialize(options: WshcmRequestOptions = {}): Promise<void> {
    await this.ensureKestrel(options, true);
  }

  /** Only probe the exact transport bundled with this SDK. No SOAP or installation. */
  async getTransportStatus(options: WshcmRequestOptions = {}): Promise<TransportStatus> {
    const live = await this.readTransportStatus(options);
    if (!live) throw new WshcmRequestError("http", "Kestrel " + kestrelTransportId + " is missing. Run btc transport install.", 404);
    return live;
  }

  private async readTransportStatus(options: WshcmRequestOptions): Promise<TransportStatus | undefined> {
    const { status, data, headers } = await this.makeRequest(statusPath, "GET", options, {
      accept: "application/vnd.boristype.status+json",
    });
    const marker = headers["x-boristype-transport"];
    if (marker === undefined && status === 404) return;
    if (status === 410) throw new WshcmRequestError("http", "Kestrel transport disabled by administrator", status);
    if (marker !== "1" || status !== 200)
      throw new WshcmRequestError("http", `Unexpected Kestrel status response (HTTP ${status})`, status);
    const current = JSON.parse(data);
    const parsed = transportStatus.safeParse(current);
    if (!parsed.success) throw new Error("Invalid Kestrel loader status");
    return parsed.data;
  }

  /** Read the current process without installing or warming the transport. */
  async getTransportDiagnostics(options: WshcmRequestOptions = {}): Promise<TransportDiagnostics> {
    const expected = await getBundledKestrelIdentity();
    const { status, headers, data } = await this.makeRequest(diagnosticsPath, "GET", options);
    if (status !== 200 || headers["x-boristype-transport"] !== "1")
      throw new WshcmRequestError("http", "Kestrel diagnostics unavailable (HTTP " + status + ")", status);
    const result = diagnostics.parse(JSON.parse(data));
    if (result.transportId !== expected.transportId || result.buildId !== expected.buildId)
      throw new Error("Conflicting Kestrel diagnostics identity");
    return result;
  }

  /** Only the explicitly selected generation on this HCM node can change. */
  async manageTransportGeneration(
    action: GenerationAction,
    generation: string,
    apply = false,
    options: WshcmRequestOptions = {},
  ): Promise<GenerationResult> {
    const expected = await getBundledKestrelIdentity();
    const command = generationCall.safeParse({ action, generation, apply, buildId: expected.buildId });
    if (!command.success) throw new Error("Expected disable, enable or prune with a complete generation ID and a boolean apply flag");
    const { status, headers, data } = await this.makeRequest(
      generationsPath,
      "POST",
      options,
      { "content-type": "application/json" },
      JSON.stringify(command.data),
    );
    if (status !== 200 || headers["x-boristype-transport"] !== "1")
      throw new WshcmRequestError("http", "Generation management unavailable (HTTP " + status + ")", status);
    const receipt = generationReceipt.parse(JSON.parse(data));
    const { result } = receipt;
    if (
      receipt.transportId !== expected.transportId ||
      receipt.buildId !== expected.buildId ||
      result.action !== action ||
      result.generation !== generation
    )
      throw new Error("Unexpected Kestrel generation receipt");
    if (result.error === "cleanup-incomplete")
      throw new Error("Generation detached but cleanup-incomplete. Inspect the installer directory.");
    if (result.error !== null) throw new Error("Kestrel generation request refused (" + result.error + ")");
    if (result.applied !== apply) throw new Error("Unexpected Kestrel generation receipt");
    return result;
  }

  /** Explicit installation always uses the administrative SOAP route, even in manual mode. */
  installKestrel(options: WshcmRequestOptions = {}) {
    return stageKestrelComponent(new InstallerSoap(this.options), options);
  }

  private async prepareKestrel(options: WshcmRequestOptions) {
    const expected = await getBundledKestrelIdentity();
    const accept = (live?: TransportStatus) => {
      if (!live) return false;
      if (live.buildId !== expected.buildId) throw new Error("Conflicting Kestrel builds for transport " + expected.transportId);
      if (live.runtime.restart !== "none") this.options.onRestartRecommended?.(live.runtime.restart);
      this.ready = true;
      return true;
    };
    if (accept(await this.readTransportStatus(options))) return;
    if (this.options.transportInstall === "manual")
      throw new WshcmDispatchError(`Kestrel ${expected.transportId} is missing. Run btc transport install on this node.`, false);
    let staged;
    try {
      staged = await this.installKestrel(options);
    } catch (error) {
      if (
        error instanceof WshcmRequestError &&
        (error.kind === "network" || error.kind === "timeout") &&
        accept(await this.readTransportStatus(options))
      )
        return;
      throw error;
    }
    if (staged.status === "restart_required")
      throw new WshcmDispatchError(
        `restart_required: Kestrel ${expected.transportId} is installed. Restart this HCM web node to activate it, then repeat the command.`,
        false,
      );
    if (!accept(await this.readTransportStatus(options)))
      throw new WshcmDispatchError("Kestrel activation not confirmed. Check routing to the installed node.", false);
  }

  private async ensureKestrel(options: WshcmRequestOptions, refresh = false) {
    if (refresh) this.ready = false;
    if (this.ready) return;
    await (this.preparing ??= this.prepareKestrel(options).finally(() => {
      this.preparing = undefined;
    }));
  }

  createEvaluator(): Evaluator {
    return new Evaluator(this, this.callFile, this.getSystemReport, this.readPlatformObject, this.callPlatform);
  }

  private readonly callPlatform: DirectPlatformCall = async (route, input, options = {}) => {
    if (!["objects/mutate", "execute", "xquery", "agents/run", "cache", "resources/inspect", "custom-fields", "packages"].includes(route))
      throw new WshcmDispatchError("Unknown direct platform operation", false);
    const payload = JSON.stringify(input);
    let response;
    try {
      response = await this.makeRequest(transportRoot + "/" + route, "POST", options, { "content-type": "application/json" }, payload);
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
      transportRoot + "/objects/read",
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
    const { status, headers, data } = await this.makeRequest(transportRoot + "/system/info", "GET", {});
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

  /** Preview or apply a local project XML declaration. */
  async applyProjectObject(objectType: string, id: string, bytes: Uint8Array, dryRun: boolean): Promise<string> {
    if (bytes.length < 1 || bytes.length > 262144) throw new RangeError("Expected a project object of 1 byte to 256 KiB");
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const { status, headers, data } = await this.makeRequest(
      transportRoot + "/objects/apply",
      "POST",
      {},
      { "content-type": "application/json" },
      JSON.stringify({ objectType, id, dryRun, xml }),
    );
    if (headers["x-boristype-objects"] !== "1") throw new WshcmRequestError("http", "Direct .NET object API unavailable", status);
    if (status !== 200 && headers["x-boristype-dispatch"] === "not-attempted")
      throw new WshcmDispatchError(`Direct object apply request rejected (HTTP ${status})`, false);
    if (status !== 200) throw new WshcmRequestError("http", "Direct .NET object API returned HTTP " + status, status);
    return data;
  }

  private readonly callFile: DirectFileCall = async (method, path, options) => {
    const { status, headers, data } = await this.makeRequest(
      transportRoot + "/files",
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

  private async makeRequest(
    path: string,
    method: string,
    request: WshcmRequestOptions,
    headers: Record<string, string> = {},
    body?: string,
  ) {
    if (path !== statusPath && path !== diagnosticsPath && path !== generationsPath) {
      try {
        await this.ensureKestrel(request);
      } catch (cause) {
        if (cause instanceof UnauthorizedError || cause instanceof WshcmDispatchError) throw cause;
        throw new WshcmDispatchError("Kestrel preparation failed: " + (cause instanceof Error ? cause.message : String(cause)), false, {
          cause,
        });
      }
    }
    const response = await this.request(path, method, request, headers, body);
    const failed = response.headers["x-boristype-warmup"];
    const rejected = response.headers["x-boristype-dispatch"] === "not-attempted";
    const reason = response.headers["x-boristype-error"];
    if (
      rejected &&
      response.status === 429 &&
      typeof reason === "string" &&
      ["queue-full", "queue-timeout", "request-limit"].includes(reason)
    ) {
      const cause = new WshcmRequestError("http", "Kestrel " + reason + " (HTTP 429). Operation did not start.", 429);
      if (path === statusPath || path === diagnosticsPath) throw cause;
      throw new WshcmDispatchError(cause.message, false, { cause });
    }
    let message: string | undefined;
    if (rejected && response.status === 409 && response.headers["x-boristype-error"] === "incompatible-transport")
      message = "Kestrel incompatible-transport (HTTP 409). Update the CLI, MCP server or SDK to match this HCM loader.";
    if (rejected && response.status === 503 && typeof failed === "string" && kestrelLibraries.includes(failed))
      message = `Kestrel BorisScript warmup failed for ${failed} (HTTP 503). Check the HCM node logs.`;
    if (message) {
      this.ready = false;
      const cause = new WshcmRequestError("http", message, response.status);
      if (path === statusPath) throw cause;
      throw new WshcmDispatchError(cause.message, false, { cause });
    }
    return response;
  }
}

export function provisionKestrelComponent(client: WshcmClient, options?: WshcmRequestOptions) {
  return client.installKestrel(options);
}
