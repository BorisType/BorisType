/**
 * Values supported recursively by the HCM SOAP codec. Integers use signed
 * int64 bigint, while every number is SOAP real (including whole numbers).
 * Records require own enumerable data fields with unqualified XML names;
 * native XML, dates, sparse arrays, accessors and cycles are unsupported.
 */
export type WshcmValue = string | boolean | bigint | number | null | undefined | WshcmValue[] | { [key: string]: WshcmValue };

/**
 * Опции для создания WSHCM-клиента
 */
export interface WshcmClientOptions {
  /** Defaults to Kestrel. Set "soap" to use the legacy SP-XML transport. */
  transport?: "soap" | "kestrel";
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
