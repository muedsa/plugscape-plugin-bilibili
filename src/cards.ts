import type { MediaSummary } from "@plugscape/sdk";
import {
  BV_ID_PATTERN,
  LIVE_ID_PREFIX,
  UP_ID_PREFIX,
  VIDEO_ASPECT,
} from "./consts.ts";
import { httpsUrl } from "./http.ts";
import { formatDuration, plainText, positiveNumber } from "./util.ts";

/** 视频卡片接口的最小字段集合，热门、推荐、搜索、历史都复用它。 */
export interface VideoSummaryData {
  bvid?: unknown;
  title?: unknown;
  pic?: unknown;
  cover?: unknown;
  owner?: { name?: unknown } | null;
  author?: unknown;
  uname?: unknown;
  duration?: unknown;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** 解开 HTML 实体，标题与简介里都可能出现。 */
export function decodeEntities(value: string): string {
  return value.replace(
    /&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[0-9a-f]{1,6});/gi,
    (match, entity: string) => {
      const key = entity.toLowerCase();
      if (key[0] !== "#") return HTML_ENTITIES[key] ?? match;
      const codePoint = key.startsWith("#x")
        ? Number.parseInt(key.slice(2), 16)
        : Number.parseInt(key.slice(1), 10);
      return codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    },
  );
}

/** 搜索结果的标题/作者带高亮标签，展示前去掉标签并解实体。 */
export function cleanText(value: unknown): string {
  return decodeEntities(plainText(value).replace(/<\/?em\b[^>]*>/gi, ""));
}

export function isBvId(value: unknown): value is string {
  return typeof value === "string" && BV_ID_PATTERN.test(value);
}

export function liveMediaId(roomId: string | number): string {
  return `${LIVE_ID_PREFIX}${roomId}`;
}

export function upMediaId(mid: string | number, page = 1): string {
  return page > 1 ? `${UP_ID_PREFIX}${mid}:${page}` : `${UP_ID_PREFIX}${mid}`;
}

/** 从搜索词里识别 BV 号或视频链接，用于直接跳转。
 * 支持 `BV1xx…`、`https://www.bilibili.com/video/BV1xx…` 与 `av` 号之外的常见写法。
 */
export function bvIdFromText(query: string): string | undefined {
  if (BV_ID_PATTERN.test(query)) return query;
  return query.match(
    /^https?:\/\/(?:www|m)\.bilibili\.com\/video\/(BV[0-9A-Za-z]{10})(?:[/?#]|$)/,
  )?.[1];
}

/** 从搜索词里识别直播间：纯数字房号，或 `live.bilibili.com/<房号>` 链接。 */
export function liveRoomIdFromText(query: string): string | undefined {
  const text = query.trim();
  if (/^\d{1,10}$/.test(text)) return text;
  return text.match(
    /^https?:\/\/live\.bilibili\.com\/(\d{1,10})(?:[/?#]|$)/,
  )?.[1];
}

/** 卡片副标题里的作者名。 */
function authorOf(video: VideoSummaryData): string {
  return cleanText(video.owner?.name ?? video.author ?? video.uname);
}

/** 把视频类数据映射成宿主的卡片。缺少 BV 号时返回 undefined。 */
export function videoCard(
  video: VideoSummaryData | null | undefined,
  extra: { subtitle?: string; badge?: string } = {},
): MediaSummary | undefined {
  if (!isBvId(video?.bvid)) return undefined;
  const bvid = video.bvid;
  const coverUrl = httpsUrl(video.pic) ?? httpsUrl(video.cover);
  const subtitle = extra.subtitle ?? authorOf(video);
  const duration = positiveNumber(video.duration);
  const badge = extra.badge ?? (duration ? formatDuration(duration) : "");
  return {
    id: bvid,
    title: cleanText(video.title) || bvid,
    ...(subtitle ? { subtitle } : {}),
    ...(coverUrl ? { cover: { url: coverUrl, aspect: VIDEO_ASPECT } } : {}),
    ...(badge ? { badge } : {}),
  };
}

/** 批量映射并按作品 ID 去重，保持接口返回顺序。 */
export function videoCards(videos: unknown): MediaSummary[] {
  const cards = new Map<string, MediaSummary>();
  for (const video of Array.isArray(videos) ? videos : []) {
    const card = videoCard(video as VideoSummaryData);
    if (card && !cards.has(card.id)) cards.set(card.id, card);
  }
  return [...cards.values()];
}

/** 直播卡片统一以 `[直播]` 前缀区分，标题保持站点原文。 */
export function liveCard(input: {
  roomId: unknown;
  title: unknown;
  uname?: unknown;
  cover?: unknown;
  subtitle?: string;
}): MediaSummary | undefined {
  const roomId = positiveNumber(input.roomId);
  if (!roomId) return undefined;
  const coverUrl = httpsUrl(input.cover);
  const uname = cleanText(input.uname);
  const subtitle = input.subtitle ?? (uname ? `[直播] ${uname}` : "[直播]");
  return {
    id: liveMediaId(Math.trunc(roomId)),
    title: cleanText(input.title) || subtitle,
    subtitle,
    ...(coverUrl ? { cover: { url: coverUrl, aspect: VIDEO_ASPECT } } : {}),
  };
}

export type MediaTarget =
  | { kind: "video"; bvid: string }
  | { kind: "live"; roomId: string }
  | { kind: "up"; mid: string; page: number };

/** 解析作品 ID：BV 号、`live:<roomId>`、`up:<mid>[:page]`。 */
export function parseMediaTarget(mediaId: string): MediaTarget | undefined {
  const id = mediaId.trim();
  if (BV_ID_PATTERN.test(id)) return { kind: "video", bvid: id };
  if (id.startsWith(LIVE_ID_PREFIX)) {
    const roomId = positiveNumber(id.slice(LIVE_ID_PREFIX.length));
    return roomId
      ? { kind: "live", roomId: String(Math.trunc(roomId)) }
      : undefined;
  }
  if (id.startsWith(UP_ID_PREFIX)) {
    const [mid, page] = id.slice(UP_ID_PREFIX.length).split(":");
    const id_ = positiveNumber(mid);
    if (!id_) return undefined;
    const pageNumber = positiveNumber(page) ?? 1;
    return {
      kind: "up",
      mid: String(Math.trunc(id_)),
      page: Math.trunc(pageNumber),
    };
  }
  return undefined;
}
