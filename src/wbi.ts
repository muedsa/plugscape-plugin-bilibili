import { crypto } from "@plugscape/sdk";

/**
 * WBI 签名（B 站 Web 端接口的防爬参数）。
 *
 * 摘要算法由宿主提供（`crypto.digest`），插件不再打包第三方哈希库。
 * 排序、编码与去字符规则和官网 `wbi` 脚本保持一致：
 * 先按 key 升序拼出 `k=v` 串（值里去掉 `!'()*`），再对 `串 + mixinKey` 取 MD5。
 */

export type Query = Readonly<Record<string, string | number>>;

/** 拼 mixinKey 用的下标表，与官方脚本及 TvBox 插件的 WBIHelper 一致。 */
const MIXIN_KEY_ORDER = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
];

const HEX = "0123456789abcdef";
const TEXT_ENCODER = new TextEncoder();

/** 从 wbi_img 的图片地址里取出 32 位十六进制密钥。 */
function keyFromUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.match(/\/([0-9a-f]{32})\.[a-z]+(?:[?#]|$)/i)?.[1];
}

export function wbiMixinKey(
  imgUrl?: unknown,
  subUrl?: unknown,
): string | undefined {
  const imageKey = keyFromUrl(imgUrl);
  const subKey = keyFromUrl(subUrl);
  if (!imageKey || !subKey) return undefined;
  const combined = imageKey + subKey;
  return MIXIN_KEY_ORDER.map((index) => combined[index] ?? "").join("");
}

/** 按 WBI 规则编码查询串，不参与签名的接口也复用它。 */
export function encodeQuery(params: Query): string {
  return Object.entries(params)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
    )
    .join("&");
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += HEX[byte >> 4] ?? "0";
    hex += HEX[byte & 0x0f] ?? "0";
  }
  return hex;
}

export async function md5Hex(value: string): Promise<string> {
  return bytesToHex(await crypto.digest("MD5", TEXT_ENCODER.encode(value)));
}

/**
 * 生成带 `wts` 与 `w_rid` 的查询串。
 * `now` 仅用于测试固定签名时间，正常调用省略。
 */
export async function signQuery(
  params: Query,
  mixinKey: string,
  now = Date.now(),
): Promise<string> {
  const signed: Query = { ...params, wts: Math.floor(now / 1000) };
  const canonical = Object.keys(signed)
    .sort()
    .map((key) => {
      const value = String(signed[key]).replace(/[!'()*]/g, "");
      return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
    })
    .join("&");
  // 摘要使用与实际请求完全相同的编码和排序，因此这里不重新编码。
  const checksum = await md5Hex(canonical + mixinKey);
  return `${canonical}&w_rid=${checksum}`;
}
