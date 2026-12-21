# CLI: сборка, watch и поставка

Пользовательские команды и конфигурация находятся в [сайте](../../docs/guides/getting-started.md).
Здесь — основания устройства и проверенные ограничения реализации:

- [Build/watch](build-and-watch.md): разделение TS diagnostics и BS emit, initial barrier, incremental границы.
- [Линковка и кэш](linking-and-cache.md): layout, system/library, invalidation, orphan output.
- [Служебные объекты при старте](startup-objects.md) — регистрация, fixed ID, холодная приёмка и границы хранилищ.
- [Инструменты MCP и команды btc](mcp-parity.md) — что доступно сейчас и какие команды предложены для CLI.
- [Эксперимент CLI через Kestrel](../research/dotnet/17-cli-transport.md) — границы транспорта, права и проверка на стенде.
- [Загрузчик Kestrel v3](../research/dotnet/22-loader-v3.md) — переход с v2 и блокировки между поколениями.
- [Kestrel v4](../research/dotnet/23-kestrel-v4.md) — инкрементальная публикация, диагностика, очереди и управление поколениями.
- [Push и ZIP](push-and-artifacts.md): upload/reinit, retry, ошибки, отличие от artifact.
- [Monorepo, release и maintenance](release-and-maintenance.md): текущий граф, fixed group, supply-chain policy.
- [npm-релизы](npm-releases.md): общий release PR, пакетные теги, CI и настройка npm trust.

Состояние компилятора и режимов описано в [справочнике](../../docs/reference/compile-modes.md).
Сверка 2026-11-11 основана на текущем исходном коде и manifests; runtime HCM не запускался.
