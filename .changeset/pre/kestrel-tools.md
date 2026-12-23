---
"@boristype/ws-client": minor
"@boristype/bt-cli": minor
"@boristype/mcp-server": minor
---

**Breaking change.** All HCM operations now require Kestrel, .NET 9 and a full administrator. Remove explicit `soap` transport settings, including those for comparison nodes. SOAP is used only to install the bundled Kestrel generation. Automatic installation remains enabled by default. For controlled deployments, select `manual`, run `btc transport install` and verify with `btc transport status`.

Use `WshcmApi` operations or `api.execute({ code })` in place of `WshcmClient.callMethod`. Execution, startup scripts and XQuery use direct JSON routes. No temporary evaluator is published. Custom evaluators must implement the direct operation methods. Integer results are `bigint` in the SDK.

Remove the standalone BorisType.FileSystem bundle, `WshcmApi.runtime` and its public runtime types. Pass local package options as the second argument to `new WshcmApi(evaluator, options)`. Upgrading a running v1, v2 or v3 loader to v4 requires a node restart. Update all CLI, MCP and SDK clients. Older generations remain on disk and their routes return HTTP 409 (`incompatible-transport`) after restart.

Warm up the installed BorisScript libraries once per generation on the first authenticated request to reduce concurrent startup failures. If a library fails its check, report the file and stop before running the requested operation.

Allow independent document IDs and Linux file paths to be updated concurrently across Kestrel generations using loader v4. Keep conflicting writes ordered. Requests waiting on a busy resource no longer occupy execution slots. On Linux, package status can return the latest published receipt during import. The import stays `running` while it collects reports.

Compare SHA-256 digests before `btc push` and `btc dev` publications. Send only changed files, report partial publication and preview with `btc push --dry-run`. Normal deployments still run initializers when files match.

Use `btc transport diagnostics` or `wshcm_runtime_diagnostics` to inspect process counters, queues, BorisScript warmup and generations. Limit waiting and reject overload before dispatch with HTTP 429. Use `btc transport generations` to select a complete ID. Preview `disable`, `enable` or `prune` before applying with `--apply`. Removal requires disabling the generation and restarting the node first.
