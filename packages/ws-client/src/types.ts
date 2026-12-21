/** Projected HCM data. Signed int64 values use bigint, reals use number. */
export type WshcmValue = string | boolean | bigint | number | null | undefined | WshcmValue[] | { [key: string]: WshcmValue };

/**
 * Опции для создания WSHCM-клиента
 */
export interface WshcmClientOptions {
  transport?: "kestrel";
  /** Defaults to "auto". "manual" forbids automatic installation over SOAP. */
  transportInstall?: "auto" | "manual";
  /** Warn about temporary registration or a pending loader update. The requested generation is usable. */
  onRestartRecommended?: (restart: "recommended" | "required") => void;
  /** Использовать HTTPS вместо HTTP */
  overHttps: boolean;
  /** Хост сервера (например, "localhost") */
  host: string;
  /** Порт сервера (например, 80, 8080 или "8080") */
  port: number | string;
  /** Имя пользователя */
  username: string;
  /** Пароль */
  password: string;
  /** Таймаут HTTP-запросов в мс (по умолчанию 30000) */
  requestTimeout?: number;
}

export interface WshcmRequestOptions {
  /** Deadline for this HTTP exchange, including connection and response body. */
  timeoutMs?: number;
}
