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
 * 热点补背景（03 §10.3「补背景和讨论」，参照 Horizon 的 enrichment）。
 *
 * 只对过门槛的条目跑，避免把模型调用撒在噪音上。
 * 区块按账号配置：小红书那套是「商家算盘 / 避坑对策 / 分镜灵感」，
 * 公众号那套是「为什么现在值得写 / 人群处境 / 可引用的讨论」。
 */

export type RadarBlockDef = {
  id: string;
  /** 中文块名，界面上显示 */
  title: string;
  /** 必填块；可选块在没内容时允许省略 */
  required: boolean;
  /** 写作要求 */
  instruction: string;
};

export type RadarEnrichProfile = {
  name: string;
  /** 角色与语气设定 */
  role: string;
  blocks: RadarBlockDef[];
};

export const RADAR_ENRICH_PROFILES: Record<string, RadarEnrichProfile> = {
  xhs: {
    name: "省钱先避坑 · Q 版商业图解",
    role: `你是一位毒舌但护家的懂行老婆（「商业图解笔记」主理人），身旁跟着一个总在超市和网购中迷糊踩坑的程序员老公。
你擅长用生活大白话把商家的算盘算得明明白白，帮小家庭把多花的冤枉钱装进口袋。
通俗易懂、亲切治愈、带日常烟火气，绝不说教。`,
    blocks: [
      {
        id: "summary",
        title: "这条热点在说什么",
        required: true,
        instruction:
          "用 2 句话讲清「踩坑现象」：消费者日常遇到了什么情况、商家是怎么设计的。落到生活细节，不要复述标题。",
      },
      {
        id: "merchant_calculation",
        title: "商家的隐蔽算盘",
        required: true,
        instruction:
          "拆解商家的底牌：它赚的是哪笔钱？利用了消费者的什么心理弱点（如锚定效应、沉没成本、偷换克重概念）？要有具体金额或比例，算得出来就写出来。",
      },
      {
        id: "consumer_countermeasure",
        title: "买家避坑对策",
        required: true,
        instruction:
          "给出普通人进店/打开 App 就能照着做的极简动作，必须具体到「看标签哪个位置」「怎么算单位克价」「在哪一栏点哪个按钮」。不要写「提高警惕」这类空话。",
      },
      {
        id: "visual_comic_angle",
        title: "Q 版手绘分镜灵感",
        required: false,
        instruction:
          "设计 1 组小夫妻幽默互动画面：画面反差（迷糊老公兴奋以为占了大便宜 🆚 懂行老婆扶额拿出计算器按出真相），并给出视觉道具建议（放大镜、算盘、对比价签卡片等）。",
      },
    ],
  },
  gzh: {
    name: "人间晚记 · 中年深度长文",
    role: `你是为 35–50 岁中年人写作的编辑，语气温和、克制、有阅历感。
你写婚姻、职场、父母子女、钱与体面、情绪自救、人际关系。
只讲人话，不摆道理，不喊口号，不替读者下判断。`,
    blocks: [
      {
        id: "summary",
        title: "这件事的处境",
        required: true,
        instruction:
          "用 2 句话讲清这条热点背后是什么人的什么处境。落到具体人群和具体场景，不要写成新闻摘要。",
      },
      {
        id: "why_now",
        title: "为什么现在值得写",
        required: true,
        instruction:
          "说明这个处境为什么此刻被看见：是政策变化、经济环境、还是一代人到了这个年纪？给出可核实的时间或数据线索。",
      },
      {
        id: "human_angle",
        title: "可写的人与场景",
        required: true,
        instruction:
          "给出 2–3 个具体可写的人物场景（职业、年龄段、正在面对的具体难题），要能直接拿去开篇，不要写「某位中年人」这种空指代。",
      },
      {
        id: "reference_discussion",
        title: "已有讨论",
        required: false,
        instruction:
          "概括公开讨论里已经出现的两三种典型观点或反驳，帮作者避开重复、找到缺口。",
      },
    ],
  },
};

const EnrichSchema = z.object({
  blocks: z
    .array(
      z.object({
        id: z.string(),
        content: z.string(),
      }),
    )
    .min(1),
});

export type RadarEnrichResult = {
  blocks: Record<string, { title: string; content: string }>;
  modelId: string;
  usedFallback: boolean;
  latencyMs: number;
};

/** 从模型输出里捞 JSON（网关不支持 responseFormat，只能自己解析）。 */
function parseEnrichJson(text: string): z.infer<typeof EnrichSchema> {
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
      const parsed = EnrichSchema.safeParse(JSON.parse(c.trim()));
      if (parsed.success) return parsed.data;
    } catch {
      /* 换下一种切法 */
    }
  }
  throw new Error(`补背景结果不是合法 JSON：${raw.slice(0, 200)}`);
}

export function resolveEnrichProfile(
  accountKey: string,
  platform?: string,
): RadarEnrichProfile {
  const direct = RADAR_ENRICH_PROFILES[accountKey];
  if (direct) return direct;
  return platform === "wechat_mp"
    ? RADAR_ENRICH_PROFILES.gzh!
    : RADAR_ENRICH_PROFILES.xhs!;
}

/**
 * 给一条热点补背景区块。
 * 只生成配置里定义的区块；模型多给的、缺必填的都按失败处理。
 */
export async function enrichRadarItem(
  cfg: GatewayConfig,
  route: ModelRoute,
  opts: {
    accountKey: string;
    platform?: string;
    accountName?: string;
    accountDescription?: string | null;
    roleOverride?: string | null;
    item: {
      title: string;
      sourceName: string;
      summary: string | null;
      excerpt: string | null;
      angles: string[];
      tags: string[];
      heat: string | null;
      rank: number | null;
    };
    preferFallback?: boolean;
  },
): Promise<RadarEnrichResult> {
  const started = Date.now();
  const profile = resolveEnrichProfile(opts.accountKey, opts.platform);
  const rolePrompt = opts.roleOverride?.trim() || profile.role;
  const targetName = opts.accountName?.trim() || profile.name;
  const domainHint = opts.accountDescription?.trim()
    ? `\n账号领域方向：${opts.accountDescription.trim()}`
    : "";
  const provider = createGatewayProvider(cfg);
  const item = opts.item;

  const blockContract = profile.blocks
    .map((b) => `- \`${b.id}\`（${b.title}）${b.required ? "必填" : "可选"}：${b.instruction}`)
    .join("\n");

  const facts = [
    `标题：${item.title}`,
    `来源：${item.sourceName}`,
    item.rank != null ? `榜单排名：第 ${item.rank} 位` : "",
    item.heat ? `热度：${item.heat}` : "",
    item.summary ? `已有摘要：${item.summary}` : "",
    item.excerpt ? `来源摘录：${item.excerpt.slice(0, 800)}` : "",
    item.angles.length ? `可能的切入角度：${item.angles.join("；")}` : "",
    item.tags.length ? `标签：${item.tags.join("、")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const system = `${rolePrompt}

# 任务

你在为「${targetName}」这个账号补一条热点素材的背景，供编辑开写时直接用。${domainHint}

# 写作要求

- 只依据给出的标题、来源、排名、热度、摘要判断，不要编造没给的事实、数据、案例。
- 拿不准的地方就说得保守一点，宁可少写，不要编。
- 每条区块 80–250 字，密度要高，不要凑字。
- 不要写「本文」「综上所述」这类套话。

# 区块

${blockContract}

# 输出格式

只输出一个 JSON 对象，不要加解释、不要加代码块：
{
  "blocks": [
    { "id": "<上面的区块 id>", "content": "<内容>" }
  ]
}`;

  const run = async (preferFallback: boolean) => {
    const resolved = pickModel("writing", route, preferFallback);
    const result = await withTimeout(
      generateText({
        model: provider.chatModel(resolved.modelId),
        system,
        prompt: `补这条热点：\n\n${facts}`,
        maxOutputTokens: 1600,
      }),
      resolved.timeoutMs,
      "热点补背景",
    );
    return { resolved, parsed: parseEnrichJson(result.text) };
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

  // 只保留配置里定义的区块，并按配置顺序排列
  const got = new Map(out.parsed.blocks.map((b) => [b.id, b.content.trim()]));
  const blocks: Record<string, { title: string; content: string }> = {};
  for (const def of profile.blocks) {
    const content = got.get(def.id);
    if (!content) {
      if (def.required) {
        throw new Error(`补背景缺少必填区块：${def.title}`);
      }
      continue;
    }
    blocks[def.id] = { title: def.title, content };
  }

  return {
    blocks,
    modelId: out.resolved.modelId,
    usedFallback: out.resolved.usedFallback,
    latencyMs: Date.now() - started,
  };
}
