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

let debugEnabled = false;

/** 调试开关由设置项控制，在 `init` 里调用一次。 */
export function setDebugEnabled(enabled: boolean): void {
  debugEnabled = enabled;
}

export function isDebugEnabled(): boolean {
  return debugEnabled;
}

/** 仅调试模式输出的日志，统一加前缀方便筛选。 */
export function logDebug(
  message: string,
  details?: Record<string, unknown>,
): void {
  if (!debugEnabled) return;
  log.info(`[调试] ${message}`, details ?? {});
}
