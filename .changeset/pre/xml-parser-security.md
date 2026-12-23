---
"@boristype/bt-cli": patch
"@boristype/ws-client": patch
---

Require fast-xml-parser 5.12.1 or later in the 5.x series for CLI and SOAP XML processing. This includes fixes for excessive CPU use when scanning malformed XML attributes and stop-node tags.
