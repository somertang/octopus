/**
 * 热点雷达抓取层（TS 版 Horizon，03 §10.2 采集方式）。
 *
 * 与文档 §10.2 的差异：文档写「微博、抖音用无头浏览器读公开页面」，
 * 实测这四个平台都有可直接用的 JSON 接口，不需要浏览器：
 * - 微博 https://weibo.com/ajax/side/hotSearch
 * - 知乎 https://api.zhihu.com/topstory/hot-list
 * - 百度 https://top.baidu.com/api/board?platform=wise&tab=realtime
 * - 抖音 https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/
 *
 * Tophub 已被反爬（非浏览器请求稳定 403），第一批不接，改用 RSS 补媒体源。
 * Twitter / Reddit 海外源通过 Apify 托管采集，抵御严密反爬风控。
 */

import * as cheerio from "cheerio";
import { XMLParser } from "fast-xml-parser";
import { fetchTwitterViaApify, fetchRedditViaApify } from "./apify.js";

/**
 * 已接入的来源类型。
 *
 * 豆瓣被排除：rexxar 接口现在要求 apiKey（实测 400 invalid_request_1284 /
 * 403 invalid_apikey），不是稳定公开接口，不接。
 * GitHub「Trending」没有官方 API，改为直接解析 github.com/trending 页面
 * （实测 200，16 个 article.Box-row），拿到的是真实「今日涨星榜」。
 * 36氪（feed 与 gateway API 均被反爬）、财联社（仅 __NEXT_DATA__）暂不接，
 * 避免新增必然失败的默认源。
 */
export type RadarKind =
  | "weibo"
  | "zhihu"
  | "baidu"
  | "douyin"
  | "toutiao"
  | "bilibili"
  | "juejin"
  | "tieba"
  | "v2ex"
  | "hackernews"
  | "github"
  | "smzdm"
  | "thepaper"
  | "rss"
  | "tophub"
  | "twitter"
  | "reddit";

export type RawRadarItem = {
  /** 源内唯一 id，用于同源去重 */
  sourceId: string;
  title: string;
  url: string;
  rank: number | null;
  heat: string | null;
  /** 源侧补充描述：热度、排名、摘要等 */
  excerpt: string | null;
};

export type FetchOneResult = {
  items: RawRadarItem[];
  /** success | empty | failure */
  status: "success" | "empty" | "failure";
  error: string | null;
};

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** 统一超时与 UA；失败只返回诊断，不抛错，避免一个源拖垮整轮抓取。 */
async function getJson(
  url: string,
  init: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept: "application/json, text/plain, */*",
        "accept-language": "zh-CN,zh;q=0.9",
        ...init.headers,
      },
      // core 的 lib 是 ES2022（不引入 DOM），Node 与 fetch 类型各声明了一份
      // AbortSignal，结构一致但名义类型不同；运行期仍是同一个 signal。
      signal: controller.signal as unknown as AbortSignal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

async function getText(
  url: string,
  init: { timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept:
          "text/html,application/xhtml+xml,application/rss+xml,application/xml,text/xml,*/*",
        "accept-language": "zh-CN,zh;q=0.9",
        ...init.headers,
      },
      // core 的 lib 是 ES2022（不引入 DOM），Node 与 fetch 类型各声明了一份
      // AbortSignal，结构一致但名义类型不同；运行期仍是同一个 signal。
      signal: controller.signal as unknown as AbortSignal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj {
  return v && typeof v === "object" ? (v as Obj) : {};
}
function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function asStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/**
 * id 类字段：接口里同一含义的 id 有的是字符串（掘金 content_id）、
 * 有的是数字（贴吧 topic_id、HN item id）。只用 asStr 会得到空串，
 * 导致 URL 退化到首页、sourceId 全部撞成同一个键。
 */
function asId(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

// ---------- 微博热搜 ----------

/** 微博热搜：/ajax/side/hotSearch 的 realtime 列表，含热度与排名。 */
async function fetchWeibo(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson("https://weibo.com/ajax/side/hotSearch", {
      headers: { referer: "https://weibo.com/" },
    }),
  );
  const list = asArr(asObj(json.data).realtime);
  const items: RawRadarItem[] = [];
  for (const raw of list) {
    if (items.length >= limit) break;
    const e = asObj(raw);
    const word = asStr(e.word) || asStr(e.note);
    if (!word) continue;
    // 广告位没有 realpos，直接跳过
    const rank = typeof e.realpos === "number" && e.realpos > 0 ? e.realpos : null;
    if (rank == null) continue;
    const hit = typeof e.num === "number" ? e.num : null;
    items.push({
      sourceId: `weibo:${word}`,
      title: word,
      // 微博搜索页对热词可用
      url: `https://s.weibo.com/weibo?q=${encodeURIComponent(`#${word}#`)}`,
      rank,
      heat: hit != null ? `${hit}` : null,
      excerpt: hit != null ? `微博热度 ${hit}` : null,
    });
  }
  return items;
}

// ---------- 知乎热榜 ----------

/**
 * 知乎热榜：返回 30 条，detail_text 形如「531 万热度」。
 * 注意 target.id 是大整数（19 位），JS 已丢精度，
 * 所以问题 ID 从 card_id（形如 `Q_2107769225699746266`）里取。
 */
async function fetchZhihu(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson("https://api.zhihu.com/topstory/hot-list", {
      headers: {
        "user-agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
      },
    }),
  );
  const list = asArr(json.data);
  const items: RawRadarItem[] = [];
  for (const raw of list) {
    if (items.length >= limit) break;
    const e = asObj(raw);
    const target = asObj(e.target);
    const title = asStr(target.title);
    if (!title) continue;
    const cardId = asStr(e.card_id).replace(/^Q_/, "");
    const rawId = asStr(target.id);
    const questionId = cardId || rawId;
    if (!questionId) continue;
    const heat = asStr(e.detail_text) || null;
    const excerpt = asStr(target.excerpt) || null;
    items.push({
      sourceId: `zhihu:${questionId}`,
      title,
      url: `https://www.zhihu.com/question/${questionId}`,
      rank: items.length + 1,
      heat,
      excerpt: [heat ? `【热度】${heat}` : "", excerpt].filter(Boolean).join("\n") || null,
    });
  }
  return items;
}

// ---------- 百度热搜 ----------

/** 百度热榜：cards[0].content[0].content 是实时榜单，带 hotTag 与指数。 */
async function fetchBaidu(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson("https://top.baidu.com/api/board?platform=wise&tab=realtime", {
      headers: { referer: "https://top.baidu.com/" },
    }),
  );
  const cards = asArr(asObj(json.data).cards);
  const inner = asArr(asObj(asArr(cards)[0]).content);
  const list = asArr(asObj(asArr(inner)[0]).content);
  const items: RawRadarItem[] = [];
  let rank = 0;
  for (const raw of list) {
    const e = asObj(raw);
    const word = asStr(e.word);
    if (!word) continue;
    rank += 1;
    if (items.length >= limit) break;
    const heat =
      asStr(e.hotScore) ||
      asStr(asObj(e.hotTagImg).word) ||
      (typeof e.hotScore === "number" ? String(e.hotScore) : "");
    items.push({
      sourceId: `baidu:${word}`,
      title: word,
      url: asStr(e.url) || `https://www.baidu.com/s?wd=${encodeURIComponent(word)}`,
      rank,
      heat: heat || null,
      excerpt: e.isTop === true ? "置顶" : null,
    });
  }
  return items;
}

// ---------- 抖音热榜 ----------

/** 抖音热榜：word_list，带 hot_value。 */
async function fetchDouyin(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson(
      "https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/",
    ),
  );
  const list = asArr(json.word_list);
  const items: RawRadarItem[] = [];
  let rank = 0;
  for (const raw of list) {
    const e = asObj(raw);
    const word = asStr(e.word);
    if (!word) continue;
    rank += 1;
    if (items.length >= limit) break;
    const hv = typeof e.hot_value === "number" ? e.hot_value : null;
    items.push({
      sourceId: `douyin:${word}`,
      title: word,
      url: `https://www.douyin.com/search/${encodeURIComponent(word)}`,
      rank,
      heat: hv != null ? String(hv) : null,
      excerpt: hv != null ? `抖音热度 ${hv}` : null,
    });
  }
  return items;
}

// ---------- 今日头条热榜 ----------

/** 今日头条：hot-board 的 data 数组，带 HotValue 与 ClusterIdStr。 */
async function fetchToutiao(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson("https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc", {
      headers: { referer: "https://www.toutiao.com/" },
    }),
  );
  const list = asArr(json.data);
  const items: RawRadarItem[] = [];
  let rank = 0;
  for (const raw of list) {
    const e = asObj(raw);
    const title = asStr(e.Title);
    if (!title) continue;
    rank += 1;
    if (items.length >= limit) break;
    const hv = asStr(e.HotValue);
    const id = asStr(e.ClusterIdStr);
    items.push({
      sourceId: `toutiao:${id || title}`,
      title,
      // 榜单自带的 Url 带一长串统计参数，统一用 trending 短链
      url: id ? `https://www.toutiao.com/trending/${id}/` : asStr(e.Url),
      rank,
      heat: hv || null,
      excerpt: hv ? `头条热度 ${hv}` : null,
    });
  }
  return items;
}

// ---------- B 站热搜 ----------

/** B 站热搜：data.trending.list，核心字段是 keyword 与 heat_score。 */
async function fetchBilibili(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson(
      "https://api.bilibili.com/x/web-interface/search/square?limit=30",
      { headers: { referer: "https://www.bilibili.com/" } },
    ),
  );
  const trending = asObj(asObj(json.data).trending);
  const list = asArr(trending.list);
  const items: RawRadarItem[] = [];
  let rank = 0;
  for (const raw of list) {
    const e = asObj(raw);
    const word = asStr(e.keyword) || asStr(e.show_name);
    if (!word) continue;
    rank += 1;
    if (items.length >= limit) break;
    const hs = typeof e.heat_score === "number" ? e.heat_score : null;
    items.push({
      sourceId: `bilibili:${word}`,
      title: word,
      url: `https://search.bilibili.com/all?keyword=${encodeURIComponent(word)}`,
      rank,
      heat: hs != null ? String(hs) : null,
      excerpt: hs != null ? `B站热度 ${hs}` : null,
    });
  }
  return items;
}

// ---------- 掘金热榜 ----------

/** 掘金热榜：data[].content，标题在 content.title，热度在 content_counter.hot_rank。 */
async function fetchJuejin(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson("https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot", {
      headers: { referer: "https://juejin.cn/" },
    }),
  );
  const list = asArr(json.data);
  const items: RawRadarItem[] = [];
  let rank = 0;
  for (const raw of list) {
    const e = asObj(raw);
    const content = asObj(e.content);
    const title = asStr(content.title);
    if (!title) continue;
    rank += 1;
    if (items.length >= limit) break;
    const id = asStr(content.content_id);
    const counter = asObj(e.content_counter);
    const hot = typeof counter.hot_rank === "number" ? counter.hot_rank : null;
    const view = typeof counter.view === "number" ? counter.view : null;
    items.push({
      sourceId: `juejin:${id || title}`,
      title,
      // 掘金的文章页是 /post/{content_id}
      url: id ? `https://juejin.cn/post/${id}` : "https://juejin.cn/",
      rank,
      heat: hot != null ? String(hot) : null,
      excerpt: [hot != null ? `掘金热度 ${hot}` : "", view != null ? `阅读 ${view}` : ""]
        .filter(Boolean)
        .join(" · ") || null,
    });
  }
  return items;
}

// ---------- 贴吧热榜 ----------

/** 贴吧热榜：data.bang_topic.topic_list，带 topic_name 与 abstract。 */
async function fetchTieba(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson("https://tieba.baidu.com/hottopic/browse/topicList", {
      headers: { referer: "https://tieba.baidu.com/" },
    }),
  );
  const list = asArr(asObj(asObj(json.data).bang_topic).topic_list);
  const items: RawRadarItem[] = [];
  let rank = 0;
  for (const raw of list) {
    const e = asObj(raw);
    const title = asStr(e.topic_name);
    if (!title) continue;
    rank += 1;
    if (items.length >= limit) break;
    const id = asId(e.topic_id);
    const desc = asStr(e.abstract) || asStr(e.topic_desc);
    items.push({
      sourceId: `tieba:${id || title}`,
      title,
      url: id
        ? `https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=${id}`
        : "https://tieba.baidu.com/",
      rank,
      heat: null,
      // 贴吧摘要常常只是标题重复，去掉
      excerpt: desc && desc !== title ? desc.slice(0, 200) : null,
    });
  }
  return items;
}

// ---------- V2EX 热门 ----------

/** V2EX 热门主题：顶层就是数组，含 title/url/replies。 */
async function fetchV2ex(limit: number): Promise<RawRadarItem[]> {
  const json = await getJson("https://www.v2ex.com/api/topics/hot.json");
  const list = asArr(json);
  const items: RawRadarItem[] = [];
  let rank = 0;
  for (const raw of list) {
    const e = asObj(raw);
    const title = asStr(e.title);
    if (!title) continue;
    rank += 1;
    if (items.length >= limit) break;
    const replies = typeof e.replies === "number" ? e.replies : null;
    items.push({
      sourceId: `v2ex:${asId(e.id) || title}`,
      title,
      url: asStr(e.url) || "https://www.v2ex.com/",
      rank,
      heat: replies != null ? String(replies) : null,
      excerpt: replies != null ? `${replies} 条回复` : null,
    });
  }
  return items;
}

// ---------- Hacker News ----------

/**
 * HN 榜单：优先单次抓 frontpage RSS（1 个请求拿全榜单，带分数与评论数），
 * 失败才退回官方 topstories + 并发取 item（最多 41 次请求）。
 * 用 RSS 做主路径，避免每分钟对 Firebase 发几十个请求。
 */
async function fetchHackerNews(limit: number): Promise<RawRadarItem[]> {
  try {
    const rss = await fetchRss("https://hnrss.org/frontpage", limit);
    if (rss.length) {
      // hnrss 的 description 全是 "Article URL / Comments URL / Points / # Comments"，
      // 除了分数与评论数没有正文，所以只提这两项当热度与摘要，不展示噪声。
      return rss.map((it, i) => {
        const raw = it.excerpt ?? "";
        const points = /Points:\s*(\d+)/i.exec(raw)?.[1] ?? null;
        const comments = /#\s*Comments:\s*(\d+)/i.exec(raw)?.[1] ?? null;
        const author = /作者：(.+)/.exec(raw)?.[1]?.trim() ?? "";
        return {
          ...it,
          sourceId: `hn:${it.url}`,
          rank: i + 1,
          heat: points,
          excerpt:
            [
              points ? `HN ${points} 分` : "",
              comments ? `${comments} 条讨论` : "",
              author ? `作者：${author}` : "",
            ]
              .filter(Boolean)
              .join(" · ") || null,
        };
      });
    }
  } catch {
    // 落到官方 API 兜底
  }

  const ids = asArr(await getJson("https://hacker-news.firebaseio.com/v0/topstories.json"));
  const wanted = ids.slice(0, Math.min(Math.max(limit, 10), 40));
  const details = await Promise.all(
    wanted.map(async (id) => {
      try {
        return asObj(await getJson(`https://hacker-news.firebaseio.com/v0/item/${String(id)}.json`));
      } catch {
        return null;
      }
    }),
  );
  const rows = details
    .filter((d): d is Obj => d != null)
    .map((d) => ({
      id: asId(d.id),
      title: asStr(d.title),
      url: asStr(d.url) || (asStr(d.id) ? `https://news.ycombinator.com/item?id=${asStr(d.id)}` : ""),
      score: typeof d.score === "number" ? d.score : 0,
      comments: typeof d.descendants === "number" ? d.descendants : null,
      time: typeof d.time === "number" ? d.time : null,
    }))
    .filter((r) => r.title && r.url)
    .sort((a, b) => b.score - a.score);

  const items: RawRadarItem[] = [];
  for (const r of rows) {
    if (items.length >= limit) break;
    items.push({
      sourceId: `hn:${r.id}`,
      title: r.title,
      url: r.url,
      rank: items.length + 1,
      heat: String(r.score),
      excerpt: [
        `HN ${r.score} 分`,
        r.comments != null ? `${r.comments} 条讨论` : "",
        r.time ? `发布于 ${new Date(r.time * 1000).toISOString().slice(0, 10)}` : "",
      ]
        .filter(Boolean)
        .join(" · ") || null,
    });
  }
  return items;
}

// ---------- GitHub 热门 ----------

/**
 * GitHub Trending：直接解析 github.com/trending 页面。
 * 页面每项是一个 article.Box-row，标题在 h2 a[href]，
 * 今日涨星在 span.d-inline-block.float-sm-right（形如 "1,234 stars today"）。
 * 失败才退回 search/repositories（近 7 天新建项目近似）。
 */
async function fetchGithub(limit: number): Promise<RawRadarItem[]> {
  try {
    const html = await getText("https://github.com/trending", {
      headers: { referer: "https://github.com/" },
    });
    const $ = cheerio.load(html);
    const items: RawRadarItem[] = [];
    $("article.Box-row").each((_, el) => {
      if (items.length >= limit) return false;
      const $el = $(el);
      const href = $el.find("h2 a").attr("href")?.trim() ?? "";
      const full = href.replace(/^\//, "");
      if (!full) return;
      const title = full;
      const desc = $el.find("p").first().text().replace(/\s+/g, " ").trim();
      const lang = $el.find('[itemprop="programmingLanguage"]').first().text().trim();
      const starsTodayText = $el
        .find("span.d-inline-block.float-sm-right")
        .first()
        .text()
        .replace(/\s+/g, " ")
        .trim();
      const starsToday = /([\d,]+)\s*stars?\s*today/i.exec(starsTodayText)?.[1] ?? null;
      const totalStars = $el
        .find('a[href$="/stargazers"]')
        .first()
        .text()
        .replace(/[^\d,]/g, "")
        .trim();
      items.push({
        sourceId: `github:${full}`,
        title,
        url: `https://github.com/${full}`,
        rank: items.length + 1,
        heat: starsToday ? starsToday.replace(/,/g, "") : totalStars || null,
        excerpt:
          [
            desc.slice(0, 180),
            starsToday ? `今日 +${starsToday} stars` : "",
            totalStars ? `总计 ${totalStars} stars` : "",
            lang,
          ]
            .filter(Boolean)
            .join(" · ") || null,
      });
    });
    if (items.length) return items;
  } catch {
    // 页面改版或限流时退回 API
  }

  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    referer: "https://github.com/",
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) headers.authorization = `Bearer ${token}`;
  const json = asObj(
    await getJson(
      `https://api.github.com/search/repositories?q=created:>${since}&sort=stars&order=desc&per_page=${Math.min(limit, 30)}`,
      { headers },
    ),
  );
  const list = asArr(json.items);
  const items: RawRadarItem[] = [];
  for (const raw of list) {
    const e = asObj(raw);
    const full = asStr(e.full_name);
    if (!full) continue;
    if (items.length >= limit) break;
    const stars = typeof e.stargazers_count === "number" ? e.stargazers_count : null;
    const desc = asStr(e.description);
    const created = asStr(e.created_at).slice(0, 10);
    items.push({
      sourceId: `github:${full}`,
      title: full,
      url: asStr(e.html_url) || `https://github.com/${full}`,
      rank: items.length + 1,
      heat: stars != null ? String(stars) : null,
      excerpt: [
        desc.slice(0, 180),
        stars != null ? `${stars} stars` : "",
        created ? `创建于 ${created}（近 7 天新建项目，非今日涨星）` : "",
        asStr(e.language),
      ]
        .filter(Boolean)
        .join(" · ") || null,
    });
  }
  return items;
}

// ---------- 什么值得买（消费好价榜） ----------

/**
 * 什么值得买热门：post.smzdm.com/hot_1/ 页面 #feed-main-list .z-feed-title。
 * 这是国内消费避坑/好价类选题最贴合的公开源。
 *
 * 注意：实测带 referer 反而被反爬拦截（返回 ~1.7KB 空壳），
 * 只用 UA + accept 才能拿到完整页面（~476KB），所以这里不设 referer。
 */
async function fetchSmzdm(limit: number): Promise<RawRadarItem[]> {
  const html = await getText("https://post.smzdm.com/hot_1/");
  const $ = cheerio.load(html);
  const items: RawRadarItem[] = [];
  $("#feed-main-list .z-feed-title a").each((_, el) => {
    if (items.length >= limit) return false;
    const $a = $(el);
    const url = $a.attr("href")?.trim() ?? "";
    const title = $a.text().replace(/\s+/g, " ").trim();
    if (!title || !url) return;
    items.push({
      sourceId: `smzdm:${url}`,
      title,
      url,
      rank: items.length + 1,
      heat: null,
      excerpt: null,
    });
  });
  return items;
}

// ---------- 澎湃新闻热榜 ----------

/**
 * 澎湃热榜：cache.thepaper.cn/contentapi/wwwIndex/rightSidebar 的 data.hotNews。
 * 带 pubTime（相对时间）、praiseTimes（点赞）与 nodeInfo.name（栏目）。
 */
async function fetchThepaper(limit: number): Promise<RawRadarItem[]> {
  const json = asObj(
    await getJson("https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar", {
      headers: { referer: "https://www.thepaper.cn/" },
    }),
  );
  const list = asArr(asObj(json.data).hotNews);
  const items: RawRadarItem[] = [];
  for (const raw of list) {
    if (items.length >= limit) break;
    const e = asObj(raw);
    const title = asStr(e.name);
    const contId = asStr(e.contId);
    if (!title || !contId) continue;
    const node = asObj(e.nodeInfo);
    const praise = asStr(e.praiseTimes);
    items.push({
      sourceId: `thepaper:${contId}`,
      title,
      url: `https://www.thepaper.cn/newsDetail_forward_${contId}`,
      rank: items.length + 1,
      heat: praise || null,
      excerpt:
        [
          asStr(node.name) ? `栏目：${asStr(node.name)}` : "",
          asStr(e.pubTime),
          praise ? `${praise} 赞` : "",
        ]
          .filter(Boolean)
          .join(" · ") || null,
    });
  }
  return items;
}

// ---------- RSS ----------

/** 去标签、解实体、压空白：RSS 的 description 常是整段 HTML。 */
function stripHtml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    // 数字实体（&#34; &#39; 等）：很多中文 RSS 用它代替引号
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** fast-xml-parser：保留 CDATA、属性前缀 $，其余用默认。 */
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  cdataPropName: "__cdata",
  textNodeName: "#text",
  trimValues: true,
});

/** XML 节点转纯文本：可能是字符串、{__cdata}、{#text} 或它们的数组。 */
function xmlText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) {
    for (const one of v) {
      const t = xmlText(one);
      if (t) return t;
    }
    return "";
  }
  if (typeof v === "object") {
    const o = v as Obj;
    if (o.__cdata != null) return String(o.__cdata).trim();
    if (o["#text"] != null) return String(o["#text"]).trim();
  }
  return "";
}

/** Atom 的 link 是 <link href="..."/>，RSS 是 <link>文本</link>。 */
function xmlLink(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v)) {
    // Atom 可能有多个 link（alternate / self），优先 alternate 且无 rel 的
    const all = v.map((one) => xmlLink(one)).filter(Boolean);
    return all[0] ?? "";
  }
  if (typeof v === "object") {
    const o = v as Obj;
    const href = o["@_href"];
    if (typeof href === "string" && href.trim()) return href.trim();
    const text = xmlText(v);
    if (text) return text;
  }
  return "";
}

async function fetchRss(url: string, limit: number): Promise<RawRadarItem[]> {
  const xml = await getText(url);
  const doc = xmlParser.parse(xml) as Obj;

  // RSS 2.0: rss.channel.item；RDF: rdf.RDF.item；Atom: feed.entry
  const rssChannel = asObj(asObj(doc.rss).channel);
  const rdf = asObj(doc["rdf:RDF"] ?? doc.RDF);
  const atom = asObj(doc.feed);
  const rawItems =
    asArr(rssChannel.item).length > 0
      ? asArr(rssChannel.item)
      : asArr(rdf.item).length > 0
        ? asArr(rdf.item)
        : asArr(atom.entry);

  const items: RawRadarItem[] = [];
  for (const raw of rawItems) {
    if (items.length >= limit) break;
    const e = asObj(raw);
    const title = stripHtml(xmlText(e.title));
    const link = xmlLink(e.link) || xmlText(e.guid) || xmlText(e.id);
    if (!title || !link) continue;
    const desc = stripHtml(
      xmlText(e.description) || xmlText(e.summary) || xmlText(e["content:encoded"]) || xmlText(e.content),
    );
    const date =
      xmlText(e.pubDate) || xmlText(e.updated) || xmlText(e["dc:date"]) || xmlText(e.published);
    const author = stripHtml(xmlText(e.author) || xmlText(e["dc:creator"]));
    items.push({
      sourceId: `rss:${link}`,
      title,
      url: link,
      rank: null,
      heat: null,
      excerpt:
        [
          author ? `作者：${author}` : "",
          desc.slice(0, 600),
          date ? `发布时间 ${date}` : "",
        ]
          .filter(Boolean)
          .join("\n") || null,
    });
  }
  return items;
}

// ---------- Tophub (今日热榜) ----------

/**
 * 抓取 Tophub 今日热榜节点：
 * 支持传入完整 URL 如 https://tophub.today/n/KqndgxeLl9
 * 或节点 ID 如 KqndgxeLl9。
 * 用 cheerio 逐行解析 <tr>，提取排名、标题、直达原链接与热度指数。
 */
async function fetchTophub(urlOrNode: string, limit: number): Promise<RawRadarItem[]> {
  let url = urlOrNode.trim();
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    url = `https://tophub.today/n/${url}`;
  }
  const html = await getText(url, { timeoutMs: 10_000 });
  const $ = cheerio.load(html);
  const items: RawRadarItem[] = [];
  $("tr").each((_, row) => {
    if (items.length >= limit) return false;
    const $row = $(row);
    const $a = $row.find("a[href]").first();
    const itemUrl = ($a.attr("href") ?? "").trim();
    const title = $a.text().replace(/\s+/g, " ").trim();
    if (!title || !itemUrl) return;
    if (itemUrl.startsWith("/") && !itemUrl.startsWith("/link")) return;

    const rankText = $row
      .find('td[align="center"]')
      .first()
      .text()
      .replace(/[^\d]/g, "");
    const rank = rankText ? parseInt(rankText, 10) : items.length + 1;

    const heat = $row.find("td.ws").first().text().replace(/\s+/g, " ").trim() || null;
    const itemId = $row.attr("itemid") ?? null;

    items.push({
      sourceId: `tophub:${itemId || encodeURIComponent(title)}`,
      title,
      url: itemUrl,
      rank,
      heat,
      excerpt: heat ? `Tophub 热度 ${heat}` : null,
    });
  });
  return items;
}

// ---------- 统一入口 ----------

export type FetchInput = {
  kind: RadarKind;
  name: string;
  url?: string | null;
  limit: number;
  apifyToken?: string | null;
  apifyOptions?: {
    actorId?: string;
    users?: string[];
    keywords?: string[];
    subreddits?: string[];
  };
};

/**
 * 抓一个源。任何异常都收进 status/error，交给 runs 诊断，
 * 不抛出让整轮失败（03 §10.2「失败一次就停」）。
 */
export async function fetchOneSource(input: FetchInput): Promise<FetchOneResult> {
  try {
    const limit = Math.max(1, Math.min(input.limit, 100));
    let items: RawRadarItem[];
    switch (input.kind) {
      case "weibo":
        items = await fetchWeibo(limit);
        break;
      case "zhihu":
        items = await fetchZhihu(limit);
        break;
      case "baidu":
        items = await fetchBaidu(limit);
        break;
      case "douyin":
        items = await fetchDouyin(limit);
        break;
      case "toutiao":
        items = await fetchToutiao(limit);
        break;
      case "bilibili":
        items = await fetchBilibili(limit);
        break;
      case "juejin":
        items = await fetchJuejin(limit);
        break;
      case "tieba":
        items = await fetchTieba(limit);
        break;
      case "v2ex":
        items = await fetchV2ex(limit);
        break;
      case "hackernews":
        items = await fetchHackerNews(limit);
        break;
      case "github":
        items = await fetchGithub(limit);
        break;
      case "smzdm":
        items = await fetchSmzdm(limit);
        break;
      case "thepaper":
        items = await fetchThepaper(limit);
        break;
      case "rss": {
        if (!input.url) throw new Error("RSS 源缺少 url");
        items = await fetchRss(input.url, limit);
        break;
      }
      case "tophub": {
        if (!input.url) throw new Error("Tophub 源缺少 url 或节点 ID");
        items = await fetchTophub(input.url, limit);
        break;
      }
      case "twitter": {
        const token = input.apifyToken?.trim() || process.env.APIFY_TOKEN?.trim() || "";
        if (!token) {
          throw new Error("未配置 Apify API Token，请先在「设置 → 数据源」中配置凭证");
        }
        let users = input.apifyOptions?.users;
        let keywords = input.apifyOptions?.keywords;
        if (!users?.length && !keywords?.length && input.url) {
          if (input.url.startsWith("search:") || input.url.startsWith("keyword:")) {
            keywords = [input.url.replace(/^(search|keyword):/, "").trim()];
          } else {
            users = input.url
              .split(/[,;\s]+/)
              .map((u) => u.trim().replace(/^@/, ""))
              .filter(Boolean);
          }
        }
        items = await fetchTwitterViaApify({
          token,
          actorId: input.apifyOptions?.actorId,
          users: users?.length ? users : ["paulg", "levelsio", "sama"],
          keywords,
          limit,
        });
        break;
      }
      case "reddit": {
        const token = input.apifyToken?.trim() || process.env.APIFY_TOKEN?.trim() || "";
        if (!token) {
          throw new Error("未配置 Apify API Token，请先在「设置 → 数据源」中配置凭证");
        }
        let subreddits = input.apifyOptions?.subreddits;
        if (!subreddits?.length && input.url) {
          subreddits = input.url
            .split(/[,;\s]+/)
            .map((s) => s.trim().replace(/^r\//, ""))
            .filter(Boolean);
        }
        items = await fetchRedditViaApify({
          token,
          actorId: input.apifyOptions?.actorId,
          subreddits: subreddits?.length ? subreddits : ["solopreneur", "ExperiencedDevs"],
          limit,
        });
        break;
      }
      default:
        throw new Error(`未知来源类型：${String(input.kind)}`);
    }
    return {
      items,
      status: items.length ? "success" : "empty",
      error: null,
    };
  } catch (err) {
    return {
      items: [],
      status: "failure",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
