// 小红书前台提取器：单篇笔记 / 对标博主。
// （小红书创作者后台运营数据统一由 Octopus 服务端 CDP 方案采集，插件仅负责前台公开网页文章与博主收录）
import type { BloggerPayload, CapturePayload, CommentItem } from "../../types";
import { parseCount } from "../lib";

type AnyObj = Record<string, any>;

/** 兼容 camelCase / snake_case 的字段取值：优先命中第一个非空值 */
function pick(obj: AnyObj | undefined | null, ...keys: string[]): any {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (v != null && v !== "") return v;
  }
  return null;
}

/** 清理小红书 desc 里的表情码与话题标记：#xxx[话题]# → #xxx，[笑哭R] 等表情码移除 */
function cleanDesc(desc: string): string {
  return desc
    .replace(/#([^#\s]+)\[话题\]#/g, "#$1")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getNoteIdFromUrl(): string | null {
  const m = location.pathname.match(/\/(?:explore|discovery\/item)\/([a-f0-9]{12,36})/i);
  if (m?.[1]) return m[1];
  // 博主主页笔记：/user/profile/:uid/:noteId
  const m2 = location.pathname.match(/\/user\/profile\/[^/]+\/([a-f0-9]{12,36})/i);
  return m2?.[1] ?? null;
}

function getUserIdFromUrl(): string | null {
  const m = location.pathname.match(/\/user\/profile\/([a-f0-9]{12,36})/i);
  return m?.[1] ?? null;
}

/** 互动数据兼容 camelCase（interactInfo.likedCount 字符串）与 snake_case（interact_info.liked_count） */
function pickStats(note: AnyObj | undefined | null): CapturePayload["stats"] {
  const interact = (note?.interactInfo ?? note?.interact_info ?? {}) as AnyObj;
  return {
    likes: parseCount(pick(interact, "likedCount", "liked_count")) ?? parseCount(pick(note, "likedCount", "liked_count")),
    favorites:
      parseCount(pick(interact, "collectedCount", "collected_count")) ?? parseCount(pick(note, "collectedCount", "collected_count")),
    comments:
      parseCount(pick(interact, "commentCount", "comment_count")) ?? parseCount(pick(note, "commentCount", "comment_count")),
    shares: parseCount(pick(interact, "shareCount", "share_count")) ?? parseCount(pick(note, "shareCount", "share_count")),
  };
}

/** 单张图片真实 URL：camelCase urlDefault/urlPre/url，snake_case url_default/info_list[0].url */
function imgUrl(img: AnyObj | undefined | null): string | null {
  if (!img) return null;
  const direct = pick(img, "urlDefault", "url_default", "urlPre", "url_pre");
  if (direct) return direct;
  const infoList = img?.info_list ?? img?.infoList;
  const first = Array.isArray(infoList) ? infoList[0] : null;
  const u = first ? pick(first, "url") : null;
  if (u) return u;
  return pick(img, "url");
}

function pickImages(note: AnyObj | undefined | null): Array<{ url: string; type: "image" }> {
  const list = (note?.imageList ?? note?.image_list ?? []) as AnyObj[];
  if (!Array.isArray(list)) return [];
  return list
    .map((img) => imgUrl(img))
    .filter((u): u is string => typeof u === "string" && !!u)
    .map((url) => ({ url, type: "image" as const }));
}

function noteToPayload(note: AnyObj, noteId: string): CapturePayload {
  const user = (note?.user ?? {}) as AnyObj;
  const title = pick(note, "title", "display_title") || "无标题笔记";
  const desc = cleanDesc(pick(note, "desc", "description") || "");
  const images = pickImages(note);
  const tags = (pick(note, "tagList", "tag_list") ?? [])
    .map((t: AnyObj) => t?.name)
    .filter((n: unknown): n is string => typeof n === "string" && !!n);
  const userId = pick(user, "userId", "user_id");
  const time = pick(note, "time", "lastUpdateTime", "last_update_time");

  return {
    kind: "xhs_note",
    platform: "xhs",
    externalId: noteId,
    sourceUrl: location.href,
    title,
    authorName: pick(user, "nickname") || null,
    authorHandle: pick(user, "redId", "red_id") || null,
    authorAvatarUrl: pick(user, "avatar") || null,
    authorHomepageUrl: userId ? `https://www.xiaohongshu.com/user/profile/${userId}` : null,
    excerpt: desc.slice(0, 200) || null,
    contentMd: desc,
    coverUrl: images[0]?.url || null,
    media: images,
    stats: pickStats(note),
    tags,
    publishedAt: typeof time === "number" ? new Date(time).toISOString() : null,
  };
}

/** 从 noteDetailMap 提取评论（camelCase comments.list） */
function extractXhsComments(noteId: string): CommentItem[] {
  const entry = ((window as any).__INITIAL_STATE__?.note?.noteDetailMap?.[noteId] ?? {}) as AnyObj;
  const list = entry?.comments?.list as AnyObj[] | undefined;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).map((c) => {
    const subs = Array.isArray(c?.subComments) ? c.subComments : [];
    return {
      id: c?.id ? String(c.id) : undefined,
      author: pick(c?.userInfo ?? c?.user, "nickname") || undefined,
      content: pick(c, "content") || "",
      likes: parseCount(pick(c, "likeCount", "like_count")),
      createdAt: typeof c?.createTime === "number" ? new Date(c.createTime).toISOString() : null,
      subComments: subs.length
        ? subs.slice(0, 5).map((s: AnyObj) => ({
            author: pick(s?.userInfo ?? s?.user, "nickname") || undefined,
            content: pick(s, "content") || "",
            likes: parseCount(pick(s, "likeCount", "like_count")),
          }))
        : undefined,
    };
  });
}

// ---------- 单篇笔记 ----------

export function extractXhsNote(cache: AnyObj[]): CapturePayload | null {
  const noteId = getNoteIdFromUrl();
  if (!noteId) return null;
  const init = (window as any).__INITIAL_STATE__ as AnyObj | undefined;
  const note = init?.note?.noteDetailMap?.[noteId]?.note as AnyObj | undefined;

  // L2 优先：__INITIAL_STATE__ 最完整（camelCase，含评论）
  if (note?.title || note?.desc) {
    const payload = noteToPayload(note, noteId);
    payload.comments = extractXhsComments(noteId);
    return payload;
  }
  // L1：bridge 缓存（snake_case note_card）
  const cached = findNoteCard(cache, noteId);
  if (cached) return noteToPayload(cached, noteId);
  // L3：DOM 兜底
  const title = document.querySelector("#detail-title")?.textContent?.trim();
  const desc = document.querySelector("#detail-desc")?.textContent?.trim();
  if (!title && !desc) return null;
  return {
    kind: "xhs_note",
    platform: "xhs",
    externalId: noteId,
    sourceUrl: location.href,
    title: title || "无标题笔记",
    contentMd: cleanDesc(desc || ""),
    coverUrl: document.querySelector(".swiper-slide img")?.getAttribute("src") || null,
    stats: {},
  };
}

function findNoteCard(cache: AnyObj[], noteId: string): AnyObj | null {
  for (const json of cache) {
    const items = json?.data?.items;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const id = item?.id || item?.note_id || item?.noteId;
      if (id === noteId && item?.note_card) return item.note_card as AnyObj;
    }
  }
  return null;
}

// ---------- 对标博主 ----------

/** 博主主页计数：.shows 标签（关注/粉丝/获赞与收藏）的数字在其前一个兄弟节点 */
function countByLabel(label: string): number | null {
  const el = Array.from(document.querySelectorAll(".shows")).find((e) => e.textContent?.trim() === label);
  const prev = el?.previousElementSibling;
  return prev ? parseCount(prev.textContent) : null;
}

export function extractXhsBlogger(): BloggerPayload | null {
  const userId = getUserIdFromUrl();
  if (!userId) return null;
  const nickname =
    document.querySelector(".user-nickname")?.textContent?.trim() ||
    document.querySelector(".user-name")?.textContent?.trim() ||
    document.querySelector('[class*="userName"]')?.textContent?.trim();
  if (!nickname) return null;
  const redIdText = document.querySelector(".user-redId")?.textContent?.trim() || "";
  const avatar =
    document.querySelector(".user-avatar img")?.getAttribute("src") ||
    document.querySelector('[class*="avatar"] img')?.getAttribute("src") ||
    null;

  return {
    platform: "xhs",
    externalUserId: userId,
    nickname,
    handle: redIdText.replace(/^小红书号[:：]\s*/, "").trim() || null,
    avatarUrl: avatar,
    bio: null,
    homepageUrl: location.href,
    followersCount: countByLabel("粉丝"),
    likesCount: countByLabel("获赞与收藏"),
    notesCount: null,
  };
}

