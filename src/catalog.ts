import type { CatalogConfig, CatalogPage } from "@plugscape/sdk";
import {
  newRecommendCursor,
  popularPage,
  type RecommendCursor,
  recommendFeed,
} from "./feeds.ts";
import { logInfo } from "./logger.ts";
import { positiveNumber } from "./util.ts";

const SOURCE_RECOMMEND = "recommend";
const SOURCE_POPULAR = "popular";
const DEFAULT_SOURCE = SOURCE_RECOMMEND;

export function catalogConfig(): CatalogConfig {
  return {
    groups: [
      {
        key: "feed",
        title: "内容",
        required: true,
        options: [
          { label: "推荐", value: SOURCE_RECOMMEND, selected: true },
          { label: "热门", value: SOURCE_POPULAR },
        ],
      },
    ],
  };
}

/** 目录游标：推荐流要记住轮次与已展示列表，热门流只需要页码。 */
interface CatalogCursor {
  key: string;
  recommend?: RecommendCursor;
  page?: number;
}

export function encodeCursor(cursor: CatalogCursor): string {
  return JSON.stringify(cursor);
}

export function parseCursor(
  cursor: string | undefined,
): CatalogCursor | undefined {
  if (!cursor) return undefined;
  try {
    const parsed = JSON.parse(cursor) as CatalogCursor;
    return typeof parsed?.key === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function recommendCursorOf(cursor: CatalogCursor | undefined): RecommendCursor {
  const stored = cursor?.recommend;
  if (
    stored &&
    Number.isSafeInteger(stored.index) &&
    stored.index > 0 &&
    typeof stored.lastShowList === "string" &&
    typeof stored.uniqId === "string" &&
    stored.uniqId.length > 0
  ) {
    return stored;
  }
  return newRecommendCursor();
}

/**
 * 插件目录。推荐流是无限翻页（接口不下发到底标记），
 * 热门流翻到 `no_more` 或空页时结束。
 */
export async function catalog(
  selection: Record<string, string[]>,
  cursor?: string,
): Promise<CatalogPage> {
  const started = Date.now();
  const parsed = parseCursor(cursor);
  const source = selection?.feed?.[0] ?? parsed?.key ?? DEFAULT_SOURCE;

  if (source === SOURCE_POPULAR) {
    const page = Math.trunc(positiveNumber(parsed?.page) ?? 1);
    const result = await popularPage(page);
    const next =
      result.noMore || result.items.length === 0
        ? null
        : encodeCursor({ key: SOURCE_POPULAR, page: page + 1 });
    logInfo("目录加载完成", {
      source,
      page,
      items: result.items.length,
      next: next !== null,
      ms: Date.now() - started,
    });
    return { items: result.items, next };
  }

  const current = recommendCursorOf(parsed);
  const result = await recommendFeed(current);
  const next =
    result.items.length === 0
      ? null
      : encodeCursor({ key: SOURCE_RECOMMEND, recommend: result.next });
  logInfo("目录加载完成", {
    source: SOURCE_RECOMMEND,
    index: current.index,
    items: result.items.length,
    next: next !== null,
    ms: Date.now() - started,
  });
  return { items: result.items, next };
}
