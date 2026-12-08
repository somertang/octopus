// 共享提取工具：DOM → Markdown、计数解析、页面元数据。
import type { CapturePayload } from "../types";

/** 把文本计数（如 "1.2万"、"3.4万+"、"1200"）转成数字 */
export function parseCount(text: string | number | null | undefined): number | null {
  if (text == null) return null;
  if (typeof text === "number") return text;
  const s = text.trim().replace(/[+，,\s]/g, "");
  if (!s) return null;
  const parts = s.match(/^([\d.]+)(万|w|W|千|k|K)?$/);
  if (!parts) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const base = Number(parts[1] ?? "0");
  const unit = parts[2];
  if (unit === "万" || unit === "w" || unit === "W") return Math.round(base * 10000);
  if (unit === "千" || unit === "k" || unit === "K") return Math.round(base * 1000);
  return base;
}

/** 简单 DOM → Markdown：保留标题、段落、列表、链接、图片（还原懒加载 data-src） */
export function domToMarkdown(root: Element, restoreLazyImg = false): string {
  const lines: string[] = [];
  const walk = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "img") {
      const src = pickImgSrc(el, restoreLazyImg);
      if (src) lines.push(`\n![img](${src})\n`);
      return;
    }
    if (tag === "a") {
      const href = el.getAttribute("href");
      const text = el.textContent?.trim();
      if (text && href) lines.push(`[${text}](${href})`);
      else if (text) lines.push(text);
      return;
    }
    if (tag === "br") {
      lines.push("\n");
      return;
    }
    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
      const t = el.textContent?.trim();
      if (t) lines.push(`\n${"#".repeat(Number(tag[1]))} ${t}\n`);
      return;
    }
    if (tag === "p" || tag === "li" || tag === "blockquote") {
      const t = el.textContent?.trim();
      if (t) lines.push(tag === "li" ? `- ${t}` : t);
      return;
    }
    Array.from(el.children).forEach(walk);
  };
  walk(root);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 取图片真实 URL：优先懒加载属性，跳过 data: 占位符（知乎/微信等懒加载图同受益） */
export function pickImgSrc(img: Element, restoreLazy = false): string | null {
  const candidates = restoreLazy
    ? [
        img.getAttribute("data-original"),
        img.getAttribute("data-default-watermark-src"),
        img.getAttribute("data-actualsrc"),
        img.getAttribute("data-src"),
        img.getAttribute("src"),
      ]
    : [img.getAttribute("src")];
  for (const c of candidates) {
    const v = c?.trim();
    if (v && !v.startsWith("data:")) return v;
  }
  return null;
}

/** 取页面 og:image 主图 */
export function ogImage(): string | null {
  const el = document.querySelector('meta[property="og:image"]');
  return el?.getAttribute("content") || null;
}

/** 取页面 meta description */
export function metaDescription(): string {
  const el = document.querySelector('meta[name="description"], meta[property="og:description"]');
  return el?.getAttribute("content")?.trim() || "";
}

/** 页面正文根节点：优先 article / main，兜底 body */
export function contentRoot(): Element {
  return (
    document.querySelector("article") ||
    document.querySelector("main") ||
    document.querySelector('[class*="content"]') ||
    document.body
  );
}

/** 把 ISO 或时间戳转成 ISO 字符串；解析失败返回 null */
export function toIso(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "number") return new Date(value).toISOString();
  if (typeof value === "string") {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  return null;
}

/** 构造一个最小可用的 CapturePayload 兜底字段 */
export function basePayload(patch: Partial<CapturePayload> & Pick<CapturePayload, "title">): CapturePayload {
  return {
    sourceUrl: location.href,
    ...patch,
  };
}
