/**
 * 微信公众号服务端 API 客户端（最小可用集）。
 *
 * 只覆盖「把一篇成稿推进草稿箱」需要的接口：
 *   token → 正文图 uploadimg → 封面 add_material → draft/add | draft/update
 *
 * 明确不做：freepublish/submit（正式发布）。未认证账号没有该权限，
 * 且产品边界就是「只进草稿箱，不自动发表」。
 */

const API_BASE = "https://api.weixin.qq.com";
const REQUEST_TIMEOUT_MS = 20_000;

export type WechatErrorCode =
  | "EGRESS_IP_NOT_WHITELIST"
  | "INVALID_CREDENTIAL"
  | "API_UNAUTHORIZED"
  | "TITLE_TOO_LONG"
  | "DIGEST_TOO_LONG"
  | "AUTHOR_TOO_LONG"
  | "NETWORK"
  | "UNKNOWN";

export class WechatMpError extends Error {
  readonly code: WechatErrorCode;
  readonly errcode?: number;
  /** 白名单失败时微信返回的本机出口 IP */
  readonly egressIp?: string;
  readonly detail?: unknown;

  constructor(
    code: WechatErrorCode,
    message: string,
    opts: { errcode?: number; egressIp?: string; detail?: unknown } = {},
  ) {
    super(message);
    this.name = "WechatMpError";
    this.code = code;
    this.errcode = opts.errcode;
    this.egressIp = opts.egressIp;
    this.detail = opts.detail;
  }
}

type WechatErrorBody = { errcode?: number; errmsg?: string };

function mapError(body: WechatErrorBody, raw: string): WechatMpError {
  const errcode = body.errcode;
  const errmsg = body.errmsg ?? raw.slice(0, 300);
  if (errcode === 40164) {
    const m = /invalid ip ([0-9a-fA-F:.]+)/.exec(errmsg);
    const ip = m?.[1]?.replace(/^::ffff:/, "");
    return new WechatMpError(
      "EGRESS_IP_NOT_WHITELIST",
      `出口 IP ${ip ?? "(未识别)"} 不在公众号 IP 白名单中`,
      { errcode, egressIp: ip, detail: body },
    );
  }
  if (errcode === 40013 || errcode === 40125 || errcode === 40001) {
    return new WechatMpError("INVALID_CREDENTIAL", "AppID 或 AppSecret 不正确", {
      errcode,
      detail: body,
    });
  }
  if (errcode === 48001) {
    return new WechatMpError(
      "API_UNAUTHORIZED",
      "该公众号没有此接口权限（未认证账号常见），可改用浏览器方式存入草稿箱",
      { errcode, detail: body },
    );
  }
  if (errcode === 45003) {
    return new WechatMpError("TITLE_TOO_LONG", "标题超出长度限制", { errcode, detail: body });
  }
  if (errcode === 45004) {
    return new WechatMpError("DIGEST_TOO_LONG", "摘要超出长度限制（64 字节以内）", {
      errcode,
      detail: body,
    });
  }
  if (errcode === 45110) {
    return new WechatMpError("AUTHOR_TOO_LONG", "作者名超出长度限制（16 字节以内）", {
      errcode,
      detail: body,
    });
  }
  return new WechatMpError("UNKNOWN", errmsg || "微信接口调用失败", { errcode, detail: body });
}

async function postJson<T>(
  path: string,
  body: unknown,
  params: Record<string, string> = {},
): Promise<T> {
  const qs = new URLSearchParams(params).toString();
  const url = `${API_BASE}${path}${qs ? `?${qs}` : ""}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new WechatMpError("NETWORK", `无法连接微信接口：${(err as Error).message}`);
  }
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new WechatMpError("UNKNOWN", `微信返回了非 JSON 内容：${text.slice(0, 200)}`);
  }
  if (typeof json.errcode === "number" && json.errcode !== 0) {
    throw mapError(json as WechatErrorBody, text);
  }
  return json as T;
}

async function postForm<T>(
  path: string,
  form: FormData,
  params: Record<string, string> = {},
): Promise<T> {
  const qs = new URLSearchParams(params).toString();
  const url = `${API_BASE}${path}${qs ? `?${qs}` : ""}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new WechatMpError("NETWORK", `无法连接微信接口：${(err as Error).message}`);
  }
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new WechatMpError("UNKNOWN", `微信返回了非 JSON 内容：${text.slice(0, 200)}`);
  }
  if (typeof json.errcode === "number" && json.errcode !== 0) {
    throw mapError(json as WechatErrorBody, text);
  }
  return json as T;
}

// ---------------------------------------------------------------------------
// access_token 缓存：按 appId 维度，提前 5 分钟过期
// ---------------------------------------------------------------------------

type TokenCacheEntry = { token: string; expiresAt: number };
const tokenCache = new Map<string, TokenCacheEntry>();

export async function getAccessToken(
  appId: string,
  appSecret: string,
  opts: { forceRefresh?: boolean } = {},
): Promise<string> {
  const cached = tokenCache.get(appId);
  if (!opts.forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }

  const url =
    `${API_BASE}/cgi-bin/token?grant_type=client_credential` +
    `&appid=${encodeURIComponent(appId)}&secret=${encodeURIComponent(appSecret)}`;

  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new WechatMpError("NETWORK", `无法连接微信接口：${(err as Error).message}`);
  }
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new WechatMpError("UNKNOWN", `微信返回了非 JSON 内容：${text.slice(0, 200)}`);
  }
  if (typeof json.errcode === "number" && json.errcode !== 0) {
    throw mapError(json as WechatErrorBody, text);
  }
  const token = json.access_token;
  if (typeof token !== "string") {
    throw new WechatMpError("UNKNOWN", "微信未返回 access_token", { detail: json });
  }
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 7200;
  tokenCache.set(appId, {
    token,
    expiresAt: Date.now() + Math.max(60, expiresIn - 300) * 1000,
  });
  return token;
}

/** 清缓存：凭据变更或 40001/42001 时调用 */
export function invalidateToken(appId: string) {
  tokenCache.delete(appId);
}

// ---------------------------------------------------------------------------
// 素材与草稿
// ---------------------------------------------------------------------------

/** 上传正文内图片，返回可直接写进 HTML 的 URL */
export async function uploadContentImage(
  accessToken: string,
  buffer: Buffer,
  filename: string,
): Promise<string> {
  const form = new FormData();
  form.append("media", new Blob([new Uint8Array(buffer)]), filename);
  const json = await postForm<{ url?: string }>(
    "/cgi-bin/media/uploadimg",
    form,
    { access_token: accessToken },
  );
  if (!json.url) {
    throw new WechatMpError("UNKNOWN", "上传正文图后未返回 URL", { detail: json });
  }
  return json.url;
}

/** 上传永久图片素材（封面用），返回 media_id */
export async function uploadPermanentImage(
  accessToken: string,
  buffer: Buffer,
  filename: string,
): Promise<string> {
  const form = new FormData();
  form.append("media", new Blob([new Uint8Array(buffer)]), filename);
  const json = await postForm<{ media_id?: string }>(
    "/cgi-bin/material/add_material",
    form,
    { access_token: accessToken, type: "image" },
  );
  if (!json.media_id) {
    throw new WechatMpError("UNKNOWN", "上传封面素材后未返回 media_id", { detail: json });
  }
  return json.media_id;
}

export type DraftArticle = {
  title: string;
  author?: string;
  digest?: string;
  content: string;
  contentSourceUrl?: string;
  thumbMediaId: string;
};

export async function addDraft(
  accessToken: string,
  article: DraftArticle,
): Promise<string> {
  const json = await postJson<{ media_id?: string }>(
    "/cgi-bin/draft/add",
    { articles: [toWechatArticle(article)] },
    { access_token: accessToken },
  );
  if (!json.media_id) {
    throw new WechatMpError("UNKNOWN", "创建草稿后未返回 media_id", { detail: json });
  }
  return json.media_id;
}

export async function updateDraft(
  accessToken: string,
  mediaId: string,
  article: DraftArticle,
): Promise<void> {
  await postJson<{ errcode: number }>(
    "/cgi-bin/draft/update",
    { media_id: mediaId, index: 0, articles: toWechatArticle(article) },
    { access_token: accessToken },
  );
}

function toWechatArticle(a: DraftArticle) {
  return {
    title: a.title,
    author: a.author ?? "",
    digest: a.digest ?? "",
    content: a.content,
    content_source_url: a.contentSourceUrl ?? "",
    thumb_media_id: a.thumbMediaId,
    need_open_comment: 0,
    only_fans_can_comment: 0,
  };
}

/** 只读探测草稿箱权限：不创建任何数据 */
export async function listDrafts(
  accessToken: string,
  count = 1,
): Promise<{ total: number; items: unknown[] }> {
  const json = await postJson<{ total_count?: number; item?: unknown[] }>(
    "/cgi-bin/draft/batchget",
    { offset: 0, count, no_content: 1 },
    { access_token: accessToken },
  );
  return { total: json.total_count ?? 0, items: json.item ?? [] };
}

/**
 * 连接探测：token → 草稿箱只读查询。
 * 不创建草稿，因此可以在任何时候安全地反复调用。
 */
export async function probeWechatAccount(appId: string, appSecret: string) {
  const token = await getAccessToken(appId, appSecret, { forceRefresh: true });
  const drafts = await listDrafts(token);
  return { token, draftTotal: drafts.total };
}
