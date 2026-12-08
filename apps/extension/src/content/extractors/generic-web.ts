// 通用网页提取器（Readability 风格：标题 + 正文主容器 → 清洁 Markdown）。
import type { CapturePayload } from "../../types";
import { basePayload, contentRoot, domToMarkdown, metaDescription, ogImage } from "../lib";

export function extractGenericWeb(): CapturePayload {
  const title = document.title.trim() || location.hostname;
  const root = contentRoot();
  const contentMd = domToMarkdown(root);
  const desc = metaDescription();
  return basePayload({
    kind: "web_article",
    platform: "web",
    title,
    excerpt: desc || contentMd.slice(0, 200) || null,
    contentMd,
    coverUrl: ogImage(),
  });
}
