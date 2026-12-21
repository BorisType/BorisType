import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

/** Run a bounded Docker command without a shell or credentials in argv. */
function docker(args, options = {}) {
  return execFileSync("docker", args, { timeout: 5_000, maxBuffer: 1024 * 1024, stdio: "pipe", ...options });
}

/** Locate the explicitly selected running local stand and allocate unique fixture names. */
export function localStand() {
  const container = process.env.WSHCM_E2E_CONTAINER;
  const username = process.env.WSHCM_E2E_USERNAME;
  const password = process.env.WSHCM_E2E_PASSWORD;
  assert.ok(container && username && password, "Set WSHCM_E2E_CONTAINER, WSHCM_E2E_USERNAME and WSHCM_E2E_PASSWORD");
  assert.match(container, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, "Expected a Docker container name");
  const inspect = JSON.parse(
    docker([
      "inspect",
      "--format",
      '{"running":{{.State.Running}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"networks":{{json .NetworkSettings.Networks}}}',
      container,
    ]).toString("utf8"),
  );
  assert.equal(inspect.running, true, "The stand must already be running; this suite does not deploy or start it");
  const addresses = Object.values(inspect.networks)
    .map((network) => network.IPAddress)
    .filter(Boolean);
  assert.equal(addresses.length, 1, "Expected one directly reachable Docker IPv4 address (Linux Docker host)");
  const base = "/WebsoftServer/wt";
  const name = `mcp-e2e-${randomUUID()}`;
  const directory = `${base}/${name}`;
  const url = `x-local://wt/${name}/`;
  const exec = (...args) => docker(["exec", container, ...args]);
  exec("test", "-d", base);

  return {
    container,
    host: addresses[0],
    image: inspect.image,
    imageId: inspect.imageId,
    directory,
    url,
    exec,
    exists(path) {
      try {
        exec("test", "-e", path);
        return true;
      } catch (error) {
        if (error.status === 1) return false;
        throw error;
      }
    },
    seed(name, content) {
      docker(["exec", "-i", container, "tee", `${directory}/${name}`], { input: Buffer.from(content, "utf8") });
    },
    readBytes(name) {
      return exec("cat", "--", `${directory}/${name}`);
    },
    evaluators() {
      return exec("find", base, "-maxdepth", "1", "-type", "f", "-name", "unsafe_eval_*.bs", "-printf", "%f\n")
        .toString("utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .sort();
    },
    createClient({ entry = fileURLToPath(new URL("../../build/cli.js", import.meta.url)), args = [] } = {}) {
      const client = new Client({ name: "boristype-hcm-e2e", version: "1.0.0" }, { supportedProtocolVersions: ["2025-11-25"] });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [entry, ...args],
        env: {
          NODE_USE_ENV_PROXY: "0",
          WSHCM_HOST: addresses[0],
          WSHCM_PORT: "80",
          WSHCM_USERNAME: username,
          WSHCM_PASSWORD: password,
          WSHCM_HTTPS: "false",
          WSHCM_TRANSPORT_INSTALL: "manual",
        },
        stderr: "pipe",
      });
      // Drain stderr, but do not copy arbitrary server diagnostics or credentials into test output.
      transport.stderr.resume();
      return { client, transport };
    },
    async runtime(client) {
      const response = await client.callTool({ name: "wshcm_runtime_status", arguments: {} }, { timeout: 35000 });
      assert.notEqual(response.isError, true, JSON.stringify(response.content));
      const status = JSON.parse(response.content[0].text);
      assert.equal(status.status, "active", "Install the bundled Kestrel transport on the test stand first");
      const { transportId, buildId, files } = JSON.parse(
        readFileSync(new URL("../../../ws-client/resources/kestrel/manifest.json", import.meta.url), "utf8"),
      );
      assert.equal(status.transportId, transportId);
      assert.equal(status.buildId, buildId);
      const diagnostic = await client.callTool({ name: "wshcm_runtime_diagnostics", arguments: {} }, { timeout: 35000 });
      assert.notEqual(diagnostic.isError, true);
      const report = JSON.parse(diagnostic.content[0].text);
      assert.equal(report.transportId, transportId);
      assert.equal(report.buildId, buildId);
      assert.equal(report.warmup, "ready");
      assert.ok(report.metrics.generations.some((g) => g.generation === transportId && g.state === "loaded"));
      const assembly = `BorisType.CliTransport.${transportId}.dll`;
      const file = files.find((item) => item.path === `release/${assembly}`);
      const installed = `/WebsoftServer/components/bt_cli_transport_v1/transports/${transportId}/${assembly}`;
      const installedSha256 = exec("sha256sum", installed).toString("utf8").split(/\s/)[0];
      assert.equal(installedSha256, file.sha256);
      return { ...status, installedSha256 };
    },
  };
}
