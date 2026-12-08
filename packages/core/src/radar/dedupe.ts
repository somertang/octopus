import type { RadarKind, RawRadarItem } from "./fetchers.js";

/**
 * 跨源去重与同事件合并（03 §10.3「同一事件跨平台已合并」）。
 * 分两层，都做：
 * 1. URL 身份键：同一篇文章在不同源里指向同一 URL，合并；
 * 2. 标题归一化：国内热榜同一事件常写成不同标题（「双 11 价保退差价难」/「价保退款难」），
 *    归一到「去掉标点与修饰」后的主干再比。
 */

/** 抓回来的条目，带上它来自哪个源。 */
export type TaggedItem = RawRadarItem & {
  kind: RadarKind;
  sourceName: string;
  category: string | null;
};

/** 合并后的一条：主条目 + 其他来源的并列信息。 */
export type MergedItem = TaggedItem & {
  /** 其他来源 [{kind,name,rank,url}] */
  mergedSources: Array<{
    kind: RadarKind;
    name: string;
    rank: number | null;
    url: string;
  }>;
};

/**
 * 搜索页/聚合页：同一条路径下靠 query 区分内容。
 * 这类 URL 去掉 query 会造成「所有条目并成一条」，必须保留 query 才能判断身份。
 */
const QUERY_IDENTITY_HOSTS = [
  { host: "s.weibo.com", pathPrefix: "/weibo" },
  { host: "m.baidu.com", pathPrefix: "/s" },
  { host: "www.baidu.com", pathPrefix: "/s" },
  { host: "www.douyin.com", pathPrefix: "/search" },
  { host: "www.zhihu.com", pathPrefix: "/search" },
  // B站热搜没有独立详情页，只能指向搜索页；同路径靠 ?keyword= 区分
  { host: "search.bilibili.com", pathPrefix: "/all" },
  // 贴吧热榜同一路径靠 ?topic_id= 区分
  { host: "tieba.baidu.com", pathPrefix: "/hottopic/browse/hottopic" },
  // HN 条目同一路径靠 ?id= 区分
  { host: "news.ycombinator.com", pathPrefix: "/item" },
];

function needsQueryIdentity(host: string, path: string): boolean {
  return QUERY_IDENTITY_HOSTS.some(
    (h) => (host === h.host || host.endsWith(`.${h.host}`)) && path.startsWith(h.pathPrefix),
  );
}

/**
 * URL 身份键：去掉协议、www、锚点、末尾斜杠。
 * 普通文章页去掉 query（跟踪参数）；搜索页保留 query，否则所有条目会同键。
 * 只做保守归一（与 Horizon 一致），不猜重定向。
 */
export function urlIdentityKey(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    const path = u.pathname.replace(/\/+$/, "");
    if (needsQueryIdentity(host, path) && u.search) {
      return `${host}${path}${u.search}`;
    }
    return `${host}${path}`;
  } catch {
    return url.trim();
  }
}

/**
 * 标题主干：去标点、空白、常见修饰词，只留中文/字母/数字。
 * 用于判断「是不是同一件事」，因此宁可保守，不做模糊匹配。
 */
export function titleStem(title: string): string {
  return title
    .replace(/[【】\[\]「」『』（）()《》<>#*_~]/g, " ")
    .replace(/[，。！？、；：,.!?;:"'“”‘’…—–\-]/g, " ")
    .replace(/\s+/g, "")
    .replace(/^(热|新|爆|沸|荐|置顶)/, "")
    .toLowerCase();
}

/**
 * 第一层：URL 身份键去重。同一 URL 只留排名最好的那条。
 */
export function dedupeByUrl(items: TaggedItem[]): {
  items: TaggedItem[];
  removed: number;
} {
  const best = new Map<string, TaggedItem>();
  let removed = 0;
  for (const item of items) {
    const key = urlIdentityKey(item.url);
    const existing = best.get(key);
    if (!existing) {
      best.set(key, item);
      continue;
    }
    removed += 1;
    // 排名越小越靠前；无排名的视为最差
    const a = existing.rank ?? Number.MAX_SAFE_INTEGER;
    const b = item.rank ?? Number.MAX_SAFE_INTEGER;
    if (b < a) best.set(key, item);
  }
  return { items: [...best.values()], removed };
}

/**
 * 第二层：同标题主干合并。把其他来源的排名并进 mergedSources，
 * 主条目保留排名最好的那个。
 */
export function mergeSameTitle(items: TaggedItem[]): {
  items: MergedItem[];
  removed: number;
} {
  const groups = new Map<string, TaggedItem[]>();
  for (const item of items) {
    const key = titleStem(item.title);
    if (!key) continue;
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }

  const merged: MergedItem[] = [];
  let removed = 0;
  for (const group of groups.values()) {
    const sorted = [...group].sort(
      (a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER),
    );
    const primary = sorted[0]!;
    const others = sorted.slice(1);
    removed += others.length;
    merged.push({
      ...primary,
      mergedSources: others.map((o) => ({
        kind: o.kind,
        name: o.sourceName,
        rank: o.rank,
        url: o.url,
      })),
    });
  }

  // 保持原有顺序：按主来源排名、再按标题
  merged.sort((a, b) => {
    const ra = a.rank ?? Number.MAX_SAFE_INTEGER;
    const rb = b.rank ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return a.title.localeCompare(b.title, "zh");
  });

  return { items: merged, removed };
}

/** 两层合并的便捷入口。 */
export function dedupeAndMerge(items: TaggedItem[]): {
  afterUrl: TaggedItem[];
  afterTitle: MergedItem[];
  urlRemoved: number;
  titleRemoved: number;
} {
  const urlStage = dedupeByUrl(items);
  const titleStage = mergeSameTitle(urlStage.items);
  return {
    afterUrl: urlStage.items,
    afterTitle: titleStage.items,
    urlRemoved: urlStage.removed,
    titleRemoved: titleStage.removed,
  };
}
