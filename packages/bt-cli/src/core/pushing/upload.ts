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
async function checkTree(directory: string): Promise<void> {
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
export async function uploadDist(evaluator: Evaluator, distPath: string, onProgress?: UploadProgressCallback): Promise<string[]> {
  if (evaluator.directFileCall) await checkTree(distPath);
  const uploader = new WshcmUploader({ evaluator, path: distPath + "/*", destination: "x-local://" });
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
