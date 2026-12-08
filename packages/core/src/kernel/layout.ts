/**
 * 公众号排版阶段（01 §2.3 / 02 §4.3 / M3）。
 *
 * 小红书没有独立排版步骤（图上文字由生图直出），所以本模块只服务公众号。
 *
 * 职责：
 * 1. 从成稿产物里取正文 Markdown
 * 2. 用主题渲染成全内联 HTML 片段
 * 3. 写回 `layout_html` 产物（版本化，可回退）
 *
 * 主题参数存在 settings 表里（key = `layout.theme.<account>`），
 * 不新建表：一套主题就是十几个数字和一个颜色串，用 settings 足够，
 * 也避免为「保存主题」单独加一张表和一次迁移。
 */

import { settings, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import type { AccountKey } from "@ws/shared";
import {
  DEFAULT_WECHAT_THEME,
  WECHAT_THEMES,
  auditWechatHtml,
  renderWechatHtml,
  themeParams,
  type WechatHtmlAudit,
  type WechatTheme,
} from "../renderers/wechat.js";

const KEY = (accountKey: AccountKey) => `layout.theme.${accountKey}`;

function readRaw(db: Db, accountKey: AccountKey): string | null {
  return db.select().from(settings).where(eq(settings.key, KEY(accountKey))).get()?.value ?? null;
}

function writeRaw(db: Db, accountKey: AccountKey, value: string) {
  db.insert(settings)
    .values({ key: KEY(accountKey), value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
}

/** 校验并补齐主题字段：面板只传改动的那几个，其余沿用预设。 */
function coerceTheme(input: Partial<WechatTheme> & { baseId?: string }): WechatTheme {
  const base =
    WECHAT_THEMES.find((t) => t.id === (input.baseId ?? input.id)) ?? DEFAULT_WECHAT_THEME;
  const merged: WechatTheme = { ...base, ...input, id: input.id ?? base.id };
  // 数值字段夹到合理区间，避免面板传进 999 号字把排版毁掉
  merged.fontSize = clamp(merged.fontSize, 12, 22);
  merged.lineHeight = clamp(merged.lineHeight, 1.2, 2.6);
  merged.paragraphGap = clamp(merged.paragraphGap, 6, 48);
  merged.sidePadding = clamp(merged.sidePadding, 0, 32);
  return merged;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export type LayoutThemeState = {
  /** 当前生效主题 */
  theme: WechatTheme;
  /** 用户自己保存的主题 */
  custom: WechatTheme[];
  /** 内置预设 */
  presets: WechatTheme[];
};

export function readLayoutTheme(db: Db, accountKey: AccountKey): LayoutThemeState {
  const raw = readRaw(db, accountKey);
  if (!raw) {
    return { theme: DEFAULT_WECHAT_THEME, custom: [], presets: WECHAT_THEMES };
  }
  try {
    const parsed = JSON.parse(raw) as {
      theme?: Partial<WechatTheme>;
      custom?: WechatTheme[];
    };
    return {
      theme: parsed.theme ? coerceTheme(parsed.theme) : DEFAULT_WECHAT_THEME,
      custom: Array.isArray(parsed.custom) ? parsed.custom.map((t) => coerceTheme(t)) : [],
      presets: WECHAT_THEMES,
    };
  } catch {
    return { theme: DEFAULT_WECHAT_THEME, custom: [], presets: WECHAT_THEMES };
  }
}

export function writeLayoutTheme(
  db: Db,
  accountKey: AccountKey,
  input: Partial<WechatTheme> & { baseId?: string },
): LayoutThemeState {
  const state = readLayoutTheme(db, accountKey);
  const theme = coerceTheme(input);
  writeRaw(db, accountKey, JSON.stringify({ theme, custom: state.custom }));
  return { ...state, theme };
}

/** 把当前主题存成一个命名主题，方便下次一键切回。 */
export function saveLayoutThemeAs(
  db: Db,
  accountKey: AccountKey,
  name: string,
): LayoutThemeState {
  const state = readLayoutTheme(db, accountKey);
  const trimmed = name.trim();
  if (!trimmed) throw new Error("主题名不能为空");

  const id = `custom-${Date.now().toString(36)}`;
  const saved: WechatTheme = { ...state.theme, id, name: trimmed };
  // 同名覆盖，避免存出五个「我的主题」
  const custom = [...state.custom.filter((t) => t.name !== trimmed), saved];
  writeRaw(db, accountKey, JSON.stringify({ theme: state.theme, custom }));
  return { ...state, custom };
}

export function deleteLayoutTheme(db: Db, accountKey: AccountKey, id: string): LayoutThemeState {
  const state = readLayoutTheme(db, accountKey);
  const custom = state.custom.filter((t) => t.id !== id);
  writeRaw(db, accountKey, JSON.stringify({ theme: state.theme, custom }));
  return { ...state, custom };
}

export type RenderLayoutResult = {
  html: string;
  audit: ReturnType<typeof auditWechatHtml>;
  theme: WechatTheme;
  artifactId: string | null;
  version: number | null;
};

// ---------- 临时渲染 ----------

/** 从成稿产物里取出正文 Markdown。 */
export function renderTempLayout(
  db: Db,
  opts: {
    markdown: string;
    accountKey: AccountKey;
    theme?: Partial<WechatTheme> & { baseId?: string };
  },
): RenderLayoutResult {
  const markdown = opts.markdown.trim();
  if (!markdown) throw new Error("先粘贴要排版的正文");
  const theme = opts.theme
    ? coerceTheme(opts.theme)
    : readLayoutTheme(db, opts.accountKey).theme;
  const html = renderWechatHtml(markdown, theme);
  return {
    html,
    audit: auditWechatHtml(html),
    theme,
    artifactId: null,
    version: null,
  };
}

/** 页面上要显示的排版参数摘要，让人一眼看出当前用的是哪套。 */
export function describeTheme(theme: WechatTheme): string {
  return `${theme.name} · ${theme.fontSize}px / ${theme.lineHeight} 行高 · ${themeParams(theme)}`;
}

/** 某个账号下所有可用主题（预设 + 自定义）。 */
export function availableThemes(db: Db, accountKey: AccountKey): WechatTheme[] {
  const state = readLayoutTheme(db, accountKey);
  return [...state.presets, ...state.custom];
}

/** 供路由使用：确认这条主题属于该账号（自定义主题 id 只在本人库里）。 */
export function findTheme(db: Db, accountKey: AccountKey, id: string): WechatTheme | null {
  return availableThemes(db, accountKey).find((t) => t.id === id) ?? null;
}
