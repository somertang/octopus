import { generateText } from "ai";
import { z } from "zod";
import type { ModelRoute } from "@ws/shared";
import {
  createGatewayProvider,
  pickModel,
  shouldFailover,
  withTimeout,
  type GatewayConfig,
} from "../llm/gateway.js";

/**
 * 热点打分层（03 §10.3「打分」，参照 Horizon 的 profile analysis）。
 *
 * 总分由「相关度 / 新鲜度 / 可延展」加权得到；风险单独用徽标标出，
 * 不计入总分，避免把敏感话题「算」上来（03 §10.3）。
 */

export type RadarScoreInput = {
  title: string;
  sourceName: string;
  rank: number | null;
  heat: string | null;
  excerpt: string | null;
  category: string | null;
};

export type RadarScore = {
  score: number;
  parts: { relevance: number; freshness: number; extendability: number };
  reason: string;
  summary: string;
  tags: string[];
  angles: string[];
  risk: "none" | "mid" | "high";
  modelId: string;
  usedFallback: boolean;
  latencyMs: number;
  usage: { inputTokens: number; outputTokens: number } | null;
};

const ScoreSchema = z.object({
  relevance: z
    .number()
    .min(0)
    .max(10)
    .describe("和账号画像的相关度：这条热点能不能做成该账号的选题"),
  freshness: z
    .number()
    .min(0)
    .max(10)
    .describe("新鲜度：是不是正在发生、有没有时效窗口"),
  extendability: z
    .number()
    .min(0)
    .max(10)
    .describe("可延展性：能不能撑满一篇 6 页图文，有没有可算的账"),
  risk: z
    .enum(["none", "mid", "high"])
    .describe("风险：涉及未定论争议、个人隐私、易引发对立时标 mid/high，否则 none"),
  reason: z.string().describe("一句话说明打分依据，30 字以内"),
  summary: z.string().describe("两句话讲清这条热点在说什么，给编辑看的摘要"),
  tags: z.array(z.string()).max(6).describe("3–6 个标签"),
  angles: z
    .array(z.string())
    .max(3)
    .describe("2–3 个可写切入角度，每个一句话，要具体到能直接开写"),
});

/**
 * 账号画像（对应 Horizon 的 profile analysis.md）。
 * 先用小红书「省钱先避坑」这套；公众号另有一套。
 */
export const RADAR_PROFILES: Record<
  string,
  { name: string; policy: string }
> = {
  xhs: {
    name: "省钱先避坑 · Q 版商业图解",
    policy: `# 评估目标

评估一条热点是否适合作为小红书「商业图解笔记 / 每天一个省钱真相」的 6 页 Q 版图解图文素材，
能否在视觉上拆穿商家的算盘，并给普通消费者可直接操作的避坑指引。

# 重点关注
1. 商超与零售套路：假打折、先提价后满减、会员店捆绑、货架动线、临期处理、代工贴牌；
2. 餐饮与外卖猫腻：料理包、分量缩水、幽灵外卖、满减与包装费暗扣、加冰与克重游戏；
3. 网购与平台机制：仅退款、百亿补贴串货、大数据杀熟、自动续费与 0.1 元试用；
4. 生活与服务业：预付卡暴雷、上门维修刺客、汽车保养增项、水电燃气阶梯；
5. 官方曝光：消协测评、市场监管通报、315 案例。

# 坚决剔除
- 宏观财报、企业并购、纯 B2B 工业资讯；
- 没有普通人生活场景的科技/体育/娱乐八卦；
- 制造消费焦虑、嘲笑受害者的内容；
- 没有实证的谣言。

# 分数段
- 9–10：爆款主选题，极强的反直觉算盘 + 家庭高频支出 + 有账可算；
- 7–8：优质素材，算盘清晰、能提炼出明确的省钱动作；
- 5–6：合集备选，细节单一，适合并进盘点；
- 3–4：偏软偏泛，离柴米油盐太远；
- 0–2：噪音。`,
  },
  gzh: {
    name: "人间晚记 · 中年深度长文",
    policy: `# 评估目标

评估一条热点是否适合写成「人间晚记」的公众号深度长文：面向 35–50 岁中年人，
谈婚姻、职场、父母子女、钱与体面、情绪自救、人际关系。

# 重点关注
1. 中年处境：职场年龄门槛、被替代感、裁员与再就业、房贷与家庭现金流；
2. 家庭关系：夫妻沉默、成年子女与父母边界、代际沟通；
3. 情绪与自我：长期压抑、失眠、体面与委屈、精打细算背后的心理；
4. 社会观察：能落到具体人群处境的公共议题。

# 坚决剔除
- 纯消费攻略、比价技巧、商品测评（那是另一个账号的）；
- 明星八卦、体育赛事、纯科技发布；
- 极端个案、猎奇、煽动对立；
- 没有真实人群处境的宏观数据。

# 分数段
- 9–10：能击中一代人共同处境，有具体场景可写；
- 7–8：有明确人群和情绪落点；
- 5–6：可作为素材或案例引用；
- 3–4：泛泛而谈，落不到人；
- 0–2：噪音。`,
  },
};

/**
 * 从模型输出里捞出 JSON 并校验。
 * 模型常会包一层 ```json 代码块或前后多说一句，这里做容错解析。
 */
function parseScoreJson(text: string): z.infer<typeof ScoreSchema> {
  const raw = text.trim();
  const candidates: string[] = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1]) candidates.push(fenced[1]);
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));
  candidates.push(raw);

  for (const c of candidates) {
    try {
      const parsed = ScoreSchema.safeParse(JSON.parse(c.trim()));
      if (parsed.success) return parsed.data;
    } catch {
      /* 换下一种切法 */
    }
  }
  throw new Error(`打分结果不是合法 JSON：${raw.slice(0, 200)}`);
}

export function defaultRadarScorePolicy(
  accountKey: string,
  platform?: string,
): { name: string; policy: string } {
  return (
    RADAR_PROFILES[accountKey] ??
    (platform === "wechat_mp" ? RADAR_PROFILES.gzh! : RADAR_PROFILES.xhs!)
  );
}

function buildPrompt(
  accountKey: string,
  opts?: {
    platform?: string;
    accountName?: string;
    accountDescription?: string | null;
    policyOverride?: string | null;
  },
): string {
  const profile = defaultRadarScorePolicy(accountKey, opts?.platform);
  const policy = opts?.policyOverride?.trim() || profile.policy;
  const targetName = opts?.accountName?.trim() || profile.name;
  const domainHint = opts?.accountDescription?.trim()
    ? `\n\n# 账号领域方向\n${opts.accountDescription.trim()}`
    : "";
  return `你是内容选题的热点评估员，为「${targetName}」这个账号筛选热点。${domainHint}

# 账号筛选标准

${policy}

# 判定规则
- 只依据给出的标题、来源、排名、热度、摘要判断，不要脑补没给的事实。
- 拿不准是否相关时，相关度给 4–5，不要硬给高分。
- 「可延展性」看的是能不能撑满 6 页：有没有具体对象、具体数字、可对比的账。
- 摘要要客观复述这条热点说了什么，不要写成标题的重复。
- 切入角度要能直接开写，写「从哪个具体场景切入」，不要写「分析其背后的原因」这种空话。
- 风险：涉及未定论争议、个人隐私、地域/性别对立、可能违规的敏感话题时标 mid 或 high。`;
}

/**
 * 给一条热点打分。失败会抛错，由调用方决定是否中断整轮。
 */
export async function scoreRadarItem(
  cfg: GatewayConfig,
  route: ModelRoute,
  opts: {
    accountKey: string;
    platform?: string;
    accountName?: string;
    accountDescription?: string | null;
    policyOverride?: string | null;
    item: RadarScoreInput;
    preferFallback?: boolean;
  },
): Promise<RadarScore> {
  const started = Date.now();
  const provider = createGatewayProvider(cfg);
  const item = opts.item;

  const facts = [
    `标题：${item.title}`,
    `主来源：${item.sourceName}`,
    item.rank != null ? `榜单排名：第 ${item.rank} 位` : "",
    item.heat ? `热度：${item.heat}` : "",
    item.category ? `分类：${item.category}` : "",
    item.excerpt ? `来源摘要：${item.excerpt.slice(0, 600)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const run = async (preferFallback: boolean) => {
    const resolved = pickModel("qc", route, preferFallback);
    // 本地网关不支持 generateObject 的 responseFormat（只支持 structuredOutputs），
    // 所以走文本输出 + 自己解析 JSON。
    const result = await withTimeout(
      generateText({
        model: provider.chatModel(resolved.modelId),
        system: `${buildPrompt(opts.accountKey, opts)}

# 输出格式

只输出一个 JSON 对象，不要加解释、不要加代码块。字段：
{
  "relevance": 0-10,
  "freshness": 0-10,
  "extendability": 0-10,
  "risk": "none" | "mid" | "high",
  "reason": "一句话打分依据，30 字以内",
  "summary": "两句话讲清这条热点在说什么",
  "tags": ["标签1", "标签2", "标签3"],
  "angles": ["切入角度1", "切入角度2"]
}`,
        prompt: `评估这条热点：\n\n${facts}`,
        maxOutputTokens: 900,
      }),
      resolved.timeoutMs,
      "热点打分",
    );
    const object = parseScoreJson(result.text);
    return { resolved, object, usage: result.usage };
  };

  const wantFallbackFirst = Boolean(opts.preferFallback && route.fallback);
  let out;
  try {
    out = await run(wantFallbackFirst);
  } catch (err) {
    if (!wantFallbackFirst && route.fallback && shouldFailover(err)) {
      out = await run(true);
    } else {
      throw err;
    }
  }

  const o = out.object;
  // 总分：相关度权重最高，其次可延展，新鲜度只做加成
  const score =
    Math.round((o.relevance * 0.5 + o.extendability * 0.3 + o.freshness * 0.2) * 10) / 10;

  return {
    score,
    parts: {
      relevance: o.relevance,
      freshness: o.freshness,
      extendability: o.extendability,
    },
    reason: o.reason,
    summary: o.summary,
    tags: o.tags,
    angles: o.angles,
    risk: o.risk,
    modelId: out.resolved.modelId,
    usedFallback: out.resolved.usedFallback,
    latencyMs: Date.now() - started,
    usage: out.usage
      ? { inputTokens: out.usage.inputTokens ?? 0, outputTokens: out.usage.outputTokens ?? 0 }
      : null,
  };
}
