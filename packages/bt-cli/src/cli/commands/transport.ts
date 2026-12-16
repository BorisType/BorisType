import { getBundledKestrelIdentity, provisionKestrelComponent, WshcmClient, WshcmRequestError } from "@boristype/ws-client";
import { resolvePushConnectionOptions, warnTemporaryRegistration } from "../../core/pushing/config";
import type { PushCommandOptions } from "../../core/pushing/types";

const shortId = (id: string) => id.slice(0, 12);

export async function transportCommand(action: "install" | "status", options: PushCommandOptions & { json?: boolean }) {
  const { https, ...connection } = resolvePushConnectionOptions(process.cwd(), options);
  const base = { ...connection, overHttps: https };
  const expected = await getBundledKestrelIdentity();
  const client = new WshcmClient({ ...base, transport: "kestrel", transportInstall: "manual" });
  const receipt = action === "install" ? await provisionKestrelComponent(new WshcmClient({ ...base, transport: "soap" })) : undefined;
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
