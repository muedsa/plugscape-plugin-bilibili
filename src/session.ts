import { secrets } from "@plugscape/sdk";
import { ACCOUNT_COOKIE_NAMES, SESSION_SECRET_KEY } from "./consts.ts";
import { errorText, logWarn } from "./logger.ts";

/** 登录后需要在每次 API 请求里携带的凭据。 */
export interface AccountSession {
  /** 形如 `SESSDATA=...; bili_jct=...` 的 Cookie 头。 */
  cookieHeader: string;
  /** 表单类接口需要的 CSRF 令牌。 */
  csrf: string;
}

let session: AccountSession | undefined;

export function accountSession(): AccountSession | undefined {
  return session;
}

export function setAccountSession(value: AccountSession | undefined): void {
  session = value;
}

/** 从 Cookie 值里取出指定名字，用于读取 DedeUserID 等账号标识。 */
export function cookieValue(name: string): string | undefined {
  for (const part of session?.cookieHeader.split(";") ?? []) {
    const delimiter = part.indexOf("=");
    if (delimiter < 1) continue;
    if (part.slice(0, delimiter).trim() === name) {
      return part.slice(delimiter + 1).trim();
    }
  }
  return undefined;
}

/** 真实登录态以 SESSDATA + bili_jct 同时存在为准，否则会话无法执行写操作。 */
export function parseSessionCookies(cookieHeader: string): AccountSession {
  const pairs = new Map<string, string>();
  for (const part of cookieHeader.split(";")) {
    const delimiter = part.indexOf("=");
    if (delimiter < 1) continue;
    const name = part.slice(0, delimiter).trim();
    const value = part.slice(delimiter + 1).trim();
    if (
      (ACCOUNT_COOKIE_NAMES as readonly string[]).includes(name) &&
      /^[\x21-\x7e]+$/.test(value)
    ) {
      pairs.set(name, value);
    }
  }
  return {
    cookieHeader: [...pairs]
      .map(([name, value]) => `${name}=${value}`)
      .join("; "),
    csrf: pairs.get("bili_jct") ?? "",
  };
}

/** 解析登录响应里的 Cookie。优先使用 SDK 保留的独立响应头值。 */
export function cookiesFromResponse(
  headers: Record<string, string>,
  headerValues?: Record<string, string[]>,
): string {
  const lines = headerValues?.["set-cookie"] ?? [];
  if (lines.length > 0) {
    return lines.map((line) => line.split(";")[0]).join("; ");
  }
  // 宿主合并同名响应头时，Expires 日期里的逗号也会出现，只在下一个 Cookie 名之前分割。
  const merged = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === "set-cookie",
  )?.[1];
  if (!merged) return "";
  return merged
    .split(/,(?=\s*[A-Za-z_][A-Za-z0-9_-]*=)/)
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

/** 从扫码登录后的 Cookie 里拼出可用的会话；凭据不全时返回 undefined。 */
export function sessionFromCookies(
  cookieHeader: string,
): AccountSession | undefined {
  const parsed = parseSessionCookies(cookieHeader);
  if (!parsed.csrf || !parsed.cookieHeader.includes("SESSDATA=")) {
    return undefined;
  }
  return parsed;
}

/** 会话重建时从宿主加密存储恢复登录态。 */
export async function restoreAccount(): Promise<void> {
  try {
    const stored = await secrets.get(SESSION_SECRET_KEY);
    session = sessionFromCookies(stored ?? "");
  } catch (error) {
    session = undefined;
    logWarn("恢复登录状态失败", { error: errorText(error) });
  }
}

export async function saveAccount(
  value: AccountSession | undefined,
): Promise<void> {
  if (value) {
    await secrets.set(SESSION_SECRET_KEY, value.cookieHeader);
  } else {
    await secrets.delete(SESSION_SECRET_KEY);
  }
  session = value;
}

/** 当前是否持有登录凭据，需要账号的接口先用它判断。 */
export function isLoggedIn(): boolean {
  return session !== undefined;
}

/**
 * 接口返回未登录时调用：清掉内存与宿主里的凭据。
 * 这样后续请求不会再带上失效 Cookie，需要登录的栏目也会直接跳过。
 */
export async function expireSession(): Promise<void> {
  if (!session) return;
  session = undefined;
  try {
    await secrets.delete(SESSION_SECRET_KEY);
  } catch (error) {
    logWarn("清除过期登录凭据失败", { error: errorText(error) });
  }
  logWarn("登录已失效，需要重新扫码");
}
