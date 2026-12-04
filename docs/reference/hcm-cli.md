# Работа со стендом через btc

`btc` берёт адрес, учётную запись и транспорт из `btconfig.properties` текущего проекта. Их можно переопределить флагами команды. По умолчанию используется SOAP. Для `--transport kestrel` обновите экспериментальный компонент и перезапустите ноду. Справка по каждому действию доступна через `--help`. [Настройки подключения](./btconfig-properties.md)

## Найти и изменить документ

```sh
btc objects types --kind object --object-type cost_center
btc objects form x-local://wtv/wtv_cost_center.xmd --out cost_center.xmd
printf '%s\n' 'for $c in cost_centers return $c/Fields("id","name")' | btc xquery --max-rows 5 --json
btc objects get "$id" --out original.xml --json
btc objects patch "$id" --from patch.xml --dry-run
btc objects patch "$id" --from patch.xml --if-match "$revision" --json
```

Подставьте десятичный ID из запроса и `revision` из результата `get --json`. Ревизия учитывает XML документа, URL формы и её развёрнутую схему. Одноразовая команда сама читает документ перед изменением. `--if-match` дополнительно связывает запись с ранее выгруженной версией. WebSoft допускает гонку с другим редактором между последней сверкой и сохранением.

| Действие                                   | Результат                                                                                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `objects types`, `objects data-types`      | Страница реестра типов или связей. Используйте `--offset` и `--limit`. Для связей `--object-type` ищет с обеих сторон, `--primary-object-type` и `--secondary-object-type` задают сторону. |
| `objects get <id>`, `objects form <url>`   | XML в stdout. `--out <path>` создаёт новый локальный файл, с `--json` выводятся метаданные. Загрузка установленной XMD может выполнить код формы.                                          |
| `objects patch <id> --from <xml>`          | Применяет переданные поля к существующему документу. `--dry-run` возвращает предварительный результат. Для ввода из stdin используйте `--from -`.                                          |
| `objects create --form <url> --from <xml>` | Создаёт документ с новым ID и возвращает результат повторного чтения.                                                                                                                      |
| `objects replace <id> --from <xml>`        | Заменяет документ целиком. Пропущенные поля могут сброситься.                                                                                                                              |
| `objects trash <id>`                       | Перемещает документ в корзину. `replace` и `trash` также принимают `--if-match`.                                                                                                           |

Для деклараций в проекте `objects apply` определяет тип и фиксированный ID по пути файла и поддерживает создание при отсутствии документа. [Декларации при запуске](../guides/startup-objects.md)

При прямом чтении через Kestrel `objects get` берёт URL формы из документа. Разовый `objects form <url>` принимает только зарегистрированные формы. При перечислении типов сведения о поддержке настраиваемых полей появляются, когда обработчик может прочитать XMD. Если нельзя прочитать форму зарегистрированного каталога, перечисление каталогов завершается ошибкой. Для списка одних документов укажите `--kind object`.

## Запросы, агенты и настраиваемые поля

```sh
btc xquery --file query.xq --max-rows 50 --json
btc agents run "$agent_id" --object-id "$id" --params '{"mode":"check"}' --wait 5000 --json
btc custom-fields list request --limit 20
btc custom-fields get request_type --template-id "$request_type_id" --json
btc custom-fields patch request_type --template-id "$request_type_id" --ops - --dry-run < operations.json
```

- `xquery` принимает файл или stdin, включая запросы с префиксом `sql:`. В JSON есть `rows`, `returnedRows` и признак усечения. Integer выводятся точными десятичными строками. Лимит строк ограничивает ответ, стоимость самого запроса определяет стенд.
- `agents run` запускает существующего серверного агента. Обычный ответ — `accepted`. С `--wait <мс>` возможны `ended` или `wait_timeout`. Таймаут оставляет поток работать. Статус описывает поток, бизнес-результат проверяется отдельно. Для нескольких объектов есть `--object-ids <id...>`.
- `custom-fields list` перечисляет шаблоны выбранного типа. `get` возвращает общую схему или схему записи, указанной через `--template-id`. `patch` принимает JSON-массив операций и сверяет ревизию. Для проверки ранее прочитанной схемы укажите `--if-match <revision>`. Значения полей документа меняются через `objects patch`. [Операции над полями и страницами](./mcp-custom-fields.md)

## Пакеты объектов

```sh
btc packages export --ids ids.txt --out transfer.zip
btc packages inspect transfer.zip --limit 20
btc packages import transfer.zip --ids selected.txt --json
btc packages status "$operation_id" --json
```

Файл ID содержит один десятичный ID на строку или JSON-массив строк. Для stdin используйте `--ids -`. Можно экспортировать сохранённую схему через `--schema <id>` или включить определения полей выбранных типов через `--custom-templates <type...>`. Путь ZIP разрешается по правилам SDK с корнем текущего проекта. Для вывода требуется новое имя.

Импорт сам проверяет архив на целевой ноде. По умолчанию импортируются объекты всего архива, независимо от показанной страницы просмотра. Выборку ограничивают `--ids` и `--package-ids`. Для состава с удалениями, ролями, файлами, списками или шаблонами есть отдельные флаги. Перед отправкой импорта CLI печатает UUID в stderr, его можно задать через `--operation-id`. Если ответ потерян, проверьте `packages status` под той же учётной записью на том же стенде до повторной попытки. [Состав, конфликты и квитанции](./mcp-packages.md)

## Файлы

```sh
btc files read x-local://data_local/example.txt --start-line 1 --end-line 20
btc files write x-local://data_local/example.txt --from example.txt
btc files edit x-local://data_local/example.txt --edits '[{"oldText":"before","newText":"after"}]' --dry-run
btc files edit x-local://data_local/example.txt --edits - < edits.json
btc files search x-local://data_local/ --glob '*.txt' --query after --json
```

`list`, `info`, `mkdir`, `move` и `delete` принимают пути позиционными аргументами. `write` создаёт файл. Для замены добавьте `--overwrite`. `edit` и `write --overwrite` читают текущий текст перед изменением и принимают необязательный `--if-match <sha256>` исходных байтов. При изменении хеша команда завершится с ошибкой. Для бинарных файлов и каталогов используйте `upload` и `download`. Вызов `btc files` без подкоманды сохраняет построчный JSON-протокол для последовательности операций одного процесса.

## Маршруты Kestrel

При `--transport kestrel` каждая команда из таблицы обращается сразу к установленному HTTP-компоненту на выбранной ноде. Он проверяет Basic, флаг АРМ и полную роль `admin` на каждом запросе. SDK использует временный evaluator для этих команд только при выборе SOAP.

| Команды                                      | Прямой маршрут под `/api/boristype/v1/` и его контракт                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system info`, `files`, `upload`, `download` | `system/info` читает системный отчёт. `files` обслуживает файловые операции и чанки в настроенном корне.                                                |
| `objects types/data-types/form/get`          | `objects/read` читает документ, зарегистрированную форму или страницу реестра.                                                                          |
| `objects create/patch/replace/trash`         | `objects/mutate` принимает XML и выбранное действие. Сервер сам разбирает вход и сверяет сохранённый снимок. При сохранении WebSoft проставляет автора. |
| `xquery`                                     | `xquery` вызывает XQuery с текстом запроса и лимитом строк.                                                                                             |
| `agents run`                                 | `agents/run` принимает ID существующего серверного агента, контекст объектов и объявленные параметры. Для запуска нужна standalone-нода.                |
| `custom-fields list/get/patch`               | `custom-fields` открывает штатный реестр, при записи сверяет ревизию и проверяет сохранённую версию в БД и кеше ноды.                                   |
| `packages export/inspect/import/status`      | `packages` обслуживает состав, передачу чанков, импорт и квитанции под текущей учётной записью. Штатный обработчик пакетов формирует отчёты WebSoft.    |
| `objects apply`, `exec`                      | `objects/apply` применяет проектную декларацию. `scripts/<sha256>` запускает установленную ревизию скрипта.                                             |

Для `objects create` передайте URL зарегистрированной формы документа. Для `patch`, `replace` и `trash` CLI получает форму по ID. При полной замене исходный `doc_info` можно передать или опустить. WebSoft сохраняет автора создания и проставляет текущего редактора.

Команда `btc xquery --file report.xq` передаёт исходный текст в WebSoft. Синтаксис определяют XQuery платформы и СУБД для запросов с префиксом `sql:`. Например, на PostgreSQL можно передать `sql:SELECT code, COUNT(*) AS n FROM dbo.server_agents GROUP BY code`. Лимит строк применяется к результату.

В `custom-fields patch` значения `catalogFilter`, `validationCondition` и `defaultValueFormula` передаются в JSON операции `upsertField`. WebSoft интерпретирует их при использовании поля.

Для переноса передайте локальный архив в `btc packages inspect release.zip` или `btc packages import release.zip`. Сервер сверяет загруженные байты по SHA-256, проверяет структуру ZIP и сопоставляет выбранные объекты с его содержимым. Дополнительные разделы включаются флагами импорта.

Новые команды принимают `--json`. В stdout поступает результат, диагностика идёт в stderr. При ошибке проверяйте код выхода и, для записей, состояние операции в диагностике. Потеря соединения сама по себе не подтверждает отмену.
