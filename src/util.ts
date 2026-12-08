/** 与宿主和站点数据交互时共用的小工具。 */

const NUMERIC_ID_PATTERN = /^[1-9][0-9]{0,19}$/;

/** 把接口里的数字或数字字符串统一成十进制字符串 ID，非法返回 undefined。 */
export function numericId(value: unknown): string | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
  }
  return typeof value === "string" && NUMERIC_ID_PATTERN.test(value)
    ? value
    : undefined;
}

/** 取有限的正数，用于时长、页码等字段。 */
export function positiveNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

/** 秒数转 mm:ss 或 h:mm:ss，用于卡片角标。 */
export function formatDuration(seconds: number): string {
  const total = Math.round(seconds);
  if (!Number.isFinite(total) || total <= 0) return "";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(rest)}`
    : `${minutes}:${pad(rest)}`;
}

/** 去掉首尾空白，非字符串返回空串。 */
export function plainText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 字符串或数字统一成展示/标识用文本。
 * 接口里价格、id 这类字段有时是数字，直接用 plainText 会得到空串。
 */
export function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}
