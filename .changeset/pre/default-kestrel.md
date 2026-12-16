---
"@boristype/ws-client": minor
"@boristype/bt-cli": minor
"@boristype/mcp-server": minor
---

SDK, CLI и MCP по умолчанию используют Kestrel. Требуются HCM с .NET 9 и полный администратор. Даже чтение может установить недостающий комплект через SOAP. Для общей ноды заранее задайте `transport.install=manual` в CLI, `WSHCM_TRANSPORT_INSTALL=manual` в MCP или `transportInstall: "manual"` в SDK. При переходе с загрузчика ревизии 1 нужен один перезапуск. Для прежнего режима явно задайте `--transport soap` или `transport: "soap"`. Автоматического перехода на SOAP при ошибке нет.
