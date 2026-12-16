#!/usr/bin/env node

import { WshcmClient } from "@boristype/ws-client";
import { resolve } from "node:path";
import { Option, program } from "commander";
import { startServer } from "./server.js";
import { packageVersion } from "./version.js";

function decimal(value: string): number {
  return /^\d+$/.test(value) ? Number(value) : NaN;
}

function comparison() {
  const {
    WSHCM_COMPARE_HOST: host,
    WSHCM_COMPARE_PORT: port,
    WSHCM_COMPARE_USERNAME: username,
    WSHCM_COMPARE_PASSWORD: password,
    WSHCM_COMPARE_HTTPS: https,
    WSHCM_COMPARE_TRANSPORT: transport = WshcmClient.defaultTransport,
  } = process.env;
  if (!host) return;
  if (!username || !password) throw new Error("Set separate WSHCM_COMPARE_USERNAME and WSHCM_COMPARE_PASSWORD for comparison");
  if (transport !== "soap" && transport !== "kestrel") throw new Error("Expected SOAP or Kestrel comparison transport");
  if (https !== undefined && https !== "true" && https !== "false") throw new Error("Expected true or false for WSHCM_COMPARE_HTTPS");
  return {
    host,
    port: decimal(port ?? (https === "true" ? "443" : "80")),
    username,
    password,
    https: https === "true",
    transport,
    transportInstall: "manual",
  } as const;
}

program
  .name("boristype-mcp")
  .description("MCP server for WebSoft HCM documents, custom fields, object packages, files, queries and server-side execution")
  .version(packageVersion)
  .requiredOption("--host <host>", "WSHCM server host", process.env["WSHCM_HOST"] ?? "localhost")
  .requiredOption("--port <port>", "WSHCM server port", process.env["WSHCM_PORT"] ?? "80")
  .requiredOption("--username <username>", "Username for authentication", process.env["WSHCM_USERNAME"] ?? "user1")
  .requiredOption("--password <password>", "Password for authentication", process.env["WSHCM_PASSWORD"] ?? "user1")
  .option("--https", "Use HTTPS instead of HTTP", process.env["WSHCM_HTTPS"] === "true")
  .addOption(
    new Option("--transport <name>", "HCM transport")
      .choices(["soap", "kestrel"])
      .env("WSHCM_TRANSPORT")
      .default(WshcmClient.defaultTransport),
  )
  .addOption(
    new Option("--transport-install <mode>", "Kestrel installation policy")
      .choices(["auto", "manual"])
      .env("WSHCM_TRANSPORT_INSTALL")
      .default("auto"),
  )
  .option("--connection-timeout-ms <ms>", "Deadline per HCM connection setup/probe request (default 5000 ms)")
  .option("--package-artifact-directory <path>", "Absolute local directory for package ZIPs and metadata")
  .option("--shared-directory <path>", "Absolute directory for temporary ZIPs and XML (default ~/.boristype/shared)")
  .option(
    "--project-directory <path>",
    "Project root when no local MCP client roots are available; use . for the launch directory",
    (path: string) => resolve(path),
  )
  .action(
    async (options: {
      host: string;
      port: string;
      username: string;
      password: string;
      https: boolean;
      transport: "soap" | "kestrel";
      transportInstall: "auto" | "manual";
      connectionTimeoutMs?: string;
      packageArtifactDirectory?: string;
      sharedDirectory?: string;
      projectDirectory?: string;
    }) => {
      await startServer({
        comparison: comparison(),
        host: options.host,
        port: decimal(options.port),
        connectionTimeoutMs: options.connectionTimeoutMs === undefined ? undefined : decimal(options.connectionTimeoutMs),
        packageArtifactDirectory: options.packageArtifactDirectory,
        sharedDirectory: options.sharedDirectory,
        projectDirectory: options.projectDirectory,
        username: options.username,
        password: options.password,
        https: options.https,
        transport: options.transport,
        transportInstall: options.transportInstall,
        onRestartRecommended: (reason) =>
          process.stderr.write("Kestrel restart_" + reason + ": restart the answering HCM node at the next opportunity.\n"),
      });
    },
  );

program.parseAsync().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
