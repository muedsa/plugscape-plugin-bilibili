import type { PageAction, PageEvent, PageResult } from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import { isBvId } from "./cards.ts";
import {
  ACCOUNT_PAGE_ID,
  ACTION_COIN,
  ACTION_LIKE,
  ACTION_WATCH_LATER,
  MAIN_SITE,
} from "./consts.ts";
import { biliRequest } from "./http.ts";
import { logInfo, logWarn } from "./logger.ts";
import { accountSession } from "./session.ts";
import { numericId, plainText } from "./util.ts";
import { fetchVideoDetail } from "./video.ts";

/**
 * 媒体详情动作。
 *
 * 宿主在详情页把 `actions` 画成按钮，点击后调用 `onPageEvent("detail", event)`，
 * 并把 `event.state.mediaId` 回传给插件。动作都是写操作，必须登录后才能执行。
 */

/** 稿件详情顶部的动作按钮。 */
export function videoActions(): PageAction[] {
  return [
    { id: ACTION_WATCH_LATER, label: "加入稍后再看" },
    { id: ACTION_LIKE, label: "点赞" },
    { id: ACTION_COIN, label: "投币 +2" },
  ];
}

/** 常见业务码的固定提示；其余情况使用服务端返回的 message。 */
function friendlyMessage(code: number, fallback: string): string {
  switch (code) {
    case -400:
      return "请求被拒绝，请稍后重试";
    case 65006:
      return "已经点过赞了";
    case 34003:
      return "不能给自己的稿件投币";
    case 34004:
      return "投币数量超出限制";
    case 34005:
      return "投币次数已用完";
    default:
      return fallback;
  }
}

interface ActionOutcome {
  ok: boolean;
  message: string;
}

/**
 * 发送一个写操作。未登录或 CSRF 失效时抛 AUTH_REQUIRED，
 * 由宿主打开账号页；其他业务失败转成 toast，避免弹出错误对话框。
 */
async function callAction(
  path: `/${string}`,
  form: Readonly<Record<string, string>>,
  referer: string,
  action: string,
): Promise<ActionOutcome> {
  const { envelope } = await biliRequest<unknown>(path, { form, referer });
  if (envelope.code === 0) {
    logInfo("详情动作完成", { action });
    return { ok: true, message: "" };
  }
  if (envelope.code === -101 || envelope.code === -111) {
    throw new SourceError("AUTH_REQUIRED", "登录已失效，请重新扫码", {
      pageId: ACCOUNT_PAGE_ID,
    });
  }
  const message = plainText(envelope.message) || `操作失败（${envelope.code}）`;
  logWarn("详情动作失败", { action, code: envelope.code, message });
  return { ok: false, message: friendlyMessage(envelope.code, message) };
}

/** 处理详情页按钮：稍后再看、点赞、投币。 */
export async function handleDetailAction(
  event: PageEvent,
): Promise<PageResult> {
  const mediaId = plainText(event.state?.mediaId);
  if (!isBvId(mediaId)) {
    throw new SourceError("NOT_FOUND", "详情动作只支持稿件");
  }
  const session = accountSession();
  if (!session) {
    throw new SourceError("AUTH_REQUIRED", "请先扫码登录哔哩哔哩", {
      pageId: ACCOUNT_PAGE_ID,
    });
  }

  // 动作接口需要 aid，从稿件详情里取；页面只回传 bvid。
  const video = await fetchVideoDetail(mediaId);
  const aid = numericId(video.aid);
  if (!aid) throw new SourceError("PARSE", "稿件缺少 aid，无法执行操作");

  const referer = `${MAIN_SITE}/video/${mediaId}/`;
  const csrf = session.csrf;

  switch (event.actionId) {
    case ACTION_WATCH_LATER: {
      const outcome = await callAction(
        "/x/v2/history/toview/add",
        { aid, csrf },
        referer,
        "watch-later",
      );
      return {
        type: "toast",
        message: outcome.ok ? "已加入稍后再看" : outcome.message,
      };
    }
    case ACTION_LIKE: {
      const outcome = await callAction(
        "/x/web-interface/archive/like",
        { aid, like: "1", csrf },
        referer,
        "like",
      );
      return {
        type: "toast",
        message: outcome.ok ? "已点赞" : outcome.message,
      };
    }
    case ACTION_COIN: {
      // 网页端默认投 2 币并顺带点赞。
      const outcome = await callAction(
        "/x/web-interface/coin/add",
        {
          aid,
          multiply: "2",
          select_like: "1",
          cross_domain: "true",
          csrf,
        },
        referer,
        "coin",
      );
      return {
        type: "toast",
        message: outcome.ok ? "已投 2 币并点赞" : outcome.message,
      };
    }
    default:
      throw new SourceError("NOT_FOUND", "未知的详情动作");
  }
}
