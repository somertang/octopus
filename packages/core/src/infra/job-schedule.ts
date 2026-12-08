import { jobs, type Db } from "@ws/db";
import { and, asc, eq, inArray, isNotNull, lte } from "drizzle-orm";

/**
 * 周期任务调度（F②）。
 *
 * jobs 表原本只有 status/progress，没有「下次什么时候跑」的信息。
 * 这里补上 mode / intervalMinutes / weekdays / time / missedRunPolicy /
 * nextRunAt / lastRunAt，并提供纯函数计算下次运行时间。
 *
 * 不引入 cron 依赖：daily / weekly 用「本地时区 + HH:mm」表达，
 * interval 用分钟数，once 只跑一次。
 */

export type JobMode = "once" | "interval" | "daily" | "weekly";

export interface ScheduleSpec {
  mode: JobMode;
  intervalMinutes?: number | null;
  /** weekly 用：逗号分隔的星期（0=周日 … 6=周六） */
  weekdays?: string | null;
  /** daily / weekly 用："09:00" */
  time?: string | null;
}

export type JobRow = typeof jobs.$inferSelect;

function parseTime(time?: string | null): { hour: number; minute: number } | null {
  if (!time) return null;
  const match = time.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

/** 从 `from` 起算下一次运行时间；once 或非法配置返回 null。 */
export function computeNextRunAt(spec: ScheduleSpec, from: Date): string | null {
  switch (spec.mode) {
    case "once":
      return null;
    case "interval": {
      const minutes = Math.max(1, spec.intervalMinutes ?? 60);
      return new Date(from.getTime() + minutes * 60_000).toISOString();
    }
    case "daily": {
      const t = parseTime(spec.time);
      if (!t) return null;
      const next = new Date(from);
      next.setHours(t.hour, t.minute, 0, 0);
      if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
      return next.toISOString();
    }
    case "weekly": {
      const t = parseTime(spec.time);
      const days = (spec.weekdays ?? "")
        .split(",")
        .map((d) => d.trim())
        .filter((d) => d !== "")
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      if (!t || days.length === 0) return null;
      for (let offset = 0; offset <= 7; offset++) {
        const candidate = new Date(from);
        candidate.setDate(candidate.getDate() + offset);
        candidate.setHours(t.hour, t.minute, 0, 0);
        if (candidate.getTime() <= from.getTime()) continue;
        if (days.includes(candidate.getDay())) return candidate.toISOString();
      }
      return null;
    }
  }
}

export function scheduleOfJob(job: JobRow): ScheduleSpec {
  return {
    mode: (job.mode as JobMode) ?? "once",
    intervalMinutes: job.intervalMinutes,
    weekdays: job.weekdays,
    time: job.time,
  };
}

/** 新建一个带调度配置的任务。 */
export function createScheduledJob(
  db: Db,
  opts: {
    type: string;
    payload?: Record<string, unknown>;
    schedule: ScheduleSpec;
    id?: string;
    /** 首次运行时间；不传则按 schedule 从当前时间推算 */
    firstRunAt?: string | null;
  },
): JobRow {
  const id = opts.id ?? `job_${crypto.randomUUID().slice(0, 10)}`;
  const nextRunAt =
    opts.firstRunAt ?? computeNextRunAt(opts.schedule, new Date());
  db.insert(jobs)
    .values({
      id,
      type: opts.type,
      payload: JSON.stringify(opts.payload ?? {}),
      status: "queued",
      mode: opts.schedule.mode,
      intervalMinutes: opts.schedule.intervalMinutes ?? null,
      weekdays: opts.schedule.weekdays ?? null,
      time: opts.schedule.time ?? null,
      nextRunAt,
    })
    .run();
  return db.select().from(jobs).where(eq(jobs.id, id)).get()!;
}

/** 取出所有已到期、待执行的任务（按到期时间升序）。 */
export function listDueJobs(db: Db, now: Date = new Date()): JobRow[] {
  return db
    .select()
    .from(jobs)
    .where(
      and(
        inArray(jobs.status, ["queued"]),
        isNotNull(jobs.nextRunAt),
        lte(jobs.nextRunAt, now.toISOString()),
      ),
    )
    .orderBy(asc(jobs.nextRunAt))
    .all();
}
