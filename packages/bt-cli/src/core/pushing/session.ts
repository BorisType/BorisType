import { warnTemporaryRegistration } from "./config";
/**
 * DeploySession — persistent сессия для push-операций
 *
 * Управляет lifecycle одного WshcmClient + Evaluator.
 * Используется в dev mode для переиспользования соединения между push-ами,
 * а также в one-shot push через processPush().
 *
 * @module core/pushing/session
 */

import { WshcmClient, Evaluator } from "@boristype/ws-client";
import { uploadDist } from "./upload";
import { reinitModules } from "./reinit";
import type { PushConnectionOptions } from "./types";

/**
 * Persistent сессия для push-операций на WSHCM сервер
 *
 * Держит один WshcmClient + один Evaluator на всё время жизни сессии.
 *
 * @example
 * ```typescript
 * // One-shot
 * const session = new DeploySession(connectionOptions);
 * await session.initialize();
 * await session.push(distPath);
 * await session.close();
 *
 * // Dev mode (persistent)
 * const session = new DeploySession(connectionOptions);
 * await session.initialize();
 * // ... при каждом изменении:
 * await session.push(distPath);
 * // ... при завершении:
 * await session.close();
 * ```
 */
export class DeploySession {
  private connectionOptions: PushConnectionOptions;
  private client: WshcmClient | null = null;
  private evaluator: Evaluator | null = null;
  private initialized = false;

  /**
   * Создаёт новую deploy-сессию
   * @param connectionOptions - опции подключения к серверу
   */
  constructor(connectionOptions: PushConnectionOptions) {
    this.connectionOptions = connectionOptions;
  }

  /**
   * Инициализирует сессию: создаёт клиент, проверяет авторизацию,
   * создаёт и инициализирует evaluator.
   *
   * Должен быть вызван перед первым push().
   */
  async initialize(): Promise<void> {
    this.client = new WshcmClient({
      onRestartRecommended: warnTemporaryRegistration,
      transport: this.connectionOptions.transport,
      transportInstall: this.connectionOptions.transportInstall,
      overHttps: this.connectionOptions.https,
      host: this.connectionOptions.host,
      port: this.connectionOptions.port,
      username: this.connectionOptions.username,
      password: this.connectionOptions.password,
    });
    await this.client.initialize();
    this.evaluator = this.client.createEvaluator();
    this.initialized = true;
  }

  /**
   * Выполняет push: загрузка dist + reinit модулей
   *
   *
   * @param distPath - путь к папке dist
   */
  async push(distPath: string, dryRun = false): Promise<void> {
    if (!this.initialized || !this.evaluator) {
      throw new Error("DeploySession is not initialized. Call initialize() first.");
    }

    await uploadDist(this.evaluator, distPath, undefined, dryRun);
    if (dryRun) return;
    try {
      await reinitModules(this.evaluator, distPath);
    } catch (cause) {
      throw new Error("Files uploaded, activation failed. Check the stand before retrying: " + (cause as Error).message, { cause });
    }
  }

  async close(): Promise<void> {
    this.evaluator = null;
    this.client = null;
    this.initialized = false;
  }
}
