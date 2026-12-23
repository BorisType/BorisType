/**
 * Загрузка dist на WSHCM сервер
 *
 * @module core/pushing/upload
 */

import { Evaluator, WshcmUploader, type UploadProgressCallback } from "@boristype/ws-client";
import { logger } from "../logger";
import { startupLoaderPath } from "../startup-object-library";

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
  dryRun = false,
): Promise<string[]> {
  const uploader = new WshcmUploader({
    evaluator,
    path: distPath + "/*",
    destination: "x-local://",
    rejectSpecialEntries: true,
  });
  const plan = await uploader.prepareIncremental(dryRun);
  const { changed, files, bytes } = plan;
  logger.info(`Changed ${changed}/${files.length} files (${bytes} bytes), unchanged ${files.length - changed}`);
  if (dryRun) {
    for (const file of files) {
      if (file.action !== "unchanged") logger.info(`${file.action} ${JSON.stringify(file.relative)} (${file.size} bytes)`);
    }
    return [];
  }
  if (!changed) return [];
  try {
    await uploader.upload(onProgress ?? ((uploaded, total) => logger.info(`📦 Progress: ${((uploaded / total) * 100).toFixed(2)}%`)));
    const urls = await uploader.finish();
    logger.info(`✅ Uploaded ${urls.length} file(s)`);
    if (files.some((file) => file.action === "update" && file.relative.endsWith("/" + startupLoaderPath)))
      logger.warning("Startup loader.js changed. Restart HCM to load the new code. The running server may still use the cached version.");
    return urls;
  } catch (error) {
    await uploader.cancel().catch(() => {});
    throw error;
  }
}
