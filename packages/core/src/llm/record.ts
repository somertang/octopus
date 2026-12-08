import crypto from "node:crypto";
import { agentRuns, contentProjects, contentWorks, legacyContentLinks, pluginRuns, type Db } from "@ws/db";
import { eq, inArray } from "drizzle-orm";

function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
}

export type AgentRunAgg = {
  runs: number;
  inputTokens: number;
  outputTokens: number;
  /** 已知费用合计（美元）；未知（无单价表）不计入、单独用 costKnownRuns 标注 */
  costUsd: number;
  costKnownRuns: number;
};

export type AgentRunScope = {
  workspaceId?: string | null;
  projectId?: string | null;
  workId?: string | null;
  pluginRunId?: string | null;
};

/** 校验运行账本的空间与 project/work/plugin_run 归属链，防止跨空间挂载。 */
export function assertAgentRunScope(db: Db, scope: AgentRunScope): AgentRunScope {
  const { workspaceId = null, projectId = null, workId = null, pluginRunId = null } = scope;
  if (projectId) {
    const project = db.select().from(contentProjects).where(eq(contentProjects.id, projectId)).get();
    if (!project || (workspaceId && project.workspaceId !== workspaceId)) throw new Error("运行项目与工作空间不匹配");
    if (!workspaceId) throw new Error("关联项目必须指定工作空间");
  }
  if (workId) {
    const work = db.select().from(contentWorks).where(eq(contentWorks.id, workId)).get();
    if (!work || (workspaceId && work.workspaceId !== workspaceId) || (projectId && work.projectId !== projectId)) {
      throw new Error("运行作品与项目或工作空间不匹配");
    }
    if (!workspaceId) throw new Error("关联作品必须指定工作空间");
  }
  if (pluginRunId) {
    const run = db.select().from(pluginRuns).where(eq(pluginRuns.id, pluginRunId)).get();
    if (!run || (workspaceId && run.workspaceId !== workspaceId) || (projectId && run.projectId !== projectId) || (workId && run.workId !== workId)) {
      throw new Error("插件运行与项目、作品或工作空间不匹配");
    }
    if (!workspaceId) throw new Error("关联插件运行必须指定工作空间");
  }
  return { workspaceId, projectId, workId, pluginRunId };
}

/** 旧 contentId 仅通过唯一显式桥接映射，未解析值仍保留在 usage 中。 */
export function resolveLegacyAgentRunScope(db: Db, contentId?: string | null): AgentRunScope {
  if (!contentId) return {};
  const links = db.select().from(legacyContentLinks).where(eq(legacyContentLinks.legacyContentId, contentId)).all();
  if (links.length !== 1 || !links[0]!.projectId || !links[0]!.workId) return {};
  const work = db.select().from(contentWorks).where(eq(contentWorks.id, links[0]!.workId)).get();
  return work ? assertAgentRunScope(db, { workspaceId: work.workspaceId, projectId: links[0]!.projectId, workId: work.id }) : {};
}

export type AgentRunStats = {
  today: AgentRunAgg;
  last7d: AgentRunAgg;
  all: AgentRunAgg;
  byAgent: Array<AgentRunAgg & { agent: string }>;
  recent: Array<{
    id: string;
    agent: string;
    stage: string | null;
    model: string | null;
    status: string;
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: number | null;
    createdAt: string;
  }>;
};

/**
 * 统一记录一次 Agent / 模型调用到 agent_runs，供「后台任务消耗透明化」聚合。
 *
 * 与流式 Hello Agent 的两段式（先 insert running，流结束再 updateAgentRunStatus）
 * 不同：这里覆盖的是「同步一次性完成」的流水线调用（改写 / 核字 / 出图 / 封面 /
 * 雷达评分），调用结束即拿到 token 与费用，直接 insert 一条终态记录。
 *
 * 失败不影响主流程（记录只是辅助账本，不能反过来打断创作）。
 */
export function recordAgentRun(
  db: Db,
  args: {
    /** 能力标识：rewrite / vision / image / cover / radar / extension … */
    agent: string;
    /** 具体动作：draft / figure-text / page-image / cover / score … */
    stage?: string | null;
    status?: "done" | "failed";
    modelId?: string | null;
    /** @deprecated 使用 workspaceId/projectId/workId/pluginRunId；旧值仅通过显式桥接解析。 */
    contentId?: string | null;
    workspaceId?: string | null;
    projectId?: string | null;
    workId?: string | null;
    pluginRunId?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    /** 美元；没有单价表时为 null（不算作 0） */
    costUsd?: number | null;
    note?: string | null;
    /** 一行人类可读摘要，写入 messages 便于在明细里区分 */
    title?: string | null;
  },
): void {
  try {
    const scope = assertAgentRunScope(db, {
      workspaceId: args.workspaceId,
      projectId: args.projectId,
      workId: args.workId,
      pluginRunId: args.pluginRunId,
      ...resolveLegacyAgentRunScope(db, args.contentId),
    });
    db.insert(agentRuns)
      .values({
        id: newId("run"),
        ...scope,
        agent: args.agent,
        stage: args.stage ?? null,
        model: args.modelId ?? null,
        messages: JSON.stringify(
          args.title ? [{ role: "user", content: args.title }] : [],
        ),
        status: args.status ?? "done",
        usage: JSON.stringify({
          note: args.note ?? null,
          legacyContentId: args.contentId ?? null,
          inputTokens: args.inputTokens ?? null,
          outputTokens: args.outputTokens ?? null,
          costUsd: args.costUsd ?? null,
        }),
        cost: args.costUsd ?? 0,
      })
      .run();
  } catch {
    /* 记录失败不影响主流程 */
  }
}

/**
 * 聚合 agent_runs 的消耗统计（今日 / 近 7 天 / 全部，按能力分组，最近明细）。
 * 本地单机数据量有限，全量读入内存聚合即可。
 */
export function getAgentRunStats(db: Db): AgentRunStats {
  const rows = db.select().from(agentRuns).all();
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  const parse = (raw: string | null) => {
    try {
      const u = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      return {
        input: typeof u.inputTokens === "number" ? (u.inputTokens as number) : 0,
        output: typeof u.outputTokens === "number" ? (u.outputTokens as number) : 0,
        cost: typeof u.costUsd === "number" ? (u.costUsd as number) : null,
      };
    } catch {
      return { input: 0, output: 0, cost: null };
    }
  };

  const empty = (): AgentRunAgg => ({
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costKnownRuns: 0,
  });
  const today = empty();
  const last7d = empty();
  const all = empty();
  const byAgent = new Map<string, AgentRunAgg>();

  const add = (agg: AgentRunAgg, input: number, output: number, cost: number | null) => {
    agg.runs += 1;
    agg.inputTokens += input;
    agg.outputTokens += output;
    if (cost != null) {
      agg.costUsd += cost;
      agg.costKnownRuns += 1;
    }
  };

  const recent: AgentRunStats["recent"] = [];
  const sorted = [...rows].sort((a, b) =>
    (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
  );

  for (const row of sorted) {
    const u = parse(row.usage);
    add(all, u.input, u.output, u.cost);
    const createdAt = row.createdAt ? new Date(row.createdAt).getTime() : 0;
    if (createdAt >= now - dayMs) add(today, u.input, u.output, u.cost);
    if (createdAt >= now - 7 * dayMs) add(last7d, u.input, u.output, u.cost);

    const agg = byAgent.get(row.agent) ?? empty();
    add(agg, u.input, u.output, u.cost);
    byAgent.set(row.agent, agg);

    if (recent.length < 20) {
      recent.push({
        id: row.id,
        agent: row.agent,
        stage: row.stage,
        model: row.model,
        status: row.status,
        inputTokens: u.input || null,
        outputTokens: u.output || null,
        costUsd: u.cost,
        createdAt: row.createdAt,
      });
    }
  }

  return {
    today,
    last7d,
    all,
    byAgent: [...byAgent.entries()]
      .map(([agent, agg]) => ({ agent, ...agg }))
      .sort((a, b) => b.runs - a.runs),
    recent,
  };
}

/** 清理 N 天前的 agent_runs，防本地账本无限膨胀。返回删除条数。 */
export function pruneAgentRuns(db: Db, days = 90): number {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const ids = db
    .select({ id: agentRuns.id, createdAt: agentRuns.createdAt })
    .from(agentRuns)
    .all()
    .filter((r) => r.createdAt && r.createdAt < cutoff)
    .map((r) => r.id);
  if (ids.length === 0) return 0;
  db.delete(agentRuns).where(inArray(agentRuns.id, ids)).run();
  return ids.length;
}
