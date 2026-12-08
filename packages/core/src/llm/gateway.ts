import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ModelRoute, TaskKind } from "@ws/shared";

export type GatewayConfig = {
  baseUrl: string;
  apiKey: string;
  /** 协议：openai = OpenAI 兼容；anthropic = Anthropic 原生 */
  protocol?: "openai" | "anthropic";
  /** OpenAI 格式下的请求协议：chat_completions（默认）| responses */
  requestProtocol?: "chat_completions" | "responses";
};

export function createGatewayProvider(cfg: GatewayConfig) {
  return createOpenAICompatible({
    name: "local-gateway",
    baseURL: cfg.baseUrl.replace(/\/$/, ""),
    apiKey: cfg.apiKey,
  });
}

/**
 * 拉取网关的模型清单，带上分类所需的元数据
 * （输出模态 modalities、思考档位 supported_reasoning_levels、工具能力）。
 */
export async function listGatewayModelInfos(cfg: GatewayConfig) {
  const url = `${cfg.baseUrl.replace(/\/$/, "")}/models`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Gateway /models failed: HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    data?: Array<{
      id: string;
      display_name?: string;
      modalities?: { input?: string[]; output?: string[] };
      reasoning?: boolean;
      supported_reasoning_levels?: Array<{ effort?: string }>;
      supported_parameters?: string[];
      native_endpoints?: string[];
    }>;
  };
  return json.data ?? [];
}

/** 只取模型 ID 的轻量版本（保持旧调用方兼容）。 */
export async function listGatewayModels(cfg: GatewayConfig) {
  const infos = await listGatewayModelInfos(cfg);
  return infos.map((m) => m.id);
}

export type ResolvedRoute = {
  task: TaskKind;
  modelId: string;
  usedFallback: boolean;
  timeoutMs: number;
};

export function pickModel(
  task: TaskKind,
  route: ModelRoute,
  preferFallback = false,
): ResolvedRoute {
  const modelId =
    preferFallback && route.fallback ? route.fallback : route.primary;
  return {
    task,
    modelId,
    usedFallback: Boolean(preferFallback && route.fallback),
    timeoutMs: route.timeoutMs ?? 60_000,
  };
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function shouldFailover(err: unknown): boolean {
  if (!err) return false;
  // AI SDK 的 APICallError 带 statusCode；5xx 和 429 都值得换模型
  const status = (err as { statusCode?: unknown }).statusCode;
  if (typeof status === "number" && (status >= 500 || status === 429)) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("超时") ||
    msg.includes("500") ||
    msg.includes("502") ||
    msg.includes("503") ||
    msg.includes("504") ||
    msg.includes("bad gateway") ||
    msg.includes("service unavailable") ||
    msg.includes("internal server error") ||
    msg.includes("fetch failed") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    // 连接层失败一律值得换模型：网关地址写错/端口不通时，AI SDK 抛的是
    // "Cannot connect to API: bad port" 这类文案，不含上面任何关键词。
    msg.includes("cannot connect") ||
    msg.includes("bad port") ||
    msg.includes("connection refused") ||
    msg.includes("connection reset")
  );
}
