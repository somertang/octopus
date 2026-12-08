// 微信公众号文章提取器（mp.weixin.qq.com/s/*）：标题、公众号名、发布时间、正文（懒加载图片还原）。
import type { CapturePayload } from "../../types";
import { basePayload, domToMarkdown, ogImage } from "../lib";

export function extractWechatArticle(): CapturePayload {
  const title =
    document.querySelector("#activity-name")?.textContent?.trim() ||
    document.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
    document.title.trim();
  const author = document.querySelector("#js_name")?.textContent?.trim() || null;
  const publishTime = document.querySelector("#publish_time")?.textContent?.trim() || null;
  const contentEl = document.querySelector("#js_content");
  const contentMd = contentEl ? domToMarkdown(contentEl, true) : "";
  const excerpt = contentMd.slice(0, 200) || null;

  return basePayload({
    kind: "wechat_article",
    platform: "wechat_mp",
    title,
    authorName: author,
    excerpt,
    contentMd,
    coverUrl: ogImage(),
    publishedAt: publishTime || null,
  });
}
