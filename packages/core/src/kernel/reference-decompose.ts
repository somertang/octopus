import { generateText, type ModelMessage } from "ai";
import { specs, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import { resolveAccount } from "../accounts.js";
import { createGatewayProvider, withTimeout, type GatewayConfig } from "../llm/gateway.js";
import { createTopic } from "./topics.js";

export type DecomposeCandidate = {
  topic_name: string;
  angle?: string;
  score?: number;
  target_reader?: string;
  user_problem?: string;
  source_evidence?: string;
};

export type DecomposeResult = {
  candidates: DecomposeCandidate[];
  createdTopicIds: string[];
  /** 被拆解的参考素材标题 */
  sourceTitle: string;
};

/**
 * 爆款拆解：把一篇「参考素材」（reference spec）拆成可执行选题候选，
 * 并写入当前账号的选题池（topics 表，status=reserve）。
 *
 * 只拆解 kind=reference 的素材，且必须属于当前账号；模型输出需解析出
 * 至少一个有效候选，否则报错，不落残缺数据。
 */
export async function decomposeReference(
  db: Db,
  opts: {
    specId: string;
    accountKey: string;
    gateway: GatewayConfig;
    modelId: string;
    timeoutMs?: number;
  },
): Promise<DecomposeResult> {
  const acct = resolveAccount(db, opts.accountKey);
  const spec = db.select().from(specs).where(eq(specs.id, opts.specId)).get();
  if (!spec) throw new Error("素材不存在");
  if (spec.accountId !== acct.id) throw new Error("素材不属于当前账号");
  if (spec.kind !== "reference") throw new Error("只能拆解参考素材");

  const sourceText = spec.body.trim();
  if (!sourceText) throw new Error("素材正文为空，无法拆解");

  const prompt = [
    "你在帮一位自媒体作者拆解一篇对标内容，提炼成可执行的选题候选。",
    "",
    `账号名称：${acct.name}`,
    acct.description?.trim() ? `账号内容方向：${acct.description.trim()}` : "",
    "",
    "对标内容正文：",
    "```",
    sourceText.slice(0, 8000),
    "```",
    "",
    "输出要求：",
    "1. 严格输出 JSON 对象，不要前言、不要解释、不要代码块围栏",
    '2. 结构：{"candidates":[{"topic_name":"选题标题","angle":"切入角度","score":8,"target_reader":"目标读者","user_problem":"用户痛点","source_evidence":"来源依据"}]}',
    "3. 产出 2-4 个候选选题；score 为 0-10 的整数",
    "4. topic_name 要具体可执行，不要大而空的主题",
    "5. 每个候选都要能追溯到对标内容里的依据（source_evidence）",
  ]
    .filter(Boolean)
    .join("\n");

  const provider = createGatewayProvider(opts.gateway);
  const result = await withTimeout(
    generateText({
      model: provider.chatModel(opts.modelId),
      messages: [{ role: "user", content: prompt }] as ModelMessage[],
      maxOutputTokens: 2000,
    }),
    opts.timeoutMs ?? 30_000,
    "素材拆解",
  );

  const candidates = parseCandidates(result.text.trim());
  if (candidates.length === 0) throw new Error("拆解结果解析失败，未产出候选");

  const createdTopicIds: string[] = [];
  for (const c of candidates.slice(0, 6)) {
    if (!c.topic_name?.trim()) continue;
    const topic = createTopic(db, {
      account: opts.accountKey,
      title: c.topic_name.trim(),
      angle: c.angle?.trim() || undefined,
      score: typeof c.score === "number" ? c.score : undefined,
      sourceEvidence: c.source_evidence,
      method: "reference_decompose",
    });
    createdTopicIds.push(topic.id);
  }
  if (createdTopicIds.length === 0) throw new Error("未产出有效候选选题");

  return {
    candidates,
    createdTopicIds,
    sourceTitle: spec.title || "参考素材",
  };
}

function parseCandidates(text: string): DecomposeCandidate[] {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const tryParse = (s: string): DecomposeCandidate[] => {
    try {
      const obj = JSON.parse(s);
      if (Array.isArray(obj)) return obj as DecomposeCandidate[];
      if (obj && Array.isArray(obj.candidates)) return obj.candidates as DecomposeCandidate[];
      return [];
    } catch {
      return [];
    }
  };
  const direct = tryParse(cleaned);
  if (direct.length > 0) return direct;
  const m = cleaned.match(/\{[\s\S]*\}/);
  return m ? tryParse(m[0]) : [];
}
