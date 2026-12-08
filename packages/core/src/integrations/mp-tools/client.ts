/**
 * mp-tools 通用 HTTP 客户端（内联，避免 core 跨包依赖 @ws/wechat）。
 * 与 @ws/wechat 的 request 同构：超时 abort + 错误透出 + 非 2xx 捕获 body。
 */

export type MpToolsClientConfig = {
  /** 服务地址，如 http://127.0.0.1:9001 */
  baseUrl: string;
  /** 请求超时毫秒，默认 15 秒 */
  timeoutMs?: number;
};

function url(cfg: MpToolsClientConfig, p: string): string {
  return `${cfg.baseUrl.replace(/\/$/, "")}${p}`;
}

/**
 * 采集服务非 2xx 响应 → 可读中文原因。
 *
 * 堵点 4：上游常返回 `{"error":"解析..."}` 这类 JSON，
 * 直接把响应体原文拼进 toast 会出现「HTTP 500: {"error":"解..."}」——
 * 既未解码 unicode 转义，又把「上游抓取失败」误写成看起来像本地 HTTP 错误。
 * 这里：① 提取 error/message 字段并交给 JSON.parse 自动解码转义；
 * ② 按状态码给出「采集服务侧」前缀，明确不是 Octopus 本地故障。
 */
function friendlyHttpError(status: number, text: string): string {
  const stage =
    status === 404
      ? "采集服务接口不存在或已变更"
      : status === 401 || status === 403
        ? "采集服务鉴权失败"
        : status >= 500
          ? "采集服务内部错误"
          : `采集服务返回 HTTP ${status}`;
  const detail = extractErrorMessage(text);
  return detail ? `${stage}：${detail}` : `${stage}（未返回具体原因）`;
}

/** 从响应体提取 error/message/detail，自动解码 \uXXXX；纯文本原样返回。 */
function extractErrorMessage(text: string): string {
  const raw = text.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const key of ["error", "message", "detail", "reason"]) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
    }
  } catch {
    /* 非 JSON 响应体，按纯文本处理 */
  }
  return raw.slice(0, 200);
}

export async function request<T>(
  cfg: MpToolsClientConfig,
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
        ...(init?.headers ?? {}),
      },
      signal: controller.signal as unknown as AbortSignal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        reason: friendlyHttpError(res.status, text),
        status: res.status,
      };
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
