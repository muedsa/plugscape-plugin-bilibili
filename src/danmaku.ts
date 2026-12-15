import type {
  DanmakuComment,
  Episode,
  ProtoFields,
  ProtoObject,
  ProtoSchema,
} from "@plugscape/sdk";
import { assets, protobuf, SourceError } from "@plugscape/sdk";
import { decodeEntities } from "./cards.ts";
import {
  API_SITE,
  DANMAKU_MAX_COMMENTS,
  DANMAKU_MAX_SEGMENTS,
  DANMAKU_SEGMENT_CONCURRENCY,
  DANMAKU_SEGMENT_SECONDS,
  DANMAKU_SITE,
  DANMAKU_TIMEOUT_MS,
  MAIN_SITE,
} from "./consts.ts";
import { fetchBytes, fetchText } from "./http.ts";
import { errorText, logDebug, logInfo, logWarn } from "./logger.ts";
import { numericId, plainText, positiveNumber } from "./util.ts";

/** 分片弹幕的描述集与消息名，来自 `proto/dm.proto`（protoc 生成 `proto/dm.pb`）。 */
const DM_PROTO_ASSET = "proto/dm.pb";
const DM_SEGMENT_MESSAGE = "bilibili.community.service.dm.v1.DmSegMobileReply";

/** 只提取展示需要的字段；64 位 id 由 SDK 以十进制字符串返回。 */
const DM_SEGMENT_FIELDS = {
  elems: {
    field: 1,
    type: "message",
    repeated: true,
    fields: {
      id: { field: 1, type: "int64" },
      progress: { field: 2, type: "int32" },
      mode: { field: 3, type: "int32" },
      fontsize: { field: 4, type: "int32" },
      color: { field: 5, type: "uint32" },
      content: { field: 7, type: "string" },
      idStr: { field: 12, type: "string" },
    },
  },
} as const satisfies ProtoFields;

let segmentSchema: ProtoSchema | undefined;
let segmentSchemaLoading: Promise<ProtoSchema> | undefined;

/** 描述集只在当前会话里加载一次，之后复用同一个句柄。 */
async function danmakuSchema(): Promise<ProtoSchema> {
  if (segmentSchema) return segmentSchema;
  segmentSchemaLoading ??= (async () => {
    const descriptor = await assets.readBytes(DM_PROTO_ASSET);
    const schema = await protobuf.load(descriptor);
    segmentSchema = schema;
    return schema;
  })();
  try {
    return await segmentSchemaLoading;
  } catch (error) {
    // 失败后清掉进行中的句柄，下次调用可以重试。
    segmentSchemaLoading = undefined;
    throw error;
  }
}

/** 清空描述集缓存，供热重载或测试重新加载。 */
export function resetDanmakuSchema(): void {
  segmentSchema = undefined;
  segmentSchemaLoading = undefined;
}

/** 弹幕模式：1/2/3 滚动、4 底部、5 顶部；6 逆向、7/8/9 高级或代码弹幕不展示。 */
export function danmakuModeOf(value: unknown): DanmakuComment["mode"] | null {
  switch (Number(value)) {
    case 1:
    case 2:
    case 3:
      return "scroll";
    case 4:
      return "bottom";
    case 5:
      return "top";
    default:
      return null;
  }
}

/** RGB 取值校验；越界或非整数时交给宿主使用默认颜色。 */
export function danmakuColorOf(value: unknown): number | undefined {
  const color = Number(value);
  return Number.isInteger(color) && color >= 0 && color <= 0xffffff
    ? color
    : undefined;
}

/** 字号取值校验。 */
export function danmakuSizeOf(value: unknown): number | undefined {
  const size = Number(value);
  return Number.isInteger(size) && size > 0 && size <= 0x7fffffff
    ? size
    : undefined;
}

function protoNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** 64 位 id 在宿主里是十进制字符串，优先用 `idStr`。 */
function danmakuIdOf(elem: ProtoObject): string | undefined {
  const idStr = plainText(elem.idStr);
  if (idStr) return idStr;
  const id = typeof elem.id === "string" ? elem.id.trim() : "";
  return /^\d{1,20}$/.test(id) ? id : undefined;
}

/** 把宿主解码出的 `DanmakuElem` 转成弹幕，过滤不可展示的类型。 */
function commentOf(elem: ProtoObject): DanmakuComment | undefined {
  const text = plainText(elem.content);
  const progress = protoNumber(elem.progress);
  const mode = danmakuModeOf(elem.mode);
  if (!text || mode === null || progress === undefined || progress < 0) {
    return undefined;
  }
  const color = danmakuColorOf(elem.color);
  const size = danmakuSizeOf(elem.fontsize);
  const id = danmakuIdOf(elem);
  return {
    ...(id === undefined ? {} : { id }),
    timeMs: Math.round(progress),
    mode,
    ...(color === undefined ? {} : { color }),
    ...(size === undefined ? {} : { size }),
    text,
  };
}

/**
 * 解析一个弹幕分片。优先用 `protobuf.extract` 只取需要的字段；
 * 字段预算超限时回退到描述集解码，同一份原始字节只解码一次。
 */
export async function parseDanmakuSegment(
  bytes: Uint8Array,
): Promise<DanmakuComment[]> {
  let elems: ProtoObject[];
  try {
    const extracted = await protobuf.extract(bytes, DM_SEGMENT_FIELDS);
    elems = extracted.elems as unknown as ProtoObject[];
  } catch (error) {
    if (!(error instanceof SourceError) || error.code !== "LIMIT_EXCEEDED") {
      throw error;
    }
    // 提取规则有固定读取预算；超限时退回描述集解码，避免丢整片弹幕。
    const schema = await danmakuSchema();
    const reply = await schema.decode(DM_SEGMENT_MESSAGE, bytes);
    elems = Array.isArray(reply.elems) ? (reply.elems as ProtoObject[]) : [];
  }
  const comments: DanmakuComment[] = [];
  for (const elem of elems) {
    if (!elem || typeof elem !== "object" || Array.isArray(elem)) continue;
    const comment = commentOf(elem);
    if (comment) comments.push(comment);
  }
  return comments;
}

/**
 * 解析 B 站弹幕 XML（分片接口不可用时的兜底）。
 * `p` 属性依次为：出现时间(秒)、模式、字号、颜色、发送时间戳、弹幕池、用户哈希、行号。
 */
export function parseDanmakuXml(xml: string): DanmakuComment[] {
  const comments: DanmakuComment[] = [];
  for (const match of xml.matchAll(/<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g)) {
    const attributes = match[1]?.split(",") ?? [];
    const [time, mode, size, color, , , , id] = attributes;
    const seconds = Number(time);
    const timeMs = Math.round(seconds * 1000);
    const text = decodeEntities(match[2] ?? "").trim();
    if (!time || !Number.isSafeInteger(timeMs) || seconds < 0 || !text)
      continue;
    const fontSize = Number(size);
    const rgb = Number(color);
    comments.push({
      id: id || undefined,
      timeMs,
      // 4 固定底部，5 固定顶部，其余（含高级弹幕 7/8）按滚动处理。
      mode: mode === "4" ? "bottom" : mode === "5" ? "top" : "scroll",
      color:
        color && Number.isInteger(rgb) && rgb >= 0 && rgb <= 0xffffff
          ? rgb
          : undefined,
      size:
        Number.isInteger(fontSize) && fontSize > 0 && fontSize <= 0x7fffffff
          ? fontSize
          : undefined,
      text,
    });
  }
  return comments;
}

function danmakuReferer(episode: Episode): string {
  const bvid = episode.extras?.bvid ?? "";
  return bvid ? `${MAIN_SITE}/video/${bvid}/` : `${MAIN_SITE}/`;
}

async function fetchSegment(
  cid: string,
  aid: string,
  index: number,
  referer: string,
): Promise<DanmakuComment[]> {
  const query = [
    "type=1",
    `oid=${encodeURIComponent(cid)}`,
    `pid=${encodeURIComponent(aid)}`,
    `segment_index=${index}`,
  ].join("&");
  const started = Date.now();
  const bytes = await fetchBytes(`${API_SITE}/x/v2/dm/web/seg.so?${query}`, {
    referer,
    timeoutMs: DANMAKU_TIMEOUT_MS,
  });
  const comments = await parseDanmakuSegment(bytes);
  logDebug("弹幕分片", {
    index,
    bytes: bytes.length,
    comments: comments.length,
    ms: Date.now() - started,
  });
  return comments;
}

/**
 * 逐片拉取弹幕。知道时长时按 6 分钟一片精确计算；
 * 不知道时长时最多拉 40 片，并在连续两片为空后提前停止。
 */
async function fetchSegments(
  episode: Episode,
  cid: string,
  aid: string,
): Promise<DanmakuComment[]> {
  const referer = danmakuReferer(episode);
  const duration = positiveNumber(episode.extras?.duration);
  const planned = duration
    ? Math.min(
        DANMAKU_MAX_SEGMENTS,
        Math.max(1, Math.ceil(duration / DANMAKU_SEGMENT_SECONDS)),
      )
    : DANMAKU_MAX_SEGMENTS;

  const comments = new Map<string, DanmakuComment>();
  const startedAt = Date.now();
  let failed = 0;
  let fetched = 0;
  let consecutiveEmpty = 0;

  for (let start = 1; start <= planned; start += DANMAKU_SEGMENT_CONCURRENCY) {
    const indices: number[] = [];
    for (
      let index = start;
      index <= Math.min(start + DANMAKU_SEGMENT_CONCURRENCY - 1, planned);
      index += 1
    ) {
      indices.push(index);
    }
    const settled = await Promise.allSettled(
      indices.map((index) => fetchSegment(cid, aid, index, referer)),
    );

    for (const result of settled) {
      fetched += 1;
      if (result.status === "rejected") {
        failed += 1;
        consecutiveEmpty = 0;
        logWarn("弹幕分片请求失败", { error: errorText(result.reason) });
        continue;
      }
      if (result.value.length === 0) {
        consecutiveEmpty += 1;
        continue;
      }
      consecutiveEmpty = 0;
      for (const comment of result.value) {
        const key = comment.id
          ? `id:${comment.id}`
          : `${comment.timeMs}:${comment.text}`;
        if (!comments.has(key)) comments.set(key, comment);
      }
    }

    if (comments.size >= DANMAKU_MAX_COMMENTS) break;
    // 时长未知时，连续两片为空基本意味着已经越过视频结尾。
    if (duration === undefined && consecutiveEmpty >= 2 && fetched >= 4) break;
  }

  if (comments.size === 0) {
    throw new SourceError("NETWORK", "弹幕分片接口未返回内容");
  }
  logDebug("弹幕拉取统计", {
    cid,
    planned,
    fetched,
    failed,
    comments: comments.size,
    truncated: comments.size >= DANMAKU_MAX_COMMENTS,
    ms: Date.now() - startedAt,
  });
  if (failed > 0) {
    logWarn("部分弹幕分片缺失", { cid, failed, fetched });
  }
  if (comments.size >= DANMAKU_MAX_COMMENTS) {
    logWarn("弹幕数量过多，已截断", { cid, limit: DANMAKU_MAX_COMMENTS });
  }
  return [...comments.values()]
    .sort((a, b) => a.timeMs - b.timeMs)
    .slice(0, DANMAKU_MAX_COMMENTS);
}

/** 分片接口不可用时的旧接口兜底。 */
async function fetchXmlDanmaku(
  episode: Episode,
  cid: string,
): Promise<DanmakuComment[]> {
  try {
    const xml = await fetchText(`${DANMAKU_SITE}/${cid}.xml`, {
      referer: danmakuReferer(episode),
      timeoutMs: DANMAKU_TIMEOUT_MS,
    });
    const comments = parseDanmakuXml(xml);
    logDebug("弹幕 XML 兜底完成", { cid, comments: comments.length });
    return comments;
  } catch (error) {
    logWarn("弹幕 XML 接口也失败", { cid, error: errorText(error) });
    return [];
  }
}

/**
 * 开播前批量加载稿件静态弹幕。
 * 优先走官方分片接口（protobuf，覆盖完整），缺 aid 或接口异常时回退 XML。
 * 直播间剧集没有 CID，直接返回空列表。
 */
export async function getEpisodeDanmaku(
  episode: Episode,
): Promise<DanmakuComment[]> {
  const cid = numericId(episode.extras?.cid);
  if (!cid) {
    logWarn("剧集缺少弹幕 CID，跳过弹幕加载", { episode: episode.id });
    return [];
  }
  const aid = numericId(episode.extras?.aid);
  if (!aid) {
    logWarn("剧集缺少 aid，改用弹幕 XML 接口", { cid });
    return fetchXmlDanmaku(episode, cid);
  }

  try {
    const comments = await fetchSegments(episode, cid, aid);
    logInfo("弹幕加载完成", {
      cid,
      source: "segment",
      comments: comments.length,
    });
    return comments;
  } catch (error) {
    logWarn("弹幕分片接口失败，回退 XML", {
      cid,
      error: errorText(error),
    });
    return fetchXmlDanmaku(episode, cid);
  }
}
