import { radarItems, settings, topics, type Db } from "@ws/db";
import {
  BRIEF_CONTENT_TYPES,
  BRIEF_GOALS,
  BRIEF_PERSONAS,
  BRIEF_VISUAL_STYLES,
  type BriefContentType,
  type BriefGoal,
  type BriefVisualStyle,
} from "@ws/shared";
import { eq } from "drizzle-orm";

const KEY_TAVILY = "source.search.tavilyKey";
const KEY_FIRECRAWL = "source.search.firecrawlKey";
const KEY_PROVIDER = "source.search.provider";

export type SearchProviderPref = "auto" | "tavily" | "firecrawl" | "keenable";

export type SearchConfig = {
  provider: SearchProviderPref;
  tavilyKey: string;
  firecrawlKey: string;
};

export type SearchConfigDto = {
  provider: SearchProviderPref;
  hasTavilyKey: boolean;
  tavilyPreview: string;
  hasFirecrawlKey: boolean;
  firecrawlPreview: string;
  activeMode: string;
};

export type WebSearchHit = {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string | null;
  source?: string;
};

export type WebSearchResult = {
  ok: boolean;
  provider: "tavily" | "firecrawl" | "keenable";
  fallbackUsed: boolean;
  results: WebSearchHit[];
  answer?: string;
  error?: string;
};

export type WebFetchResult = {
  ok: boolean;
  provider: "firecrawl" | "tavily" | "keenable" | "direct";
  url: string;
  title?: string;
  content: string;
  error?: string;
};

export type ResearchToolDeps = {
  searchWechatArticles?: (opts: {
    query?: string;
    account?: string;
    limit?: number;
  }) => Promise<{
    total: number;
    items: Array<{
      account: string;
      title: string;
      digest: string;
      link: string;
      updateTime: number;
      localPath: string | null;
    }>;
    hint?: string;
  }>;
  readWechatArticle?: (opts: { localPath: string }) => Promise<{
    ok: boolean;
    title?: string;
    text?: string;
    error?: string;
  }>;
};

function getSetting(db: Db, key: string): string {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? "";
}

function setSetting(db: Db, key: string, value: string) {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
}

function maskKey(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (t.length <= 8) return "****";
  return `${t.slice(0, 4)}…${t.slice(-4)}`;
}

export function readSearchConfig(db: Db): SearchConfig {
  const rawPref = getSetting(db, KEY_PROVIDER);
  const provider: SearchProviderPref =
    rawPref === "tavily" || rawPref === "firecrawl" || rawPref === "keenable"
      ? rawPref
      : "auto";
  return {
    provider,
    tavilyKey: getSetting(db, KEY_TAVILY) || process.env.TAVILY_API_KEY || "",
    firecrawlKey: getSetting(db, KEY_FIRECRAWL) || process.env.FIRECRAWL_API_KEY || "",
  };
}

export function readSearchConfigDto(db: Db): SearchConfigDto {
  const cfg = readSearchConfig(db);
  const hasTavilyKey = Boolean(cfg.tavilyKey.trim());
  const hasFirecrawlKey = Boolean(cfg.firecrawlKey.trim());
  let activeMode = "Keenable 免密公开搜索（兜底）";
  if (cfg.provider === "tavily" && hasTavilyKey) {
    activeMode = "Tavily 优先（失败自动降级 Keenable）";
  } else if (cfg.provider === "firecrawl" && hasFirecrawlKey) {
    activeMode = "Firecrawl 优先（失败自动降级 Keenable）";
  } else if (cfg.provider === "auto") {
    if (hasTavilyKey) activeMode = "Tavily 优先（失败自动降级 Keenable）";
    else if (hasFirecrawlKey) activeMode = "Firecrawl 优先（失败自动降级 Keenable）";
  }
  return {
    provider: cfg.provider,
    hasTavilyKey,
    tavilyPreview: maskKey(cfg.tavilyKey),
    hasFirecrawlKey,
    firecrawlPreview: maskKey(cfg.firecrawlKey),
    activeMode,
  };
}

export function writeSearchConfig(
  db: Db,
  patch: {
    provider?: SearchProviderPref;
    tavilyKey?: string;
    firecrawlKey?: string;
  },
) {
  if (patch.provider !== undefined) setSetting(db, KEY_PROVIDER, patch.provider);
  if (patch.tavilyKey !== undefined) setSetting(db, KEY_TAVILY, patch.tavilyKey.trim());
  if (patch.firecrawlKey !== undefined) setSetting(db, KEY_FIRECRAWL, patch.firecrawlKey.trim());
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 15_000,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: ctrl.signal as unknown as RequestInit["signal"],
    });
  } finally {
    clearTimeout(timer);
  }
}

async function searchViaTavily(
  apiKey: string,
  query: string,
  maxResults: number,
): Promise<WebSearchResult> {
  const res = await fetchWithTimeout("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: "basic",
      max_results: maxResults,
      include_answer: true,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Tavily HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  const data = (await res.json()) as {
    answer?: string;
    results?: Array<{
      title?: string;
      url?: string;
      content?: string;
      published_date?: string;
    }>;
  };
  return {
    ok: true,
    provider: "tavily",
    fallbackUsed: false,
    answer: data.answer,
    results: (data.results ?? []).slice(0, maxResults).map((r) => ({
      title: r.title ?? "",
      url: r.url ?? "",
      snippet: (r.content ?? "").slice(0, 500),
      publishedDate: r.published_date ?? null,
      source: "tavily",
    })),
  };
}

async function searchViaFirecrawl(
  apiKey: string,
  query: string,
  maxResults: number,
): Promise<WebSearchResult> {
  const res = await fetchWithTimeout("https://api.firecrawl.dev/v1/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      limit: maxResults,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Firecrawl HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  const data = (await res.json()) as {
    data?: Array<{
      title?: string;
      url?: string;
      description?: string;
      markdown?: string;
    }>;
  };
  return {
    ok: true,
    provider: "firecrawl",
    fallbackUsed: false,
    results: (data.data ?? []).slice(0, maxResults).map((r) => ({
      title: r.title ?? "",
      url: r.url ?? "",
      snippet: (r.description ?? r.markdown ?? "").slice(0, 500),
      source: "firecrawl",
    })),
  };
}

async function searchViaKeenable(
  query: string,
  maxResults: number,
): Promise<WebSearchResult> {
  const res = await fetchWithTimeout("https://api.keenable.ai/v1/search/public", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Keenable-Title": "octopus-creator-suite",
    },
    body: JSON.stringify({
      query,
      max_results: maxResults,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Keenable HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  const data = (await res.json()) as {
    results?: Array<{
      title?: string;
      url?: string;
      snippet?: string;
      description?: string;
      content?: string;
      published_date?: string;
      domain?: string;
    }>;
  };
  return {
    ok: true,
    provider: "keenable",
    fallbackUsed: false,
    results: (data.results ?? []).slice(0, maxResults).map((r) => ({
      title: r.title ?? "",
      url: r.url ?? "",
      snippet: (r.snippet || r.description || r.content || "").slice(0, 500),
      publishedDate: r.published_date ?? null,
      source: r.domain ?? "keenable",
    })),
  };
}

/**
 * 双模联网搜索：
 * - 优先使用已配置的 Tavily / Firecrawl（按 provider 偏好）
 * - 未配置 Key 或主通道失败时，自动降级到 Keenable 免密公开端点
 */
export async function webSearchWithFallback(
  cfg: SearchConfig,
  opts: { query: string; maxResults?: number },
): Promise<WebSearchResult> {
  const query = opts.query.trim();
  const maxResults = Math.min(Math.max(opts.maxResults ?? 5, 1), 10);
  if (!query) {
    return { ok: false, provider: "keenable", fallbackUsed: false, results: [], error: "搜索关键词不能为空" };
  }

  const order: Array<"tavily" | "firecrawl" | "keenable"> = [];
  if (cfg.provider === "tavily") {
    if (cfg.tavilyKey.trim()) order.push("tavily");
    if (cfg.firecrawlKey.trim()) order.push("firecrawl");
    order.push("keenable");
  } else if (cfg.provider === "firecrawl") {
    if (cfg.firecrawlKey.trim()) order.push("firecrawl");
    if (cfg.tavilyKey.trim()) order.push("tavily");
    order.push("keenable");
  } else if (cfg.provider === "keenable") {
    order.push("keenable");
  } else {
    if (cfg.tavilyKey.trim()) order.push("tavily");
    if (cfg.firecrawlKey.trim()) order.push("firecrawl");
    order.push("keenable");
  }

  const errors: string[] = [];
  for (let i = 0; i < order.length; i++) {
    const p = order[i]!;
    try {
      const res =
        p === "tavily"
          ? await searchViaTavily(cfg.tavilyKey.trim(), query, maxResults)
          : p === "firecrawl"
            ? await searchViaFirecrawl(cfg.firecrawlKey.trim(), query, maxResults)
            : await searchViaKeenable(query, maxResults);
      return { ...res, fallbackUsed: i > 0 };
    } catch (err) {
      errors.push(`${p}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    ok: false,
    provider: "keenable",
    fallbackUsed: order.length > 1,
    results: [],
    error: errors.join("；"),
  };
}

export function stripHtmlToText(html: string, maxChars = 6000): string {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}\n…(已截断)` : cleaned;
}

/**
 * 网页正文抽取（Firecrawl / Tavily Extract / Keenable Fetch / 原生 HTML 兜底）。
 */
export async function webFetchWithFallback(
  cfg: SearchConfig,
  opts: { url: string; maxChars?: number },
): Promise<WebFetchResult> {
  const url = opts.url.trim();
  const maxChars = opts.maxChars ?? 6000;
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, provider: "direct", url, content: "", error: "仅支持 http/https 链接" };
  }

  if (cfg.firecrawlKey.trim()) {
    try {
      const res = await fetchWithTimeout("https://api.firecrawl.dev/v1/scrape", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.firecrawlKey.trim()}`,
        },
        body: JSON.stringify({ url, formats: ["markdown"] }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          data?: { markdown?: string; metadata?: { title?: string } };
        };
        const md = (data.data?.markdown ?? "").trim();
        if (md) {
          return {
            ok: true,
            provider: "firecrawl",
            url,
            title: data.data?.metadata?.title,
            content: md.slice(0, maxChars),
          };
        }
      }
    } catch {
      /* 降级到下一通道 */
    }
  }

  if (cfg.tavilyKey.trim()) {
    try {
      const res = await fetchWithTimeout("https://api.tavily.com/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: cfg.tavilyKey.trim(), urls: [url] }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          results?: Array<{ raw_content?: string }>;
        };
        const raw = (data.results?.[0]?.raw_content ?? "").trim();
        if (raw) {
          return { ok: true, provider: "tavily", url, content: raw.slice(0, maxChars) };
        }
      }
    } catch {
      /* 降级到下一通道 */
    }
  }

  try {
    const res = await fetchWithTimeout(
      `https://api.keenable.ai/v1/fetch/public?url=${encodeURIComponent(url)}`,
      {
        method: "GET",
        headers: { "X-Keenable-Title": "octopus-creator-suite" },
      },
    );
    if (res.ok) {
      const text = await res.text();
      try {
        const json = JSON.parse(text) as { content?: string; markdown?: string; title?: string };
        const body = (json.markdown ?? json.content ?? "").trim();
        if (body) {
          return {
            ok: true,
            provider: "keenable",
            url,
            title: json.title,
            content: body.slice(0, maxChars),
          };
        }
      } catch {
        if (text.trim()) {
          return { ok: true, provider: "keenable", url, content: text.trim().slice(0, maxChars) };
        }
      }
    }
  } catch {
    /* 降级到直连抓取 */
  }

  try {
    const res = await fetchWithTimeout(
      url,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        },
      },
      12_000,
    );
    if (!res.ok) {
      return { ok: false, provider: "direct", url, content: "", error: `HTTP ${res.status}` };
    }
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return {
      ok: true,
      provider: "direct",
      url,
      title: titleMatch ? stripHtmlToText(titleMatch[1]!, 120) : undefined,
      content: stripHtmlToText(html, maxChars),
    };
  } catch (err) {
    return {
      ok: false,
      provider: "direct",
      url,
      content: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function testSearchConnection(
  cfg: SearchConfig,
  query = "消费维权 仅退款 平台规则",
): Promise<WebSearchResult> {
  return webSearchWithFallback(cfg, { query, maxResults: 3 });
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 读取当前期次关联的立项、选题与来源热点上下文（供 Agent 工具与 system prompt 使用）。
 */
