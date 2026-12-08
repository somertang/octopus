export type ApiErrorCode =
  | "BACKEND_UNAVAILABLE"
  | "FRONTEND_UNAVAILABLE"
  | "MODEL_CONFIG_ERROR"
  | "UPSTREAM_AUTH_ERROR"
  | "UPSTREAM_FORBIDDEN"
  | "UPSTREAM_NOT_FOUND"
  | "UPSTREAM_RATE_LIMIT"
  | "UPSTREAM_ERROR"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_NETWORK_ERROR"
  | "MODEL_RESPONSE_ERROR"
  | "INVALID_REQUEST"
  | "INTERNAL_ERROR";

const DEFAULT_MESSAGES: Record<ApiErrorCode, string> = {
  BACKEND_UNAVAILABLE: "Octopus 后端服务（8787）未启动或暂时不可达，请先启动后端服务再重试。本次请求尚未到达模型。",
  FRONTEND_UNAVAILABLE: "无法连接到 Octopus 前端服务或本地网络，请求尚未到达工作台。请确认前端服务（5173）正在运行、网络未被拦截后重试；若页面能打开但接口失败，多为前端代理已停止。",
  MODEL_CONFIG_ERROR: "模型配置或默认模型解析失败，请检查模型目录与网关配置。本次请求尚未调用上游模型。",
  UPSTREAM_AUTH_ERROR: "上游模型服务认证失败（HTTP 401），请检查网关密钥是否有效。",
  UPSTREAM_FORBIDDEN: "上游模型服务拒绝访问（HTTP 403），请检查密钥权限或模型授权。",
  UPSTREAM_NOT_FOUND: "上游模型服务返回 404，请检查模型 ID、接口地址及供应商是否启用。",
  UPSTREAM_RATE_LIMIT: "上游模型服务触发限流（HTTP 429），请稍后重试或检查配额。",
  UPSTREAM_ERROR: "上游模型服务处理失败，请查看服务日志中的请求 ID 后重试。",
  UPSTREAM_TIMEOUT: "上游模型服务响应超时，请稍后重试；超时不代表模型不可用。",
  UPSTREAM_NETWORK_ERROR: "无法连接上游模型服务，请检查网关地址、网络及供应商状态。",
  MODEL_RESPONSE_ERROR: "上游模型响应无法解析，请检查接口协议与模型返回格式。",
  INVALID_REQUEST: "请求参数不正确，请检查所选模型或网关配置。",
  INTERNAL_ERROR: "Octopus 服务处理失败，请查看后端日志后重试。",
};

const CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;

export class ApiRequestError extends Error {
  readonly code: ApiErrorCode;
  readonly status?: number;
  readonly stage?: string;
  readonly model?: string;
  readonly providerRid?: string;
  readonly retryCount?: number;

  constructor(options: {
    code: ApiErrorCode;
    message?: string;
    status?: number;
    stage?: string;
    model?: string;
    providerRid?: string;
    retryCount?: number;
  }) {
    const code = options.code in DEFAULT_MESSAGES ? options.code : "INTERNAL_ERROR";
    super(options.message?.trim() || DEFAULT_MESSAGES[code]);
    this.name = "ApiRequestError";
    this.code = code;
    this.status = options.status;
    this.stage = options.stage;
    this.model = options.model;
    this.providerRid = options.providerRid;
    this.retryCount = options.retryCount;
  }
}

export function isApiRequestError(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError;
}

export function isBackendUnavailable(error: unknown): boolean {
  return isApiRequestError(error) && error.code === "BACKEND_UNAVAILABLE";
}

/** 前端服务 / 浏览器到代理链路不可达（区别于后端 8787 未启动）。 */
export function isFrontendUnavailable(error: unknown): boolean {
  return isApiRequestError(error) && error.code === "FRONTEND_UNAVAILABLE";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 浏览器 fetch 在请求未完成时抛出的异常；此时没有 HTTP 状态码。 */
export function isFetchFailure(error: unknown): boolean {
  return error instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(errorMessage(error));
}

export function parseApiErrorBody(status: number, raw: string): ApiRequestError {
  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // 代理或无 JSON 内容的异常响应统一按 HTTP 状态归类。
  }

  const detail = typeof body.detail === "string" ? body.detail.trim() : "";
  const rawMessage = [body.error, body.message, detail]
    .find((value): value is string => typeof value === "string" && Boolean(value.trim())) ?? "";
  const suppliedCode = typeof body.code === "string" && CODE_PATTERN.test(body.code)
    ? body.code as ApiErrorCode
    : undefined;
  const code = suppliedCode && suppliedCode in DEFAULT_MESSAGES
    ? suppliedCode
    : status === 503 || (status === 500 && !raw.trim())
      ? "BACKEND_UNAVAILABLE"
      : status === 401
        ? "UPSTREAM_AUTH_ERROR"
        : status === 403
          ? "UPSTREAM_FORBIDDEN"
          : status === 404
            ? "UPSTREAM_NOT_FOUND"
            : status === 429
              ? "UPSTREAM_RATE_LIMIT"
              : status >= 500
                ? "INTERNAL_ERROR"
                : "INVALID_REQUEST";

  const message = rawMessage && !/^(Internal Server Error|Bad Gateway|Service Unavailable|Failed to fetch)$/i.test(rawMessage)
    ? rawMessage
    : DEFAULT_MESSAGES[code];

  return new ApiRequestError({
    code,
    message,
    status: typeof body.status === "number" ? body.status : undefined,
    stage: typeof body.stage === "string" ? body.stage : undefined,
    model: typeof body.model === "string" ? body.model : undefined,
    providerRid: typeof body.providerRid === "string" ? body.providerRid : undefined,
    retryCount: typeof body.retryCount === "number" ? body.retryCount : undefined,
  });
}

export function describeRequestFailure(error: unknown): string {
  if (isApiRequestError(error)) return error.message;
  if (isFetchFailure(error)) return DEFAULT_MESSAGES.FRONTEND_UNAVAILABLE;
  return errorMessage(error) || DEFAULT_MESSAGES.INTERNAL_ERROR;
}

/** HTTP 200 的 { ok:false } 也要分类；后端可达不代表上游调用成功。 */
export function modelTestFailureCode(result: {
  stage?: string;
  upstreamStatus?: number;
}): ApiErrorCode {
  if (result.stage === "configuration") return "MODEL_CONFIG_ERROR";
  if (result.stage === "timeout") return "UPSTREAM_TIMEOUT";
  if (result.stage === "response") return "MODEL_RESPONSE_ERROR";
  switch (result.upstreamStatus) {
    case 401: return "UPSTREAM_AUTH_ERROR";
    case 403: return "UPSTREAM_FORBIDDEN";
    case 404: return "UPSTREAM_NOT_FOUND";
    case 429: return "UPSTREAM_RATE_LIMIT";
    case 0: return "UPSTREAM_NETWORK_ERROR";
    default: return "UPSTREAM_ERROR";
  }
}
