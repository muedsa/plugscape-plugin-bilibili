import { crypto } from "@plugscape/sdk";
import { MAIN_SITE } from "./consts.ts";
import { biliRequest } from "./http.ts";
import { errorText, logDebug, logWarn } from "./logger.ts";
import { accountSession, cookieValue } from "./session.ts";
import { numericId } from "./util.ts";
import { bytesToHex } from "./wbi.ts";

export interface PlaybackReport {
  bvid: string;
  aid: string;
  cid: string;
  durationSec: number;
  quality: number;
  /** start 表示开始播放，end 表示已看完。 */
  mode: "start" | "end";
}

/**
 * 上报观看进度，让 B 站侧产生播放历史。
 *
 * 插件只在点播时上报一次，无法跟踪真实进度，因此只支持
 * 「开始播放」与「播放结束」两种固定进度（与 TvBox 插件一致）。
 * 这是可选增强，任何失败都只写日志。
 */
export async function reportPlayback(report: PlaybackReport): Promise<void> {
  const session = accountSession();
  const mid = numericId(cookieValue("DedeUserID"));
  const aid = numericId(report.aid);
  const cid = numericId(report.cid);
  if (!session || !mid || !aid || !cid) return;

  try {
    const startTs = Math.floor(Date.now() / 1000);
    const duration = Math.max(0, Math.round(report.durationSec));
    const progress = report.mode === "start" ? 1 : duration;
    // 播完上报时 played_time 传 -1，B 站据此把稿件标记为已看完。
    const playedTime = report.mode === "start" ? 1 : -1;
    const sessionId = bytesToHex(await crypto.randomBytes(16));
    const referUrl = `${MAIN_SITE}/?spm_id_from=333.788.0.0`;
    const { envelope } = await biliRequest("/x/click-interface/web/heartbeat", {
      signed: true,
      referer: referUrl,
      params: {
        w_start_ts: startTs,
        w_mid: mid,
        w_aid: aid,
        w_realtime: progress,
        w_playedtime: progress,
        w_real_played_time: progress,
        w_video_duration: duration,
        w_last_play_progress_time: progress,
        w_dt: 2,
        web_location: 1315873,
      },
      form: {
        start_ts: String(startTs),
        mid,
        aid,
        cid,
        played_time: String(playedTime),
        realtime: String(progress),
        real_played_time: String(progress),
        last_play_progress_time: String(progress),
        max_play_progress_time: String(progress),
        quality: String(report.quality || 0),
        video_duration: String(duration),
        type: "3",
        sub_type: "0",
        play_type: report.mode === "start" ? "1" : "4",
        dt: "2",
        outer: "0",
        spmid: "333.788.0.0",
        from_spmid: "333.788.drama_within_video.0",
        refer_url: referUrl,
        extra: '{"player_version":"4.9.31"}',
        mobi_app: "web",
        device: "web",
        platform: "web",
        session: sessionId,
        csrf: session.csrf,
      },
    });
    logDebug("上报播放进度", {
      bvid: report.bvid,
      mode: report.mode,
      playType: report.mode === "start" ? 1 : 4,
      code: envelope.code,
    });
  } catch (error) {
    logWarn("上报播放进度失败", {
      bvid: report.bvid,
      mode: report.mode,
      error: errorText(error),
    });
  }
}
