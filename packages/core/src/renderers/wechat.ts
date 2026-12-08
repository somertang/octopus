/**
 * 公众号排版渲染（01 §2.3 排版阶段 / 02 §4.3）。
 *
 * 核心约束来自调研文档：公众号编辑器会**过滤 `<style>` 标签和 class 选择器**，
 * 所以「本地排好，一粘进后台样式全乱」是最大的痛点，解法是**全内联样式**。
 *
 * 因此本模块输出的是「片段」而不是网页：
 * - 没有 `<html>` / `<head>` / `<style>` / `<script>`
 * - 每一个可见元素都带 `style="..."`，不依赖任何 class
 * - 不使用 flex / grid / position / 伪元素 / CSS 变量（公众号会丢）
 * - 用 `<section>` 而不是 `<div>`（微信编辑器对 section 支持最稳）
 * - 表格用真实 `<table>` + 内联样式表达「卡片」，避免公众号把背景色等属性丢掉
 *
 * 参数面板改的都是这里的 Theme 字段，改完重新渲染即可，不需要动 Markdown。
 */

/** 一套排版主题。参数面板调的就是这些字段。 */
export type WechatTheme = {
  id: string;
  name: string;
  /** 一句话说明适合什么内容 */
  bestFor: string;
  /** 主色：标题、强调、编号 */
  primary: string;
  /** 正文色 */
  text: string;
  /** 次要文字色（注释、来源） */
  muted: string;
  /** 页面底色（公众号会渲染在最外层 section 上） */
  background: string;
  /** 卡片底色（引言、代码块、提示） */
  surface: string;
  /** 边框色 */
  border: string;
  /** 正文字号，px */
  fontSize: number;
  /** 行高，无单位倍数 */
  lineHeight: number;
  /** 段间距，px */
  paragraphGap: number;
  /** 左右边距，px */
  sidePadding: number;
  /** 强调方式 */
  emphasis: "bold-color" | "underline-color" | "marker";
  /** 标题风格 */
  headingStyle: "left-bar" | "centered-rule" | "numbered";
  /** 引用块风格 */
  quoteStyle: "left-border" | "card";
  /** 首行缩进：公众号长文常用 2em */
  indentFirstLine: boolean;
};

/**
 * 字体栈。
 *
 * 注意：这份字符串会被直接写进 `style="..."` 双引号属性里，
 * 所以字体名**只能用单引号**。用双引号会把属性提前截断，
 * 后面的 font-size / color 全部失效（实测会让整篇排版塌掉）。
 */
const BASE_FONT =
  "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

/** 预设主题。三个是调研里最常出现的风格取向。 */
export const WECHAT_THEMES: WechatTheme[] = [
  {
    id: "editorial-green",
    name: "绿卡片 · 教程清单",
    bestFor: "教程、清单、干货，条目多、要一眼看清结构",
    primary: "#0f766e",
    text: "#262626",
    muted: "#8c8c8c",
    background: "#ffffff",
    surface: "#f4f7f5",
    border: "#d7e3dd",
    fontSize: 16,
    lineHeight: 1.85,
    paragraphGap: 18,
    sidePadding: 12,
    emphasis: "marker",
    headingStyle: "left-bar",
    quoteStyle: "card",
    indentFirstLine: false,
  },
  {
    id: "editorial-red",
    name: "红标题 · 观点长文",
    bestFor: "观点、评论、情感长文，需要标题压住情绪",
    primary: "#be123c",
    text: "#2b2b2b",
    muted: "#8c8c8c",
    background: "#ffffff",
    surface: "#fdf6f7",
    border: "#ecd6da",
    fontSize: 17,
    lineHeight: 2,
    paragraphGap: 22,
    sidePadding: 10,
    emphasis: "bold-color",
    headingStyle: "centered-rule",
    quoteStyle: "left-border",
    indentFirstLine: true,
  },
  {
    id: "editorial-ink",
    name: "墨黑 · 极简沉稳",
    bestFor: "深度长文、方法论，弱化装饰、突出正文",
    primary: "#262626",
    text: "#333333",
    muted: "#999999",
    background: "#ffffff",
    surface: "#f7f7f7",
    border: "#e5e5e5",
    fontSize: 16,
    lineHeight: 1.9,
    paragraphGap: 20,
    sidePadding: 14,
    emphasis: "underline-color",
    headingStyle: "numbered",
    quoteStyle: "left-border",
    indentFirstLine: false,
  },
];

export const DEFAULT_WECHAT_THEME = WECHAT_THEMES[0]!;

export function themeParams(theme: WechatTheme): string {
  return [
    `fs=${theme.fontSize}`,
    `lh=${theme.lineHeight}`,
    `gap=${theme.paragraphGap}`,
    `pad=${theme.sidePadding}`,
    `emphasis=${theme.emphasis}`,
    `heading=${theme.headingStyle}`,
    `quote=${theme.quoteStyle}`,
    `indent=${theme.indentFirstLine ? 1 : 0}`,
  ].join("&");
}

// ---------- Markdown 解析（只覆盖公众号排版需要的子集） ----------

type Inline =
  | { t: "text"; v: string }
  | { t: "strong"; v: string }
  | { t: "em"; v: string }
  | { t: "code"; v: string }
  | { t: "link"; v: string; href: string };

type Block =
  | { t: "heading"; level: number; children: Inline[] }
  | { t: "paragraph"; children: Inline[] }
  | { t: "quote"; children: Inline[] }
  | { t: "list"; ordered: boolean; items: Inline[][] }
  | { t: "code"; lang: string; v: string }
  | { t: "hr" }
  | { t: "image"; src: string; alt: string };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 行内解析：只处理 **粗体**、*斜体*、`代码`、[文本](链接)。
 * 不处理嵌套组合（公众号长文里几乎用不到，过度解析反而出错）。
 */
export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const m of src.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ t: "text", v: src.slice(last, idx) });
    const tok = m[0];
    if (tok.startsWith("**")) {
      out.push({ t: "strong", v: tok.slice(2, -2) });
    } else if (tok.startsWith("`")) {
      out.push({ t: "code", v: tok.slice(1, -1) });
    } else if (tok.startsWith("[")) {
      const mm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/)!;
      out.push({ t: "link", v: mm[1]!, href: mm[2]! });
    } else {
      out.push({ t: "em", v: tok.slice(1, -1) });
    }
    last = idx + tok.length;
  }
  if (last < src.length) out.push({ t: "text", v: src.slice(last) });
  return out.length ? out : [{ t: "text", v: src }];
}

/** 块级解析：标题、段落、引用、列表、代码块、分隔线、图片。 */
export function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 代码块
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        buf.push(lines[i]!);
        i += 1;
      }
      i += 1; // 跳过结束围栏
      blocks.push({ t: "code", lang, v: buf.join("\n") });
      continue;
    }

    // 分隔线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ t: "hr" });
      i += 1;
      continue;
    }

    // 标题
    const h = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      blocks.push({
        t: "heading",
        level: h[1]!.length,
        children: parseInline(h[2]!.trim()),
      });
      i += 1;
      continue;
    }

    // 图片（独占一行）
    const img = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (img) {
      blocks.push({ t: "image", src: img[2]!.trim(), alt: img[1]!.trim() });
      i += 1;
      continue;
    }

    // 引用：连续的 > 行合并成一个块
    if (trimmed.startsWith(">")) {
      const buf: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        buf.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ t: "quote", children: parseInline(buf.join(" ").trim()) });
      continue;
    }

    // 列表：连续的 - / * / 1. 行
    const liFirst = trimmed.match(/^([-*]|\d+\.)\s+(.*)$/);
    if (liFirst) {
      const ordered = /\d+\./.test(liFirst[1]!);
      const items: Inline[][] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        const mm = cur.match(/^([-*]|\d+\.)\s+(.*)$/);
        if (!mm) break;
        // 有序/无序混写时以第一个为准，混写不常见
        if (ordered !== /\d+\./.test(mm[1]!)) break;
        items.push(parseInline(mm[2]!.trim()));
        i += 1;
      }
      blocks.push({ t: "list", ordered, items });
      continue;
    }

    // 普通段落：吃到空行或下一个块级标记
    const buf: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      const curTrim = cur.trim();
      if (!curTrim) break;
      if (/^(#{1,6}\s|>|```|!\[|-{3,}$|\*{3,}$|_{3,}$)/.test(curTrim)) break;
      if (/^([-*]|\d+\.)\s+/.test(curTrim)) break;
      buf.push(curTrim);
      i += 1;
    }
    if (buf.length) {
      blocks.push({ t: "paragraph", children: parseInline(buf.join(" ")) });
    }
  }

  return blocks;
}

// ---------- 内联样式生成 ----------

function inlineStyle(map: Record<string, string | number | undefined>): string {
  return Object.entries(map)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}:${v}`)
    .join(";");
}

function renderInline(nodes: Inline[], theme: WechatTheme): string {
  return nodes
    .map((n) => {
      if (n.t === "text") return escapeHtml(n.v);
      if (n.t === "code") {
        return `<code style="${inlineStyle({
          "font-family": "'SF Mono', Menlo, Consolas, monospace",
          "font-size": `${theme.fontSize - 2}px`,
          background: theme.surface,
          color: theme.primary,
          padding: "2px 5px",
          "border-radius": "3px",
          "word-break": "break-all",
        })}">${escapeHtml(n.v)}</code>`;
      }
      if (n.t === "link") {
        return `<a href="${escapeHtml(n.href)}" style="${inlineStyle({
          color: theme.primary,
          "text-decoration": "none",
          "border-bottom": `1px solid ${theme.primary}`,
        })}">${escapeHtml(n.v)}</a>`;
      }
      if (n.t === "em") {
        return `<em style="${inlineStyle({ "font-style": "italic" })}">${escapeHtml(n.v)}</em>`;
      }
      // strong：按主题的强调方式渲染
      if (theme.emphasis === "marker") {
        // 荧光笔效果。公众号会过滤 linear-gradient，所以不用渐变做「半高底色」，
        // 改用最稳的 background-color + 内边距，视觉上接近高亮笔。
        return `<span style="${inlineStyle({
          "font-weight": "600",
          background: hexAlpha(theme.primary, 0.14),
          color: theme.text,
          padding: "1px 3px",
          "border-radius": "2px",
        })}">${escapeHtml(n.v)}</span>`;
      }
      if (theme.emphasis === "underline-color") {
        return `<span style="${inlineStyle({
          "font-weight": "600",
          color: theme.text,
          "border-bottom": `2px solid ${hexAlpha(theme.primary, 0.5)}`,
        })}">${escapeHtml(n.v)}</span>`;
      }
      return `<span style="${inlineStyle({
        "font-weight": "600",
        color: theme.primary,
      })}">${escapeHtml(n.v)}</span>`;
    })
    .join("");
}

/** #rrggbb → rgba(...)，用于半透明强调底色。 */
function hexAlpha(hex: string, alpha: number): string {
  const m = hex.replace("#", "");
  if (m.length !== 6) return hex;
  const r = parseInt(m.slice(0, 2), 16);
  const g = parseInt(m.slice(2, 4), 16);
  const b = parseInt(m.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function renderHeading(block: { level: number; children: Inline[] }, theme: WechatTheme): string {
  const text = renderInline(block.children, theme);
  const lv = Math.min(block.level, 3);

  if (theme.headingStyle === "centered-rule") {
    return `<section style="${inlineStyle({
      "text-align": "center",
      margin: lv === 1 ? "34px 0 24px" : "28px 0 18px",
    })}"><span style="${inlineStyle({
      "font-size": lv === 1 ? "21px" : lv === 2 ? "18px" : "16px",
      "font-weight": "700",
      color: theme.primary,
      "letter-spacing": "0.5px",
    })}">${text}</span><section style="${inlineStyle({
      width: "32px",
      height: "2px",
      background: theme.primary,
      margin: "10px auto 0",
    })}"></section></section>`;
  }

  if (theme.headingStyle === "numbered") {
    return `<section style="${inlineStyle({
      margin: lv === 1 ? "32px 0 20px" : "26px 0 16px",
      "padding-left": "0",
    })}"><span style="${inlineStyle({
      "font-size": lv === 1 ? "20px" : "17px",
      "font-weight": "700",
      color: theme.text,
      "border-left": `4px solid ${theme.primary}`,
      "padding-left": "10px",
      display: "inline-block",
      "line-height": "1.3",
    })}">${text}</span></section>`;
  }

  // left-bar（默认）
  return `<section style="${inlineStyle({
    margin: lv === 1 ? "32px 0 20px" : "26px 0 16px",
    "border-left": `4px solid ${theme.primary}`,
    "padding-left": "12px",
  })}"><span style="${inlineStyle({
    "font-size": lv === 1 ? "20px" : lv === 2 ? "17px" : "16px",
    "font-weight": "700",
    color: theme.primary,
    "line-height": "1.4",
  })}">${text}</span></section>`;
}

function renderQuote(block: { children: Inline[] }, theme: WechatTheme): string {
  const body = renderInline(block.children, theme);

  if (theme.quoteStyle === "card") {
    return `<section style="${inlineStyle({
      background: theme.surface,
      border: `1px solid ${theme.border}`,
      "border-radius": "6px",
      padding: "14px 16px",
      margin: `0 0 ${theme.paragraphGap}px`,
    })}"><span style="${inlineStyle({
      "font-size": `${theme.fontSize - 1}px`,
      color: theme.muted,
      "line-height": theme.lineHeight,
    })}">${body}</span></section>`;
  }

  return `<section style="${inlineStyle({
    "border-left": `3px solid ${theme.primary}`,
    "padding-left": "14px",
    margin: `0 0 ${theme.paragraphGap}px`,
  })}"><span style="${inlineStyle({
    "font-size": `${theme.fontSize - 1}px`,
    color: theme.muted,
    "line-height": theme.lineHeight,
    "font-style": "normal",
  })}">${body}</span></section>`;
}

function renderBlock(block: Block, theme: WechatTheme): string {
  switch (block.t) {
    case "heading":
      return renderHeading(block, theme);

    case "paragraph": {
      return `<p style="${inlineStyle({
        "font-size": `${theme.fontSize}px`,
        "line-height": theme.lineHeight,
        color: theme.text,
        margin: `0 0 ${theme.paragraphGap}px`,
        "text-align": "justify",
        "text-indent": theme.indentFirstLine ? "2em" : undefined,
        "letter-spacing": "0.3px",
      })}">${renderInline(block.children, theme)}</p>`;
    }

    case "quote":
      return renderQuote(block, theme);

    case "list": {
      const items = block.items
        .map(
          (children, idx) => `<li style="${inlineStyle({
            "font-size": `${theme.fontSize}px`,
            "line-height": theme.lineHeight,
            color: theme.text,
            margin: "0 0 8px",
            "padding-left": "2px",
          })}">${
            block.ordered
              ? `<span style="${inlineStyle({
                  color: theme.primary,
                  "font-weight": "600",
                  "margin-right": "6px",
                })}">${idx + 1}.</span>`
              : ""
          }${renderInline(children, theme)}</li>`,
        )
        .join("");
      return `<${block.ordered ? "ol" : "ul"} style="${inlineStyle({
        margin: `0 0 ${theme.paragraphGap}px`,
        "padding-left": "22px",
        "list-style": block.ordered ? "none" : "disc",
      })}">${items}</${block.ordered ? "ol" : "ul"}>`;
    }

    case "code": {
      return `<section style="${inlineStyle({
        background: theme.surface,
        border: `1px solid ${theme.border}`,
        "border-radius": "6px",
        padding: "12px 14px",
        margin: `0 0 ${theme.paragraphGap}px`,
        overflow: "auto",
      })}"><pre style="${inlineStyle({
        margin: "0",
        "font-family": "'SF Mono', Menlo, Consolas, monospace",
        "font-size": `${theme.fontSize - 2}px`,
        "line-height": "1.6",
        color: theme.text,
        "white-space": "pre-wrap",
        "word-break": "break-all",
      })}">${escapeHtml(block.v)}</pre></section>`;
    }

    case "hr": {
      return `<section style="${inlineStyle({
        height: "1px",
        background: theme.border,
        margin: "26px 0",
      })}"></section>`;
    }

    case "image": {
      return `<section style="${inlineStyle({
        "text-align": "center",
        margin: `0 0 ${theme.paragraphGap}px`,
      })}"><img src="${escapeHtml(block.src)}" alt="${escapeHtml(block.alt)}" style="${inlineStyle({
        "max-width": "100%",
        height: "auto",
        display: "block",
        margin: "0 auto",
        "border-radius": "4px",
      })}" /></section>`;
    }

    default:
      return "";
  }
}

/**
 * 从成稿里抽出「真正要发布的正文」。
 *
 * 成稿产物是给人看的制作工件，前面常带一大段编辑元数据：
 * 期数、驱动引擎、字数、核心案例、标题候选池、摘要候选……
 * 这些直接粘进公众号是灾难，必须先剥掉。
 *
 * 剥离策略（按顺序，都是保守匹配，命中不到就保留原文）：
 * 1. 去掉 HTML 注释（`<!-- 配图建议位 … -->` 属于制作说明）
 * 2. 从「【正文】」标记之后开始取；没有标记则找「【题记】」之后
 * 3. 去掉开头的引用块（元数据都在这里）
 * 4. 去掉形如「### 【标题候选池】」这类整节
 */
export function extractPublishableBody(markdown: string): string {
  let text = markdown.replace(/<!--[\s\S]*?-->/g, "");

  const bodyMark = text.search(/^#*\s*【正文】\s*$/m);
  if (bodyMark >= 0) {
    text = text.slice(bodyMark).replace(/^#*\s*【正文】\s*$/m, "");
  } else {
    const preface = text.search(/^#*\s*【题记】\s*$/m);
    if (preface >= 0) text = text.slice(preface);
  }

  const lines = text.split("\n");
  let start = 0;
  while (start < lines.length) {
    const t = lines[start]!.trim();
    if (!t || t.startsWith(">") || t === "---") {
      start += 1;
      continue;
    }
    break;
  }
  text = lines.slice(start).join("\n");

  const junkHeading = /^#{1,6}\s*【?(标题候选池|摘要候选|配图资产|元数据)/;
  const kept: string[] = [];
  let skipping = false;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (/^#{1,6}\s/.test(t)) {
      skipping = junkHeading.test(t);
      if (skipping) continue;
    }
    if (!skipping) kept.push(line);
  }

  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 渲染为可直接粘贴进公众号的 HTML 片段。
 *
 * 最外层是一个 `<section>`：给它背景色和左右内边距，
 * 这样在公众号里也像一个「纸面」，而不像裸文本。
 */
export function renderWechatHtml(
  markdown: string,
  theme: WechatTheme,
  opts: { extract?: boolean } = {},
): string {
  // 默认先剥掉制作说明（期数/标题候选池/摘要候选/配图注释）
  const source = opts.extract === false ? markdown : extractPublishableBody(markdown);
  const blocks = parseBlocks(source);
  const body = blocks.map((b) => renderBlock(b, theme)).join("\n");

  return `<section style="${inlineStyle({
    "font-family": BASE_FONT,
    "font-size": `${theme.fontSize}px`,
    color: theme.text,
    background: theme.background,
    padding: `8px ${theme.sidePadding}px`,
    "letter-spacing": "0.3px",
    "word-break": "break-word",
  })}">${body}</section>`;
}

/** 渲染结果的体检：给前端显示「是否真的全内联」。 */
export type WechatHtmlAudit = {
  chars: number;
  inlineStyles: number;
  classAttrs: number;
  styleTags: number;
  scriptTags: number;
  /** 公众号会丢的写法（flex/grid/position/伪元素选择器） */
  risky: string[];
  ok: boolean;
};

export function auditWechatHtml(html: string): WechatHtmlAudit {
  const risky: string[] = [];
  if (/display\s*:\s*(flex|grid)/i.test(html)) risky.push("flex/grid 布局");
  if (/position\s*:\s*(fixed|sticky|absolute)/i.test(html)) risky.push("绝对定位");
  if (/::?(before|after)/i.test(html)) risky.push("伪元素选择器");
  if (/var\(--/i.test(html)) risky.push("CSS 变量");
  // style="..." 内部出现裸双引号 → 属性被提前截断，后面的样式全丢
  if (/style="[^"]*"[^>]*"[^>]*style=/i.test(html) || /style='[^']*'[^>]*'/i.test(html)) {
    risky.push("属性内嵌引号");
  }

  const audit: WechatHtmlAudit = {
    chars: html.length,
    inlineStyles: (html.match(/style="/g) ?? []).length,
    classAttrs: (html.match(/class="/g) ?? []).length,
    styleTags: (html.match(/<style/gi) ?? []).length,
    scriptTags: (html.match(/<script/gi) ?? []).length,
    risky,
    ok: false,
  };
  audit.ok = audit.classAttrs === 0 && audit.styleTags === 0 && audit.scriptTags === 0 && risky.length === 0;
  return audit;
}
