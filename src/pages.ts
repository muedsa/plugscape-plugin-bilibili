import type {
  MediaSummary,
  PageAction,
  PageEvent,
  PageResult,
  PageSpec,
} from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import { POPULAR_PAGE_ID, RECOMMEND_PAGE_ID, VIDEO_ASPECT } from "./consts.ts";
import {
  newRecommendCursor,
  popularPage,
  type RecommendCursor,
  recommendFeed,
} from "./feeds.ts";
import { logInfo } from "./logger.ts";

/**
 * 自定义列表页：热门与推荐。
 *
 * 首页只取一轮数据，剩余内容在这里按需加载：
 * 热门按页码往下翻，推荐按 `fresh_idx` 再要一轮，结果追加到同一个媒体区块。
 */

const ACTION_MORE = "more";
const ACTION_CLOSE = "close";

interface ListState {
  items: MediaSummary[];
  /** 热门：已加载页码；推荐：已加载轮数。 */
  page: number;
  noMore: boolean;
  cursor?: RecommendCursor;
}

/** 页面状态只在当前进程内保存，重开页面会从第一页重新取。 */
const states = new Map<string, ListState>();

function listPage(
  id: string,
  title: string,
  state: ListState,
  hasMore: boolean,
): PageSpec {
  const actions: PageAction[] = [
    ...(hasMore
      ? [{ id: ACTION_MORE, label: "加载更多", style: "primary" as const }]
      : []),
    { id: ACTION_CLOSE, label: "返回", style: "secondary" },
  ];
  return {
    id,
    type: "screen",
    title,
    description: `共 ${state.items.length} 条`,
    blocks:
      state.items.length > 0
        ? [
            {
              type: "media",
              title,
              items: state.items,
              layout: "wide",
              aspect: VIDEO_ASPECT,
            },
          ]
        : [{ type: "text", text: "暂时没有内容，稍后再试" }],
    actions,
  };
}

function mergeById(
  existing: MediaSummary[],
  incoming: MediaSummary[],
): MediaSummary[] {
  const merged = new Map(existing.map((item) => [item.id, item]));
  for (const item of incoming) {
    if (!merged.has(item.id)) merged.set(item.id, item);
  }
  return [...merged.values()];
}

/** 打开自定义页：热门取第一页，推荐取第一轮。 */
export async function getPluginPage(pageId: string): Promise<PageSpec> {
  if (pageId === POPULAR_PAGE_ID) {
    const result = await popularPage(1);
    const state: ListState = {
      items: result.items,
      page: 1,
      noMore: result.noMore || result.items.length === 0,
    };
    states.set(pageId, state);
    logInfo("打开热门页", { items: state.items.length });
    return listPage(pageId, "热门视频", state, !state.noMore);
  }
  if (pageId === RECOMMEND_PAGE_ID) {
    const result = await recommendFeed(newRecommendCursor());
    const state: ListState = {
      items: result.items,
      page: 1,
      noMore: false,
      cursor: result.next,
    };
    states.set(pageId, state);
    logInfo("打开推荐页", { items: state.items.length });
    return listPage(pageId, "推荐视频", state, true);
  }
  throw new SourceError("NOT_FOUND", "未知的自定义页面");
}

/** 处理自定义页按钮：加载更多、返回。 */
export async function handlePluginPageEvent(
  pageId: string,
  event: PageEvent,
): Promise<PageResult> {
  if (event.actionId === ACTION_CLOSE) return { type: "close" };
  if (event.actionId !== ACTION_MORE) {
    throw new SourceError("NOT_FOUND", "未知的页面动作");
  }
  const state = states.get(pageId);
  if (!state) throw new SourceError("NOT_FOUND", "页面已关闭，请重新打开");

  if (pageId === POPULAR_PAGE_ID) {
    if (state.noMore) return { type: "toast", message: "没有更多了" };
    const next = state.page + 1;
    const result = await popularPage(next);
    state.page = next;
    state.noMore = result.noMore || result.items.length === 0;
    state.items = mergeById(state.items, result.items);
    if (result.items.length === 0) {
      return { type: "toast", message: "没有更多了" };
    }
    logInfo("热门页加载更多", { page: next, items: state.items.length });
    return {
      type: "update",
      page: listPage(pageId, "热门视频", state, !state.noMore),
    };
  }

  const result = await recommendFeed(state.cursor ?? newRecommendCursor());
  state.cursor = result.next;
  state.page += 1;
  if (result.items.length === 0) {
    return { type: "toast", message: "暂时没有新内容" };
  }
  state.items = mergeById(state.items, result.items);
  logInfo("推荐页加载更多", { round: state.page, items: state.items.length });
  return { type: "update", page: listPage(pageId, "推荐视频", state, true) };
}
