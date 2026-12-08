import { log } from "@plugscape/sdk";

/** 去掉查询串，避免 token、w_rid、session 等参数进入日志。 */
export function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    const queryIndex = value.indexOf("?");
    return queryIndex >= 0 ? value.slice(0, queryIndex) : value;
  }
}

/** 统一的错误文本，并把其中出现的 URL 脱敏。 */
export function errorText(error: unknown): string {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "unknown error";
  return text.replace(/https?:\/\/[^\s"'<>]+/g, (match) => safeUrl(match));
}

export function logInfo(
  message: string,
  details?: Record<string, unknown>,
): void {
  log.info(message, details ?? {});
}

export function logWarn(
  message: string,
  details?: Record<string, unknown>,
): void {
  log.warn(message, details ?? {});
}

export function logError(
  message: string,
  details?: Record<string, unknown>,
): void {
  log.error(message, details ?? {});
}
