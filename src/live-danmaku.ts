import {
  compression,
  cookies,
  type DanmakuStreamCleanup,
  type Episode,
  type FrameOptions,
  type FrameResult,
  type LiveDanmakuComment,
  SourceError,
  bytes as sdkBytes,
  type WebSocketHandle,
  ws,
} from "@plugscape/sdk";
import { config } from "./config.ts";
import { CHROME_USER_AGENT, LIVE_SITE } from "./consts.ts";
import { danmakuColorOf, danmakuModeOf, danmakuSizeOf } from "./danmaku.ts";
import { biliRequest, requireData } from "./http.ts";
import {
  errorText,
  isDebugEnabled,
  logDebug,
  logInfo,
  logWarn,
} from "./logger.ts";
import { cookieValue } from "./session.ts";
import { numericId, plainText, positiveNumber, textOf } from "./util.ts";

/**
 * 直播弹幕：直播间 WebSocket 长连接。
 *
 * 流程与网页端一致：签名取 `getDanmuInfo` 拿到 token 与弹幕服务器 →
 * 连接 `wss://<host>:<wss_port>/sub` → 发送鉴权包（op=7）→ 每 30 秒心跳（op=2）→
 * 服务端推送通知包（op=5），包体可能是明文 JSON、zlib 或 brotli 压缩的包序列。
 */

const OP_HEARTBEAT = 2;
const OP_HEARTBEAT_REPLY = 3;
const OP_CMD = 5;
const OP_AUTH = 7;
const OP_AUTH_REPLY = 8;

const VER_ZLIB = 2;
const VER_BROTLI = 3;

/** 与服务端协商 zlib（protover 2），宿主一定有该解压能力。 */
const AUTH_PROTOVER = 2;
/** 网页端心跳包体是这个字符串，服务端按 op=2 识别。 */
const HEARTBEAT_BODY = "[object Object]";
const HEARTBEAT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 15_000;
/** 断线重连次数与每次的基础等待时间。 */
const MAX_RECONNECT = 3;
const RECONNECT_DELAY_MS = 3000;
/** 压缩包最多展开几层，避免异常数据递归过深。 */
const MAX_PACKET_DEPTH = 3;
/** 单条合并弹幕一次最多补发多少条，防止连击刷屏。 */
const MAX_COMBO_BURST = 20;
/** 调试用阈值：两包间隔超过 10 秒或单次解出 10 个包时各记一条。 */
const DEBUG_PACKET_GAP_MS = 10_000;
const DEBUG_BACKLOG_PACKETS = 10;
/** 平滑队列上限：溢出时丢最旧的，避免长时间卡顿后补发一大坨。 */
const SMOOTH_QUEUE_LIMIT = 240;
/** 每个 tick 最多交给宿主几条：批次越小，宿主越不会在同一时刻抢轨道。 */
const SMOOTH_MAX_PER_TICK = 2;
/** 目标排空时长：积压时按这个时间均摊，队列再长也不超过单次上限。 */
const SMOOTH_TARGET_MS = 800;

const CMD_SEPARATOR_MAX_CODE = 0x1f;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8");

interface DanmuInfoData {
  token?: unknown;
  host_list?: Array<{ host?: unknown; wss_port?: unknown }>;
}

/** 展开后的直播报文：`version` 为协议版本，`op` 为命令字。 */
export interface LivePacket {
  version: number;
  op: number;
  body: Uint8Array;
}

/** B 站直播协议分包参数：16 字节固定头，包长含头，大端。 */
const LIVE_FRAME_OPTIONS = {
  headerSize: 16,
  lengthOffset: 0,
  lengthType: "uint32",
  endian: "big",
  lengthIncludesHeader: true,
  headerLength: { offset: 4, type: "uint16" },
  maxFrameSize: 1024 * 1024,
} as const satisfies FrameOptions;

/** 单条 WS 消息展开后最多交付多少个完整包。 */
const MAX_PACKETS_PER_MESSAGE = 4096;

/** 跨消息续接的直播分包器：不完整的尾部留到下一次 push。 */
export interface LivePacketPump {
  push(data: Uint8Array): Promise<LivePacket[]>;
  reset(): void;
}

/** 调试详情构造计数：测试用它确认关闭调试后没有构造日志数据。 */
export const debugStats = { packetDetails: 0 };

function toBytes(data: string | Uint8Array): Uint8Array {
  return typeof data === "string" ? TEXT_ENCODER.encode(data) : data;
}

/** 按 16 字节头打包一条报文。 */
function encodePacket(
  op: number,
  body: string | Uint8Array,
  version = 1,
): Uint8Array {
  const payload = typeof body === "string" ? TEXT_ENCODER.encode(body) : body;
  const buffer = new Uint8Array(16 + payload.length);
  const view = new DataView(buffer.buffer);
  view.setUint32(0, buffer.length);
  view.setUint16(4, 16);
  view.setUint16(6, version);
  view.setUint32(8, op);
  view.setUint32(12, 1);
  buffer.set(payload, 16);
  return buffer;
}

function packetOf(frame: FrameResult["frames"][number]): LivePacket {
  const header = new DataView(
    frame.header.buffer,
    frame.header.byteOffset,
    frame.header.byteLength,
  );
  return {
    version: header.getUint16(6),
    op: header.getUint32(8),
    body: frame.body,
  };
}

/**
 * 展开压缩块。zlib/brotli 解压出的字节必须自己重新分包，不能和外层 WS 的
 * 尾部拼接；压缩块里出现残包时丢弃这一块，不影响后续报文。
 */
async function expandFrames(
  roomId: string,
  frames: FrameResult["frames"],
  depth: number,
  state: { total: number },
): Promise<LivePacket[]> {
  if (depth > MAX_PACKET_DEPTH) return [];
  const packets: LivePacket[] = [];
  for (const frame of frames) {
    const packet = packetOf(frame);
    if (packet.version === VER_ZLIB || packet.version === VER_BROTLI) {
      let inner: FrameResult;
      try {
        const decompressed = await compression.decompress(
          packet.version === VER_ZLIB ? "zlib" : "brotli",
          packet.body,
        );
        inner = await sdkBytes.splitFrames(decompressed, LIVE_FRAME_OPTIONS);
      } catch (error) {
        logWarn("直播弹幕压缩块解析失败", {
          roomId,
          error: errorText(error),
        });
        continue;
      }
      if (inner.remaining.length > 0) {
        logWarn("直播弹幕压缩块分包不完整", {
          roomId,
          bytes: inner.remaining.length,
        });
        continue;
      }
      packets.push(
        ...(await expandFrames(roomId, inner.frames, depth + 1, state)),
      );
      continue;
    }
    state.total += 1;
    if (state.total > MAX_PACKETS_PER_MESSAGE) {
      throw new SourceError("LIMIT_EXCEEDED", "直播弹幕单次报文过多");
    }
    packets.push(packet);
  }
  return packets;
}

/**
 * 创建一个跨消息续接的分包器。WebSocket 数据可能只到达半个包头或半个正文，
 * 未凑齐的部分通过 `bytes.splitFrames` 的 `remaining` 留到下一次 push。
 */
export function createLivePacketPump(roomId: string): LivePacketPump {
  let remaining: Uint8Array = new Uint8Array(0);
  return {
    async push(data) {
      const input =
        remaining.length === 0
          ? data
          : await sdkBytes.concat([remaining, data]);
      remaining = new Uint8Array(0);
      const split = await sdkBytes.splitFrames(input, LIVE_FRAME_OPTIONS);
      remaining = split.remaining;
      return expandFrames(roomId, split.frames, 0, { total: 0 });
    },
    reset() {
      remaining = new Uint8Array(0);
    },
  };
}

/**
 * 命令体里可能拼接多个 JSON，用控制字符分隔。
 * 这里按字符码切分而不是正则，避免把控制字符写进正则字面量。
 */
function splitCommandText(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (const char of text) {
    if (char.charCodeAt(0) <= CMD_SEPARATOR_MAX_CODE) {
      if (current.length > 0) parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

/** 解析一个命令包里的所有 JSON 消息。 */
function decodeCmdPayload(body: Uint8Array): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [];
  for (const part of splitCommandText(TEXT_DECODER.decode(body))) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object") {
        messages.push(parsed as Record<string, unknown>);
      }
    } catch {
      // 无法解析的片段直接忽略，不影响同一包内的其他消息。
    }
  }
  return messages;
}

/** 心跳回执（op=3）的 body 是 4 字节大端 int，表示人气值。 */
function popularityOf(body: Uint8Array): number | undefined {
  if (body.length !== 4) return undefined;
  return new DataView(body.buffer, body.byteOffset, 4).getInt32(0);
}

/** 鉴权回包的 body 形如 `{"code":0}`；解析不出 code 时返回 undefined。 */
function authCodeOf(body: Uint8Array): number | undefined {
  try {
    const parsed = JSON.parse(TEXT_DECODER.decode(body).trim()) as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    const code = Number((parsed as { code?: unknown }).code);
    return Number.isFinite(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/** `DANMU_MSG:4:0:2:2:2:0` 这类命令只取冒号前的部分。 */
function cmdNameOf(message: Record<string, unknown>): string {
  const cmd = plainText(message.cmd);
  const delimiter = cmd.indexOf(":");
  return delimiter >= 0 ? cmd.slice(0, delimiter) : cmd;
}

function parseHexColor(value: unknown): number | undefined {
  const text = plainText(value).replace(/^#|^0x/i, "");
  if (!/^[0-9a-f]{6}$/i.test(text)) return undefined;
  return Number.parseInt(text, 16);
}

function normalDanmaku(
  message: Record<string, unknown>,
): LiveDanmakuComment | undefined {
  const info = message.info;
  if (!Array.isArray(info)) return undefined;
  const property = Array.isArray(info[0]) ? info[0] : [];
  const text = typeof info[1] === "string" ? info[1].trim() : "";
  if (!text) return undefined;
  const mode = danmakuModeOf(property[1]);
  if (!mode) return undefined;
  const color = danmakuColorOf(property[3]);
  const size = danmakuSizeOf(property[2]);
  return {
    mode,
    text,
    ...(color === undefined ? {} : { color }),
    ...(size === undefined ? {} : { size }),
  };
}

function superChatDanmaku(
  message: Record<string, unknown>,
  priceKey: "price" | "rmb",
  idKey: "id" | "msg_id",
): LiveDanmakuComment[] {
  const data = message.data;
  if (!data || typeof data !== "object") return [];
  const payload = data as Record<string, unknown>;
  const text = plainText(payload.message);
  if (!text) return [];
  // 价格与 id 在不同命令里可能是数字或字符串。
  const price = textOf(payload[priceKey]);
  const color = parseHexColor(payload.message_font_color);
  const id = textOf(payload[idKey]);
  return [
    {
      ...(id ? { id } : {}),
      mode: "bottom",
      text: `[SC-¥${price}] ${text}`,
      ...(color === undefined ? {} : { color }),
    },
  ];
}

function comboDanmaku(
  message: Record<string, unknown>,
  counts: Map<string, number>,
): LiveDanmakuComment[] {
  const data = message.data;
  if (!data || typeof data !== "object") return [];
  const payload = data as Record<string, unknown>;
  if (Number(payload.type) !== 102) return [];
  let detail: unknown;
  try {
    detail = JSON.parse(plainText(payload.data));
  } catch {
    return [];
  }
  if (!detail || typeof detail !== "object") return [];
  const combo = (detail as Record<string, unknown>).combo;
  if (!Array.isArray(combo)) return [];

  const comments: LiveDanmakuComment[] = [];
  for (const entry of combo) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = textOf(item.id);
    const count = Math.trunc(positiveNumber(item.cnt) ?? 0);
    const text = plainText(item.content);
    if (!id || count <= 0 || !text) continue;
    const sent = counts.get(id) ?? 0;
    if (count <= sent) continue;
    counts.set(id, count);
    // 连击只补发增量，并限制单次补发数量。
    for (
      let index = 0;
      index < Math.min(count - sent, MAX_COMBO_BURST);
      index += 1
    ) {
      comments.push({ mode: "scroll", text });
    }
  }
  return comments;
}

function systemDanmaku(
  message: Record<string, unknown>,
  label: string,
): LiveDanmakuComment[] {
  const text = plainText(message.msg);
  return text
    ? [{ mode: "bottom", color: 0xff0000, text: `[${label}] ${text}` }]
    : [];
}

/** 把一条通知命令翻译成宿主弹幕。 */
function commentsOf(
  message: Record<string, unknown>,
  counts: Map<string, number>,
): LiveDanmakuComment[] {
  switch (cmdNameOf(message)) {
    case "DANMU_MSG": {
      const comment = normalDanmaku(message);
      return comment ? [comment] : [];
    }
    case "SUPER_CHAT_MESSAGE":
      return superChatDanmaku(message, "price", "id");
    case "LIVE_OPEN_PLATFORM_SUPER_CHAT":
      return superChatDanmaku(message, "rmb", "msg_id");
    case "DM_INTERACTION":
      return comboDanmaku(message, counts);
    case "WARNING":
      return systemDanmaku(message, "直播警告");
    case "CUT_OFF":
      return systemDanmaku(message, "直播切断");
    default:
      return [];
  }
}

/** 取弹幕服务器地址与鉴权 token。 */
async function fetchDanmakuServer(
  roomId: string,
): Promise<{ url: string; token: string }> {
  const { envelope } = await biliRequest<DanmuInfoData>(
    "/xlive/web-room/v1/index/getDanmuInfo",
    {
      live: true,
      signed: true,
      params: { id: roomId, type: 0 },
      referer: `${LIVE_SITE}/${roomId}`,
    },
  );
  const data = requireData(envelope);
  const token = plainText(data.token);
  const host = (Array.isArray(data.host_list) ? data.host_list : [])
    .map((item) => ({
      host: plainText(item?.host),
      port: positiveNumber(item?.wss_port),
    }))
    .find((item) => item.host.length > 0 && item.port !== undefined);
  if (!token || !host || host.port === undefined) {
    throw new SourceError("PARSE", "直播间未返回弹幕连接参数");
  }
  return { token, url: `wss://${host.host}:${Math.trunc(host.port)}/sub` };
}

/**
 * 订阅直播弹幕。
 *
 * 连接与重连都在后台进行，函数本身立即返回清理函数；宿主离开播放页时调用它。
 */
export async function startLiveDanmaku(
  episode: Episode,
  emit: (comments: LiveDanmakuComment[]) => void,
): Promise<DanmakuStreamCleanup> {
  const roomId = numericId(episode.extras?.roomId);
  if (!roomId) {
    logWarn("直播剧集缺少房间号，无法订阅弹幕", { episode: episode.id });
    return () => {};
  }

  let closed = false;
  let handle: WebSocketHandle | undefined;
  let packetPump: LivePacketPump | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let connecting = false;
  /** 是否已经收到 code=0 的鉴权回包；心跳与重连计数都以它为准。 */
  let authed = false;
  let emittedTotal = 0;
  let firstBatchLogged = false;
  /** 调试用：握手与鉴权耗时、上一包时间。 */
  let handshakeStartedAt: number | undefined;
  let authSentAt: number | undefined;
  let lastPacketAt: number | undefined;
  /** 平滑发射队列：服务端整批到达时按设置间隔逐条交给宿主。 */
  let pending: LiveDanmakuComment[] = [];
  let smoothTimer: ReturnType<typeof setTimeout> | undefined;
  const comboCounts = new Map<string, number>();

  const clearTimers = (): void => {
    if (heartbeat !== undefined) clearInterval(heartbeat);
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
    heartbeat = undefined;
    reconnectTimer = undefined;
  };

  const stop = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    clearTimers();
    if (smoothTimer !== undefined) clearTimeout(smoothTimer);
    smoothTimer = undefined;
    pending = [];
    packetPump?.reset();
    packetPump = undefined;
    const current = handle;
    handle = undefined;
    if (current) {
      try {
        await current.close(1000);
      } catch {
        // 已经断开时忽略关闭错误。
      }
    }
    logInfo("直播弹幕订阅已结束", { roomId });
  };

  const scheduleReconnect = (reason: string): void => {
    if (closed) return;
    clearTimers();
    attempt += 1;
    if (attempt > MAX_RECONNECT) {
      logWarn("直播弹幕重连次数用尽", { roomId, attempt: attempt - 1 });
      return;
    }
    const delay = RECONNECT_DELAY_MS * attempt;
    logWarn("直播弹幕连接断开，准备重连", {
      roomId,
      reason,
      attempt,
      delayMs: delay,
    });
    reconnectTimer = setTimeout(() => {
      connect().catch((error: unknown) => {
        logWarn("直播弹幕重连失败", { roomId, error: errorText(error) });
        scheduleReconnect("重连失败");
      });
    }, delay);
  };

  /** 队列按 tick 排空：按 800ms 目标均摊，且单次不超过 2 条。 */
  const pumpSmooth = (): void => {
    if (smoothTimer !== undefined || closed) return;
    const interval = config.smoothMs;
    if (interval <= 0) {
      if (pending.length > 0) {
        const batch = pending;
        pending = [];
        emit(batch);
      }
      return;
    }
    smoothTimer = setTimeout(() => {
      smoothTimer = undefined;
      if (closed || pending.length === 0) return;
      const ticksLeft = Math.max(1, Math.floor(SMOOTH_TARGET_MS / interval));
      const count = Math.min(
        SMOOTH_MAX_PER_TICK,
        Math.max(1, Math.ceil(pending.length / ticksLeft)),
      );
      const batch = pending.splice(0, count);
      logDebug("直播弹幕平滑发射", {
        roomId,
        comments: batch.length,
        queued: pending.length,
      });
      try {
        emit(batch);
      } catch (error) {
        logWarn("直播弹幕平滑发射失败", {
          roomId,
          error: errorText(error),
        });
      }
      if (pending.length > 0) pumpSmooth();
    }, interval);
  };

  /**
   * 交给宿主的入口：关闭平滑时整批实时发射；否则固定/系统弹幕立即发
   * （独立轨道且有停留时长），滚动弹幕排队错峰，队列原本为空时首条立即发。
   */
  const deliver = (batch: LiveDanmakuComment[]): void => {
    if (closed || batch.length === 0) return;
    if (config.smoothMs <= 0) {
      emit(batch);
      return;
    }
    const immediate = batch.filter((comment) => comment.mode !== "scroll");
    const scrolling = batch.filter((comment) => comment.mode === "scroll");
    if (immediate.length > 0) emit(immediate);
    if (scrolling.length === 0) return;
    const wasEmpty = pending.length === 0;
    pending.push(...scrolling);
    if (pending.length > SMOOTH_QUEUE_LIMIT) {
      const dropped = pending.length - SMOOTH_QUEUE_LIMIT;
      pending = pending.slice(dropped);
      logDebug("直播弹幕平滑队列溢出", { roomId, dropped });
    }
    if (wasEmpty) {
      const first = pending.shift();
      if (first) emit([first]);
    }
    if (pending.length > 0) pumpSmooth();
  };

  const connect = async (): Promise<void> => {
    // 同一时间只允许一个连接过程，避免重连时叠加多个 socket。
    if (closed || connecting) return;
    connecting = true;
    try {
      const server = await fetchDanmakuServer(roomId);
      if (closed) return;
      const buvid = (await cookies.get(`${LIVE_SITE}/`, "buvid3"))?.value ?? "";
      if (closed) return;

      handshakeStartedAt = Date.now();
      const socket = await ws.connect(server.url, {
        headers: {
          "User-Agent": CHROME_USER_AGENT,
          Origin: LIVE_SITE,
          Referer: `${LIVE_SITE}/${roomId}`,
        },
        timeoutMs: CONNECT_TIMEOUT_MS,
      });
      if (closed) {
        await socket.close(1000).catch(() => {});
        return;
      }

      try {
        await socket.send(
          encodePacket(
            OP_AUTH,
            JSON.stringify({
              uid: Number(cookieValue("DedeUserID") ?? 0) || 0,
              roomid: Number(roomId),
              protover: AUTH_PROTOVER,
              buvid,
              platform: "web",
              type: 2,
              key: server.token,
            }),
          ),
        );
      } catch (error) {
        // 鉴权包没发出去就不算连上，关掉 socket 后交给重连逻辑。
        await socket.close(1000).catch(() => {});
        throw error;
      }
      if (closed) {
        await socket.close(1000).catch(() => {});
        return;
      }
      authSentAt = Date.now();
      logDebug("直播弹幕鉴权包已发送", {
        roomId,
        protover: AUTH_PROTOVER,
        uid: Number(cookieValue("DedeUserID") ?? 0) || 0,
        buvid: buvid.length > 0,
        connectMs:
          handshakeStartedAt === undefined
            ? undefined
            : authSentAt - handshakeStartedAt,
      });

      handle = socket;
      authed = false;
      // 每个 socket 独立分包，残留只属于当前连接。
      const pump = createLivePacketPump(roomId);
      packetPump = pump;
      lastPacketAt = undefined;
      // 心跳要等鉴权回包 code=0 后才开始，重连计数也在那时清零。
      const sendHeartbeat = (): void => {
        if (isDebugEnabled()) {
          logDebug("直播弹幕心跳已发送", { roomId, at: Date.now() });
        }
        void socket
          .send(encodePacket(OP_HEARTBEAT, HEARTBEAT_BODY))
          .catch((error: unknown) => {
            logWarn("直播弹幕心跳发送失败", {
              roomId,
              error: errorText(error),
            });
          });
      };
      const startHeartbeat = (): void => {
        if (heartbeat !== undefined || closed) return;
        // 与 TvBox 版一致：鉴权成功后立刻发一次，再按 30 秒周期发。
        sendHeartbeat();
        heartbeat = setInterval(sendHeartbeat, HEARTBEAT_MS);
      };

      socket.onMessage(async (data) => {
        if (closed) return;
        let packets: LivePacket[];
        try {
          packets = await pump.push(toBytes(data));
        } catch (error) {
          // 长度非法或超过限制时无法继续同步流，丢弃残留后交给重连恢复。
          logWarn("直播弹幕分包失败", { roomId, error: errorText(error) });
          pump.reset();
          await socket.close(1002).catch(() => {});
          return;
        }
        // 异步分包期间可能已经断线或切到新连接，旧结果不再交给宿主。
        if (closed || handle !== socket) return;

        try {
          const debug = isDebugEnabled();
          const now = debug ? Date.now() : 0;
          if (debug) {
            debugStats.packetDetails += 1;
            const gapMs =
              lastPacketAt === undefined ? undefined : now - lastPacketAt;
            lastPacketAt = now;
            logDebug("直播弹幕收到报文", {
              roomId,
              packets: packets.length,
              ops: packets.map((packet) => packet.op),
              bytes: packets.map((packet) => packet.body.length),
              gapMs,
            });
            if (gapMs !== undefined && gapMs >= DEBUG_PACKET_GAP_MS) {
              logDebug("直播弹幕包间隔异常", { roomId, gapMs });
            }
            if (packets.length >= DEBUG_BACKLOG_PACKETS) {
              logDebug("直播弹幕单次积压", {
                roomId,
                packets: packets.length,
                bytes: packets.reduce(
                  (sum, packet) => sum + packet.body.length,
                  0,
                ),
              });
            }
          }

          const comments: LiveDanmakuComment[] = [];
          for (const packet of packets) {
            if (packet.op === OP_AUTH_REPLY) {
              if (authed) continue;
              const code = authCodeOf(packet.body);
              if (debug) {
                logDebug("直播弹幕鉴权回包", {
                  roomId,
                  code: code ?? null,
                  authMs:
                    authSentAt === undefined ? undefined : now - authSentAt,
                  connectMs:
                    handshakeStartedAt === undefined
                      ? undefined
                      : now - handshakeStartedAt,
                });
              }
              if (code === 0) {
                authed = true;
                attempt = 0;
                startHeartbeat();
                logInfo("直播弹幕鉴权完成", { roomId, code });
              } else {
                logWarn("直播弹幕鉴权被拒绝", { roomId, code: code ?? null });
                // 关闭连接交给重连逻辑，避免对着被拒绝的连接继续发心跳。
                await socket.close(1001).catch(() => {});
              }
              continue;
            }
            if (packet.op === OP_HEARTBEAT_REPLY) {
              if (debug) {
                logDebug("直播弹幕心跳回执", {
                  roomId,
                  popularity: popularityOf(packet.body) ?? packet.body.length,
                });
              }
              continue;
            }
            if (packet.op !== OP_CMD) {
              if (debug) {
                logDebug("直播弹幕未处理的 op", { roomId, op: packet.op });
              }
              continue;
            }
            for (const message of decodeCmdPayload(packet.body)) {
              const added = commentsOf(message, comboCounts);
              if (added.length === 0) {
                if (debug) {
                  // 带上互动类命令的 sub-type，方便判断是否值得映射。
                  const data = message.data;
                  const detail =
                    data && typeof data === "object"
                      ? (data as Record<string, unknown>)
                      : undefined;
                  const type = detail ? textOf(detail.type) : "";
                  const msgType = detail ? textOf(detail.msg_type) : "";
                  logDebug("直播弹幕未转换的命令", {
                    roomId,
                    cmd: cmdNameOf(message),
                    ...(type ? { type } : {}),
                    ...(msgType ? { msgType } : {}),
                  });
                }
                continue;
              }
              if (debug) {
                const cmd = cmdNameOf(message);
                logDebug("直播弹幕", {
                  roomId,
                  cmd,
                  comments: added.map((comment) => ({
                    text: comment.text,
                    mode: comment.mode,
                    color: comment.color,
                  })),
                });
                for (const comment of added) {
                  // 正文直接进 message，宿主日志只显示 message 时也能看到弹幕内容。
                  logDebug(`直播弹幕：${comment.text}`, {
                    roomId,
                    cmd,
                    mode: comment.mode,
                    color: comment.color,
                    size: comment.size,
                  });
                }
              }
              comments.push(...added);
            }
          }
          if (comments.length > 0 && !closed) {
            emittedTotal += comments.length;
            if (debug) {
              logDebug("直播弹幕推送批次", {
                roomId,
                comments: comments.length,
                total: emittedTotal,
              });
            }
            if (!firstBatchLogged) {
              firstBatchLogged = true;
              logInfo("直播弹幕首批到达", {
                roomId,
                comments: comments.length,
                total: emittedTotal,
              });
            }
            deliver(comments);
          }
        } catch (error) {
          logWarn("直播弹幕解析失败", { roomId, error: errorText(error) });
        }
      });

      socket.onClose((code, reason) => {
        if (handle !== socket) return;
        handle = undefined;
        pump.reset();
        packetPump = undefined;
        scheduleReconnect(`code=${code} ${plainText(reason)}`);
      });
      socket.onError((message) => {
        logWarn("直播弹幕连接错误", { roomId, message: plainText(message) });
      });

      logInfo("直播弹幕已连接", { roomId, url: server.url });
    } finally {
      connecting = false;
    }
  };

  connect().catch((error: unknown) => {
    logWarn("直播弹幕连接失败", { roomId, error: errorText(error) });
    scheduleReconnect("首次连接失败");
  });

  return stop;
}
