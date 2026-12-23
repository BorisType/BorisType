# BorisType

Инструменты для работы с WebSoft HCM: MCP-сервер, C# библиотеки, знания для агентов
и компилятор ограниченного подмножества TypeScript в BorisScript.
Компоненты можно использовать независимо. Проект экспериментальный;
границы поддержки описаны у каждого инструмента.

| Задача                                                              | С чего начать                                                                                                          |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Подключить агента к HCM: файлы, поиск, XQuery, XML объектов         | [MCP: установка и использование](docs/guides/mcp-server.md)                                                            |
| Подключить CLI, MCP или SDK к стенду                                | [Установка Kestrel](docs/guides/kestrel.md), [переход с предыдущих версий](docs/guides/upgrading.md)                   |
| Хранить XML в Git и применять при старте HCM                        | [Служебные объекты](docs/guides/startup-objects.md), [настраиваемые поля и страницы](docs/guides/custom-fields-xml.md) |
| Установить знания о платформе и инструментах через `npx skills add` | [Каталог skills](skills/README.md)                                                                                     |
| Компилировать TS в BorisScript                                      | [Начало работы](docs/guides/getting-started.md), [ограничения](docs/reference/borisscript-constraints.md)              |
| Изменять реализацию или найти основания решений                     | [Внутренние справочники](refs/README.md), [разработка](refs/development.md)                                            |
| Подготовить и выпустить npm-релиз                                   | [Группы версий, release PR, публикация и восстановление](refs/cli/npm-releases.md)                                     |

Пользовательские гайды и справка находятся в [docs/](docs/index.md) (сайт VitePress).
Текущий контракт пакета также доступен в его README: [MCP](packages/mcp-server/README.md),
[DLL](packages/dotnet/README.md), [компилятор CLI](packages/bt-cli/README.md).

## Границы поддержки

Через MCP можно искать и редактировать документы, настраивать поля, переносить пакеты,
выполнять запросы и BorisScript, запускать серверных агентов и работать с файлами.
[Справочник инструментов на GitHub Pages](https://boristype.github.io/BorisType/guides/mcp-server#справочник-инструментов).
Для работы CLI, MCP и SDK со стендом нужны Kestrel на .NET 9 и полный администратор HCM.
При автоматической установке даже первый запрос на чтение может установить серверный комплект через административный SOAP.
Проверить состояние без установки можно через `btc transport status` или `wshcm_runtime_status`.

Файловые операции обращаются к физическим файлам. Приложение может читать тот же URL из БД.
Проверки на Linux HCM 2025.2.1333 описаны в руководствах. Для Windows HCM нужна отдельная проверка.

Для компилятора поддерживаемое направление развития — **bare mode**.
В текущей версии компилятор использует `bare` по умолчанию.
[Режимы компиляции](docs/reference/compile-modes.md) и
[архив прежних режимов](https://github.com/BorisType/BorisType/tree/archive/compiler-modes).

## Разработка из checkout

Версия Node закреплена в [.node-version](.node-version), pnpm — в
[package.json](package.json). Из корня:

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build
pnpm docs:check
pnpm docs:build
```

Для C# требуется SDK из [global.json](global.json):
[сборка, тесты и упаковка](packages/dotnet/README.md).
[Проверки компилятора](refs/compiler/verification.md) требуют отдельно
предоставленного JS runtime; `pnpm test` сам не собирает тесты и не устанавливает runtime.
Команды локальных и native проверок MCP описаны в README пакета.

[TODO](TODO.md) содержит конкретный долг, [ROADMAP](ROADMAP.md) — направления.
[Итоги миграции документации](refs/archive/documentation/2026-11-11-documentation-migration.md)
объясняют структуру и судьбу прежних материалов.
