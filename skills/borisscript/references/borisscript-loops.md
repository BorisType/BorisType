# Циклы и повторное var в серверном BorisScript

При обходе массива через `for…in` объяви переменную обхода перед циклом.
Временную переменную тоже объяви до цикла. В теле присваивай ей значение на каждой итерации.

Выполняй фрагменты по отдельности. В этой проверке каждый фрагмент
передавали как `code` в отдельный вызов `wshcm_execute`.
Результаты ниже получены на Linux HCM 2025.2.1333, XHTTP, серверный C-runtime.
Все три примера работают с массивом в памяти.

## Ошибка разбора в заголовке

```js
var values = [1, 2];
var total = 0;
for (var value in values) total += value;
return total;
```

`JavaScript syntax error` указывает на строку с `for`. В этой форме цикла убери `var` из заголовка и объяви `value` заранее.

## Повторное объявление в теле

```js
var values = [1, 2];
var value;
var total = 0;
for (value in values) {
  var current = value;
  total += current;
}
return total;
```

Код проходит разбор. На второй итерации выполнение снова доходит до `var current` и завершается с `Variable current already declared`. На массиве из одного элемента эту ошибку легко пропустить.

## Рабочий вариант

```js
var values = [1, 2];
var value;
var current;
var total = 0;
for (value in values) {
  current = value;
  total += current;
}
return total;
```

Результат — `3`. BorisScript перебирает значения `1` и `2`. В JavaScript под Node.js `for…in` перечисляет строковые ключи массива. Проверку в Node.js или JS-реализации BorisScript проводи отдельно от C-runtime.

В классическом `for (var i = 0; i < 2; i++)` одно объявление допустимо. Контрольный цикл со счётчиком в теле выполнился дважды. [Несколько объявлений в классическом for при компиляции](https://github.com/BorisType/BorisType/issues/28) — отдельный случай.

[Работа с массивами в WebSoft](https://wshcm-docs.boristype.dev/news/platform/7143892944618910663.html) · [Пробы на C-runtime](https://github.com/BorisType/BorisType/issues/98)
