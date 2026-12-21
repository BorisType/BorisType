import {
  type GenerationAction,
  type TransportDiagnostics,
  getBundledKestrelIdentity,
  WshcmClient,
  WshcmRequestError,
} from "@boristype/ws-client";
import { resolvePushConnectionOptions, warnTemporaryRegistration } from "../../core/pushing/config";
import type { PushCommandOptions } from "../../core/pushing/types";

const shortId = (id: string) => id.slice(0, 12);

export async function transportCommand(
  action: "install" | "status" | "diagnostics" | "generations" | GenerationAction,
  options: PushCommandOptions & { json?: boolean; generation?: string; apply?: boolean },
) {
  const { https, ...connection } = resolvePushConnectionOptions(process.cwd(), options);
  const client = new WshcmClient({ ...connection, overHttps: https, transport: "kestrel", transportInstall: "manual" });
  if (action === "diagnostics" || action === "generations") {
    const report = await client.getTransportDiagnostics();
    if (options.json) console.log(JSON.stringify(action === "generations" ? report.metrics.generations : report));
    else printDiagnostics(report, action === "generations");
    return;
  }
  if (action !== "install" && action !== "status") {
    if (!options.generation) throw new Error("Missing transport generation ID");
    const result = await client.manageTransportGeneration(action, options.generation, options.apply);
    if (options.json) console.log(JSON.stringify(result));
    else
      console.log(
        [
          result.applied ? "Applied" : "Preview",
          action,
          result.generation,
          result.changed ? "" : "(no change)",
          result.restartRequired ? "Restart this HCM node for the change to take effect." : "",
          !result.applied && result.changed ? "Use --apply to confirm." : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    return;
  }
  const expected = await getBundledKestrelIdentity();
  const receipt = action === "install" ? await client.installKestrel() : undefined;
  let current;
  try {
    current = await client.getTransportStatus();
  } catch (error) {
    if (!(error instanceof WshcmRequestError) || error.statusCode !== 404) throw error;
    if (receipt?.status === "restart_required") {
      console.log(
        options.json
          ? JSON.stringify(receipt)
          : "restart_required: Installed " + shortId(expected.transportId) + ". Restart this HCM web node.",
      );
      return;
    }
    if (receipt) throw error;
    console.log(
      options.json
        ? JSON.stringify({ status: "missing", expected })
        : "Kestrel " + shortId(expected.transportId) + " is missing on this node.",
    );
    return;
  }
  if (current.buildId !== expected.buildId) throw new Error("Conflicting Kestrel builds for transport " + expected.transportId);
  const { runtime } = current;
  if (runtime.restart !== "none") warnTemporaryRegistration(runtime.restart);
  if (options.json) console.log(JSON.stringify({ status: "active", ...current }));
  else
    console.log(
      [
        `Kestrel ${shortId(current.transportId)} (${current.buildId})`,
        `Loader: ${runtime.loader.active} active, ${runtime.loader.installed} installed (${runtime.registration})`,
        `Installed: ${runtime.installed.map(shortId).join(", ")}`,
        `Loaded: ${runtime.loaded.map(shortId).join(", ")}`,
        `Disabled: ${runtime.disabled.map(shortId).join(", ") || "none"}`,
      ].join("\n"),
    );
}

function printDiagnostics(report: TransportDiagnostics, inventoryOnly: boolean) {
  const { requests, uploads, queues, generations, uptimeMs, registration } = report.metrics;
  if (!inventoryOnly) {
    console.log("Kestrel", report.transportId, registration, "uptime", uptimeMs, "ms");
    console.log("BS warmup", report.warmup, report.failedLibrary ?? "");
    const { active, requestLimit, activeBodyBytes, byteLimit, completed, httpErrors, rejected, averageMs, maxMs } = requests;
    console.log(`Requests ${active}/${requestLimit} active, ${activeBodyBytes}/${byteLimit} body bytes, ${completed} completed`);
    console.log(`HTTP errors ${httpErrors}, refused at admission ${rejected}, ${averageMs} ms average, ${maxMs} ms max`);
    console.log(`Uploads ${uploads.active}/${uploads.limit}`);
    for (const [name, q] of Object.entries(queues)) {
      console.log(
        `${name} ${q.active}/${q.activeLimit} active, ${q.waiting}/${q.waitLimit} waiting, ` +
          `${q.longestWaitMs}/${q.waitTimeoutMs} ms longest wait, ${q.rejected} rejected, ${q.timedOut} timed out, ${q.cancelled} cancelled`,
      );
    }
  }
  for (const g of generations) {
    const flags = [g.marked && "marked disabled", g.canPrune && "prunable", g.generation === report.transportId && "(current)"];
    console.log(`${g.generation} ${g.state} active ${g.active} last used ${g.lastUsed ?? "unknown"}`, ...flags.filter(Boolean));
  }
}
