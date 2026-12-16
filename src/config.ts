import { settings } from "@plugscape/sdk";
import {
  CODEC_OPTIONS,
  type CodecPreference,
  DEFAULT_CODEC,
  DEFAULT_QUALITY,
  SUPPORTED_QUALITIES,
} from "./consts.ts";
import { errorText, logWarn, setDebugEnabled } from "./logger.ts";

/** 播放进度上报模式：不上报、点击时上报开始、点击时上报结束。 */
export type ReportMode = "off" | "start" | "end";

export interface PluginConfig {
  /** 首选清晰度 qn。站点可能按账号权限返回更低清晰度。 */
  quality: number;
  /** 首选视频编码；该清晰度没有这种编码时自动退到其它编码。 */
  codec: CodecPreference;
  /** 是否把播放行为上报给 B 站，让历史记录可用。 */
  reportHistory: ReportMode;
  /** 调试模式：输出弹幕协议、选轨、请求耗时等细节日志。 */
  debug: boolean;
}

export const config: PluginConfig = {
  quality: DEFAULT_QUALITY,
  codec: DEFAULT_CODEC,
  reportHistory: "off",
  debug: false,
};

function normalizeQuality(value: string | null): number {
  const quality = Number(value);
  return SUPPORTED_QUALITIES.includes(quality) ? quality : DEFAULT_QUALITY;
}

function normalizeCodec(value: string | null): CodecPreference {
  return CODEC_OPTIONS.some((option) => option.value === value)
    ? (value as CodecPreference)
    : DEFAULT_CODEC;
}

function normalizeReportMode(value: string | null): ReportMode {
  return value === "start" || value === "end" ? value : "off";
}

/** 在插件 init 中读取宿主保存的设置。缺失的键回退到默认值。 */
export async function loadConfig(): Promise<void> {
  try {
    const [quality, codec, reportHistory, debug] = await Promise.all([
      settings.get("quality"),
      settings.get("codec"),
      settings.get("reportHistory"),
      settings.get("debug"),
    ]);
    config.quality = normalizeQuality(quality);
    config.codec = normalizeCodec(codec);
    config.reportHistory = normalizeReportMode(reportHistory);
    config.debug = debug === "true";
  } catch (error) {
    // 设置读取失败时沿用默认值，不阻塞插件使用。
    config.debug = false;
    logWarn("读取插件设置失败，使用默认值", { error: errorText(error) });
  }
  setDebugEnabled(config.debug);
}
