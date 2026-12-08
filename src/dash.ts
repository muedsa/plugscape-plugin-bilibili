/**
 * B 站 DASH 分轨。
 *
 * 网页播放器拿到的 `dash` 里，视频与音频各自是一条带初始化信息的 fMP4 单轨；
 * SDK 3.2 起 `PlaybackDescriptor` 支持 `audio` 字段，宿主播放器会同步载入
 * 视频轨和音频轨，因此这里负责把接口数据归一化并按清晰度挑选。
 */

import { type CodecPreference, DEFAULT_CODEC } from "./consts.ts";
import { httpsUrl } from "./http.ts";

export interface DashRawTrack {
  id?: unknown;
  baseUrl?: unknown;
  base_url?: unknown;
  backupUrl?: unknown;
  backup_url?: unknown;
  codecs?: unknown;
  codecid?: unknown;
  bandwidth?: unknown;
  mimeType?: unknown;
  width?: unknown;
  height?: unknown;
}

export interface DashData {
  video?: DashRawTrack[];
  audio?: DashRawTrack[];
  dolby?: { audio?: DashRawTrack[] } | null;
  flac?: { audio?: DashRawTrack } | null;
}

/** 接口里的清晰度说明，用于把 qn 转成可读名称。 */
export interface SupportFormat {
  quality?: unknown;
  new_description?: unknown;
  codecs?: unknown;
}

/** 归一化后的单条分轨。 */
export interface MediaTrack {
  /** 视频清晰度 qn；音频轨统一为 0。 */
  quality: number;
  url: string;
  backups: string[];
  /** 视频编码：7 AVC、12 HEVC、13 AV1。 */
  codecId: number;
  codecs: string;
  bandwidth: number;
}

/** 常见清晰度的兜底名称，接口没给 `support_formats` 时使用；措辞与站点一致。 */
const QUALITY_NAMES: Readonly<Record<number, string>> = {
  6: "240P 极速",
  16: "360P 流畅",
  32: "480P 标清",
  64: "720P 准高清",
  74: "720P 60帧",
  80: "1080P 高清",
  112: "1080P 高码率",
  116: "1080P 60帧",
  120: "4K 超高清",
  125: "HDR 真彩",
  126: "杜比视界",
  127: "8K 超高清",
};

/** 编码偏好与 B 站 codecid 的对应关系。 */
const CODEC_IDS: Readonly<Record<CodecPreference, number>> = {
  avc: 7,
  hevc: 12,
  av1: 13,
};

/** 首选编码缺失时的兜底顺序：兼容性优先。 */
const CODEC_FALLBACK: readonly CodecPreference[] = ["avc", "hevc", "av1"];

/** 判断轨道编码：优先看 `codecid`，缺失或未知时按 `codecs` 前缀推断。 */
export function codecOf(track: MediaTrack): CodecPreference | undefined {
  switch (track.codecId) {
    case CODEC_IDS.avc:
      return "avc";
    case CODEC_IDS.hevc:
      return "hevc";
    case CODEC_IDS.av1:
      return "av1";
    default:
      break;
  }
  const codecs = track.codecs.toLowerCase();
  if (codecs.startsWith("avc")) return "avc";
  // 杜比视界（dvh1）也属于 HEVC 系。
  if (
    codecs.startsWith("hev") ||
    codecs.startsWith("hvc") ||
    codecs.startsWith("dvh")
  ) {
    return "hevc";
  }
  if (codecs.startsWith("av01")) return "av1";
  return undefined;
}

function backupsOf(raw: DashRawTrack): string[] {
  const list = Array.isArray(raw.backupUrl)
    ? raw.backupUrl
    : Array.isArray(raw.backup_url)
      ? raw.backup_url
      : [];
  return list
    .map((item) => httpsUrl(item))
    .filter((item): item is string => item !== undefined);
}

function numberOr(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : fallback;
}

function trackOf(
  raw: DashRawTrack,
  withQuality: boolean,
): MediaTrack | undefined {
  const url = httpsUrl(raw?.baseUrl) ?? httpsUrl(raw?.base_url);
  if (!url) return undefined;
  return {
    quality: withQuality ? numberOr(raw?.id, 0) : 0,
    url,
    backups: backupsOf(raw),
    codecId: numberOr(raw?.codecid, 0),
    codecs: typeof raw?.codecs === "string" ? raw.codecs.trim() : "",
    bandwidth: numberOr(raw?.bandwidth, 0),
  };
}

/** 视频分轨，按接口顺序保留，缺失地址的条目会被丢弃。 */
export function videoTracksOf(videos: unknown): MediaTrack[] {
  if (!Array.isArray(videos)) return [];
  return videos
    .map((raw) => trackOf(raw as DashRawTrack, true))
    .filter(
      (track): track is MediaTrack => track !== undefined && track.quality > 0,
    );
}

/**
 * 同一清晰度下按设置里的编码偏好挑选；该档没有这种编码时按兜底顺序
 * （AVC → HEVC → AV1）自动换一种，避免选不到轨道。
 */
export function preferredTrack(
  tracks: readonly MediaTrack[],
  preferred: CodecPreference = DEFAULT_CODEC,
): MediaTrack | undefined {
  const order: readonly CodecPreference[] = [
    preferred,
    ...CODEC_FALLBACK.filter((codec) => codec !== preferred),
  ];
  for (const codec of order) {
    const match = tracks.find((track) => codecOf(track) === codec);
    if (match) return match;
  }
  return tracks[0];
}

/**
 * 挑选视频轨：取不超过请求清晰度的最高一档；请求值低于全部可选值时取最低档。
 * 同档内按编码偏好挑选，偏好缺失时自动退到其它编码。
 */
export function pickVideoTrack(
  tracks: readonly MediaTrack[],
  requestedQuality: number,
  preferred: CodecPreference = DEFAULT_CODEC,
): MediaTrack | undefined {
  if (tracks.length === 0) return undefined;
  const byQuality = new Map<number, MediaTrack[]>();
  for (const track of tracks) {
    const group = byQuality.get(track.quality);
    if (group) group.push(track);
    else byQuality.set(track.quality, [track]);
  }
  const qualities = [...byQuality.keys()].sort((a, b) => b - a);
  const target =
    qualities.find((quality) => quality <= requestedQuality) ??
    qualities[qualities.length - 1];
  return target === undefined
    ? undefined
    : preferredTrack(byQuality.get(target) ?? [], preferred);
}

/**
 * 挑选音频轨：普通 AAC 优先取码率最高的一条；
 * 没有普通音轨时依次退回杜比与 FLAC，保证播放器总能拿到音轨。
 */
export function pickAudioTrack(dash: DashData): MediaTrack | undefined {
  const normal = (Array.isArray(dash.audio) ? dash.audio : [])
    .map((raw) => trackOf(raw, false))
    .filter((track): track is MediaTrack => track !== undefined)
    .sort((a, b) => b.bandwidth - a.bandwidth);
  if (normal.length > 0) return normal[0];

  const dolby = Array.isArray(dash.dolby?.audio) ? dash.dolby.audio : [];
  const dolbyTrack = dolby
    .map((raw) => trackOf(raw, false))
    .filter((track): track is MediaTrack => track !== undefined)
    .sort((a, b) => b.bandwidth - a.bandwidth)[0];
  if (dolbyTrack) return dolbyTrack;

  return dash.flac?.audio ? trackOf(dash.flac.audio, false) : undefined;
}

/** 把 qn 转成播放页可读的清晰度名称。 */
export function qualityLabel(
  quality: number,
  formats?: readonly SupportFormat[],
): string {
  const match = (formats ?? []).find(
    (format) => numberOr(format?.quality, 0) === quality,
  );
  const description =
    typeof match?.new_description === "string"
      ? match.new_description.trim()
      : "";
  return description || QUALITY_NAMES[quality] || `清晰度 ${quality}`;
}

const CODEC_NAMES: Readonly<Record<number, string>> = {
  7: "AVC",
  12: "HEVC",
  13: "AV1",
};

/** 编码的短名称，用于区分同一清晰度的不同编码版本。 */
export function codecLabelOf(track: MediaTrack): string {
  return CODEC_NAMES[track.codecId] ?? track.codecs;
}
