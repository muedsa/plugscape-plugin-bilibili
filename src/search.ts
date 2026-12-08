import type { MediaSummary, SearchOptions, SearchResult } from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import { bvIdFromText, cleanText, liveCard, videoCard } from "./cards.ts";
import { SEARCH_SITE } from "./consts.ts";
import { biliRequest, requireData } from "./http.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import { positiveNumber } from "./util.ts";
import { fetchVideoDetail } from "./video.ts";

interface SearchItem {
  type?: unknown;
  bvid?: unknown;
  title?: unknown;
  author?: unknown;
  pic?: unknown;
  roomid?: unknown;
  uname?: unknown;
  uface?: unknown;
  is_live?: unknown;
}

interface SearchData {
  result?: SearchItem[] | Record<string, unknown>;
  numPages?: unknown;
}

type SearchType = "video" | "live_user";

const PAGE_SIZE_HINT = 20;

async function searchType(
  keyword: string,
  page: number,
  searchTypeName: SearchType,
): Promise<{ items: SearchItem[]; numPages: number }> {
  const { envelope } = await biliRequest<SearchData>(
    "/x/web-interface/wbi/search/type",
    {
      signed: true,
      params: { keyword, search_type: searchTypeName, page },
      referer: `${SEARCH_SITE}/`,
    },
  );
  const data = requireData(envelope);
  const items = Array.isArray(data.result) ? data.result : [];
  return { items, numPages: Math.trunc(positiveNumber(data.numPages) ?? 0) };
}

/** 搜索结果是混合类型，按 `type` 分派到稿件或直播间卡片。 */
function toCard(item: SearchItem): MediaSummary | undefined {
  const type = cleanText(item.type);
  if (type === "video") {
    return videoCard(
      {
        bvid: item.bvid,
        title: item.title,
        pic: item.pic,
        author: item.author,
      },
      { subtitle: cleanText(item.author) || undefined },
    );
  }
  if (type === "live_user") {
    const uname = cleanText(item.uname);
    return liveCard({
      roomId: item.roomid,
      title: uname ? `[直播] ${uname}` : "[直播]",
      uname,
      cover: item.uface,
      subtitle: item.is_live === true ? "直播中" : "未开播",
    });
  }
  return undefined;
}

/**
 * 搜索稿件与直播间。
 * 直播间只能取第一页，因此第二页起只返回稿件。
 * 搜索词本身是 BV 号或视频链接时直接返回该稿件。
 */
export async function search(
  query: string,
  options?: SearchOptions,
): Promise<SearchResult> {
  const started = Date.now();
  const keyword = query.trim();
  const page = Math.trunc(positiveNumber(options?.page) ?? 1);
  if (!keyword) return { items: [], hasMore: false, title: "搜索结果" };

  const bvid = bvIdFromText(keyword);
  if (bvid) {
    const items =
      page > 1
        ? []
        : [videoCard({ ...(await fetchVideoDetail(bvid)), bvid })].flatMap(
            (card) => (card ? [card] : []),
          );
    logInfo("按 BV 号直达搜索完成", { page, items: items.length });
    return { items, hasMore: false, layout: "wide", title: "搜索结果" };
  }

  // 稿件与直播间两路并行；稿件是主结果，失败时直接抛出，
  // 避免把限流或网络错误静默成「没有结果」。
  const liveTask = () =>
    page === 1
      ? searchType(keyword, 1, "live_user").catch((error: unknown) => {
          logWarn("搜索直播间失败", { error: errorText(error) });
          return { items: [] as SearchItem[], numPages: 0 };
        })
      : Promise.resolve({ items: [] as SearchItem[], numPages: 0 });
  const [videoSettled, liveSettled] = await Promise.allSettled([
    searchType(keyword, page, "video"),
    liveTask(),
  ]);
  if (videoSettled.status !== "fulfilled") {
    const reason: unknown = videoSettled.reason;
    throw reason instanceof SourceError
      ? reason
      : new SourceError("NETWORK", "搜索稿件失败");
  }
  const videoResult = videoSettled.value;

  const cards = new Map<string, MediaSummary>();
  for (const item of videoResult.items) {
    const card = toCard(item);
    if (card && !cards.has(card.id)) cards.set(card.id, card);
  }
  const total = videoResult.numPages;
  const hasMore =
    total > 0 ? page < total : videoResult.items.length >= PAGE_SIZE_HINT;

  if (liveSettled.status === "fulfilled") {
    for (const item of liveSettled.value.items) {
      const card = toCard(item);
      if (card && !cards.has(card.id)) cards.set(card.id, card);
    }
  }

  const items = [...cards.values()];
  logInfo("搜索完成", {
    keywordLength: keyword.length,
    page,
    items: items.length,
    hasMore,
    ms: Date.now() - started,
  });
  return { items, hasMore, layout: "wide", title: "搜索结果" };
}
