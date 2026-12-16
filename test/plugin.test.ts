import type {
  CatalogPage,
  ChannelContent,
  DanmakuStreamCleanup,
  Episode,
  LiveDanmakuComment,
  MediaDetail,
  MediaRow,
  PageResult,
  PageSpec,
  PlaybackDescriptor,
  SearchResult,
} from "@plugscape/sdk";
import { compression, protobuf, SourceError } from "@plugscape/sdk";
import {
  createMockHost,
  type MockHost,
  type MockHostOptions,
  type MockRequest,
  type MockResponse,
  type MockWebSocketEvent,
  type MockWebSocketFactory,
} from "@plugscape/testing";
import { beforeEach, describe, expect, test } from "vitest";
import manifest from "../plugin.json";
import { CHANNEL_IDS } from "../src/channels.ts";
import { config } from "../src/config.ts";
import {
  ACCOUNT_PAGE_ID,
  CODEC_OPTIONS,
  DEFAULT_CODEC,
  DEFAULT_QUALITY,
  QUALITY_OPTIONS,
} from "../src/consts.ts";
import {
  parseDanmakuSegment,
  parseDanmakuXml,
  resetDanmakuSchema,
} from "../src/danmaku.ts";
import {
  pickAudioTrack,
  pickVideoTrack,
  qualityLabel,
  videoTracksOf,
} from "../src/dash.ts";
import source from "../src/index.ts";
import { parseMasterPlaylist } from "../src/live.ts";
import { createLivePacketPump, debugStats } from "../src/live-danmaku.ts";
import { setDebugEnabled } from "../src/logger.ts";
import { accountSession, setAccountSession } from "../src/session.ts";
import { md5Hex, signQuery, wbiMixinKey } from "../src/wbi.ts";

/* ------------------------------ 测试数据 ------------------------------ */

const WBI_IMAGE_URL =
  "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png";
const WBI_SUB_URL =
  "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png";

const NAV = {
  code: -101,
  data: {
    isLogin: false,
    wbi_img: { img_url: WBI_IMAGE_URL, sub_url: WBI_SUB_URL },
  },
};

const POPULAR = {
  code: 0,
  data: {
    no_more: true,
    list: [
      {
        bvid: "BV1xx411c7mD",
        title: "热门 1",
        pic: "//i0.hdslb.com/bfs/archive/a.jpg",
        owner: { name: "UP1" },
        duration: 125,
      },
      {
        bvid: "BV1xx411c7mE",
        title: "热门 2",
        pic: "https://i0.hdslb.com/bfs/archive/b.jpg",
        owner: { name: "UP2" },
      },
    ],
  },
};

const RECOMMEND = {
  code: 0,
  data: {
    item: [
      {
        goto: "av",
        id: 111,
        bvid: "BV1yy411c7mF",
        title: "推荐 1",
        pic: "https://i0.hdslb.com/bfs/archive/c.jpg",
        owner: { name: "UP3" },
      },
      {
        goto: "live",
        id: 222,
        title: "推荐直播",
        pic: "https://i0.hdslb.com/bfs/live/d.jpg",
        owner: { name: "主播甲" },
      },
      { goto: "ogv", id: 333, title: "番剧" },
    ],
  },
};

const SEARCH_VIDEO = {
  code: 0,
  data: {
    numPages: 3,
    result: [
      {
        type: "video",
        bvid: "BV1zz411c7mG",
        title: '<em class="keyword">原神</em> 攻略',
        author: '<em class="keyword">原神</em> UP',
        pic: "//i0.hdslb.com/bfs/archive/e.jpg",
      },
    ],
  },
};

const SEARCH_LIVE = {
  code: 0,
  data: {
    result: [
      {
        type: "live_user",
        roomid: 333,
        uname: "主播乙",
        uface: "https://i0.hdslb.com/bfs/face/f.jpg",
        is_live: true,
      },
    ],
  },
};

const VIDEO_VIEW = {
  code: 0,
  data: {
    bvid: "BV1xx411c7mD",
    aid: 170001,
    cid: 9001,
    title: "多 P 视频",
    tname: "游戏",
    pubdate: 1_700_000_000,
    desc: "示例简介",
    duration: 600,
    owner: {
      mid: 1234,
      name: "UP主",
      face: "https://i0.hdslb.com/bfs/face/g.jpg",
    },
    stat: { view: 1000, danmaku: 10, like: 50, coin: 5, favorite: 20 },
    pages: [
      { cid: 9001, page: 1, part: "第一 P", duration: 300 },
      { cid: 9002, page: 2, part: "第二 P", duration: 300 },
    ],
    ugc_season: {
      title: "某合集",
      sections: [
        {
          id: 11,
          title: "正片",
          episodes: [
            {
              bvid: "BV1aa411c7mH",
              title: "合集 1",
              arc: {
                bvid: "BV1aa411c7mH",
                title: "合集 1",
                pic: "https://i0.hdslb.com/bfs/archive/h.jpg",
              },
            },
          ],
        },
      ],
    },
  },
};

const PLAY_URL = {
  code: 0,
  data: {
    format: "mp4",
    quality: 64,
    timelength: 600_000,
    durl: [
      {
        url: "https://upos-sz-mirrorcos.bilivideo.com/a.mp4?e=1",
        backup_url: ["https://upos-sz-mirrorali.bilivideo.com/a.mp4?e=1"],
      },
    ],
  },
};

/** DASH 分轨响应：同一清晰度给两条不同编码的视频轨，音频另有杜比版本。 */
const DASH_PLAY_URL = {
  code: 0,
  data: {
    timelength: 600_000,
    quality: 64,
    format: "flv480",
    support_formats: [
      { quality: 80, new_description: "1080P 高清" },
      { quality: 64, new_description: "720P 高清" },
      { quality: 32, new_description: "480P 清晰" },
    ],
    dash: {
      video: [
        {
          id: 80,
          baseUrl: "https://dash.example.com/v_1080.m4s",
          codecid: 7,
          codecs: "avc1.640032",
          bandwidth: 3_000_000,
        },
        {
          id: 64,
          baseUrl: "https://dash.example.com/v_720_hevc.m4s",
          codecid: 12,
          codecs: "hev1.1.6.L120.90",
          bandwidth: 1_200_000,
        },
        {
          id: 64,
          baseUrl: "https://dash.example.com/v_720_avc.m4s",
          backupUrl: ["https://dash-backup.example.com/v_720_avc.m4s"],
          codecid: 7,
          codecs: "avc1.64001f",
          bandwidth: 1_500_000,
        },
        {
          id: 32,
          baseUrl: "https://dash.example.com/v_480.m4s",
          codecid: 7,
          codecs: "avc1.64001e",
          bandwidth: 800_000,
        },
      ],
      audio: [
        {
          id: 30216,
          baseUrl: "https://dash.example.com/a_64.m4s",
          bandwidth: 64_000,
        },
        {
          id: 30280,
          baseUrl: "https://dash.example.com/a_192.m4s",
          bandwidth: 192_000,
        },
      ],
      dolby: {
        audio: [
          {
            id: 30250,
            baseUrl: "https://dash.example.com/a_dolby.m4s",
            bandwidth: 448_000,
          },
        ],
      },
    },
  },
};

/** 最高只有 720P 的 DASH 响应，用于验证清晰度回退。 */
const DASH_PLAY_URL_720_MAX = {
  code: 0,
  data: {
    timelength: 300_000,
    quality: 64,
    dash: {
      video: [
        {
          id: 64,
          baseUrl: "https://dash.example.com/v_720_avc.m4s",
          codecid: 7,
          codecs: "avc1.64001f",
        },
        {
          id: 32,
          baseUrl: "https://dash.example.com/v_480.m4s",
          codecid: 7,
          codecs: "avc1.64001e",
        },
      ],
      audio: [
        {
          id: 30280,
          baseUrl: "https://dash.example.com/a_192.m4s",
          bandwidth: 192_000,
        },
      ],
    },
  },
};

const TO_VIEW = {
  code: 0,
  data: {
    count: 1,
    list: [
      {
        bvid: "BV1bb411c7mJ",
        title: "稍后再看 1",
        pic: "https://i0.hdslb.com/bfs/archive/i.jpg",
        owner: { name: "UP4" },
      },
    ],
  },
};

const HISTORY_ARCHIVE = {
  code: 0,
  data: {
    cursor: { max: 0, view_at: 0 },
    list: [
      {
        title: "历史视频",
        cover: "https://i0.hdslb.com/bfs/archive/j.jpg",
        author_name: "UP5",
        history: { bvid: "BV1cc411c7mK", oid: 555, business: "archive" },
      },
    ],
  },
};

const HISTORY_LIVE = {
  code: 0,
  data: {
    cursor: { max: 0, view_at: 0 },
    list: [
      {
        title: "历史直播",
        cover: "https://i0.hdslb.com/bfs/archive/k.jpg",
        author_name: "主播丙",
        history: { oid: 777, business: "live" },
      },
    ],
  },
};

const FOLLOWING_LIVE = {
  code: 0,
  data: {
    list: [
      {
        roomid: 778,
        title: "关注直播间",
        uname: "主播丁",
        room_cover: "https://i0.hdslb.com/bfs/live/l.jpg",
        live_status: 1,
      },
      {
        roomid: 779,
        title: "未开播房间",
        uname: "主播戊",
        room_cover: "https://i0.hdslb.com/bfs/live/m.jpg",
        live_status: 0,
      },
    ],
  },
};

const DYNAMIC = {
  code: 0,
  data: {
    has_more: false,
    offset: 0,
    items: [
      {
        modules: {
          module_author: { name: "UP6" },
          module_dynamic: {
            major: {
              type: "MAJOR_TYPE_ARCHIVE",
              archive: {
                bvid: "BV1dd411c7mL",
                title: "动态视频",
                cover: "https://i0.hdslb.com/bfs/archive/n.jpg",
              },
            },
          },
        },
      },
      {
        modules: {
          module_author: { name: "UP7" },
          module_dynamic: { major: { type: "MAJOR_TYPE_DRAW" } },
        },
      },
    ],
  },
};

const ROOM_INFO = {
  code: 0,
  data: {
    uid: 4321,
    room_id: 778,
    title: "直播房间标题",
    user_cover: "https://i0.hdslb.com/bfs/live/o.jpg",
    keyframe: "https://i0.hdslb.com/bfs/live/p.jpg",
    live_status: 1,
    online: 1234,
    attention: 5678,
    description: "房间简介",
    area_name: "英雄联盟",
    parent_area_name: "游戏",
    live_time: "2024-01-01 20:00:00",
  },
};

const LIVE_MASTER = `#EXTM3U
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="avc1.640032,mp4a.40.2",BILI-ORDER=0,BILI-QN=10000,BILI-DISPLAY="原画"
https://cdn.example.com/live/1080.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="avc1.640032,mp4a.40.2",BILI-ORDER=0,BILI-QN=10000,BILI-DISPLAY="原画"
https://cdn2.example.com/live/1080.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",BILI-ORDER=1,BILI-QN=250,BILI-DISPLAY="高清"
https://cdn.example.com/live/720.m3u8
`;

const DANMAKU_XML = `<?xml version="1.0" encoding="UTF-8"?><i>
<d p="1.23,1,25,16777215,0,0,abc,1">第一条 &amp; 弹幕</d>
<d p="2.5,5,18,16711680,0,0,def,2">顶部弹幕</d>
<d p="3,4,25,255,0,0,ghi,3">底部弹幕</d>
<d p="0,1,25,0,0,0,jkl,4"></d>
</i>`;

const QR_GENERATE = {
  code: 0,
  data: {
    // 网页端二维码已迁到 account 域名。
    url: "https://account.bilibili.com/h5/account-h5/auth/scan-web?navhide=1&callback=close&qrcode_key=abcdef&from=main-fe-header",
    qrcode_key: "abcdef",
  },
};

const LOGGED_IN_SECRETS = {
  "bilibili-session":
    "SESSDATA=session-value; bili_jct=csrf-value; DedeUserID=1234; DedeUserID__ckMd5=abcdef",
};

/* ------------------------------ 宿主替身 ------------------------------ */

type Respond =
  MockResponse | ((request: MockRequest, url: URL) => MockResponse);
type RouteTable = Record<string, Respond>;

const BASE_ROUTES: RouteTable = {
  "/": { text: "<html><body>ok</body></html>" },
  "/x/web-interface/nav": { json: NAV },
  "/x/web-interface/popular": { json: POPULAR },
  "/x/web-interface/wbi/index/top/feed/rcmd": { json: RECOMMEND },
  "/x/web-interface/wbi/search/type": (_request, url) => ({
    json:
      url.searchParams.get("search_type") === "live_user"
        ? SEARCH_LIVE
        : SEARCH_VIDEO,
  }),
  "/x/web-interface/wbi/view": { json: VIDEO_VIEW },
  "/x/player/wbi/playurl": { json: PLAY_URL },
  "/x/v2/history/toview/web": { json: TO_VIEW },
  "/x/v2/history/toview/add": { json: { code: 0, data: { count: 1 } } },
  "/x/web-interface/archive/like": { json: { code: 0, data: {} } },
  "/x/web-interface/coin/add": {
    json: { code: 0, data: { like: true } },
  },
  "/x/click-interface/web/heartbeat": { json: { code: 0, data: {} } },
  "/x/web-interface/history/cursor": (_request, url) => ({
    json:
      url.searchParams.get("type") === "live" ? HISTORY_LIVE : HISTORY_ARCHIVE,
  }),
  "/xlive/web-ucenter/user/following": { json: FOLLOWING_LIVE },
  "/x/polymer/web-dynamic/v1/feed/all": { json: DYNAMIC },
  "/room/v1/Room/get_info": { json: ROOM_INFO },
  "/live_user/v1/Master/info": {
    json: {
      code: 0,
      data: {
        info: {
          uid: 4321,
          uname: "主播丁",
          face: "https://i0.hdslb.com/bfs/face/q.jpg",
        },
      },
    },
  },
  "/xlive/web-room/v2/index/getRoomPlayInfo": {
    json: {
      code: 0,
      data: {
        playurl_info: {
          playurl: {
            stream: [{ format: [{ codec: [{ session: "session-1" }] }] }],
          },
        },
      },
    },
  },
  "/xlive/play-gateway/master/url": { text: LIVE_MASTER },
  "/x/space/wbi/acc/info": {
    json: {
      code: 0,
      data: {
        mid: 1234,
        name: "UP主",
        face: "https://i0.hdslb.com/bfs/face/r.jpg",
        sign: "签名",
      },
    },
  },
  "/x/space/wbi/arc/search": (_request, url) => {
    const page = Number(url.searchParams.get("pn") ?? "1");
    const suffix = String(page).padStart(2, "0");
    return {
      json: {
        code: 0,
        data: {
          page: { count: 500 },
          list: {
            vlist: [
              {
                bvid: `BV1ee411c7${suffix}`,
                title: `投稿 ${page}`,
                pic: "https://i0.hdslb.com/bfs/archive/s.jpg",
              },
            ],
          },
        },
      },
    };
  },
  "/9001.xml": { text: DANMAKU_XML },
  "/x/passport-login/web/qrcode/generate": { json: QR_GENERATE },
  "/login/exit/v2": { json: { code: 0, data: {} } },
};

function createHost(
  overrides: RouteTable = {},
  options: MockHostOptions = {},
): MockHost {
  const table: RouteTable = { ...BASE_ROUTES, ...overrides };
  return createMockHost({
    ...options,
    // 弹幕描述集由打包资源提供，protobuf 解码在宿主侧执行，这里用桩替代。
    assets: { "proto/dm.pb": Uint8Array.of(0), ...options.assets },
    native: {
      "protobuf.load": () => 1,
      "protobuf.decode": () => ({ elems: DANMAKU_SEGMENTS[99] }),
      "protobuf.close": () => undefined,
      ...options.native,
    },
    http: (request) => {
      const url = new URL(request.url);
      const respond = table[url.pathname];
      if (!respond) return { status: 404, text: "not found" };
      return typeof respond === "function" ? respond(request, url) : respond;
    },
  });
}

/** 触发一次不产生网络请求的调用，让宿主完成 init。 */
async function warm(host: MockHost): Promise<void> {
  await host.call(source, "search", [""]);
}

async function captureError(
  action: () => Promise<unknown>,
): Promise<SourceError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(SourceError);
    return error as SourceError;
  }
  throw new Error("期望抛出 SourceError，但调用成功");
}

function requestsTo(host: MockHost, pathname: string): MockRequest[] {
  return host.http.requests.filter((request) => {
    try {
      return new URL(request.url).pathname === pathname;
    } catch {
      return false;
    }
  });
}

beforeEach(() => {
  setAccountSession(undefined);
  config.quality = 64;
  config.codec = DEFAULT_CODEC;
  config.reportHistory = "off";
  config.debug = false;
  setDebugEnabled(false);
});

/* ------------------------------ 测试 ------------------------------ */

describe("插件清单", () => {
  test("清单声明的渠道与页面都有实现", () => {
    expect(manifest.capabilities.home).toBe(true);
    expect(manifest.capabilities.catalog).toBe(true);
    expect(manifest.capabilities.live).toBe(true);
    expect(manifest.permissions).toContain("secrets");
    const declared = manifest.channels.map((channel) => channel.id).sort();
    expect(declared).toEqual([...CHANNEL_IDS].sort());
    // 页面入口是集合关系，顺序由清单按导航需要调整。
    expect(manifest.pages.map((page) => page.id).sort()).toEqual(
      [ACCOUNT_PAGE_ID, "popular", "recommend"].sort(),
    );
    const settings = manifest.settings.map((setting) => setting.key).sort();
    expect(settings).toEqual(["codec", "debug", "quality", "reportHistory"]);
  });

  test("清晰度选项与代码里的取值表一致", () => {
    const quality = manifest.settings.find(
      (setting) => setting.key === "quality",
    );
    const declared = quality?.options ?? [];
    expect(declared.map((option) => option.value)).toEqual(
      QUALITY_OPTIONS.map((option) => option.value),
    );
    expect(declared.map((option) => option.label)).toEqual(
      QUALITY_OPTIONS.map((option) => option.label),
    );
    expect(quality?.default).toBe(String(DEFAULT_QUALITY));
    // 覆盖 240P 到 8K，并包含 60 帧、高码率、HDR 与杜比视界档位。
    expect(declared.map((option) => option.value)).toEqual([
      "127",
      "126",
      "125",
      "120",
      "116",
      "112",
      "80",
      "74",
      "64",
      "32",
      "16",
      "6",
    ]);
  });
});

describe("WBI 签名", () => {
  test("MD5 由宿主内置实现提供", async () => {
    const host = createHost();
    try {
      expect(await md5Hex("hello")).toBe("5d41402abc4b2a76b9719d911017c592");
    } finally {
      host.restore();
    }
  });

  test("混合密钥取前 32 位下标，签名与官方规则一致", async () => {
    const host = createHost();
    try {
      const mixinKey = wbiMixinKey(WBI_IMAGE_URL, WBI_SUB_URL);
      expect(mixinKey).toBe("ea1db124af3c7062474693fa704f4ff8");
      const signed = await signQuery(
        { b: "2", a: "1" },
        mixinKey as string,
        1_700_000_000_000,
      );
      expect(signed).toBe(
        "a=1&b=2&wts=1700000000&w_rid=ea94b54d19b1fed4fc11466aa87c5304",
      );
    } finally {
      host.restore();
    }
  });

  test("缺少 WBI 图片地址时无法生成密钥", () => {
    expect(wbiMixinKey(undefined, WBI_SUB_URL)).toBeUndefined();
    expect(
      wbiMixinKey(WBI_IMAGE_URL, "https://i0.hdslb.com/bfs/wbi/x.png"),
    ).toBeUndefined();
  });
});

describe("初始化", () => {
  test("编码选项与代码里的取值表一致", () => {
    const codec = manifest.settings.find((setting) => setting.key === "codec");
    expect(codec?.default).toBe(DEFAULT_CODEC);
    expect(codec?.options?.map((option) => option.value)).toEqual(
      CODEC_OPTIONS.map((option) => option.value),
    );
    expect(codec?.options?.map((option) => option.label)).toEqual(
      CODEC_OPTIONS.map((option) => option.label),
    );
  });

  test("读取设置并预热站点", async () => {
    const host = createHost(
      {},
      {
        settings: {
          quality: "32",
          codec: "avc",
          reportHistory: "start",
          debug: "true",
        },
      },
    );
    try {
      await warm(host);
      expect(config.quality).toBe(32);
      expect(config.codec).toBe("avc");
      expect(config.reportHistory).toBe("start");
      expect(config.debug).toBe(true);
      expect(
        host.log.entries.some((entry) => entry.message.includes("初始化完成")),
      ).toBe(true);
      expect(requestsTo(host, "/").length).toBeGreaterThan(0);
    } finally {
      host.restore();
    }
  });

  test("设置非法时回退默认值", async () => {
    const host = createHost(
      {},
      {
        settings: {
          quality: "999",
          codec: "vp9",
          reportHistory: "unknown",
        },
      },
    );
    try {
      await warm(host);
      expect(config.quality).toBe(DEFAULT_QUALITY);
      expect(config.codec).toBe(DEFAULT_CODEC);
      expect(config.reportHistory).toBe("off");
      expect(config.debug).toBe(false);
    } finally {
      host.restore();
    }
  });

  test("新增的高清档位可以保存", async () => {
    const host = createHost({}, { settings: { quality: "127" } });
    try {
      await warm(host);
      expect(config.quality).toBe(127);
    } finally {
      host.restore();
    }
  });
});

describe("首页与渠道", () => {
  test("未登录时只有无需账号的两行", async () => {
    const host = createHost();
    try {
      const result = await host.call<{ rows: MediaRow[] }>(source, "home");
      expect(result.rows.map((row) => row.title)).toEqual([
        "热门视频",
        "推荐视频",
      ]);
      expect(result.rows[0].items[0].id).toBe("BV1xx411c7mD");
      // 协议相对地址补全为 https，时长变成角标。
      expect(result.rows[0].items[0].cover?.url).toBe(
        "https://i0.hdslb.com/bfs/archive/a.jpg",
      );
      expect(result.rows[0].items[0].badge).toBe("2:05");
      // 推荐流里的直播间与番剧：只保留 av 与 live。
      expect(result.rows[1].items.map((item) => item.id)).toEqual([
        "BV1yy411c7mF",
        "live:222",
      ]);
      expect(result.rows[1].items[1].subtitle).toBe("[直播] 主播甲");
      // 未登录时不请求需要账号的接口。
      expect(requestsTo(host, "/x/v2/history/toview/web").length).toBe(0);
      expect(requestsTo(host, "/x/web-interface/history/cursor").length).toBe(
        0,
      );
      expect(requestsTo(host, "/xlive/web-ucenter/user/following").length).toBe(
        0,
      );
      expect(
        requestsTo(host, "/x/polymer/web-dynamic/v1/feed/all").length,
      ).toBe(0);

      // 打开需要账号的渠道时直接报登录错误，同样不发请求。
      const error = await captureError(() =>
        host.call(source, "getChannel", ["history"]),
      );
      expect(error.code).toBe("AUTH_REQUIRED");
      expect(error.pageId).toBe(ACCOUNT_PAGE_ID);
      expect(requestsTo(host, "/x/web-interface/history/cursor").length).toBe(
        0,
      );
    } finally {
      host.restore();
    }
  });

  test("凭据失效后清掉会话并跳过需要账号的接口", async () => {
    const host = createHost(
      {
        "/x/v2/history/toview/web": {
          json: { code: -101, message: "账号未登录" },
        },
      },
      { secrets: LOGGED_IN_SECRETS },
    );
    try {
      await warm(host);
      expect(accountSession()).toBeTruthy();
      const error = await captureError(() =>
        host.call(source, "getChannel", ["watch-later"]),
      );
      expect(error.code).toBe("AUTH_REQUIRED");
      expect(error.pageId).toBe(ACCOUNT_PAGE_ID);
      // 失效凭据被清理，后续请求不再带旧 Cookie。
      expect(accountSession()).toBeUndefined();

      const before = requestsTo(host, "/x/web-interface/history/cursor").length;
      const home = await host.call<{ rows: MediaRow[] }>(source, "home");
      expect(home.rows.map((row) => row.id)).toEqual(["popular", "recommend"]);
      expect(requestsTo(host, "/x/web-interface/history/cursor").length).toBe(
        before,
      );
    } finally {
      host.restore();
    }
  });

  test("登录后追加动态、直播、稍后再看与历史", async () => {
    const host = createHost({}, { secrets: LOGGED_IN_SECRETS });
    try {
      const result = await host.call<{ rows: MediaRow[] }>(source, "home");
      // 前两行固定，账号相关的行追加在后面，顺序按导航需要调整。
      expect(result.rows.slice(0, 2).map((row) => row.title)).toEqual([
        "热门视频",
        "推荐视频",
      ]);
      expect(
        result.rows
          .slice(2)
          .map((row) => row.title)
          .sort(),
      ).toEqual(
        ["正在直播", "视频历史", "直播历史", "稍后再看", "视频动态"].sort(),
      );
      const byId = new Map(result.rows.map((row) => [row.id, row]));
      expect(byId.get("watch-later")?.items[0].id).toBe("BV1bb411c7mJ");
      expect(byId.get("live")?.items.map((item) => item.id)).toEqual([
        "live:778",
      ]);
      expect(byId.get("dynamic")?.items[0].id).toBe("BV1dd411c7mL");
      // 视频与直播历史分成两行。
      expect(byId.get("history")?.items.map((item) => item.id)).toEqual([
        "BV1cc411c7mK",
      ]);
      expect(byId.get("history-live")?.items.map((item) => item.id)).toEqual([
        "live:777",
      ]);

      // 历史接口用 type 区分，并带上网页端的公共参数。
      const calls = requestsTo(host, "/x/web-interface/history/cursor");
      const types = calls
        .map((call) => new URL(call.url).searchParams.get("type"))
        .sort();
      expect(types).toEqual(["archive", "live"]);
      const params = new URL(calls[0].url).searchParams;
      expect(params.get("ps")).toBe("20");
      expect(params.get("web_location")).toBe("333.937");
      expect(params.has("business")).toBe(false);
      expect(JSON.parse(String(params.get("x-bili-locale-json")))).toEqual({
        c_locale: { language: "zh", script: "Hans" },
        always_translate: false,
      });
      expect(JSON.parse(String(params.get("x-bili-device-req-json")))).toEqual({
        platform: "web",
        device: "pc",
        spmid: "333.937",
        mobi_app: "web_cn",
      });
    } finally {
      host.restore();
    }
  });

  test("渠道加载与未知渠道报错", async () => {
    const host = createHost({}, { secrets: LOGGED_IN_SECRETS });
    try {
      const popular = await host.call<ChannelContent>(source, "getChannel", [
        "popular",
      ]);
      expect(popular.items.length).toBe(2);
      expect(popular.layout).toBe("wide");

      const watchLater = await host.call<ChannelContent>(source, "getChannel", [
        "watch-later",
      ]);
      expect(watchLater.items[0].id).toBe("BV1bb411c7mJ");

      const error = await captureError(() =>
        host.call(source, "getChannel", ["unknown"]),
      );
      expect(error.code).toBe("NOT_FOUND");
    } finally {
      host.restore();
    }
  });

  test("未登录访问需要账号的渠道会要求登录并带上页面 ID", async () => {
    const host = createHost();
    try {
      const error = await captureError(() =>
        host.call(source, "getChannel", ["watch-later"]),
      );
      expect(error.code).toBe("AUTH_REQUIRED");
      expect(error.pageId).toBe(ACCOUNT_PAGE_ID);
    } finally {
      host.restore();
    }
  });
});

describe("目录", () => {
  test("推荐流翻页带上已展示列表", async () => {
    const host = createHost();
    try {
      const first = await host.call<CatalogPage>(source, "catalog", [
        { feed: ["recommend"] },
      ]);
      expect(first.items.map((item) => item.id)).toEqual([
        "BV1yy411c7mF",
        "live:222",
      ]);
      expect(first.next).toBeTruthy();

      const second = await host.call<CatalogPage>(source, "catalog", [
        { feed: ["recommend"] },
        first.next,
      ]);
      expect(second.items.length).toBe(2);

      const calls = requestsTo(
        host,
        "/x/web-interface/wbi/index/top/feed/rcmd",
      );
      expect(calls.length).toBe(2);
      const params = new URL(calls[1].url).searchParams;
      expect(params.get("fresh_idx")).toBe("2");
      expect(params.get("last_showlist")).toBe("av_111,live_222");
      expect(params.get("uniq_id")).toMatch(/^\d{12}$/);
      expect(params.get("w_rid")).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      host.restore();
    }
  });

  test("热门流按页码翻页并在末页结束", async () => {
    const host = createHost({
      "/x/web-interface/popular": (_request, url) => {
        const page = Number(url.searchParams.get("pn") ?? "1");
        return {
          json:
            page === 1
              ? { code: 0, data: { no_more: false, list: POPULAR.data.list } }
              : {
                  code: 0,
                  data: { no_more: true, list: [POPULAR.data.list[1]] },
                },
        };
      },
    });
    try {
      const first = await host.call<CatalogPage>(source, "catalog", [
        { feed: ["popular"] },
      ]);
      expect(first.items.length).toBe(2);
      expect(first.next).toBeTruthy();

      const second = await host.call<CatalogPage>(source, "catalog", [
        { feed: ["popular"] },
        first.next,
      ]);
      expect(second.items.length).toBe(1);
      expect(second.next).toBeNull();
    } finally {
      host.restore();
    }
  });

  test("非法游标回退到第一页", async () => {
    const host = createHost();
    try {
      const page = await host.call<CatalogPage>(source, "catalog", [
        { feed: ["recommend"] },
        "not-json",
      ]);
      expect(page.items.length).toBe(2);
    } finally {
      host.restore();
    }
  });
});

describe("搜索", () => {
  test("合并稿件与直播间，并去掉高亮标签", async () => {
    const host = createHost();
    try {
      const result = await host.call<SearchResult>(source, "search", ["原神"]);
      expect(result.items.map((item) => item.id)).toEqual([
        "BV1zz411c7mG",
        "live:333",
      ]);
      expect(result.items[0].title).toBe("原神 攻略");
      expect(result.items[0].subtitle).toBe("原神 UP");
      expect(result.items[0].cover?.url).toBe(
        "https://i0.hdslb.com/bfs/archive/e.jpg",
      );
      expect(result.items[1].subtitle).toBe("直播中");
      expect(result.hasMore).toBe(true);
    } finally {
      host.restore();
    }
  });

  test("第二页只搜稿件", async () => {
    const host = createHost();
    try {
      const result = await host.call<SearchResult>(source, "search", [
        "原神",
        { page: 2 },
      ]);
      expect(result.items.map((item) => item.id)).toEqual(["BV1zz411c7mG"]);
      const types = requestsTo(host, "/x/web-interface/wbi/search/type").map(
        (request) => new URL(request.url).searchParams.get("search_type"),
      );
      expect(types).toEqual(["video"]);
    } finally {
      host.restore();
    }
  });

  test("BV 号或视频链接直接返回稿件", async () => {
    const host = createHost();
    try {
      const result = await host.call<SearchResult>(source, "search", [
        "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
      ]);
      expect(result.items.map((item) => item.id)).toEqual(["BV1xx411c7mD"]);
      expect(result.items[0].title).toBe("多 P 视频");
      expect(requestsTo(host, "/x/web-interface/wbi/search/type").length).toBe(
        0,
      );
    } finally {
      host.restore();
    }
  });

  test("数字房间号或直播间链接直接返回直播间", async () => {
    const host = createHost();
    try {
      const byId = await host.call<SearchResult>(source, "search", ["778"]);
      expect(byId.items.map((item) => item.id)).toEqual(["live:778"]);
      expect(byId.items[0].title).toBe("直播房间标题");
      expect(byId.items[0].subtitle).toBe("主播丁 · 直播中");
      expect(byId.items[0].cover?.url).toBe(
        "https://i0.hdslb.com/bfs/live/o.jpg",
      );

      const byUrl = await host.call<SearchResult>(source, "search", [
        "https://live.bilibili.com/778?from=search",
      ]);
      expect(byUrl.items.map((item) => item.id)).toEqual(["live:778"]);
      // 两条路径都不走搜索接口。
      expect(requestsTo(host, "/x/web-interface/wbi/search/type").length).toBe(
        0,
      );
    } finally {
      host.restore();
    }
  });

  test("房号查不到时退回关键词搜索", async () => {
    const host = createHost({
      "/room/v1/Room/get_info": {
        json: { code: -400, message: "请求错误" },
      },
    });
    try {
      const result = await host.call<SearchResult>(source, "search", ["999"]);
      expect(result.items.map((item) => item.id)).toEqual([
        "BV1zz411c7mG",
        "live:333",
      ]);
      expect(
        requestsTo(host, "/x/web-interface/wbi/search/type").length,
      ).toBeGreaterThan(0);
    } finally {
      host.restore();
    }
  });

  test("房号搜索第二页直接返回空，不再查房间", async () => {
    const host = createHost();
    try {
      const result = await host.call<SearchResult>(source, "search", [
        "778",
        { page: 2 },
      ]);
      expect(result.items).toEqual([]);
      expect(requestsTo(host, "/room/v1/Room/get_info").length).toBe(0);
    } finally {
      host.restore();
    }
  });

  test("空关键词不发请求", async () => {
    const host = createHost();
    try {
      const result = await host.call<SearchResult>(source, "search", ["   "]);
      expect(result.items).toEqual([]);
      expect(result.hasMore).toBe(false);
      expect(requestsTo(host, "/x/web-interface/wbi/search/type").length).toBe(
        0,
      );
    } finally {
      host.restore();
    }
  });

  test("搜索被风控时返回限流错误", async () => {
    const host = createHost({
      "/x/web-interface/wbi/search/type": {
        json: { code: 0, data: { v_voucher: "v" } },
      },
    });
    try {
      const error = await captureError(() =>
        host.call(source, "search", ["原神"]),
      );
      expect(error.code).toBe("RATE_LIMITED");
    } finally {
      host.restore();
    }
  });
});

describe("详情", () => {
  test("稿件详情包含分 P 剧集、合集与 UP 主入口", async () => {
    const host = createHost();
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "BV1xx411c7mD",
      ]);
      expect(detail.id).toBe("BV1xx411c7mD");
      expect(detail.title).toBe("多 P 视频");
      expect(detail.status).toBe("UP主");
      expect(detail.tags).toEqual(["游戏"]);
      expect(detail.episodes?.map((episode) => episode.id)).toEqual([
        "BV1xx411c7mD:9001",
        "BV1xx411c7mD:9002",
      ]);
      expect(detail.episodes?.[1].title).toBe("第二 P");
      expect(detail.episodes?.[1].index).toBe(2);
      expect(detail.episodes?.[0].durationMs).toBe(300_000);
      expect(detail.episodes?.[0].extras).toEqual({
        bvid: "BV1xx411c7mD",
        cid: "9001",
        aid: "170001",
        duration: "300",
      });
      expect(detail.episodes?.[0].danmaku).toEqual({
        type: "custom",
        static: true,
      });

      expect(detail.description).toContain("游戏 | UP主");
      expect(detail.description).toContain("2023-11-15 06:13:20");
      expect(detail.description).toContain("播放 1000 · 弹幕 10");
      expect(detail.description).toContain("示例简介");

      expect(detail.rows?.map((row) => row.title)).toEqual([
        "某合集 · 正片",
        "UP 主",
      ]);
      expect(detail.rows?.[1].items[0].id).toBe("up:1234");
    } finally {
      host.restore();
    }
  });

  test("无效作品 ID 返回未找到", async () => {
    const host = createHost();
    try {
      const error = await captureError(() =>
        host.call(source, "getDetail", ["unknown"]),
      );
      expect(error.code).toBe("NOT_FOUND");
    } finally {
      host.restore();
    }
  });

  test("直播间详情按清晰度合并镜像地址", async () => {
    const host = createHost({}, { secrets: LOGGED_IN_SECRETS });
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "live:778",
      ]);
      expect(detail.id).toBe("live:778");
      expect(detail.title).toBe("直播房间标题");
      expect(detail.status).toBe("直播中");
      expect(detail.disableProgress).toBe(true);
      // 同一 qn 的两个 CDN 地址合成一条线路，标题不带编码信息。
      expect(detail.episodes?.map((episode) => episode.title)).toEqual([
        "原画 1920x1080",
        "高清 1280x720",
      ]);
      expect(detail.episodes?.[0].extras).toEqual({
        roomId: "778",
        url: "https://cdn.example.com/live/1080.m3u8",
        kind: "hls",
        backups: "https://cdn2.example.com/live/1080.m3u8",
      });
      // 只有一条地址的清晰度没有备份。
      expect(detail.episodes?.[1].extras).toEqual({
        roomId: "778",
        url: "https://cdn.example.com/live/720.m3u8",
        kind: "hls",
      });
      // 直播剧集走实时弹幕流，不加载静态弹幕。
      expect(detail.episodes?.[0].danmaku).toEqual({
        type: "custom",
        stream: true,
      });
      expect(detail.rows?.[0].items[0].id).toBe("up:4321");
      expect(detail.description).toContain("🔥 1234");
    } finally {
      host.restore();
    }
  });

  test("直播清单按 qn 合并镜像并展开相对地址", async () => {
    const host = createMockHost();
    try {
      const master = [
        "#EXTM3U",
        '#EXT-X-STREAM-INF:BANDWIDTH=4000000,CODECS="avc1.640032,mp4a.40.2",RESOLUTION=1920x1080,BILI-QN=10000,BILI-ORDER=0,BILI-DISPLAY="原画"',
        "1080/index.m3u8",
        '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,BILI-QN=10000,BILI-ORDER=0,BILI-DISPLAY="原画"',
        "//cdn2.example.com/live/1080.m3u8",
        '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,BILI-QN=250,BILI-ORDER=1,BILI-DISPLAY="高清"',
        "?cdn=mirror",
      ].join("\n");
      const qualities = await parseMasterPlaylist(
        master,
        "https://cdn.example.com/live/abc/master.m3u8",
      );
      expect(qualities.map((item) => item.name)).toEqual(["原画", "高清"]);
      expect(qualities[0]?.url).toBe(
        "https://cdn.example.com/live/abc/1080/index.m3u8",
      );
      expect(qualities[0]?.backups).toEqual([
        "https://cdn2.example.com/live/1080.m3u8",
      ]);
      // 仅查询串的 URI 相对清单本身解析。
      expect(qualities[1]?.url).toBe(
        "https://cdn.example.com/live/abc/master.m3u8?cdn=mirror",
      );
    } finally {
      host.restore();
    }
  });

  test("非 master 清单和无效地址不产生清晰度", async () => {
    const host = createMockHost();
    try {
      const media = await parseMasterPlaylist(
        "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST",
        "https://cdn.example.com/live/master.m3u8",
      );
      expect(media).toEqual([]);

      const invalid = await parseMasterPlaylist(
        [
          "#EXTM3U",
          "#EXT-X-STREAM-INF:BILI-QN=1",
          "ftp://cdn.example.com/live/x.m3u8",
        ].join("\n"),
        "https://cdn.example.com/live/master.m3u8",
      );
      expect(invalid).toEqual([]);
    } finally {
      host.restore();
    }
  });

  test("直播清单重定向后用最终地址展开相对路径", async () => {
    const host = createHost({
      "/xlive/play-gateway/master/url": {
        text: [
          "#EXTM3U",
          '#EXT-X-STREAM-INF:BILI-QN=10000,BILI-ORDER=0,BILI-DISPLAY="原画"',
          "hd.m3u8",
        ].join("\n"),
        finalUrl: "https://cdn.example.com/real/path/master.m3u8",
      },
    });
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "live:778",
      ]);
      const extras = detail.episodes?.[0].extras as Record<string, unknown>;
      expect(extras?.url).toBe("https://cdn.example.com/real/path/hd.m3u8");
    } finally {
      host.restore();
    }
  });

  test("master 不是多码率清单时回退直连 flv", async () => {
    const host = createHost({
      "/xlive/play-gateway/master/url": {
        text: "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST",
      },
      "/room/v1/Room/playUrl": {
        json: {
          code: 0,
          data: {
            durl: [{ url: "https://cdn.example.com/live/fallback.flv" }],
          },
        },
      },
    });
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "live:778",
      ]);
      expect(detail.episodes?.[0].title).toBe("原画");
      const extras = detail.episodes?.[0].extras as Record<string, unknown>;
      expect(extras?.url).toBe("https://cdn.example.com/live/fallback.flv");
      expect(extras?.kind).toBe("flv");
    } finally {
      host.restore();
    }
  });

  test("大整数 ID 按字符串保留，页码等安全整数仍是数字", async () => {
    const host = createHost({
      "/x/web-interface/wbi/view": {
        text: '{"code":0,"data":{"bvid":"BV1xx411c7mD","aid":9007199254740993,"cid":9001,"title":"大整数稿件","owner":{"mid":1234,"name":"UP"},"pages":[{"cid":9001,"page":1,"part":"正片","duration":600}]}}',
      },
    });
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "BV1xx411c7mD",
      ]);
      const episode = detail.episodes?.[0];
      // 超过 2^53 的 aid 不能被 Number 还原成 9007199254740992。
      expect(episode?.extras?.aid).toBe("9007199254740993");
      expect(episode?.index).toBe(1);
      expect(episode?.title).toBe("正片");
    } finally {
      host.restore();
    }
  });

  test("响应不是 JSON 时返回解析错误", async () => {
    const host = createHost({
      "/x/web-interface/wbi/view": { text: "<html>blocked</html>" },
    });
    try {
      const error = await captureError(() =>
        host.call(source, "getDetail", ["BV1xx411c7mD"]),
      );
      expect(error.code).toBe("PARSE");
    } finally {
      host.restore();
    }
  });

  test("HTTP 状态归类为对应错误", async () => {
    const cases = [
      [401, "AUTH_REQUIRED"],
      [403, "PERMISSION_DENIED"],
      [404, "NOT_FOUND"],
      [412, "RATE_LIMITED"],
      [429, "RATE_LIMITED"],
    ] as const;
    for (const [status, code] of cases) {
      const host = createHost({
        "/x/web-interface/wbi/view": { status, text: "{}" },
      });
      try {
        const error = await captureError(() =>
          host.call(source, "getDetail", ["BV1xx411c7mD"]),
        );
        expect(error.code, `status=${status}`).toBe(code);
      } finally {
        host.restore();
      }
    }
  });

  test("UP 主主页按页展示投稿并给出更多入口", async () => {
    const host = createHost();
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "up:1234",
      ]);
      expect(detail.id).toBe("up:1234");
      expect(detail.title).toBe("UP主");
      expect(detail.status).toBe("共 500 个投稿");
      expect(detail.rows?.map((row) => row.title)).toEqual([
        "投稿视频 · 第 1 页",
        "投稿视频 · 第 2 页",
        "投稿视频 · 第 3 页",
        "继续浏览",
      ]);
      expect(detail.rows?.[0].items[0].id).toBe("BV1ee411c701");
      expect(detail.rows?.[3].items[0].id).toBe("up:1234:2");

      // space 接口需要带风控指纹字段与 WBI 签名。
      const spaceCalls = requestsTo(host, "/x/space/wbi/arc/search");
      expect(spaceCalls.length).toBe(3);
      const params = new URL(spaceCalls[0].url).searchParams;
      expect(params.get("dm_img_str")).toBeTruthy();
      expect(params.get("w_rid")).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      host.restore();
    }
  });

  test("稿件被限制时映射为权限错误", async () => {
    const host = createHost({
      "/x/web-interface/wbi/view": { json: { code: -403, message: "denied" } },
    });
    try {
      const error = await captureError(() =>
        host.call(source, "getDetail", ["BV1xx411c7mD"]),
      );
      expect(error.code).toBe("PERMISSION_DENIED");
    } finally {
      host.restore();
    }
  });
});

describe("DASH 分轨选择", () => {
  const tracks = videoTracksOf([
    { id: 80, baseUrl: "https://cdn.example.com/1080-av1.m4s", codecid: 13 },
    { id: 64, baseUrl: "https://cdn.example.com/720-hevc.m4s", codecid: 12 },
    { id: 64, baseUrl: "https://cdn.example.com/720-avc.m4s", codecid: 7 },
    { id: 32, baseUrl: "https://cdn.example.com/480.m4s", codecid: 7 },
  ]);

  test("解析分轨时丢弃非法地址，兼容 snake_case 字段", () => {
    expect(tracks.map((track) => track.quality)).toEqual([80, 64, 64, 32]);
    expect(
      videoTracksOf([
        { id: 64, baseUrl: "not-a-url" },
        { id: 0, baseUrl: "https://cdn.example.com/zero.m4s" },
        { id: 32, base_url: "https://cdn.example.com/snake.m4s" },
      ]).map((track) => track.url),
    ).toEqual(["https://cdn.example.com/snake.m4s"]);
  });

  test("按清晰度择优，同档按编码偏好挑选", () => {
    // 默认偏好 HEVC：720P 档里同时有 HEVC 与 AVC。
    expect(pickVideoTrack(tracks, 64)?.url).toBe(
      "https://cdn.example.com/720-hevc.m4s",
    );
    expect(pickVideoTrack(tracks, 64, "avc")?.url).toBe(
      "https://cdn.example.com/720-avc.m4s",
    );
    // 该档没有 AV1 时自动退回 AVC（兼容优先的兜底顺序）。
    expect(pickVideoTrack(tracks, 64, "av1")?.url).toBe(
      "https://cdn.example.com/720-avc.m4s",
    );
    // 请求高于全部可选值时取最高档，低于全部时取最低档。
    expect(pickVideoTrack(tracks, 120)?.quality).toBe(80);
    expect(pickVideoTrack(tracks, 16)?.quality).toBe(32);
    expect(pickVideoTrack([], 64)).toBeUndefined();
  });

  test("codecid 缺失时按 codecs 前缀识别编码", () => {
    const fallback = videoTracksOf([
      {
        id: 64,
        baseUrl: "https://cdn.example.com/a.m4s",
        codecs: "avc1.64001f",
      },
      {
        id: 64,
        baseUrl: "https://cdn.example.com/b.m4s",
        codecs: "hev1.1.6.L120.90",
      },
    ]);
    expect(pickVideoTrack(fallback, 64, "hevc")?.url).toBe(
      "https://cdn.example.com/b.m4s",
    );
    expect(pickVideoTrack(fallback, 64, "avc")?.url).toBe(
      "https://cdn.example.com/a.m4s",
    );

    // 杜比视界（dvh1）按 HEVC 系处理。
    const dolby = videoTracksOf([
      {
        id: 126,
        baseUrl: "https://cdn.example.com/dv.m4s",
        codecs: "dvh1.05.07",
      },
      {
        id: 126,
        baseUrl: "https://cdn.example.com/av1.m4s",
        codecs: "av01.0.08M.08",
      },
    ]);
    expect(pickVideoTrack(dolby, 126, "hevc")?.url).toBe(
      "https://cdn.example.com/dv.m4s",
    );
  });

  test("音频优先普通 AAC 的最高码率，其次杜比、FLAC", () => {
    expect(
      pickAudioTrack({
        audio: [
          {
            id: 30216,
            baseUrl: "https://cdn.example.com/a64.m4s",
            bandwidth: 64_000,
          },
          {
            id: 30280,
            baseUrl: "https://cdn.example.com/a192.m4s",
            bandwidth: 192_000,
          },
        ],
        dolby: {
          audio: [
            {
              baseUrl: "https://cdn.example.com/dolby.m4s",
              bandwidth: 448_000,
            },
          ],
        },
      })?.url,
    ).toBe("https://cdn.example.com/a192.m4s");

    expect(
      pickAudioTrack({
        audio: [],
        dolby: {
          audio: [
            {
              baseUrl: "https://cdn.example.com/dolby.m4s",
              bandwidth: 448_000,
            },
          ],
        },
      })?.url,
    ).toBe("https://cdn.example.com/dolby.m4s");

    expect(
      pickAudioTrack({
        flac: { audio: { baseUrl: "https://cdn.example.com/flac.m4s" } },
      })?.url,
    ).toBe("https://cdn.example.com/flac.m4s");

    expect(pickAudioTrack({})).toBeUndefined();
  });

  test("清晰度名称优先取接口说明，缺失时回退内置表", () => {
    expect(
      qualityLabel(80, [{ quality: 80, new_description: "1080P 高清" }]),
    ).toBe("1080P 高清");
    // 接口没给说明时用内置表，措辞与站点一致。
    expect(qualityLabel(64)).toBe("720P 准高清");
    expect(qualityLabel(126)).toBe("杜比视界");
    expect(qualityLabel(999)).toBe("清晰度 999");
  });
});

describe("详情动作", () => {
  function detailAction(
    host: MockHost,
    actionId: string,
    mediaId = "BV1xx411c7mD",
  ): Promise<PageResult> {
    return host.call<PageResult>(source, "onPageEvent", [
      "detail",
      { actionId, values: {}, state: { mediaId } },
    ]);
  }

  function bodyOf(request: MockRequest | undefined): URLSearchParams {
    if (!request) throw new Error("没有发出动作请求");
    return new URLSearchParams(String(request.body ?? ""));
  }

  test("稿件详情提供稍后再看、点赞与投币动作", async () => {
    const host = createHost();
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "BV1xx411c7mD",
      ]);
      expect(detail.actions?.map((action) => action.id)).toEqual([
        "video-watch-later",
        "video-like",
        "video-coin",
      ]);
      expect(detail.actions?.map((action) => action.label)).toEqual([
        "加入稍后再看",
        "点赞",
        "投币 +2",
      ]);

      // 直播间与 UP 主主页没有稿件写操作。
      const live = await host.call<MediaDetail>(source, "getDetail", [
        "live:778",
      ]);
      expect(live.actions).toBeUndefined();
    } finally {
      host.restore();
    }
  });

  test("加入稍后再看提交 aid 与 csrf", async () => {
    const host = createHost({}, { secrets: LOGGED_IN_SECRETS });
    try {
      const result = await detailAction(host, "video-watch-later");
      expect(result).toEqual({ type: "toast", message: "已加入稍后再看" });

      const call = requestsTo(host, "/x/v2/history/toview/add")[0];
      expect(call.method).toBe("POST");
      expect(call.headers.Referer).toBe(
        "https://www.bilibili.com/video/BV1xx411c7mD/",
      );
      const body = bodyOf(call);
      expect(body.get("aid")).toBe("170001");
      expect(body.get("csrf")).toBe("csrf-value");
    } finally {
      host.restore();
    }
  });

  test("点赞与投币带上正确参数", async () => {
    const host = createHost({}, { secrets: LOGGED_IN_SECRETS });
    try {
      const like = await detailAction(host, "video-like");
      expect(like).toEqual({ type: "toast", message: "已点赞" });
      const likeBody = bodyOf(
        requestsTo(host, "/x/web-interface/archive/like")[0],
      );
      expect(likeBody.get("aid")).toBe("170001");
      expect(likeBody.get("like")).toBe("1");

      const coin = await detailAction(host, "video-coin");
      expect(coin).toEqual({ type: "toast", message: "已投 2 币并点赞" });
      const coinBody = bodyOf(requestsTo(host, "/x/web-interface/coin/add")[0]);
      expect(coinBody.get("multiply")).toBe("2");
      expect(coinBody.get("select_like")).toBe("1");
      expect(coinBody.get("cross_domain")).toBe("true");
    } finally {
      host.restore();
    }
  });

  test("未登录时动作要求扫码登录", async () => {
    const host = createHost();
    try {
      const error = await captureError(() => detailAction(host, "video-like"));
      expect(error.code).toBe("AUTH_REQUIRED");
      expect(error.pageId).toBe(ACCOUNT_PAGE_ID);
      expect(requestsTo(host, "/x/web-interface/archive/like").length).toBe(0);
    } finally {
      host.restore();
    }
  });

  test("业务失败转成 toast 提示", async () => {
    const host = createHost(
      {
        "/x/web-interface/archive/like": {
          json: { code: 65006, message: "已经点赞过了" },
        },
      },
      { secrets: LOGGED_IN_SECRETS },
    );
    try {
      const result = await detailAction(host, "video-like");
      expect(result).toEqual({ type: "toast", message: "已经点过赞了" });
    } finally {
      host.restore();
    }
  });

  test("服务端未登录时要求重新扫码", async () => {
    const host = createHost(
      {
        "/x/web-interface/coin/add": {
          json: { code: -101, message: "账号未登录" },
        },
      },
      { secrets: LOGGED_IN_SECRETS },
    );
    try {
      const error = await captureError(() => detailAction(host, "video-coin"));
      expect(error.code).toBe("AUTH_REQUIRED");
      expect(error.pageId).toBe(ACCOUNT_PAGE_ID);
    } finally {
      host.restore();
    }
  });

  test("非稿件或未知动作返回未找到", async () => {
    const host = createHost({}, { secrets: LOGGED_IN_SECRETS });
    try {
      const wrongMedia = await captureError(() =>
        detailAction(host, "video-like", "live:778"),
      );
      expect(wrongMedia.code).toBe("NOT_FOUND");

      const unknown = await captureError(() =>
        detailAction(host, "video-unknown"),
      );
      expect(unknown.code).toBe("NOT_FOUND");
    } finally {
      host.restore();
    }
  });
});

describe("取流", () => {
  async function episodeOf(host: MockHost): Promise<Episode> {
    const detail = await host.call<MediaDetail>(source, "getDetail", [
      "BV1xx411c7mD",
    ]);
    const episode = detail.episodes?.[0];
    if (!episode) throw new Error("缺少剧集");
    return episode;
  }

  test("DASH 不可用时回退单文件地址、备用线路与跳过片段", async () => {
    const host = createHost();
    try {
      const episode = await episodeOf(host);
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toBe(
        "https://upos-sz-mirrorcos.bilivideo.com/a.mp4?e=1",
      );
      expect(play.kind).toBe("mp4");
      expect(play.audio).toBeUndefined();
      expect(play.durationMs).toBe(600_000);
      expect(play.headers?.Referer).toBe(
        "https://www.bilibili.com/video/BV1xx411c7mD/",
      );
      expect(play.alternatives?.map((item) => item.url)).toEqual([
        "https://upos-sz-mirrorali.bilivideo.com/a.mp4?e=1",
      ]);

      const calls = requestsTo(host, "/x/player/wbi/playurl");
      expect(calls.length).toBe(1);
      const params = new URL(calls[0].url).searchParams;
      expect(params.get("qn")).toBe("116");
      // 4048 = 同时请求 DASH 分轨与 4K/HDR 等高清档位。
      expect(params.get("fnval")).toBe("4048");
      expect(params.get("fourk")).toBe("1");
      expect(params.get("cid")).toBe("9001");
      expect(params.get("w_rid")).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      host.restore();
    }
  });

  test("DASH 分轨返回音视频合并且按清晰度、编码择优", async () => {
    const host = createHost({
      "/x/player/wbi/playurl": { json: DASH_PLAY_URL },
    });
    try {
      const episode = await episodeOf(host);
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      // 默认 1080P 60帧（116）：取 80 档的 AVC 轨，音轨取普通 AAC 的最高码率。
      expect(play.url).toBe("https://dash.example.com/v_1080.m4s");
      expect(play.kind).toBe("mp4");
      expect(play.audio?.url).toBe("https://dash.example.com/a_192.m4s");
      expect(play.audio?.kind).toBe("mp4");
      expect(play.audio?.headers?.Referer).toBe(
        "https://www.bilibili.com/video/BV1xx411c7mD/",
      );
      expect(play.durationMs).toBe(600_000);

      // 其他清晰度都可切换，同档按默认的 HEVC 偏好挑选，并沿用同一条音轨。
      expect(play.alternatives?.map((item) => item.label)).toEqual([
        "720P 高清 (HEVC)",
        "480P 清晰 (AVC)",
      ]);
      const hd = play.alternatives?.find((item) => item.id === "quality-64");
      expect(hd?.url).toBe("https://dash.example.com/v_720_hevc.m4s");
      expect(hd?.kind).toBe("mp4");
      expect(hd?.audio?.url).toBe("https://dash.example.com/a_192.m4s");
    } finally {
      host.restore();
    }
  });

  test("所选清晰度轨道的备用线路进入可切换地址", async () => {
    const host = createHost(
      { "/x/player/wbi/playurl": { json: DASH_PLAY_URL } },
      { settings: { quality: "64", codec: "avc" } },
    );
    try {
      const episode = await episodeOf(host);
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      // 指定 AVC：720P 档的 AVC 轨，其 backupUrl 作为备用线路。
      expect(play.url).toBe("https://dash.example.com/v_720_avc.m4s");
      expect(play.alternatives?.map((item) => item.label)).toEqual([
        "1080P 高清 (AVC)",
        "480P 清晰 (AVC)",
        "备用线路 1",
      ]);
      const backup = play.alternatives?.find((item) => item.id === "backup-1");
      expect(backup?.url).toBe("https://dash-backup.example.com/v_720_avc.m4s");
      expect(backup?.audio?.url).toBe("https://dash.example.com/a_192.m4s");
    } finally {
      host.restore();
    }
  });

  test("请求清晰度高于可用档位时退到最高档", async () => {
    const host = createHost(
      { "/x/player/wbi/playurl": { json: DASH_PLAY_URL_720_MAX } },
      { settings: { quality: "80" } },
    );
    try {
      const episode = await episodeOf(host);
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toBe("https://dash.example.com/v_720_avc.m4s");
      const params = new URL(requestsTo(host, "/x/player/wbi/playurl")[0].url)
        .searchParams;
      expect(params.get("qn")).toBe("80");
    } finally {
      host.restore();
    }
  });

  test("请求清晰度低于可用档位时退到最低档", async () => {
    const host = createHost(
      { "/x/player/wbi/playurl": { json: DASH_PLAY_URL_720_MAX } },
      { settings: { quality: "16" } },
    );
    try {
      const episode = await episodeOf(host);
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toBe("https://dash.example.com/v_480.m4s");
    } finally {
      host.restore();
    }
  });

  test("DASH 缺音轨时回退带音轨的单文件地址", async () => {
    const host = createHost({
      "/x/player/wbi/playurl": {
        json: {
          code: 0,
          data: {
            format: "mp4",
            quality: 64,
            timelength: 600_000,
            dash: {
              video: [
                {
                  id: 64,
                  baseUrl: "https://dash.example.com/silent.m4s",
                  codecid: 7,
                },
              ],
            },
            durl: [
              { url: "https://upos-sz-mirrorcos.bilivideo.com/a.mp4?e=1" },
            ],
          },
        },
      },
    });
    try {
      const episode = await episodeOf(host);
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toBe(
        "https://upos-sz-mirrorcos.bilivideo.com/a.mp4?e=1",
      );
      expect(play.audio).toBeUndefined();
    } finally {
      host.restore();
    }
  });

  test("视频轨地址非法时退回单文件", async () => {
    const host = createHost({
      "/x/player/wbi/playurl": {
        json: {
          code: 0,
          data: {
            format: "mp4",
            quality: 32,
            dash: {
              video: [{ id: 32, baseUrl: "not-a-url" }],
              audio: [{ id: 30280, baseUrl: "http://dash.example.com/a.m4s" }],
            },
            durl: [{ url: "https://upos-sz-mirrorcos.bilivideo.com/b.mp4" }],
          },
        },
      },
    });
    try {
      const episode = await episodeOf(host);
      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        episode,
      ]);
      expect(play.url).toBe("https://upos-sz-mirrorcos.bilivideo.com/b.mp4");
    } finally {
      host.restore();
    }
  });

  test("既没有 DASH 也没有 durl 时返回未找到", async () => {
    const host = createHost({
      "/x/player/wbi/playurl": {
        json: { code: 0, data: { dash: { video: [] }, format: "dash" } },
      },
    });
    try {
      const episode = await episodeOf(host);
      const error = await captureError(() =>
        host.call(source, "resolvePlay", [episode]),
      );
      expect(error.code).toBe("NOT_FOUND");
    } finally {
      host.restore();
    }
  });

  test("多段媒体同样提示能力缺失", async () => {
    const host = createHost({
      "/x/player/wbi/playurl": {
        json: {
          code: 0,
          data: {
            format: "flv",
            durl: [
              { url: "https://a.example.com/1.flv" },
              { url: "https://a.example.com/2.flv" },
            ],
          },
        },
      },
    });
    try {
      const episode = await episodeOf(host);
      const error = await captureError(() =>
        host.call(source, "resolvePlay", [episode]),
      );
      expect(error.code).toBe("CAPABILITY_MISSING");
    } finally {
      host.restore();
    }
  });

  test("缺参数时返回未找到", async () => {
    const host = createHost();
    try {
      await warm(host);
      const error = await captureError(() =>
        host.call(source, "resolvePlay", [{ id: "bad", title: "bad" }]),
      );
      expect(error.code).toBe("NOT_FOUND");
    } finally {
      host.restore();
    }
  });

  test("直播取流返回主地址与同画质备用线路", async () => {
    const host = createHost();
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "live:778",
      ]);
      const [original, high] = detail.episodes ?? [];
      if (!original || !high) throw new Error("缺少直播剧集");

      const play = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        original,
      ]);
      expect(play.url).toBe("https://cdn.example.com/live/1080.m3u8");
      expect(play.kind).toBe("hls");
      expect(play.live).toBe(true);
      expect(play.headers?.Referer).toBe("https://live.bilibili.com/778");
      // 同档的另一个 CDN 地址成为备用线路。
      expect(play.alternatives?.map((item) => item.id)).toEqual(["backup-1"]);
      expect(play.alternatives?.[0].label).toBe("备用线路 1");
      expect(play.alternatives?.[0].url).toBe(
        "https://cdn2.example.com/live/1080.m3u8",
      );
      expect(play.alternatives?.[0].kind).toBe("hls");
      expect(play.alternatives?.[0].headers?.Referer).toBe(
        "https://live.bilibili.com/778",
      );

      // 只有一条地址的清晰度没有备用线路。
      const plain = await host.call<PlaybackDescriptor>(source, "resolvePlay", [
        high,
      ]);
      expect(plain.url).toBe("https://cdn.example.com/live/720.m3u8");
      expect(plain.alternatives).toBeUndefined();
    } finally {
      host.restore();
    }
  });

  test("开启历史上报后补发心跳请求", async () => {
    const host = createHost(
      {},
      {
        secrets: LOGGED_IN_SECRETS,
        settings: { reportHistory: "start", debug: "true" },
      },
    );
    try {
      const episode = await episodeOf(host);
      await host.call<PlaybackDescriptor>(source, "resolvePlay", [episode]);
      const calls = requestsTo(host, "/x/click-interface/web/heartbeat");
      expect(calls.length).toBe(1);
      expect(calls[0].method).toBe("POST");
      expect(String(calls[0].body)).toContain("csrf=csrf-value");
      expect(String(calls[0].body)).toContain("play_type=1");
      // 调试模式下记录上报结果，便于排查「看了但历史没记录」。
      await waitFor(
        () =>
          host.log.entries.some((entry) =>
            entry.message.includes("调试] 上报播放进度"),
          ),
        3000,
        "上报调试日志",
      );
    } finally {
      host.restore();
    }
  });

  test("未登录或关闭上报时不发心跳请求", async () => {
    const host = createHost();
    try {
      const episode = await episodeOf(host);
      await host.call<PlaybackDescriptor>(source, "resolvePlay", [episode]);
      expect(requestsTo(host, "/x/click-interface/web/heartbeat").length).toBe(
        0,
      );
    } finally {
      host.restore();
    }
  });
});

/* -------------------- 弹幕 protobuf 夹具 -------------------- */

/**
 * 弹幕二进制由宿主解码，测试只关心解出来的结构：
 * 分片请求的 body 用首字节记分片号，`protobuf.decode` 桩按它返回对应内容。
 */
/** 宿主解码后的 `DmSegMobileReply`，按分片号取 `elems`；99 号是字段映射用的样例。 */
const DANMAKU_SEGMENTS: Record<number, Array<Record<string, unknown>>> = {
  99: [
    {
      id: "123456",
      progress: 1500,
      mode: 1,
      fontsize: 25,
      color: 16777215,
      content: "第一条弹幕",
    },
    {
      id: "123457",
      progress: 65000,
      mode: 5,
      fontsize: 18,
      color: 16711680,
      content: "顶部弹幕",
    },
    { id: "123458", progress: 70000, mode: 4, content: "底部弹幕" },
    // 代码弹幕（8）与空白正文都不展示。
    { id: "123459", progress: 80000, mode: 8, content: "代码弹幕" },
    { id: "123460", progress: 90000, mode: 1, content: "   " },
  ],
  // 故意让后一片的弹幕时间更早，用来验证合并后按时间排序。
  1: [{ id: "1000", progress: 300_000, mode: 1, content: "第 1 片" }],
  2: [{ id: "2000", progress: 200_000, mode: 1, content: "第 2 片" }],
  3: [{ id: "3000", progress: 100_000, mode: 1, content: "第 3 片" }],
};

/* ---- 测试内的最小 protobuf 编码：把样例写真实线格式，供 protobuf.extract 使用 ---- */

function varintBytes(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return bytes;
}

function fieldTag(field: number, wire: number): number[] {
  return varintBytes(field * 8 + wire);
}

function varintField(field: number, value: number): number[] {
  return [...fieldTag(field, 0), ...varintBytes(value)];
}

function stringField(field: number, text: string): number[] {
  const bytes = [...new TextEncoder().encode(text)];
  return [...fieldTag(field, 2), ...varintBytes(bytes.length), ...bytes];
}

/** 把样例数据编成 `DmSegMobileReply` 字节。 */
function danmakuSegment(index: number): Uint8Array {
  const bytes: number[] = [];
  for (const elem of DANMAKU_SEGMENTS[index] ?? []) {
    const body: number[] = [];
    if (elem.id !== undefined) body.push(...varintField(1, Number(elem.id)));
    if (elem.progress !== undefined) {
      body.push(...varintField(2, Number(elem.progress)));
    }
    if (elem.mode !== undefined)
      body.push(...varintField(3, Number(elem.mode)));
    if (elem.fontsize !== undefined) {
      body.push(...varintField(4, Number(elem.fontsize)));
    }
    if (elem.color !== undefined) {
      body.push(...varintField(5, Number(elem.color)));
    }
    if (elem.content !== undefined) {
      body.push(...stringField(7, String(elem.content)));
    }
    bytes.push(...fieldTag(1, 2), ...varintBytes(body.length), ...body);
  }
  return Uint8Array.from(bytes);
}

describe("弹幕", () => {
  test("分片接口失败时回退 XML 弹幕", async () => {
    // BASE_ROUTES 没有 seg.so 路由，请求会 404，从而走 XML 兜底。
    const host = createHost({}, { settings: { debug: "true" } });
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "BV1xx411c7mD",
      ]);
      const episode = detail.episodes?.[0];
      if (!episode) throw new Error("缺少剧集");
      const comments = await host.call<Array<Record<string, unknown>>>(
        source,
        "getDanmaku",
        [episode],
      );
      expect(comments.length).toBe(3);
      expect(comments[0]).toMatchObject({
        id: "1",
        timeMs: 1230,
        mode: "scroll",
        color: 16777215,
        size: 25,
        text: "第一条 & 弹幕",
      });
      expect(comments[1]).toMatchObject({
        mode: "top",
        color: 16711680,
        size: 18,
      });
      expect(comments[2]).toMatchObject({ mode: "bottom", color: 255 });
      expect(requestsTo(host, "/9001.xml").length).toBe(1);
      // 调试模式下记录 XML 兜底结果。
      expect(
        host.log.entries.some((entry) =>
          entry.message.includes("调试] 弹幕 XML 兜底完成"),
        ),
      ).toBe(true);
    } finally {
      host.restore();
    }
  });

  test("宿主解码后映射弹幕并过滤不可展示的类型", async () => {
    const host = createHost();
    try {
      const comments = await parseDanmakuSegment(danmakuSegment(99));
      expect(comments.length).toBe(3);
      expect(comments[0]).toEqual({
        id: "123456",
        timeMs: 1500,
        mode: "scroll",
        color: 16777215,
        size: 25,
        text: "第一条弹幕",
      });
      expect(comments[1]).toMatchObject({
        mode: "top",
        color: 16711680,
        size: 18,
      });
      expect(comments[2]).toMatchObject({ mode: "bottom" });
      expect(comments[2]?.color).toBeUndefined();
    } finally {
      host.restore();
    }
  });

  test("普通弹幕分片零读取描述集", async () => {
    const reads: string[] = [];
    const host = createHost(
      {},
      {
        native: {
          "assets.readBytes": (args) => {
            reads.push(String(args[0]));
            return Uint8Array.of(0);
          },
        },
      },
    );
    try {
      resetDanmakuSchema();
      const comments = await parseDanmakuSegment(danmakuSegment(99));
      expect(comments.length).toBe(3);
      expect(reads).toEqual([]);
    } finally {
      host.restore();
    }
  });

  test("提取超限时用原始字节回退描述集并复用句柄", async () => {
    const loads: Uint8Array[] = [];
    const decodes: string[] = [];
    const host = createHost(
      {},
      {
        native: {
          "protobuf.load": (args) => {
            loads.push(args[0] as Uint8Array);
            return 7;
          },
          "protobuf.decode": (args) => {
            decodes.push(String(args[1]));
            return { elems: DANMAKU_SEGMENTS[99] };
          },
        },
      },
    );
    try {
      resetDanmakuSchema();
      // 165 个元素各带 100 个未知字段，共 16500 项，超过 16384 的提取预算。
      const elem = await protobuf.encodeRaw(
        Array.from({ length: 100 }, (_, index) => ({
          field: 100 + index,
          type: "varint" as const,
          value: 1,
        })),
      );
      const big = await protobuf.encodeRaw(
        Array.from({ length: 165 }, () => ({
          field: 1,
          type: "bytes" as const,
          value: elem,
        })),
      );

      const comments = await parseDanmakuSegment(big);
      expect(comments.length).toBe(3);
      expect(decodes).toEqual([
        "bilibili.community.service.dm.v1.DmSegMobileReply",
      ]);
      expect(loads.length).toBe(1);

      // 同一份字节再次解析：句柄复用，不再读描述集。
      await parseDanmakuSegment(big);
      expect(loads.length).toBe(1);
      expect(decodes.length).toBe(2);
    } finally {
      host.restore();
    }
  });

  test("超限回退时 init 不预热，首次回退才加载描述集", async () => {
    const loads: Uint8Array[] = [];
    const decodes: string[] = [];
    const host = createHost(
      {},
      {
        native: {
          "protobuf.extract": () => {
            throw new SourceError("LIMIT_EXCEEDED", "protobuf 字段预算超限");
          },
          "protobuf.load": (args) => {
            loads.push(args[0] as Uint8Array);
            return 7;
          },
          "protobuf.decode": (args) => {
            decodes.push(String(args[1]));
            return { elems: DANMAKU_SEGMENTS[99] };
          },
        },
      },
    );
    try {
      resetDanmakuSchema();
      await warm(host);
      expect(loads.length).toBe(0);
      await parseDanmakuSegment(danmakuSegment(99));
      await parseDanmakuSegment(danmakuSegment(1));
      expect(loads.length).toBe(1);
      expect(loads[0]).toEqual(Uint8Array.of(0));
      expect(decodes).toEqual([
        "bilibili.community.service.dm.v1.DmSegMobileReply",
        "bilibili.community.service.dm.v1.DmSegMobileReply",
      ]);
    } finally {
      host.restore();
    }
  });

  test("XML 弹幕解析保留实体解码与模式映射", () => {
    const comments = parseDanmakuXml(DANMAKU_XML);
    expect(comments.map((comment) => comment.mode)).toEqual([
      "scroll",
      "top",
      "bottom",
    ]);
    expect(comments[0].text).toBe("第一条 & 弹幕");
  });

  test("按分片接口加载稿件弹幕", async () => {
    const host = createHost(
      { "/x/v2/dm/web/seg.so": { body: danmakuSegment(99) } },
      { settings: { debug: "true" } },
    );
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "BV1xx411c7mD",
      ]);
      const episode = detail.episodes?.[0];
      if (!episode) throw new Error("缺少剧集");
      const comments = await host.call<Array<Record<string, unknown>>>(
        source,
        "getDanmaku",
        [episode],
      );
      expect(comments.length).toBe(3);
      expect(comments[0].text).toBe("第一条弹幕");

      const calls = requestsTo(host, "/x/v2/dm/web/seg.so");
      expect(calls.length).toBe(1);
      const params = new URL(calls[0].url).searchParams;
      expect(params.get("type")).toBe("1");
      expect(params.get("oid")).toBe("9001");
      expect(params.get("pid")).toBe("170001");
      expect(params.get("segment_index")).toBe("1");
      // 分片接口可用时不再请求旧 XML 接口。
      expect(requestsTo(host, "/9001.xml").length).toBe(0);
      // 调试模式下有分片级与整体统计。
      const messages = host.log.entries.map((entry) => entry.message);
      expect(
        messages.some((message) => message.includes("调试] 弹幕分片")),
      ).toBe(true);
      expect(
        messages.some((message) => message.includes("调试] 弹幕拉取统计")),
      ).toBe(true);
    } finally {
      host.restore();
    }
  });

  test("按时长拉取多片并合并排序", async () => {
    const host = createHost({
      "/x/v2/dm/web/seg.so": (_request, url) => {
        const index = Number(url.searchParams.get("segment_index") ?? "1");
        return { body: danmakuSegment(index) };
      },
    });
    try {
      await warm(host);
      // 900 秒 → 3 片；直接构造剧集，避免依赖详情里的时长的具体值。
      const episode: Episode = {
        id: "BV1xx411c7mD:9001",
        title: "正片",
        extras: {
          bvid: "BV1xx411c7mD",
          cid: "9001",
          aid: "170001",
          duration: "900",
        },
      };
      const comments = await host.call<Array<Record<string, unknown>>>(
        source,
        "getDanmaku",
        [episode],
      );
      expect(comments.map((comment) => comment.id)).toEqual([
        "3000",
        "2000",
        "1000",
      ]);
      expect(comments.map((comment) => comment.timeMs)).toEqual([
        100_000, 200_000, 300_000,
      ]);
      expect(requestsTo(host, "/x/v2/dm/web/seg.so").length).toBe(3);
    } finally {
      host.restore();
    }
  });

  test("直播间剧集没有弹幕 CID 时返回空列表", async () => {
    const host = createHost();
    try {
      const detail = await host.call<MediaDetail>(source, "getDetail", [
        "live:778",
      ]);
      const episode = detail.episodes?.[0];
      if (!episode) throw new Error("缺少剧集");
      const comments = await host.call<unknown[]>(source, "getDanmaku", [
        episode,
      ]);
      expect(comments).toEqual([]);
    } finally {
      host.restore();
    }
  });
});

/* -------------------- 直播弹幕 -------------------- */

function livePacket(
  op: number,
  body: string | Uint8Array,
  version = 1,
): Uint8Array {
  const payload =
    typeof body === "string" ? new TextEncoder().encode(body) : body;
  const buffer = new Uint8Array(16 + payload.length);
  const view = new DataView(buffer.buffer);
  view.setUint32(0, buffer.length);
  view.setUint16(4, 16);
  view.setUint16(6, version);
  view.setUint32(8, op);
  view.setUint32(12, 1);
  buffer.set(payload, 16);
  return buffer;
}

function readLivePacket(bytes: Uint8Array): {
  version: number;
  op: number;
  body: string;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(0);
  return {
    version: view.getUint16(6),
    op: view.getUint32(8),
    body: new TextDecoder().decode(bytes.subarray(16, length)),
  };
}

function danmuMsgJson(input: {
  text: string;
  mode?: number;
  color?: number;
  size?: number;
  /** 存在时在 info[0][13] 里放表情元数据对象。 */
  emoticon?: { unique?: string };
  /** 存在时在 info[0][15].extra 里放二次编码 JSON 的冗余标记。 */
  extra?: { dmType?: number; unique?: string };
}): string {
  const property: unknown[] = [
    0,
    input.mode ?? 1,
    input.size ?? 25,
    input.color ?? 16777215,
    1790000000,
    0,
    0,
    "",
    0,
    0,
    0,
    "",
    0,
    input.emoticon
      ? {
          emoticon_unique: input.emoticon.unique ?? "official_332",
          url: "https://i0.hdslb.com/bfs/live/emote.png",
          width: 120,
          height: 120,
          bulge_display: 0,
        }
      : "{}",
    "{}",
  ];
  if (input.extra) {
    property[15] = {
      extra: JSON.stringify({
        dm_type: input.extra.dmType ?? 0,
        emoticon_unique: input.extra.unique ?? "",
        content: input.text,
      }),
    };
  }
  return JSON.stringify({
    cmd: "DANMU_MSG:4:0:2:2:2:0",
    info: [property, input.text, [0, "观众甲", 0, 0, 0, 0, 0]],
  });
}

interface LiveSocketRecorder {
  urls: string[];
  options: Array<Record<string, unknown>>;
  sent: Uint8Array[];
  push: (event: MockWebSocketEvent) => void;
  factory: MockWebSocketFactory;
}

/** 按需喂事件的 mock 连接：事件用尽时挂起，直到测试推入新的。 */
function createLiveSocketRecorder(): LiveSocketRecorder {
  const events: MockWebSocketEvent[] = [];
  const waiters: Array<() => void> = [];
  const recorder: LiveSocketRecorder = {
    urls: [],
    options: [],
    sent: [],
    push: (event) => {
      events.push(event);
      for (const wake of waiters.splice(0)) wake();
    },
    factory: (url, options) => {
      recorder.urls.push(url);
      recorder.options.push(options as unknown as Record<string, unknown>);
      let index = 0;
      return {
        next: async () => {
          while (index >= events.length) {
            await new Promise<void>((resolve) => waiters.push(resolve));
          }
          const event = events[index];
          index += 1;
          return event as MockWebSocketEvent;
        },
        send: (data) => {
          recorder.sent.push(data as Uint8Array);
        },
        close: () => {},
      };
    },
  };
  return recorder;
}

async function waitFor(
  check: () => boolean,
  timeoutMs = 3000,
  label = "直播弹幕",
): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`等待${label}超时`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const LIVE_DANMAKU_EPISODE: Episode = {
  id: "live:545068:0",
  title: "原画",
  extras: {
    roomId: "545068",
    url: "https://cdn.example.com/live.m3u8",
    kind: "hls",
  },
};

const DANMU_INFO = {
  code: 0,
  data: {
    token: "token-abc",
    host_list: [
      {
        host: "live-comet.example.com",
        port: 2243,
        wss_port: 2245,
        ws_port: 2244,
      },
    ],
  },
};

async function startLiveStream(
  emit: (comments: LiveDanmakuComment[]) => void,
): Promise<DanmakuStreamCleanup> {
  const start = source.getDanmakuStream;
  if (!start) throw new Error("缺少 getDanmakuStream");
  const cleanup = await start.call(source, LIVE_DANMAKU_EPISODE, emit);
  return cleanup ?? (() => {});
}

describe("直播弹幕", () => {
  test("连接弹幕服务器、鉴权并推送明文与 zlib 弹幕", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    const comments: LiveDanmakuComment[] = [];
    try {
      await warm(host);
      const cleanup = await startLiveStream((list) => comments.push(...list));
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");

      expect(sockets.urls[0]).toBe("wss://live-comet.example.com:2245/sub");
      const headers = sockets.options[0]?.headers as Record<string, string>;
      expect(headers.Origin).toBe("https://live.bilibili.com");
      expect(headers.Referer).toBe("https://live.bilibili.com/545068");

      const auth = readLivePacket(sockets.sent[0]);
      expect(auth.op).toBe(7);
      expect(auth.version).toBe(1);
      const body = JSON.parse(auth.body) as Record<string, unknown>;
      expect(body).toMatchObject({
        roomid: 545068,
        protover: 2,
        platform: "web",
        type: 2,
        key: "token-abc",
        uid: 0,
        buvid: "",
      });

      sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });
      // 鉴权成功后立刻发一次心跳，不等 30 秒。
      await waitFor(() => sockets.sent.length >= 2, 3000, "首个心跳包");
      const firstHeartbeat = readLivePacket(sockets.sent[1]);
      expect(firstHeartbeat.op).toBe(2);
      expect(firstHeartbeat.body).toBe("[object Object]");
      expect(
        host.log.entries.some((entry) => entry.message.includes("鉴权完成")),
      ).toBe(true);

      sockets.push({
        type: "message",
        data: livePacket(5, danmuMsgJson({ text: "你好" })),
      });
      // 压缩包内可以拼接多条报文，插件需要递归切分。
      const inner = new Uint8Array([
        ...livePacket(5, danmuMsgJson({ text: "压缩弹幕", mode: 5 })),
        ...livePacket(
          5,
          danmuMsgJson({ text: "底部弹幕", mode: 4, color: 255 }),
        ),
      ]);
      const compressed = await compression.compress("zlib", inner);
      sockets.push({ type: "message", data: livePacket(5, compressed, 2) });

      await waitFor(() => comments.length >= 3, 3000, "直播弹幕");
      expect(comments.map((comment) => comment.text)).toEqual([
        "你好",
        "压缩弹幕",
        "底部弹幕",
      ]);
      expect(comments[0]).toMatchObject({
        mode: "scroll",
        color: 16777215,
        size: 25,
      });
      expect(comments[1]).toMatchObject({ mode: "top" });
      expect(comments[2]).toMatchObject({ mode: "bottom", color: 255 });
      // 首批弹幕到达时记录条数，便于排查「订阅到了但没画出来」。
      expect(
        host.log.entries.some((entry) => entry.message.includes("首批到达")),
      ).toBe(true);
      // 未开调试时不应输出调试日志。
      expect(
        host.log.entries.every((entry) => !entry.message.includes("[调试]")),
      ).toBe(true);

      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("调试模式打印协议包与弹幕原文", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory, settings: { debug: "true" } },
    );
    try {
      await warm(host);
      const cleanup = await startLiveStream(() => {});
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");

      sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });
      sockets.push({
        type: "message",
        data: livePacket(5, danmuMsgJson({ text: "调试弹幕" })),
      });
      // 未映射的命令带上 sub-type，方便判断是否值得支持。
      sockets.push({
        type: "message",
        data: livePacket(
          5,
          JSON.stringify({
            cmd: "INTERACT_WORD_V2",
            data: { msg_type: 1, uname: "路人" },
          }),
        ),
      });

      await waitFor(
        () =>
          host.log.entries.some((entry) =>
            entry.message.includes("调试] 直播弹幕：调试弹幕"),
          ),
        3000,
        "弹幕原文日志",
      );
      const messages = host.log.entries.map((entry) => entry.message);
      expect(
        messages.some((message) => message.includes("调试] 直播弹幕收到报文")),
      ).toBe(true);
      expect(
        messages.some((message) => message.includes("调试] 直播弹幕鉴权回包")),
      ).toBe(true);
      expect(
        messages.some((message) =>
          message.includes("调试] 直播弹幕心跳已发送"),
        ),
      ).toBe(true);
      expect(
        messages.some((message) => message.includes("调试] 直播弹幕推送批次")),
      ).toBe(true);
      expect(
        messages.some((message) =>
          message.includes("调试] 直播弹幕未转换的命令"),
        ),
      ).toBe(true);

      const detailsOf = (label: string) =>
        host.log.entries
          .filter((entry) => entry.message.includes(`调试] ${label}`))
          .map(
            (entry) =>
              JSON.parse(
                entry.message.slice(entry.message.indexOf("{")),
              ) as Record<string, unknown>,
          );
      const received = detailsOf("直播弹幕收到报文");
      const pushed = detailsOf("直播弹幕推送批次");
      expect(received.length).toBeGreaterThan(0);
      expect(pushed.length).toBeGreaterThan(0);
      for (const entry of received) {
        expect(typeof entry.receivedAt).toBe("number");
        expect(entry.receivedAt as number).toBeGreaterThan(0);
      }
      const receivedTimes = new Set(received.map((entry) => entry.receivedAt));
      for (const entry of pushed) {
        // emit 日志里的收到时间必须对应某条真实收到的报文。
        expect(receivedTimes.has(entry.receivedAt)).toBe(true);
        expect(typeof entry.emittedAt).toBe("number");
        expect(typeof entry.latencyMs).toBe("number");
        expect(entry.emittedAt as number).toBeGreaterThanOrEqual(
          entry.receivedAt as number,
        );
        expect(entry.latencyMs).toBe(
          (entry.emittedAt as number) - (entry.receivedAt as number),
        );
      }
      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("每解析出一条弹幕就立即交给宿主，不等同批其它弹幕", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    const batches: LiveDanmakuComment[][] = [];
    try {
      await warm(host);
      const cleanup = await startLiveStream((list) => batches.push(list));
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");
      sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });

      const inner = new Uint8Array([
        ...livePacket(5, danmuMsgJson({ text: "直达1" })),
        ...livePacket(5, danmuMsgJson({ text: "直达2" })),
        ...livePacket(5, danmuMsgJson({ text: "直达3" })),
      ]);
      const compressed = await compression.compress("zlib", inner);
      const pushedAt = Date.now();
      sockets.push({ type: "message", data: livePacket(5, compressed, 2) });

      await waitFor(() => batches.flat().length >= 3, 3000, "直达弹幕");
      // 每条弹幕解析出来就单独 emit，不攒到整批结束；也没有额外延迟。
      expect(Date.now() - pushedAt).toBeLessThan(250);
      expect(batches.length).toBe(3);
      expect(batches.every((batch) => batch.length === 1)).toBe(true);
      expect(batches.flat().map((item) => item.text)).toEqual([
        "直达1",
        "直达2",
        "直达3",
      ]);
      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("同一包内多条命令逐条解析并立即交给宿主", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    const batches: LiveDanmakuComment[][] = [];
    try {
      await warm(host);
      const cleanup = await startLiveStream((list) => batches.push(list));
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");
      sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });

      // 同一个 op=5 包体里用控制字符分隔多条命令。
      const body = [
        danmuMsgJson({ text: "同包甲" }),
        danmuMsgJson({ text: "同包乙" }),
        danmuMsgJson({ text: "同包丙" }),
      ].join("\u0000");
      sockets.push({ type: "message", data: livePacket(5, body) });

      await waitFor(() => batches.flat().length >= 3, 3000, "同包弹幕");
      expect(batches.length).toBe(3);
      expect(batches.flat().map((item) => item.text)).toEqual([
        "同包甲",
        "同包乙",
        "同包丙",
      ]);
      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("表情弹幕的表情名补上方括号，普通弹幕保持原文", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    const comments: LiveDanmakuComment[] = [];
    try {
      await warm(host);
      const cleanup = await startLiveStream((list) => comments.push(...list));
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");
      sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });

      const cases: Array<[string, string]> = [
        // info[0][13] 带 emoticon_unique 的普通表情弹幕。
        [danmuMsgJson({ text: "冲鸭", emoticon: {} }), "[冲鸭]"],
        // 只在 info[0][15].extra 里带冗余标记的新版本。
        [
          danmuMsgJson({
            text: "打call",
            extra: { dmType: 1, unique: "official_348" },
          }),
          "[打call]",
        ],
        [danmuMsgJson({ text: "普通弹幕" }), "普通弹幕"],
        // 老式小表情的正文本来就有中括号，不重复加。
        [danmuMsgJson({ text: "[委屈]" }), "[委屈]"],
        [
          danmuMsgJson({ text: "空表情标识", emoticon: { unique: "" } }),
          "空表情标识",
        ],
        [
          danmuMsgJson({
            text: "dm_type 不对",
            extra: { dmType: 0, unique: "official_999" },
          }),
          "dm_type 不对",
        ],
        [
          danmuMsgJson({ text: "缺表情标识", extra: { dmType: 1 } }),
          "缺表情标识",
        ],
        [
          danmuMsgJson({
            text: "[已带括号]",
            extra: { dmType: 1, unique: "official_1" },
          }),
          "[已带括号]",
        ],
      ];
      const inner = new Uint8Array(
        cases.flatMap(([message]) => [...livePacket(5, message)]),
      );
      const compressed = await compression.compress("zlib", inner);
      sockets.push({ type: "message", data: livePacket(5, compressed, 2) });

      await waitFor(() => comments.length >= cases.length, 3000, "表情弹幕");
      expect(comments.map((comment) => comment.text)).toEqual(
        cases.map(([, expected]) => expected),
      );
      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("分包器把任意字节切分还原成同样的报文", async () => {
    const host = createMockHost();
    try {
      const first = livePacket(5, danmuMsgJson({ text: "半包一" }));
      const second = livePacket(8, '{"code":0}');
      // 放在更大缓冲区的中间，用带偏移的视图覆盖 byteOffset。
      const padded = new Uint8Array(first.length + second.length + 8);
      padded.set(new Uint8Array([...first, ...second]), 5);
      const stream = padded.subarray(5, padded.length - 3);

      const whole = await createLivePacketPump("test").push(stream);
      expect(whole.map((packet) => packet.op)).toEqual([5, 8]);
      const firstBody = new TextDecoder().decode(whole[0]?.body);
      expect(firstBody).toBe(danmuMsgJson({ text: "半包一" }));
      expect(new TextDecoder().decode(whole[1]?.body)).toBe('{"code":0}');

      // 从 0 到总长度逐字节切开，两次 push 的结果应与整包一致。
      for (let cut = 0; cut <= stream.length; cut += 1) {
        const pump = createLivePacketPump("test");
        const left = await pump.push(stream.subarray(0, cut));
        const right = await pump.push(stream.subarray(cut));
        const merged = [...left, ...right];
        expect(
          merged.map((packet) => packet.op),
          `cut=${cut}`,
        ).toEqual([5, 8]);
        expect(new TextDecoder().decode(merged[0]?.body), `cut=${cut}`).toBe(
          firstBody,
        );
        expect(new TextDecoder().decode(merged[1]?.body), `cut=${cut}`).toBe(
          '{"code":0}',
        );
      }
    } finally {
      host.restore();
    }
  });

  test("压缩块跨消息切分后仍能解压出两条报文", async () => {
    const host = createMockHost();
    try {
      const inner = new Uint8Array([
        ...livePacket(5, danmuMsgJson({ text: "压缩一" })),
        ...livePacket(5, danmuMsgJson({ text: "压缩二" })),
      ]);
      const compressed = await compression.compress("zlib", inner);
      const packed = livePacket(5, compressed, 2);
      const expected = [
        danmuMsgJson({ text: "压缩一" }),
        danmuMsgJson({ text: "压缩二" }),
      ];

      for (let cut = 0; cut <= packed.length; cut += 1) {
        const pump = createLivePacketPump("test");
        const left = await pump.push(packed.subarray(0, cut));
        const right = await pump.push(packed.subarray(cut));
        const merged = [...left, ...right];
        expect(
          merged.map((packet) => packet.op),
          `cut=${cut}`,
        ).toEqual([5, 5]);
        expect(
          merged.map((packet) => new TextDecoder().decode(packet.body)),
          `cut=${cut}`,
        ).toEqual(expected);
      }
    } finally {
      host.restore();
    }
  });

  test("非法包长丢弃残留并报解析错误", async () => {
    const host = createMockHost();
    try {
      const pump = createLivePacketPump("test");
      // 长度字段为 8，小于固定包头 16 字节。
      const bad = Uint8Array.of(
        0,
        0,
        0,
        8,
        0,
        16,
        0,
        1,
        0,
        0,
        0,
        5,
        0,
        0,
        0,
        1,
      );
      await expect(pump.push(bad)).rejects.toMatchObject({ code: "PARSE" });
      // 失败后残留已清空，下一段完整报文仍可正常解析。
      const packets = await pump.push(livePacket(8, '{"code":0}'));
      expect(packets.map((packet) => packet.op)).toEqual([8]);
    } finally {
      host.restore();
    }
  });

  test("WebSocket 半包跨消息续接后按顺序交付", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    const comments: LiveDanmakuComment[] = [];
    try {
      await warm(host);
      const cleanup = await startLiveStream((list) => comments.push(...list));
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");
      sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });

      const stream = new Uint8Array([
        ...livePacket(5, danmuMsgJson({ text: "半包一" })),
        ...livePacket(5, danmuMsgJson({ text: "半包二" })),
      ]);
      // 每 7 字节一段，覆盖半个长度字段、半个包头和正文中途。
      for (let offset = 0; offset < stream.length; offset += 7) {
        sockets.push({
          type: "message",
          data: stream.subarray(offset, Math.min(offset + 7, stream.length)),
        });
      }

      await waitFor(() => comments.length >= 2, 3000, "半包弹幕");
      expect(comments.map((comment) => comment.text)).toEqual([
        "半包一",
        "半包二",
      ]);
      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("调试开关只影响调试日志，不影响弹幕与心跳", async () => {
    async function run(debug: boolean) {
      const sockets = createLiveSocketRecorder();
      const host = createHost(
        { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
        {
          websocket: sockets.factory,
          ...(debug ? { settings: { debug: "true" } } : {}),
        },
      );
      const batches: LiveDanmakuComment[][] = [];
      try {
        await warm(host);
        const cleanup = await startLiveStream((list) => batches.push(list));
        await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");
        sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });
        await waitFor(() => sockets.sent.length >= 2, 3000, "首个心跳包");
        sockets.push({
          type: "message",
          data: livePacket(5, danmuMsgJson({ text: "开关弹幕" })),
        });
        await waitFor(() => batches.flat().length >= 1, 3000, "开关弹幕");
        await cleanup();
        return {
          texts: batches.flat().map((comment) => comment.text),
          ops: sockets.sent.map((packet) => readLivePacket(packet).op),
          debugLogs: host.log.entries.some((entry) =>
            entry.message.includes("[调试]"),
          ),
        };
      } finally {
        host.restore();
      }
    }

    debugStats.packetDetails = 0;
    const off = await run(false);
    // 关闭时只执行一次报文处理，但没有构造调试详情。
    expect(debugStats.packetDetails).toBe(0);
    expect(off.debugLogs).toBe(false);

    debugStats.packetDetails = 0;
    const on = await run(true);
    expect(debugStats.packetDetails).toBeGreaterThan(0);
    expect(on.debugLogs).toBe(true);

    expect(off.texts).toEqual(on.texts);
    expect(off.ops).toEqual(on.ops);
  });

  test("超级留言、合并弹幕与直播状态都转为宿主弹幕", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    const comments: LiveDanmakuComment[] = [];
    try {
      await warm(host);
      const cleanup = await startLiveStream((list) => comments.push(...list));
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");

      const batch = [
        JSON.stringify({
          cmd: "SUPER_CHAT_MESSAGE",
          data: {
            id: "sc-1",
            price: 30,
            message: "老板大气",
            message_font_color: "#FF0000",
          },
        }),
        JSON.stringify({
          cmd: "LIVE_OPEN_PLATFORM_SUPER_CHAT",
          data: {
            msg_id: "sc-2",
            rmb: 100,
            message: "上舰",
            message_font_color: "0x00FF00",
          },
        }),
        JSON.stringify({
          cmd: "DM_INTERACTION",
          data: {
            type: 102,
            data: JSON.stringify({
              combo: [{ id: "c1", cnt: 3, content: "666" }],
            }),
          },
        }),
        JSON.stringify({ cmd: "WARNING", msg: "注意文明用语" }),
        JSON.stringify({ cmd: "CUT_OFF", msg: "直播已切断" }),
        JSON.stringify({ cmd: "INTERACT_WORD_V2", data: { uname: "路人" } }),
      ].join("\n");
      sockets.push({ type: "message", data: livePacket(5, batch) });

      await waitFor(() => comments.length >= 7, 3000, "直播弹幕");
      expect(comments.map((comment) => comment.text)).toEqual([
        "[SC-¥30] 老板大气",
        "[SC-¥100] 上舰",
        "666",
        "666",
        "666",
        "[直播警告] 注意文明用语",
        "[直播切断] 直播已切断",
      ]);
      expect(comments[0]).toMatchObject({ mode: "bottom", color: 0xff0000 });
      expect(comments[1]).toMatchObject({ mode: "bottom", color: 0x00ff00 });
      expect(comments[2]).toMatchObject({ mode: "scroll" });

      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("鉴权包发送失败会关闭连接并进入重连", async () => {
    const sockets = createLiveSocketRecorder();
    const failingFactory: MockWebSocketFactory = (url, options) => ({
      ...sockets.factory(url, options),
      send: () => {
        throw new Error("send failed");
      },
    });
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: failingFactory },
    );
    try {
      await warm(host);
      const cleanup = await startLiveStream(() => {});
      await waitFor(
        () =>
          host.log.entries.some((entry) => entry.message.includes("连接失败")),
        3000,
        "连接失败日志",
      );
      await waitFor(
        () =>
          host.log.entries.some((entry) => entry.message.includes("准备重连")),
        3000,
        "重连日志",
      );
      await cleanup();
      await new Promise((resolve) => setTimeout(resolve, 100));
      // 只尝试过一次连接，重连由定时器驱动。
      expect(sockets.urls.length).toBe(1);
    } finally {
      host.restore();
    }
  });

  test("鉴权被拒绝时不发心跳并进入重连", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    const comments: LiveDanmakuComment[] = [];
    try {
      await warm(host);
      const cleanup = await startLiveStream((list) => comments.push(...list));
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");

      sockets.push({ type: "message", data: livePacket(8, '{"code":-101}') });
      await waitFor(
        () =>
          host.log.entries.some((entry) =>
            entry.message.includes("鉴权被拒绝"),
          ),
        3000,
        "鉴权拒绝日志",
      );
      await waitFor(
        () =>
          host.log.entries.some((entry) => entry.message.includes("准备重连")),
        3000,
        "重连日志",
      );

      // 只有鉴权包，没有心跳，也没有弹幕交给宿主。
      expect(sockets.sent.length).toBe(1);
      expect(comments.length).toBe(0);
      expect(
        host.log.entries.some((entry) => entry.message.includes("鉴权完成")),
      ).toBe(false);

      await cleanup();
    } finally {
      host.restore();
    }
  });

  test("连接断开后进入重连，清理后不再重连", async () => {
    const sockets = createLiveSocketRecorder();
    const host = createHost(
      { "/xlive/web-room/v1/index/getDanmuInfo": { json: DANMU_INFO } },
      { websocket: sockets.factory },
    );
    try {
      await warm(host);
      const cleanup = await startLiveStream(() => {});
      await waitFor(() => sockets.sent.length > 0, 3000, "弹幕鉴权包");

      sockets.push({ type: "message", data: livePacket(8, '{"code":0}') });
      sockets.push({ type: "close", code: 1006, reason: "abnormal" });
      await waitFor(
        () =>
          host.log.entries.some((entry) => entry.message.includes("准备重连")),
        3000,
        "重连日志",
      );

      await cleanup();
      // 清理函数会取消重连定时器，之后不会新建连接。
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sockets.urls.length).toBe(1);
    } finally {
      host.restore();
    }
  });
});

describe("自定义列表页", () => {
  function pageOf(host: MockHost, pageId: string): Promise<PageSpec> {
    return host.call<PageSpec>(source, "getPage", [pageId, {}]);
  }

  function pageEvent(
    host: MockHost,
    pageId: string,
    actionId: string,
  ): Promise<PageResult> {
    return host.call<PageResult>(source, "onPageEvent", [
      pageId,
      { actionId, values: {}, state: {} },
    ]);
  }

  function mediaIds(page: PageSpec | undefined): string[] {
    const block = page?.blocks?.find((item) => item.type === "media");
    return block?.type === "media" ? block.items.map((item) => item.id) : [];
  }

  test("热门页首屏展示媒体区块并可继续加载", async () => {
    const host = createHost({
      "/x/web-interface/popular": (_request, url) => {
        const page = Number(url.searchParams.get("pn") ?? "1");
        return {
          json:
            page === 1
              ? { code: 0, data: { no_more: false, list: POPULAR.data.list } }
              : {
                  code: 0,
                  data: {
                    no_more: true,
                    list: [
                      {
                        bvid: "BV1xx411c7mH",
                        title: "热门 3",
                        pic: "https://i0.hdslb.com/bfs/archive/g.jpg",
                        owner: { name: "UP3" },
                      },
                    ],
                  },
                },
        };
      },
    });
    try {
      const page = await pageOf(host, "popular");
      expect(page.type).toBe("screen");
      expect(page.title).toBe("热门视频");
      expect(page.description).toBe("共 2 条");
      expect(mediaIds(page)).toEqual(["BV1xx411c7mD", "BV1xx411c7mE"]);
      expect(page.actions?.map((action) => action.id)).toEqual([
        "more",
        "close",
      ]);
      expect(page.actions?.[0].label).toBe("加载更多");

      const updated = await pageEvent(host, "popular", "more");
      expect(updated.type).toBe("update");
      const next = updated.type === "update" ? updated.page : undefined;
      expect(next?.description).toBe("共 3 条");
      expect(mediaIds(next)).toEqual([
        "BV1xx411c7mD",
        "BV1xx411c7mE",
        "BV1xx411c7mH",
      ]);
      // 末页不再给「加载更多」。
      expect(next?.actions?.map((action) => action.id)).toEqual(["close"]);
      expect(
        requestsTo(host, "/x/web-interface/popular").at(-1)?.url,
      ).toContain("pn=2");

      // 没有更多时只提示，不再发请求。
      const before = requestsTo(host, "/x/web-interface/popular").length;
      expect(await pageEvent(host, "popular", "more")).toEqual({
        type: "toast",
        message: "没有更多了",
      });
      expect(requestsTo(host, "/x/web-interface/popular").length).toBe(before);
    } finally {
      host.restore();
    }
  });

  test("推荐页每轮追加新内容", async () => {
    const host = createHost({
      "/x/web-interface/wbi/index/top/feed/rcmd": (_request, url) => {
        const round = Number(url.searchParams.get("fresh_idx") ?? "1");
        return {
          json:
            round === 1
              ? RECOMMEND
              : {
                  code: 0,
                  data: {
                    item: [
                      {
                        goto: "av",
                        id: 444,
                        bvid: "BV1qq411c7mK",
                        title: "推荐 2",
                        pic: "https://i0.hdslb.com/bfs/archive/h.jpg",
                        owner: { name: "UP4" },
                      },
                    ],
                  },
                },
        };
      },
    });
    try {
      const page = await pageOf(host, "recommend");
      expect(page.title).toBe("推荐视频");
      expect(mediaIds(page)).toEqual(["BV1yy411c7mF", "live:222"]);

      const updated = await pageEvent(host, "recommend", "more");
      const next = updated.type === "update" ? updated.page : undefined;
      expect(next?.description).toBe("共 3 条");
      expect(mediaIds(next)).toEqual([
        "BV1yy411c7mF",
        "live:222",
        "BV1qq411c7mK",
      ]);
      const calls = requestsTo(
        host,
        "/x/web-interface/wbi/index/top/feed/rcmd",
      );
      expect(
        new URL(calls.at(-1)?.url ?? "").searchParams.get("fresh_idx"),
      ).toBe("2");
    } finally {
      host.restore();
    }
  });

  test("未知页面与未知动作返回未找到", async () => {
    const host = createHost();
    try {
      const unknownPage = await captureError(() => pageOf(host, "nope"));
      expect(unknownPage.code).toBe("NOT_FOUND");

      await pageOf(host, "popular");
      const unknownAction = await captureError(() =>
        pageEvent(host, "popular", "nope"),
      );
      expect(unknownAction.code).toBe("NOT_FOUND");

      // 关闭动作不依赖页面状态。
      expect(await pageEvent(host, "popular", "close")).toEqual({
        type: "close",
      });
    } finally {
      host.restore();
    }
  });
});

describe("账号页", () => {
  test("未登录展示扫码入口，扫码后轮询并保存会话", async () => {
    let pollCount = 0;
    const host = createHost({
      // 登录成功后账号页会再查一次 nav，这里固定返回已登录。
      "/x/web-interface/nav": {
        json: {
          code: 0,
          data: {
            isLogin: true,
            uname: "测试用户",
            mid: 1234,
            wbi_img: NAV.data.wbi_img,
          },
        },
      },
      "/x/passport-login/web/qrcode/poll": () => {
        pollCount += 1;
        if (pollCount === 1) {
          return {
            json: { code: 0, data: { code: 86090, message: "已扫码" } },
          };
        }
        return {
          json: { code: 0, data: { code: 0 } },
          headers: {
            "Set-Cookie": [
              "SESSDATA=session-value; Path=/; Domain=bilibili.com",
              "bili_jct=csrf-value; Path=/",
              "DedeUserID=1234; Path=/",
            ],
          },
        };
      },
    });
    try {
      const page = await host.call<PageSpec>(source, "getPage", [
        ACCOUNT_PAGE_ID,
      ]);
      expect(page.type).toBe("message");
      expect(page.status).toBe("当前未登录");
      expect(page.actions?.map((action) => action.id)).toEqual(["generate"]);

      const generated = await host.call<PageResult>(source, "onPageEvent", [
        ACCOUNT_PAGE_ID,
        { actionId: "generate", values: {}, state: {} },
      ]);
      expect(generated.type).toBe("update");
      if (generated.type !== "update") throw new Error("期望页面更新");
      expect(generated.page.type).toBe("qr");
      expect(generated.page.state?.key).toBe("abcdef");
      expect(generated.page.poll?.action).toBe("poll");
      // 宿主要能直接渲染新的 account 域名扫码地址。
      expect(generated.page.qr?.data).toBe(QR_GENERATE.data.url);

      const generateParams = new URL(
        requestsTo(host, "/x/passport-login/web/qrcode/generate")[0].url,
      ).searchParams;
      expect(generateParams.get("source")).toBe("main-fe-header");
      expect(generateParams.get("go_url")).toBe("https://www.bilibili.com/");
      expect(generateParams.get("web_location")).toBe("333.1007");
      expect(generateParams.get("x-bili-redirect")).toBe("1");
      expect(generateParams.get("x-bili-device-req-json")).toBe(
        '{"platform":"web","device":"pc","spmid":"333.1007","mobi_app":"web_cn"}',
      );

      const scanned = await host.call<PageResult>(source, "onPageEvent", [
        ACCOUNT_PAGE_ID,
        { actionId: "poll", values: {}, state: { key: "abcdef" } },
      ]);
      if (scanned.type !== "update") throw new Error("期望页面更新");
      expect(scanned.page.status).toContain("已扫码");
      const pollParams = new URL(
        requestsTo(host, "/x/passport-login/web/qrcode/poll")[0].url,
      ).searchParams;
      expect(pollParams.get("qrcode_key")).toBe("abcdef");
      expect(pollParams.get("source")).toBe("main-fe-header");

      const confirmed = await host.call<PageResult>(source, "onPageEvent", [
        ACCOUNT_PAGE_ID,
        { actionId: "poll", values: {}, state: { key: "abcdef" } },
      ]);
      expect(confirmed).toEqual({
        type: "close",
        result: { authenticated: "true" },
      });
      expect(accountSession()?.csrf).toBe("csrf-value");

      // 登录后需要账号的渠道直接可用。
      const watchLater = await host.call<ChannelContent>(source, "getChannel", [
        "watch-later",
      ]);
      expect(watchLater.items[0].id).toBe("BV1bb411c7mJ");

      const loggedPage = await host.call<PageSpec>(source, "getPage", [
        ACCOUNT_PAGE_ID,
      ]);
      expect(loggedPage.status).toBe("已登录 · 测试用户");

      const loggedOut = await host.call<PageResult>(source, "onPageEvent", [
        ACCOUNT_PAGE_ID,
        { actionId: "logout", values: {}, state: {} },
      ]);
      if (loggedOut.type !== "update") throw new Error("期望页面更新");
      expect(loggedOut.page.status).toBe("已退出登录");
      expect(accountSession()).toBeUndefined();
    } finally {
      host.restore();
    }
  });

  test("二维码过期后回到未登录页", async () => {
    const host = createHost();
    try {
      await host.call(source, "onPageEvent", [
        ACCOUNT_PAGE_ID,
        { actionId: "generate", values: {}, state: {} },
      ]);
      const expired = await host.call<PageResult>(source, "onPageEvent", [
        ACCOUNT_PAGE_ID,
        { actionId: "poll", values: {}, state: { key: "stale" } },
      ]);
      if (expired.type !== "update") throw new Error("期望页面更新");
      expect(expired.page.status).toBe("二维码已过期，请刷新");
    } finally {
      host.restore();
    }
  });

  test("扫码地址不在 B 站域名内时判定为解析失败", async () => {
    const host = createHost({
      "/x/passport-login/web/qrcode/generate": {
        json: {
          code: 0,
          data: {
            url: "https://example.com/scan?qrcode_key=abcdef",
            qrcode_key: "abcdef",
          },
        },
      },
    });
    try {
      const error = await captureError(() =>
        host.call(source, "onPageEvent", [
          ACCOUNT_PAGE_ID,
          { actionId: "generate", values: {}, state: {} },
        ]),
      );
      expect(error.code).toBe("PARSE");
    } finally {
      host.restore();
    }
  });

  test("未知页面与未知动作报错", async () => {
    const host = createHost();
    try {
      const pageError = await captureError(() =>
        host.call(source, "getPage", ["other"]),
      );
      expect(pageError.code).toBe("NOT_FOUND");
      const actionError = await captureError(() =>
        host.call(source, "onPageEvent", [
          ACCOUNT_PAGE_ID,
          { actionId: "unknown", values: {}, state: {} },
        ]),
      );
      expect(actionError.code).toBe("NOT_FOUND");
    } finally {
      host.restore();
    }
  });

  test("登录过期时清空会话", async () => {
    const host = createHost(
      {
        "/x/web-interface/nav": {
          json: {
            code: 0,
            data: { isLogin: false, wbi_img: NAV.data.wbi_img },
          },
        },
      },
      { secrets: LOGGED_IN_SECRETS },
    );
    try {
      const page = await host.call<PageSpec>(source, "getPage", [
        ACCOUNT_PAGE_ID,
      ]);
      expect(page.status).toBe("登录已过期，请重新扫码");
      expect(accountSession()).toBeUndefined();
    } finally {
      host.restore();
    }
  });
});
