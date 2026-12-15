# btc objects create

Создать документ по форме с ID, который назначит платформа.

```text
btc objects create --from <file> --form <url> [опции]
```

## Параметры

| Параметр                | Назначение                                        |
| ----------------------- | ------------------------------------------------- |
| `--json`                | Вывести структурированный результат в stdout.     |
| `--from <file>` (обяз.) | Локальный файл UTF-8 или `-` для чтения из stdin. |
| `--form <url>` (обяз.)  | URL формы XMD для создаваемого объекта.           |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
printf '%s\n' '<cost_center><code>training</code><name>Обучение</name></cost_center>' > center.xml
btc objects create --form x-local://wtv/wtv_cost_center.xmd --from center.xml --json
```

Подготовьте XML с правильным корнем и обязательными для этой формы значениями. Входной XML должен быть без ID. Чтобы проверить структуру, сначала прочитайте форму.

При успехе сохраните десятичный `id` из ответа. Также доступны `writeStatus`, `formUrl`, `root` и перечитанный `xml`. Если ответ потерян, найдите документ по коду перед повтором. Ещё один вызов может создать дубликат.

## Связанные страницы

[`btc objects form`](./objects-form.md) · [`btc objects get`](./objects-get.md) · [`btc objects apply`](./objects-apply.md) · [`wshcm_save_object`](../mcp/wshcm_save_object.md) · [Все команды](./)
