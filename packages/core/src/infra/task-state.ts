import { agentRuns, jobs, type Db } from "@ws/db";
import { eq } from "drizzle-orm";

/**
 * 后台任务状态机（B④）。
 *
 * 之前 `agent_runs.status` / `jobs.status` 只是散落的字符串字面量，
 * 且流结束回调与异常分支可能互相覆盖终态。这里把状态收敛成枚举、
 * 给出终态判定与迁移守卫，并提供带守卫的更新函数。
 */

export const AGENT_RUN_STATUSES = [
  "queued",
  "running",
  "polling",
  "cancel_requested",
  "done",
  "rejected",
  "failed",
  "dead_lettered",
] as const;
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

export const JOB_STATUSES = [
  "queued",
  "running",
  "polling",
  "cancel_requested",
  "done",
  "failed",
  "dead_lettered",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export type TaskKind = "agent_run" | "job";

const TERMINAL_AGENT_RUN = new Set<string>(["done", "rejected", "failed", "dead_lettered"]);
const TERMINAL_JOB = new Set<string>(["done", "failed", "dead_lettered"]);

export function isTerminalAgentRunStatus(status: string): boolean {
  return TERMINAL_AGENT_RUN.has(status);
}

export function isTerminalJobStatus(status: string): boolean {
  return TERMINAL_JOB.has(status);
}

export function isTerminalStatus(kind: TaskKind, status: string): boolean {
  return kind === "agent_run" ? isTerminalAgentRunStatus(status) : isTerminalJobStatus(status);
}

/**
 * 是否允许从 `from` 迁到 `to`：
 * - 终态不可再变（防止流结束回调与异常分支互相覆盖）；
 * - 同状态视为无变化，不重复写；
 * - 其余（含 cancel_requested → done/failed）允许。
 */
export function canTransition(kind: TaskKind, from: string, to: string): boolean {
  if (isTerminalStatus(kind, from)) return false;
  if (from === to) return false;
  return true;
}

type AgentRunPatch = Partial<Omit<typeof agentRuns.$inferInsert, "id" | "status" | "updatedAt">>;
type JobPatch = Partial<Omit<typeof jobs.$inferInsert, "id" | "status" | "updatedAt">>;

/**
 * 带终态守卫地更新 agent_runs。
 * @returns 是否实际写入（不存在 / 终态 / 同状态都返回 false）
 */
export function updateAgentRunStatus(
  db: Db,
  runId: string,
  status: AgentRunStatus,
  patch: AgentRunPatch = {},
): boolean {
  const existing = db
    .select({ status: agentRuns.status })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId))
    .get();
  if (!existing) return false;
  if (!canTransition("agent_run", existing.status, status)) return false;
  db.update(agentRuns)
    .set({ ...patch, status, updatedAt: new Date().toISOString() })
    .where(eq(agentRuns.id, runId))
    .run();
  return true;
}

/**
 * 带终态守卫地更新 jobs（供 F② 调度器 / 异步任务复用）。
 * @returns 是否实际写入
 */
export function updateJobStatus(
  db: Db,
  jobId: string,
  status: JobStatus,
  patch: JobPatch = {},
): boolean {
  const existing = db
    .select({ status: jobs.status })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .get();
  if (!existing) return false;
  if (!canTransition("job", existing.status, status)) return false;
  db.update(jobs)
    .set({ ...patch, status, updatedAt: new Date().toISOString() })
    .where(eq(jobs.id, jobId))
    .run();
  return true;
}

/** 是否耗尽重试：attempts >= maxAttempts 时进入 dead_lettered。 */
export function shouldDeadLetter(attempts: number, maxAttempts: number): boolean {
  return attempts >= maxAttempts;
}
