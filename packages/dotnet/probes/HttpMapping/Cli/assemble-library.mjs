// MSBuild item lists treat backslashes in BorisScript regexes as path separators.
import { readFileSync, writeFileSync } from "node:fs";

const [destination, ...sources] = process.argv.slice(2);
writeFileSync(destination, sources.map((source) => readFileSync(source, "utf8")).join("\n"));
