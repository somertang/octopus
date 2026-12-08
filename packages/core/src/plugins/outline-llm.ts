/**
 * 插件大纲阶段的文本模型接入（docs/42 §7.2 遗留）。
 *
 * 边界：
 * - 由宿主调用，不经插件子进程：子进程的最小环境里没有网关地址与凭据。
 * - 复用「模型目录」的 text 类模型，不新增第二套密钥。
 * - 本地网关不支持 responseFormat（见 llm/vision.ts 的实测记录），
 *   因此用 generateText + 自行提取 JSON + 严格校验，而不是 generateObject。
 * - 一次调用生成全部页，不按页拆多次：token 成本与失败面都更小。
 */
import type { Db } from "@ws/db";
import { generateText, type ModelMessage } from "ai";
import { createGatewayProvider, withTimeout, type GatewayConfig } from "../llm/gateway.js";
import { readModelCatalog, readModelCatalogWithSecrets } from "../llm/catalog.js";
import { routeFromCatalog } from "../llm/route-from-catalog.js";
import { checkTextCompliance } from "../kernel/rules.js";

/** 每页标题与正文的长度上限（按 Unicode 字符计，不含首尾空白）。 */
export const OUTLINE_LIMITS = { heading: 20, body: 120 } as const;

export type OutlinePage = { index: number; heading: string; body: string };

/** 大纲来源：模板（适配器）/ 文本模型 / 人工编辑过。 */
export type OutlineSource = "template" | "llm" | "manual";

/**
 * `plugin_runs.outline` 里存的大纲文档。
 *
 * 这里刻意只用 JSON 内字段、不新增数据库列：
 * `outline` 本来就是 text 列存 JSON，加字段不需要迁移。
 * `original` 是模型首次产出快照，用于「恢复模型原文」——重跑模型要再付一次 token，
 * 而用户多数时候只是误改。
 */
export interface OutlineDocument {
  source?: OutlineSource;
  modelId?: string;
  generatedAt?: string;
  editedAt?: string;
  pages: OutlinePage[];
  /** 生成/保存时算出的合规问题（硬禁词等），供 UI 首次加载就跑出红框 */
  issues?: string[];
  /** 软提示（站外链接等），同样供 UI 直接展示 */
  warnings?: string[];
  original?: {
    pages: OutlinePage[];
    modelId?: string;
    generatedAt?: string;
    issues?: string[];
    warnings?: string[];
  };
}

export interface TextModelOption {
  key: string;
  gatewayName: string;
  modelId: string;
  displayName: string | null;
}

/** 模型目录里可作大纲生成的 text 类模型（仅展示用，不含密钥）。 */
export function listTextModels(db: Db): TextModelOption[] {
  const catalog = readModelCatalog(db);
  const gatewayName = new Map(catalog.gateways.map((g) => [g.id, g.name]));
  return catalog.models
    .filter((m) => m.category === "text")
    .map((m) => ({
      key: m.key,
      gatewayName: gatewayName.get(m.gatewayId) ?? m.gatewayId,
      modelId: m.modelId,
      displayName: m.displayName ?? null,
    }));
}

/**
 * 解析大纲要用的文本模型：指定了目录条目就用它，否则退回「模型目录的 text 类默认」。
 * 两者都拿不到可用网关时抛错——宁可在入口失败，也不要静默换成模板。
 */
export function resolveTextRoute(
  db: Db,
  preferredKey?: string | null,
): { gateway: GatewayConfig; modelId: string; modelKey: string | null } {
  if (preferredKey) {
    const catalog = readModelCatalogWithSecrets(db);
    const hit = catalog.models.find((m) => m.key === preferredKey && m.category === "text");
    if (hit) {
      const gw = catalog.gateways.find((g) => g.id === hit.gatewayId);
      const apiKey =
        catalog.gatewaySecrets[hit.gatewayId]?.trim() || process.env.GATEWAY_API_KEY?.trim() || "";
      if (gw && apiKey) {
        return {
          gateway: {
            baseUrl: gw.baseUrl,
            apiKey,
            protocol: gw.protocol,
            requestProtocol: gw.requestProtocol,
          },
          modelId: hit.modelId,
          modelKey: hit.key,
        };
      }
      throw new Error(`大纲模型「${preferredKey}」所在网关缺少可用密钥。`);
    }
    throw new Error(`指定的大纲模型不在模型目录中：${preferredKey}`);
  }
  const resolved = routeFromCatalog(db, "text");
  return { gateway: resolved.gateway, modelId: resolved.modelId, modelKey: resolved.modelKey };
}

/* ------------------------------------------------------------------ *
 * 校验
 * ------------------------------------------------------------------ */

function charLength(text: string) {
  return Array.from(text).length;
}

/** 从模型输出里提取第一个完整 JSON 对象（容忍 ```json 包裹与前后解释文字）。 */
export function extractOutlineJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = fenced?.[1] ?? text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("大纲模型没有返回 JSON 对象。");
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new Error("大纲模型返回的 JSON 无法解析。");
  }
}

/**
 * 把任意形状的页数组收敛成严格的 `OutlinePage[]`。
 * 页数必须恰好等于 `unitCount`：页序与 unit 一一对应，要么齐、要么不落库。
 */
export function normalizeOutlinePages(
  input: unknown,
  unitCount: number,
): { pages: OutlinePage[]; errors: string[] } {
  const errors: string[] = [];
  const raw =
    input && typeof input === "object" && Array.isArray((input as { pages?: unknown }).pages)
      ? ((input as { pages: unknown[] }).pages)
      : null;
  if (!raw) {
    return { pages: [], errors: ["大纲缺少 pages 数组。"] };
  }
  if (raw.length !== unitCount) {
    errors.push(`大纲必须是 ${unitCount} 页，实际 ${raw.length} 页。`);
  }

  const pages: OutlinePage[] = [];
  raw.slice(0, unitCount).forEach((item, i) => {
    const index = i + 1;
    const obj = (item ?? {}) as { heading?: unknown; body?: unknown };
    const heading = typeof obj.heading === "string" ? obj.heading.trim() : "";
    const body = typeof obj.body === "string" ? obj.body.trim() : "";
    if (!heading) errors.push(`第 ${index} 页缺少标题。`);
    else if (charLength(heading) > OUTLINE_LIMITS.heading) {
      errors.push(`第 ${index} 页标题 ${charLength(heading)} 字，超过 ${OUTLINE_LIMITS.heading} 字。`);
    }
    if (!body) errors.push(`第 ${index} 页缺少正文。`);
    else if (charLength(body) > OUTLINE_LIMITS.body) {
      errors.push(`第 ${index} 页正文 ${charLength(body)} 字，超过 ${OUTLINE_LIMITS.body} 字。`);
    }
    pages.push({ index, heading, body });
  });

  return { pages: errors.length === 0 ? pages : [], errors };
}

/**
 * 大纲级合规检查：复用全库禁词表、导流话术与外链检测。
 * 返回的问题一律带页码，方便前端就地定位。
 */
export function checkOutlineCompliance(pages: OutlinePage[]): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const page of pages) {
    const res = checkTextCompliance({
      title: page.heading,
      body: page.body,
      platform: "general",
    });
    for (const e of res.errors) errors.push(`第 ${page.index} 页${e}`);
    for (const w of res.warnings) warnings.push(`第 ${page.index} 页${w}`);
  }
  return { errors, warnings };
}

/* ------------------------------------------------------------------ *
 * 调用
 * ------------------------------------------------------------------ */

function buildPrompt(input: {
  unitCount: number;
  materials: Array<{ title: string; excerpt?: string }>;
  spec?: { workspaceName?: string; description?: string | null; notes?: string[] };
}) {
  const materialLines = input.materials
    .map((m, i) => `${i + 1}. ${m.title}${m.excerpt ? ` —— ${m.excerpt}` : ""}`)
    .join("\n");
  const specLines = (input.spec?.notes ?? []).filter(Boolean).join("\n");
  return [
    `你是中文科普图文的策划编辑。请为一次「${input.unitCount} 页竖版图文」写好每页的标题与正文。`,
    specLines ? `工作空间规范：\n${specLines}` : "",
    `本次可用素材：\n${materialLines || "（无具体素材，请围绕主题的常识层面展开）"}`,
    "",
    "写作要求：",
    `1. 一共 ${input.unitCount} 页，逐页递进：第 1 页抛问题吸引注意，中间页解释原因与判据，末尾页给可执行的行动建议。`,
    `2. 每页标题不超过 ${OUTLINE_LIMITS.heading} 个字，正文不超过 ${OUTLINE_LIMITS.body} 个字，正文写清本页要说的事，不要喊口号。`,
    "3. 只基于提供的素材与常识推理，不得编造具体数字、机构名或研究结论。",
    "4. 正文里不要出现任何网址、二维码、联系方式或平台名称，也不要诱导关注与私信。",
    "5. 不要写成诗、不要用表情符号，用平实的说明口吻。",
    "",
    "只输出如下 JSON，不要任何解释文字：",
    '{"pages":[{"index":1,"heading":"标题","body":"正文"}]}',
    `pages 必须是 ${input.unitCount} 项，index 从 1 连续递增。`,
  ]
    .filter(Boolean)
    .join("\n");
}

export interface OutlineLlmResult {
  ok: true;
  pages: OutlinePage[];
  modelId: string;
  modelKey: string | null;
  usage: { inputTokens?: number; outputTokens?: number };
  /** 硬违规（禁词/导流），落库后在确认时阻断 */
  issues: string[];
  warnings: string[];
}

export interface OutlineLlmFailure {
  ok: false;
  /** 人类可读的失败原因，写入运行账本的 error 字段 */
  reason: string;
  modelId?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

/**
 * 用文本模型生成大纲。
 *
 * 失败一律返回 `ok: false` 而不是抛异常：调用方要把原因落进运行账本，
 * 不能因为抛错丢掉「为什么失败」这一条信息。校验不过与调用失败同等对待，
 * 都不落库、也不悄悄换成模板大纲。
 */
export async function generateOutlineWithLlm(input: {
  db: Db;
  unitCount: number;
  materials: Array<{ title: string; excerpt?: string }>;
  spec?: { workspaceName?: string; description?: string | null; notes?: string[] };
  modelKey?: string | null;
  timeoutMs?: number;
}): Promise<OutlineLlmResult | OutlineLlmFailure> {
  let route: ReturnType<typeof resolveTextRoute>;
  try {
    route = resolveTextRoute(input.db, input.modelKey);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }

  const timeoutMs = input.timeoutMs ?? 90_000;
  let text = "";
  let usage: { inputTokens?: number; outputTokens?: number } = {};
  try {
    const provider = createGatewayProvider(route.gateway);
    const res = await withTimeout(
      generateText({
        model: provider.chatModel(route.modelId),
        messages: [{ role: "user", content: buildPrompt(input) }] as ModelMessage[],
        maxOutputTokens: Math.max(1200, input.unitCount * 260),
        // 默认会重试 3 次：一次失败实际打三次网关、按三次 token 计费，
        // 而用户只看到「生成失败」。大纲生成改为一次一判，失败原因原样回显，
        // 要不要重试由用户决定（按钮重试时会重新进入这条路径）。
        maxRetries: 0,
      }),
      timeoutMs,
      "生成六页大纲",
    );
    text = res.text.trim();
    usage = {
      inputTokens: res.usage?.inputTokens,
      outputTokens: res.usage?.outputTokens,
    };
  } catch (err) {
    return {
      ok: false,
      reason: `大纲模型调用失败：${err instanceof Error ? err.message : String(err)}（可能已产生少量 token 计费）`,
      modelId: route.modelId,
    };
  }

  let parsed: unknown;
  try {
    parsed = extractOutlineJson(text);
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
      modelId: route.modelId,
      usage,
    };
  }

  const normalized = normalizeOutlinePages(parsed, input.unitCount);
  if (normalized.errors.length > 0) {
    return {
      ok: false,
      reason: `大纲不符合要求：${normalized.errors.slice(0, 4).join("；")}`,
      modelId: route.modelId,
      usage,
    };
  }

  // 硬禁词不阻断落库：先落库让用户在确认前看到并手工修正，
  // 阻断点放在 confirmOutline，避免一次违规就把整次模型调用的钱白花。
  // 问题随文档一起存进 outline JSON，前端首次加载即可显示，不必等一次保存动作。
  const compliance = checkOutlineCompliance(normalized.pages);
  return {
    ok: true,
    pages: normalized.pages,
    modelId: route.modelId,
    modelKey: route.modelKey,
    usage,
    issues: compliance.errors,
    warnings: compliance.warnings,
  };
}
