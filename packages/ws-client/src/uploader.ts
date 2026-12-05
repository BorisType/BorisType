import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { buildScript } from "./hcm/load.js";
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
  /** MD5 хеш относительного пути (в верхнем регистре) */
  hash: string;
  /** Размер файла в байтах */
  size: number;

  constructor(filePath: string, basePath: string) {
    this.path = filePath;
    this.relative = path.relative(basePath, filePath).split(path.sep).join("/");
    this.hash = crypto.createHash("md5").update(this.relative).digest("hex").toUpperCase();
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
  /** Хеш файла */
  hash: string;
  /** Индекс чанка */
  index: number;

  constructor(filePath: string, chunkStart: number, chunkEnd: number, hash: string, index: number) {
    this.path = filePath;
    this.chunkStart = chunkStart;
    this.chunkEnd = chunkEnd;
    this.hash = hash;
    this.index = index;
  }

  toString(): string {
    return `[ ${this.hash} : '${this.path}' : (${this.index}) ${this.chunkStart}-${this.chunkEnd} ]`;
  }
}

/**
 * Результат подготовки загрузки
 */
interface PrepareResponse {
  dest_path: string;
  temp_path: string;
  chunk_path: string;
}

/**
 * Результат финализации загрузки
 */
interface FinishResponse {
  error: boolean;
  message?: string;
  value?: string[];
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

  /** Имя для finish скрипта (пустое для glob режима) */
  private uploadName: string = "";

  private files: FileDescription[] = [];

  // Пути на сервере
  private destPath: string = "";
  private tempPath: string = "";
  private chunkPath1: string = "";
  private chunkPath2: string = "";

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

    if (this.evaluator.directFileCall) {
      if (this.chunkSize > 4 * 1024 * 1024) throw new RangeError("Direct upload chunks cannot exceed 4 MiB");
      const result = await this.evaluator.directFileCall("UploadBegin", this.destination, {
        name: this.uploadName,
        kind: contents ? "contents" : stats.isDirectory() ? "directory" : "file",
        files: this.files.map(({ relative, size }) => ({ relative, size })),
      });
      this.uploadId = z.object({ id: z.uuid() }).parse(result).id;
      this.offset = 0;
      return;
    }

    // Читаем скрипт подготовки
    const prepareScript = fs.readFileSync(path.join(import.meta.dirname, "..", "resources", "upload_prepare.bs"), "utf-8");

    // Заменяем переменную
    const script = buildScript(prepareScript, { destination: this.destination });

    // Выполняем на сервере
    const response = (await this.evaluator.eval(script)) as PrepareResponse;

    // Сохраняем пути
    this.destPath = response.dest_path;
    this.tempPath = response.temp_path;

    const [part1, part2] = response.chunk_path.split("RELATIVE_PATH_HASH");
    this.chunkPath1 = part1;
    this.chunkPath2 = part2;

    // Создаем директории для чанков на сервере
    const obtainDirCode = this.files.map((file) => `ObtainDirectory(${JSON.stringify(this.chunkPath1 + file.hash)}, true);`).join("\n");

    await this.evaluator.eval(obtainDirCode);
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
    if (this.evaluator.directFileCall) {
      if (!this.uploadId) throw new Error("Upload has not been prepared");
      const result = await this.evaluator.directFileCall("UploadFinish", this.destination, { id: this.uploadId });
      this.uploadId = undefined;
      return z.array(z.string()).parse(result);
    }
    // Читаем скрипт финализации
    const finishScript = fs.readFileSync(path.join(import.meta.dirname, "..", "resources", "upload_finish.bs"), "utf-8");

    // Заменяем переменные
    const filePaths = JSON.stringify(this.files.map((f) => f.relative));

    const script = buildScript(finishScript, {
      file_name: this.uploadName,
      dest_path: this.destPath,
      temp_path: this.tempPath,
      file_paths: filePaths,
    });

    // Выполняем на сервере
    const response = (await this.evaluator.eval(script)) as FinishResponse;

    if (response.error) {
      throw new Error(response.message || "Upload finish failed");
    }

    return response.value || [];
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
    let index = 0;

    for (let start = 0; start < file.size; start += this.chunkSize) {
      const end = Math.min(start + this.chunkSize, file.size);
      chunks.push(new ChunkInfo(file.path, start, end, file.hash, index));
      index++;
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
    const statements: string[] = [];
    const directData = this.evaluator.directFileCall
      ? Buffer.allocUnsafe(batch.reduce((size, chunk) => size + (chunk.chunkEnd - chunk.chunkStart), 0))
      : undefined;
    let totalSize = 0;

    for (const chunk of batch) {
      const size = chunk.chunkEnd - chunk.chunkStart;
      const buffer = directData?.subarray(totalSize, totalSize + size) ?? Buffer.alloc(size);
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

      if (!directData) {
        const serverPath = `${this.chunkPath1}${chunk.hash}${this.chunkPath2}_${chunk.index}`;
        statements.push(`PutFileData(${JSON.stringify(serverPath)}, Base64Decode('${buffer.toString("base64")}'))`);
      }
      totalSize += size;
    }

    if (directData && this.evaluator.directFileCall) {
      if (!this.uploadId) throw new Error("Upload has not been prepared");
      const result = await this.evaluator.directFileCall("UploadChunk", this.destination, {
        id: this.uploadId,
        offset: this.offset,
        data: directData.toString("base64"),
      });
      const next = this.offset + totalSize;
      if (z.object({ received: z.number() }).parse(result).received !== next) throw new Error("Unexpected upload acknowledgement");
      this.offset = next;
    } else {
      await this.evaluator.eval(statements.join("\n"));
    }
    return totalSize;
  }

  /** Release uncommitted direct-upload bytes. Already published files are unaffected. */
  async cancel(): Promise<void> {
    if (this.uploadId && this.evaluator.directFileCall) {
      await this.evaluator.directFileCall("UploadCancel", this.destination, { id: this.uploadId });
      this.uploadId = undefined;
    }
  }
}
