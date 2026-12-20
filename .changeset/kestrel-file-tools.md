---
"@boristype/ws-client": minor
"@boristype/bt-cli": minor
"@boristype/mcp-server": minor
---

**Breaking change.** Use Kestrel for `btc files`, `WshcmApi.files` and all nine MCP file tools. SOAP sessions no longer advertise those tools or `wshcm_runtime_status`. Use `btc transport status` or `client.getTransportStatus()` to check Kestrel without installing it.

Remove the standalone BorisType.FileSystem bundle, `WshcmApi.runtime` and its public runtime types. Pass local package options as the second argument to `new WshcmApi(evaluator, options)`. Existing server files are left in place. SOAP remains available for the Kestrel installer, uploads, downloads and other supported commands.
