# Система линковки (Linking)

Команда `btc link` собирает готовые файлы и BT dependencies в `dist/`.
Компиляция выполняется отдельной командой.

## Как работает линковка

Непустой `btconfig.json#linking.packages` задаёт список пакетов. Секция `linking`
без массива переопределяет пути текущего пакета. Без неё используется текущий
executable BT пакет из `package.json`.

## Проект из XML

Для [объектов с фиксированными ID](./startup-objects.md) и [настраиваемых полей](./custom-fields-xml.md) достаточно `package.json` и каталогов `objects/` или `custom-fields/`. В проекте из одних XML выполните `npx btc link --clean --external-runtime`. Компиляция TypeScript для него не нужна.

У общего набора линковщик сохраняет относительные пути под `dist/wt/bt-startup-objects/`. У компонента его XML попадают в `dist/components/<ws:name>/bt-startup-objects/` и применяются перед пользовательским кодом инициализации. После правки исходных XML повторите полную линковку.

## Одиночный пакет (без btconfig.json)

```json
{
  "name": "my-app",
  "version": "1.0.0",
  "ws:name": "my-app",
  "ws:package": "standalone",
  "ws:root": "./wt/my-app"
}
```

`ws:name` обязателен. Для standalone `ws:root` опционален, default —
`./wt/<ws:name>`. В этом примере копируются готовые файлы пакета.
При наличии `main` генерируется загрузчик, который ожидает совместимую
точку входа. Для вывода `bare` предусмотрите собственную инициализацию при
необходимости автоматического запуска.

```sh
npx btc build --include-non-ts-files
npx btc link --clean
```

## Multi-package режим

```json
{
  "linking": {
    "packages": [{ "name": "backend" }, { "name": "frontend", "source": "./frontend/dist", "target": "./wt/frontend" }]
  }
}
```

`backend` — BT пакет со своим `package.json` и готовым `build/`; `frontend` —
обычный каталог. `source` задан относительно корня проекта, `target` — внутри
`dist/`. Каталог из `name` должен существовать и при явном `source`.
Top-level `packages` map не поддерживается.
Соберите каждый пакет отдельно, затем выполните `btc link` из корня.
Подробные defaults и root-only форма — в [btconfig.json](../reference/btconfig).

## Процесс линковки

1. Находит system dependencies корневого проекта и копирует их готовый `build/`.
2. В порядке конфигурации копирует пользовательские пакеты/статические директории.
3. Для standalone/component копирует распознанные library dependencies и создаёт
   initialization/metadata. Executables из `.executables.json` участвуют в filemap.
4. Пишет `source/api_ext.xml`, если собраны API entries: system standalone перед
   пользовательскими standalone. Component имеет отдельные `spxml/` файлы.

Прикладные зависимости не сортируются топологически; нужный порядок задаётся
конфигурацией. System-пакеты должны уже содержать свою инициализацию.

## CLI опции

| Опция                        | Действие                                  | Default     |
| ---------------------------- | ----------------------------------------- | ----------- |
| `--clean`                    | Удаляет `dist/` и `.btc/` перед линковкой | Выключено   |
| `--no-cache`                 | Не использует dependency cache            | Кэш включён |
| `--linking-system-as <mode>` | `component` или `standalone`              | `component` |
| `--external-runtime`         | Пропускает автообнаруженные system-пакеты | Выключено   |

Если код пакета использует `bt-runtime`, при `--external-runtime` поставьте подходящую версию отдельно. Для повторной поставки после удаления или переименования файлов очистите каталог сборки и выполните `link --clean`. Это очистит локальную копию. Чтобы ранее установленный XML перестал применяться при [публикации поверх существующей установки](./push-deploy.md), поставьте `bt-mode="ignore"` по прежнему пути.

### Режимы линковки system пакетов

| Режим        | Путь                                                   | api_ext.xml    |
| ------------ | ------------------------------------------------------ | -------------- |
| `component`  | `components/<ws:name>`                                 | Не добавляется |
| `standalone` | `ws:root` (обязателен для найденной system dependency) | Из metadata    |

## Итоговая структура dist/

```text
dist/
├── components/
│   ├── bt-runtime/
│   └── my-component/
│       ├── package.json
│       └── spxml/
├── wt/backend/
│   ├── index.js
│   ├── init.xml
│   ├── .filemap.json
│   └── node_modules/
└── source/api_ext.xml
```

Не все файлы обязательны: init зависит от metadata, filemap — от executables.
[Типы пакетов](../reference/package-types) описывают эти условия.

## Filemap (.filemap.json)

Generated `.filemap.json` сопоставляет executable keys с целевыми URL.
Вручную полагаться на формат ключа как публичный API не следует: CLI compiler и
линкер сейчас расходятся в нормализации source/output paths; это известный
дефект executable mapping. Работу исполняемого объекта подтверждают проверка ключа, целевого URL и вызова. Проверяйте конкретный generated key/URL и вызов.

## api_ext.xml

Общий файл `dist/source/api_ext.xml` содержит entries standalone и system в
standalone mode. Component и library туда не добавляются.
`ws:apiext` задаёт имя и libs явно; без него `main` standalone создаёт entry
на `init.xml`. Если нового набора API entries нет, старый `api_ext.xml` может
сохраниться. Отдельно: при удалении пакета или смене его `ws:name`/target старый
каталог и файлы остаются в `dist`, даже если другие пакеты продолжают линковаться.
Перед поставкой используйте `link --clean` и актуальный compiler output.

## Копирование node_modules

Копируются только пакеты с точным `ws:package: "library"`; обычная npm-зависимость
не становится совместимой с BorisScript от установки. Legacy `lib` нормализуется
для типа пакета, но текущий dependency copier его не распознаёт.
Поддержаны scoped names и symlinks; вложенные libraries копируются рекурсивно.
Library должна содержать готовые файлы в форме, ожидаемой вашим import runtime.
Линковщик не компилирует её TS и не превращает npm JavaScript в BorisScript.

### Кэширование

`.btc/linking-cache.json` хранит hash ближайшего `pnpm-lock.yaml`/`package-lock.json`
и content hashes локальных библиотек. Поиск lockfile поднимается до workspace
root; без него используется hash `package.json`.
Локальной считается symlink-библиотека с realpath **вне `node_modules`**.
`file:` dependency внутри pnpm store не получает гарантии content invalidation.

Удаление `dist/` без удаления кэша, изменение target или nested dependency при
неизменном lockfile могут оставить неполную/старую копию. Удаление последней
library также не очищает старую копию автоматически. `link --clean` пересоздаёт
и output, и кэш; `--no-cache` само по себе не очищает произвольные старые файлы.
[Причины и подтверждённые границы](https://github.com/BorisType/BorisType/blob/main/refs/cli/linking-and-cache.md).

## Примеры использования

Одиночный BT пакет использует `package.json` выше. Для multi-package сначала
соберите backend и frontend их собственными командами, затем из корня:

```sh
npx btc link --clean
npx btc artifact --clean
```

Для поставки отдельных XML вместе с кодом см. [служебные объекты при запуске HCM](./startup-objects).

## Справочник конфигурации

- [btconfig.json](../reference/btconfig)
- [Типы пакетов](../reference/package-types)
- [Dev mode и ограничения incremental link](./dev-mode)
