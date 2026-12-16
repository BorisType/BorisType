---
"@boristype/ws-client": patch
"@boristype/bt-cli": patch
"@boristype/mcp-server": patch
---

`btc cache page` и `wshcm_page_cache` сравнивают кеш main с сохранённой сборкой и позволяют убрать одну отличающуюся копию на ноде. `btc cache document` и `wshcm_document_cache` сверяют и по запросу обновляют кеш одного документа. Для Kestrel используется поколение v11.
