import { generateText, type ModelMessage } from "ai";
import { z } from "zod";
import type { ModelRoute } from "@ws/shared";
import { createGatewayProvider, pickModel, shouldFailover, withTimeout, type GatewayConfig } from "./gateway.js";

/**
 * 视觉核字（01 §3.3 checkFigureText、§5.6 P0、R2）。
 * 图上文字由模型直出，所以必须逐字比对分镜里规定的文字。
 * 规则：只核对分镜里指定的文字；提示词要求「除指定文字外不画可读文字」，
 * 所以画面里多出来的字也算问题（但只降级为提示，避免过度拦截）。
 */

export type FigureTextIssue = {
  /** 分镜规定的文字 */
  expected: string;
  /** 模型在图上实际读到的文字 */
  actual: string;
  kind: "missing" | "mismatch" | "extra";
  detail: string;
};

export type FigureTextResult = {
  ok: boolean;
  /** 不阻断发布的提示项（目前只有「画面里多出了分镜没写的文字」） */
  warnings: FigureTextIssue[];
  modelId: string;
  usedFallback: boolean;
  issues: FigureTextIssue[];
  /** 模型对整张图的一句话结论，便于人快速判断 */
  summary: string;
  latencyMs: number;
  /** 模型调用 token 用量；供上层落库与费用估算 */
  usage: { inputTokens: number; outputTokens: number } | null;
};

const VerdictSchema = z.object({
  readable: z.boolean().describe("图上文字是否清晰可读"),
  /** 逐条比对结果 */
  matches: z
    .array(
      z.object({
        expected: z.string().describe("分镜要求的文字，原样抄回"),
        actual: z.string().describe("图上实际出现的这段文字；完全没有就写空字符串"),
        verdict: z
          .enum(["exact", "mismatch", "missing"])
          .describe("exact 完全一致；mismatch 有出入；missing 根本没出现"),
        note: z.string().optional().describe("出入的具体位置，例如「单价」写成「单阶」"),
      }),
    )
    .describe("每一条分镜规定的文字都要出现一次"),
  extraText: z
    .string()
    .optional()
    .describe("分镜之外多出来的可读文字，没有就留空"),
  summary: z.string().describe("一句话结论，20 字以内"),
});

/**
 * 核一张图的文字。传入图片字节与分镜规定的文字。
 * 失败（模型不可用、超时）会抛错，由调用方决定是记 warn 还是中断。
 */
export async function checkFigureText(
  cfg: GatewayConfig,
  route: ModelRoute,
  opts: {
    imageBytes: Buffer;
    mime: string;
    /** 这一页分镜规定的图上文字 */
    expectedText: string;
    /** 顺带给出画面描述，帮助模型定位文字 */
    pageTitle?: string;
    preferFallback?: boolean;
  },
): Promise<FigureTextResult> {
  const started = Date.now();
  const provider = createGatewayProvider(cfg);

  const run = async (preferFallback: boolean) => {
    const resolved = pickModel("vision", route, preferFallback);
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              "你是小红书图文的校字员。请只做一件事：核对这张图上出现的文字，和下面「分镜要求」是否逐字一致。",
              opts.pageTitle ? `这一页的画面主题：${opts.pageTitle}。` : "",
              `分镜要求的文字：「${opts.expectedText}」`,
              "",
              "核对规则：",
              "1. 逐字比对，包括标点、数字、单位。错一个字就算 mismatch。",
              "2. 图上完全找不到这段文字算 missing。",
              "3. 只核对上面这条要求；画面里额外出现的可读文字填到 extraText。",
              "4. 不要评价画风、配色、构图。",
              "",
              "只输出 JSON，不要任何解释、不要 markdown 代码块，结构严格如下：",
              '{"readable":true,"matches":[{"expected":"分镜要求的文字","actual":"图上实际文字","verdict":"exact|mismatch|missing","note":"出入位置"}],"extraText":"多余文字，没有就空字符串","summary":"20字以内结论"}',
            ]
              .filter(Boolean)
              .join("\n"),
          },
          {
            type: "image",
            image: opts.imageBytes,
            mediaType: opts.mime,
          },
        ],
      },
    ];

    // 不用 generateObject：本地网关不支持 responseFormat / structured outputs
    // （实测告警 "The feature responseFormat is not supported"），schema 会被忽略，
    // 模型自由发挥后 Zod 校验必失败。改为 generateText + 自行提取 JSON 再校验。
    const result = await withTimeout(
      generateText({
        model: provider.chatModel(resolved.modelId),
        messages,
        maxOutputTokens: 800,
      }),
      resolved.timeoutMs,
      "核字",
    );

    const parsed = VerdictSchema.safeParse(extractJsonObject(result.text));
    if (!parsed.success) {
      throw new Error(
        `核字模型返回的结构不符（缺少 readable/matches/summary）：${
          parsed.error.issues[0]?.message ?? "未知字段问题"
        }`,
      );
    }
    return { resolved, object: parsed.data, usage: result.usage };
  };

  const wantFallbackFirst = Boolean(opts.preferFallback && route.fallback);
  let out;
  try {
    out = await run(wantFallbackFirst);
  } catch (err) {
    if (!wantFallbackFirst && route.fallback && shouldFailover(err)) {
      out = await run(true);
      return toResult(out.object, out.resolved.modelId, true, started, out.usage);
    }
    throw err;
  }
  return toResult(out.object, out.resolved.modelId, out.resolved.usedFallback, started, out.usage);
}

/** 从模型输出里提取第一个完整 JSON 对象（容忍 ```json 包裹与前后解释文字）。 */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = fenced?.[1] ?? text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("核字模型没有返回 JSON");
  }
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new Error("核字模型返回的 JSON 无法解析");
  }
}

/**
 * P5：把全角/半角标点与空白归一化，用于判定「仅标点差异」的核字结果。
 * 只统一标点的写法、去掉空白，不删除任何标点本身——漏标点或多余标点仍会判为差异。
 */
function normalizeForTextCompare(s: string): string {
  return s
    .replace(/[，、]/g, ",")
    .replace(/。/g, ".")
    .replace(/！/g, "!")
    .replace(/？/g, "?")
    .replace(/：/g, ":")
    .replace(/；/g, ";")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/[「」“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[\s　]/g, "");
}

/**
 * 把视觉模型的逐条判定分成「阻断项」与「提示项」。
 *
 * 规则：
 * - 缺字 / 错字 → issues（阻断）
 * - 只差全半角标点/空白 → 忽略（计入 punctIgnored，仅在 summary 里说明）
 * - 画面里多出的文字 → warnings（不阻断，交给用户判断）
 */
export function classifyFigureVerdict(obj: z.infer<typeof VerdictSchema>) {
  const issues: FigureTextIssue[] = [];
  const warnings: FigureTextIssue[] = [];
  let punctIgnored = 0;
  for (const m of obj.matches) {
    if (m.verdict === "exact") continue;
    // P5：只差全半角标点/空白的，视为可接受，不计入阻断项（但仍计入 summary 提示）
    if (
      m.verdict === "mismatch" &&
      normalizeForTextCompare(m.expected) === normalizeForTextCompare(m.actual)
    ) {
      punctIgnored += 1;
      continue;
    }
    issues.push({
      expected: m.expected,
      actual: m.actual,
      kind: m.verdict === "missing" ? "missing" : "mismatch",
      detail:
        m.verdict === "missing"
          ? "图上找不到这段文字"
          : m.note ?? `要求「${m.expected}」，实际「${m.actual}」`,
    });
  }
  if (obj.extraText && obj.extraText.trim()) {
    // 多出来的字只做提示，不阻断发布：
    // 缺字/错字才是必须修的硬问题；多余文字通常只是构图备注或装饰字，
    // 交给用户判断即可，避免每期都因这种细节卡在质检。
    warnings.push({
      expected: "（除指定文字外不应有可读文字）",
      actual: obj.extraText.trim(),
      kind: "extra",
      detail: "画面里多出了分镜没写的文字",
    });
  }
  return { issues, warnings, punctIgnored };
}

function toResult(
  obj: z.infer<typeof VerdictSchema>,
  modelId: string,
  usedFallback: boolean,
  started: number,
  usage: { inputTokens?: number; outputTokens?: number } | null | undefined,
): FigureTextResult {
  const { issues, warnings, punctIgnored } = classifyFigureVerdict(obj);
  return {
    ok: issues.length === 0,
    warnings,
    modelId,
    usedFallback,
    issues,
    summary:
      punctIgnored > 0
        ? `${obj.summary}（另有 ${punctIgnored} 处全半角标点差异，已视为可接受）`
        : obj.summary,
    latencyMs: Date.now() - started,
    usage: usage
      ? { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 }
      : null,
  };
}
