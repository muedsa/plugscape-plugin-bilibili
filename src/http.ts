import { type HttpResponse, http, json, SourceError } from "@plugscape/sdk";
import {
  ACCOUNT_PAGE_ID,
  API_SITE,
  CHROME_USER_AGENT,
  LIVE_API_SITE,
  MAIN_SITE,
  PASSPORT_SITE,
  REQUEST_TIMEOUT_MS,
} from "./consts.ts";
import { errorText, logDebug, logWarn, safeUrl } from "./logger.ts";
import { accountSession, expireSession } from "./session.ts";
import { encodeQuery, type Query, signQuery, wbiMixinKey } from "./wbi.ts";

/** B 站接口的统一响应包装：`code` 为 0 表示成功。 */
export interface ApiEnvelope<T> {
  code: number;
  message?: string;
  data?: T | null;
}

export interface NavData {
  isLogin?: boolean;
  uname?: string;
  mid?: number;
  face?: string;
  wbi_img?: { img_url?: string; sub_url?: string };
}

export interface BiliRequestOptions {
  /** 走 passport 域名。 */
  passport?: boolean;
  /** 走直播域名。 */
  live?: boolean;
  /** 使用 WBI 签名。 */
  signed?: boolean;
  params?: Query;
  referer?: string;
  /** 传了就改成 POST 表单提交。 */
  form?: Readonly<Record<string, string>>;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

const WBI_TTL_MS = 30 * 60_000;

let wbiKey: { key: string; expiresAt: number } | undefined;
let wbiPending: Promise<string> | undefined;

/** 媒体 CDN 只需要公开请求头；账号 Cookie 仅发给 B 站接口。 */
export function mediaHeaders(
  referer = `${MAIN_SITE}/`,
): Record<string, string> {
  return { "User-Agent": CHROME_USER_AGENT, Referer: referer };
}

/** 只接受可被宿主播放器直接请求的 https 地址。 */
export function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const url = value
    .trim()
    .replace(/^\/\//, "https://")
    .replace(/^http:\/\//i, "https://");
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" &&
      parsed.hostname &&
      !parsed.username &&
      !parsed.password
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

function originOf(options: BiliRequestOptions): string {
  if (options.passport) return PASSPORT_SITE;
  if (options.live) return LIVE_API_SITE;
  return API_SITE;
}

/**
 * 请求 B 站接口并解析统一响应包装。
 * HTTP 状态先归类，再解析 JSON：限流时服务端可能直接返回 HTML。
 */
export async function biliRequest<T>(
  path: `/${string}`,
  options: BiliRequestOptions = {},
): Promise<{ envelope: ApiEnvelope<T>; response: HttpResponse }> {
  const params = options.params ?? {};
  const query = options.signed
    ? await signQuery(params, await currentWbiKey())
    : encodeQuery(params);
  const session = accountSession();
  const headers: Record<string, string> = {
    ...mediaHeaders(options.referer),
    Accept: "application/json, text/plain, */*",
    ...options.headers,
  };
  if (session) headers.Cookie = session.cookieHeader;
  if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    headers.Origin = MAIN_SITE;
  }
  const url = `${originOf(options)}${path}${query ? `?${query}` : ""}`;

  let response: HttpResponse;
  const started = Date.now();
  try {
    response = await http.fetch(url, {
      method: options.form ? "POST" : "GET",
      headers,
      body: options.form ? encodeQuery(options.form) : undefined,
      timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      responseType: "text",
    });
  } catch (error) {
    logWarn("B 站请求失败", { url: safeUrl(url), error: errorText(error) });
    throw new SourceError("NETWORK", `请求 B 站失败：${safeUrl(url)}`);
  }

  if (response.status === 429 || response.status === 412) throwBiliError(-412);
  // 账号页和退出动作也要处理 HTTP 层的登录过期，统一成接口的未登录状态。
  if (response.status === 401) {
    return { envelope: { code: -101 }, response };
  }
  if (response.status === 403) throwBiliError(-403);
  if (response.status === 404) throwBiliError(-404);
  if (response.status < 200 || response.status >= 300) {
    throw new SourceError("NETWORK", `B 站请求失败（HTTP ${response.status}）`);
  }

  let envelope: ApiEnvelope<T>;
  try {
    // aid 等 64 位 ID 可能超过安全整数范围，按十进制字符串保留。
    envelope = (await json.parse(response.text ?? "", {
      largeInteger: "string",
    })) as ApiEnvelope<T>;
  } catch {
    throw new SourceError("PARSE", "B 站响应无法解析为 JSON");
  }
  if (typeof envelope?.code !== "number") {
    throw new SourceError("PARSE", "B 站响应缺少状态码");
  }
  // 凭据失效时立刻清掉，后续请求不再带旧 Cookie，需要登录的栏目也会跳过。
  if (envelope.code === -101) await expireSession();
  logDebug("B 站请求", {
    path,
    status: response.status,
    code: envelope.code,
    ms: Date.now() - started,
  });
  return { envelope, response };
}

/** 取出接口数据；`v_voucher` 表示被风控要求人机验证。 */
export function requireData<T>(envelope: ApiEnvelope<T>): T {
  if (envelope.code !== 0) throwBiliError(envelope.code);
  const data = envelope.data;
  if (
    data &&
    typeof data === "object" &&
    "v_voucher" in data &&
    data.v_voucher
  ) {
    throw new SourceError("RATE_LIMITED", "B 站要求完成验证，请稍后重试");
  }
  if (data == null) throw new SourceError("PARSE", "B 站响应缺少数据");
  return data;
}

export function throwBiliError(code: number): never {
  switch (code) {
    case -101:
      throw new SourceError("AUTH_REQUIRED", "请先扫码登录哔哩哔哩", {
        pageId: ACCOUNT_PAGE_ID,
      });
    case -403:
    case -10403:
      throw new SourceError("PERMISSION_DENIED", "B 站拒绝访问该内容");
    case -404:
    case 62002:
      throw new SourceError("NOT_FOUND", "该视频当前不可访问");
    case -352:
    case -412:
    case -509:
      throw new SourceError(
        "RATE_LIMITED",
        "B 站暂时限制了这次请求，请稍后重试",
      );
    default:
      throw new SourceError("NETWORK", `B 站请求失败（${code}）`);
  }
}

/** 非 JSON 资源的请求参数，文本与二进制入口共用。 */
export interface ResourceRequestOptions {
  referer?: string;
  timeoutMs?: number;
  withSession?: boolean;
  headers?: Record<string, string>;
}

function resourceHeaders(
  options: ResourceRequestOptions,
): Record<string, string> {
  const session = options.withSession ? accountSession() : undefined;
  return {
    ...mediaHeaders(options.referer),
    Accept: "*/*",
    ...(session ? { Cookie: session.cookieHeader } : {}),
    ...options.headers,
  };
}

async function requestResource(
  url: string,
  options: ResourceRequestOptions,
  responseType: "text" | "bytes",
): Promise<HttpResponse> {
  let response: HttpResponse;
  try {
    response = await http.fetch(url, {
      method: "GET",
      headers: resourceHeaders(options),
      timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      responseType,
    });
  } catch (error) {
    logWarn("资源请求失败", { url: safeUrl(url), error: errorText(error) });
    throw new SourceError("NETWORK", `请求失败：${safeUrl(url)}`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new SourceError("NETWORK", `请求失败（HTTP ${response.status}）`);
  }
  return response;
}

/** 文本资源与请求最终地址；HLS 清单重定向后要用最终地址展开相对路径。 */
export interface TextResource {
  text: string;
  finalUrl: string;
}

/** 请求非 JSON 文本资源（HTML、m3u8、弹幕 XML）。 */
export async function fetchText(
  url: string,
  options: ResourceRequestOptions = {},
): Promise<string> {
  return (await fetchTextResource(url, options)).text;
}

/** 请求文本资源并保留最终地址，供解析相对路径使用。 */
export async function fetchTextResource(
  url: string,
  options: ResourceRequestOptions = {},
): Promise<TextResource> {
  const response = await requestResource(url, options, "text");
  return { text: response.text ?? "", finalUrl: response.finalUrl };
}

/** 请求二进制资源（弹幕分片等 protobuf 响应）。 */
export async function fetchBytes(
  url: string,
  options: ResourceRequestOptions = {},
): Promise<Uint8Array> {
  return (
    (await requestResource(url, options, "bytes")).bytes ?? new Uint8Array(0)
  );
}

/**
 * 取当前 WBI 混合密钥。游客也能从 nav 拿到公开参数，
 * 相同密钥在 30 分钟内复用，并发调用共用同一个请求。
 */
export async function currentWbiKey(): Promise<string> {
  if (wbiKey && wbiKey.expiresAt > Date.now()) return wbiKey.key;
  if (!wbiPending) {
    wbiPending = fetchWbiKey().finally(() => {
      wbiPending = undefined;
    });
  }
  return wbiPending;
}

async function fetchWbiKey(): Promise<string> {
  const { envelope } = await biliRequest<NavData>("/x/web-interface/nav");
  // 游客的 nav 响应标记未登录，但仍携带公开的 WBI 参数。
  if (envelope.code !== 0 && envelope.code !== -101)
    throwBiliError(envelope.code);
  const key = wbiMixinKey(
    envelope.data?.wbi_img?.img_url,
    envelope.data?.wbi_img?.sub_url,
  );
  if (!key) {
    if (envelope.code === -101) throwBiliError(envelope.code);
    throw new SourceError("PARSE", "B 站响应缺少 WBI 参数");
  }
  wbiKey = { key, expiresAt: Date.now() + WBI_TTL_MS };
  return key;
}
