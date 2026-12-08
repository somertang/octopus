/**
 * 章鱼小助手的 suggestion 配置。
 *
 * 设计取舍：不做动态生成。
 * suggestion 的价值是「降低启动成本」，本身应该是零成本零延迟的；
 * 如果每次打开浮窗都调一次模型生成建议，既花钱又慢，反而不如静态映射。
 * 因此这里按「当前页面 + 内容阶段 + 账号」三个维度做静态映射。
 *
 * 约定：label 就是消息原文（与 shadcn Suggestion 一致），
 * 但保留 prompt 字段以便将来需要时做插值，二者默认相同。
 */
export type Suggestion = { label: string; prompt: string };

type Context = {
  /** 当前路由 pathname，例如 /topics/radar */
  pathname: string;
  /** 当前期次 code，非期次页面为 null */
  contentCode: string | null;
  /** 当前期次阶段 */
  stage: string | null;
  /** 当前工作区账号名 */
  accountName: string;
  /** 公众号模式（影响话术，如「长文」而不是「笔记」） */
  isWechat: boolean;
};

const s = (label: string, prompt?: string): Suggestion => ({ label, prompt: prompt ?? label });

/** 账号通用问题：任何非期次页面都适用 */
function accountSuggestions(name: string): Suggestion[] {
  return [
    s(
      "这个账号适合什么选题",
      `请结合「${name}」的账号画像与规范，说说最近适合做什么选题，并给出理由。`,
    ),
    s(
      "检查我的文风规范",
      `请复述「${name}」当前生效的文风与禁用词规范，并指出我最容易违反的几条。`,
    ),
    s("这周该发什么", `请结合「${name}」的定位，给出这周 3 个可执行的内容方向。`),
  ];
}

/** 热点广场：围绕「从热榜选题」 */
function radarSuggestions(): Suggestion[] {
  return [
    s("帮我从热榜挑选题", "请结合我的账号定位，从当前热榜里挑 3 条值得做的，并说明理由。"),
    s("这条热点适合我吗", "请说明判断一条热点是否适合我这个账号时，应该看哪几个维度。"),
    s("怎么把热点变成选题", "请说明从一条热点到可执行的选题，中间需要补哪些信息。"),
  ];
}

/** 灵感库 / 选题池：围绕「已有的备用选题怎么用」 */
function topicSuggestions(): Suggestion[] {
  return [
    s("这些选题哪个先做", "请结合账号定位和当前已有的选题，帮我排一个优先级并说明理由。"),
    s("帮我把选题做得更具体", "请说明一个选题从模糊想法到可以直接动笔，需要补充哪些要素。"),
  ];
}

/** 期次场景：只给「不属于阶段动作」的通用追问，避免与 quickPrompts 重复 */
function contentSuggestions(stage: string | null, isWechat: boolean): Suggestion[] {
  const kind = isWechat ? "长文" : "笔记";
  const base: Suggestion[] = [
    s(
      "这一期有什么风险",
      `请检查当前这期${kind}在事实准确性、合规与平台规则上可能存在的风险点。`,
    ),
  ];
  if (stage === "draft" || stage === "storyboard") {
    base.push(
      s(
        "开头怎么写更抓人",
        `请针对当前这期${kind}的开头，给出 3 个不同风格的改写方向。`,
      ),
    );
  }
  if (stage === "images") {
    base.push(s("配图还能怎么拍", "请针对当前这期的视觉方向，给出 3 个不同的配图思路。"));
  }
  return base;
}

/**
 * 按当前上下文返回建议列表。
 * 返回空数组表示不展示（例如期次阶段已被 quickPrompts 覆盖且无额外追问价值）。
 */
export function contextSuggestions(ctx: Context): Suggestion[] {
  const { pathname, contentCode, stage, accountName, isWechat } = ctx;

  if (contentCode) return contentSuggestions(stage, isWechat);

  if (pathname.startsWith("/topics/radar")) {
    // 热点广场：选题相关 + 账号通用，但只取前两条通用项，避免过长
    return [...radarSuggestions(), ...accountSuggestions(accountName).slice(0, 2)];
  }

  if (pathname.startsWith("/topics") || pathname.startsWith("/inspiration")) {
    return [...topicSuggestions(), ...accountSuggestions(accountName).slice(0, 2)];
  }

  if (pathname.startsWith("/wechat")) {
    return [
      s("帮我复盘最近的内容", "请从已发布内容里总结我近期表现好的选题共性与可改进的地方。"),
      ...accountSuggestions(accountName).slice(0, 2),
    ];
  }

  return accountSuggestions(accountName);
}
