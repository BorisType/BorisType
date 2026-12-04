// Render the same projection and row bounds as the SOAP helper into an installed Datex function.
import { readFile, writeFile } from "node:fs/promises";

const resources = new URL("../../../../ws-client/resources/", import.meta.url);
const template = await readFile(new URL("xquery.bs", resources), "utf8");
const projection = await readFile(new URL("value-projection.bs", resources), "utf8");
const parts = { queryLiteral: "query", maxRows: "limit", projectionSource: projection + "\n_btValueJsonScalars = true;" };
const body = template.replace(/\$\{(queryLiteral|maxRows|projectionSource)\}/g, (_, key) => parts[key]);
const library = `function BtQueryJson(query, limit) {
    try { return EncodeJson(BtQueryRows(query, limit)); }
    catch (err) { return EncodeJson({error:StrLeftCharRange(String(err), 2000)}); }
}
function BtQueryRows(query, limit) {
${body}
}
`;
await writeFile(process.argv[2], library);
