# Работа с HCM через btc

Примеры соответствуют CLI 0.2.0-alpha.0. Запускай их из каталога
с `btconfig.properties`. Проверь хост, порт, HTTPS и учётную запись,
не выводя пароль. Для скриптов проверяй код выхода, JSON из stdout
и предупреждения в stderr по отдельности.

## Проверить подключение

- `btc transport status --json` проверяет поколение Kestrel без установки
  даже при выбранном SOAP. Запрос может загрузить уже установленную DLL.
  Проверь поле `status`. Для `missing` код выхода может быть успешным.
  При `active` сравни `transportId`, `buildId` и сведения о перезапуске.
- Серверные команды по умолчанию используют Kestrel. Режим `auto` разрешает
  установку недостающего поколения. Для диагностики без автоматической установки
  используй `btc system info --transport-install manual --json`.
  Для команды с поддержкой SOAP можно указать `--transport soap`.
  `btc files`, `btc cache` и `btc resources inspect` требуют Kestrel.
  При `transport=soap` в проекте укажи
  `--transport kestrel --transport-install manual` для уже установленного поколения.
  `btc upload` и `btc download` работают и по SOAP.
  Установка транспорта и перезапуск ноды меняют окружение стенда.

## Отправить проект

`btc push` передаёт всё готовое дерево `dist/` и запускает инициализацию.
Сначала проверь результат [сборки и линковки](build.md), включая компоненты
и служебные объекты. Для HTTPS укажи `--https` явно даже при `https=true`
в файле, например `btc push --https --host hcm.example --port 443`.
Если инициализация завершилась ошибкой или ответ потерян, до повтора
сверь доставленные файлы и состояние модулей на целевой ноде.

## Проверить изменение на копии страницы

В примере Bash `source_id` — точная десятичная строка, `code` — новый код,
свободный среди типов страниц и режимов блоков. Копирование создаёт документы.

```sh
page=$(btc page-types copy "$source_id" --code "$code") || exit 1
btc page-types tree "$page" --json
```

Проверь ID новой страницы, её блоков, `issues` и поле `incomplete`. Для
изменения скопируй `revision` прочитанного дерева в переменную `revision`.
Подготовь одно изменение в `change.json`, например перенос блока с ID
из этой копии в корень `{"action":"move","blockId":"<ID блока>","zone":"main","position":1}`.

```sh
btc page-types edit "$page" --if-match "$revision" --change - --json < change.json
```

Проверь `status`, `verified` и перечитай дерево. При частичной записи или
потере ответа сначала выясни, какие документы сохранились. Если создание
копии прервалось, проверь страницу и блоки по коду перед новым вызовом.
При расхождении с порталом сравни обычный URL с `lpe_preview=1` и выполни
`btc cache page "$page" --json` на нужной ноде. Без `--evict` команда
только сравнивает кеш с сохранённой сборкой.

[Подключение и команды](https://github.com/BorisType/BorisType/blob/25f41da3/docs/reference/cli/index.md) ·
[Публикация](https://github.com/BorisType/BorisType/blob/25f41da3/docs/reference/cli/push.md) ·
[Редактирование страницы](https://github.com/BorisType/BorisType/blob/25f41da3/docs/reference/cli/page-types-edit.md)
