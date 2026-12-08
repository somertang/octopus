// 页面观察器（ISOLATED world，document_end）—— v0.4.1 统一使用 Octopus 主站品牌标识：
// 1. 接收 xhs-bridge（MAIN world）postMessage 过来的小红书前台 API JSON，维护本地缓存；
// 2. 默认只显示一个 40×40px 纯白圆形悬浮球（内置 Octopus 主站同款紫蓝渐变几何品牌标），支持自由拖动并自动弹性吸附到浏览器左/右边框；
// 3. 鼠标移入悬浮球时，围绕主球呈圆弧扇形展开「Save（保存到参考库）」与「Chat（与 AI 对话）」两个 40×40px 圆形子按钮及右上角「-」隐藏圆点（参考附件 1~3）；
// 4. 点击主悬浮球时，滑出右侧圆角 24px 浮层面板（参考附件 4）：顶部账号选择器 + 文章保存胶囊卡 + AI 生成的「总览导语 + 蓝色垂直主干(_vline)与圆弧分支(_arc)三层结构树」（支持点击蓝点折叠分支、点击节点跳回原文段落）+ 页内 Chat 对话视图；
// 5. 保留全网划词金句浮标（Pick Toolbar）、全局页内 Toast 与快捷键（Alt+S）响应。
import type {
  ArticleChatMessage,
  ArticleOverviewResponse,
  ArticleOverviewSection,
  BloggerPayload,
  CaptureOverrides,
  CapturePayload,
  PagePreview,
  Platform,
  RuntimeMessage,
} from "../types";
import type { ExtensionStatus } from "../background/api-client";
import { extractGenericWeb } from "./extractors/generic-web";
import { extractWechatArticle } from "./extractors/wechat-mp";
import { extractXhsBlogger, extractXhsNote } from "./extractors/xhs";
import { extractZhihu } from "./extractors/zhihu";

type PageKind = "xhs_note" | "xhs_blogger" | "zhihu" | "wechat_mp" | "web";

const REFERENCES_APP_URL = "http://127.0.0.1:5173/references";

// 小红书前台 API JSON 缓存（来自 MAIN world xhs-bridge）
const xhsCache: any[] = [];

window.addEventListener("message", (ev) => {
  const d = ev.data as { __octopusXhs?: boolean; json?: unknown } | null;
  if (d && d.__octopusXhs && d.json) {
    xhsCache.push(d.json);
    if (xhsCache.length > 200) xhsCache.shift();
  }
});

function detectPageKind(): PageKind {
  const h = location.hostname;
  if (h.includes("creator.xiaohongshu.com")) return "web";
  if (h.includes("xiaohongshu.com") || h.includes("rednote.com")) {
    if (/\/user\/profile\//.test(location.pathname)) return "xhs_blogger";
    if (/\/(explore|discovery\/item)\//.test(location.pathname)) return "xhs_note";
    return "web";
  }
  if (h.includes("zhihu.com")) return "zhihu";
  if (h.includes("mp.weixin.qq.com")) return "wechat_mp";
  return "web";
}

function detectPlatform(kind: PageKind): Platform {
  if (kind === "xhs_note" || kind === "xhs_blogger") return "xhs";
  if (kind === "zhihu") return "zhihu";
  if (kind === "wechat_mp") return "wechat_mp";
  return "web";
}

function collectPayload(kind: PageKind): CapturePayload | null {
  switch (kind) {
    case "xhs_note":
      return extractXhsNote(xhsCache);
    case "zhihu":
      return extractZhihu();
    case "wechat_mp":
      return extractWechatArticle();
    case "web":
      return extractGenericWeb();
    default:
      return null;
  }
}

function applyOverrides(payload: CapturePayload, overrides?: CaptureOverrides): CapturePayload {
  if (!overrides) return payload;
  const next: CapturePayload = { ...payload };
  if (overrides.title && overrides.title.trim()) {
    next.title = overrides.title.trim();
  }
  if (overrides.tags && overrides.tags.length > 0) {
    next.tags = Array.from(new Set(overrides.tags.map((t) => t.trim()).filter(Boolean)));
  }
  if (overrides.userNotes && overrides.userNotes.trim()) {
    next.analysis = {
      ...(next.analysis ?? {}),
      userNotes: overrides.userNotes.trim(),
    };
  }
  if (overrides.starred !== undefined) {
    next.starred = Boolean(overrides.starred);
  }
  return next;
}

function buildSelectionPayload(opts: {
  text: string;
  userNotes?: string;
  tags?: string[];
  starred?: boolean;
}): CapturePayload {
  const kind = detectPageKind();
  const base = collectPayload(kind);
  const pageTitle = (base?.title || document.title || "未命名网页").trim();
  const cleanQuote = opts.text.replace(/\s+/g, " ").trim();
  const shortQuote = cleanQuote.length > 28 ? `${cleanQuote.slice(0, 28)}…` : cleanQuote;
  const title = `「${shortQuote}」—— 来源：《${pageTitle.slice(0, 42)}》`;

  const quoteLines = opts.text
    .trim()
    .split(/\n+/)
    .map((line) => `> ${line.trim()}`)
    .join("\n>\n");

  const metaParts = [
    base?.authorName ? `作者：${base.authorName}` : null,
    `来源：[${pageTitle}](${location.href})`,
  ].filter(Boolean);

  const contentMd = `${quoteLines}\n\n---\n${metaParts.join(" · ")}`;
  const mergedTags = Array.from(
    new Set(["金句摘录", ...(base?.tags?.slice(0, 3) ?? []), ...(opts.tags ?? [])]),
  ).filter(Boolean);

  let hash = 0;
  for (let i = 0; i < cleanQuote.length; i++) {
    hash = (hash * 31 + cleanQuote.charCodeAt(i)) | 0;
  }
  const pickId = `pick_${Math.abs(hash).toString(36)}`;

  return {
    kind: "selection",
    platform: detectPlatform(kind),
    externalId: pickId,
    sourceUrl: location.href,
    title,
    authorName: base?.authorName ?? null,
    authorHandle: base?.authorHandle ?? null,
    authorAvatarUrl: base?.authorAvatarUrl ?? null,
    authorHomepageUrl: base?.authorHomepageUrl ?? null,
    excerpt: cleanQuote.slice(0, 180),
    contentMd,
    tags: mergedTags,
    ...(opts.userNotes && opts.userNotes.trim()
      ? { analysis: { userNotes: opts.userNotes.trim() } }
      : {}),
    ...(opts.starred !== undefined ? { starred: Boolean(opts.starred) } : {}),
  };
}

function buildPagePreview(): PagePreview {
  const kind = detectPageKind();
  const sel = window.getSelection()?.toString().trim() || "";
  if (kind === "xhs_blogger") {
    const blogger = extractXhsBlogger();
    return {
      pageKind: "xhs_blogger",
      supported: Boolean(blogger),
      title: blogger ? `${blogger.nickname}（小红书博主）` : document.title || "小红书博主主页",
      sourceUrl: location.href,
      authorName: blogger?.nickname ?? null,
      wordCount: 0,
      imageCount: 0,
      commentCount: 0,
      tags: ["对标博主"],
      ...(sel.length >= 10 ? { selectedText: sel } : {}),
      blogger,
    };
  }
  const payload = collectPayload(kind);
  const md = (payload?.contentMd ?? "").trim();
  return {
    pageKind: kind,
    supported: Boolean(payload),
    title: payload?.title || document.title || "—",
    sourceUrl: payload?.sourceUrl || location.href,
    authorName: payload?.authorName ?? null,
    wordCount: md.replace(/\s+/g, "").length,
    imageCount: payload?.media?.length ?? (payload?.coverUrl ? 1 : 0),
    commentCount: payload?.comments?.length ?? 0,
    tags: payload?.tags ?? [],
    ...(sel.length >= 10 ? { selectedText: sel } : {}),
    blogger: null,
  };
}

function sendToBackground<T>(msg: RuntimeMessage): Promise<T> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => resolve(res as T));
    } catch {
      resolve({ ok: false, error: "插件后台不可用" } as T);
    }
  });
}

// ---------- 全局页内 Shadow DOM Toast 通知条 ----------

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showPageToast(text: string, ok: boolean, subText?: string): void {
  let host = document.getElementById("octopus-toast-host");
  if (!host) {
    host = document.createElement("div");
    host.id = "octopus-toast-host";
    host.style.cssText =
      "position:fixed;top:16px;right:16px;z-index:2147483647;pointer-events:none;";
    document.documentElement.appendChild(host);
    host.attachShadow({ mode: "open" });
  }
  const shadow = host.shadowRoot!;
  shadow.innerHTML = "";

  const card = document.createElement("div");
  card.style.cssText = [
    "pointer-events:auto",
    "display:flex",
    "align-items:center",
    "gap:10px",
    "max-width:340px",
    "padding:10px 14px",
    "border-radius:12px",
    `background:${ok ? "rgba(22,24,29,0.94)" : "rgba(185,28,28,0.95)"}`,
    "color:#fff",
    "border:1px solid rgba(255,255,255,0.14)",
    "box-shadow:0 8px 24px rgba(0,0,0,0.22)",
    "backdrop-filter:blur(8px)",
    "font:500 13px/1.4 system-ui,-apple-system,'PingFang SC',sans-serif",
  ].join(";");

  const badge = document.createElement("span");
  badge.textContent = ok ? "✓" : "!";
  badge.style.cssText = [
    "display:inline-flex",
    "align-items:center",
    "justify-content:center",
    "width:20px",
    "height:20px",
    "border-radius:50%",
    `background:${ok ? "#16a34a" : "rgba(255,255,255,0.2)"}`,
    "color:#fff",
    "font-size:12px",
    "font-weight:700",
    "flex-shrink:0",
  ].join(";");

  const body = document.createElement("div");
  body.style.cssText = "min-width:0;flex:1;";
  const titleEl = document.createElement("div");
  titleEl.textContent = text;
  titleEl.style.cssText =
    "font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
  body.appendChild(titleEl);

  if (subText) {
    const subEl = document.createElement("div");
    subEl.textContent = subText;
    subEl.style.cssText =
      "font-size:11px;color:rgba(255,255,255,0.72);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    body.appendChild(subEl);
  }

  card.appendChild(badge);
  card.appendChild(body);

  if (ok) {
    const link = document.createElement("a");
    link.href = REFERENCES_APP_URL;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "查看 ↗";
    link.style.cssText =
      "color:#93c5fd;font-size:12px;font-weight:600;text-decoration:none;flex-shrink:0;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,0.08);";
    card.appendChild(link);
  }

  shadow.appendChild(card);

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (host?.shadowRoot) host.shadowRoot.innerHTML = "";
  }, 2800);
}

// ---------- SVG 图标集（与 Octopus 主站品牌标识保持一致） ----------

function createOctopusBrandSvg(size = 24, idSuffix = "main"): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 32 32");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-label", "Octopus Icon");

  const gradId = `octo-ext-grad-${idSuffix}`;
  const defs = document.createElementNS(ns, "defs");
  const grad = document.createElementNS(ns, "linearGradient");
  grad.setAttribute("id", gradId);
  grad.setAttribute("x1", "2");
  grad.setAttribute("y1", "2");
  grad.setAttribute("x2", "30");
  grad.setAttribute("y2", "30");
  grad.setAttribute("gradientUnits", "userSpaceOnUse");

  const stops: Array<[string, string]> = [
    ["0%", "#818CF8"],
    ["50%", "#4F46E5"],
    ["100%", "#312E81"],
  ];
  for (const [offset, color] of stops) {
    const stop = document.createElementNS(ns, "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", color);
    grad.appendChild(stop);
  }
  defs.appendChild(grad);
  svg.appendChild(defs);

  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("x", "2.5");
  rect.setAttribute("y", "2.5");
  rect.setAttribute("width", "27");
  rect.setAttribute("height", "27");
  rect.setAttribute("rx", "7");
  rect.setAttribute("stroke", `url(#${gradId})`);
  rect.setAttribute("stroke-width", "2.4");

  const topTentacle = document.createElementNS(ns, "path");
  topTentacle.setAttribute("d", "M8 8C11 12 12 14 16 14C20 14 21 12 24 8");
  topTentacle.setAttribute("stroke", `url(#${gradId})`);
  topTentacle.setAttribute("stroke-width", "2");
  topTentacle.setAttribute("stroke-linecap", "round");

  const bottomTentacle = document.createElementNS(ns, "path");
  bottomTentacle.setAttribute("d", "M8 24C11 20 12 18 16 18C20 18 21 20 24 24");
  bottomTentacle.setAttribute("stroke", `url(#${gradId})`);
  bottomTentacle.setAttribute("stroke-width", "2");
  bottomTentacle.setAttribute("stroke-linecap", "round");

  const midLine = document.createElementNS(ns, "path");
  midLine.setAttribute("d", "M8 16H24");
  midLine.setAttribute("stroke", `url(#${gradId})`);
  midLine.setAttribute("stroke-width", "1.8");
  midLine.setAttribute("stroke-linecap", "round");
  midLine.setAttribute("stroke-dasharray", "2 3");

  const outerDot = document.createElementNS(ns, "circle");
  outerDot.setAttribute("cx", "16");
  outerDot.setAttribute("cy", "16");
  outerDot.setAttribute("r", "3.2");
  outerDot.setAttribute("fill", "#818CF8");

  const innerDot = document.createElementNS(ns, "circle");
  innerDot.setAttribute("cx", "16");
  innerDot.setAttribute("cy", "16");
  innerDot.setAttribute("r", "1.2");
  innerDot.setAttribute("fill", "#FFFFFF");

  svg.appendChild(rect);
  svg.appendChild(topTentacle);
  svg.appendChild(bottomTentacle);
  svg.appendChild(midLine);
  svg.appendChild(outerDot);
  svg.appendChild(innerDot);
  return svg;
}

const SVG_BOOKMARK = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/></svg>`;
const SVG_CHECK = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
const SVG_CHAT = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/><circle cx="9.5" cy="11.5" r="1" fill="currentColor"/><circle cx="14.5" cy="11.5" r="1" fill="currentColor"/></svg>`;
const SVG_OVERVIEW_BOOK = `<svg width="18" height="18" viewBox="0 0 20 20" fill="none"><path d="M10.0001 17.5C10.0001 16.0833 8.91675 15 7.50008 15H1.66675V2.5H6.66675C8.50008 2.5 10.0001 4 10.0001 5.83333M10.0001 17.5V5.83333M10.0001 17.5C10.0001 16.0833 11.0834 15 12.5001 15H18.3334V8.91667M10.0001 5.83333C10.0001 4.84047 10.44 3.94536 11.1346 3.33333" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.2227 3.38361L15.8333 0.833313L17.444 3.38361L19.1667 4.16665L17.444 4.94969L15.8333 7.49998L14.2227 4.94969L12.5 4.16665L14.2227 3.38361Z" fill="currentColor"/></svg>`;
const SVG_REFRESH = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/></svg>`;
const SVG_CLOSE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
const SVG_COPY = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const SVG_EXTERNAL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;

// ---------- 对标 YouMind 悬浮球 + 悬停 Save/Chat 双子球 + 右侧文章结构面板 ----------

interface BubblePosition {
  side: "left" | "right";
  bottom: number;
}

const BUBBLE_SIZE = 40;
const EDGE_MARGIN = 32;
const ORBIT_RADIUS = 64;

let bubbleDismissed = false;
let sidebarOpen = false;
let activeSidebarTab: "overview" | "chat" = "overview";
let cachedOverview: ArticleOverviewResponse | null = null;
let cachedOverviewUrl = "";
let chatHistory: ArticleChatMessage[] = [];
let isSavedInSession = false;

function clampBottom(b: number): number {
  const minB = 24;
  const maxB = Math.max(minB, window.innerHeight - BUBBLE_SIZE - 24);
  return Math.min(maxB, Math.max(minB, Math.round(b)));
}

async function loadStoredPosition(): Promise<BubblePosition> {
  try {
    const s = await chrome.storage.local.get("octopusBubblePos");
    const pos = s.octopusBubblePos as BubblePosition | undefined;
    if (pos && (pos.side === "left" || pos.side === "right") && typeof pos.bottom === "number") {
      return { side: pos.side, bottom: clampBottom(pos.bottom) };
    }
  } catch {
    /* ignore */
  }
  return { side: "right", bottom: clampBottom(Math.round(window.innerHeight * 0.48)) };
}

function saveStoredPosition(pos: BubblePosition): void {
  try {
    void chrome.storage.local.set({ octopusBubblePos: pos });
  } catch {
    /* ignore */
  }
}

/** 计算 Save 与 Chat 两个子球的极坐标偏移（根据吸附边与距顶/底距离自适应避让） */
function computeSubButtonOffsets(pos: BubblePosition): {
  save: { x: number; y: number };
  chat: { x: number; y: number };
} {
  const dir = pos.side === "right" ? -1 : 1; // 贴右边时向左展开(-1)，贴左边时向右展开(+1)
  const topDist = window.innerHeight - pos.bottom - BUBBLE_SIZE;
  const bottomDist = pos.bottom;

  if (bottomDist < 120) {
    // 靠近底边：向斜上方扇形展开
    return {
      save: { x: Math.round(dir * ORBIT_RADIUS * 0.55), y: -Math.round(ORBIT_RADIUS * 0.92) },
      chat: { x: Math.round(dir * ORBIT_RADIUS * 0.98), y: -Math.round(ORBIT_RADIUS * 0.22) },
    };
  }
  if (topDist < 120) {
    // 靠近顶边：向斜下方扇形展开
    return {
      save: { x: Math.round(dir * ORBIT_RADIUS * 0.98), y: Math.round(ORBIT_RADIUS * 0.22) },
      chat: { x: Math.round(dir * ORBIT_RADIUS * 0.55), y: Math.round(ORBIT_RADIUS * 0.92) },
    };
  }
  // 常规中部：左上 Save + 左下 Chat 对称圆弧（与附件 1~3 一致）
  return {
    save: { x: Math.round(dir * ORBIT_RADIUS * 0.82), y: -Math.round(ORBIT_RADIUS * 0.62) },
    chat: { x: Math.round(dir * ORBIT_RADIUS * 0.82), y: Math.round(ORBIT_RADIUS * 0.62) },
  };
}

/** 在原网页中查找并高亮滚动到匹配文本段落 */
function scrollToArticleSnippet(snippet: string): void {
  const clean = snippet.replace(/\*\*/g, "").trim();
  const key = clean.slice(0, 12);
  if (key.length < 3) return;
  const candidates = Array.from(
    document.querySelectorAll("article p, article h1, article h2, article h3, article h4, article li, p, h2, h3, h4"),
  );
  const hit = candidates.find((el) => (el.textContent || "").includes(key));
  if (hit && hit instanceof HTMLElement) {
    hit.scrollIntoView({ behavior: "smooth", block: "center" });
    const prevBg = hit.style.backgroundColor;
    const prevTrans = hit.style.transition;
    hit.style.transition = "background-color 0.35s ease";
    hit.style.backgroundColor = "rgba(97, 197, 255, 0.28)";
    setTimeout(() => {
      hit.style.backgroundColor = prevBg;
      setTimeout(() => {
        hit.style.transition = prevTrans;
      }, 350);
    }, 1600);
  }
}

/** 将 **加粗** 语法安全转为 HTML 片段 */
function renderInlineBold(parent: HTMLElement, text: string): void {
  parent.innerHTML = "";
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const strong = document.createElement("strong");
      strong.textContent = part.slice(2, -2);
      strong.style.cssText = "font-weight:700;color:#111827;";
      parent.appendChild(strong);
    } else if (part) {
      parent.appendChild(document.createTextNode(part));
    }
  }
}

async function mountYouMindWidget(): Promise<void> {
  // 排除 Octopus 自身工作台与空白页
  if (
    location.hostname === "127.0.0.1" ||
    location.hostname === "localhost" ||
    location.hostname.includes("creator.xiaohongshu.com")
  ) {
    return;
  }

  let host = document.getElementById("octopus-youmind-host");
  if (host) return;

  host = document.createElement("div");
  host.id = "octopus-youmind-host";
  host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483645;";
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });

  let pos = await loadStoredPosition();

  const style = document.createElement("style");
  style.textContent = `
    * { box-sizing: border-box; }
    /* 与 Octopus 主站 index.css 语义色板对齐（明暗两套，跟随系统 prefers-color-scheme） */
    :host {
      --ym-fg: #18181b;
      --ym-muted: #52525b;
      --ym-card: #ffffff;
      --ym-bg-soft: #f4f4f5;
      --ym-border: #e4e4e7;
      --ym-border-strong: #d4d4d8;
      --ym-hover: rgba(24, 24, 27, 0.05);
      --ym-primary: #4338ca;
      --ym-primary-hover: #3730a3;
      --ym-primary-fg: #ffffff;
      --ym-primary-subtle: #eef2ff;
      --ym-success: #047a43;
      --ym-success-fg: #ffffff;
      --ym-danger: #b91c1c;
      --ym-tree-a: #6366f1;
      --ym-tree-b: #a5b4fc;
      --ym-tooltip-bg: #18181b;
      --ym-tooltip-fg: #ffffff;
      --ym-footer-bg: #fafafa;
      --ym-scrollbar: rgba(0, 0, 0, 0.16);
      --ym-skeleton-a: #e5e7eb;
      --ym-skeleton-b: #f3f4f6;
      --ym-shadow-sm: 0 2px 10px rgba(2, 17, 26, 0.06);
      --ym-shadow-md: 0 4px 16px rgba(2, 17, 26, 0.14);
      --ym-shadow-lg: 0 8px 32px rgba(2, 17, 26, 0.16);
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --ym-fg: #f4f4f5;
        --ym-muted: #a1a1aa;
        --ym-card: #111114;
        --ym-bg-soft: #1c1c22;
        --ym-border: #3f3f46;
        --ym-border-strong: #52525b;
        --ym-hover: rgba(244, 244, 245, 0.06);
        --ym-primary: #818cf8;
        --ym-primary-hover: #a5b4fc;
        --ym-primary-fg: #0b0b0f;
        --ym-primary-subtle: #1e1b4b;
        --ym-success: #34d399;
        --ym-success-fg: #0b0b0f;
        --ym-danger: #f87171;
        --ym-tree-a: #818cf8;
        --ym-tree-b: #6366f1;
        --ym-tooltip-bg: #f4f4f5;
        --ym-tooltip-fg: #18181b;
        --ym-footer-bg: #0f0f14;
        --ym-scrollbar: rgba(255, 255, 255, 0.2);
        --ym-skeleton-a: #27272a;
        --ym-skeleton-b: #1c1c22;
        --ym-shadow-sm: 0 2px 10px rgba(0, 0, 0, 0.4);
        --ym-shadow-md: 0 4px 16px rgba(0, 0, 0, 0.5);
        --ym-shadow-lg: 0 8px 32px rgba(0, 0, 0, 0.6);
      }
    }
    .ym-root {
      font: 400 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif;
      color: var(--ym-fg);
      user-select: none;
      -webkit-user-select: none;
    }
    /* 1. 悬浮球外层热区 */
    .ym-bubble-stage {
      position: fixed;
      width: 184px;
      height: 184px;
      pointer-events: none;
      z-index: 100;
      transition: left 320ms cubic-bezier(0.34, 1.56, 0.64, 1),
                  bottom 320ms cubic-bezier(0.34, 1.56, 0.64, 1),
                  opacity 220ms ease,
                  transform 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    .ym-bubble-stage.dragging {
      transition: none !important;
      pointer-events: auto;
      cursor: grabbing;
    }
    .ym-bubble-stage.dragging .ym-main-btn {
      cursor: grabbing;
    }
    .ym-bubble-stage.hidden-by-sidebar {
      opacity: 0;
      pointer-events: none !important;
      transform: translateX(48px) scale(0.85);
    }
    .ym-bubble-stage.hidden-by-sidebar.side-left {
      transform: translateX(-48px) scale(0.85);
    }
    .ym-bubble-core {
      position: absolute;
      left: 50%;
      top: 50%;
      width: 40px;
      height: 40px;
      transform: translate(-50%, -50%);
      pointer-events: auto;
    }
    .ym-main-btn {
      position: relative;
      z-index: 20;
      width: 40px;
      height: 40px;
      border-radius: 999px;
      border: 1px solid var(--ym-border);
      background: var(--ym-card);
      color: var(--ym-fg);
      box-shadow: var(--ym-shadow-md);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      cursor: pointer;
      outline: none;
      transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 160ms ease;
    }
    .ym-main-btn:hover {
      transform: scale(1.08);
      box-shadow: var(--ym-shadow-lg);
    }
    .ym-main-btn:active {
      transform: scale(0.94);
    }
    .ym-main-btn:focus-visible,
    .ym-sub-btn:focus-visible,
    .ym-hide-dot:focus-visible,
    .ym-icon-btn:focus-visible,
    .ym-account-pill:focus-visible,
    .ym-save-pill:focus-visible,
    .ym-chat-send:focus-visible,
    .ym-tab-btn:focus-visible,
    .ym-prompt-chip:focus-visible {
      outline: 2px solid var(--ym-primary);
      outline-offset: 2px;
    }
    /* 右上角 '-' 隐藏小圆点（附件 1~3） */
    .ym-hide-dot {
      position: absolute;
      top: -9px;
      right: -8px;
      z-index: 25;
      width: 18px;
      height: 18px;
      border-radius: 999px;
      border: 1.5px solid var(--ym-card);
      background: var(--ym-muted);
      color: var(--ym-card);
      font-size: 13px;
      font-weight: 700;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      cursor: pointer;
      opacity: 0;
      transform: scale(0.5);
      pointer-events: none;
      transition: opacity 150ms ease, transform 180ms cubic-bezier(0.34, 1.56, 0.64, 1), background 150ms ease;
    }
    .ym-hide-dot:hover {
      background: var(--ym-border-strong);
    }
    .ym-bubble-core.hovered .ym-hide-dot {
      opacity: 1;
      transform: scale(1);
      pointer-events: auto;
    }
    /* 悬停扇形展开子按钮（Save / Chat，附件 1~3） */
    .ym-orbit-slot {
      position: absolute;
      left: 50%;
      top: 50%;
      width: 58px;
      height: 58px;
      margin-left: -29px;
      margin-top: -29px;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      opacity: 0;
      transform: translate(0px, 0px) scale(0);
      transition: transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1), opacity 180ms ease;
    }
    .ym-bubble-core.hovered .ym-orbit-slot {
      opacity: 1;
      pointer-events: auto;
    }
    .ym-sub-btn {
      position: relative;
      width: 40px;
      height: 40px;
      border-radius: 999px;
      border: 1px solid var(--ym-border);
      background: var(--ym-card);
      color: var(--ym-fg);
      box-shadow: var(--ym-shadow-md);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      cursor: pointer;
      outline: none;
      transition: transform 150ms ease, box-shadow 150ms ease, background 150ms ease;
    }
    .ym-sub-btn:hover {
      transform: scale(1.1);
      box-shadow: var(--ym-shadow-lg);
    }
    /* Tooltip（反色：浅色底深色字 / 深色底浅色字） */
    .ym-tooltip {
      position: absolute;
      left: 50%;
      padding: 5px 10px;
      border-radius: 8px;
      background: var(--ym-tooltip-bg);
      color: var(--ym-tooltip-fg);
      font-size: 12px;
      font-weight: 500;
      white-space: nowrap;
      box-shadow: var(--ym-shadow-md);
      pointer-events: none;
      opacity: 0;
      transition: opacity 140ms ease, transform 140ms ease;
      z-index: 40;
    }
    .ym-tooltip.top {
      bottom: calc(100% + 8px);
      transform: translateX(-50%) translateY(4px);
    }
    .ym-tooltip.bottom {
      top: calc(100% + 8px);
      transform: translateX(-50%) translateY(-4px);
    }
    .ym-sub-btn:hover .ym-tooltip.top,
    .ym-sub-btn:hover .ym-tooltip.bottom {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }

    /* 2. 右侧大圆角浮层面板（附件 4 结构，Octopus 主题配色） */
    .ym-sidebar-shell {
      position: fixed;
      top: 11px;
      bottom: 11px;
      right: 12px;
      width: 392px;
      max-width: calc(100vw - 24px);
      background: var(--ym-card);
      border: 3px solid var(--ym-border);
      border-radius: 24px;
      box-shadow: var(--ym-shadow-lg);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      pointer-events: auto;
      z-index: 120;
      opacity: 0;
      transform: translateX(28px) scale(0.98);
      transition: opacity 180ms ease-out, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .ym-sidebar-shell.side-left {
      right: auto;
      left: 12px;
      transform: translateX(-28px) scale(0.98);
    }
    .ym-sidebar-shell.open {
      opacity: 1;
      transform: translateX(0) scale(1);
    }
    .ym-sidebar-shell.closed {
      pointer-events: none !important;
      visibility: hidden;
    }
    /* 顶栏 Header */
    .ym-header {
      display: flex;
      align-items: center;
      height: 52px;
      padding: 12px 14px 6px;
      flex-shrink: 0;
    }
    .ym-brand-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      color: var(--ym-fg);
    }
    .ym-divider {
      width: 1px;
      height: 16px;
      margin: 0 8px;
      background: var(--ym-border);
    }
    .ym-account-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 28px;
      padding: 0 10px;
      border-radius: 999px;
      background: var(--ym-hover);
      border: 1px solid transparent;
      color: var(--ym-fg);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      outline: none;
      max-width: 160px;
    }
    .ym-account-pill:hover {
      background: var(--ym-bg-soft);
    }
    .ym-header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      margin-left: auto;
    }
    .ym-icon-btn {
      width: 28px;
      height: 28px;
      border-radius: 999px;
      border: none;
      background: transparent;
      color: var(--ym-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      padding: 0;
      transition: background 120ms ease, color 120ms ease;
    }
    .ym-icon-btn:hover {
      background: var(--ym-hover);
      color: var(--ym-fg);
    }
    /* 文章保存胶囊卡（附件 4 顶部卡片） */
    .ym-save-card {
      margin: 4px 14px 10px;
      padding: 8px 10px 8px 12px;
      border-radius: 16px;
      background: var(--ym-card);
      border: 1px solid var(--ym-border);
      box-shadow: var(--ym-shadow-sm);
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .ym-thumb {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      object-fit: cover;
      background: var(--ym-bg-soft);
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      font-weight: 600;
      color: var(--ym-muted);
      overflow: hidden;
    }
    .ym-thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .ym-article-title {
      flex: 1;
      min-width: 0;
      font-size: 13px;
      font-weight: 500;
      color: var(--ym-fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ym-save-pill {
      height: 30px;
      padding: 0 14px;
      border-radius: 999px;
      border: none;
      background: var(--ym-primary);
      color: var(--ym-primary-fg);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
      transition: opacity 150ms ease, background 150ms ease;
    }
    .ym-save-pill:hover {
      background: var(--ym-primary-hover);
    }
    .ym-save-pill.saved {
      background: var(--ym-success);
      color: var(--ym-success-fg);
    }
    .ym-save-pill:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    /* 主体滚动区 */
    .ym-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 6px 18px 18px;
      user-select: text;
      -webkit-user-select: text;
    }
    .ym-body::-webkit-scrollbar {
      width: 5px;
    }
    .ym-body::-webkit-scrollbar-thumb {
      background: var(--ym-scrollbar);
      border-radius: 999px;
    }
    .ym-overview-header {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 15px;
      font-weight: 700;
      color: var(--ym-fg);
      margin: 4px 0 10px;
    }
    .ym-summary-p {
      font-size: 13.5px;
      line-height: 1.65;
      color: var(--ym-muted);
      margin: 0 0 18px;
    }
    /* 树形结构（附件 4 的 _point + _vline + _arc，配色改为 Octopus indigo 系） */
    .ym-tree-section {
      position: relative;
      margin-bottom: 18px;
      --tree-color: var(--ym-tree-b);
    }
    .ym-tree-section.dark-blue {
      --tree-color: var(--ym-tree-a);
    }
    .ym-vline {
      position: absolute;
      left: 7px;
      top: 20px;
      width: 2px;
      height: 28px;
      background: var(--tree-color);
      transition: height 200ms cubic-bezier(0.4, 0, 0.2, 1);
    }
    .ym-h3-row {
      position: relative;
      margin-left: 28px;
      font-size: 14px;
      font-weight: 700;
      line-height: 22px;
      color: var(--ym-fg);
      margin-bottom: 12px;
      cursor: pointer;
    }
    .ym-point {
      position: absolute;
      z-index: 2;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: var(--ym-card);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .ym-point.h3-point {
      left: -30px;
      top: 1px;
    }
    .ym-point button {
      width: 16px;
      height: 16px;
      border-radius: 50%;
      border: 4px solid var(--ym-card);
      background: var(--tree-color);
      padding: 0;
      cursor: pointer;
      position: relative;
      outline: none;
      transition: transform 120ms ease;
    }
    .ym-point button:hover {
      transform: scale(1.22);
      box-shadow: 0 0 0 4px color-mix(in srgb, var(--tree-color) 25%, transparent);
    }
    .ym-point button.collapsed {
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--tree-color) 32%, transparent);
    }
    .ym-h4-block {
      position: relative;
      margin-bottom: 10px;
    }
    .ym-h4-row {
      position: relative;
      margin-left: 44px;
      font-size: 13.5px;
      font-weight: 500;
      line-height: 21px;
      color: var(--ym-fg);
      margin-bottom: 6px;
      cursor: pointer;
    }
    .ym-h4-row:hover {
      color: var(--ym-primary);
    }
    /* 圆弧弯角连接线（附件 4 核心视觉特征：_arc_ymfqr_154） */
    .ym-arc {
      position: absolute;
      left: -37px;
      top: -17px;
      width: 26px;
      height: 28px;
      border-bottom-left-radius: 42%;
      border-left: 2px solid var(--tree-color);
      border-bottom: 2px solid var(--tree-color);
      pointer-events: none;
    }
    .ym-point.h4-point {
      left: -19px;
      top: 1px;
    }
    .ym-ul {
      margin: 0 0 10px 44px;
      padding: 0 0 0 16px;
      list-style: none;
    }
    .ym-li {
      position: relative;
      font-size: 13px;
      line-height: 21px;
      color: var(--ym-muted);
      margin-bottom: 5px;
      cursor: pointer;
      transition: color 120ms ease;
    }
    .ym-li:hover {
      color: var(--ym-fg);
    }
    .ym-li::before {
      content: "";
      position: absolute;
      left: -14px;
      top: 8px;
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--ym-muted);
    }
    /* 骨架屏加载动画 */
    @keyframes ym-pulse {
      0% { opacity: 0.35; }
      100% { opacity: 0.75; }
    }
    .ym-skeleton-line {
      height: 13px;
      border-radius: 6px;
      background: linear-gradient(90deg, var(--ym-skeleton-a) 0%, var(--ym-skeleton-b) 60%, var(--ym-skeleton-a) 100%);
      margin-bottom: 10px;
      animation: ym-pulse 0.8s infinite alternate;
    }
    /* Chat 视图 */
    .ym-chat-wrap {
      display: flex;
      flex-direction: column;
      height: 100%;
    }
    .ym-quick-prompts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 12px;
    }
    .ym-prompt-chip {
      border: 1px solid var(--ym-border);
      background: var(--ym-card);
      color: var(--ym-muted);
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11.5px;
      cursor: pointer;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .ym-prompt-chip:hover {
      background: var(--ym-primary-subtle);
      border-color: var(--ym-primary);
      color: var(--ym-primary);
    }
    .ym-chat-list {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding-bottom: 8px;
    }
    .ym-msg {
      max-width: 88%;
      padding: 9px 12px;
      border-radius: 14px;
      font-size: 13px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .ym-msg.user {
      align-self: flex-end;
      background: var(--ym-primary);
      color: var(--ym-primary-fg);
      border-bottom-right-radius: 4px;
    }
    .ym-msg.assistant {
      align-self: flex-start;
      background: var(--ym-bg-soft);
      color: var(--ym-fg);
      border-bottom-left-radius: 4px;
    }
    .ym-chat-input-row {
      display: flex;
      gap: 6px;
      padding-top: 8px;
      border-top: 1px solid var(--ym-border);
    }
    .ym-chat-input {
      flex: 1;
      height: 34px;
      border-radius: 10px;
      border: 1px solid var(--ym-border-strong);
      padding: 0 10px;
      font: 12.5px inherit;
      background: var(--ym-card);
      color: var(--ym-fg);
      outline: none;
    }
    .ym-chat-input::placeholder {
      color: var(--ym-muted);
    }
    .ym-chat-input:focus {
      border-color: var(--ym-primary);
    }
    .ym-chat-send {
      height: 34px;
      padding: 0 12px;
      border-radius: 10px;
      border: none;
      background: var(--ym-primary);
      color: var(--ym-primary-fg);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .ym-chat-send:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    /* 底栏 Footer（附件 4 底部切换条） */
    .ym-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 46px;
      padding: 0 14px;
      border-top: 1px solid var(--ym-border);
      background: var(--ym-footer-bg);
      flex-shrink: 0;
    }
    .ym-tab-group {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .ym-tab-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 30px;
      padding: 0 10px;
      border-radius: 8px;
      border: none;
      background: transparent;
      color: var(--ym-muted);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: background 120ms ease, color 120ms ease;
    }
    .ym-tab-btn:hover {
      color: var(--ym-fg);
      background: var(--ym-hover);
    }
    .ym-tab-btn.active {
      color: var(--ym-primary);
      background: var(--ym-primary-subtle);
      font-weight: 600;
    }
  `;
  shadow.appendChild(style);

  const root = document.createElement("div");
  root.className = "ym-root";
  shadow.appendChild(root);

  // ==================== 1. 构建可拖拽 + 悬停扇形展开的悬浮球 ====================
  const stage = document.createElement("div");
  stage.className = "ym-bubble-stage";
  stage.id = "octopus-floating-stage";

  const core = document.createElement("div");
  core.className = "ym-bubble-core";
  core.id = "octopus-floating-core";

  // 主悬浮按钮
  const mainBtn = document.createElement("button");
  mainBtn.type = "button";
  mainBtn.className = "ym-main-btn";
  mainBtn.id = "octopus-main-bubble";
  mainBtn.setAttribute("aria-label", "打开 Octopus 文章结构总览");
  mainBtn.appendChild(createOctopusBrandSvg(24, "bubble"));

  // 右上角 '-' 隐藏按钮
  const hideDot = document.createElement("button");
  hideDot.type = "button";
  hideDot.className = "ym-hide-dot";
  hideDot.id = "octopus-hide-bubble";
  hideDot.textContent = "−";
  hideDot.title = "本次浏览隐藏悬浮球";

  // 扇形子按钮 1：Save
  const saveSlot = document.createElement("div");
  saveSlot.className = "ym-orbit-slot";
  saveSlot.id = "octopus-orbit-save";
  const saveSubBtn = document.createElement("button");
  saveSubBtn.type = "button";
  saveSubBtn.className = "ym-sub-btn";
  saveSubBtn.id = "octopus-sub-save";
  const saveIconWrap = document.createElement("span");
  saveIconWrap.innerHTML = SVG_BOOKMARK;
  saveIconWrap.style.display = "inline-flex";
  const saveTip = document.createElement("span");
  saveTip.className = "ym-tooltip top";
  saveTip.textContent = "Save to Octopus";
  saveSubBtn.appendChild(saveIconWrap);
  saveSubBtn.appendChild(saveTip);
  saveSlot.appendChild(saveSubBtn);

  // 扇形子按钮 2：Chat
  const chatSlot = document.createElement("div");
  chatSlot.className = "ym-orbit-slot";
  chatSlot.id = "octopus-orbit-chat";
  const chatSubBtn = document.createElement("button");
  chatSubBtn.type = "button";
  chatSubBtn.className = "ym-sub-btn";
  chatSubBtn.id = "octopus-sub-chat";
  const chatIconWrap = document.createElement("span");
  chatIconWrap.innerHTML = SVG_CHAT;
  chatIconWrap.style.display = "inline-flex";
  const chatTip = document.createElement("span");
  chatTip.className = "ym-tooltip bottom";
  chatTip.textContent = "Chat with AI";
  chatSubBtn.appendChild(chatIconWrap);
  chatSubBtn.appendChild(chatTip);
  chatSlot.appendChild(chatSubBtn);

  core.appendChild(saveSlot);
  core.appendChild(chatSlot);
  core.appendChild(hideDot);
  core.appendChild(mainBtn);
  stage.appendChild(core);
  root.appendChild(stage);

  // ==================== 2. 构建右侧文章结构圆角浮层面板（附件 4） ====================
  const sidebar = document.createElement("aside");
  sidebar.className = "ym-sidebar-shell closed";
  sidebar.id = "octopus-structure-sidebar";

  // 2.1 顶栏 Header
  const header = document.createElement("div");
  header.className = "ym-header";

  const brandIcon = document.createElement("span");
  brandIcon.className = "ym-brand-icon";
  brandIcon.appendChild(createOctopusBrandSvg(22, "sidebar"));

  const divider = document.createElement("span");
  divider.className = "ym-divider";

  const accountSelect = document.createElement("select");
  accountSelect.className = "ym-account-pill";
  accountSelect.id = "octopus-sidebar-account";
  accountSelect.title = "切换归属工作区账号";
  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = "默认账号";
  accountSelect.appendChild(defaultOpt);

  const headerActions = document.createElement("div");
  headerActions.className = "ym-header-actions";

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "ym-icon-btn";
  refreshBtn.title = "重新生成 AI 文章结构树";
  refreshBtn.innerHTML = SVG_REFRESH;

  const closeSidebarBtn = document.createElement("button");
  closeSidebarBtn.type = "button";
  closeSidebarBtn.className = "ym-icon-btn";
  closeSidebarBtn.id = "octopus-sidebar-close";
  closeSidebarBtn.title = "收起面板";
  closeSidebarBtn.innerHTML = SVG_CLOSE;

  headerActions.appendChild(refreshBtn);
  headerActions.appendChild(closeSidebarBtn);
  header.appendChild(brandIcon);
  header.appendChild(divider);
  header.appendChild(accountSelect);
  header.appendChild(headerActions);

  // 2.2 文章保存胶囊卡（附件 4 顶部卡片）
  const saveCard = document.createElement("div");
  saveCard.className = "ym-save-card";

  const thumbEl = document.createElement("div");
  thumbEl.className = "ym-thumb";
  thumbEl.textContent = "文";

  const articleTitleEl = document.createElement("div");
  articleTitleEl.className = "ym-article-title";
  articleTitleEl.textContent = document.title || "当前网页文章";

  const savePillBtn = document.createElement("button");
  savePillBtn.type = "button";
  savePillBtn.className = "ym-save-pill";
  savePillBtn.id = "octopus-sidebar-save";
  savePillBtn.textContent = "保存";

  saveCard.appendChild(thumbEl);
  saveCard.appendChild(articleTitleEl);
  saveCard.appendChild(savePillBtn);

  // 2.3 主体内容容器
  const bodyEl = document.createElement("div");
  bodyEl.className = "ym-body";

  const overviewPane = document.createElement("div");
  overviewPane.id = "octopus-overview-pane";

  const chatPane = document.createElement("div");
  chatPane.id = "octopus-chat-pane";
  chatPane.className = "ym-chat-wrap";
  chatPane.style.display = "none";

  bodyEl.appendChild(overviewPane);
  bodyEl.appendChild(chatPane);

  // 2.4 底部切换与工具栏（附件 4 底部栏）
  const footer = document.createElement("div");
  footer.className = "ym-footer";

  const tabGroup = document.createElement("div");
  tabGroup.className = "ym-tab-group";

  const tabOverviewBtn = document.createElement("button");
  tabOverviewBtn.type = "button";
  tabOverviewBtn.className = "ym-tab-btn active";
  tabOverviewBtn.id = "octopus-tab-overview";
  tabOverviewBtn.innerHTML = `${SVG_OVERVIEW_BOOK}<span>总览</span>`;

  const tabChatBtn = document.createElement("button");
  tabChatBtn.type = "button";
  tabChatBtn.className = "ym-tab-btn";
  tabChatBtn.id = "octopus-tab-chat";
  tabChatBtn.innerHTML = `${SVG_CHAT}<span>对话</span>`;

  tabGroup.appendChild(tabOverviewBtn);
  tabGroup.appendChild(tabChatBtn);

  const footerRight = document.createElement("div");
  footerRight.className = "ym-tab-group";

  const copyOutlineBtn = document.createElement("button");
  copyOutlineBtn.type = "button";
  copyOutlineBtn.className = "ym-icon-btn";
  copyOutlineBtn.title = "复制文章结构大纲 Markdown";
  copyOutlineBtn.innerHTML = SVG_COPY;

  const openLibraryBtn = document.createElement("button");
  openLibraryBtn.type = "button";
  openLibraryBtn.className = "ym-icon-btn";
  openLibraryBtn.title = "打开 Octopus 参考库";
  openLibraryBtn.innerHTML = SVG_EXTERNAL;

  footerRight.appendChild(copyOutlineBtn);
  footerRight.appendChild(openLibraryBtn);
  footer.appendChild(tabGroup);
  footer.appendChild(footerRight);

  sidebar.appendChild(header);
  sidebar.appendChild(saveCard);
  sidebar.appendChild(bodyEl);
  sidebar.appendChild(footer);
  root.appendChild(sidebar);

  // ==================== 3. 位置同步与悬停扇形展开逻辑 ====================

  let isHovered = false;
  let isDragging = false;
  let hoverLeaveTimer: ReturnType<typeof setTimeout> | null = null;

  function applyStagePosition(customLeft?: number, customBottom?: number): void {
    const stageHalf = 92; // 184 / 2
    const bubbleCenterFromEdge = EDGE_MARGIN + BUBBLE_SIZE / 2;
    const leftPx =
      customLeft !== undefined
        ? customLeft
        : pos.side === "right"
          ? window.innerWidth - bubbleCenterFromEdge - stageHalf
          : bubbleCenterFromEdge - stageHalf;
    const bottomPx =
      customBottom !== undefined ? customBottom : pos.bottom + BUBBLE_SIZE / 2 - stageHalf;

    stage.style.left = `${Math.round(leftPx)}px`;
    stage.style.bottom = `${Math.round(bottomPx)}px`;
    stage.classList.toggle("side-left", pos.side === "left");
    sidebar.classList.toggle("side-left", pos.side === "left");
    updateOrbitTransforms();
  }

  function updateOrbitTransforms(): void {
    if (isHovered && !isDragging && !sidebarOpen) {
      const offsets = computeSubButtonOffsets(pos);
      core.classList.add("hovered");
      saveSlot.style.transform = `translate(${offsets.save.x}px, ${offsets.save.y}px) scale(1)`;
      chatSlot.style.transform = `translate(${offsets.chat.x}px, ${offsets.chat.y}px) scale(1)`;
    } else {
      core.classList.remove("hovered");
      saveSlot.style.transform = "translate(0px, 0px) scale(0)";
      chatSlot.style.transform = "translate(0px, 0px) scale(0)";
    }
  }

  function setHovered(next: boolean): void {
    if (hoverLeaveTimer) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
    if (next) {
      if (isDragging || sidebarOpen) return;
      isHovered = true;
      updateOrbitTransforms();
    } else {
      hoverLeaveTimer = setTimeout(() => {
        isHovered = false;
        updateOrbitTransforms();
      }, 120);
    }
  }

  core.addEventListener("mouseenter", () => setHovered(true));
  core.addEventListener("mouseleave", () => setHovered(false));

  // ==================== 4. 拖拽与自动吸附边框逻辑 ====================

  let pointerStart: { x: number; y: number; left: number; bottom: number } | null = null;
  let movedBeyondThreshold = false;

  mainBtn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const stageRect = stage.getBoundingClientRect();
    pointerStart = {
      x: e.clientX,
      y: e.clientY,
      left: stageRect.left,
      bottom: window.innerHeight - stageRect.bottom,
    };
    movedBeyondThreshold = false;
    try {
      mainBtn.setPointerCapture(e.pointerId);
    } catch {
      /* 兼容合成事件 */
    }
  });

  mainBtn.addEventListener("pointermove", (e) => {
    if (!pointerStart) return;
    const dx = e.clientX - pointerStart.x;
    const dy = e.clientY - pointerStart.y;
    if (!movedBeyondThreshold && Math.hypot(dx, dy) > 5) {
      movedBeyondThreshold = true;
      isDragging = true;
      isHovered = false;
      stage.classList.add("dragging");
      updateOrbitTransforms();
    }
    if (movedBeyondThreshold) {
      const nextLeft = pointerStart.left + dx;
      const nextBottom = pointerStart.bottom - dy;
      applyStagePosition(nextLeft, nextBottom);
    }
  });

  const finishPointer = (e: PointerEvent) => {
    if (!pointerStart) return;
    try {
      if (mainBtn.hasPointerCapture?.(e.pointerId)) {
        mainBtn.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* ignore */
    }
    const wasDrag = movedBeyondThreshold;
    pointerStart = null;
    movedBeyondThreshold = false;

    if (wasDrag) {
      isDragging = false;
      stage.classList.remove("dragging");
      // 计算球心位置并自动吸附到最近的左/右浏览器边框
      const rect = mainBtn.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const newSide: "left" | "right" = centerX < window.innerWidth / 2 ? "left" : "right";
      const newBottom = clampBottom(window.innerHeight - rect.bottom);
      pos = { side: newSide, bottom: newBottom };
      saveStoredPosition(pos);
      applyStagePosition();
    } else {
      // 点击主球：打开右侧文章结构（总览）面板
      openSidebar("overview");
    }
  };

  mainBtn.addEventListener("pointerup", finishPointer);
  mainBtn.addEventListener("pointercancel", finishPointer);

  window.addEventListener("resize", () => {
    pos.bottom = clampBottom(pos.bottom);
    applyStagePosition();
  });

  // 右上角 '-' 隐藏按钮
  hideDot.addEventListener("click", (e) => {
    e.stopPropagation();
    bubbleDismissed = true;
    stage.style.display = "none";
  });

  // ==================== 5. 保存当前文章 & 打开结构/对话面板动作 ====================

  async function saveCurrentArticle(): Promise<void> {
    const kind = detectPageKind();
    if (kind === "xhs_blogger") {
      const blogger: BloggerPayload | null = extractXhsBlogger();
      if (!blogger) {
        showPageToast("未能识别当前博主信息", false);
        return;
      }
      const res = await sendToBackground<{ ok: boolean; error?: string }>({
        type: "capture:blogger",
        blogger,
        notes: [],
      });
      if (res.ok) {
        isSavedInSession = true;
        saveIconWrap.innerHTML = SVG_CHECK;
        savePillBtn.textContent = "已保存 ✓";
        savePillBtn.classList.add("saved");
        showPageToast(`已订阅博主「${blogger.nickname}」`, true);
      } else {
        showPageToast(res.error || "订阅失败", false);
      }
      return;
    }

    const base = collectPayload(kind);
    if (!base) {
      showPageToast("未能识别当前页面文章内容", false);
      return;
    }

    // 若已生成了 AI 文章结构树，把结构大纲一并写入 analysis.structure
    if (cachedOverviewUrl === location.href && cachedOverview?.ok && cachedOverview.sections?.length) {
      const structureMd = [
        cachedOverview.summary || "",
        ...cachedOverview.sections.map(
          (sec) =>
            `### ${sec.title}\n` +
            sec.children
              .map(
                (ch) =>
                  `- **${ch.title}**\n` + ch.points.map((pt) => `  - ${pt}`).join("\n"),
              )
              .join("\n"),
        ),
      ]
        .filter(Boolean)
        .join("\n\n");
      base.analysis = {
        ...(base.analysis ?? {}),
        structure: structureMd,
      };
    }

    savePillBtn.disabled = true;
    savePillBtn.textContent = "保存中…";
    const res = await sendToBackground<{ ok: boolean; duplicate?: boolean; error?: string }>({
      type: "capture:item",
      payload: base,
    });
    savePillBtn.disabled = false;

    if (res.ok) {
      isSavedInSession = true;
      saveIconWrap.innerHTML = SVG_CHECK;
      savePillBtn.textContent = "已保存 ✓";
      savePillBtn.classList.add("saved");
      showPageToast(
        res.duplicate ? "已更新到 Octopus 参考库" : "已保存到 Octopus 参考库",
        true,
        base.title.slice(0, 28),
      );
    } else {
      savePillBtn.textContent = "保存";
      showPageToast(res.error || "保存失败", false);
    }
  }

  saveSubBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setHovered(false);
    void saveCurrentArticle();
  });

  chatSubBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setHovered(false);
    openSidebar("chat");
  });

  savePillBtn.addEventListener("click", () => {
    void saveCurrentArticle();
  });

  // ==================== 6. 右侧面板：渲染蓝色三层结构树（附件 4 1:1 复刻） ====================

  /** 动态计算并更新每个一级模块左侧蓝色垂直主干线 (.ym-vline) 的高度（与 YouMind z() 算法一致） */
  function recalcVerticalTreeLines(): void {
    const sections = Array.from(overviewPane.querySelectorAll(".ym-tree-section"));
    for (const sec of sections) {
      const vline = sec.querySelector(".ym-vline") as HTMLElement | null;
      const h3Row = sec.querySelector(".ym-h3-row") as HTMLElement | null;
      const bodyWrap = sec.querySelector(".ym-sec-children") as HTMLElement | null;
      if (!vline || !h3Row) continue;
      if (!bodyWrap || bodyWrap.style.display === "none") {
        vline.style.height = "0px";
        continue;
      }
      const h4Rows = Array.from(bodyWrap.querySelectorAll(".ym-h4-row")) as HTMLElement[];
      const lastH4 = h4Rows[h4Rows.length - 1];
      if (!lastH4) {
        vline.style.height = "18px";
        continue;
      }
      const secRect = sec.getBoundingClientRect();
      const lastH4Rect = lastH4.getBoundingClientRect();
      const h = Math.max(16, Math.round(lastH4Rect.top - secRect.top - 18));
      vline.style.height = `${h}px`;
    }
  }

  function renderOverviewTree(data: {
    summary: string;
    sections: ArticleOverviewSection[];
  }): void {
    overviewPane.innerHTML = "";

    const head = document.createElement("div");
    head.className = "ym-overview-header";
    head.innerHTML = `${SVG_OVERVIEW_BOOK}<span>总览</span>`;
    overviewPane.appendChild(head);

    const summaryEl = document.createElement("p");
    summaryEl.className = "ym-summary-p";
    summaryEl.textContent = data.summary;
    overviewPane.appendChild(summaryEl);

    data.sections.forEach((sec, sIdx) => {
      const secEl = document.createElement("div");
      secEl.className = `ym-tree-section ${sIdx % 2 === 0 ? "dark-blue" : "light-blue"}`;

      const vline = document.createElement("div");
      vline.className = "ym-vline";
      secEl.appendChild(vline);

      const h3Row = document.createElement("div");
      h3Row.className = "ym-h3-row";
      const h3Point = document.createElement("div");
      h3Point.className = "ym-point h3-point";
      const h3Btn = document.createElement("button");
      h3Btn.type = "button";
      h3Btn.title = "点击折叠/展开该分支";
      h3Point.appendChild(h3Btn);

      const h3Text = document.createElement("span");
      h3Text.textContent = sec.title;
      h3Row.appendChild(h3Point);
      h3Row.appendChild(h3Text);
      secEl.appendChild(h3Row);

      const childrenWrap = document.createElement("div");
      childrenWrap.className = "ym-sec-children";

      sec.children.forEach((node) => {
        const h4Block = document.createElement("div");
        h4Block.className = "ym-h4-block";

        const h4Row = document.createElement("div");
        h4Row.className = "ym-h4-row";

        const arc = document.createElement("div");
        arc.className = "ym-arc";

        const h4Point = document.createElement("div");
        h4Point.className = "ym-point h4-point";
        const h4Btn = document.createElement("button");
        h4Btn.type = "button";
        h4Btn.title = "点击折叠/展开要点明细";
        h4Point.appendChild(h4Btn);

        const h4Text = document.createElement("span");
        h4Text.textContent = node.title;

        h4Row.appendChild(arc);
        h4Row.appendChild(h4Point);
        h4Row.appendChild(h4Text);
        h4Block.appendChild(h4Row);

        const ul = document.createElement("ul");
        ul.className = "ym-ul";
        node.points.forEach((pt) => {
          const li = document.createElement("li");
          li.className = "ym-li";
          renderInlineBold(li, pt);
          li.addEventListener("click", (ev) => {
            ev.stopPropagation();
            scrollToArticleSnippet(pt);
          });
          ul.appendChild(li);
        });
        h4Block.appendChild(ul);

        h4Btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const collapsed = ul.style.display === "none";
          ul.style.display = collapsed ? "block" : "none";
          h4Btn.classList.toggle("collapsed", !collapsed);
          requestAnimationFrame(recalcVerticalTreeLines);
        });

        h4Text.addEventListener("click", () => {
          scrollToArticleSnippet(node.title);
        });

        childrenWrap.appendChild(h4Block);
      });

      h3Btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const collapsed = childrenWrap.style.display === "none";
        childrenWrap.style.display = collapsed ? "block" : "none";
        h3Btn.classList.toggle("collapsed", !collapsed);
        requestAnimationFrame(recalcVerticalTreeLines);
      });

      h3Text.addEventListener("click", () => {
        scrollToArticleSnippet(sec.title);
      });

      secEl.appendChild(childrenWrap);
      overviewPane.appendChild(secEl);
    });

    requestAnimationFrame(() => {
      requestAnimationFrame(recalcVerticalTreeLines);
    });
  }

  function renderOverviewSkeleton(): void {
    overviewPane.innerHTML = `
      <div class="ym-overview-header">${SVG_OVERVIEW_BOOK}<span>总览 · AI 正在提炼文章结构…</span></div>
      <div class="ym-skeleton-line" style="width:94%"></div>
      <div class="ym-skeleton-line" style="width:88%"></div>
      <div class="ym-skeleton-line" style="width:72%;margin-bottom:22px"></div>
      <div class="ym-skeleton-line" style="width:48%;height:16px"></div>
      <div class="ym-skeleton-line" style="width:82%;margin-left:28px"></div>
      <div class="ym-skeleton-line" style="width:76%;margin-left:44px"></div>
      <div class="ym-skeleton-line" style="width:52%;height:16px;margin-top:18px"></div>
      <div class="ym-skeleton-line" style="width:84%;margin-left:28px"></div>
      <div class="ym-skeleton-line" style="width:70%;margin-left:44px"></div>
    `;
  }

  async function loadArticleOverview(forceRefresh = false): Promise<void> {
    const payload = collectPayload(detectPageKind());
    const title = payload?.title || document.title || "当前网页文章";
    const contentMd = payload?.contentMd || document.body?.innerText?.slice(0, 6000) || "";

    articleTitleEl.textContent = title;
    const avatarUrl = payload?.authorAvatarUrl || payload?.coverUrl || null;
    if (avatarUrl) {
      thumbEl.innerHTML = `<img src="${avatarUrl}" alt="" />`;
    } else {
      thumbEl.textContent = (payload?.authorName || title).slice(0, 1);
    }

    if (!forceRefresh && cachedOverview && cachedOverviewUrl === location.href && cachedOverview.sections) {
      renderOverviewTree({
        summary: cachedOverview.summary || "",
        sections: cachedOverview.sections,
      });
      return;
    }

    renderOverviewSkeleton();
    const requestUrl = location.href;
    const res = await sendToBackground<ArticleOverviewResponse>({
      type: "generate:overview",
      title,
      contentMd,
      authorName: payload?.authorName ?? null,
      sourceUrl: location.href,
      forceRefresh,
    });

    if (location.href !== requestUrl) return;
    if (res?.ok && res.sections && res.sections.length > 0) {
      cachedOverview = res;
      cachedOverviewUrl = requestUrl;
      renderOverviewTree({
        summary: res.summary || "",
        sections: res.sections,
      });
    } else {
      const message = res && !res.ok && res.error
        ? res.error
        : "未能连接到本地 Octopus 服务（http://127.0.0.1:8787），请确认服务已启动后点右上角刷新按钮重试。";
      overviewPane.innerHTML = `<div class="ym-overview-header">${SVG_OVERVIEW_BOOK}<span>总览</span></div><p class="ym-summary-p"></p>`;
      overviewPane.querySelector("p")!.textContent = message;
    }
  }

  // ==================== 7. 右侧面板：Chat 对话视图 ====================

  function initChatPane(): void {
    chatPane.innerHTML = "";

    const quickRow = document.createElement("div");
    quickRow.className = "ym-quick-prompts";
    const prompts = [
      "提炼 5 个小红书爆款标题",
      "拆解本文开头钩子与论证结构",
      "提取文中核心数据与可复用金句",
    ];

    const listEl = document.createElement("div");
    listEl.className = "ym-chat-list";

    const inputRow = document.createElement("div");
    inputRow.className = "ym-chat-input-row";
    const chatInput = document.createElement("input");
    chatInput.type = "text";
    chatInput.className = "ym-chat-input";
    chatInput.placeholder = "围绕这篇文章向 Octopus AI 提问…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "ym-chat-send";
    sendBtn.textContent = "发送";

    inputRow.appendChild(chatInput);
    inputRow.appendChild(sendBtn);

    const renderMessages = () => {
      listEl.innerHTML = "";
      if (chatHistory.length === 0) {
        const welcome = document.createElement("div");
        welcome.className = "ym-msg assistant";
        welcome.textContent =
          "你好！我已经读取了当前页面的文章正文。你可以点上方快捷胶囊，或直接问我任何关于这篇文章的拆解、改写与选题问题。";
        listEl.appendChild(welcome);
      } else {
        for (const m of chatHistory) {
          const bubble = document.createElement("div");
          bubble.className = `ym-msg ${m.role}`;
          bubble.textContent = m.content;
          listEl.appendChild(bubble);
        }
      }
      listEl.scrollTop = listEl.scrollHeight;
    };

    const sendQuestion = async (q: string) => {
      const text = q.trim();
      if (!text) return;
      chatInput.value = "";
      chatHistory.push({ role: "user", content: text });
      renderMessages();

      const pendingEl = document.createElement("div");
      pendingEl.className = "ym-msg assistant";
      pendingEl.textContent = "思考中…";
      listEl.appendChild(pendingEl);
      listEl.scrollTop = listEl.scrollHeight;

      const payload = collectPayload(detectPageKind());
      const res = await sendToBackground<{ ok: boolean; reply?: string; error?: string }>({
        type: "chat:article",
        title: payload?.title || document.title || "当前网页文章",
        contentMd: payload?.contentMd || document.body?.innerText?.slice(0, 6000) || "",
        sourceUrl: location.href,
        messages: chatHistory,
      });

      chatHistory.push({
        role: "assistant",
        content: res?.ok && res.reply ? res.reply : `提问失败：${res?.error || "请检查本地 Octopus 服务"}`,
      });
      renderMessages();
    };

    for (const p of prompts) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "ym-prompt-chip";
      chip.textContent = p;
      chip.addEventListener("click", () => void sendQuestion(p));
      quickRow.appendChild(chip);
    }

    sendBtn.addEventListener("click", () => void sendQuestion(chatInput.value));
    chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void sendQuestion(chatInput.value);
      }
    });

    chatPane.appendChild(quickRow);
    chatPane.appendChild(listEl);
    chatPane.appendChild(inputRow);
    renderMessages();
  }

  initChatPane();

  // ==================== 8. 面板打开/关闭与顶部账号状态同步 ====================

  async function syncAccountStatus(): Promise<void> {
    const st = await sendToBackground<ExtensionStatus>({
      type: "get:status",
      url: location.href,
    });
    if (!st?.ok) return;
    const accounts = st.accounts ?? [];
    accountSelect.innerHTML = "";
    for (const a of accounts) {
      const opt = document.createElement("option");
      opt.value = a.slug;
      opt.textContent = a.name;
      if (a.slug === st.activeAccount) opt.selected = true;
      accountSelect.appendChild(opt);
    }
    if (st.existingEntry || isSavedInSession) {
      savePillBtn.textContent = "已保存 ✓";
      savePillBtn.classList.add("saved");
      saveIconWrap.innerHTML = SVG_CHECK;
    } else {
      savePillBtn.textContent = "保存";
      savePillBtn.classList.remove("saved");
      saveIconWrap.innerHTML = SVG_BOOKMARK;
    }
  }

  accountSelect.addEventListener("change", () => {
    void sendToBackground({
      type: "set:account",
      account: accountSelect.value || undefined,
    }).then(() => syncAccountStatus());
  });

  function switchSidebarTab(tab: "overview" | "chat"): void {
    activeSidebarTab = tab;
    tabOverviewBtn.classList.toggle("active", tab === "overview");
    tabChatBtn.classList.toggle("active", tab === "chat");
    overviewPane.style.display = tab === "overview" ? "block" : "none";
    chatPane.style.display = tab === "chat" ? "flex" : "none";
    if (tab === "overview") {
      requestAnimationFrame(recalcVerticalTreeLines);
    }
  }

  function openSidebar(initialTab: "overview" | "chat"): void {
    sidebarOpen = true;
    isHovered = false;
    updateOrbitTransforms();
    stage.classList.add("hidden-by-sidebar");
    sidebar.classList.remove("closed");
    requestAnimationFrame(() => {
      sidebar.classList.add("open");
    });
    switchSidebarTab(initialTab);
    void syncAccountStatus();
    void loadArticleOverview(false);
  }

  function closeSidebar(): void {
    sidebarOpen = false;
    sidebar.classList.remove("open");
    stage.classList.remove("hidden-by-sidebar");
    setTimeout(() => {
      if (!sidebarOpen) sidebar.classList.add("closed");
    }, 200);
  }

  tabOverviewBtn.addEventListener("click", () => switchSidebarTab("overview"));
  tabChatBtn.addEventListener("click", () => switchSidebarTab("chat"));
  refreshBtn.addEventListener("click", () => {
    switchSidebarTab("overview");
    void loadArticleOverview(true);
  });
  closeSidebarBtn.addEventListener("click", () => closeSidebar());

  copyOutlineBtn.addEventListener("click", async () => {
    if (!cachedOverview?.sections?.length) return;
    const md = [
      `# ${articleTitleEl.textContent}`,
      "",
      cachedOverview.summary || "",
      "",
      ...cachedOverview.sections.map(
        (sec) =>
          `## ${sec.title}\n` +
          sec.children
            .map((ch) => `### ${ch.title}\n` + ch.points.map((pt) => `- ${pt}`).join("\n"))
            .join("\n\n"),
      ),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(md);
      showPageToast("已复制文章结构大纲 Markdown", true);
    } catch {
      showPageToast("复制失败", false);
    }
  });

  openLibraryBtn.addEventListener("click", () => {
    window.open(REFERENCES_APP_URL, "_blank", "noopener,noreferrer");
  });

  applyStagePosition();
}

// ---------- 对标 YouMind 的划词金句浮标（Selection Pick Toolbar） ----------

let pickHost: HTMLElement | null = null;
let currentSelectionText = "";

function removePickToolbar(): void {
  if (pickHost) {
    pickHost.remove();
    pickHost = null;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (target.isContentEditable) return true;
  if (
    target.closest("#octopus-youmind-host") ||
    target.closest("#octopus-pick-host") ||
    target.closest("#octopus-toast-host")
  ) {
    return true;
  }
  return false;
}

function showPickToolbar(rect: DOMRect, selectedText: string): void {
  removePickToolbar();
  currentSelectionText = selectedText;

  const host = document.createElement("div");
  host.id = "octopus-pick-host";
  const top = Math.max(12, rect.top - 42);
  const left = Math.min(window.innerWidth - 260, Math.max(12, rect.left));
  host.style.cssText = `position:fixed;top:${top}px;left:${left}px;z-index:2147483646;`;
  document.documentElement.appendChild(host);
  pickHost = host;

  const shadow = host.attachShadow({ mode: "open" });
  const wrap = document.createElement("div");
  wrap.style.cssText = [
    "display:flex",
    "flex-direction:column",
    "gap:6px",
    "padding:4px 6px",
    "border-radius:10px",
    "background:rgba(22,24,29,0.96)",
    "color:#fff",
    "border:1px solid rgba(255,255,255,0.16)",
    "box-shadow:0 8px 24px rgba(0,0,0,0.26)",
    "backdrop-filter:blur(8px)",
    "font:500 12px/1.3 system-ui,-apple-system,'PingFang SC',sans-serif",
  ].join(";");

  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;gap:4px;";

  const pickBtn = document.createElement("button");
  pickBtn.style.cssText =
    "display:inline-flex;align-items:center;gap:5px;border:none;background:#4f46e5;color:#fff;border-radius:7px;padding:5px 10px;font:600 12px/1 inherit;cursor:pointer;";
  pickBtn.appendChild(createOctopusBrandSvg(14, "pick"));
  const pickLabel = document.createElement("span");
  pickLabel.textContent = "存为金句";
  pickBtn.appendChild(pickLabel);

  const noteBtn = document.createElement("button");
  noteBtn.textContent = "✎ 加批注";
  noteBtn.style.cssText =
    "border:none;background:rgba(255,255,255,0.1);color:#f3f4f6;border-radius:7px;padding:5px 9px;font:500 12px/1 inherit;cursor:pointer;";

  const dismissBtn = document.createElement("button");
  dismissBtn.textContent = "×";
  dismissBtn.style.cssText =
    "border:none;background:transparent;color:#9ca3af;padding:3px 6px;font:600 13px/1 inherit;cursor:pointer;";

  bar.appendChild(pickBtn);
  bar.appendChild(noteBtn);
  bar.appendChild(dismissBtn);

  const noteBox = document.createElement("div");
  noteBox.style.cssText = "display:none;width:240px;padding:4px 2px 2px;";

  const noteInput = document.createElement("textarea");
  noteInput.rows = 2;
  noteInput.placeholder = "写下你对这段话的思考或复用方向…（Cmd/Ctrl+Enter 保存）";
  noteInput.style.cssText =
    "width:100%;box-sizing:border-box;border:1px solid rgba(255,255,255,0.2);border-radius:7px;background:rgba(255,255,255,0.08);color:#fff;padding:6px 8px;font:12px/1.35 inherit;resize:none;outline:none;margin-bottom:6px;";

  const submitNoteBtn = document.createElement("button");
  submitNoteBtn.textContent = "保存金句 + 批注";
  submitNoteBtn.style.cssText =
    "width:100%;border:none;background:#4f46e5;color:#fff;border-radius:7px;padding:6px 10px;font:600 12px/1 inherit;cursor:pointer;";

  noteBox.appendChild(noteInput);
  noteBox.appendChild(submitNoteBtn);

  wrap.appendChild(bar);
  wrap.appendChild(noteBox);
  shadow.appendChild(wrap);

  const savePick = async (userNotes?: string) => {
    pickBtn.disabled = true;
    pickLabel.textContent = "保存中…";
    const payload = buildSelectionPayload({
      text: currentSelectionText,
      userNotes,
    });
    const res = await sendToBackground<{ ok: boolean; duplicate?: boolean; error?: string }>({
      type: "capture:item",
      payload,
    });
    removePickToolbar();
    if (res.ok) {
      showPageToast(
        "已存为金句片段",
        true,
        `「${currentSelectionText.slice(0, 22)}…」${userNotes ? "（含批注）" : ""}`,
      );
    } else {
      showPageToast(res.error || "保存金句失败", false);
    }
  };

  pickBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void savePick();
  });

  noteBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    noteBox.style.display = noteBox.style.display === "none" ? "block" : "none";
    if (noteBox.style.display === "block") noteInput.focus();
  });

  submitNoteBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void savePick(noteInput.value.trim() || undefined);
  });

  noteInput.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void savePick(noteInput.value.trim() || undefined);
    }
  });

  dismissBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    removePickToolbar();
  });
}

function initSelectionPicker(): void {
  document.addEventListener("mouseup", (e) => {
    if (pickHost && (e.target === pickHost || pickHost.contains(e.target as Node))) return;
    if (isEditableTarget(e.target)) return;

    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel?.toString().trim() || "";
      if (text.length < 10 || !sel || sel.rangeCount === 0) {
        if (pickHost && !(e.target === pickHost)) removePickToolbar();
        return;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      showPickToolbar(rect, text);
    }, 20);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pickHost) removePickToolbar();
  });
}

// ---------- 初始化与 SPA 路由变化监听 ----------

if (!bubbleDismissed) {
  void mountYouMindWidget();
}
initSelectionPicker();

let lastHref = location.href;
const urlObserver = new MutationObserver(() => {
  if (location.href !== lastHref) {
    lastHref = location.href;
    cachedOverview = null;
    cachedOverviewUrl = "";
    chatHistory = [];
    isSavedInSession = false;
    removePickToolbar();
  }
});
urlObserver.observe(document.documentElement, { childList: true, subtree: true });

// ---------- 监听 background / popup 的消息 ----------

chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
  if (msg.type === "preview:page") {
    sendResponse(buildPagePreview());
    return false;
  }

  if (msg.type === "capture:page") {
    const kind = detectPageKind();
    if (kind === "xhs_blogger") {
      const blogger = extractXhsBlogger();
      if (!blogger) {
        if (msg.showToast) showPageToast("未能识别当前博主主页", false);
        sendResponse({ ok: false, error: "未能识别当前博主主页" });
        return false;
      }
      chrome.runtime.sendMessage(
        { type: "capture:blogger", blogger, notes: [] } satisfies RuntimeMessage,
        (res) => {
          if (msg.showToast) {
            showPageToast(
              res?.ok ? `已订阅博主「${blogger.nickname}」` : res?.error || "订阅失败",
              Boolean(res?.ok),
            );
          }
          sendResponse(res);
        },
      );
      return true;
    }

    const base = collectPayload(kind);
    if (!base) {
      if (msg.showToast) showPageToast("无法识别当前页面内容", false);
      sendResponse({ ok: false, error: "无法识别当前页面内容" });
      return false;
    }
    const payload = applyOverrides(base, msg.overrides);
    chrome.runtime.sendMessage({ type: "capture:item", payload } satisfies RuntimeMessage, (res) => {
      if (msg.showToast) {
        showPageToast(
          res?.ok ? (res.duplicate ? "已更新参考库条目" : "已收入 Octopus 参考库") : res?.error || "剪藏失败",
          Boolean(res?.ok),
          res?.ok ? payload.title.slice(0, 28) : undefined,
        );
      }
      sendResponse(res);
    });
    return true;
  }

  if (msg.type === "capture:selection") {
    const text = (msg.text ?? window.getSelection()?.toString() ?? "").trim();
    if (!text) {
      if (msg.showToast) showPageToast("没有选中文本", false);
      sendResponse({ ok: false, error: "没有选中文本" });
      return false;
    }
    const payload = buildSelectionPayload({
      text,
      userNotes: msg.userNotes,
      tags: msg.tags,
      starred: msg.starred,
    });
    chrome.runtime.sendMessage({ type: "capture:item", payload } satisfies RuntimeMessage, (res) => {
      if (msg.showToast) {
        showPageToast(
          res?.ok ? "已存为金句片段" : res?.error || "保存金句失败",
          Boolean(res?.ok),
          res?.ok ? `「${text.slice(0, 24)}…」` : undefined,
        );
      }
      sendResponse(res);
    });
    return true;
  }

  if (msg.type === "quick:capture") {
    const selected = window.getSelection()?.toString().trim() || "";
    if (selected.length >= 10) {
      const payload = buildSelectionPayload({ text: selected });
      chrome.runtime.sendMessage({ type: "capture:item", payload } satisfies RuntimeMessage, (res) => {
        showPageToast(
          res?.ok ? "快捷键已存为金句片段" : res?.error || "保存失败",
          Boolean(res?.ok),
          res?.ok ? `「${selected.slice(0, 24)}…」` : undefined,
        );
        sendResponse(res);
      });
      return true;
    }
    const kind = detectPageKind();
    if (kind === "xhs_blogger") {
      const blogger = extractXhsBlogger();
      if (!blogger) {
        showPageToast("未能识别当前博主主页", false);
        sendResponse({ ok: false, error: "未能识别当前博主主页" });
        return false;
      }
      chrome.runtime.sendMessage({ type: "capture:blogger", blogger, notes: [] } satisfies RuntimeMessage, (res) => {
        showPageToast(
          res?.ok ? `快捷键已订阅博主「${blogger.nickname}」` : res?.error || "订阅失败",
          Boolean(res?.ok),
        );
        sendResponse(res);
      });
      return true;
    }
    const base = collectPayload(kind);
    if (!base) {
      showPageToast("当前页不支持快速剪藏", false);
      sendResponse({ ok: false, error: "当前页不支持快速剪藏" });
      return false;
    }
    chrome.runtime.sendMessage({ type: "capture:item", payload: base } satisfies RuntimeMessage, (res) => {
      showPageToast(
        res?.ok ? (res.duplicate ? "快捷键已更新参考条目" : "快捷键已剪藏到参考库") : res?.error || "剪藏失败",
        Boolean(res?.ok),
        res?.ok ? base.title.slice(0, 28) : undefined,
      );
      sendResponse(res);
    });
    return true;
  }

  return false;
});
