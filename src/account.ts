import {
  type PageEvent,
  type PageResult,
  type PageSpec,
  SourceError,
} from "@plugscape/sdk";
import {
  ACCOUNT_PAGE_ID,
  MAIN_SITE,
  QR_CODE_LIFETIME_MS,
  QR_LOGIN_DEVICE_JSON,
  QR_LOGIN_GO_URL,
  QR_LOGIN_HOSTS,
  QR_LOGIN_LOCALE_JSON,
  QR_LOGIN_SOURCE,
  QR_LOGIN_WEB_LOCATION,
} from "./consts.ts";
import {
  biliRequest,
  httpsUrl,
  type NavData,
  requireData,
  throwBiliError,
} from "./http.ts";
import { logInfo } from "./logger.ts";
import {
  accountSession,
  cookiesFromResponse,
  saveAccount,
  sessionFromCookies,
} from "./session.ts";

interface LoginChallenge {
  /** 轮询用的二维码标识，只与本页面和当前会话关联。 */
  key: string;
  /** 宿主在本地把该链接画成二维码，插件不接触图片。 */
  url: string;
  expiresAt: number;
}

let challenge: LoginChallenge | undefined;

function assertPage(pageId: string): void {
  if (pageId !== ACCOUNT_PAGE_ID) {
    throw new SourceError("NOT_FOUND", "插件页面不存在");
  }
}

function signedOutPage(status = "当前未登录"): PageSpec {
  return {
    id: ACCOUNT_PAGE_ID,
    type: "message",
    title: "哔哩哔哩账号",
    status,
    actions: [{ id: "generate", label: "扫码登录", style: "primary" }],
  };
}

function qrPage(current: LoginChallenge, status: string): PageSpec {
  return {
    id: ACCOUNT_PAGE_ID,
    type: "qr",
    title: "哔哩哔哩扫码登录",
    description: "打开哔哩哔哩 App 扫码，然后在手机上确认。",
    qr: { data: current.url },
    status,
    poll: { intervalMs: 3000, action: "poll" },
    actions: [{ id: "generate", label: "刷新二维码", style: "secondary" }],
    state: { key: current.key },
  };
}

/** 账号页：已登录展示昵称与退出按钮，未登录提供扫码入口。 */
export async function getAccountPage(pageId: string): Promise<PageSpec> {
  assertPage(pageId);
  if (!accountSession()) return signedOutPage();

  const { envelope } = await biliRequest<NavData>("/x/web-interface/nav");
  if (
    envelope.code === -101 ||
    (envelope.code === 0 && envelope.data?.isLogin === false)
  ) {
    await saveAccount(undefined);
    return signedOutPage("登录已过期，请重新扫码");
  }
  const nav = requireData(envelope);
  if (nav.isLogin !== true)
    throw new SourceError("PARSE", "B 站响应缺少登录状态");
  return {
    id: ACCOUNT_PAGE_ID,
    type: "message",
    title: "哔哩哔哩账号",
    status: nav.uname ? `已登录 · ${nav.uname}` : "已登录",
    actions: [
      { id: "close", label: "返回", style: "secondary" },
      { id: "logout", label: "退出登录", style: "danger" },
    ],
  };
}

async function generateLogin(): Promise<PageResult> {
  const { envelope } = await biliRequest<{
    url?: string;
    qrcode_key?: string;
  }>("/x/passport-login/web/qrcode/generate", {
    passport: true,
    referer: `${MAIN_SITE}/`,
    params: {
      source: QR_LOGIN_SOURCE,
      go_url: QR_LOGIN_GO_URL,
      web_location: QR_LOGIN_WEB_LOCATION,
      "x-bili-locale-json": QR_LOGIN_LOCALE_JSON,
      "x-bili-redirect": 1,
      "x-bili-device-req-json": QR_LOGIN_DEVICE_JSON,
    },
  });
  const data = requireData(envelope);
  const url = httpsUrl(data.url);
  const key = data.qrcode_key;
  if (
    !url ||
    !QR_LOGIN_HOSTS.includes(new URL(url).hostname) ||
    typeof key !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(key)
  ) {
    throw new SourceError("PARSE", "B 站未返回有效的扫码地址");
  }
  challenge = { url, key, expiresAt: Date.now() + QR_CODE_LIFETIME_MS };
  return { type: "update", page: qrPage(challenge, "等待扫码") };
}

async function pollLogin(event: PageEvent): Promise<PageResult> {
  const current = challenge;
  if (
    !current ||
    current.key !== event.state.key ||
    Date.now() >= current.expiresAt
  ) {
    challenge = undefined;
    return { type: "update", page: signedOutPage("二维码已过期，请刷新") };
  }

  const { envelope, response } = await biliRequest<{ code?: number }>(
    "/x/passport-login/web/qrcode/poll",
    {
      passport: true,
      params: { qrcode_key: current.key, source: QR_LOGIN_SOURCE },
    },
  );
  const data = requireData(envelope);
  if (data.code === 86101)
    return { type: "update", page: qrPage(current, "等待扫码") };
  if (data.code === 86090) {
    return { type: "update", page: qrPage(current, "已扫码，请在手机上确认") };
  }
  challenge = undefined;
  if (data.code === 86038) {
    return { type: "update", page: signedOutPage("二维码已过期，请刷新") };
  }
  if (data.code !== 0) {
    return {
      type: "update",
      page: signedOutPage("扫码登录失败，请刷新二维码"),
    };
  }

  const cookies = cookiesFromResponse(response.headers, response.headerValues);
  const session = sessionFromCookies(cookies);
  if (!session) {
    return {
      type: "update",
      page: signedOutPage("B 站未返回完整登录凭据，请重新扫码"),
    };
  }
  await saveAccount(session);
  logInfo("扫码登录成功");
  return { type: "close", result: { authenticated: "true" } };
}

async function logOut(): Promise<PageResult> {
  const session = accountSession();
  if (session) {
    const { envelope } = await biliRequest<unknown>("/login/exit/v2", {
      passport: true,
      form: { biliCSRF: session.csrf },
    });
    if (envelope.code !== 0 && envelope.code !== -101) {
      throwBiliError(envelope.code);
    }
  }
  challenge = undefined;
  await saveAccount(undefined);
  logInfo("已退出登录");
  return { type: "update", page: signedOutPage("已退出登录") };
}

export async function handleAccountEvent(
  pageId: string,
  event: PageEvent,
): Promise<PageResult> {
  assertPage(pageId);
  switch (event.actionId) {
    case "generate":
      return generateLogin();
    case "poll":
      return pollLogin(event);
    case "logout":
      return logOut();
    case "close":
      return { type: "close" };
    default:
      throw new SourceError("NOT_FOUND", "账号操作不存在");
  }
}
