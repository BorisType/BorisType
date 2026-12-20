---
"@boristype/ws-client": minor
"@boristype/bt-cli": minor
"@boristype/mcp-server": minor
---

**Breaking change.** Use Kestrel for `btc cache`, `btc resources inspect`, `WshcmApi.cache` and `WshcmApi.inspectResource`. SOAP sessions no longer advertise `wshcm_page_cache`, `wshcm_document_cache` or `wshcm_inspect_resource`. When a project selects SOAP, pass `--transport kestrel` to these commands. Cache changes requested through a SOAP SDK session return `not_attempted` without contacting HCM.
