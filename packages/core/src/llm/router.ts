import { generateText, stepCountIs, streamText, tool, type ModelMessage } from "ai";
import { z } from "zod";
import type { ModelRoutes, TaskKind, TestConnectionResult } from "@ws/shared";
import {
  createGatewayProvider,
  listGatewayModels,
  pickModel,
  shouldFailover,
  withTimeout,
  type GatewayConfig,
  type ResolvedRoute,
} from "./gateway.js";

/**
 * 可能被模型写成 JSON 字符串的数组型工具参数字段。
 * 集中在提案类工具（分镜 pages、成稿 tags/pageTexts、素材 facts 等）。
 */
const ARRAY_STRING_FIELDS = [
  "pages",
  "tags",
  "pageTexts",
  "characters",
  "facts",
  "openQuestions",
] as const;

export type LlmContext = {
  gateway: GatewayConfig;
  routes: ModelRoutes;
};

function headerValue(
  headers: Record<string, string> | undefined,
  names: string[],
): string | undefined {
  for (const name of names) {
    const entry = Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name);
    const value = entry?.[1]?.trim();
    if (value) return value;
  }
  return undefined;
}

function timeoutFailure(model: string, started: number): TestConnectionResult {
  return {
    ok: false,
    latencyMs: Date.now() - started,
    model,
    stage: "timeout",
    upstreamStatus: 0,
    retryCount: 0,
    message: "上游模型服务响应超时，请稍后重试；超时不代表模型不可用。",
  };
}

export async function testGatewayConnection(ctx: LlmContext, modelId?: string): Promise<TestConnectionResult> {
  const started = Date.now();
  let model: string | undefined = modelId ?? ctx.routes.writing.primary;
  if (!model) {
    try {
      model = (await listGatewayModels(ctx.gateway))[0];
    } catch {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        stage: "upstream",
        upstreamStatus: 0,
        message: "无法连接上游模型服务，请检查网关地址、网络及供应商状态。",
      };
    }
  }
  if (!model) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      stage: "configuration",
      message: "网关没有可用模型",
    };
  }

  const timeoutMs = ctx.routes.writing.timeoutMs ?? 30_000;
  try {
    const provider = createGatewayProvider(ctx.gateway);
    await withTimeout(
      generateText({
        model: provider.chatModel(model),
        prompt: "只回复：ok",
        // 连通性探测只调用一次，避免默认重试把延迟和费用放大。
        maxRetries: 0,
        maxOutputTokens: 16,
      }),
      timeoutMs,
      "testConnection",
    );
    return {
      ok: true,
      latencyMs: Date.now() - started,
      model,
      stage: "upstream",
      upstreamStatus: 200,
      retryCount: 0,
      message: `连接成功（${model}）`,
    };
  } catch (err) {
    if (err instanceof Error && /timed out after/i.test(err.message)) {
      return timeoutFailure(model, started);
    }
    const details = err as {
      statusCode?: unknown;
      responseHeaders?: Record<string, string>;
      name?: unknown;
    };
    const upstreamStatus = typeof details.statusCode === "number" ? details.statusCode : 0;
    const providerRid = headerValue(details.responseHeaders, ["x-request-id", "request-id", "x-magpie-rid"]);
    const stage = upstreamStatus === 0
      ? details.name === "AI_TypeValidationError" ? "response" : "upstream"
      : "upstream";
    return {
      ok: false,
      latencyMs: Date.now() - started,
      model,
      stage,
      upstreamStatus,
      ...(providerRid ? { providerRid } : {}),
      retryCount: 0,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export const draftNoteTool = tool({
  description:
    "把一条备忘草稿记到运行记录。不写内容库、不发布。调用前必须等人确认。",
  inputSchema: z.object({
    title: z.string().describe("备忘标题"),
    body: z.string().describe("备忘正文"),
  }),
  // AI SDK 5+/7: pause for human confirmation before execute
  needsApproval: true,
  execute: async ({ title, body }) => {
    return {
      saved: true,
      title,
      body,
      note: "已记入 agent_runs，未写入 contents",
      costUsd: 0,
    };
  },
});

/** 这些流事件说明模型已经真正开始输出（不是 SDK 自己发的 start 事件）。 */
const FIRST_OUTPUT_TYPES = new Set([
  "text-delta",
  "text-start",
  "reasoning-delta",
  "reasoning-start",
  "tool-input-start",
  "tool-call",
  "finish",
]);

export type FirstOutputProbe =
  | { ok: true }
  | { ok: false; reason: string; retryable: boolean };

export type SanitizeOptions = {
  tools?: Record<string, unknown>;
  maxMessages?: number;
  maxTextChars?: number;
};

/**
 * 清洗并紧缩发给模型的历史消息：
 * 1. 严格剥离未在本次请求 tools 中声明的非法/跨阶段历史 tool-call；
 * 2. 保证 tool-call 与 tool-result 双向严格配对，剔除孤立调用与孤立结果（彻底杜绝网关 400 Invalid request parameters）；
 * 3. 避免产生空 content 的 assistant 消息；
 * 4. 截断超长单段文本并应用滑动窗口，把 Token 消耗控制在安全区间。
 */
export function compactAndSanitizeMessages(
  messages: ModelMessage[],
  opts?: SanitizeOptions,
): ModelMessage[] {
  if (!messages || messages.length === 0) return [];

  const allowedToolNames = new Set(Object.keys(opts?.tools ?? {}));
  const maxTextChars = opts?.maxTextChars ?? 3500;
  const maxMessages = opts?.maxMessages ?? 14;

  const truncateText = (text: string): string => {
    if (!text || text.length <= maxTextChars) return text;
    return `${text.slice(0, maxTextChars)}\n…(内容已精简)`;
  };

  // 第一遍扫描：收集当前 tools 允许且具有双向配对的合法 toolCallId
  const declaredCalls = new Map<string, string>(); // toolCallId -> toolName
  const answeredCalls = new Set<string>(); // toolCallId

  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p && typeof p === "object" && (p as { type?: string }).type === "tool-call") {
          const call = p as { type: "tool-call"; toolCallId: string; toolName: string };
          if (call.toolCallId && call.toolName && allowedToolNames.has(call.toolName)) {
            declaredCalls.set(call.toolCallId, call.toolName);
          }
        }
      }
    } else if (m.role === "tool" && Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p && typeof p === "object" && (p as { type?: string }).type === "tool-result") {
          const res = p as { type: "tool-result"; toolCallId: string };
          if (res.toolCallId && declaredCalls.has(res.toolCallId)) {
            answeredCalls.add(res.toolCallId);
          }
        }
      }
    }
  }

  const validToolCallIds = new Set(
    [...declaredCalls.keys()].filter((id) => answeredCalls.has(id)),
  );

  // 第二遍扫描：过滤并重构消息 parts
  const sanitized: ModelMessage[] = [];

  for (const m of messages) {
    if (m.role === "user") {
      if (typeof m.content === "string") {
        sanitized.push({
          role: "user",
          content: truncateText(m.content),
        });
      } else if (Array.isArray(m.content)) {
        const cleanedParts = m.content.map((p) => {
          if (p && typeof p === "object" && (p as { type?: string }).type === "text") {
            const tp = p as { type: "text"; text: string };
            return { ...tp, text: truncateText(tp.text) };
          }
          return p;
        });
        sanitized.push({
          role: "user",
          content: cleanedParts as never,
        });
      } else {
        sanitized.push(m);
      }
    } else if (m.role === "assistant") {
      if (typeof m.content === "string") {
        sanitized.push({
          role: "assistant",
          content: truncateText(m.content),
        });
      } else if (Array.isArray(m.content)) {
        const cleanedParts = m.content
          .map((p) => {
            if (p && typeof p === "object") {
              const type = (p as { type?: string }).type;
              if (type === "text") {
                const tp = p as { type: "text"; text: string };
                return { ...tp, text: truncateText(tp.text) };
              }
              if (type === "tool-call") {
                const call = p as { type: "tool-call"; toolCallId: string };
                if (validToolCallIds.has(call.toolCallId)) {
                  return p;
                }
                return null;
              }
            }
            return p;
          })
          .filter(Boolean);

        // 如果原有 tool-call 被剥离导致 parts 为空，补充占位文本，防止网关报空消息 400
        if (cleanedParts.length === 0) {
          sanitized.push({
            role: "assistant",
            content: [{ type: "text", text: "（已完成该阶段前置检索与分析）" }],
          } as never);
        } else {
          sanitized.push({
            role: "assistant",
            content: cleanedParts as never,
          });
        }
      } else {
        sanitized.push(m);
      }
    } else if (m.role === "tool") {
      if (Array.isArray(m.content)) {
        const cleanedParts = m.content
          .filter((p) => {
            if (p && typeof p === "object" && (p as { type?: string }).type === "tool-result") {
              const res = p as { type: "tool-result"; toolCallId: string };
              return validToolCallIds.has(res.toolCallId);
            }
            return false;
          })
          .map((p) => {
            // 上游已按 type === "tool-result" 过滤，此处只剩 ToolResultPart；
            // 联合类型不能直接窄化断言，先经 unknown 中转。
            const res = p as unknown as { type: "tool-result"; result: unknown };
            if (typeof res.result === "string" && res.result.length > maxTextChars) {
              return { ...res, result: truncateText(res.result) };
            }
            return res;
          });

        // 仅当包含有效 tool-result 时才保留整条 tool 消息
        if (cleanedParts.length > 0) {
          sanitized.push({
            role: "tool",
            content: cleanedParts as never,
          });
        }
      }
    } else {
      sanitized.push(m);
    }
  }

  // 第三步：滑动窗口裁剪（确保以 user 消息作为合理起点）
  if (sanitized.length <= maxMessages) {
    return sanitized;
  }

  let startIdx = sanitized.length - maxMessages;
  while (startIdx < sanitized.length && sanitized[startIdx]?.role !== "user") {
    startIdx++;
  }

  if (startIdx >= sanitized.length) {
    let fallbackIdx = sanitized.length - 1;
    while (fallbackIdx >= 0 && sanitized[fallbackIdx]?.role !== "user") {
      fallbackIdx--;
    }
    startIdx = Math.max(0, fallbackIdx);
  }

  return sanitized.slice(startIdx);
}

/**
 * 读流的一个 tee 分支，等到第一条真实输出、错误或超时。
 * streamText 的错误不会 throw，而是以 error 事件出现在流里，所以必须这样探测。
 */
export async function probeFirstOutput(
  fullStream: AsyncIterable<{ type: string; error?: unknown }>,
  timeoutMs: number,
): Promise<FirstOutputProbe> {
  const iterator = fullStream[Symbol.asyncIterator]();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<FirstOutputProbe>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, reason: `首个输出超时（${timeoutMs}ms）`, retryable: true }),
      timeoutMs,
    );
  });
  const read = (async (): Promise<FirstOutputProbe> => {
    while (true) {
      const { value, done } = await iterator.next();
      if (done) return { ok: false, reason: "模型没有返回任何内容", retryable: true };
      if (value.type === "error") {
        const err = value.error;
        const asErr = err instanceof Error ? err : new Error(String(err));
        return { ok: false, reason: asErr.message, retryable: shouldFailover(asErr) };
      }
      if (FIRST_OUTPUT_TYPES.has(value.type)) return { ok: true };
    }
  })().catch(
    (err): FirstOutputProbe => ({
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
      retryable: shouldFailover(err),
    }),
  );
  try {
    return await Promise.race([read, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    // 只是探测用的分支，读完就放掉；不影响另一条分支给前端推流
    void iterator.return?.();
  }
}

export function createConvergencePrepareStep(opts: {
  maxSteps: number;
  terminalToolName: string;
  system: string;
}) {
  const { maxSteps, terminalToolName, system } = opts;
  // 在倒数第 2 步起强制收窄为提交工具，留出 1 次纠错余量
  const convergeAtStep = Math.max(2, maxSteps - 2);
  return ({
    stepNumber,
    steps,
  }: {
    stepNumber: number;
    steps: Array<{ toolCalls?: Array<{ toolName?: string }> }>;
  }) => {
    if (stepNumber < convergeAtStep) return undefined;
    const alreadySubmitted = steps.some((s) =>
      s.toolCalls?.some((c) => c.toolName === terminalToolName),
    );
    if (alreadySubmitted) return undefined;
    return {
      activeTools: [terminalToolName],
      system: `${system}\n\n[系统收敛指令] 你已经接近本轮最大步数上限（第 ${stepNumber + 1}/${maxSteps} 步）。请立即停止继续检索或抓取，直接基于目前已收集到的全部真实素材与上下文，调用 ${terminalToolName} 工具提交结构化产物；不要再调用其他检索工具。`,
    };
  };
}

export async function streamHelloAgent(opts: {
  ctx: LlmContext;
  task?: TaskKind;
  messages: ModelMessage[];
  /** Extra system context (e.g. active account specs). */
  specContext?: string;
  accountLabel?: string;
  /** Override system prompt (pipeline agent). */
  system?: string;
  /** Extra / replacement tools. */
  tools?: Record<string, unknown>;
  /** 最大工具调用步数（未传时：有 tools 为 8，无 tools 为 3） */
  maxSteps?: number;
  /** 进入尾步时强制收敛到指定提交工具名（如 propose_fact_pack），避免耗尽步数静默结束 */
  terminalToolName?: string;
  maxOutputTokens?: number;
  /** 用户在界面上点了「换模型」重试：直接用备用模型 */
  preferFallback?: boolean;
  /** 用户在对话框里显式选的模型（覆盖任务路由的主模型） */
  modelOverride?: string | null;
  /** 思考档位：none / low / medium / high / xhigh / max */
  reasoningEffort?: string | null;
  onResolvedModel?: (info: {
    modelId: string;
    usedFallback: boolean;
    /** 主模型失败才切到备用时，写主模型失败原因 */
    failoverReason?: string;
  }) => void;
}) {
  const task = opts.task ?? "writing";
  const route = opts.ctx.routes[task];
  const provider = createGatewayProvider(opts.ctx.gateway);
  const accountLine = opts.accountLabel
    ? `当前账号：${opts.accountLabel}。`
    : "";
  const specBlock = opts.specContext
    ? `\n\n## 当前账号规范（请引用其中真实片段作答）\n${opts.specContext}`
    : "";
  const system =
    opts.system ??
    `你是自媒体工作台的 Hello Agent。用中文简短回复。${accountLine}当用户要求记备忘、记下、保存草稿时，调用 draft_note 工具。工具执行前需要人确认；确认卡片会写明「约 ¥0 · 失败不计费」「只生成草稿，不会发布」。回答规范/画像/文风相关问题时，必须引用下方规范中的原文片段，不要编造。${specBlock}`;

  const tools = (opts.tools ?? { draft_note: draftNoteTool }) as Parameters<
    typeof streamText
  >[0]["tools"];

  const sanitizedMessages = compactAndSanitizeMessages(opts.messages, {
    tools: tools as Record<string, unknown>,
  });

  const timeoutMs = route.timeoutMs ?? 60_000;
  const override = opts.modelOverride?.trim();
  const effort = opts.reasoningEffort?.trim();

  const maxSteps = opts.maxSteps ?? (opts.tools ? 8 : 3);
  const terminalToolName =
    opts.terminalToolName && tools && opts.terminalToolName in (tools as Record<string, unknown>)
      ? opts.terminalToolName
      : undefined;
  const prepareStep = terminalToolName
    ? createConvergencePrepareStep({ maxSteps, terminalToolName, system })
    : undefined;

  /**
   * 模型偶发把数组参数序列化成 JSON 字符串（实测 propose_storyboard 的 pages 被传成
   * "[{\"page\":...}]"），SDK 校验失败会让整次提案变成 failed、不进入审批。
   * 这里只在「字段值是可解析的 JSON 数组字符串」时做一次无损还原，其余情况返回 null，
   * 让 SDK 按默认逻辑报错——不掩盖真正的参数错误。
   */
  const repairArrayStringFields = (input: unknown): string | null => {
    if (typeof input !== "string") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    let changed = false;
    for (const key of ARRAY_STRING_FIELDS) {
      const value = record[key];
      if (typeof value !== "string" || !value.trim().startsWith("[")) continue;
      try {
        const arr = JSON.parse(value) as unknown;
        if (Array.isArray(arr)) {
          record[key] = arr;
          changed = true;
        }
      } catch {
        /* 不是合法 JSON，保持原样交给默认校验 */
      }
    }
    return changed ? JSON.stringify(record) : null;
  };

  const start = (preferFallback: boolean) => {

    // 用户显式选的模型优先；它失败时不再自动切备用（那是用户自己的选择）
    const resolved: ResolvedRoute = override
      ? {
          task,
          modelId: override,
          usedFallback: false,
          timeoutMs,
        }
      : pickModel(task, route, preferFallback);
    const abort = new AbortController();
    const result = streamText({
      model: provider.chatModel(resolved.modelId),
      system,
      messages: sanitizedMessages,
      tools,
      stopWhen: stepCountIs(maxSteps),
      ...(prepareStep
        ? {
            prepareStep: prepareStep as Parameters<typeof streamText>[0]["prepareStep"],
          }
        : {}),
      maxOutputTokens: opts.maxOutputTokens ?? 1200,
      // 工具参数校验失败时先尝试还原「数组被序列化成字符串」的情况，避免整次提案丢失
      repairToolCall: async ({ toolCall }) => {
        const repaired = repairArrayStringFields(toolCall.input);
        return repaired ? { ...toolCall, input: repaired } : null;
      },
      // 网关实测支持 reasoning_effort（OpenAI 兼容扩展字段）
      ...(effort
        ? { providerOptions: { "local-gateway": { reasoningEffort: effort } } }
        : {}),
      // core 的 lib 是 ES2022（不引入 DOM），Node 与 ai 包各声明了一份 AbortSignal，
      // 结构一致但名义类型不同；这里只做类型对齐，运行期仍是同一个 signal。
      abortSignal: abort.signal as Parameters<typeof streamText>[0]["abortSignal"],
    });
    return { result, resolved, abort };
  };

  const wantFallbackFirst = Boolean(opts.preferFallback && route.fallback);
  const first = start(wantFallbackFirst);
  const probe = await probeFirstOutput(first.result.fullStream, timeoutMs);
  if (probe.ok) {
    opts.onResolvedModel?.({
      modelId: first.resolved.modelId,
      usedFallback: first.resolved.usedFallback,
    });
    return first.result;
  }

  // 首个输出前失败：能切就切备用模型（只切一次），否则把原因抛给调用方
  first.abort.abort();
  // 用户显式选了模型时不自动换模型——那是用户自己的选择，换了就违背意图
  if (!override && !wantFallbackFirst && route.fallback && probe.retryable) {
    const second = start(true);
    const probe2 = await probeFirstOutput(second.result.fullStream, timeoutMs);
    if (!probe2.ok) {
      second.abort.abort();
      throw new Error(`主模型与备用模型都失败：${probe.reason}；${probe2.reason}`);
    }
    opts.onResolvedModel?.({
      modelId: second.resolved.modelId,
      usedFallback: true,
      failoverReason: probe.reason,
    });
    return second.result;
  }
  throw new Error(probe.reason);
}
