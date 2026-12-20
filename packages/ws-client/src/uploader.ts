import * as fs from "fs";
import * as path from "path";
import type { WshcmEvaluator } from "./hcm/types.js";
import { z } from "zod";

function uploadEntryName(name: string): string {
  if (name.includes("\\")) throw new Error("Backslash in upload entry name: " + name);
  return name;
}

/**
 * Описание файла для загрузки
 */
class FileDescription {
  /** Абсолютный путь к файлу */
  path: string;
  /** Относительный путь от базовой директории */
  relative: string;
  /** Размер файла в байтах */
  size: number;

  constructor(filePath: string, basePath: string) {
    this.path = filePath;
    this.relative = path.relative(basePath, filePath).split(path.sep).join("/");
    this.size = fs.statSync(filePath).size;
  }
}

/**
 * Информация о чанке файла
 */
class ChunkInfo {
  /** Путь к файлу */
  path: string;
  /** Начало чанка в файле (байты) */
  chunkStart: number;
  /** Конец чанка в файле (байты) */
  chunkEnd: number;
  constructor(filePath: string, chunkStart: number, chunkEnd: number) {
    this.path = filePath;
    this.chunkStart = chunkStart;
    this.chunkEnd = chunkEnd;
  }
}

/**
 * Callback для отслеживания прогресса загрузки
 * @param uploadedBytes - количество загруженных байт
 * @param totalBytes - общий размер всех файлов
 */
export type UploadProgressCallback = (uploadedBytes: number, totalBytes: number) => void;

/**
 * Опции для создания загрузчика
 */
export interface WshcmUploaderOptions {
  /** Evaluator для выполнения кода на сервере (lifecycle управляется снаружи) */
  evaluator: WshcmEvaluator;
  /** Путь к загружаемому файлу или директории */
  path: string;
  /** Путь назначения на сервере */
  destination: string;
  /** Размер чанка в байтах (по умолчанию 4MB) */
  chunkSize?: number;
  /** Reject symlinks and other special entries when deploying a complete tree. */
  rejectSpecialEntries?: boolean;
}

/**
 * Загрузчик файлов для WSHCM
 *
 * Позволяет загружать файлы и директории на сервер WebSoft HCM
 * с разбиением на чанки и последующей сборкой на сервере.
 *
 * @example
 * ```typescript
 * const evaluator = client.createEvaluator();
 * await evaluator.initialize();
 *
 * const uploader = new WshcmUploader({
 *   evaluator,
 *   path: './myfile.txt',
 *   destination: 'x-local://wt/uploaded/',
 *   chunkSize: 4 * 1024 * 1024 // 4MB
 * });
 *
 * await uploader.prepare();
 * await uploader.upload((uploaded, total) => {
 *   console.log(`Progress: ${(uploaded / total * 100).toFixed(2)}%`);
 * });
 * const urls = await uploader.finish();
 *
 * await evaluator.close();
 * ```
 */
export class WshcmUploader {
  private evaluator: WshcmEvaluator;
  private uploadId?: string;
  private offset = 0;
  private chunkSize: number;

  private uploadPath: string;
  private destination: string;

  private rejectSpecialEntries: boolean;
  private totalSize = 0;

  /** Имя для UploadBegin (пустое для glob режима) */
  private uploadName: string = "";

  private files: FileDescription[] = [];

  /**
   * Создает новый загрузчик файлов
   *
   * Lifecycle evaluator-а управляется вызывающим кодом —
   * uploader не вызывает evaluator.close().
   */
  constructor(options: WshcmUploaderOptions) {
    this.evaluator = options.evaluator;
    this.uploadPath = options.path;
    this.destination = options.destination;
    this.rejectSpecialEntries = options.rejectSpecialEntries ?? false;
    this.chunkSize = options.chunkSize ?? 4 * 1024 * 1024;
    if (!Number.isSafeInteger(this.chunkSize) || this.chunkSize <= 0) throw new RangeError("chunkSize must be a positive integer");
  }

  /**
   * Подготавливает загрузку: сканирует файлы, создает структуру на сервере
   *
   * Поддерживаемые форматы path:
   * - `file.txt` — загрузка одного файла
   * - `dir/` — загрузка директории (как вложенная папка)
   * - `dir/*` — загрузка содержимого директории (без вложенной папки)
   */
  async prepare(): Promise<void> {
    if (this.uploadId) throw new Error("An upload is already active");
    this.files = [];
    const contents = this.uploadPath.endsWith("/*") || (path.sep === "\\" && this.uploadPath.endsWith("\\*"));
    const selected = contents ? this.uploadPath.slice(0, -2) : this.uploadPath;
    if (!selected) throw new Error("Expected an upload source");
    const source = this.rejectSpecialEntries ? path.resolve(selected) : selected;
    this.uploadName = contents ? "" : uploadEntryName(path.basename(source));
    const stats = this.rejectSpecialEntries ? fs.lstatSync(source) : fs.statSync(source);
    if (contents && !stats.isDirectory()) throw new Error("Glob pattern requires a directory: " + source);
    const basePath = contents ? source : path.dirname(source);
    if (stats.isDirectory()) {
      this.scanDirectory(source, basePath);
    } else if (stats.isFile()) {
      this.files.push(new FileDescription(source, basePath));
    } else {
      throw new Error("Unsupported upload entry: " + source);
    }

    // Сортируем файлы по размеру (от меньших к большим) для эффективного батчинга
    this.files.sort((a, b) => a.size - b.size);

    // Вычисляем общий размер
    this.totalSize = this.files.reduce((sum, file) => sum + file.size, 0);

    if (this.chunkSize > 4 * 1024 * 1024) throw new RangeError("Direct upload chunks cannot exceed 4 MiB");
    const result = await this.evaluator.directFileCall("UploadBegin", this.destination, {
      name: this.uploadName,
      kind: contents ? "contents" : stats.isDirectory() ? "directory" : "file",
      files: this.files.map(({ relative, size }) => ({ relative, size })),
    });
    this.uploadId = z.object({ id: z.uuid() }).parse(result).id;
    this.offset = 0;
  }

  /**
   * Загружает файлы на сервер по частям (чанкам)
   * Мелкие чанки группируются в батчи для оптимизации
   * @param callback - функция для отслеживания прогресса
   */
  async upload(callback?: UploadProgressCallback): Promise<void> {
    const chunks: ChunkInfo[] = [];

    // Создаем список всех чанков (файлы уже отсортированы по размеру)
    for (const file of this.files) {
      this.chunksFromFile(file, chunks);
    }

    // Группируем чанки в батчи
    const batches = this.batchChunks(chunks);

    let uploadedBytes = 0;

    // Загружаем батчи
    for (const batch of batches) {
      uploadedBytes += await this.uploadBatch(batch);

      if (callback) {
        callback(uploadedBytes, this.totalSize);
      }
    }
  }

  /**
   * Финализирует загрузку: собирает чанки и перемещает файлы в целевую директорию
   * @returns массив URL загруженных файлов
   */
  async finish(): Promise<string[]> {
    if (!this.uploadId) throw new Error("Upload has not been prepared");
    const result = await this.evaluator.directFileCall("UploadFinish", this.destination, { id: this.uploadId });
    this.uploadId = undefined;
    return z.array(z.string()).parse(result);
  }

  /**
   * Сканирует директорию рекурсивно и добавляет файлы в список
   */
  private scanDirectory(dirPath: string, basePath: string): void {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dirPath, uploadEntryName(entry.name));

      if (entry.isDirectory()) {
        this.scanDirectory(fullPath, basePath);
      } else if (entry.isFile()) {
        const fileDesc = new FileDescription(fullPath, basePath);
        this.files.push(fileDesc);
      } else if (this.rejectSpecialEntries) {
        throw new Error("Unsupported upload entry: " + fullPath);
      }
    }
  }

  /**
   * Разбивает файл на чанки
   */
  private chunksFromFile(file: FileDescription, chunks: ChunkInfo[]): void {
    for (let start = 0; start < file.size; start += this.chunkSize) {
      const end = Math.min(start + this.chunkSize, file.size);
      chunks.push(new ChunkInfo(file.path, start, end));
    }
  }

  /**
   * Группирует чанки в батчи для оптимизации загрузки
   * Суммарный размер данных в батче не превышает chunkSize
   */
  private batchChunks(chunks: ChunkInfo[]): ChunkInfo[][] {
    const batches: ChunkInfo[][] = [];
    let currentBatch: ChunkInfo[] = [];
    let currentSize = 0;

    for (const chunk of chunks) {
      const chunkSize = chunk.chunkEnd - chunk.chunkStart;

      // Если батч переполнится — закрываем его
      if (currentSize + chunkSize > this.chunkSize && currentBatch.length > 0) {
        batches.push(currentBatch);
        currentBatch = [];
        currentSize = 0;
      }

      currentBatch.push(chunk);
      currentSize += chunkSize;
    }

    if (currentBatch.length > 0) {
      batches.push(currentBatch);
    }

    return batches;
  }

  /**
   * Загружает батч чанков одним запросом
   * @returns размер загруженных данных в байтах
   */
  private async uploadBatch(batch: ChunkInfo[]): Promise<number> {
    if (!this.uploadId) throw new Error("Upload has not been prepared");
    const directData = Buffer.allocUnsafe(batch.reduce((size, chunk) => size + (chunk.chunkEnd - chunk.chunkStart), 0));
    let totalSize = 0;

    for (const chunk of batch) {
      const size = chunk.chunkEnd - chunk.chunkStart;
      const buffer = directData.subarray(totalSize, totalSize + size);
      const fd = await fs.promises.open(chunk.path, "r");
      try {
        let offset = 0;
        while (offset < size) {
          const { bytesRead } = await fd.read(buffer, offset, size - offset, chunk.chunkStart + offset);
          if (!bytesRead) throw new Error("File truncated during upload");
          offset += bytesRead;
        }
      } finally {
        await fd.close();
      }

      totalSize += size;
    }

    const result = await this.evaluator.directFileCall("UploadChunk", this.destination, {
      id: this.uploadId,
      offset: this.offset,
      data: directData.toString("base64"),
    });
    const next = this.offset + totalSize;
    if (z.object({ received: z.number() }).parse(result).received !== next) throw new Error("Unexpected upload acknowledgement");
    this.offset = next;
    return totalSize;
  }

  /** Release uncommitted direct-upload bytes. Already published files are unaffected. */
  async cancel(): Promise<void> {
    if (this.uploadId) {
      await this.evaluator.directFileCall("UploadCancel", this.destination, { id: this.uploadId });
      this.uploadId = undefined;
    }
  }
}
