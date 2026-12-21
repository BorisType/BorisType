---
"@boristype/ws-client": minor
"@boristype/bt-cli": minor
"@boristype/mcp-server": minor
---

**Breaking change.** All HCM operations now require Kestrel, .NET 9 and a full administrator. Remove explicit `soap` transport settings, including those for comparison nodes. SOAP is used only to install the bundled Kestrel generation. Automatic installation remains enabled by default. For controlled deployments, select `manual`, run `btc transport install` and verify with `btc transport status`.

Use `WshcmApi` operations or `api.execute({ code })` in place of `WshcmClient.callMethod`. Execution, startup scripts and XQuery use direct JSON routes. No temporary evaluator is published. Custom evaluators must implement the direct operation methods. Integer results are `bigint` in the SDK.

Remove the standalone BorisType.FileSystem bundle, `WshcmApi.runtime` and its public runtime types. Pass local package options as the second argument to `new WshcmApi(evaluator, options)`. Existing server generations remain installed.

Warm up the installed BorisScript libraries once per generation on the first authenticated request to reduce concurrent startup failures. If a library fails its check, report the file and stop before running the requested operation.

Allow independent document IDs and Linux file paths to be updated concurrently within one Kestrel generation. Keep conflicting writes ordered across generations. On Linux, package status can return the latest published receipt during import. The import stays `running` while it collects reports.
