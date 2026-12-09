---
"@boristype/ws-client": minor
"@boristype/bt-cli": minor
"@boristype/mcp-server": minor
---

`api.execute`, `btc exec` и `wshcm_execute` теперь проецируют целый XML-документ так же, как его `TopElem`, включая документы внутри массивов и объектов. Чтобы получить XML-текст, верните `doc.TopElem.GetXml()`.

Удалены экспериментальная функция `print(value)` и поля ответа `output` и `outputTruncated`. Перенесите нужные вызывающей стороне значения в `return`. Скрипт возвращает `{ok:true,value}` при успехе и `{ok:false,error:{phase,message}}` при ошибке выполнения или проекции результата.
