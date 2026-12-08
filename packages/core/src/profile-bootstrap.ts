import { generateText, type ModelMessage } from "ai";
import type { Db } from "@ws/db";
import type { AccountSpecDto } from "@ws/shared";
import { resolveAccount } from "./accounts.js";
import { createGatewayProvider, withTimeout, type GatewayConfig } from "./llm/gateway.js";
import { createAccountSpec, listAccountSpecs } from "./specs.js";

const PROFILE_KIND = "profile";

export type ProfileDraftResult = {
  spec: AccountSpecDto;
  /** ai = 模型生成；fallback = 模型超时/失败时的通用骨架 */
  mode: "ai" | "fallback";
};

/** 模型不可用时的通用骨架：保证新账号永远不是空壳 */
function buildFallbackProfile(acct: {
  name: string;
  description: string | null;
  platform: string;
}): string {
  const shape = acct.platform === "wechat_mp" ? "公众号长文" : "小红书图文";
  // 目标读者的阅读形态要跟内容形态一致：长文账号不能写「短内容」。
  const readingForm = acct.platform === "wechat_mp" ? "深度长文" : "短内容";
  const focus = acct.description?.trim() || "（请补充你的内容方向）";
  return [
    "## 一句话定位",
    `「${acct.name}」以${shape}的形式，围绕「${focus}」持续输出对读者有具体帮助的内容。`,
    "",
    "## 目标读者",
    `对「${focus}」有真实需求、希望通过${readingForm}快速拿到可执行方法的人。建议补充年龄段、身份与典型场景。`,
    "",
    "## 内容关键词",
    `${focus}，实用方法，避坑，对比，经验总结，清单`,
    "",
    "## 不做什么",
    "- 不做与账号方向无关的泛内容。",
    "- 不编造未经验证的数据与案例。",
    "- 不做硬广与无依据的推荐。",
    "",
    "> 这是系统自动生成的骨架，建议按你的实际情况改写。",
  ].join("\n");
}

/**
 * 为刚创建的账号生成一份「账号定位画像」初稿，解决「新建账号是空壳、
 * Agent 第一句话就不知道你是谁」的问题。
 *
 * 只基于账号名称 / 内容形态 / 用户自己填的一句话描述来写，不编造具体事实。
 * 生成结果以 active=true 写入，保证 Agent 立刻有上下文；标题标注来源，提醒用户核对。
 * 模型超时或失败时不抛错，退回通用骨架，保证账号永远不是空壳。
 */
export async function generateAccountProfileDraft(
  db: Db,
  accountKey: string,
  opts: { gateway: GatewayConfig; modelId: string; timeoutMs?: number },
): Promise<ProfileDraftResult> {
  const acct = resolveAccount(db, accountKey);

  // 已经有人设画像就不再生成，避免重复调用与多条草稿
  const existing = listAccountSpecs(db, { accountKey: acct.slug }).find(
    (s) => s.kind === PROFILE_KIND && !s.archived,
  );
  if (existing) return { spec: existing, mode: "ai" };

  const shape = acct.platform === "wechat_mp" ? "公众号深度长文" : "小红书图文笔记";

  const prompt = [
    "你在帮一位刚注册的自媒体作者起草「账号定位画像」。信息很少，请做合理推断，但不要编造具体事实（不要写真实姓名、公司、数据）。",
    "",
    `账号名称：${acct.name}`,
    `内容形态：${shape}`,
    acct.description?.trim()
      ? `作者自己的一句话描述：${acct.description.trim()}`
      : "作者还没有写描述，请基于账号名称给出最可能的方向。",
    "",
    "输出要求：",
    "1. 使用 Markdown，只包含四个二级标题，顺序固定：## 一句话定位、## 目标读者、## 内容关键词、## 不做什么",
    "2. 全文 300-450 字；语气具体、可执行，不要空话套话",
    "3. 「内容关键词」输出 8-12 个词，用中文逗号分隔",
    "4. 「不做什么」输出 3-5 条明确的内容边界",
    "5. 「目标读者」的描述要与「内容形态」匹配：公众号长文不要写成「短内容」，小红书图文不要写成「长篇深度阅读」",
    "6. 直接输出正文，不要前言、不要解释、不要代码块",
  ].join("\n");

  try {
    const provider = createGatewayProvider(opts.gateway);
    const result = await withTimeout(
      generateText({
        model: provider.chatModel(opts.modelId),
        messages: [{ role: "user", content: prompt }] as ModelMessage[],
        maxOutputTokens: 1200,
      }),
      opts.timeoutMs ?? 30_000,
      "账号画像生成",
    );

    const body = result.text.trim();
    // 模型偶尔会提前截断：必须四段齐全且长度达标，否则退回骨架，避免写入残缺画像
    const requiredSections = ["## 一句话定位", "## 目标读者", "## 内容关键词", "## 不做什么"];
    const complete =
      body.length >= 150 && requiredSections.every((section) => body.includes(section));
    if (!complete) throw new Error("模型输出不完整，已退回通用骨架");

    return {
      spec: createAccountSpec(db, {
        account: acct.slug,
        kind: PROFILE_KIND,
        title: "账号定位画像（AI 初稿）",
        body,
        active: true,
        specGroup: "profile",
      }),
      mode: "ai",
    };
  } catch {
    return {
      spec: createAccountSpec(db, {
        account: acct.slug,
        kind: PROFILE_KIND,
        title: "账号定位画像（系统骨架，建议改写）",
        body: buildFallbackProfile(acct),
        active: true,
        specGroup: "profile",
      }),
      mode: "fallback",
    };
  }
}
