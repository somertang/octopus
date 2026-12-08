// 知乎回答 / 专栏文章提取器。
// 2026-11-30 真机校准：知乎新版评论区改用 css hash 类名，语义锚点只剩
// .CommentContent（评论正文）与 a[href*='/people/']（作者链接）；点赞按钮无 aria-label
// 且文本带零宽字符前缀；评论数按钮文本是「N 条评论」（数字在前）。
import type { CapturePayload, CommentItem } from "../../types";
import { basePayload, domToMarkdown, ogImage, parseCount, pickImgSrc } from "../lib";

/** 清理知乎 DOM 常见的零宽字符与不可见空白 */
function cleanText(s: string | null | undefined): string {
  return (s || "").replace(/[\u200b\u200c\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
}

/** 规范化知乎链接：去 hash 与常见追踪参数（核心路径已含 answerId/articleId，删这些 query 不影响可达性） */
function normalizeZhihuUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = "";
    for (const k of [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "utm_psn",
      "spm",
      "zh_hide_nav_bar",
      "recommend",
      "scenario",
      "source",
    ]) {
      u.searchParams.delete(k);
    }
    return u.toString();
  } catch {
    return raw;
  }
}

/** 回答/文章的赞同数与评论数。兼容「赞同 378」（aria-label）与「89 条评论」（数字在前）两种格式 */
function extractZhihuCount(kind: "赞同" | "评论"): number | null {
  const preferred = Array.from(
    document.querySelectorAll("button[aria-label], button[class*='VoteButton'], button[class*='Comment']"),
  ).filter((b) => !b.closest(".CommentContent"));
  const pool = preferred.length ? preferred : Array.from(document.querySelectorAll("button"));
  for (const b of pool) {
    const label = cleanText(b.getAttribute("aria-label") || b.textContent || "");
    let m = label.match(new RegExp(`^${kind}([\\d.]+)(万|千)?`));
    if (!m && kind === "评论") {
      m = label.match(/^([\d.]+)(万|千)?条评论$/);
    }
    if (m) return parseCount(`${m[1] ?? ""}${m[2] ?? ""}`);
  }
  return null;
}

/** 封面：优先正文首图（知乎 og:image 常是默认 logo），否则用非 logo 的 og:image */
function pickZhihuCover(contentEl: Element | null): string | null {
  if (contentEl) {
    const first = contentEl.querySelector("img");
    const src = first ? pickImgSrc(first, true) : null;
    if (src) return src;
  }
  const og = ogImage();
  if (og && !/zhimg\.com\/[^/]*logo|zhihu\.com\/favicon/i.test(og)) return og;
  return null;
}

/** 从按钮文本提取数字（清理零宽字符后匹配） */
function extractNumFromText(btn: Element): number | null {
  const t = cleanText(btn.getAttribute("aria-label") || "") || cleanText(btn.textContent || "");
  const m = t.match(/^([\d.]+)(万|千)?$/);
  return m ? parseCount(`${m[1] ?? ""}${m[2] ?? ""}`) : null;
}

/** V2：基于新版结构提取已加载评论（.CommentContent 锚点 + 作者链接向上找容器），子回复挂 subComments */
function extractZhihuCommentsV2(limit = 20): CommentItem[] {
  const contentEls = Array.from(document.querySelectorAll(".CommentContent"));
  if (!contentEls.length) return [];

  type Unit = { el: Element; item: CommentItem };
  const units: Unit[] = [];
  for (const contentEl of contentEls) {
    const text = cleanText(contentEl.textContent);
    if (!text) continue;
    // 向上找第一个含作者链接的祖先 = 评论容器
    let cur: Element | null = contentEl.parentElement;
    let container: Element | null = null;
    let author: string | undefined;
    for (let i = 0; i < 10 && cur && cur !== document.body; i++) {
      const link = cur.querySelector("a[href*='/people/']");
      const name = cleanText(link?.textContent);
      if (name) {
        author = name;
        container = cur;
        break;
      }
      cur = cur.parentElement;
    }
    if (!container) continue;
    // 点赞 = 容器内纯数字按钮（排除「回复」）
    const likeBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      /^[\d.]+(万|千)?$/.test(cleanText(b.textContent)),
    );
    const likes = likeBtn ? extractNumFromText(likeBtn) : null;
    // 去重：同一容器只取一次（同一评论有头像/名字两个作者链接）
    if (units.some((u) => u.el === container)) continue;
    units.push({ el: container, item: { author, content: text, likes } });
    if (units.length >= limit * 3) break;
  }

  // 区分顶级评论与子回复（子回复容器嵌套在另一容器内）
  const items: CommentItem[] = [];
  const subMap = new Map<Element, Array<{ author?: string; content: string; likes?: number | null }>>();
  for (const { el, item } of units) {
    const ancestors = units.filter((u) => u.el !== el && u.el.contains(el));
    const parentUnit = ancestors.length
      ? ancestors.reduce((nearest, a) => (a.el.contains(nearest.el) ? a : nearest))
      : null;
    if (parentUnit) {
      const arr = subMap.get(parentUnit.el) ?? [];
      arr.push({ author: item.author, content: item.content, likes: item.likes ?? null });
      subMap.set(parentUnit.el, arr);
    } else {
      items.push(item);
    }
  }
  for (const { el, item } of units) {
    const subs = subMap.get(el);
    if (subs?.length) item.subComments = subs.slice(0, 5);
  }
  return items.slice(0, limit);
}

/** V1 兜底：旧版结构（.CommentList* / [class*='CommentItem']） */
function extractZhihuCommentsV1(limit = 20): CommentItem[] {
  const list =
    document.querySelector(".CommentListV2") ||
    document.querySelector(".CommentList") ||
    document.querySelector("[class*='CommentList']");
  if (!list) return [];
  const all = Array.from(list.querySelectorAll("[class*='CommentItem']"));
  const tops = all.filter((el) => {
    const p = el.parentElement;
    return !(p && /CommentItem/.test(p.className));
  });
  const result: CommentItem[] = [];
  for (const top of tops) {
    if (result.length >= limit) break;
    const author = cleanText(top.querySelector("a[href*='/people/']")?.textContent) || undefined;
    const content = cleanText(top.querySelector(".RichText, [class*='content']")?.textContent);
    if (!content) continue;
    const likeBtn = Array.from(top.querySelectorAll("button")).find((b) =>
      /赞同/.test(b.getAttribute("aria-label") || b.textContent || ""),
    );
    const likes = likeBtn ? extractNumFromText(likeBtn) : null;
    result.push({ author, content, likes });
  }
  return result;
}

function extractZhihuComments(limit = 20): CommentItem[] {
  const v2 = extractZhihuCommentsV2(limit);
  if (v2.length) return v2;
  return extractZhihuCommentsV1(limit);
}

export function extractZhihu(): CapturePayload {
  const isAnswer = /\/answer\//.test(location.pathname);
  const answerId = location.pathname.match(/\/answer\/(\d+)/)?.[1] ?? null;
  const articleId = location.pathname.match(/\/p\/(\d+)/)?.[1] ?? null;
  const externalId = answerId ?? articleId;

  const title =
    document.querySelector("h1.QuestionHeader-title")?.textContent?.trim() ||
    document.querySelector("h1.Post-Title")?.textContent?.trim() ||
    document.querySelector("h1[class*='QuestionHeader-title']")?.textContent?.trim() ||
    document.title.replace(/\s*[-_|]\s*知乎\s*$/, "").trim() ||
    "无标题知乎内容";

  const contentEl =
    document.querySelector(".RichContent-inner") ||
    document.querySelector(".Post-RichText") ||
    document.querySelector(".RichText") ||
    document.querySelector('[class*="RichContent-inner"]');

  // 作者：meta[itemprop="name"] 最稳（专栏页作者链接可能是无文本的头像链接）；
  // 主页 URL 用 DOM property .href（浏览器解析为绝对 URL），避免拿到 // 协议相对地址
  const authorName =
    document.querySelector('.AuthorInfo meta[itemprop="name"]')?.getAttribute("content")?.trim() ||
    cleanText(document.querySelector(".AuthorInfo a[href*='/people/']")?.textContent) ||
    null;
  const authorLink = document.querySelector(".AuthorInfo a[href*='/people/']");
  const authorHomepageUrl =
    authorLink instanceof HTMLAnchorElement && authorLink.href ? authorLink.href : null;

  const contentMd = contentEl ? domToMarkdown(contentEl, true) : "";
  const likes = extractZhihuCount("赞同");
  const comments = extractZhihuCount("评论");
  const commentItems = extractZhihuComments();

  return basePayload({
    kind: isAnswer ? "zhihu_answer" : "zhihu_article",
    platform: "zhihu",
    externalId,
    sourceUrl: normalizeZhihuUrl(location.href),
    title,
    authorName,
    authorHomepageUrl,
    excerpt: contentMd.slice(0, 200) || null,
    contentMd,
    coverUrl: pickZhihuCover(contentEl),
    stats: { likes, comments },
    comments: commentItems,
  });
}
