import { accounts, contentProjects, contentWorks, radarItems, series, topicTargets, topics, workspaces, type Db } from "@ws/db";
import { type AccountKey } from "@ws/shared";
import { and, asc, eq } from "drizzle-orm";
import { resolveAccount } from "../accounts.js";
import { workspaceIdForAccount } from "../specs.js";

/**
 * 选题 → 内容项目（P2 D3b-1）。
 * 不再创建旧 contents 期次；同一选题只保留一个项目与首件作品。
 * topic_targets.content_id 不再写入，账号上下文保存在项目 intent。
 */
export function launchTopic(
  db: Db,
  opts: {
    topicId: string;
    account: AccountKey | null;
    title?: string;
    angle?: string;
    prefillBrief?: boolean;
    notes?: string;
    allowMultiAccount?: boolean;
  },
) {
  const topic = db.select().from(topics).where(eq(topics.id, opts.topicId)).get();
  if (!topic) throw new Error("选题不存在");
  // 零账号立项：account 为 null，账号来源与归属空间都从选题自身推导。
  const acct = opts.account ? resolveAccount(db, opts.account) : null;
  const title = (opts.title ?? topic.title).trim();
  if (!title) throw new Error("标题不能为空");
  const angle = opts.angle?.trim() || topic.angle || null;

  const topicWorkspaceId = acct
    ? workspaceIdForAccount(db, acct.id)
    : (topic.workspaceId ??
      db.select({ id: workspaces.id }).from(workspaces).orderBy(asc(workspaces.sortOrder)).get()?.id);
  if (!topicWorkspaceId) throw new Error("没有可用的工作空间");
  if (topic.workspaceId && topic.workspaceId !== topicWorkspaceId) throw new Error("选题不属于当前账号所在空间");
  const existingProject = db
    .select()
    .from(contentProjects)
    .where(and(eq(contentProjects.topicId, topic.id), eq(contentProjects.workspaceId, topicWorkspaceId)))
    .get();
  if (existingProject) {
    const existingWork = db
      .select()
      .from(contentWorks)
      .where(eq(contentWorks.projectId, existingProject.id))
      .orderBy(contentWorks.createdAt)
      .get();
    return {
      created: false,
      code: null,
      projectId: existingProject.id,
      workId: existingWork?.id ?? null,
      content: null,
      notes: ["这个选题已经立过项，直接打开对应项目"],
    };
  }

  const result = db.transaction((tx) => {
    const nowIso = new Date().toISOString();
    const projectId = `proj_${crypto.randomUUID().slice(0, 10)}`;
    const workId = `cwork_${crypto.randomUUID().slice(0, 10)}`;
    const intent = [
      angle ? `创作方向：${angle}` : "",
      opts.notes ?? "",
      acct ? `来源账号：${acct.name}（${acct.id}）` : "来源账号：未分配（零账号立项）",
    ].filter(Boolean).join("\n");
    tx.insert(contentProjects)
      .values({ id: projectId, workspaceId: topicWorkspaceId, title, intent, topicId: topic.id })
      .run();
    tx.insert(contentWorks)
      .values({ id: workId, projectId, workspaceId: topicWorkspaceId, form: "image_text", title, draftBody: "{}" })
      .run();
    // 零账号没有归属账号，且 topic_targets.account_id 为 NOT NULL 外键，故跳过 target 行；
    // 卡片渲染对缺失 target 有兜底（app.ts targetsByTopic.get(t.id) ?? []）。
    if (acct) {
      tx.insert(topicTargets)
        .values({
          id: `tt_${crypto.randomUUID().slice(0, 10)}`,
          topicId: topic.id,
          accountId: acct.id,
          role: "primary",
          angle,
          plannedDate: topic.plannedDate,
          status: "planned",
        })
        .run();
    }
    tx.update(topics)
      .set({ accountId: topic.accountId ?? acct?.id ?? null, angle: angle ?? topic.angle, status: "used", updatedAt: nowIso })
      .where(eq(topics.id, topic.id))
      .run();
    return { projectId, workId };
  });

  return {
    created: true,
    code: null,
    projectId: result.projectId,
    workId: result.workId,
    content: null,
    notes: ["已创建内容项目与首件图文作品，可继续选材、编辑与适配"],
  };
}

/** 一题多号：同一选题只建一个项目，账号目标在平台适配层选择。 */
export function launchTopicMulti(
  db: Db,
  opts: { topicId: string; accounts: AccountKey[]; prefillBrief?: boolean },
) {
  const account = opts.accounts[0];
  if (!account) return { results: [], codes: [], projectId: null, workId: null };
  const r = launchTopic(db, { topicId: opts.topicId, account, prefillBrief: opts.prefillBrief });
  return {
    results: [{ account, code: null, projectId: r.projectId, workId: r.workId, error: null }],
    codes: [],
    projectId: r.projectId,
    workId: r.workId,
  };
}

/**
 * 从热点雷达送进选题池（03 §10.3）。
 * 状态为「储备」，并把来源热点记进 source_inspiration_ids，
 * 这样选题列表能看到它来自热点雷达。
 */
export function createTopicFromRadar(
  db: Db,
  opts: {
    accountId: string;
    title: string;
    angle?: string | null;
    radarItemId: string;
  },
) {
  const title = opts.title.trim();
  if (!title) throw new Error("选题标题不能为空");
  const id = `topic_${crypto.randomUUID().slice(0, 10)}`;
  db.insert(topics)
    .values({
      id,
      accountId: opts.accountId,
      title,
      angle: opts.angle?.trim() || null,
      status: "reserve",
      sourceInspirationIds: JSON.stringify([`radar:${opts.radarItemId}`]),
    })
    .run();
  return db.select().from(topics).where(eq(topics.id, id)).get()!;
}

/** 手动新建选题（01 §7.1 第 4 项「手动新建」）。 */
export function createTopic(
  db: Db,
  opts: {
    account: AccountKey | null;
    /** 归属工作空间：未分配账号的选题也要能按空间隔离 */
    workspaceId?: string | null;
    title: string;
    angle?: string;
    plannedDate?: string | null;
    /** 拆解 / 评估产出的可追溯信息，写入 topics.score 的 JSON */
    score?: number;
    sourceEvidence?: string;
    method?: string;
  },
) {
  const title = opts.title.trim();
  if (!title) throw new Error("选题标题不能为空");
  const id = `topic_${crypto.randomUUID().slice(0, 10)}`;
  const trace: Record<string, unknown> = {};
  if (typeof opts.score === "number" && Number.isFinite(opts.score)) trace.total = opts.score;
  if (opts.sourceEvidence?.trim()) trace.source_evidence = opts.sourceEvidence.trim();
  if (opts.method?.trim()) trace.method = opts.method.trim();
  const acct = opts.account ? resolveAccount(db, opts.account) : null;
  const acctWorkspaceId = acct
    ? (db
        .select({ ws: accounts.workspaceId })
        .from(accounts)
        .where(eq(accounts.id, acct.id))
        .get()?.ws ?? null)
    : null;
  db.insert(topics)
    .values({
      id,
      accountId: acct?.id ?? null,
      workspaceId: opts.workspaceId ?? acctWorkspaceId,
      title,
      angle: opts.angle?.trim() || null,
      plannedDate: opts.plannedDate ?? null,
      score: Object.keys(trace).length ? JSON.stringify(trace) : "{}",
      status: "reserve",
    })
    .run();
  return db.select().from(topics).where(eq(topics.id, id)).get()!;
}

/** 更新选题（当前仅支持改排期/标题/切入角度，供内容日历拖拽改期使用） */
export function updateTopic(
  db: Db,
  id: string,
  opts: { plannedDate?: string | null; title?: string; angle?: string | null },
) {
  const existing = db.select().from(topics).where(eq(topics.id, id)).get();
  if (!existing) throw new Error("选题不存在");
  const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
  if (opts.plannedDate !== undefined) patch.plannedDate = opts.plannedDate;
  if (opts.title !== undefined) patch.title = opts.title;
  if (opts.angle !== undefined) patch.angle = opts.angle;
  db.update(topics).set(patch).where(eq(topics.id, id)).run();
  return db.select().from(topics).where(eq(topics.id, id)).get()!;
}
