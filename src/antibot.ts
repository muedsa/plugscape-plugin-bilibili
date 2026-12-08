/**
 * B 站风控接口要求的浏览器指纹参数。
 *
 * 这些值不是密钥，只是 Web 端播放器会随请求带上的环境描述（WebGL 渲染器、
 * 显卡型号与页面布局样本）。UP 主主页的两个 `space` 接口在缺少它们时
 * 容易返回 `-352`，因此沿用 TvBox 版本里已经验证过的固定样本。
 */

const DM_IMG_STR = "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ";
const DM_COVER_IMG_STR =
  "QU5HTEUgKEludGVsLCBJbnRlbChSKSBVSEQgR3JhcGhpY3MgNjMwICgweDAwMDA5QkM4KSBEaXJlY3QzRDExIHZzXzVfMCBwc181XzAsIEQzRDExKUdvb2dsZSBJbmMuIChJbnRlbC";

/** 空鼠标轨迹 + 固定布局样本，足以满足 space 接口的风控字段检查。 */
export function antiBotParams(): Record<string, string> {
  return {
    dm_img_list: "[]",
    dm_img_str: DM_IMG_STR,
    dm_cover_img_str: DM_COVER_IMG_STR,
    dm_img_inter: '{"ds":[],"wh":[5711,6772,11],"of":[245,490,245]}',
  };
}
