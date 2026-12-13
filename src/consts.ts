/** 站点地址、请求参数与插件内部标识。全部为公开常量，不做远端配置。 */

export const MAIN_SITE = "https://www.bilibili.com";
export const API_SITE = "https://api.bilibili.com";
export const PASSPORT_SITE = "https://passport.bilibili.com";
export const LIVE_SITE = "https://live.bilibili.com";
export const LIVE_API_SITE = "https://api.live.bilibili.com";
export const SEARCH_SITE = "https://search.bilibili.com";
export const SPACE_SITE = "https://space.bilibili.com";
export const LINK_SITE = "https://link.bilibili.com";
export const DANMAKU_SITE = "https://comment.bilibili.com";

/** 弹幕分片接口：每片覆盖 6 分钟，返回 protobuf。 */
export const DANMAKU_SEGMENT_SECONDS = 360;
/** 单片失败不影响其余分片；整段上限 40 片（约 4 小时）。 */
export const DANMAKU_MAX_SEGMENTS = 40;
/** 弹幕过多时截断，避免一次返回几十万条压垮宿主。 */
export const DANMAKU_MAX_COMMENTS = 30_000;
export const DANMAKU_SEGMENT_CONCURRENCY = 4;
export const DANMAKU_TIMEOUT_MS = 10_000;

export const CHROME_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** B 站视频卡片统一按 16:9 展示。 */
export const VIDEO_ASPECT = 16 / 9;

/** 普通接口超时。宿主默认给插件 30 秒，这里留出串联多个请求的余量。 */
export const REQUEST_TIMEOUT_MS = 8_000;
/** 初始化时预热主页，失败不影响插件可用性，因此给更短的超时。 */
export const WARMUP_TIMEOUT_MS = 5_000;

export const POPULAR_PAGE_SIZE = 20;
/** 首页热门只取一轮，更多内容放到「热门」自定义页。 */
export const HOME_POPULAR_PAGES = 1;
export const RECOMMEND_PAGE_SIZE = 30;
/** 首页推荐只取一轮，更多内容放到「推荐」自定义页。 */
export const HOME_RECOMMEND_ROUNDS = 1;
export const HISTORY_PAGE_SIZE = 20;
/** 历史记录接口的公共查询参数，取自网页端「历史记录」页的请求。 */
export const HISTORY_WEB_LOCATION = "333.937";
export const HISTORY_LOCALE_JSON =
  '{"c_locale":{"language":"zh","script":"Hans"},"always_translate":false}';
export const HISTORY_DEVICE_JSON =
  '{"platform":"web","device":"pc","spmid":"333.937","mobi_app":"web_cn"}';
export const HOME_HISTORY_ROUNDS = 3;
export const LIVE_FOLLOW_PAGE_SIZE = 29;
export const DYNAMIC_HOME_ROUNDS = 3;
export const SPACE_UPLOAD_PAGE_SIZE = 42;
export const SPACE_UPLOAD_ROUNDS = 3;
/** 推荐接口的 last_showlist 会随翻页增长，截断尾部避免查询串无限变长。 */
export const RECOMMEND_LAST_SHOW_LIMIT = 60;

export const BV_ID_PATTERN = /^BV[0-9A-Za-z]{10}$/;
/** 作品 ID 前缀：直播间与 UP 主主页没有 BV 号，用前缀在同一命名空间内区分。 */
export const LIVE_ID_PREFIX = "live:";
export const UP_ID_PREFIX = "up:";

export const ACCOUNT_PAGE_ID = "login";
/** 媒体详情动作的固定 pageId，宿主点击详情页按钮时回传。 */
export const DETAIL_PAGE_ID = "detail";
/** 详情页动作 ID。 */
export const ACTION_WATCH_LATER = "video-watch-later";
export const ACTION_LIKE = "video-like";
export const ACTION_COIN = "video-coin";
export const SESSION_SECRET_KEY = "bilibili-session";
/** 自定义页面 ID：热门与推荐列表页，可继续加载更多。 */
export const POPULAR_PAGE_ID = "popular";
export const RECOMMEND_PAGE_ID = "recommend";
/** 扫码登录后需要长期保存的 Cookie，其余会话 Cookie 交给宿主 Cookie 仓库。 */
export const ACCOUNT_COOKIE_NAMES = [
  "SESSDATA",
  "bili_jct",
  "DedeUserID",
  "DedeUserID__ckMd5",
  "sid",
] as const;
export const QR_CODE_LIFETIME_MS = 180_000;

/**
 * 扫码登录用的请求参数，取自网页端点击「登录」时发出的请求。
 * 服务端会用 `go_url` 补全登录后的回跳地址，`x-bili-*` 是客户端的区域与设备描述。
 */
export const QR_LOGIN_SOURCE = "main-fe-header";
export const QR_LOGIN_WEB_LOCATION = "333.1007";
export const QR_LOGIN_GO_URL = `${MAIN_SITE}/`;
export const QR_LOGIN_LOCALE_JSON =
  '{"c_locale":{"language":"zh","script":"Hans"},"always_translate":true}';
export const QR_LOGIN_DEVICE_JSON =
  '{"platform":"web","device":"pc","spmid":"333.1007","mobi_app":"web_cn"}';
/** 扫码地址允许出现的主机名：网页端已从 passport 迁到 account 域名。 */
export const QR_LOGIN_HOSTS: readonly string[] = [
  "account.bilibili.com",
  "passport.bilibili.com",
  "www.bilibili.com",
];

/** 播放页可切换的备用地址上限，避免给播放器塞入过长列表。 */
export const PLAY_ALTERNATIVES_LIMIT = 12;

/**
 * 可选清晰度。值与 B 站的 qn 一致，名称取自播放接口的 `support_formats.new_description`。
 * 1080P 及以上需要登录，4K/HDR/杜比视界/8K 还需要大会员；实际画质由站点按账号权限返回，
 * 请求过高时播放列表会退到该视频可用的最近档位。
 */
export const QUALITY_OPTIONS = [
  { label: "8K 超高清（需大会员）", value: "127" },
  { label: "杜比视界（需大会员）", value: "126" },
  { label: "HDR 真彩（需大会员）", value: "125" },
  { label: "4K 超高清（需大会员）", value: "120" },
  { label: "1080P 60帧（需大会员）", value: "116" },
  { label: "1080P 高码率（需大会员）", value: "112" },
  { label: "1080P 高清（需登录）", value: "80" },
  { label: "720P 60帧", value: "74" },
  { label: "720P 准高清", value: "64" },
  { label: "480P 标清", value: "32" },
  { label: "360P 流畅", value: "16" },
  { label: "240P 极速", value: "6" },
] as const;
export const SUPPORTED_QUALITIES: readonly number[] = QUALITY_OPTIONS.map(
  (option) => Number(option.value),
);
export const DEFAULT_QUALITY = 116;

/** 视频编码偏好。B 站同一清晰度常同时给出 AVC、HEVC、AV1 三条轨道。 */
export const CODEC_OPTIONS = [
  { label: "AVC（H.264）", value: "avc" },
  { label: "HEVC（H.265）", value: "hevc" },
  { label: "AV1", value: "av1" },
] as const;
export type CodecPreference = (typeof CODEC_OPTIONS)[number]["value"];
/** 默认 HEVC：同清晰度下比 AVC 省码率，主流播放器都已支持。 */
export const DEFAULT_CODEC: CodecPreference = "hevc";

/**
 * 直播弹幕平滑档位：服务端约每秒攒一批推下来，整批同一时刻交给宿主渲染器会
 * 挤在同一批轨道上、排不下的被丢弃。按更小间隔逐条错峰发射能明显缓解。
 */
export const SMOOTH_OPTIONS = [
  { label: "关闭（实时）", value: "0" },
  { label: "100ms", value: "100" },
  { label: "200ms", value: "200" },
] as const;
export const SUPPORTED_SMOOTH: readonly number[] = SMOOTH_OPTIONS.map(
  (option) => Number(option.value),
);
/** 默认 100ms：一批 5 条也只需 0.5 秒，观感连续且延迟可接受。 */
export const DEFAULT_SMOOTH = 100;
