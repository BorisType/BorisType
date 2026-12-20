# Monorepo, release и ручное сопровождение

Точные версии находятся в manifests/pins/lockfiles, а не в этой записи.
[refs/development](../development.md) содержит обычные команды checkout.
[Датированный refresh](../archive/maintenance/2026-11-07-dependency-refresh.md)
сохраняет inventory, причины pins, результаты hosted CI и границы native evidence.

## Граф сборки

[pnpm-workspace.yaml](../../pnpm-workspace.yaml) перечисляет packages, tests и
examples; [turbo.json](../../turbo.json) задаёт build → `^build`, outputs
`build/**`/`dist/**`. Поэтому порядок определяется package dependency graph,
а не статическим списком из старого monorepo overview. bt-cli зависит от bt-ir,
ws-client, ws-version; runtime использует bt-cli только для своей сборки.
bt-cli **сейчас не имеет runtime peer dependency**, поэтому прежняя история
«peer dependency разрывает цикл CLI ↔ runtime» не описывает текущий manifest.
Системные пакеты обнаруживаются в **проекте пользователя** при link; runtime
устанавливается явно. Вынос system dependencies из compiler был выбран для
независимого layout/runtime управления; [решение](../decisions/2026-02-26-decouple-system-packages.md).

[.NET workspace](../dotnet/README.md) имеет отдельный MSBuild graph и команды,
не запускается default Turbo build и не публикуется через npm release.
[ADR monorepo](../decisions/2026-02-24-pnpm-monorepo-migration.md) сохраняет
причины pnpm/Turbo; он не фиксирует сегодняшние версии инструментов.

## Версионирование и публикация

[Changesets config](../../.changeset/config.json) содержит **fixed**, не linked
группу `bt-cli`, `runtime`, `eslint-plugin`; linked пуст. bt-ir, ws-client,
ws-version и MCP версионируются отдельно. `updateInternalDependencies:patch`
учитывает изменения внутренних dependencies при versioning, но не заменяет
анализ release plan/совместимости. Fixed group синхронизирует номера, не доказывает
runtime ABI. Private examples/test/.NET wrapper исключены из versioning.

В разработке создают changeset с пользовательской смысловой дельтой:

```sh
pnpm exec changeset
pnpm exec changeset status
```

Release preparation выполняется общим PR через workflow с явным каналом alpha/stable,
публикация — отдельно по тегу одного пакета. Настройка npm trust, порядок публикации
внутренних dependencies, bootstrap и повторы описаны в [npm releases](npm-releases.md).
В репозитории нет `scripts/postversion.js`/postversion script; global `changeset
publish` не используется в пакетном publisher. Низкоуровневый `pnpm run version`
только меняет версии; helper дополнительно управляет prerelease state и обновляет
lockfile до явного форматирования.
`pnpm version` двусмысленно с package-manager version command, поэтому используем
`pnpm run version`. Не объявлять prerelease mode активным без `.changeset/pre.json`:
alpha в package version сама по себе не означает его наличие.

[Syncpack](../../.syncpackrc.json) закрепляет `workspace:*` для внутренних
prod/peer dependencies bt-cli и mcp-server (публикуется exact), для других workspace deps
обычно `workspace:^`. Это два разных правила; прежнее «все workspace:*» неверно.
Changeset нужен для release notes значимого package поведения, не каждого
Markdown изменения. Утилита ws-version преобразует platform metadata отдельно
и не обеспечивает lossless semver order: offsets ограничены 999, unknown labels
хэшируются, `~` превращается в `^`.

## Supply chain и актуальность advisory

Workspace policy: lifecycle scripts выключены, minimumReleaseAge 20160 минут,
strict age/missing-time, trustPolicy=no-downgrade, integrity проверки; отдельные
BorisType packages исключены из cooldown. Эти настройки не распространяются
автоматически на NuGet/Actions. Actions закреплены SHA; TypeScript остаётся на
линии 6 Compiler API. Не обновлять на TS7 как обычный bump.

### Обновление 2026-12-20

Рабочая среда и MCP перешли на [Node.js 24.24.0](https://github.com/nodejs/node/releases/tag/v24.24.0).
Эта версия включает и [ноябрьские исправления](https://github.com/nodejs/node/releases/tag/v24.22.3).
Порог [CI](../../.github/workflows/lint.yml) остался прежним.
`pnpm audit --audit-level=high` проверяет весь workspace, включая dev-зависимости.

- Одно [критическое предупреждение Vite](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)
  блокировало CI по двум путям. Риск возникает при открытии сервера разработки
  для сети. Для VitePress и его Vue-плагина подняты оба override до `^6.4.6`.
  У MCP Inspector 2.18.0 lockfile фиксирует Vite 8.4.1, Hono 4.13.23 и
  `@hono/node-server` 2.1.11. Inspector используется при разработке.
- В CLI и ws-client манифесты и Syncpack задают `fast-xml-parser ^5.12.1`.
  Версия 5.12.0 закрывала [ошибку сканирования тегов](https://github.com/advisories/GHSA-474x-hrwr-fgx4),
  но [исправление XMLValidator](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc)
  вышло в 5.12.1. В ws-version и корне поднята нижняя граница
  [semver](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) до 7.8.6.
- Временное исключение из minimumReleaseAge для `cross-spawn@7.1.2` больше не
  требуется. Версия прошла 14-дневную выдержку 2026-12-13.

### Обновление minimatch

После первого этапа в полном аудите и в `pnpm audit --prod` оставались два
предупреждения moderate для minimatch 10.2.6. Первое относится к
[обработке glob-шаблонов](https://github.com/advisories/GHSA-g3hv-75wg-m249),
второе — к [экранированию](https://github.com/advisories/GHSA-c859-jr93-m5j4).
Оба исправления есть начиная с 11.0.8.

В CLI `archiver@8` требует `readdir-glob@^3`, который ограничивает minimatch
диапазоном `^10.2.2`. Переопределение в корне workspace не действует при установке
опубликованного CLI через npm. Команда [`btc artifact`](../../docs/reference/artifact-command.md)
упаковывает весь каталог без фильтрации по шаблонам. Поэтому CLI теперь
перечисляет файлы через Node.js и пишет ZIP с помощью `yazl`.
[Тесты архива](../../packages/bt-cli/test/artifact.test.mjs) читают результат через `yauzl`.

В инструментах разработки ESLint 10.16.0 и typescript-eslint 8.74.0 поддерживают
minimatch 11. Lockfile выбрал 11.0.10 с обычной выдержкой в 14 дней. При сравнении
`eslint . --format json` до и после обновления совпали набор файлов и диагностики.
На 2026-12-20 `pnpm audit` и `pnpm audit --prod` не нашли известных уязвимостей.
В отдельном проекте с локальными npm-архивами CLI и его внутренних зависимостей
`npm ls --all` подтвердил отсутствие minimatch, а `btc artifact` создал `main.zip`.

### Ноябрьская проверка и временное исключение picomatch

На 2026-11-11 аудит показывал одно предупреждение moderate для minimatch 10.2.6
и одно low для fast-xml-parser 5.11.2. К тому времени minimatch 11.0.1 уже прошёл
выдержку, а fast-xml-parser 5.12.0 завершал её 17 ноября. Позднее для обоих
пакетов появились дополнительные предупреждения, поэтому при обновлении в декабре
потребовалось заново проверить минимальные исправленные версии.

2026-11-17 для dev-зависимости picomatch 4.0.7 добавили `auditConfig.ignoreGhsas`.
Тогда без исключения проверка с порогом high возвращала 1, с исключением — 0.
Из отчёта исчезало только одно предупреждение. На следующий день GitHub
[отозвал GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf),
поскольку описанное поведение не признали уязвимостью. При повторной проверке
2026-12-20 на одном lockfile список предупреждений с исключением и без него
совпал. Исключение удалено.

В pnpm 12 команда `pnpm audit --ignore <GHSA>` записывает исключение в настройки
workspace. Для проверки без исключения нужно удалить соответствующую запись
из настроек и выполнить `pnpm audit --json`.
