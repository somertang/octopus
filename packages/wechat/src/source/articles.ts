/**
 * wechat-mp-tools 的只读数据适配器。
 *
 * 设计前提（已实测确认）：
 * - 原项目产出 `data/rss_articles.json`，按账号分组，每条自带 `path` 指向离线 HTML
 * - 该文件**无版本号、无 schema**，字段可能随原项目更新而变化
 *
 * 因此这里的原则是「宽进严出」：
 * - 读的时候容忍字段缺失、类型漂移、脏数据（单条坏了不影响整表）
 * - 出的时候给出稳定的 TS 类型，调用方不需要关心原始结构
 *
 * 不读 `accounts.json`、`app_settings.json` 等含凭据的文件——只用文章列表。
 */

import fs from "node:fs";
import path from "node:path";

/** 稳定性要求：这是工作台内部使用的形态，与原始 JSON 解耦。 */
export type WechatArticleRecord = {
  /** 账号（公众号昵称），来自 JSON 的顶层 key */
  account: string;
  title: string;
  link: string;
  digest: string;
  author: string;
  cover: string;
  /** Unix 秒；原始数据缺失或非法时为 0 */
  updateTime: number;
  /** 离线 HTML 的绝对路径；没有则为 null */
  localPath: string | null;
};

export type LoadResult = {
  articles: WechatArticleRecord[];
  /** 结构诊断：让人知道这次读到了什么、哪些被跳过 */
  diagnostics: {
    /** rss_articles.json 是否存在 */
    fileFound: boolean;
    /** 顶层账号数 */
    accountCount: number;
    /** 成功解析的条目数 */
    articleCount: number;
    /** 因字段缺失/类型不对被跳过的条目数 */
    skipped: number;
    /** 结构异常描述（比如顶层不是对象），为空表示正常 */
    issues: string[];
  };
};

const EMPTY: LoadResult = {
  articles: [],
  diagnostics: { fileFound: false, accountCount: 0, articleCount: 0, skipped: 0, issues: [] },
};

function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function asNum(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

/**
 * 读取 rss_articles.json。
 *
 * 容错的三种情况：
 * 1. 文件不存在 → 返回空 + fileFound=false（不是错误，可能还没跑过抓取）
 * 2. JSON 解析失败 → 返回空 + issues 说明（不抛错，避免把页面搞崩）
 * 3. 单条字段异常 → 跳过该条并计数，其余照常返回
 */
export type LoadOptions = {
  /**
   * 容器内路径前缀 → 宿主机路径前缀的映射。
   *
   * 为什么需要：wechat-mp-tools 跑在 Docker 里时，`rss_articles.json` 的 `path`
   * 记录的是**容器内**路径（如 `/app/data/articles_full/...`），
   * 而工作台在宿主机上读文件，那个路径根本不存在。
   *
   * 例：{ from: "/app/data", to: "/Users/me/wechat-mp-tools/deploy/docker/data" }
   */
  remapPath?: { from: string; to: string };
};

/** 把容器内路径改写成宿主机路径；不匹配则原样返回。 */
export function remapContainerPath(
  p: string,
  remap?: { from: string; to: string } | null,
): string {
  if (!p || !remap) return p;
  const from = remap.from.replace(/\/+$/, "");
  const to = remap.to.replace(/\/+$/, "");
  if (!from) return p;
  if (p !== from && !p.startsWith(from + "/")) return p;
  return to + p.slice(from.length);
}

export function loadRssArticles(dataDir: string, opts: LoadOptions = {}): LoadResult {
  const file = path.join(dataDir, "rss_articles.json");

  if (!fs.existsSync(file)) {
    return { ...EMPTY, diagnostics: { ...EMPTY.diagnostics, issues: ["rss_articles.json 不存在"] } };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch (err) {
    return {
      ...EMPTY,
      diagnostics: {
        ...EMPTY.diagnostics,
        fileFound: true,
        issues: [`rss_articles.json 解析失败：${err instanceof Error ? err.message : String(err)}`],
      },
    };
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...EMPTY,
      diagnostics: {
        ...EMPTY.diagnostics,
        fileFound: true,
        issues: [`顶层结构异常：期望对象，实际 ${Array.isArray(raw) ? "数组" : typeof raw}`],
      },
    };
  }

  const issues: string[] = [];
  const articles: WechatArticleRecord[] = [];
  let skipped = 0;
  let accountCount = 0;

  for (const [account, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value)) {
      // 有些账号可能是对象或字符串；跳过但记录
      skipped += 1;
      if (issues.length < 5) issues.push(`账号「${account}」的值不是数组`);
      continue;
    }
    accountCount += 1;

    for (const item of value) {
      if (!item || typeof item !== "object") {
        skipped += 1;
        continue;
      }
      const o = item as Record<string, unknown>;
      const title = asStr(o.title);
      const link = asStr(o.link);

      // 标题和链接是必要字段：两者都空说明这条没意义
      if (!title && !link) {
        skipped += 1;
        continue;
      }

      const rawPath = asStr(o.path);
      articles.push({
        account,
        title,
        link,
        digest: asStr(o.digest),
        author: asStr(o.author) || account,
        cover: asStr(o.cover),
        updateTime: asNum(o.update_time),
        localPath: rawPath ? remapContainerPath(rawPath, opts.remapPath) : null,
      });
    }
  }

  // 按发布时间倒序，最近的在前（原始数据顺序不一定有序）
  articles.sort((a, b) => b.updateTime - a.updateTime);

  return {
    articles,
    diagnostics: { fileFound: true, accountCount, articleCount: articles.length, skipped, issues },
  };
}

/** 词法路径与真实路径都必须落在 articles_full 内，阻止软链接越界。 */
function insideArticlesRoot(dataDir: string, target: string): boolean {
  try {
    const root = path.resolve(dataDir);
    fs.realpathSync.native(root);
    const lexicalRoot = path.join(root, "articles_full");
    const articlesRoot = fs.realpathSync.native(lexicalRoot);
    const lexical = path.resolve(target);
    if (lexical !== lexicalRoot && !lexical.startsWith(lexicalRoot + path.sep)) return false;
    const real = fs.realpathSync.native(lexical);
    return real === articlesRoot || real.startsWith(articlesRoot + path.sep);
  } catch {
    return false;
  }
}

const ALLOWED_EXT = new Set([".html", ".htm", ".md", ".jpg", ".jpeg", ".png", ".webp"]);

/**
 * 判断某个本地文件是否允许被工作台读取。
 *
 * 只允许读 `articles_full` 下的离线产物，且必须落在 dataDir 内。
 * 这是安全边界：绝不能因为传了个 `../` 就读到 accounts.json。
 *
 * 注意：原项目按「账号/标题/」存成**目录**，目录里才是 html 与 media。
 * 所以这里允许目录（返回 true），由 resolveArticleFile 再去挑具体文件。
 */
export function isAllowedArticlePath(dataDir: string, target: string): boolean {
  if (!insideArticlesRoot(dataDir, target)) return false;
  try {
    const p = path.resolve(target);
    if (!fs.existsSync(p)) return false;
    const real = fs.realpathSync.native(p);
    const realRoot = fs.realpathSync.native(path.join(path.resolve(dataDir), "articles_full"));
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return false;
    if (fs.statSync(real).isDirectory()) return true;
    return ALLOWED_EXT.has(path.extname(real).toLowerCase());
  } catch {
    return false;
  }
}

/**
 * 把「可能是目录」的路径解析成具体可读文件。
 *
 * 对齐原项目 `serve_file` 的行为：
 * - 是文件 → 直接用
 * - 是目录 → 优先找与目录同名的 html，否则取第一个非 `_raw` 的 html
 *
 * 返回 null 表示目录里没有可读文件（例如只存了 media）。
 */
export function resolveArticleFile(target: string): string | null {
  try {
    if (!fs.existsSync(target)) return null;
    const st = fs.statSync(target);
    if (st.isFile()) return target;
    if (!st.isDirectory()) return null;

    const entries = fs.readdirSync(target);
    const htmls = entries.filter(
      (f) => f.toLowerCase().endsWith(".html") && !f.endsWith("_raw.html"),
    );
    if (!htmls.length) {
      const anyHtml = entries.filter((f) => f.toLowerCase().endsWith(".html"));
      return anyHtml.length ? path.join(target, anyHtml[0]!) : null;
    }
    // 优先同名（原项目就是这么存的：目录名 = 文章标题）
    const dirName = path.basename(target);
    const same = htmls.find((f) => path.basename(f, ".html") === dirName);
    return path.join(target, same ?? htmls[0]!);
  } catch {
    return null;
  }
}

/** 按账号聚合，供「按公众号浏览」用。 */
export function groupByAccount(
  articles: WechatArticleRecord[],
): Map<string, WechatArticleRecord[]> {
  const out = new Map<string, WechatArticleRecord[]>();
  for (const a of articles) {
    const list = out.get(a.account);
    if (list) list.push(a);
    else out.set(a.account, [a]);
  }
  return out;
}
