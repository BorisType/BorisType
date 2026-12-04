# @boristype/bt-cli

CLI `btc` компилирует ограниченное подмножество TypeScript в BorisScript для
WebSoft HCM. Он не гарантирует полную JS/npm-совместимость.

По умолчанию используется `bare`.
[Правила выбора режима](https://boristype.github.io/BorisType/reference/compile-modes).

## Установка и первая сборка

Нужен Node.js >=24 и TypeScript 6 Compiler API:

```sh
npm install -D @boristype/bt-cli @boristype/types typescript@^6.0.3
npx btc init
```

`init` создаёт только отсутствующий `tsconfig.json`. Добавьте `src/index.ts`:

```typescript
/// @bt-mode bare
var message = "Hello from BorisType";
alert(message);
```

```sh
npx btc build --compile-mode bare
```

Сгенерированный BorisScript находится в `build/` при настройках `init`; он
предназначен для целевой платформы, не обычного Node.js. Bare не предоставляет
общую эмуляцию closures/modules/polyfills. Полное руководство:
[быстрый старт](https://boristype.github.io/BorisType/guides/getting-started).

## CLI-команды

| Команда                                | Действие                                                     |
| -------------------------------------- | ------------------------------------------------------------ |
| `btc init`                             | Создать tsconfig, не трогая существующий                     |
| `btc build`                            | Компиляция по tsconfig; ресурсы с `--include-non-ts-files`   |
| `btc link --clean`                     | Собрать готовые пакеты в dist, очистив старые dist/cache     |
| `btc artifact --clean`                 | Один artifact/main.zip со всем dist, включая components      |
| `btc download <source> <destination>`  | Скачать файл или каталог со стенда в новый локальный путь    |
| `btc objects apply <file> [--dry-run]` | Проверить или применить отдельный XML на стенде              |
| `btc push`                             | Загрузить готовый dist и выполнить initialization на HCM     |
| `btc dev --no-push`                    | Watch/build/link локально; без этого флага auto-push включён |

Для CI/CD положите определения в `objects/<тип>/<ID>.xml`. Линковщик добавит в поставку серверный загрузчик, который применяет их при старте HCM. [Пример и правила обновления](https://boristype.github.io/BorisType/guides/startup-objects).

Команды `link`, `dev` и `push` работают с готовыми пакетами.
Инициализация пакета зависит от формата выходных файлов и его метаданных.
У `dev` выбор режима задаётся файловой директивой или значением по умолчанию.
`link`/`push`/`artifact` не компилируют пакеты автоматически.
Сборка может оставить partial/stale output: проверяйте diagnostics/exit status.
После удаления исходников очистите старые файлы build перед `link --clean`.

[Линковка и кэш](https://boristype.github.io/BorisType/guides/linking),
[watch ограничения](https://boristype.github.io/BorisType/guides/dev-mode),
[push/HTTPS configuration](https://boristype.github.io/BorisType/guides/push-deploy).
Все зарегистрированные flags: `npx btc <command> --help`.

## Команды HCM

`btc objects` читает формы и документы, применяет XML-patch, создаёт, заменяет и перемещает документы в корзину. `xquery` читает запрос из файла или stdin, `agents run` запускает существующего серверного агента. Через `custom-fields` доступны схемы полей, через `packages` — экспорт, просмотр состава, импорт ZIP и проверка квитанции. Для файлов доступны `btc files read|write|edit|list|search|info|mkdir|move|delete`. Используйте `--json` для скриптов. [Примеры, флаги и маршруты Kestrel](https://boristype.github.io/BorisType/reference/hcm-cli)

## Сведения о стенде

```sh
btc system info
btc system info --json
btc system info --report > hcm-report.txt
```

Команда показывает версии HCM, ОС, БД и Unibridge, режим запуска и флаги ответившей ноды. С `--json` в stdout поступает один объект SDK с полем `summary`. Флаг `--report` выводит исходный текст из «О программе → Информация о системе» с конфигурациями и исходными переводами строк. При сочетании обоих флагов JSON содержит `summary` и `report`. Ошибка завершает команду с кодом 1 и сообщением в stderr.

## Эксперимент с Kestrel

При выборе `--transport kestrel` команды для документов, запросов, агентов, определений полей и ZIP обращаются к именованным HTTP-обработчикам ноды. CLI принимает URL зарегистрированной формы, исходный текст запроса и локальный ZIP. Тот же транспорт направляет `btc files`, `btc upload` и `btc download` в прямой файловый API на .NET. По умолчанию он работает с `x-local://data_local/` и требует полной роли администратора. `btc objects apply` обращается к отдельному .NET API. Для предпросмотра подходит локальный XML, для записи он должен совпадать с декларацией из активной поставки. `btc exec` напрямую запускает установленную ревизию скрипта по SHA-256. `push` и auto-push в `dev` напрямую отправляют дерево внутри настроенного файлового корня. Для произвольного локального скрипта и выкладки модулей с reinit укажите `--transport soap`. [Сборка компонента, примеры команд и проверка на стенде](../dotnet/probes/HttpMapping/Cli/README.md).

## Разработка CLI

[Внутренняя архитектура и причины](https://github.com/BorisType/BorisType/blob/main/refs/cli/README.md).
В checkout используйте Node/pnpm из root pins, `pnpm install --frozen-lockfile`
и `pnpm exec turbo run build`. Package README не требует наличия этого checkout
для установки опубликованного CLI.
