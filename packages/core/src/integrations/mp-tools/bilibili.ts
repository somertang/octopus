/**
 * B站 UP 主主页解析与视频列表（wechat-mp-tools）。
 */

import { request, type MpToolsClientConfig } from "./client.js";
import { normalizeBilibiliVideo, type NormalizedWork } from "./normalize.js";

export type BilibiliHomepage = {
  mid: string;
  nickname: string;
  avatar: string;
  desc: string;
  url: string;
};

export async function parseBilibiliHomepage(
  cfg: MpToolsClientConfig,
  url: string,
): Promise<{ ok: true; data: BilibiliHomepage } | { ok: false; reason: string }> {
  const r = await request<{
    mid?: string;
    nickname?: string;
    avatar?: string;
    desc?: string;
    url?: string;
    error?: string;
  }>(cfg, "/api/bilibili/accounts/parse", {
    method: "POST",
    body: JSON.stringify({ url }),
  });
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  const mid = r.data.mid ?? "";
  if (!mid) return { ok: false, reason: "未解析出 B站 mid" };
  return {
    ok: true,
    data: {
      mid,
      nickname: r.data.nickname ?? "",
      avatar: r.data.avatar ?? "",
      desc: r.data.desc ?? "",
      url: r.data.url ?? `https://space.bilibili.com/${mid}`,
    },
  };
}

/** 视频列表（分页，固定 20 条/页） */
export async function listBilibiliVideos(
  cfg: MpToolsClientConfig,
  mid: string,
  page = 1,
  pageSize = 20,
): Promise<
  { ok: true; works: NormalizedWork[]; total: number } | { ok: false; reason: string }
> {
  const r = await request<{
    videos?: Array<Record<string, unknown>>;
    total?: number;
    error?: string;
  }>(cfg, `/api/bilibili/accounts/${encodeURIComponent(mid)}/videos?page=${page}&page_size=${pageSize}`);
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  return {
    ok: true,
    works: (r.data.videos ?? []).map(normalizeBilibiliVideo),
    total: r.data.total ?? 0,
  };
}
