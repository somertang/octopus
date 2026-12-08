/**
 * Apify 托管采集客户端（参考 Horizon 的 Twitter / Reddit 抓取逻辑）。
 *
 * 将 Twitter / Reddit 等高反爬、高封锁门槛的海外社媒数据采集，
 * 委托给第三方无服务器平台 Apify 执行，避免本地环境直接面对反爬阻断。
 */

import type { RawRadarItem } from "./fetchers.js";

const APIFY_BASE = "https://api.apify.com/v2";
const DEFAULT_POLL_INTERVAL_MS = 2500;
const DEFAULT_MAX_WAIT_MS = 120_000;

export interface ApifyConfig {
  token: string;
  actorId?: string;
  maxWaitMs?: number;
}

export interface TwitterApifyOptions {
  token: string;
  actorId?: string;
  users?: string[];
  keywords?: string[];
  limit?: number;
}

export interface RedditApifyOptions {
  token: string;
  actorId?: string;
  subreddits?: string[];
  limit?: number;
}

/**
 * 启动 Apify Actor 运行任务
 */
async function startActorRun(
  actorId: string,
  token: string,
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<{ runId: string; datasetId: string }> {
  // Apify actor ID 中的 / 需替换为 ~
  const normalizedActorId = actorId.replace("/", "~");
  const url = `${APIFY_BASE}/acts/${normalizedActorId}/runs?token=${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal as unknown as AbortSignal,
    });

    if (!res.ok) {
      if (res.status === 401) {
        throw new Error("Apify API Token 无效或已过期，请在设置中检查凭证");
      }
      if (res.status === 403) {
        throw new Error("Apify 账户权限不足或额度耗尽 (HTTP 403)");
      }
      const errText = await res.text().catch(() => "");
      throw new Error(`启动 Apify 任务失败 (HTTP ${res.status}): ${errText.slice(0, 100)}`);
    }

    const data = ((await res.json()) as { data?: { id?: string; defaultDatasetId?: string } }).data;
    if (!data?.id || !data?.defaultDatasetId) {
      throw new Error("Apify 响应中未包含有效的 runId 或 defaultDatasetId");
    }

    return { runId: data.id, datasetId: data.defaultDatasetId };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 轮询等待 Actor 执行完毕
 */
async function waitForRun(
  runId: string,
  token: string,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
): Promise<void> {
  const url = `${APIFY_BASE}/actor-runs/${runId}?token=${token}`;
  const start = Date.now();

  while (Date.now() - start < maxWaitMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);

    try {
      const res = await fetch(url, {
        headers: { accept: "application/json" },
        signal: controller.signal as unknown as AbortSignal,
      });

      if (res.ok) {
        const body = (await res.json()) as { data?: { status?: string } };
        const status = body.data?.status;
        if (status === "SUCCEEDED") {
          return;
        }
        if (status === "FAILED" || status === "ABORTED" || status === "TIMED-OUT") {
          throw new Error(`Apify 任务执行异常结束，状态: ${status}`);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("异常结束")) throw err;
      // 网络波动继续重试
    } finally {
      clearTimeout(timer);
    }

    await new Promise((resolve) => setTimeout(resolve, DEFAULT_POLL_INTERVAL_MS));
  }

  throw new Error(`Apify 任务执行超时（超过 ${Math.round(maxWaitMs / 1000)} 秒）`);
}

/**
 * 拉取执行生成的数据集 Dataset
 */
async function fetchDatasetItems(
  datasetId: string,
  token: string,
  limit = 50,
): Promise<Array<Record<string, unknown>>> {
  const url = `${APIFY_BASE}/datasets/${datasetId}/items?token=${token}&limit=${limit}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: controller.signal as unknown as AbortSignal,
    });
    if (!res.ok) {
      throw new Error(`拉取 Apify 数据集失败 (HTTP ${res.status})`);
    }
    const items = await res.json();
    return Array.isArray(items) ? (items as Array<Record<string, unknown>>) : [];
  } finally {
    clearTimeout(timer);
  }
}

// ------------------- Twitter 解析适配 -------------------

/**
 * 清洗推文文本（去除 HTML 实体与换行）
 */
function cleanTweetText(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/**
 * 执行 Twitter 抓取并映射为标准 RawRadarItem
 * 默认使用 Horizon 验证过的 altimis/scweet Actor
 */
export async function fetchTwitterViaApify(
  opts: TwitterApifyOptions,
): Promise<RawRadarItem[]> {
  const token = opts.token.trim();
  if (!token) {
    throw new Error("缺少 Apify API Token，请先在「设置 → 数据源」中配置");
  }

  const actorId = opts.actorId || "altimis/scweet";
  const limit = Math.max(1, Math.min(opts.limit ?? 10, 30));
  const users = (opts.users ?? []).map((u) => u.trim().replace(/^@/, "")).filter(Boolean);
  const keywords = (opts.keywords ?? []).map((k) => k.trim()).filter(Boolean);

  if (users.length === 0 && keywords.length === 0) {
    throw new Error("Twitter 抓取未配置任何监控用户或关键词");
  }

  // 构造 altimis/scweet 的标准输入参数
  // altimis/scweet 校验 max_items 必须 >= 100
  const maxItems = Math.max(100, limit);
  const payload: Record<string, unknown> = {
    scrape: "tweets",
    search_sort: "Latest",
    max_items: maxItems,
  };

  if (users.length > 0) {
    payload.urls = users.map((u) => (u.startsWith("http") ? u : `https://x.com/${u}`));
  }
  if (keywords.length > 0) {
    payload.search_terms = keywords;
  }

  const { runId, datasetId } = await startActorRun(actorId, token, payload);
  await waitForRun(runId, token);
  const rows = await fetchDatasetItems(datasetId, token, limit * 2);

  const items: RawRadarItem[] = [];
  for (const row of rows) {
    if (items.length >= limit) break;
    if (row.noResults) continue;

    const rawUser = (row.user as Record<string, unknown> | undefined) ?? {};
    const screenName = String(
      rawUser.screen_name ||
        rawUser.username ||
        rawUser.handle ||
        row.handle ||
        row.username ||
        "unknown",
    );
    const author = String(rawUser.name || screenName);
    const textRaw = String(row.full_text || row.text || "");
    if (!textRaw) continue;

    const text = cleanTweetText(textRaw);
    const tweetId = String(row.id_str || row.id || "").replace(/^tweet-/, "");
    if (!tweetId) continue;

    const favCount = Number(row.favorite_count ?? row.likes ?? 0);
    const retweetCount = Number(row.retweet_count ?? row.retweets ?? 0);
    const replyCount = Number(row.reply_count ?? row.replies ?? 0);

    let permalink = String(row.tweet_url || row.url || "");
    if (!permalink) {
      permalink = `https://x.com/${screenName}/status/${tweetId}`;
    }

    const titlePrefix = `@${screenName}: `;
    const singleLine = text.replace(/[\r\n]+/g, " ");
    const title = `${titlePrefix}${singleLine.slice(0, 75)}${singleLine.length > 75 ? "..." : ""}`;

    items.push({
      sourceId: `twitter:${tweetId}`,
      title,
      url: permalink,
      rank: items.length + 1,
      heat: `♥ ${favCount} · 🔁 ${retweetCount}`,
      excerpt: [
        `作者: ${author} (@${screenName})`,
        `互动: ${favCount} 赞 · ${retweetCount} 转发 · ${replyCount} 回复`,
        `正文:\n${text.slice(0, 500)}`,
      ].join("\n"),
    });
  }

  return items;
}

// ------------------- Reddit 解析适配 -------------------

/**
 * 执行 Reddit 抓取并映射为标准 RawRadarItem
 * 默认使用 trudax/reddit-scraper-lite Actor
 */
export async function fetchRedditViaApify(
  opts: RedditApifyOptions,
): Promise<RawRadarItem[]> {
  const token = opts.token.trim();
  if (!token) {
    throw new Error("缺少 Apify API Token，请先在「设置 → 数据源」中配置");
  }

  const actorId = opts.actorId || "trudax/reddit-scraper-lite";
  const limit = Math.max(1, Math.min(opts.limit ?? 10, 30));
  const subreddits = (opts.subreddits ?? [])
    .map((s) => s.trim().replace(/^r\//, ""))
    .filter(Boolean);

  const payload: Record<string, unknown> = {
    startUrls: subreddits.map((sub) => ({
      url: `https://www.reddit.com/r/${sub}/hot/`,
    })),
    maxItems: limit,
    maxPostCount: limit,
    maxComments: 0,
    skipComments: true,
    sort: "hot",
  };

  const { runId, datasetId } = await startActorRun(actorId, token, payload);
  await waitForRun(runId, token);
  const rows = await fetchDatasetItems(datasetId, token, limit * 2);

  const items: RawRadarItem[] = [];
  for (const row of rows) {
    if (items.length >= limit) break;
    const title = String(row.title || "").trim();
    if (!title || title === "undefined" || title === "null") continue;
    if (row.dataType === "comment" || row.parsedComment) continue;

    const id = String(row.id || items.length + 1);
    const rawSub = String(row.subreddit || row.communityName || "").replace(/^r\//i, "");
    const sub = rawSub ? `r/${rawSub}` : "";
    const author = String(row.author || row.username || "");
    const upvotes = Number(row.upVotes || row.score || 0);
    const comments = Number(row.numberOfComments || row.commentsCount || 0);
    const url = String(row.url || row.link || (id ? `https://reddit.com/${id}` : ""));
    const body = String(row.text || row.selftext || row.body || "").trim();

    items.push({
      sourceId: `reddit:${id}`,
      title: sub ? `[${sub}] ${title}` : title,
      url,
      rank: items.length + 1,
      heat: `▲ ${upvotes} · 💬 ${comments}`,
      excerpt: [
        sub ? `社区: ${sub}` : "",
        author ? `作者: u/${author}` : "",
        `数据: ${upvotes} 顶 · ${comments} 评论`,
        body ? `正文: ${body.slice(0, 300)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }

  return items;
}

/**
 * 测试 Apify API Token 连通性
 */
export async function testApifyToken(token: string): Promise<{ ok: boolean; username?: string; error?: string }> {
  const clean = token.trim();
  if (!clean) {
    return { ok: false, error: "Token 为空" };
  }

  const url = `${APIFY_BASE}/users/me?token=${clean}`;
  try {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) {
      if (res.status === 401) return { ok: false, error: "Token 无效或已过期 (401)" };
      return { ok: false, error: `Apify 请求失败 (HTTP ${res.status})` };
    }
    const data = ((await res.json()) as { data?: { username?: string } }).data;
    return { ok: true, username: data?.username || "authenticated_user" };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
