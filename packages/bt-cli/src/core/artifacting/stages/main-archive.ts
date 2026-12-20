import * as path from "path";
import { logger } from "../../logger";
import { createZipArchive } from "../utils/zip";
import type { ArtifactContext } from "../types";

/**
 * Stage 2: Создание полного архива дистрибуции
 *
 * Создаёт main.zip со всем содержимым dist
 *
 * @param ctx - Контекст artifact pipeline
 * @returns Обновлённый контекст с путём к архиву
 */
export async function stageMainArchive(ctx: ArtifactContext): Promise<ArtifactContext> {
  logger.info("📦 Stage: Create Archive");

  const archiveName = "main.zip";
  const archivePath = path.join(ctx.artifactPath, archiveName);

  logger.info(`  → Создание архива: ${archiveName}`);

  await createZipArchive(archivePath, ctx.distPath);

  logger.info(`  ✓ Создан: ${archiveName}`);

  return {
    ...ctx,
    archivePath,
  };
}
