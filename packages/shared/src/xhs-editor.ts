/**
 * 小红书编辑器共享引擎。
 *
 * 口径说明：
 * - 总字数 = 字符串 `length`（含换行、空格、标点、emoji 按 UTF-16 码元计）。
 * - 命中字数 = 所有命中敏感词的字符数之和（非重叠、最长优先）。
 * - 上限按平台各自规则：小红书标题 20 / 正文 1000；公众号标题 64 / 正文 20000。
 *
 * 本模块同时被前端编辑器（同步零延迟检测）与后端 qc（`@ws/core/rules.ts`）复用，
 * 保证「编辑器里看到的」与「质检报出来的」永远是同一套词库、同一套口径。
 */

/**
 * 各平台字数上限已统一收敛到 `getPlatformSpec(platform).textLimits`（见 index.ts 的
 * PlatformSpec）。本模块的字数统计函数只接收「上限」数字，不再自带平台口径，
 * 避免与 spec 层出现两套数据源。
 */

export type CharCount = {
  /** 已用字数 */
  used: number;
  /** 上限 */
  limit: number;
  /** 是否超出上限 */
  over: boolean;
  /** 剩余字数（不小于 0） */
  remaining: number;
};

function makeCount(used: number, limit: number): CharCount {
  return {
    used,
    limit,
    over: used > limit,
    remaining: Math.max(0, limit - used),
  };
}

/** 标题字数（传入上限；上限由 getPlatformSpec(platform).textLimits.title 提供）。 */
export function countTitleFor(
  text: string | null | undefined,
  limit: number,
): CharCount {
  return makeCount((text ?? "").length, limit);
}

/** 正文字数（传入上限；上限由 getPlatformSpec(platform).textLimits.body 提供）。 */
export function countBodyFor(
  text: string | null | undefined,
  limit: number,
): CharCount {
  return makeCount((text ?? "").length, limit);
}

/** 标题字数（小红书口径，上限 20，与 spec.xhs.textLimits.title 一致）。 */
export function countXhsTitle(text: string | null | undefined): CharCount {
  return countTitleFor(text, 20);
}

/** 正文字数（小红书口径，上限 1000，与 spec.xhs.textLimits.body 一致）。 */
export function countXhsBody(text: string | null | undefined): CharCount {
  return countBodyFor(text, 1000);
}

/* ------------------------------------------------------------------ */
/* 敏感词检测                                                          */
/* ------------------------------------------------------------------ */

export const SENSITIVE_CATEGORIES = [
  "general",
  "beauty",
  "food",
  "medical",
] as const;

export type SensitiveCategory = (typeof SENSITIVE_CATEGORIES)[number];

export const SENSITIVE_CATEGORY_LABELS: Record<SensitiveCategory, string> = {
  general: "通用",
  beauty: "美妆",
  food: "食品",
  medical: "医疗",
};

export type SensitiveHit = {
  /** 命中的词 */
  word: string;
  /** 所属分类 */
  category: SensitiveCategory;
  /** 在原文中的起始下标 */
  start: number;
  /** 在原文中的结束下标（不含） */
  end: number;
};

export type SensitiveSegment = {
  text: string;
  /** 该片段是否命中 */
  hit: boolean;
  /** 命中时的词 */
  word?: string;
  /** 命中时的分类 */
  category?: SensitiveCategory;
};

export type SensitiveReport = {
  /** 所有命中 */
  hits: SensitiveHit[];
  /** 命中字数（各命中词长度之和） */
  hitChars: number;
  /** 总字数 */
  totalChars: number;
  /** 命中字数占比（0~1，总字数为 0 时为 0） */
  ratio: number;
};

/** 词库表：分类 → 词数组。 */
export type SensitiveWordTable = Record<SensitiveCategory, string[]>;

/**
 * 扫描命中区间。
 *
 * 规则：
 * - 同一位置命中多个词时，取**最长**的那个（保证「全网最低价」优先于「最低价」）。
 * - 命中区间互不重叠；命中后从区间末尾继续扫描。
 * - 词条按 `startsWith` 匹配，大小写不敏感（英文词统一转小写比较）。
 */
function scanHits(text: string, categories: SensitiveCategory[], table: SensitiveWordTable): SensitiveHit[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const hits: SensitiveHit[] = [];
  let i = 0;
  while (i < text.length) {
    let best: { word: string; category: SensitiveCategory; len: number } | null = null;
    for (const cat of categories) {
      for (const raw of table[cat]) {
        if (!raw) continue;
        const w = raw.toLowerCase();
        if (best !== null && w.length <= best.len) continue;
        if (lower.startsWith(w, i)) {
          best = { word: raw, category: cat, len: w.length };
        }
      }
    }
    if (best) {
      hits.push({
        word: best.word,
        category: best.category,
        start: i,
        end: i + best.len,
      });
      i += best.len;
    } else {
      i += 1;
    }
  }
  return hits;
}

/** 同步检测敏感词（本地词库，零延迟）。 */
export function detectSensitive(
  text: string | null | undefined,
  categories: SensitiveCategory[],
  table: SensitiveWordTable,
): SensitiveReport {
  const src = text ?? "";
  const cats = categories.length > 0 ? categories : (["general"] as SensitiveCategory[]);
  const hits = scanHits(src, cats, table);
  const hitChars = hits.reduce((sum, h) => sum + (h.end - h.start), 0);
  const totalChars = src.length;
  return {
    hits,
    hitChars,
    totalChars,
    ratio: totalChars > 0 ? hitChars / totalChars : 0,
  };
}

/** 把文本切成「普通 / 命中」交替的片段，供前端直接渲染标红。 */
export function segmentSensitive(
  text: string | null | undefined,
  categories: SensitiveCategory[],
  table: SensitiveWordTable,
): SensitiveSegment[] {
  const src = text ?? "";
  const report = detectSensitive(src, categories, table);
  if (report.hits.length === 0) {
    return src.length > 0 ? [{ text: src, hit: false }] : [];
  }
  const segments: SensitiveSegment[] = [];
  let cursor = 0;
  for (const h of report.hits) {
    if (h.start > cursor) {
      segments.push({ text: src.slice(cursor, h.start), hit: false });
    }
    segments.push({
      text: src.slice(h.start, h.end),
      hit: true,
      word: h.word,
      category: h.category,
    });
    cursor = h.end;
  }
  if (cursor < src.length) {
    segments.push({ text: src.slice(cursor), hit: false });
  }
  return segments;
}

/* ------------------------------------------------------------------ */
/* 一键复制（保空行）                                                  */
/* ------------------------------------------------------------------ */

/**
 * 复制前的文本归一化。
 *
 * 关键：不能直接 `text.trim()`——会吃掉首尾空行；也不能用
 * `replace(/\n{3,}/g, "\n\n")` 这类粗暴归一——那会破坏作者有意的分段。
 * 这里只做两件事：
 * 1. 统一换行符（\r\n → \n），避免 Windows 粘贴后复制出乱码；
 * 2. 去掉首尾的**多余**空行，保留正文内部所有空行。
 */
export function normalizeForCopy(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\n+$/, "");
}

/* ------------------------------------------------------------------ */
/* 外部检测服务适配层                                                  */
/* ------------------------------------------------------------------ */

export type ExternalSensitiveRequest = {
  text: string;
  categories: SensitiveCategory[];
};

export type ExternalSensitiveResponse = {
  /** 外部服务返回的命中词列表（服务需自行保证顺序与位置语义） */
  hits: Array<{ word: string; category: SensitiveCategory; start: number; end: number }>;
};

export type SensitiveProvider = {
  readonly id: string;
  /** 本地同步检测的结果（外部服务不可用时作为兜底） */
  detectLocal(text: string, categories: SensitiveCategory[]): SensitiveReport;
  /**
   * 完整检测。外部服务不可用时自动降级为本地检测，不抛错。
   */
  detect(
    text: string,
    categories: SensitiveCategory[],
  ): Promise<SensitiveReport>;
};

export type ExternalSensitiveConfig = {
  /** 服务地址，例如 https://api.example.com/v1/sensitive */
  endpoint: string;
  /** 鉴权 token；不进日志、不写前端 */
  token?: string;
  /** 请求超时（毫秒），默认 8000 */
  timeoutMs?: number;
};

/**
 * 本地词库检测器（默认）。
 *
 * `external` 非空时会先尝试外部服务，失败则静默降级为本地检测。
 * 这样既满足「预留外部 API 适配层」，又不让网络故障影响编辑体验。
 *
 * 说明：本包是纯 TS 库（`lib: ES2022`，无 DOM），因此通过 `globalThis` 索引
 * 取 `fetch` / `AbortController` / `setTimeout`，不把 DOM 全局类型引入共享层。
 */
export function createSensitiveProvider(
  table: SensitiveWordTable,
  external?: ExternalSensitiveConfig | null,
): SensitiveProvider {
  const detectLocal = (text: string, categories: SensitiveCategory[]): SensitiveReport =>
    detectSensitive(text, categories, table);

  return {
    id: external?.endpoint ? "external+local" : "local",
    detectLocal,
    async detect(text, categories) {
      if (!external?.endpoint) return detectLocal(text, categories);
      const g = globalThis as unknown as {
        fetch?: (
          input: string,
          init?: {
            method?: string;
            headers?: Record<string, string>;
            body?: string;
            signal?: unknown;
          },
        ) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
        AbortController?: new () => { abort(): void; signal: unknown };
        setTimeout?: (fn: () => void, ms: number) => unknown;
        clearTimeout?: (handle: unknown) => void;
      };
      const doFetch = g.fetch;
      const AC = g.AbortController;
      if (!doFetch || !AC || !g.setTimeout || !g.clearTimeout) {
        // 运行环境缺少 fetch（如旧 Node），直接走本地检测
        return detectLocal(text, categories);
      }
      const controller = new AC();
      const timer = g.setTimeout(() => controller.abort(), external.timeoutMs ?? 8000);
      try {
        const res = await doFetch(external.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(external.token ? { authorization: `Bearer ${external.token}` } : {}),
          },
          body: JSON.stringify({ text, categories } satisfies ExternalSensitiveRequest),
          signal: controller.signal,
        });
        if (!res.ok) return detectLocal(text, categories);
        const data = (await res.json()) as ExternalSensitiveResponse;
        if (!Array.isArray(data?.hits)) return detectLocal(text, categories);
        const hits = data.hits.filter(
          (h) =>
            typeof h?.word === "string" &&
            typeof h?.start === "number" &&
            typeof h?.end === "number" &&
            h.start >= 0 &&
            h.end <= text.length &&
            h.end > h.start,
        );
        const hitChars = hits.reduce((sum, h) => sum + (h.end - h.start), 0);
        return {
          hits,
          hitChars,
          totalChars: text.length,
          ratio: text.length > 0 ? hitChars / text.length : 0,
        };
      } catch {
        // 网络异常 / 超时 / 解析失败 → 降级本地检测
        return detectLocal(text, categories);
      } finally {
        g.clearTimeout(timer);
      }
    },
  };
}
