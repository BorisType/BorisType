// Both installed functions use the same typed value projection.
import { readFile, writeFile } from "node:fs/promises";

const resources = new URL("../../../../ws-client/resources/", import.meta.url);
const template = await readFile(new URL("xquery.bs", resources), "utf8");
const projection = await readFile(new URL("value-projection.bs", resources), "utf8");
const execute = (await readFile(new URL("execute.bs", resources), "utf8")).replace("${projectionSource}", () => projection);
const parts = { queryLiteral: "query", maxRows: "limit", projectionSource: projection };
const body = template.replace(/\$\{(queryLiteral|maxRows|projectionSource)\}/g, (_, key) => parts[key]);
const library = `function BtInitialize() { return 'xquery.bs'; }
function BtQueryJson(query, limit) {
    try {
        var result = BtQueryRows(query, limit);
        BtJsonValue(result.rows);
        return EncodeJson(result);
    }
    catch (err) { return EncodeJson({error:StrLeftCharRange(String(err), 2000)}); }
}
function BtExecuteJson(_execSource) {
${execute}
}
// Tag integer, undefined and non-finite real values before JSON serialization.
function BtJsonValue(value) {
    var kind = DataType(value);
    if (kind == 'integer') return {integer:StrSignedInt(value)};
    if (kind == 'undefined') return {special:'undefined'};
    if (kind == 'real' && value - value != 0) {
        var spelling = StrLowerCase('' + value);
        if (spelling == 'nan' || spelling == '-nan') return {special:'NaN'};
        if (spelling == 'inf' || spelling == 'infinity') return {special:'Infinity'};
        if (spelling == '-inf' || spelling == '-infinity') return {special:'-Infinity'};
        throw 'Unsupported non-finite real representation';
    }
    if (kind == 'object') {
        var items = ObjectType(value) == 'JsArray' ? value : value.entries;
        var i;
        for (i = 0; i < ArrayCount(items); i++) items[i] = BtJsonValue(items[i]);
    }
    return value;
}
function BtQueryRows(query, limit) {
${body}
}
`;
await writeFile(process.argv[2], library);
