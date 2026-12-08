/**
 * 「我的作品」平台作品归一化：把小红书 / 抖音 / B站 三平台的作品字段
 * 映射为统一的 NormalizedWork 结构（缺值一律 null，不伪造数字）。
 */

export type NormalizedWork = {
  /** 平台侧作品 ID（去重键） */
  platformWorkId: string;
  title: string | null;
  coverUrl: string | null;
  workUrl: string | null;
  publishedAt: string | null;
  likeCount: string | null;
  commentCount: string | null;
  collectCount: string | null;
  shareCount: string | null;
  playCount: string | null;
  /** 作品媒体（图片 / 视频 / 封面），用于「媒体」视图 */
  media: NormalizedMedia[];
};

export type NormalizedMedia = {
  kind: "image" | "video" | "cover";
  url: string;
  index: number;
};

/**
 * 平台 CDN 常回 http:// 的图片地址（小红书 `sns-webpic-qc.xhscdn.com` 实测如此）。
 * 这些 CDN 同时支持 https，而 http 在浏览器里会加载失败（HSTS 升级 / 生产 https 页面的
 * 混合内容策略直接拦截），因此统一升级为 https 再入库。
 */
function toHttps(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.startsWith("http://") ? `https://${url.slice("http://".length)}` : url;
}

/**
 * 小红书笔记。
 *
 * ⚠️ mp-tools 的 `/api/xhs/accounts/parse`（内部走浏览器拦截 `user_posted`）
 * 实测只返回 6 个字段：`note_id / title / cover / liked / type / xsec_token`。
 * 没有发布时间、收藏、评论、分享、多图。因此这里对两种形态都兼容：
 * - `stats.liked`（mp-tools 早期格式化形态）
 * - 顶层 `liked`（当前实际形态）
 * 拿不到的字段一律 null，不伪造。
 *
 * 原帖链接用 `note_id + xsec_token` 拼（与 mp-tools 自身「下载笔记」的拼法一致），
 * 否则不带 token 的小红书笔记链接通常打不开。
 */
export function normalizeXhsNote(note: Record<string, unknown>): NormalizedWork {
  const stats = note.stats as Record<string, string> | undefined;
  const images = note.images as string[] | undefined;
  const noteId = note.note_id ?? note.noteId ?? note.id;
  const idStr = noteId != null ? String(noteId) : "";
  const token = typeof note.xsec_token === "string" ? note.xsec_token : "";
  const workUrl =
    (note.note_url as string) ||
    (idStr
      ? `https://www.xiaohongshu.com/explore/${idStr}${token ? `?xsec_token=${token}&xsec_source=pc_user` : ""}`
      : null);
  const liked = stats?.liked ?? (note.liked as string | undefined);
  return {
    platformWorkId: idStr,
    title: (note.title as string) ?? null,
    coverUrl: toHttps((note.cover as string) || images?.[0] || null),
    workUrl,
    publishedAt: (note.publish_time as string) ?? null,
    likeCount: liked ?? null,
    commentCount: stats?.comment ?? null,
    collectCount: stats?.collected ?? null,
    shareCount: stats?.share ?? null,
    playCount: null,
    media: (images ?? []).map((url, index) => ({ kind: "image" as const, url, index })),
  };
}

/** 抖音 aweme（抖音 API 原始结构，字段宽容读取） */
export function normalizeDouyinAweme(aweme: Record<string, unknown>): NormalizedWork {
  const stats = aweme.statistics as Record<string, number> | undefined;
  const video = aweme.video as Record<string, unknown> | undefined;
  const cover = video?.cover as Record<string, unknown> | undefined;
  const coverUrls = cover?.url_list as string[] | undefined;
  const awemeId = aweme.aweme_id ?? aweme.awemeId;
  const idStr = awemeId != null ? String(awemeId) : "";
  return {
    platformWorkId: idStr,
    title: (aweme.desc as string) ?? (aweme.title as string) ?? null,
    coverUrl: toHttps(coverUrls?.[0] ?? (aweme.cover as string) ?? null),
    workUrl: idStr ? `https://www.douyin.com/video/${idStr}` : null,
    publishedAt: aweme.create_time != null ? String(aweme.create_time) : null,
    likeCount: stats?.digg_count != null ? String(stats.digg_count) : null,
    commentCount: stats?.comment_count != null ? String(stats.comment_count) : null,
    collectCount: stats?.collect_count != null ? String(stats.collect_count) : null,
    shareCount: stats?.share_count != null ? String(stats.share_count) : null,
    playCount: stats?.play_count != null ? String(stats.play_count) : null,
    media: (() => {
      const imagesArr = aweme.images as Array<Record<string, unknown>> | undefined;
      const list = (imagesArr ?? []).flatMap((im, index) => {
        const urls = im.url_list as string[] | undefined;
        return urls?.[0]
          ? [{ kind: "image" as const, url: toHttps(urls[0])!, index }]
          : [];
      });
      if (list.length) return list;
      return coverUrls?.[0]
        ? [{ kind: "cover" as const, url: toHttps(coverUrls[0])!, index: 0 }]
        : [];
    })(),
  };
}

/** B站视频（B站 API 原始 vlist 结构） */
export function normalizeBilibiliVideo(v: Record<string, unknown>): NormalizedWork {
  const stat = v.stat as Record<string, number> | undefined;
  const bvid = v.bvid as string | undefined;
  const aid = v.aid;
  const id = bvid ?? (aid != null ? String(aid) : "");
  return {
    platformWorkId: id,
    title: (v.title as string) ?? null,
    coverUrl: toHttps((v.pic as string) ?? null),
    workUrl: bvid ? `https://www.bilibili.com/video/${bvid}` : null,
    publishedAt: v.created != null ? String(v.created) : null,
    likeCount: stat?.like != null ? String(stat.like) : null,
    commentCount: stat?.reply != null ? String(stat.reply) : null,
    collectCount: stat?.favorite != null ? String(stat.favorite) : null,
    shareCount: stat?.share != null ? String(stat.share) : null,
    playCount: stat?.view != null ? String(stat.view) : null,
    media:
      typeof v.pic === "string" && v.pic
        ? [{ kind: "cover" as const, url: toHttps(v.pic)!, index: 0 }]
        : [],
  };
}
