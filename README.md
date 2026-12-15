# plugscape-plugin-bilibili

哔哩哔哩的 [Plugscape](https://github.com/muedsa/plugscape) 媒体源插件。

## 功能

- **插件首页**：热门视频、推荐视频两行常驻，各取一轮（热门 20 条、推荐约 28 条）；
  登录后追加视频动态、正在直播、稍后再看、视频历史、直播历史（视频与直播历史各占一行）。
  各行并行加载，单个栏目失败只影响该行。
- **热门 / 推荐页**：两个自定义页面（`pages` 里的 `popular`、`recommend`），用媒体区块铺列表，
  「加载更多」按页码继续取热门、按轮次继续取推荐，热门到末页后隐藏该按钮。
- **App 首页渠道**：`popular` / `recommend` / `dynamic` / `live` / `watch-later` / `history` 六个可订阅渠道。
  需要账号的渠道在未登录时抛 `AUTH_REQUIRED` 并指向账号页。
- **筛选目录**：推荐流（按接口轮次无限翻页，翻页时带上已展示列表）与热门流（按页码翻页，末页结束）。
- **搜索**：稿件与直播间合并展示，支持翻页；输入 BV 号或视频链接直接跳到该稿件，
  输入数字房间号或 `live.bilibili.com/<房号>` 链接直接跳到该直播间（房号查不到时退回关键词搜索）。
- **详情**：
  - 稿件：每个分 P 一集，合集按分节成行，附作者主页入口；简介含分区、作者、发布时间与播放/弹幕/点赞/投币/收藏；
    顶部提供「加入稍后再看 / 点赞 / 投币 +2」三个动作（需登录）。
  - 直播间：每档清晰度一条线路（标题如「原画 1920x1080」），同一清晰度在其它 CDN 的镜像
    自动合并为该线路的备用地址；`disableProgress`，附主播主页入口。
  - UP 主主页（`up:<mid>`）：按页展示投稿视频，超过三页时给出「更多投稿视频」入口。
- **取流**：稿件优先请求 DASH 分轨（`fnval=4048`），把视频轨与独立音轨一起交给宿主播放器，
  1080P 以上清晰度由此可用；其他清晰度与 CDN 备用线路作为可切换地址。
  同一清晰度有 AVC / HEVC / AV1 多条轨道时按「优先编码」设置挑选（默认 HEVC），
  该档没有所选编码就按 AVC → HEVC → AV1 兜底。
  DASH 不可用时退回单文件 `durl`；直播走 `play-gateway` 的 master m3u8，失败时退回直连 flv，
  同一清晰度的多个 CDN 地址合并成一条线路（主地址 + 备用线路）。
- **弹幕**：开播前批量加载稿件弹幕，优先走官方分片接口（`x/v2/dm/web/seg.so`，protobuf、
  每 6 分钟一片、按需并发拉取），接口异常时回退 XML。分片二进制先用宿主的 `protobuf.extract`
  按需字段提取，字段预算超限才回退描述集解码（`proto/dm.pb` 由 `proto/dm.proto` 生成，首次回退时
  加载并复用），插件只做字段映射；直播间通过 `getDanmakuStream` 接入网页端 WebSocket 弹幕
  （校验鉴权回包的 `code`、鉴权成功后立即发首个心跳并按 30 秒续发、zlib/brotli 解包、
  跨消息续接半包、断线重连），支持普通弹幕、超级留言、连击合并与直播警告/切换提示；
  首批弹幕到达会记录条数。
- **账号**：扫码登录、退出登录；凭据保存在宿主加密存储，重建会话后自动恢复。
  未登录时首页只加载公开栏目、需要账号的渠道直接提示登录而不发请求；接口返回未登录
  （`-101`）时会清掉失效凭据并引导重新扫码。
- **可选上报**：设置项可让插件在点播时向 B 站上报「开始播放」或「播放结束」，让站点生成观看历史。

## 开发

需要 pnpm 12.29.0、Node.js 24+ 与 `protoc`（生成弹幕描述集，2.x/3.x 均可）。

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build      # 生成 dist/main.js、dist/plugin.json 与 dist/proto/dm.pb
pnpm run package    # 打成 dist/plugscape-plugin-bilibili-<版本>.zip
```

`proto/dm.proto` 是弹幕协议定义（来自 bilibili-API-collect），构建时用
`protoc --proto_path=proto --include_imports --descriptor_set_out=dist/proto/dm.pb proto/dm.proto`
生成描述集，并随 ZIP 以 `proto/dm.pb` 打进插件包。

`@plugscape/sdk` 与 `@plugscape/testing` 来自 GitHub Packages，首次安装需要具备
`read:packages` 权限的 `NODE_AUTH_TOKEN`。构建使用 esbuild，单文件 ESM 只保留
`@plugscape/sdk` 为外部依赖；哈希（WBI 签名用的 MD5）由 SDK 的 `crypto.digest` 提供，
插件不再打包 `@noble/hashes` 等第三方密码学库。

插件依赖 `@plugscape/sdk` 3.3.0 及以上：DASH 分轨的音视频合并用的是 3.2 新增的
`PlaybackDescriptor.audio`（以及 `Alternative.audio`），详情动作用的是 3.3 新增的
`MediaDetail.actions` 与 `onPageEvent("detail", …)`；更低版本只能走单文件 `durl`，也没有详情动作。

### 测试

测试使用 Vitest，直接运行 TypeScript；`@plugscape/testing` 的 mock 宿主负责响应 HTTP 请求
并记录请求与日志。`vitest.config.ts` 关闭了文件并行，避免多个测试文件同时安装 mock 宿主。

覆盖：WBI 混合密钥与签名向量、设置读取与回退、首页（登录/未登录）、渠道、目录翻页游标、
搜索（合并、翻页、BV 直达、房间号直达与回退、风控）、三类详情、详情动作（稍后再看/点赞/投币、未登录与业务失败）、
热门 / 推荐自定义页（首屏、加载更多、末页提示）、DASH 分轨解析与清晰度/编码/音轨择优、
取流（音视频合并、单文件回退、多段能力缺失、直播 m3u8、历史上报）、弹幕（按需字段提取、
超限回退描述集、多片合并排序、XML 兜底）、直播弹幕（鉴权包、zlib 解包、半包续接、命令映射、
断线重连）、账号页扫码全流程与登录过期、大整数 ID、错误码映射。

## 目录结构

| 文件                  | 职责                                                      |
| --------------------- | --------------------------------------------------------- |
| `src/index.ts`        | `defineSource` 入口：init 读取设置、恢复登录、预热 Cookie |
| `src/consts.ts`       | 站点地址、清晰度、分页与作品 ID 前缀                      |
| `src/config.ts`       | 设置项读取与校验                                          |
| `src/http.ts`         | 请求封装、响应包装解析、WBI 密钥缓存、错误码映射          |
| `src/wbi.ts`          | WBI 混合密钥与签名（摘要来自 SDK `crypto.digest`）        |
| `src/session.ts`      | 登录凭据的保存、恢复与 Cookie 解析                        |
| `src/cards.ts`        | 视频/直播卡片映射、实体解码、作品 ID 解析                 |
| `src/antibot.ts`      | space 接口所需的风控指纹参数                              |
| `src/dash.ts`         | DASH 分轨解析，按清晰度与编码择优视频轨、挑最高码率音轨   |
| `src/danmaku.ts`      | 弹幕分片拉取、宿主 protobuf 解码后的映射与 XML 兜底       |
| `src/live-danmaku.ts` | 直播弹幕 WebSocket：鉴权、心跳、解包与重连                |
| `src/video.ts`        | 稿件详情、分 P 剧集、合集行、简介                         |
| `src/live.ts`         | 直播间信息、master m3u8 解析、清晰度剧集                  |
| `src/upspace.ts`      | UP 主信息与投稿分页                                       |
| `src/feeds.ts`        | 热门、推荐、稍后再看、历史、关注直播、动态                |
| `src/home.ts`         | 插件首页栏目组合                                          |
| `src/channels.ts`     | App 首页渠道                                              |
| `src/catalog.ts`      | 目录筛选与游标                                            |
| `src/search.ts`       | 搜索                                                      |
| `src/detail.ts`       | 详情总入口与三类作品详情                                  |
| `src/actions.ts`      | 详情动作：稍后再看、点赞、投币                            |
| `src/play.ts`         | 取流、备用线路、可选历史上报                              |
| `src/heartbeat.ts`    | 观看历史上报                                              |
| `src/account.ts`      | 账号页：扫码登录、轮询、退出                              |
| `src/pages.ts`        | 热门 / 推荐自定义列表页与「加载更多」                     |

## 设置项

| 键              | 说明                               | 默认    |
| --------------- | ---------------------------------- | ------- |
| `quality`       | 首选清晰度 qn（240P–8K，共 12 档） | `116`   |
| `codec`         | 优先编码：`avc`/`hevc`/`av1`       | `hevc`  |
| `smooth`        | 直播弹幕平滑间隔（毫秒，0 为关闭） | `100`   |
| `debug`         | 调试日志（见下方说明）             | `false` |
| `reportHistory` | 播放历史上报：`off`/`start`/`end`  | `off`   |

`codec` 只在同一清晰度有多条轨道时生效：优先取所选编码，该档没有就按 AVC → HEVC → AV1
的顺序自动换一种，不会因为编码缺失导致选不到轨道。

直播弹幕由服务端约每秒攒一批下发，整批一次交给宿主渲染器会挤在同一时刻抢轨道，
排不下的会被宿主丢弃。`smooth` 打开后滚动弹幕排队错峰发射：队列原本为空时首条立即发，
之后每 tick 最多 2 条、按 800ms 目标均摊；顶部/底部与系统消息不进队列，直接交给宿主。
设为 `0` 则保持整批实时发射。

### 调试

打开 `debug` 后，插件会额外输出带 `[调试]` 前缀的日志（关闭时一条都不输出）：

- 直播弹幕：鉴权包摘要（不含 token）、鉴权回包 `code` 与连接/鉴权耗时、收到报文的
  `op`/版本/字节数与包间隔、单次积压包数、心跳发送与回执、每条弹幕原文与模式/颜色/字号、
  未转换的命令名及其 `type`/`msg_type`、每批推送条数与累计条数
- 点播弹幕：每个分片的序号、字节数、条数、耗时；整体统计（计划/已取/失败片数、条数、
  耗时、是否截断）与 XML 兜底条数
- 取流：DASH 候选轨道数、选中的清晰度 / codecid / codecs / 带宽、编码偏好
- 请求：接口路径（不含查询串）、HTTP 状态、接口 `code`、耗时；播放历史上报的
  `play_type` 与响应 `code`

`quality` 的取值与 B 站 qn 一致，档位：

| qn  | 名称         | 说明     |
| --- | ------------ | -------- |
| 127 | 8K 超高清    | 需大会员 |
| 126 | 杜比视界     | 需大会员 |
| 125 | HDR 真彩     | 需大会员 |
| 120 | 4K 超高清    | 需大会员 |
| 116 | 1080P 60帧   | 默认     |
| 112 | 1080P 高码率 | 需大会员 |
| 80  | 1080P 高清   | 需登录   |
| 74  | 720P 60帧    | —        |
| 64  | 720P 准高清  | —        |
| 32  | 480P 标清    | —        |
| 16  | 360P 流畅    | —        |
| 6   | 240P 极速    | —        |

站点会按账号权限返回实际清晰度：请求的档位低于该视频的最高档时按所选播放，请求高于可用档位时
自动退到最近的可用档位（例如选 8K 但视频只有 4K 就播 4K）。

## 账号

插件首页的「账号」页提供扫码登录：宿主用返回的登录链接在本地生成二维码，插件按
3 秒间隔轮询扫码状态；登录成功后把 `SESSDATA`、`bili_jct` 等 Cookie 写入宿主加密存储，
退出登录或登录过期时清除。

## 安装

1. 构建：`pnpm run build`。
2. 在 Plugscape 打开「插件源 → 安装插件」，选择 `dist/` 目录或打包后的 zip。
3. 启用插件后即可在应用首页订阅渠道、进入插件首页浏览。

同一插件 ID 安装更高版本即更新，收藏与观看记录会保留。
