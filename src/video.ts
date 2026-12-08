import type { Episode, MediaRow } from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import {
  cleanText,
  isBvId,
  upMediaId,
  type VideoSummaryData,
  videoCards,
} from "./cards.ts";
import { MAIN_SITE, VIDEO_ASPECT } from "./consts.ts";
import { biliRequest, httpsUrl, requireData } from "./http.ts";
import { numericId, plainText, positiveNumber } from "./util.ts";

export interface VideoPart {
  cid?: unknown;
  page?: unknown;
  part?: unknown;
  duration?: unknown;
}

export interface VideoOwner {
  mid?: unknown;
  name?: unknown;
  face?: unknown;
}

export interface VideoStatData {
  view?: unknown;
  danmaku?: unknown;
  reply?: unknown;
  favorite?: unknown;
  coin?: unknown;
  share?: unknown;
  like?: unknown;
}

export interface SeasonEpisode extends VideoSummaryData {
  arc?: VideoSummaryData | null;
  cid?: unknown;
}

/** 稿件详情接口里插件会用到的字段。 */
export interface VideoDetailData extends VideoSummaryData {
  aid?: unknown;
  cid?: unknown;
  desc?: unknown;
  tname?: unknown;
  pubdate?: unknown;
  is_upower_exclusive?: unknown;
  duration?: unknown;
  owner?: VideoOwner | null;
  stat?: VideoStatData | null;
  pages?: VideoPart[];
  ugc_season?: {
    title?: unknown;
    sections?: Array<{
      id?: unknown;
      title?: unknown;
      episodes?: SeasonEpisode[];
    }>;
  } | null;
}

export function videoReferer(bvid: string): string {
  return `${MAIN_SITE}/video/${bvid}/`;
}

export async function fetchVideoDetail(bvid: string): Promise<VideoDetailData> {
  if (!isBvId(bvid)) throw new SourceError("NOT_FOUND", "无效的 BV 号");
  const { envelope } = await biliRequest<VideoDetailData>(
    "/x/web-interface/wbi/view",
    {
      params: { bvid },
      referer: videoReferer(bvid),
    },
  );
  return requireData(envelope);
}

/** 首 P 之外的稿件用 pages 描述，缺 pages 时退化成单集。 */
function partsOf(video: VideoDetailData): VideoPart[] {
  if (Array.isArray(video.pages) && video.pages.length > 0) return video.pages;
  return [
    { cid: video.cid, page: 1, part: video.title, duration: video.duration },
  ];
}

/**
 * 每个分 P 一集。BV 号与 CID 足以在会话重建后重新取流，
 * 时长只需作为参考值，播放器仍以实际媒体为准。
 */
export function episodesOf(bvid: string, video: VideoDetailData): Episode[] {
  const aid = numericId(video.aid);
  const episodes = new Map<string, Episode>();
  for (const part of partsOf(video)) {
    const cid = numericId(part?.cid);
    if (!cid || episodes.has(cid)) continue;
    const index = positiveNumber(part.page) ?? episodes.size + 1;
    const duration = positiveNumber(part.duration);
    const title = plainText(part.part) || `第 ${Math.trunc(index)} P`;
    episodes.set(cid, {
      id: `${bvid}:${cid}`,
      canonicalEpisodeId: cid,
      index: Math.trunc(index),
      title,
      ...(duration ? { durationMs: Math.round(duration * 1000) } : {}),
      danmaku: { type: "custom", static: true },
      extras: {
        bvid,
        cid,
        ...(aid ? { aid } : {}),
        ...(duration ? { duration: String(Math.round(duration)) } : {}),
      },
    });
  }
  return [...episodes.values()];
}

/** 合集（ugc_season）按分节拆成栏目，卡片直接指向对应的稿件。 */
export function collectionRows(video: VideoDetailData): MediaRow[] {
  const season = video.ugc_season;
  if (!Array.isArray(season?.sections)) return [];
  const seasonTitle = plainText(season.title);
  return season.sections.flatMap((section, index) => {
    const entries = Array.isArray(section?.episodes) ? section.episodes : [];
    const items = videoCards(
      entries.map((entry) => ({
        ...entry?.arc,
        bvid: entry?.bvid ?? entry?.arc?.bvid,
        title: entry?.title ?? entry?.arc?.title,
      })),
    );
    if (items.length === 0) return [];
    const sectionTitle = plainText(section.title);
    const title =
      seasonTitle && sectionTitle && sectionTitle !== seasonTitle
        ? `${seasonTitle} · ${sectionTitle}`
        : seasonTitle || sectionTitle || `合集 ${index + 1}`;
    return [
      {
        id: `collection:${plainText(section.id) || index}`,
        title,
        layout: "wide",
        aspect: VIDEO_ASPECT,
        items,
      },
    ];
  });
}

/** 详情页底部给出作者主页入口，便于继续浏览同一 UP 主的投稿。 */
export function ownerRow(video: VideoDetailData): MediaRow | undefined {
  const mid = numericId(video.owner?.mid);
  if (!mid) return undefined;
  const face = httpsUrl(video.owner?.face);
  const name = cleanText(video.owner?.name) || `UP 主 ${mid}`;
  return {
    id: `owner:${mid}`,
    title: "UP 主",
    layout: "compact",
    aspect: 1,
    items: [
      {
        id: upMediaId(mid),
        title: "投稿视频",
        subtitle: name,
        ...(face ? { cover: { url: face, aspect: 1 } } : {}),
      },
    ],
  };
}

function countText(label: string, value: unknown): string | undefined {
  const number = positiveNumber(value);
  return number ? `${label} ${Math.trunc(number)}` : undefined;
}

/** 简介里先放结构化信息，再放稿件正文。 */
export function describeVideo(video: VideoDetailData): string | undefined {
  const stat = video.stat ?? {};
  const pubdate = positiveNumber(video.pubdate);
  const header = [
    video.is_upower_exclusive === true ? "【充电专属】" : "",
    plainText(video.tname),
    cleanText(video.owner?.name),
    pubdate ? shanghaiTime(pubdate) : "",
  ].filter((item) => item.length > 0);
  const stats = [
    countText("播放", stat.view),
    countText("弹幕", stat.danmaku),
    countText("点赞", stat.like),
    countText("投币", stat.coin),
    countText("收藏", stat.favorite),
  ].filter((item): item is string => item !== undefined);
  const lines = [header.join(" | "), stats.join(" · ")].filter(
    (line) => line.length > 0,
  );
  const desc = plainText(video.desc);
  if (desc) lines.push("", desc);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** B 站时间戳按站点时区（UTC+8，无夏令时）展示。 */
function shanghaiTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const date = new Date((seconds + 8 * 3600) * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`,
  ].join(" ");
}
