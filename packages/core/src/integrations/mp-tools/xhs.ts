/**
 * 小红书主页解析与笔记列表（wechat-mp-tools）。
 * 复用 @ws/wechat 的 HTTP request（同一底层服务）。
 */

import { request, type MpToolsClientConfig } from "./client.js";
import { normalizeXhsNote, type NormalizedWork } from "./normalize.js";

export type XhsHomepage = {
  user: {
    userId: string;
    nickname: string;
    avatar: string;
    desc: string;
    fans: string;
  };
  notes: NormalizedWork[];
  hasMore: boolean;
  warning?: string;
  loginRequired?: boolean;
};

export async function parseXhsHomepage(
  cfg: MpToolsClientConfig,
  url: string,
): Promise<{ ok: true; data: XhsHomepage } | { ok: false; reason: string }> {
  const r = await request<{
    user?: { user_id?: string; nickname?: string; avatar?: string; desc?: string; fans?: string };
    notes?: Array<Record<string, unknown>>;
    has_more?: boolean;
    warning?: string;
    login_required?: boolean;
    error?: string;
  }>(cfg, "/api/xhs/accounts/parse", {
    method: "POST",
    body: JSON.stringify({ url }),
  });
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  const u = r.data.user ?? {};
  return {
    ok: true,
    data: {
      user: {
        userId: u.user_id ?? "",
        nickname: u.nickname ?? "",
        avatar: u.avatar ?? "",
        desc: u.desc ?? "",
        fans: u.fans ?? "",
      },
      notes: (r.data.notes ?? []).map(normalizeXhsNote),
      hasMore: Boolean(r.data.has_more),
      warning: r.data.warning,
      loginRequired: Boolean(r.data.login_required),
    },
  };
}

/** 翻页加载更多笔记（loaded = 已加载条数） */
export async function listXhsNotesMore(
  cfg: MpToolsClientConfig,
  userId: string,
  loaded: number,
): Promise<{ ok: true; notes: NormalizedWork[]; hasMore: boolean } | { ok: false; reason: string }> {
  const r = await request<{
    notes?: Array<Record<string, unknown>>;
    has_more?: boolean;
    error?: string;
  }>(cfg, `/api/xhs/accounts/${encodeURIComponent(userId)}/notes/more`, {
    method: "POST",
    body: JSON.stringify({ loaded }),
  });
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  return {
    ok: true,
    notes: (r.data.notes ?? []).map(normalizeXhsNote),
    hasMore: Boolean(r.data.has_more),
  };
}
