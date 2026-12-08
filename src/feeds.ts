import type { MediaSummary } from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import { liveCard, videoCard, videoCards } from "./cards.ts";
import {
  ACCOUNT_PAGE_ID,
  HISTORY_DEVICE_JSON,
  HISTORY_LOCALE_JSON,
  HISTORY_PAGE_SIZE,
  HISTORY_WEB_LOCATION,
  HOME_HISTORY_ROUNDS,
  HOME_POPULAR_PAGES,
  HOME_RECOMMEND_ROUNDS,
  LINK_SITE,
  LIVE_FOLLOW_PAGE_SIZE,
  MAIN_SITE,
  POPULAR_PAGE_SIZE,
  RECOMMEND_LAST_SHOW_LIMIT,
  RECOMMEND_PAGE_SIZE,
} from "./consts.ts";
import { biliRequest, requireData } from "./http.ts";
import { isLoggedIn } from "./session.ts";
import { numericId, plainText, positiveNumber } from "./util.ts";

/** 需要登录的渠道统一抛 AUTH_REQUIRED，宿主会带着页面参数打开账号页。 */
export function requireLogin(action: string): void {
  if (isLoggedIn()) return;
  throw new SourceError("AUTH_REQUIRED", `登录后可${action}`, {
    pageId: ACCOUNT_PAGE_ID,
  });
}

interface PopularData {
  list?: unknown[];
  no_more?: unknown;
}

/** 热门视频单页。 */
export async function popularPage(
  page: number,
): Promise<{ items: MediaSummary[]; noMore: boolean }> {
  const { envelope } = await biliRequest<PopularData>(
    "/x/web-interface/popular",
    {
      params: { pn: page, ps: POPULAR_PAGE_SIZE, web_location: "333.934" },
      referer: `${MAIN_SITE}/v/popular/all/`,
    },
  );
  const data = requireData(envelope);
  return { items: videoCards(data.list), noMore: data.no_more === true };
}

/** 首页热门合并多页，和 TvBox 插件的 loopLoadPopular 行为一致。 */
export async function popularItems(): Promise<MediaSummary[]> {
  const items = new Map<string, MediaSummary>();
  for (let page = 1; page <= HOME_POPULAR_PAGES; page += 1) {
    const result = await popularPage(page);
    for (const item of result.items) {
      if (!items.has(item.id)) items.set(item.id, item);
    }
    if (result.noMore || result.items.length === 0) break;
  }
  return [...items.values()];
}

export interface RecommendCursor {
  /** 推荐轮次，从 1 开始。 */
  index: number;
  /** 已经展示过的内容，避免重复推荐。 */
  lastShowList: string;
  /** 同一次浏览会话的随机标识。 */
  uniqId: string;
}

function randomDigits(length: number): string {
  let value = "";
  while (value.length < length) value += Math.floor(Math.random() * 10);
  return value;
}

export function newRecommendCursor(): RecommendCursor {
  return { index: 1, lastShowList: "", uniqId: randomDigits(12) };
}

/** 首页/渠道的推荐栏目：合并多轮推荐结果，按作品 ID 去重。 */
export async function recommendItems(
  rounds = HOME_RECOMMEND_ROUNDS,
): Promise<MediaSummary[]> {
  const items = new Map<string, MediaSummary>();
  let cursor = newRecommendCursor();
  for (let round = 0; round < rounds; round += 1) {
    const result = await recommendFeed(cursor);
    if (result.items.length === 0) break;
    for (const item of result.items) {
      if (!items.has(item.id)) items.set(item.id, item);
    }
    cursor = result.next;
  }
  return [...items.values()];
}

/** 推荐接口要求带上已展示列表，这里保留尾部若干条以控制查询串长度。 */
function mergeShownList(previous: string, current: readonly string[]): string {
  const all = [...previous.split(","), ...current].filter(
    (item) => item.length > 0,
  );
  return all.slice(-RECOMMEND_LAST_SHOW_LIMIT).join(",");
}

interface TopFeedItem {
  goto?: unknown;
  id?: unknown;
  bvid?: unknown;
  title?: unknown;
  pic?: unknown;
  owner?: { name?: unknown } | null;
}

/**
 * 首页推荐流。`goto=av` 是稿件，`goto=live` 是直播间，
 * 其他类型（番剧、广告等）插件暂不展示。
 */
export async function recommendFeed(
  cursor: RecommendCursor,
): Promise<{ items: MediaSummary[]; next: RecommendCursor }> {
  const { envelope } = await biliRequest<{ item?: TopFeedItem[] }>(
    "/x/web-interface/wbi/index/top/feed/rcmd",
    {
      signed: true,
      params: {
        fresh_type: 4,
        ps: RECOMMEND_PAGE_SIZE,
        fresh_idx: cursor.index,
        fresh_idx_1h: cursor.index,
        brush: cursor.index,
        fetch_row: cursor.index * 6 + 1,
        y_num: 6,
        last_y_num: 6,
        web_location: 1430650,
        feed_version: "V8",
        homepage_ver: 1,
        screen: "4096-1999",
        seo_info: "",
        last_showlist: cursor.lastShowList,
        uniq_id: cursor.uniqId,
      },
      referer: `${MAIN_SITE}/`,
    },
  );
  const data = requireData(envelope);
  const items: MediaSummary[] = [];
  const shown: string[] = [];
  for (const entry of data.item ?? []) {
    const goto = plainText(entry?.goto);
    // 推荐接口的 id 是数字（稿件是 aid，直播是房间号），统一下标成字符串。
    const entryId = numericId(entry?.id);
    if (goto === "av") {
      const card = videoCard(entry);
      if (!card) continue;
      items.push(card);
      shown.push(`av_${entryId || card.id}`);
    } else if (goto === "live") {
      const card = liveCard({
        roomId: entry?.id,
        title: entry?.title,
        uname: entry?.owner?.name,
        cover: entry?.pic,
      });
      if (!card) continue;
      items.push(card);
      shown.push(`live_${entryId}`);
    }
  }
  return {
    items,
    next: {
      index: cursor.index + 1,
      lastShowList: mergeShownList(cursor.lastShowList, shown),
      uniqId: cursor.uniqId,
    },
  };
}

export async function watchLaterItems(): Promise<MediaSummary[]> {
  requireLogin("查看稍后再看");
  const { envelope } = await biliRequest<{ list?: unknown[] }>(
    "/x/v2/history/toview/web",
    { params: { web_location: "333.1007" }, referer: `${MAIN_SITE}/` },
  );
  return videoCards(requireData(envelope).list);
}

interface HistoryItem {
  title?: unknown;
  cover?: unknown;
  author_name?: unknown;
  history?: { bvid?: unknown; oid?: unknown; business?: unknown } | null;
}

interface HistoryData {
  cursor?: { max?: unknown; view_at?: unknown };
  list?: HistoryItem[];
}

/** 观看历史。type 为 `archive`（视频）或 `live`（直播）。 */
export async function historyItems(
  type: "archive" | "live",
  rounds = HOME_HISTORY_ROUNDS,
): Promise<MediaSummary[]> {
  requireLogin("查看历史记录");
  const items = new Map<string, MediaSummary>();
  let max: number | undefined;
  let viewAt: number | undefined;
  for (let round = 0; round < rounds; round += 1) {
    const { envelope } = await biliRequest<HistoryData>(
      "/x/web-interface/history/cursor",
      {
        params: {
          type,
          ps: HISTORY_PAGE_SIZE,
          web_location: HISTORY_WEB_LOCATION,
          "x-bili-locale-json": HISTORY_LOCALE_JSON,
          "x-bili-device-req-json": HISTORY_DEVICE_JSON,
          ...(max === undefined ? {} : { max }),
          ...(viewAt === undefined ? { view_at: 0 } : { view_at: viewAt }),
        },
        referer: `${MAIN_SITE}/`,
      },
    );
    const data = requireData(envelope);
    const list = data.list ?? [];
    if (list.length === 0) break;
    for (const entry of list) {
      const card =
        type === "live"
          ? liveCard({
              roomId: entry.history?.oid,
              title: entry.title,
              uname: entry.author_name,
              cover: entry.cover,
              subtitle: plusLiveTitle(entry.author_name),
            })
          : videoCard(
              {
                bvid: entry.history?.bvid,
                title: entry.title,
                pic: entry.cover,
                author: entry.author_name,
              },
              { subtitle: plainText(entry.author_name) || undefined },
            );
      if (card && !items.has(card.id)) items.set(card.id, card);
    }
    max = positiveNumber(data.cursor?.max);
    viewAt = positiveNumber(data.cursor?.view_at);
    if (max === undefined || viewAt === undefined) break;
  }
  return [...items.values()];
}

/** 视频与直播历史合并展示：任一侧失败时保留另一侧的结果。 */
export async function historyAllItems(
  rounds = HOME_HISTORY_ROUNDS,
): Promise<MediaSummary[]> {
  const results = await Promise.allSettled([
    historyItems("archive", rounds),
    historyItems("live", rounds),
  ]);
  const items: MediaSummary[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

function plusLiveTitle(uname: unknown): string {
  const name = plainText(uname);
  return name ? `[直播] ${name}` : "[直播]";
}

interface FollowingLiveData {
  list?: Array<{
    roomid?: unknown;
    title?: unknown;
    uname?: unknown;
    room_cover?: unknown;
    face?: unknown;
    live_status?: unknown;
  }>;
}

/** 关注的主播里正在直播的房间。 */
export async function followingLiveItems(): Promise<MediaSummary[]> {
  requireLogin("查看关注的直播");
  const items = new Map<string, MediaSummary>();
  for (let page = 1; page <= 3; page += 1) {
    const { envelope } = await biliRequest<FollowingLiveData>(
      "/xlive/web-ucenter/user/following",
      {
        live: true,
        params: {
          page,
          page_size: LIVE_FOLLOW_PAGE_SIZE,
          ignoreRecord: 1,
          hit_ab: "true",
        },
        referer: `${LINK_SITE}/p/center/index`,
      },
    );
    const data = requireData(envelope);
    const list = data.list ?? [];
    if (list.length === 0) break;
    for (const entry of list) {
      if (Number(entry.live_status) !== 1) continue;
      const card = liveCard({
        roomId: entry.roomid,
        title: entry.title,
        uname: entry.uname,
        cover: entry.room_cover ?? entry.face,
      });
      if (card && !items.has(card.id)) items.set(card.id, card);
    }
    if (list.length < LIVE_FOLLOW_PAGE_SIZE) break;
  }
  return [...items.values()];
}

interface DynamicItem {
  modules?: {
    module_author?: { name?: unknown } | null;
    module_dynamic?: {
      major?: {
        type?: unknown;
        archive?: { bvid?: unknown; title?: unknown; cover?: unknown } | null;
      } | null;
    } | null;
  } | null;
}

interface DynamicData {
  has_more?: unknown;
  items?: DynamicItem[];
  offset?: unknown;
}

/** 关注动态里的投稿视频。 */
export async function dynamicItems(
  rounds = HOME_HISTORY_ROUNDS,
): Promise<MediaSummary[]> {
  requireLogin("查看关注动态");
  const items = new Map<string, MediaSummary>();
  let offset: number | undefined;
  for (let round = 0; round < rounds; round += 1) {
    const { envelope } = await biliRequest<DynamicData>(
      "/x/polymer/web-dynamic/v1/feed/all",
      {
        params: {
          timezone_offset: -480,
          type: "video",
          platform: "web",
          page: round + 1,
          features:
            "itemOpusStyle,listOnlyfans,opusBigCover,onlyfansVote,decorationCard,onlyfansAssetsV2,forwardListHidden,ugcDelete,onlyfansQaCard,commentsNewVersion",
          web_location: "333.1365",
          "x-bili-device-req-json": '{"platform":"web","device":"pc"}',
          "x-bili-web-req-json": '{"spm_id":"333.1365"}',
          ...(offset === undefined ? {} : { offset }),
        },
        referer: `${MAIN_SITE}/`,
      },
    );
    const data = requireData(envelope);
    const list = data.items ?? [];
    for (const entry of list) {
      const major = entry.modules?.module_dynamic?.major;
      if (major?.type !== "MAJOR_TYPE_ARCHIVE") continue;
      const card = videoCard(
        {
          bvid: major.archive?.bvid,
          title: major.archive?.title,
          pic: major.archive?.cover,
          author: entry.modules?.module_author?.name,
        },
        {
          subtitle: plainText(entry.modules?.module_author?.name) || undefined,
        },
      );
      if (card && !items.has(card.id)) items.set(card.id, card);
    }
    if (data.has_more !== true) break;
    offset = positiveNumber(data.offset);
    if (offset === undefined) break;
  }
  return [...items.values()];
}
