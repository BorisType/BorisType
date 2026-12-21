---
name: borisscript
description: Use when writing or debugging server-side BorisScript in WebSoft HCM, especially for-in loops, variable redeclarations, expression grouping, exceptions, string comparison and signed integers.
---

# Серверный BorisScript

При разборе ошибки уточни среду исполнения. Для примера из TypeScript посмотри
на сгенерированный BorisScript. Проверка в JavaScript не подтверждает поведение
парсера и C-runtime HCM.

- Ранее доступная функция внезапно даёт `No such function` —
  [диагностика вызова](references/expressions-and-errors.md#no-such-function).
- Ошибка разбора `for (var … in …)` или `already declared` на втором проходе —
  [циклы и время жизни переменных](references/borisscript-loops.md).
- Результат выражения или путь через `catch` и `finally` различается между
  средами — [группировка и исключения](references/expressions-and-errors.md).
- Поиск префикса игнорирует регистр, обрезается кириллица или остаются
  неразрывные пробелы — [строки, символы и байты](references/strings.md).
- Отрицательное число выглядит как большое положительное или пропали цифры
  ID — [арифметика, StrSignedInt и формат вывода](references/numbers.md).

Для проверки отдели разбор от исполнения и значение от его печатного вида.
Сначала воспроизведи пример на константах. Для цикла используй хотя бы два
элемента. Если данные пришли из запроса, проверь наличие значения в XML
до форматирования. Сохрани версию, ОС и способ запуска вместе с результатом.
