import { taskLeases, type Db } from "@ws/db";
import { eq, sql } from "drizzle-orm";

/**
 * 异步任务幂等租约（I①）。
 *
 * 外部生图 / 抓取这类异步任务在多实例或重试场景下容易重复提交。
 * 这里用一张 `task_leases` 表提供：
 * - taskKey 互斥（同一任务只有一个持有者）；
 * - idempotencyKey 幂等（同一业务键只受理一次）；
 * - 租约过期可抢占（实例崩溃后不会永久卡死）；
 * - 指数退避与状态归一化。
 */

export type LeaseRow = typeof taskLeases.$inferSelect;

export interface AcquireOptions {
  taskKey: string;
  owner: string;
  /** 租约时长，默认 5 分钟 */
  ttlMs?: number;
  /** 业务幂等键，同键重复提交直接返回原租约 */
  idempotencyKey?: string;
  now?: Date;
}

export type AcquireResult =
  | { acquired: true; lease: LeaseRow; reason: "new" | "expired" | "renewed" }
  | { acquired: false; lease: LeaseRow; reason: "held" | "idempotent" };

export function acquireLease(db: Db, opts: AcquireOptions): AcquireResult {
  const now = opts.now ?? new Date();
  const ttlMs = Math.max(1_000, opts.ttlMs ?? 5 * 60_000);
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

  // 幂等键优先：同键已存在直接返回原租约，不重复受理
  if (opts.idempotencyKey) {
    const byKey = db
      .select()
      .from(taskLeases)
      .where(eq(taskLeases.idempotencyKey, opts.idempotencyKey))
      .get();
    if (byKey) return { acquired: false, lease: byKey, reason: "idempotent" };
  }

  const existing = db
    .select()
    .from(taskLeases)
    .where(eq(taskLeases.taskKey, opts.taskKey))
    .get();

  if (!existing) {
    const row = {
      id: `lease_${crypto.randomUUID().slice(0, 10)}`,
      taskKey: opts.taskKey,
      idempotencyKey: opts.idempotencyKey ?? null,
      owner: opts.owner,
      leaseExpiresAt: expiresAt,
      attempts: 0,
      nextPollAt: null,
      retryNotBeforeAt: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    try {
      db.insert(taskLeases).values(row).run();
      return { acquired: true, lease: row, reason: "new" };
    } catch {
      // 并发插入已抢先创建同一 taskKey；按当前记录返回，不把冲突伪装成新租约。
      const winner = db.select().from(taskLeases).where(eq(taskLeases.taskKey, opts.taskKey)).get();
      if (winner) return { acquired: false, lease: winner, reason: "held" };
      throw new Error("租约创建失败");
    }
  }

  const stillValid = new Date(existing.leaseExpiresAt).getTime() > now.getTime();
  if (stillValid && existing.owner !== opts.owner) {
    return { acquired: false, lease: existing, reason: "held" };
  }

  // 原子条件更新：只有仍为当前记录或已过期时才允许抢占/续租。
  const changed = db.run(sql`
    UPDATE task_leases
    SET owner = ${opts.owner}, lease_expires_at = ${expiresAt},
        idempotency_key = COALESCE(${opts.idempotencyKey ?? null}, idempotency_key),
        attempts = attempts + 1, updated_at = ${now.toISOString()}
    WHERE task_key = ${opts.taskKey}
      AND (owner = ${opts.owner} OR lease_expires_at <= ${now.toISOString()})
  `).changes;
  if (!changed) {
    const winner = db.select().from(taskLeases).where(eq(taskLeases.taskKey, opts.taskKey)).get();
    if (!winner) throw new Error("租约已被删除");
    return { acquired: false, lease: winner, reason: "held" };
  }
  const current = db.select().from(taskLeases).where(eq(taskLeases.taskKey, opts.taskKey)).get()!;
  return { acquired: true, lease: current, reason: stillValid ? "renewed" : "expired" };
}

/** 续租：只有当前持有者可以续。 */
export function renewLease(
  db: Db,
  taskKey: string,
  owner: string,
  ttlMs = 5 * 60_000,
  now = new Date(),
): boolean {
  const changed = db.run(sql`
    UPDATE task_leases
    SET lease_expires_at = ${new Date(now.getTime() + Math.max(1_000, ttlMs)).toISOString()},
        updated_at = ${now.toISOString()}
    WHERE task_key = ${taskKey} AND owner = ${owner}
  `).changes;
  return changed > 0;
}

/** 释放租约：只有当前持有者可以释放。 */
export function releaseLease(db: Db, taskKey: string, owner: string): boolean {
  return db.run(sql`DELETE FROM task_leases WHERE task_key = ${taskKey} AND owner = ${owner}`).changes > 0;
}

/** 指数退避：1s、2s、4s…… 上限 60s。 */
export function computeRetryNotBefore(
  attempts: number,
  now = new Date(),
  baseMs = 1_000,
  maxMs = 60_000,
): string {
  const delay = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempts - 1));
  return new Date(now.getTime() + delay).toISOString();
}

const KNOWN_TASK_STATUSES = new Set([
  "queued",
  "running",
  "polling",
  "cancel_requested",
  "done",
  "failed",
  "dead_lettered",
  "unknown",
]);

/** 防御性归一化：未知状态一律收敛为 unknown，避免消费端分支漏判。 */
export function normalizeTaskStatus(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return KNOWN_TASK_STATUSES.has(value) ? value : "unknown";
}
