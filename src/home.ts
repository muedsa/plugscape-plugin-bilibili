import type { MediaRow, MediaSummary } from "@plugscape/sdk";
import { VIDEO_ASPECT } from "./consts.ts";
import {
  dynamicItems,
  followingLiveItems,
  historyItems,
  popularItems,
  recommendItems,
  watchLaterItems,
} from "./feeds.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import { isLoggedIn } from "./session.ts";

interface RowTask {
  id: string;
  title: string;
  load: () => Promise<MediaSummary[]>;
}

/**
 * 首页行。未登录时只加载不需要账号的两行，
 * 需要账号的行沿用了 TvBox 插件「登录后才出现」的行为。
 */
function rowTasks(): RowTask[] {
  const tasks: RowTask[] = [
    { id: "popular", title: "热门视频", load: popularItems },
    { id: "recommend", title: "推荐视频", load: () => recommendItems() },
  ];
  if (isLoggedIn()) {
    tasks.push(
      { id: "dynamic", title: "视频动态", load: () => dynamicItems() },
      { id: "live", title: "正在直播", load: followingLiveItems },
      { id: "watch-later", title: "稍后再看", load: watchLaterItems },
      // 视频与直播的历史分开两行，避免合并后互相淹没。
      { id: "history", title: "视频历史", load: () => historyItems("archive") },
      {
        id: "history-live",
        title: "直播历史",
        load: () => historyItems("live"),
      },
    );
  }
  return tasks;
}

/** 插件首页：各行并行加载，单行失败只影响该行。 */
export async function home(): Promise<{ rows: MediaRow[] }> {
  const started = Date.now();
  const tasks = rowTasks();
  const settled = await Promise.allSettled(
    tasks.map(async (task) => ({ task, items: await task.load() })),
  );

  const rows: MediaRow[] = [];
  for (const result of settled) {
    if (result.status === "rejected") {
      logWarn("首页栏目加载失败", { error: errorText(result.reason) });
      continue;
    }
    const { task, items } = result.value;
    if (items.length === 0) continue;
    rows.push({
      id: task.id,
      title: task.title,
      layout: "wide",
      aspect: VIDEO_ASPECT,
      items,
    });
  }

  logInfo("首页加载完成", {
    loggedIn: isLoggedIn(),
    rows: rows.length,
    items: rows.reduce((total, row) => total + row.items.length, 0),
    ms: Date.now() - started,
  });
  return { rows };
}
