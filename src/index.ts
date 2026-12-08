import {
  defineSource,
  http,
  type PageEvent,
  type PageResult,
  type PageSpec,
  type SourceDefinition,
} from "@plugscape/sdk";
import { getAccountPage, handleAccountEvent } from "./account.ts";
import { handleDetailAction } from "./actions.ts";
import { catalog, catalogConfig } from "./catalog.ts";
import { getChannel } from "./channels.ts";
import { loadConfig } from "./config.ts";
import {
  ACCOUNT_PAGE_ID,
  DETAIL_PAGE_ID,
  MAIN_SITE,
  WARMUP_TIMEOUT_MS,
} from "./consts.ts";
import { getEpisodeDanmaku, warmDanmakuSchema } from "./danmaku.ts";
import { getDetail } from "./detail.ts";
import { home } from "./home.ts";
import { startLiveDanmaku } from "./live-danmaku.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import { getPluginPage, handlePluginPageEvent } from "./pages.ts";
import { resolvePlay } from "./play.ts";
import { search } from "./search.ts";
import { restoreAccount } from "./session.ts";

/**
 * 预热站点 Cookie（buvid3、b_nut 等由响应下发，宿主 Cookie 仓库会保存）。
 * 失败只写日志：后续请求会给出更明确的错误。
 */
async function warmUpSite(): Promise<void> {
  try {
    await http.fetch(`${MAIN_SITE}/`, {
      method: "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
      timeoutMs: WARMUP_TIMEOUT_MS,
      responseType: "text",
    });
  } catch (error) {
    logWarn("预热站点失败", { error: errorText(error) });
  }
}

/** 页面分发：账号页与自定义列表页各有实现，未知 ID 交给账号页报错。 */
async function getPage(
  pageId: string,
  _args: Record<string, string>,
): Promise<PageSpec> {
  if (pageId === ACCOUNT_PAGE_ID) return getAccountPage(pageId);
  return getPluginPage(pageId);
}

/** 页面事件分发：详情动作固定用 `detail`，账号页用 `login`，其余都是自定义列表页。 */
async function onPageEvent(
  pageId: string,
  event: PageEvent,
): Promise<PageResult> {
  if (pageId === DETAIL_PAGE_ID) return handleDetailAction(event);
  if (pageId === ACCOUNT_PAGE_ID) return handleAccountEvent(pageId, event);
  return handlePluginPageEvent(pageId, event);
}

/**
 * 哔哩哔哩插件入口：连接宿主生命周期与首页、渠道、目录、搜索、
 * 详情、取流、弹幕、详情动作、账号页和热门/推荐列表页。
 */
export default defineSource({
  async init() {
    await loadConfig();
    await restoreAccount();
    // 弹幕描述集只在会话里加载一次，提前加载可以省掉首次播放的等待。
    await warmDanmakuSchema();
    await warmUpSite();
    logInfo("哔哩哔哩插件初始化完成");
  },
  home,
  getChannel,
  catalogConfig,
  catalog,
  search,
  getDetail,
  resolvePlay,
  getDanmaku: getEpisodeDanmaku,
  getDanmakuStream: startLiveDanmaku,
  getPage,
  onPageEvent,
} satisfies SourceDefinition);
