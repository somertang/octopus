/**
 * 抖音链接识别 / 账号信息 / 作品列表（wechat-mp-tools）。
 */

import { request, type MpToolsClientConfig } from "./client.js";
import { normalizeDouyinAweme, type NormalizedWork } from "./normalize.js";

export type DouyinUser = {
  secUid: string;
  nickname: string;
  signature: string;
  uniqueId: string;
  followerCount: number;
  awemeCount: number;
  avatar: string;
};

/** 链接识别：解短链/分享口令，返回 sec_uid（用户类型） */
export async function detectDouyinUrl(
  cfg: MpToolsClientConfig,
  url: string,
): Promise<{ ok: true; secUid: string; resolvedUrl?: string } | { ok: false; reason: string }> {
  const r = await request<{
    type?: string;
    sec_uid?: string;
    sec_user_id?: string;
    resolved_url?: string;
    id?: string;
    error?: string;
  }>(cfg, "/api/douyin/detect-url", {
    method: "POST",
    body: JSON.stringify({ url }),
  });
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  /**
   * mp-tools 的 `/api/douyin/detect-url` 实际把 sec_uid 放在 `id` 字段
   * （返回体另有 nickname / aweme_count / follower_count / resolved_url）。
   * 这里三种命名都兼容，否则所有抖音主页都会误报「未能解析出 sec_uid」。
   */
  const secUid = r.data.sec_uid ?? r.data.sec_user_id ?? r.data.id ?? "";
  if (!secUid) {
    // 有些链接类型（如单条视频）不含 sec_uid；主页解析需 sec_uid，其余留给上层判断
    return { ok: false, reason: "未能从链接中解析出用户 sec_uid" };
  }
  return { ok: true, secUid, resolvedUrl: r.data.resolved_url };
}

/** 账号信息（user-detail） */
export async function getDouyinUser(
  cfg: MpToolsClientConfig,
  secUid: string,
): Promise<{ ok: true; user: DouyinUser } | { ok: false; reason: string }> {
  const r = await request<{ user?: Record<string, unknown>; error?: string }>(
    cfg,
    `/api/douyin/user-detail?sec_uid=${encodeURIComponent(secUid)}`,
  );
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  const u = r.data.user ?? {};
  const avatarThumb = u.avatar_thumb as { url_list?: string[] } | undefined;
  return {
    ok: true,
    user: {
      secUid,
      nickname: (u.nickname as string) ?? "",
      signature: (u.signature as string) ?? "",
      uniqueId: (u.unique_id as string) ?? (u.short_id as string) ?? "",
      followerCount: (u.follower_count as number) ?? (u.mplatform_followers_count as number) ?? 0,
      awemeCount: (u.aweme_count as number) ?? 0,
      avatar: avatarThumb?.url_list?.[0] ?? "",
    },
  };
}

/** 作品列表（游标翻页，固定 20 条/批） */
export async function listDouyinVideos(
  cfg: MpToolsClientConfig,
  secUid: string,
  maxCursor = 0,
  count = 20,
): Promise<
  { ok: true; works: NormalizedWork[]; maxCursor: number; hasMore: boolean } | { ok: false; reason: string }
> {
  const r = await request<{
    aweme_list?: Array<Record<string, unknown>>;
    max_cursor?: number;
    has_more?: boolean;
    error?: string;
  }>(
    cfg,
    `/api/douyin/user-videos?sec_uid=${encodeURIComponent(secUid)}&max_cursor=${maxCursor}&count=${count}`,
  );
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  return {
    ok: true,
    works: (r.data.aweme_list ?? []).map(normalizeDouyinAweme),
    maxCursor: r.data.max_cursor ?? 0,
    hasMore: Boolean(r.data.has_more),
  };
}
