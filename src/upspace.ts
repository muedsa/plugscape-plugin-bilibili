import type { MediaSummary } from "@plugscape/sdk";
import { antiBotParams } from "./antibot.ts";
import { videoCard } from "./cards.ts";
import { SPACE_SITE } from "./consts.ts";
import { biliRequest, httpsUrl, requireData } from "./http.ts";
import { numericId, plainText, positiveNumber } from "./util.ts";

export interface SpaceUser {
  mid?: unknown;
  name?: unknown;
  face?: unknown;
  sign?: unknown;
}

interface SpaceUploadData {
  list?: {
    vlist?: Array<{
      bvid?: unknown;
      title?: unknown;
      pic?: unknown;
      is_charging_arc?: unknown;
    }>;
  };
  page?: { count?: unknown };
}

export function spaceReferer(mid: string): string {
  return `${SPACE_SITE}/${mid}/upload/video`;
}

export async function fetchSpaceUser(mid: string): Promise<SpaceUser> {
  const { envelope } = await biliRequest<SpaceUser>("/x/space/wbi/acc/info", {
    signed: true,
    params: {
      mid,
      platform: "web",
      web_location: "1550101",
      ...antiBotParams(),
    },
    referer: spaceReferer(mid),
  });
  return requireData(envelope);
}

/** 一页投稿视频（42 条）与总投稿数，总数用于判断是否还有下一页。 */
export async function fetchSpaceUploads(
  mid: string,
  page: number,
): Promise<{ items: MediaSummary[]; count: number }> {
  const { envelope } = await biliRequest<SpaceUploadData>(
    "/x/space/wbi/arc/search",
    {
      signed: true,
      params: {
        mid,
        ps: 42,
        tid: 0,
        pn: page,
        keyword: "",
        order: "pubdate",
        platform: "web",
        web_location: "1550101",
        order_avoided: "true",
        ...antiBotParams(),
      },
      referer: spaceReferer(mid),
    },
  );
  const data = requireData(envelope);
  const items = (data.list?.vlist ?? []).flatMap((video) => {
    const card = videoCard(
      video,
      video.is_charging_arc === true ? { subtitle: "充电专属" } : {},
    );
    return card ? [card] : [];
  });
  return { items, count: Math.trunc(positiveNumber(data.page?.count) ?? 0) };
}

/** UP 主头像，取不到时返回 undefined，由宿主显示占位内容。 */
export function spaceFaceOf(user: SpaceUser): string | undefined {
  return httpsUrl(user.face);
}

export function spaceNameOf(user: SpaceUser, mid: string): string {
  return plainText(user.name) || numericId(user.mid) || mid;
}
