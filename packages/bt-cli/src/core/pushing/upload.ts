/**
 * Загрузка dist на WSHCM сервер
 *
 * @module core/pushing/upload
 */

import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Evaluator, WshcmUploader, type UploadProgressCallback } from "@boristype/ws-client";
import { logger } from "../logger";

/** Keep the same paths as an installation-root deploy. Validate the complete tree before UploadBegin. */
async function directSource(dist: string, filesRoot: string): Promise<string> {
  const match = /^x-local:\/\/([^?#%@\\:]+?)\/?$/u.exec(filesRoot);
  const segments = match?.[1].split("/");
  if (!segments?.length || segments.some((part) => !part || part === "." || part === ".."))
    throw new Error("Invalid x-local project root returned by Kestrel");
  let directory = dist;
  for (const segment of segments) {
    if (!(await lstat(directory)).isDirectory()) throw new Error("Expected a directory: " + directory);
    const entries = await readdir(directory, { withFileTypes: true });
    const outside = entries.find((entry) => entry.name !== segment);
    if (outside) throw new Error("Cannot deploy " + join(directory, outside.name) + " outside Kestrel file root " + filesRoot);
    directory = join(directory, segment);
  }
  if (!(await lstat(directory)).isDirectory()) throw new Error("Expected a directory: " + directory);
  async function inspect(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.name.includes("\\")) throw new Error("Ambiguous deployment entry: " + path);
      if (entry.isDirectory()) await inspect(path);
      else if (!entry.isFile()) throw new Error("Unsupported deployment entry: " + path);
    }
  }
  await inspect(directory);
  // Registered modules and components require activation through the native deploy flow.
  if (
    segments[0].toLowerCase() === "components" ||
    (segments[0].toLowerCase() === "source" &&
      (await readdir(join(dist, segments[0]))).some((name) => name.toLowerCase() === "api_ext.xml"))
  )
    throw new Error("Kestrel push does not activate components or update the API registry");
  return directory;
}

/**
 * Загружает содержимое dist директории на WSHCM сервер
 *
 * Использует переданный evaluator для всех серверных операций.
 * Lifecycle evaluator-а управляется вызывающим кодом.
 *
 * @param evaluator - инициализированный evaluator
 * @param distPath - путь к папке dist
 * @param onProgress - callback для отслеживания прогресса загрузки
 * @returns массив URL загруженных файлов
 */
export async function uploadDist(
  evaluator: Evaluator,
  distPath: string,
  onProgress?: UploadProgressCallback,
  filesRoot?: string,
): Promise<string[]> {
  if (evaluator.directFileCall && filesRoot === undefined) throw new Error("Direct push requires the configured server file root");
  const source = filesRoot === undefined ? distPath : await directSource(distPath, filesRoot);
  const uploader = new WshcmUploader({ evaluator, path: source + "/*", destination: filesRoot ?? "x-local://" });
  await uploader.prepare();
  try {
    await uploader.upload(onProgress ?? ((uploaded, total) => logger.info(`📦 Progress: ${((uploaded / total) * 100).toFixed(2)}%`)));
    const urls = await uploader.finish();
    logger.info(`✅ Uploaded ${urls.length} file(s)`);
    return urls;
  } catch (error) {
    await uploader.cancel().catch(() => {});
    throw error;
  }
}
