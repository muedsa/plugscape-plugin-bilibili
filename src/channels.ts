import {
  type ChannelContent,
  type MediaSummary,
  SourceError,
} from "@plugscape/sdk";
import { ACCOUNT_PAGE_ID, VIDEO_ASPECT } from "./consts.ts";
import {
  dynamicItems,
  followingLiveItems,
  historyAllItems,
  popularItems,
  recommendItems,
  watchLaterItems,
} from "./feeds.ts";
import { logInfo } from "./logger.ts";
import { isLoggedIn } from "./session.ts";

interface ChannelLoader {
  title: string;
  /** 需要账号的渠道在未登录时直接报登录错误，不发请求。 */
  requiresLogin?: boolean;
  load: () => Promise<MediaSummary[]>;
}

/** 渠道 ID 与 `plugin.json` 的 channels 一一对应。 */
const LOADERS: Record<string, ChannelLoader> = {
  popular: { title: "热门视频", load: popularItems },
  recommend: { title: "推荐视频", load: () => recommendItems() },
  "watch-later": {
    title: "稍后再看",
    requiresLogin: true,
    load: watchLaterItems,
  },
  history: {
    title: "历史记录",
    requiresLogin: true,
    load: () => historyAllItems(),
  },
  live: { title: "正在直播", requiresLogin: true, load: followingLiveItems },
  dynamic: {
    title: "视频动态",
    requiresLogin: true,
    load: () => dynamicItems(),
  },
};

/** 供清单校验与测试使用的渠道 ID 列表。 */
export const CHANNEL_IDS: readonly string[] = Object.keys(LOADERS);

export async function getChannel(channelId: string): Promise<ChannelContent> {
  const loader = LOADERS[channelId];
  if (!loader) throw new SourceError("NOT_FOUND", `找不到渠道 ${channelId}`);
  if (loader.requiresLogin && !isLoggedIn()) {
    throw new SourceError("AUTH_REQUIRED", `登录后可查看${loader.title}`, {
      pageId: ACCOUNT_PAGE_ID,
    });
  }
  const items = await loader.load();
  logInfo("渠道加载完成", {
    channelId,
    title: loader.title,
    items: items.length,
  });
  return { items, layout: "wide", aspect: VIDEO_ASPECT };
}
