# @boristype/bt-cli

CLI `btc` компилирует ограниченное подмножество TypeScript в BorisScript для
WebSoft HCM. Он не гарантирует полную JS/npm-совместимость.

По умолчанию используется `bare`.
[Правила выбора режима](https://boristype.github.io/BorisType/reference/compile-modes).

Для [определений полей и страниц в XML](https://boristype.github.io/BorisType/guides/custom-fields-xml) используйте `btc custom-fields pull <тип>` и `btc custom-fields apply <файл> --dry-run`. Команда `btc link` включает декларации из `custom-fields/` в поставку вместе с `objects/`.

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

Для CI/CD положите определения в `objects/<тип>/<ID>.xml`. Для `ws:package: component` загрузчик и XML поставляются в `components/<ws:name>/` и применяются при инициализации этого компонента. Для standalone и проектов из одних XML используется общий startup. При `push` старые файлы на сервере сохраняются. Чтобы перестать управлять записью, поставьте `<cost_center bt-mode="ignore"/>` по прежнему пути. Для перемещения в корзину используйте `<cost_center bt-mode="trash"/>`. После восстановления записи активный `trash` сработает снова. Для XML настраиваемых полей доступен только `ignore`. [Пример и правила обновления](https://boristype.github.io/BorisType/guides/startup-objects).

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

`btc objects copy <id>` копирует документ в HCM и выводит новый ID. Для типа страницы LPE с его элементами шаблонов используйте `btc page-types copy <id> --code <новый-код> [--name <имя>]`. `btc objects` также читает формы и документы, применяет XML-patch, создаёт, заменяет и перемещает документы в корзину. `xquery` читает запрос из файла или stdin, `agents run` запускает существующего серверного агента. Через `custom-fields` доступны схемы полей, через `packages` — экспорт, просмотр состава, импорт ZIP и проверка квитанции. Для физических файлов через Kestrel доступны `btc files read|write|edit|list|search|info|mkdir|move|delete`. Используйте `--json` для скриптов. [Примеры, флаги и маршруты Kestrel](https://boristype.github.io/BorisType/reference/hcm-cli)

## Сведения о стенде

```sh
btc system info
btc system info --json
btc system info --report > hcm-report.txt
```

Команда показывает версии HCM, ОС, БД и Unibridge, режим запуска и флаги ответившей ноды. С `--json` в stdout поступает один объект SDK с полем `summary`. Флаг `--report` выводит исходный текст из «О программе → Информация о системе» с конфигурациями и исходными переводами строк. При сочетании обоих флагов JSON содержит `summary` и `report`. Ошибка завершает команду с кодом 1 и сообщением в stderr.

## Транспорт HCM

Все команды HCM используют Kestrel. Требуются HCM с .NET 9 и полный администратор. Удалите `transport=soap` из `btconfig.properties` или замените на `transport=kestrel`. Параметр `--transport kestrel` переопределяет старую настройку для одной команды. SOAP нужен только установщику. SDK выбирает свой комплект серверных инструментов по `transportId`. Клиенты с разными комплектами для загрузчика v4 могут работать на одной ноде. Установка соседнего совместимого комплекта сохраняет текущие передачи файлов.

Переход с работающего загрузчика v1, v2 или v3 на v4 требует обновления клиентов и перезапуска ноды. Дождитесь окончания передач. После перезапуска прежние комплекты остаются на диске, их маршруты возвращают HTTP 409 (`incompatible-transport`).

По умолчанию SDK устанавливает недостающее поколение через административный SOAP. Для управляемой установки задайте `transport.install=manual` в `btconfig.properties` или передайте `--transport-install manual`. В этом режиме обычные команды при отсутствии компонента останавливаются до установки.

```sh
btc push --dry-run
btc transport diagnostics --json
btc transport generations --json
btc transport status --json
btc transport install --json
btc system info --transport-install manual --json
```

`status` только читает состояние. `install` явно устанавливает комплект из текущего SDK, в том числе в ручном режиме. В кластере закрепите подключение за одной web-нодой.

- `restart_recommended` в stderr означает, что временная регистрация уже работает. Перезапустите ноду при ближайшей возможности для штатной регистрации. Такой запуск проверен на Linux HCM 2025.2.1333 с ASP.NET Core 9.0.11.
- Если установка вернула `restart_required` или команда остановилась до выполнения с этой ошибкой, перезапустите ноду и проверьте `btc transport status`. Это возможно при миграции со старого компонента, смене загрузчика или отсутствии поддержки горячей регистрации.
- У работающего поколения может быть `status: "active"` и `runtime.restart: "required"`. На диске уже есть новый загрузчик. До планового перезапуска старый продолжает обслуживать это поколение. Успешную команду повторять не нужно.

`btc push --dry-run` показывает план без установки, записи и инициализации. Для управления другим поколением используйте `btc transport disable|enable|prune <generation>`. Сначала проверьте план. Изменения требуют `--apply`, а удаление доступно только после отключения и перезапуска. [Порядок очистки](https://boristype.github.io/BorisType/guides/kestrel#disable).

Физический корень файловых операций определяет WebSoft через `AppDirectoryPath()`. Пути проекта отсчитываются от `x-local://`. Общие файловые операции защищают каталог компонента, состояние установщика и квитанции пакетов. В кластере работа с файлами и установка компонента относятся к ответившей ноде. `push` и auto-push в `dev` загружают только новые и изменённые файлы `dist/` через `WshcmUploader` в `x-local://`. Затем выполняются загрузчик служебных объектов и инициализация модулей. При ошибке активации CLI сообщает об уже состоявшейся загрузке. Ранее выполненные изменения могут сохраниться.

`btc exec diagnostic.bs` читает локальный файл и передаёт код в `POST execute`. Скрипт выполняется в контексте авторизованного запроса. При успехе поле `value` в JSON содержит значение из `return`. При ошибке скрипта команда возвращает JSON с полем `error` и завершается с кодом 1. При потере ответа проверьте результат на стенде перед повтором. [Команды и маршруты](https://boristype.github.io/BorisType/reference/hcm-cli)

## Разработка CLI

[Внутренняя архитектура и причины](https://github.com/BorisType/BorisType/blob/main/refs/cli/README.md).
В checkout используйте Node/pnpm из root pins, `pnpm install --frozen-lockfile`
и `pnpm exec turbo run build`. Package README не требует наличия этого checkout
для установки опубликованного CLI.
