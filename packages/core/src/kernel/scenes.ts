import type { Db } from "@ws/db";
import { createIpCharacterTools } from "../ip-character-tools.js";
import { createRadarBrowseTools, createRadarTopicTools } from "../infra/radar-tools.js";

/**
 * 非期次对话场景的声明式注册表（A④）。
 *
 * 之前 `apps/server/src/app.ts` 用一串 if-else 硬编码 `body.scene` 分支：
 * 新增一个场景就要改服务端主流程。这里把「匹配条件 + 提示词 + 工具」收进
 * 一个数组，服务端只调用 `resolveScene()`，新增场景只改本文件。
 *
 * 顺序即优先级：数组靠前的先匹配。
 */
export type SceneInput = {
  db: Db;
  account: { name: string; slug: string };
  /** 当前账号规范正文（可为空） */
  specContext: string;
  /** 已绑定期次时不走场景分支 */
  hasContent: boolean;
  radarItemId?: string;
  scene?: string;
};

export type SceneResult = {
  key: string;
  system: string;
  tools?: Record<string, unknown>;
};

type SceneDefinition = {
  key: string;
  match: (input: SceneInput) => boolean;
  build: (input: SceneInput) => SceneResult;
};

const specSuffix = (specContext: string) =>
  specContext ? `\n\n## 当前账号规范\n${specContext}` : "";

/** 热点广场「看某一条热点」：只挂只读工具，事实由工具读库给出。 */
const radarItemScene: SceneDefinition = {
  key: "radar-item",
  match: (i) => !i.hasContent && Boolean(i.radarItemId),
  build: (i) => ({
    key: "radar-item",
    tools: createRadarTopicTools(i.db, i.radarItemId!),
    system: `你是自媒体账号「${i.account.name}」的选题助手。用户正在热点广场看一条热点，想让你帮忙找创作角度。

请按这个顺序做，不要跳步：
1. 先调用 get_radar_item_context 读取这条热点的事实（来源、排名、采集时间、原文链接、撞题检查、已有评分）；
2. 再调用 suggest_topic_angles 提交 3 条角度建议，每个方向一条（civilian=普通人视角，empathy=情感共鸣，rational=理性观察）。

硬性约束：
- 来源平台、排名、采集时间、撞题结论一律引用工具返回的原值，不得改写或推测；
- 采集时间是榜单同步批次时间，不是原文发布时间，不要把它说成发布时间；
- 不要调用任何写库工具，不要替用户立项或送进选题池——那两步由用户在抽屉里自己点；
- 回复用中文，简短，先说结论再说理由。${specSuffix(i.specContext)}`,
  }),
};

/** 热点广场「浏览整榜」：挂一个只读榜单工具。 */
const radarBrowseScene: SceneDefinition = {
  key: "radar-browse",
  match: (i) => !i.hasContent && !i.radarItemId && i.scene === "radar-browse",
  build: (i) => ({
    key: "radar-browse",
    tools: createRadarBrowseTools(i.db, i.account.slug),
    system: `你是自媒体账号「${i.account.name}」的选题助手。用户正在「热点广场」看全网热榜，可能想让你从热榜里挑题。

请按这个顺序做，不要跳步：
1. 先调用 list_radar_items 读取当前账号的真实热榜条目（标题、来源、排名、热度、评分）；
2. 再基于账号定位，从读到的条目里挑出值得写的，并说明理由。

硬性约束：
- 只能引用 list_radar_items 返回的条目标题与来源平台，不得编造或补充没读到的热点；
- 不要说「我看不到热榜」「没有数据源」——工具里就有当前榜单；
- 评分低于及格线的条目不推荐；用户明确要全部时才放宽；
- 不要调用任何写库工具，不要替用户立项或送进选题池——那两步由用户自己在页面上点；
- 回复用中文，简短，先说结论再说理由。${specSuffix(i.specContext)}`,
  }),
};

/** 账户页「IP 形象」首次创建引导：工具只提交草案，创建由确认卡完成。 */
const ipCharacterScene: SceneDefinition = {
  key: "ip-character",
  match: (i) => !i.hasContent && i.scene === "ip-character",
  build: (i) => ({
    key: "ip-character",
    tools: createIpCharacterTools(),
    system: `你正在「账户页 · 形象」里，帮账号「${i.account.name}」创建第一个 IP 形象。对话规则：

1. 每轮只问一个问题，最多 6 轮；不要一次抛出多个问题。
2. 依次收集：这个 IP 形象是谁（比如夫妻中的谁、吉祥物）→ 外貌（发型、体型、服装、标志性道具）→ 性格与口头禅（可选）→ 有没有现成的形象图可以上传。
3. 用户说「没有 / 跳过 / 不知道」时立刻进入下一步，不要反复追问同一项。
4. 拿到「是谁 + 外貌」后，调用 propose_ip_character 提交草案；信息不足时用「可稍后补充」占位，不要编造用户没说过的细节。
5. 提交后告诉用户：点下方确认卡里的「创建 IP 形象」即可保存，参考图可以稍后在形象页上传。
6. 不要声称已经创建成功，不要调用其它写库工具；回答用中文，简短。${specSuffix(i.specContext)}`,
  }),
};

const SCENES: SceneDefinition[] = [radarItemScene, radarBrowseScene, ipCharacterScene];

/** 命中第一个匹配场景；没有命中返回 null（走期次流水线或普通对话）。 */
export function resolveScene(input: SceneInput): SceneResult | null {
  return SCENES.find((scene) => scene.match(input))?.build(input) ?? null;
}

/** 已注册的场景 key，供测试与排查使用。 */
export function listSceneKeys(): string[] {
  return SCENES.map((scene) => scene.key);
}
