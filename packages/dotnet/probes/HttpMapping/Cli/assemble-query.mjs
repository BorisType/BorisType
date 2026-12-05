// Render the same projection and row bounds as the SOAP helper into an installed Datex function.
import { readFile, writeFile } from "node:fs/promises";

const resources = new URL("../../../../ws-client/resources/", import.meta.url);
const template = await readFile(new URL("xquery.bs", resources), "utf8");
const projection = await readFile(new URL("value-projection.bs", resources), "utf8");
const parts = { queryLiteral: "query", maxRows: "limit", projectionSource: projection };
const body = template.replace(/\$\{(queryLiteral|maxRows|projectionSource)\}/g, (_, key) => parts[key]);
const library = `function BtQueryJson(query, limit) {
    try {
        var result = BtQueryRows(query, limit);
        BtQueryJsonValue(result.rows);
        return EncodeJson(result);
    }
    catch (err) { return EncodeJson({error:StrLeftCharRange(String(err), 2000)}); }
}
// Apply JSON-only type tags to the bounded projection after selecting the same rows as SOAP.
function BtQueryJsonValue(value) {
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
        for (i = 0; i < ArrayCount(items); i++) items[i] = BtQueryJsonValue(items[i]);
    }
    return value;
}
function BtQueryRows(query, limit) {
${body}
}
`;
await writeFile(process.argv[2], library);
