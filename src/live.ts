import type { Episode } from "@plugscape/sdk";
import { cleanText, liveMediaId } from "./cards.ts";
import { LIVE_API_SITE, LIVE_SITE } from "./consts.ts";
import { biliRequest, fetchText, httpsUrl, requireData } from "./http.ts";
import { errorText, logWarn } from "./logger.ts";
import { cookieValue } from "./session.ts";
import { numericId, plainText, positiveNumber } from "./util.ts";

export interface RoomInfo {
  uid?: unknown;
  room_id?: unknown;
  title?: unknown;
  user_cover?: unknown;
  keyframe?: unknown;
  live_status?: unknown;
  online?: unknown;
  attention?: unknown;
  description?: unknown;
  area_name?: unknown;
  parent_area_name?: unknown;
  live_time?: unknown;
}

export interface LiveUserInfo {
  uid?: unknown;
  uname?: unknown;
  face?: unknown;
}

interface StreamCodecInfo {
  session?: unknown;
}

interface StreamFormatInfo {
  codec?: StreamCodecInfo[];
}

interface StreamProtocolInfo {
  format?: StreamFormatInfo[];
}

interface RoomPlayInfoData {
  playurl_info?: {
    playurl?: {
      stream?: StreamProtocolInfo[];
    };
  };
}

/**
 * 直播清晰度：同一个清晰度在多个 CDN 上有镜像地址，
 * 详情页只按清晰度给一条线路，其余地址作为该线路的备用。
 */
export interface LiveQuality {
  /** 清晰度名，例如「原画」。 */
  name: string;
  /** 分辨率，例如「1920x1080」；解析不到时为空串。 */
  resolution: string;
  /** 站点给的清晰度序号，越小越清晰；缺失时用出现顺序。 */
  order: number;
  /** 主地址。 */
  url: string;
  /** 同一清晰度在其它 CDN/编码上的地址。 */
  backups: string[];
}

const STREAM_INF_PREFIX = "#EXT-X-STREAM-INF:";

export function liveReferer(roomId = ""): string {
  return roomId ? `${LIVE_SITE}/${roomId}` : `${LIVE_SITE}/`;
}

export function isLive(room: RoomInfo): boolean {
  return Number(room.live_status) === 1;
}

export async function fetchRoomInfo(roomId: string): Promise<RoomInfo> {
  const { envelope } = await biliRequest<RoomInfo>("/room/v1/Room/get_info", {
    live: true,
    params: { room_id: roomId },
    referer: liveReferer(roomId),
  });
  return requireData(envelope);
}

/** 主播昵称与头像来自另一个接口，缺字段时由调用方退回到房号。 */
export async function fetchRoomOwner(uid: string): Promise<LiveUserInfo> {
  const { envelope } = await biliRequest<{ info?: LiveUserInfo }>(
    "/live_user/v1/Master/info",
    { live: true, params: { uid }, referer: liveReferer() },
  );
  return requireData(envelope).info ?? {};
}

/** 解析 `#EXT-X-STREAM-INF` 属性，引号内的逗号不参与分割。 */
export function parseStreamInf(line: string): Record<string, string> {
  const content = line.startsWith(STREAM_INF_PREFIX)
    ? line.slice(STREAM_INF_PREFIX.length)
    : line;
  const attributes: Record<string, string> = {};
  let current = "";
  let inQuotes = false;
  const flush = () => {
    const trimmed = current.trim();
    current = "";
    const delimiter = trimmed.indexOf("=");
    if (delimiter <= 0) return;
    attributes[trimmed.slice(0, delimiter).trim()] = trimmed
      .slice(delimiter + 1)
      .trim()
      .replace(/^"|"$/g, "");
  };
  for (const char of content) {
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }
    if (char === "," && !inQuotes) {
      flush();
      continue;
    }
    current += char;
  }
  flush();
  return attributes;
}

function absoluteUrl(value: string, base: string): string | undefined {
  if (!value) return undefined;
  try {
    return httpsUrl(new URL(value, base).href);
  } catch {
    return undefined;
  }
}

function orderOf(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

/**
 * 从 master m3u8 里抽取清晰度。
 *
 * 站点会为同一档清晰度列出多个 CDN 镜像（`BILI-QN` 相同、`PATHWAY-ID` 不同），
 * 这里按 qn 合并：第一条作主地址，其余放进 `backups`，避免详情页出现重复线路。
 */
export function parseMasterPlaylist(
  text: string,
  baseUrl: string,
): LiveQuality[] {
  if (!text.includes("#EXTM3U")) return [];
  const lines = text.split(/\r?\n/);
  const qualities = new Map<string, LiveQuality>();
  let seen = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? "";
    if (!line.startsWith(STREAM_INF_PREFIX)) continue;
    const attributes = parseStreamInf(line);
    let target = "";
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = lines[next]?.trim() ?? "";
      if (!candidate || candidate.startsWith("#")) continue;
      target = candidate;
      break;
    }
    const url = absoluteUrl(target, baseUrl);
    if (!url) continue;

    seen += 1;
    const display = plainText(attributes["BILI-DISPLAY"]);
    const name = display || `线路 ${seen}`;
    const resolution = plainText(attributes.RESOLUTION);
    // 没有 qn 时退回「名称 + 分辨率」当分组键。
    const key = plainText(attributes["BILI-QN"]) || `${name}|${resolution}`;
    const existing = qualities.get(key);
    if (existing) {
      if (url !== existing.url && !existing.backups.includes(url)) {
        existing.backups.push(url);
      }
      continue;
    }
    qualities.set(key, {
      name,
      resolution,
      order: orderOf(attributes["BILI-ORDER"], qualities.size),
      url,
      backups: [],
    });
  }
  return [...qualities.values()].sort(
    (left, right) => left.order - right.order,
  );
}

/** 详情页显示的清晰度名，例如「原画 1920x1080」。 */
export function qualityTitle(quality: LiveQuality): string {
  return [quality.name, quality.resolution]
    .filter((part) => part.length > 0)
    .join(" ");
}

/** 直播地址的流类型：flv 直连与 m3u8 各自需要不同的播放策略。 */
export function liveStreamKind(url: string): "hls" | "flv" {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".flv") ? "flv" : "hls";
  } catch {
    return "hls";
  }
}

function masterPlaylistUrl(roomId: string, session: string): string {
  const mid = cookieValue("DedeUserID") ?? "0";
  const params = [
    `cid=${encodeURIComponent(roomId)}`,
    `mid=${encodeURIComponent(mid)}`,
    "pt=web",
    "p2p_type=1",
    "net=0",
    "free_type=0",
    "build=0",
    "feature=0",
    "qn=10000",
    "drm_type=0,1,2,3",
    "cam_id=0",
    `stream_name=${encodeURIComponent(session)}`,
  ];
  return `${LIVE_API_SITE}/xlive/play-gateway/master/url?${params.join("&")}`;
}

/** master m3u8 需要带登录 Cookie（mid 参与鉴权），失败时回退到单线 flv。 */
async function masterVariants(roomId: string): Promise<LiveQuality[]> {
  const { envelope } = await biliRequest<RoomPlayInfoData>(
    "/xlive/web-room/v2/index/getRoomPlayInfo",
    {
      live: true,
      params: {
        room_id: roomId,
        protocol: "0,1",
        format: "0,1,2",
        codec: "0,1",
        qn: 10000,
        platform: "web",
        ptype: 8,
        dolby: 5,
        panoramic: 1,
      },
      referer: liveReferer(roomId),
    },
  );
  const session = plainText(
    requireData(envelope).playurl_info?.playurl?.stream?.[0]?.format?.[0]
      ?.codec?.[0]?.session,
  );
  if (!session) return [];
  const url = masterPlaylistUrl(roomId, session);
  const text = await fetchText(url, {
    referer: liveReferer(roomId),
    withSession: true,
  });
  return parseMasterPlaylist(text, url);
}

/** 旧接口的直连地址，作为 m3u8 不可用时的兜底：一条线路，其余地址当备用。 */
async function flvQualities(roomId: string): Promise<LiveQuality[]> {
  const { envelope } = await biliRequest<{ durl?: Array<{ url?: unknown }> }>(
    "/room/v1/Room/playUrl",
    {
      live: true,
      params: { cid: roomId, platform: "web", quality: 4 },
      referer: liveReferer(roomId),
    },
  );
  const urls = (requireData(envelope).durl ?? [])
    .map((segment) => httpsUrl(segment?.url))
    .filter((url): url is string => url !== undefined);
  const [primary, ...backups] = urls;
  if (!primary) return [];
  return [{ name: "原画", resolution: "", order: 0, url: primary, backups }];
}

export async function liveQualities(roomId: string): Promise<LiveQuality[]> {
  try {
    const qualities = await masterVariants(roomId);
    if (qualities.length > 0) return qualities;
    logWarn("直播间未返回清晰度线路，回退到直连地址", { roomId });
  } catch (error) {
    logWarn("获取直播播放列表失败，回退到直连地址", {
      roomId,
      error: errorText(error),
    });
  }
  return flvQualities(roomId);
}

/**
 * 每档清晰度一集；同一清晰度的其它 CDN 地址放进 `extras.backups`，
 * 取流时转成备用线路，宿主播放页里可以手动切换。
 */
export function liveEpisodes(
  roomId: string,
  qualities: LiveQuality[],
): Episode[] {
  const mediaId = liveMediaId(roomId);
  return qualities.map((quality, index) => ({
    id: `${mediaId}:${index}`,
    index: index + 1,
    title: qualityTitle(quality),
    danmaku: { type: "custom", stream: true },
    extras: {
      roomId,
      url: quality.url,
      kind: liveStreamKind(quality.url),
      ...(quality.backups.length > 0
        ? { backups: quality.backups.join("\n") }
        : {}),
    },
  }));
}

/** 详情页头部信息：热度、关注数、分区与开播状态。 */
export function describeRoom(
  room: RoomInfo,
  owner: LiveUserInfo,
): string | undefined {
  const live = isLive(room);
  const header = [
    cleanText(owner.uname),
    live ? "直播中" : "未开播",
    live ? plainText(room.live_time) : "",
  ].filter((item) => item.length > 0);
  const stats = [
    positiveNumber(room.online) ? `🔥 ${Math.trunc(Number(room.online))}` : "",
    positiveNumber(room.attention)
      ? `❤ ${Math.trunc(Number(room.attention))}`
      : "",
    [plainText(room.parent_area_name), plainText(room.area_name)]
      .filter((item) => item.length > 0)
      .join("/"),
  ].filter((item) => item.length > 0);
  const lines = [header.join(" | "), stats.join(" | ")].filter(
    (line) => line.length > 0,
  );
  const description = plainText(room.description);
  if (description) lines.push("", description);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** 房间号可能来自短号，详情里统一用接口返回的长号。 */
export function roomIdOf(room: RoomInfo, fallback: string): string {
  return numericId(room.room_id) ?? fallback;
}
