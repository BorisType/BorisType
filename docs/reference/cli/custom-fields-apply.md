# btc custom-fields apply

Применить одну [XML-декларацию полей и страниц](../../guides/custom-fields-xml.md) из проекта.

```text
btc custom-fields apply <file> [--dry-run] [--if-match <revision>] [--json]
```

Путь `custom-fields/<тип>/common.xml` выбирает общие поля. Для индивидуального шаблона передайте `custom-fields/<владелец>/<ID>.xml`. Владельца проверяет HCM. Пропущенные поля, страницы и свойства сохраняются.

```sh
btc custom-fields apply custom-fields/subdivision/common.xml --dry-run --json
btc custom-fields apply custom-fields/subdivision/common.xml --if-match "$revision"
```

`--dry-run` проверяет изменения без сохранения. `--if-match` требует совпадения с ранее прочитанной ревизией общего реестра. Даже без этого параметра CLI читает текущую ревизию перед отправкой изменений. `--json` выводит определение и результат применения, включая `changed`, `dryRun` и `writeStatus`. При неизвестном исходе записи перечитайте область через [`custom-fields get`](./custom-fields-get.md).

Для `<subdivision bt-mode="ignore"/>` команда возвращает `status: ignored` без подключения к HCM, проверки ревизии или изменения реестра. Чтобы отключить уже поставленную декларацию, [поставьте изменённый файл](../../guides/custom-fields-xml.md). Режим `trash` для полей запрещён.

[Параметры подключения и транспорта](./#connection) · [`btc custom-fields pull`](./custom-fields-pull.md) · [`btc custom-fields patch`](./custom-fields-patch.md) · [Все команды](./)
