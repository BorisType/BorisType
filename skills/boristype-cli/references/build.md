# От TypeScript до поставки

В BorisType CLI 0.2.0-alpha.0 нужен Node.js 24 или новее. В существующем
проекте сохрани версии из его манифеста и порядок сборки зависимостей.
Для нового npm-проекта с `package.json` можно начать так.

```sh
npm install -D @boristype/bt-cli@0.2.0-alpha.0 @boristype/types@1.0.0-alpha.3 typescript@6.0.3
npx btc init
```

`init` создаёт недостающий `tsconfig.json`. Исходники и настройки подключения
готовятся отдельно. На TypeScript 6.0.3 с `@boristype/types` 1.0.0-alpha.3
добавь в `compilerOptions` созданного файла `"types": ["*"]`, сохранив оба
пути `typeRoots`. В чистом проекте без этой строки сборка сообщала
`Cannot find global type 'Array'` и `Cannot find name 'alert'`.
В существующем проекте проверь собственный список типов перед его изменением.

Пример для `src/index.ts` в режиме по умолчанию.

```ts
/// @bt-mode bare
var message = "Hello from BorisType";
alert(message);
```

## Сборка

Выполни `btc build --compile-mode bare`. Директива файла в первых 30 строках
имеет приоритет над флагом. В этой версии доступен только `bare`. Он сохраняет
сигнатуры функций и прямые вызовы API хоста. Импорты удаляются. Проверь, что
исполняемые функции действительно доступны в месте запуска BorisScript.

При разборе отличий от TypeScript сравни сгенерированный код и порядок
вычислений. Например, скобки в `(20 / 5) / 2` сохраняют нужную группировку
на платформе. Проверка JavaScript на Node.js не проверяет парсер HCM.

Если нет ожидаемого файла, проверь `include`, `exclude`, `rootDir` и
`compilerOptions.outDir` в `tsconfig.json`. Явные пути в команде фильтруют
уже выбранные исходники. Для текстовых ресурсов есть `--include-non-ts-files`.
Проверь код выхода и диагностику. При ошибке возможен частичный вывод,
а после переименования в `build/` может остаться старый файл.

## Линковка

Для пакета с полями `"ws:name": "my-app"`, `"ws:package": "standalone"`
и `"ws:root": "./wt/my-app"` в `package.json` команда `btc link` размещает
готовый `build/index.js` в `dist/wt/my-app/index.js`. Сначала собери
зависимости. Если подозреваешь устаревший кеш пакетов, проверь результат
с `btc link --no-cache`. Флаг `--clean` удаляет прежний `dist/` и кеш,
поэтому учитывай файлы, добавленные вручную.

В минимальном примере без системных пакетов линковщик предупреждает
об их отсутствии. Проверь, какие компоненты нужны приложению на стенде.
Используй `--external-runtime`, только если нужный runtime уже поставляется
отдельно. Выбор `bare` сам по себе этого не гарантирует.

Для локального архива `btc artifact` упаковывает текущее дерево `dist/`
в `artifact/main.zip`, заменяя предыдущий архив. Для переноса документов
через механизм пакетов объектов HCM используется отдельная команда
`btc packages export`. Для отправки самой поставки см. [работу со стендом](stand.md).

[Быстрый старт](https://github.com/BorisType/BorisType/blob/25f41da3/docs/guides/getting-started.md) ·
[Режимы компиляции](https://github.com/BorisType/BorisType/blob/25f41da3/docs/reference/compile-modes.md) ·
[Ограничения BorisScript](https://github.com/BorisType/BorisType/blob/25f41da3/docs/reference/borisscript-constraints.md)
