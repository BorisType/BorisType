import { WshcmClient, Evaluator } from "@boristype/ws-client";
import type { McpServerOptions } from "./types.js";
import { defaultConnectionTimeoutMs, toWshcmClientOptions } from "./types.js";

/**
 * Активное соединение с WSHCM сервером.
 * Управляет lifecycle клиента и evaluator.
 */
export interface WshcmConnection {
  client: WshcmClient;
  evaluator: Evaluator;
}

/**
 * Создаёт и инициализирует соединение с WSHCM сервером.
 *
 * @param options - параметры подключения
 * @returns инициализированное соединение
 * @throws {UnauthorizedError} если авторизация не удалась
 */
export async function createConnection(options: McpServerOptions): Promise<WshcmConnection> {
  const client = new WshcmClient(toWshcmClientOptions(options));
  const request = { timeoutMs: options.connectionTimeoutMs ?? defaultConnectionTimeoutMs };
  await client.initialize(request);

  return { client, evaluator: client.createEvaluator() };
}

/** Retained for callers that explicitly close their connection. */
export async function closeConnection(connection: WshcmConnection): Promise<void> {
  await connection.evaluator.close();
}
