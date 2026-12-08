/**
 * wechat-mp-tools 的 HTTP 客户端。
 *
 * 定位：**只补交互**，不做数据主通道。
 * 数据以读文件为主（见 `articles.ts`），这里只负责三件事：
 *   1. 触发抓取（新文章是服务端产出的，工作台无法自己抓）
 *   2. 查抓取进度（这是过程状态，只有服务端知道）
 *   3. 探活（服务在不在）
 *
 * 不做的：不代理文件下载、不管登录态、不碰账号池。
 * 那些要么能用文件代替，要么属于服务端内部事务。
 */

export type WechatServiceConfig = {
  /** 服务地址，如 http://127.0.0.1:5200 */
  baseUrl: string;
  /**
   * 管理密码。wechat-mp-tools 在设了 ADMIN_PASSWORD 时启用 HTTP Basic Auth：
   * 用户名任意、密码等于该值。不配就只能访问免密的只读接口。
   */
  adminPassword?: string;
  /** 请求超时毫秒，默认 15 秒（抓取触发是异步的，不需要长超时） */
  timeoutMs?: number;
};

export type ServiceStatus =
  | { online: true; latencyMs: number }
  | { online: false; reason: string };

/** 抓取任务状态。字段名对齐服务端返回，缺失时给保守默认。 */
export type CollectStatus = {
  taskId: string;
  /** running | done | failed | cancelled | unknown */
  status: string;
  /** 0–100，未知时为 null */
  progress: number | null;
  message: string;
  /** 已完成篇数（服务端字段名 completed） */
  downloaded: number | null;
  /** 计划抓取总篇数 */
  total?: number | null;
  /** 失败篇数 */
  failed?: number | null;
  /** 扫描到的文章数 */
  scanned?: number | null;
  /**
   * 逐篇结果。用来区分两种「completed 但没新增」的情况：
   * - results 非空且 success=false → 真的失败了
   * - results 为空且 scanned=0 → 服务端认为没有新文章（去重命中）
   */
  results?: Array<{ title: string; success: boolean; path?: string; error?: string }>;
};

function url(cfg: WechatServiceConfig, p: string): string {
  return `${cfg.baseUrl.replace(/\/$/, "")}${p}`;
}

/**
 * 构造 Basic Auth 头。
 *
 * 服务端实现（backend/config.py:456）是「用户名随意、密码等于 admin_password」，
 * 所以这里固定用 admin 作用户名，避免调用方还要想这个。
 */
function authHeaders(cfg: WechatServiceConfig): Record<string, string> {
  const pwd = cfg.adminPassword?.trim();
  if (!pwd) return {};
  // Node 20+ 有 Buffer；这里不引入 polyfill，因为 config 只会在服务端构造
  const token = Buffer.from(`admin:${pwd}`, "utf8").toString("base64");
  return { authorization: `Basic ${token}` };
}

/**
 * 采集服务非 2xx 响应 → 可读中文原因。
 * 与 mp-tools client 同构：避免把 `{"error":"..."}` 原文拼进提示，
 * 也避免让「采集服务侧失败」看起来像 Octopus 本地 HTTP 错误。
 */
function friendlyHttpError(status: number, text: string): string {
  const stage =
    status === 404
      ? "公众号采集服务接口不存在或已变更"
      : status === 401 || status === 403
        ? "公众号采集服务鉴权失败"
        : status >= 500
          ? "公众号采集服务内部错误"
          : `公众号采集服务返回 HTTP ${status}`;
  const detail = extractErrorMessage(text);
  return detail ? `${stage}：${detail}` : `${stage}（未返回具体原因）`;
}

/** 从响应体提取 error/message/detail/reason/errmsg，自动解码 \uXXXX；纯文本原样返回。 */
function extractErrorMessage(text: string): string {
  const raw = text.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const key of ["error", "message", "detail", "reason", "errmsg"]) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
    }
  } catch {
    /* 非 JSON 响应体，按纯文本处理 */
  }
  return raw.slice(0, 200);
}

export async function request<T>(
  cfg: WechatServiceConfig,
  p: string,
  init?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; reason: string; status?: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url(cfg, p), {
      ...init,
      headers: {
        "content-type": "application/json",
        ...authHeaders(cfg),
        // core 的 lib 是 ES2022，Node 与 fetch 各声明了一份 AbortSignal，
        // 结构一致但名义类型不同；运行期仍是同一个 signal。
        ...(init?.headers ?? {}),
      },
      signal: controller.signal as unknown as AbortSignal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, reason: friendlyHttpError(res.status, text), status: res.status };
    }
    return { ok: true, data: (await res.json()) as T };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: msg.includes("abort") ? `请求超时（${cfg.timeoutMs ?? 15_000}ms）` : msg,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 探活。
 *
 * 用 `/api/settings` 而不是 `/`：根路径返回 HTML 静态页，不能证明 API 存活。
 * 任何 2xx 都算在线；连不上/超时算离线。
 */
export async function probeService(cfg: WechatServiceConfig): Promise<ServiceStatus> {
  const started = Date.now();
  const r = await request<unknown>(cfg, "/api/settings");
  if (r.ok) return { online: true, latencyMs: Date.now() - started };
  // 服务在跑但该接口 404，也说明进程活着；只有网络错误才算离线
  if (r.status !== undefined) {
    return { online: false, reason: `服务已响应但接口不可用（${r.reason}）` };
  }
  return { online: false, reason: r.reason };
}

/** 触发「采集某公众号最新 N 篇」。返回 taskId 供轮询。 */
export async function collectLatest(
  cfg: WechatServiceConfig,
  opts: { fakeid: string; accountName?: string; limit?: number; skipExisting?: boolean },
): Promise<{ ok: true; taskId: string } | { ok: false; reason: string }> {
  const r = await request<{ task_id?: string; taskId?: string; error?: string }>(
    cfg,
    "/api/articles/collect-latest",
    {
      method: "POST",
      body: JSON.stringify({
        fakeid: opts.fakeid,
        account_name: opts.accountName ?? "",
        limit: opts.limit ?? 50,
        skip_existing: opts.skipExisting ?? true,
      }),
    },
  );
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.data.error) return { ok: false, reason: r.data.error };
  const taskId = r.data.task_id ?? r.data.taskId ?? "";
  if (!taskId) return { ok: false, reason: "服务端未返回 task_id" };
  return { ok: true, taskId };
}

/** 查任务状态。 */
export async function collectStatus(
  cfg: WechatServiceConfig,
  taskId: string,
): Promise<{ ok: true; data: CollectStatus } | { ok: false; reason: string }> {
  const r = await request<Record<string, unknown>>(
    cfg,
    `/api/articles/download-status/${encodeURIComponent(taskId)}`,
  );
  if (!r.ok) return { ok: false, reason: r.reason };

  /*
    字段名以服务端实际返回为准（实测 /api/articles/download-status/:id）：
      { status, completed, failed, total, scanned, current, results[], ... }
    注意：
    - 没有 progress 字段，进度要用 completed/total 算
    - 下载数叫 completed，不是 downloaded
    - current 是给人看的一句话（如「采集已完成」），比 message 更贴切
  */
  const d = r.data;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;

  const completed = num(d.completed);
  const total = num(d.total);
  const progress =
    completed !== null && total !== null && total > 0
      ? Math.round((completed / total) * 100)
      : null;

  return {
    ok: true,
    data: {
      taskId,
      status: typeof d.status === "string" ? d.status : "unknown",
      progress,
      message: typeof d.current === "string" ? d.current : "",
      downloaded: completed,
      total,
      failed: num(d.failed),
      scanned: num(d.scanned),
      results: Array.isArray(d.results)
        ? (d.results as Array<Record<string, unknown>>).map((x) => ({
            title: typeof x.title === "string" ? x.title : "",
            success: x.success === true,
            path: typeof x.path === "string" ? x.path : undefined,
            error: typeof x.error === "string" ? x.error : undefined,
          }))
        : [],
    },
  };
}
