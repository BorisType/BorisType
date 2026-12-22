---
"@boristype/ws-client": minor
"@boristype/bt-cli": minor
"@boristype/mcp-server": minor
---

Store custom field definitions and pages in `custom-fields/<type>/common.xml` or `custom-fields/<owner>/<templateId>.xml`. Export an existing scope with `btc custom-fields pull`, `api.customFields.pull` or `wshcm_pull_custom_field_definitions`. Preview a single file with `btc custom-fields apply <file> --dry-run` and deploy it with `btc link` in standalone projects or components. Omitted fields and pages are preserved.

Include the startup object helpers in the published SDK. The bundled Kestrel generation has changed. Install it with `btc transport install` when using manual installation.
