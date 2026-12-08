import type { MediaDetail, MediaRow } from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import { videoActions } from "./actions.ts";
import {
  cleanText,
  liveMediaId,
  parseMediaTarget,
  upMediaId,
  videoCard,
} from "./cards.ts";
import {
  SPACE_UPLOAD_PAGE_SIZE,
  SPACE_UPLOAD_ROUNDS,
  VIDEO_ASPECT,
} from "./consts.ts";
import { httpsUrl } from "./http.ts";
import {
  describeRoom,
  fetchRoomInfo,
  fetchRoomOwner,
  isLive,
  type LiveUserInfo,
  liveEpisodes,
  liveQualities,
  roomIdOf,
} from "./live.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import {
  fetchSpaceUploads,
  fetchSpaceUser,
  spaceFaceOf,
  spaceNameOf,
} from "./upspace.ts";
import { numericId, plainText } from "./util.ts";
import {
  collectionRows,
  describeVideo,
  episodesOf,
  fetchVideoDetail,
  ownerRow,
} from "./video.ts";

/** 详情总入口：按作品 ID 前缀分派到稿件、直播间或 UP 主主页。 */
export async function getDetail(mediaId: string): Promise<MediaDetail> {
  const target = parseMediaTarget(mediaId);
  if (!target)
    throw new SourceError("NOT_FOUND", `无法识别的作品 ID：${mediaId}`);
  switch (target.kind) {
    case "video":
      return videoDetailOf(target.bvid);
    case "live":
      return liveDetailOf(target.roomId);
    case "up":
      return upDetailOf(target.mid, target.page);
  }
}

async function videoDetailOf(bvid: string): Promise<MediaDetail> {
  const video = await fetchVideoDetail(bvid);
  const card = videoCard({ ...video, bvid });
  const rows: MediaRow[] = [...collectionRows(video)];
  const owner = ownerRow(video);
  if (owner) rows.push(owner);

  const category = plainText(video.tname);
  const description = describeVideo(video);
  const episodes = episodesOf(bvid, video);
  logInfo("稿件详情加载完成", {
    bvid,
    episodes: episodes.length,
    rows: rows.length,
  });
  return {
    id: bvid,
    title: card?.title ?? bvid,
    ...(card?.cover ? { cover: card.cover, backdrop: card.cover } : {}),
    ...(card?.subtitle ? { status: card.subtitle } : {}),
    ...(description ? { description } : {}),
    ...(category ? { tags: [category] } : {}),
    episodes,
    ...(rows.length > 0 ? { rows } : {}),
    // 稍后再看、点赞、投币等写操作都需要登录，未登录时动作会抛 AUTH_REQUIRED。
    actions: videoActions(),
  };
}

/** 主播信息只是展示用，接口失败时退化为空对象。 */
async function fetchRoomOwnerSafely(uid: string): Promise<LiveUserInfo> {
  try {
    return await fetchRoomOwner(uid);
  } catch (error) {
    logWarn("获取主播信息失败", { uid, error: errorText(error) });
    return {};
  }
}

async function liveDetailOf(roomId: string): Promise<MediaDetail> {
  const room = await fetchRoomInfo(roomId);
  const uid = numericId(room.uid);
  // 主播昵称只是展示信息，取不到时退回到房号，不影响详情与播放。
  const owner = uid ? await fetchRoomOwnerSafely(uid) : {};
  const resolvedId = roomIdOf(room, roomId);
  const live = isLive(room);
  // 未开播时不请求播放列表，避免多打两次接口。
  const qualities = live ? await liveQualities(resolvedId) : [];
  if (live && qualities.length === 0) {
    logWarn("直播间没有可用的播放线路", { roomId: resolvedId });
  }
  const episodes = liveEpisodes(resolvedId, qualities);

  const rows: MediaRow[] = [];
  const face = httpsUrl(owner.face);
  if (uid) {
    const name = cleanText(owner.uname) || `UP 主 ${uid}`;
    rows.push({
      id: `owner:${uid}`,
      title: "主播",
      layout: "compact",
      aspect: 1,
      items: [
        {
          id: upMediaId(uid),
          title: "投稿视频",
          subtitle: name,
          ...(face ? { cover: { url: face, aspect: 1 } } : {}),
        },
      ],
    });
  }

  const coverUrl = httpsUrl(room.user_cover) ?? httpsUrl(room.keyframe);
  const cover = coverUrl ? { url: coverUrl, aspect: VIDEO_ASPECT } : undefined;
  const backdropUrl = httpsUrl(room.keyframe) ?? coverUrl;
  const backdrop = backdropUrl
    ? { url: backdropUrl, aspect: VIDEO_ASPECT }
    : undefined;
  const description = describeRoom(room, owner);
  logInfo("直播间详情加载完成", {
    roomId: resolvedId,
    live,
    episodes: episodes.length,
  });
  return {
    id: liveMediaId(resolvedId),
    title:
      cleanText(room.title) ||
      (cleanText(owner.uname)
        ? `${cleanText(owner.uname)}的直播间`
        : `直播间 ${resolvedId}`),
    ...(cover ? { cover } : {}),
    ...(backdrop ? { backdrop } : {}),
    status: live ? "直播中" : "未开播",
    ...(description ? { description } : {}),
    episodes,
    ...(rows.length > 0 ? { rows } : {}),
    // 直播是持续流，不记录播放进度，也不继续累积观看历史。
    disableProgress: true,
  };
}

async function upDetailOf(mid: string, page: number): Promise<MediaDetail> {
  const user = await fetchSpaceUser(mid);
  const name = spaceNameOf(user, mid);
  const face = spaceFaceOf(user);

  const firstPage = (page - 1) * SPACE_UPLOAD_ROUNDS + 1;
  const pages = Array.from(
    { length: SPACE_UPLOAD_ROUNDS },
    (_, index) => firstPage + index,
  );
  const settled = await Promise.allSettled(
    pages.map((pageNumber) => fetchSpaceUploads(mid, pageNumber)),
  );

  const rows: MediaRow[] = [];
  let total = 0;
  let lastLoaded = firstPage - 1;
  settled.forEach((result, index) => {
    const pageNumber = pages[index] ?? firstPage;
    if (result.status === "rejected") {
      logWarn("UP 主投稿分页加载失败", {
        mid,
        page: pageNumber,
        error: errorText(result.reason),
      });
      return;
    }
    if (result.value.count > 0) total = result.value.count;
    if (result.value.items.length === 0) return;
    lastLoaded = pageNumber;
    rows.push({
      id: `uploads:${pageNumber}`,
      title: `投稿视频 · 第 ${pageNumber} 页`,
      layout: "wide",
      aspect: VIDEO_ASPECT,
      items: result.value.items,
    });
  });

  if (total > lastLoaded * SPACE_UPLOAD_PAGE_SIZE) {
    rows.push({
      id: "more",
      title: "继续浏览",
      layout: "compact",
      aspect: 1,
      items: [
        {
          id: upMediaId(mid, page + 1),
          title: "更多投稿视频",
          subtitle: name,
          ...(face ? { cover: { url: face, aspect: 1 } } : {}),
        },
      ],
    });
  }

  const description = [
    plainText(user.sign),
    total > 0 ? `共 ${total} 个投稿` : "",
  ]
    .filter((line) => line.length > 0)
    .join("\n\n");

  logInfo("UP 主主页加载完成", {
    mid,
    page,
    rows: rows.length,
    total,
  });
  return {
    id: upMediaId(mid, page),
    title: name,
    ...(face ? { cover: { url: face, aspect: 1 } } : {}),
    ...(face ? { backdrop: { url: face, aspect: 1 } } : {}),
    ...(total > 0 ? { status: `共 ${total} 个投稿` } : {}),
    ...(description ? { description } : {}),
    rows,
    disableProgress: true,
  };
}
