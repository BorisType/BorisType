import * as fs from "node:fs";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { logger } from "../../logger";
import type { ZipOptions } from "../types";

function addDirectory(archive: ZipFile, directory: string, prefix: string, compressionLevel: number): void {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const source = path.join(directory, item.name);
    const name = path.posix.join(prefix, item.name);
    if (item.isFile()) {
      archive.addFile(source, name, { compressionLevel });
    } else if (item.isDirectory() || (!prefix && item.isSymbolicLink() && fs.statSync(source).isDirectory())) {
      // Каталоги первого уровня, включая ссылки на них, задают только префикс.
      // Вложенные ссылки храним как ссылки, чтобы не зациклить обход.
      if (prefix) {
        const { mode, mtime } = fs.lstatSync(source);
        archive.addEmptyDirectory(name, { mode, mtime });
      }
      addDirectory(archive, source, name, compressionLevel);
    } else if (item.isSymbolicLink()) {
      const { mode, mtime } = fs.lstatSync(source);
      const target = path.relative(directory, path.resolve(directory, fs.readlinkSync(source))) || ".";
      archive.addBuffer(Buffer.from(target), name, { mode, mtime, compress: false });
    } else {
      logger.warning(`Пропущен неподдерживаемый тип файла: ${source}`);
    }
  }
}

/** Создаёт ZIP с содержимым каталога без внешнего префикса dist/. */
export async function createZipArchive(archivePath: string, directory: string, options: ZipOptions = {}): Promise<void> {
  const archive = new ZipFile();
  const output = fs.createWriteStream(archivePath);
  const completed = pipeline(archive.outputStream, output);
  // Ошибки чтения исходных файлов yazl передаёт через ZipFile.
  archive.on("error", (error) => output.destroy(error));
  try {
    addDirectory(archive, directory, "", options.compressionLevel ?? 9);
    archive.end();
  } catch (error) {
    output.destroy(error instanceof Error ? error : new Error(String(error)));
  }
  await completed;
}
