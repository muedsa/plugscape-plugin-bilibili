import type {
  Alternative,
  Episode,
  ExternalAudio,
  PlaybackDescriptor,
  StreamKind,
} from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import { isBvId } from "./cards.ts";
import { config } from "./config.ts";
import { LIVE_SITE, MAIN_SITE, PLAY_ALTERNATIVES_LIMIT } from "./consts.ts";
import {
  codecLabelOf,
  type DashData,
  type MediaTrack,
  pickAudioTrack,
  pickVideoTrack,
  preferredTrack,
  qualityLabel,
  type SupportFormat,
  videoTracksOf,
} from "./dash.ts";
import { reportPlayback } from "./heartbeat.ts";
import { biliRequest, httpsUrl, mediaHeaders, requireData } from "./http.ts";
import { liveStreamKind } from "./live.ts";
import { logDebug, logInfo, logWarn } from "./logger.ts";
import { numericId, plainText, positiveNumber } from "./util.ts";

interface PlayUrlSegment {
  url?: unknown;
  backup_url?: unknown;
}

interface PlayUrlData {
  format?: unknown;
  quality?: unknown;
  timelength?: unknown;
  dash?: DashData | null;
  durl?: PlayUrlSegment[];
  support_formats?: SupportFormat[];
}

/** 取流结果：主地址、独立音轨、备用地址，以及实际使用的清晰度。 */
interface ResolvedMedia {
  url: string;
  kind: StreamKind;
  headers: Record<string, string>;
  audio?: ExternalAudio;
  alternatives: Alternative[];
  quality: number;
  /** 是否来自 DASH 分轨，用于日志与缺音轨告警。 */
  fromDash: boolean;
}

function streamKindOf(format: string, url: string): StreamKind {
  let path = "";
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    path = "";
  }
  if (format.includes("flv") || path.endsWith(".flv")) return "flv";
  if (format.includes("m3u8") || path.endsWith(".m3u8")) return "hls";
  return "mp4";
}

function videoReferer(episode: Episode): string {
  const bvid = episode.extras?.bvid ?? "";
  return `${MAIN_SITE}/video/${bvid}/`;
}

/** 直播取流：地址在详情页已经解析好，这里只做校验、请求头补齐与备用线路。 */
function resolveLivePlay(episode: Episode): PlaybackDescriptor {
  const extras = episode.extras ?? {};
  const url = httpsUrl(extras.url);
  if (!url) throw new SourceError("PARSE", "直播播放地址无效");
  const roomId = numericId(extras.roomId);
  const headers = mediaHeaders(
    roomId ? `${LIVE_SITE}/${roomId}` : `${LIVE_SITE}/`,
  );
  // 详情页已经按清晰度去重，同档的其它 CDN 地址在这里变成备用线路。
  const backups = plainText(extras.backups)
    .split("\n")
    .map((item) => httpsUrl(item))
    .filter((item): item is string => item !== undefined && item !== url);
  return {
    url,
    kind: extras.kind === "flv" ? "flv" : "hls",
    headers,
    live: true,
    ...(backups.length > 0
      ? {
          alternatives: backups
            .slice(0, PLAY_ALTERNATIVES_LIMIT)
            .map((backup, index) => ({
              id: `backup-${index + 1}`,
              label: `备用线路 ${index + 1}`,
              url: backup,
              kind: liveStreamKind(backup),
              headers,
            })),
        }
      : {}),
  };
}

/** 观看历史上报是可选增强，失败只写日志，不影响播放。 */
async function reportHistory(
  episode: Episode,
  bvid: string,
  cid: string,
  quality: number,
): Promise<void> {
  if (config.reportHistory === "off") return;
  await reportPlayback({
    bvid,
    aid: numericId(episode.extras?.aid) ?? "",
    cid,
    durationSec: positiveNumber(episode.extras?.duration) ?? 0,
    quality,
    mode: config.reportHistory,
  });
}

function externalAudioOf(
  track: MediaTrack | undefined,
  headers: Record<string, string>,
): ExternalAudio | undefined {
  return track ? { url: track.url, kind: "mp4", headers } : undefined;
}

/**
 * DASH 分轨：视频轨作为主地址，另附独立音轨，由宿主播放器同步播放。
 * 其他清晰度与主地址所在 CDN 的备用线路放进 `alternatives`，切换时接续进度。
 */
function resolveDashMedia(
  data: PlayUrlData,
  referer: string,
): ResolvedMedia | undefined {
  const dash = data.dash;
  if (!dash) return undefined;
  const videos = videoTracksOf(dash.video);
  if (videos.length === 0) return undefined;
  const video = pickVideoTrack(videos, config.quality, config.codec);
  if (!video) return undefined;
  logDebug("DASH 选轨", {
    tracks: videos.length,
    quality: video.quality,
    codecId: video.codecId,
    codecs: video.codecs,
    bandwidth: video.bandwidth,
    preferred: config.codec,
  });

  const headers = mediaHeaders(referer);
  const audio = externalAudioOf(pickAudioTrack(dash), headers);
  const alternatives: Alternative[] = [];
  const audioRef = audio ? { audio } : {};

  // 其他清晰度按档位去重，同档内同样按编码偏好挑选。
  const groups = new Map<number, MediaTrack[]>();
  for (const track of videos) {
    if (track.quality === video.quality) continue;
    const group = groups.get(track.quality);
    if (group) group.push(track);
    else groups.set(track.quality, [track]);
  }
  for (const quality of [...groups.keys()].sort((a, b) => b - a)) {
    const track = preferredTrack(groups.get(quality) ?? [], config.codec);
    if (!track) continue;
    const codec = codecLabelOf(track);
    alternatives.push({
      id: `quality-${quality}`,
      label: `${qualityLabel(quality, data.support_formats)}${codec ? ` (${codec})` : ""}`,
      url: track.url,
      kind: "mp4",
      headers,
      ...audioRef,
    });
  }

  for (const [index, backup] of video.backups.entries()) {
    alternatives.push({
      id: `backup-${index + 1}`,
      label: `备用线路 ${index + 1}`,
      url: backup,
      kind: "mp4",
      headers,
      ...audioRef,
    });
  }

  return {
    url: video.url,
    kind: "mp4",
    headers,
    ...(audio ? { audio } : {}),
    alternatives: alternatives.slice(0, PLAY_ALTERNATIVES_LIMIT),
    quality: video.quality,
    fromDash: true,
  };
}

/** 单文件 durl：DASH 不可用时的兜底；多个分片无法交给播放器。 */
function resolveDurlMedia(data: PlayUrlData, referer: string): ResolvedMedia {
  const segments = Array.isArray(data.durl) ? data.durl : [];
  if (segments.length === 0) {
    throw new SourceError("NOT_FOUND", "B 站未返回可用播放地址");
  }
  if (segments.length > 1) {
    throw new SourceError(
      "CAPABILITY_MISSING",
      "该视频返回多段媒体，当前播放器需要单文件地址",
    );
  }

  const segment = segments[0];
  const url = httpsUrl(segment?.url);
  const backups = (Array.isArray(segment?.backup_url) ? segment.backup_url : [])
    .map((item) => httpsUrl(item))
    .filter((item): item is string => item !== undefined);
  const primary = url ?? backups[0];
  if (!primary) throw new SourceError("PARSE", "B 站返回的媒体地址无效");

  const format = plainText(data.format).toLowerCase();
  const kind = streamKindOf(format, primary);
  const headers = mediaHeaders(referer);
  return {
    url: primary,
    kind,
    headers,
    alternatives: backups
      .filter((backup) => backup !== primary)
      .slice(0, PLAY_ALTERNATIVES_LIMIT)
      .map((backup, index) => ({
        id: `backup-${index + 1}`,
        label: `备用线路 ${index + 1}`,
        url: backup,
        kind,
        headers,
      })),
    quality: Number(data.quality) || config.quality,
    fromDash: false,
  };
}

/**
 * 稿件取流。优先使用 DASH 分轨（视频轨 + 独立音轨，可到 1080P 以上），
 * 分轨不可用时退回单文件 durl；两种都拿不到时才向宿主报错。
 */
async function resolveVideoPlay(episode: Episode): Promise<PlaybackDescriptor> {
  const extras = episode.extras ?? {};
  const bvid = extras.bvid;
  const cid = numericId(extras.cid);
  if (!isBvId(bvid) || !cid) {
    throw new SourceError("NOT_FOUND", "无效的播放剧集");
  }
  const referer = videoReferer(episode);
  const { envelope } = await biliRequest<PlayUrlData>("/x/player/wbi/playurl", {
    signed: true,
    params: {
      bvid,
      cid,
      qn: config.quality,
      fnver: 0,
      // 4048 同时请求 DASH 分轨与全部高清档位（4K/HDR/杜比视界）。
      fnval: 4048,
      fourk: 1,
    },
    referer,
  });
  const data = requireData(envelope);

  // DASH 分轨自带独立音轨才值得用；缺音轨时优先退回带音轨的单文件。
  const dashMedia = resolveDashMedia(data, referer);
  const singleDurl = Array.isArray(data.durl) && data.durl.length === 1;
  const media =
    dashMedia && (dashMedia.audio || !singleDurl)
      ? dashMedia
      : resolveDurlMedia(data, referer);
  if (media.fromDash && !media.audio) {
    logWarn("DASH 响应缺少音频轨，将只有画面", { bvid, cid });
  }

  // 历史上报是附加动作，不阻塞取流结果返回。
  await reportHistory(episode, bvid, cid, media.quality);
  const durationMs = positiveNumber(data.timelength);

  logInfo("稿件取流完成", {
    bvid,
    cid,
    kind: media.kind,
    fromDash: media.fromDash,
    quality: media.quality || null,
    audio: Boolean(media.audio),
    alternatives: media.alternatives.length,
  });
  return {
    url: media.url,
    kind: media.kind,
    headers: media.headers,
    ...(media.audio ? { audio: media.audio } : {}),
    ...(durationMs ? { durationMs: Math.round(durationMs) } : {}),
    ...(media.alternatives.length > 0
      ? { alternatives: media.alternatives }
      : {}),
  };
}

/** 解析剧集播放地址：直播间看 `extras.url`，稿件重新走 WBI 播放接口。 */
export async function resolvePlay(
  episode: Episode,
): Promise<PlaybackDescriptor> {
  const extras = episode.extras ?? {};
  if (extras.url) return resolveLivePlay(episode);
  try {
    return await resolveVideoPlay(episode);
  } catch (error) {
    if (error instanceof SourceError) throw error;
    logWarn("取流失败", { episode: episode.id });
    throw error;
  }
}
