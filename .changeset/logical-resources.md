---
"@boristype/ws-client": patch
"@boristype/bt-cli": patch
"@boristype/mcp-server": patch
---

`btc resources inspect` и `wshcm_inspect_resource` сравнивают байты по URL HCM и на диске. Содержимое возвращается по запросу. Провайдер может заполнить SQL при чтении. Для Kestrel используется поколение v10.
