import type { Db } from "@ws/db";
import {
  acquireLease,
  buildWeeklyReport,
  computeNextRunAt,
  dispatchNotification,
  listAccounts,
  listDueJobs,
  readAppSettings,
  readSystemSchedules,
  releaseLease,
  routeFromCatalog,
  runChromeReadOnlyCollect,
  runRadar,
  scheduleOfJob,
  updateJobStatus,
  type JobRow,
} from "@ws/core";
import { jobs } from "@ws/db";
import { eq } from "drizzle-orm";

/**
 * 通用周期任务调度器（F②）。
 *
 * - 每分钟扫描一次 `jobs`，取出 `next_run_at <= now` 且 status=queued 的任务；
 * - 任务执行成功后按 schedule 计算下一次运行时间并回到 queued；
 * - 失败累计 attempts，达到 3 次进入 dead_lettered，否则 1 分钟后重试；
 * - 默认关闭，设置 `JOB_SCHEDULE=1` 开启（与雷达调度器保持一致）。
 */

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 60_000;
const TICK_MS = 60_000;
const LEASE_TTL_MS = 5 * 60_000;
/** 实例标识：多实例部署时用来区分租约持有者 */
const INSTANCE_ID = `pid-${process.pid}`;

type JobHandler = (db: Db, job: JobRow) => Promise<void>;

const handlers = new Map<string, JobHandler>();

export function registerJobHandler(type: string, handler: JobHandler) {
  handlers.set(type, handler);
}

function logs(...args: unknown[]) {
  console.log("[job-scheduler]", ...args);
}

/** 内置任务：热点雷达抓取（payload 可指定 accountKey，缺省跑全部账号）。 */
registerJobHandler("radar", async (db, job) => {
  const payload = JSON.parse(job.payload) as { accountKey?: string };
  const accounts = payload.accountKey
    ? listAccounts(db).filter((acct) => acct.slug === payload.accountKey)
    : listAccounts(db);

  for (const acct of accounts) {
    const settings = readAppSettings(db);
    const scoreRoute = routeFromCatalog(db, "text", {
      legacyModelId: settings.gateway.routes.qc.primary,
      timeoutMs: settings.gateway.routes.qc.timeoutMs,
    });
    const r = await runRadar(db, {
      accountKey: acct.slug,
      gateway: scoreRoute.gateway,
      route: scoreRoute.route,
      score: true,
    });
    logs(
      `${acct.name}：抓取 ${r.fetched} → 合并 ${r.afterTopicDedup} → 过门槛 ${r.passed}` +
        (r.scoreFailures ? `（${r.scoreFailures} 条打分失败）` : ""),
    );
  }
});

/** 内置任务：每周自动周报并通过 M2 通知中心推送。 */
registerJobHandler("weekly-digest", async (db, job) => {
  const payload = JSON.parse(job.payload || "{}") as { accountKey?: string };
  const report = buildWeeklyReport(db, { accountKey: payload.accountKey });
  const dispatched = await dispatchNotification(db, report.summaryText, {
    eventKind: "digest",
    dedupKey: `weekly:${payload.accountKey ?? "all"}:${report.periodStart}`,
  });
  if (dispatched.results.length > 0 && dispatched.results.every((result) => !result.ok)) {
    throw new Error(`周报通知全部发送失败：${dispatched.results.map((result) => result.error).filter(Boolean).join("；")}`);
  }
  logs(`已推送周报 ${report.periodStart} ~ ${report.periodEnd}`);
});

/** 内置任务：只读浏览器数据回采（M5）。 */
registerJobHandler("chrome-metrics", async (db, job) => {
  const payload = JSON.parse(job.payload || "{}") as { accountKey?: string; dataDir?: string };
  const dataDir = payload.dataDir ?? process.env.DATA_DIR ?? "data";
  const targets = payload.accountKey
    ? listAccounts(db).filter((a) => a.slug === payload.accountKey)
    : listAccounts(db);
  let succeeded = 0;
  const failures: string[] = [];
  for (const acct of targets) {
    try {
      const r = await runChromeReadOnlyCollect(db, {
        accountSlug: acct.slug,
        dataDir,
      });
      succeeded++;
      logs(
        `[chrome-metrics] ${acct.name}：匹配 ${r.matched.length} 期，未匹配 ${r.unmatched.length} 条`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failures.push(`${acct.name}：${message}`);
      logs(`[chrome-metrics] ${acct.name} 失败（已保留旧数据）：`, message);
    }
  }
  if (targets.length > 0 && succeeded === 0) throw new Error(`全部账号回采失败：${failures.join("；")}`);
});

let activeTimer: ReturnType<typeof setInterval> | null = null;

export function isJobSchedulerRunning(): boolean {
  return activeTimer !== null;
}

const SCHEDULED_JOB_PREFIX = {
  radar: "job_system_radar",
  metricsCollect: "job_system_chrome_metrics",
  weeklyDigest: "job_system_weekly_digest",
} as const;

function scheduleDefinitions(prefix: string, type: string, rule: { mode: "interval"; minutes: number } | { mode: "daily"; times: string[] }, enabled: boolean) {
  const schedules = rule.mode === "interval"
    ? [{ id: prefix, schedule: { mode: "interval" as const, intervalMinutes: rule.minutes } }]
    : rule.times.map((time, index) => ({ id: `${prefix}_${index + 1}`, schedule: { mode: "daily" as const, time } }));
  return schedules.map((item) => ({ ...item, type, enabled, payload: {} }));
}

/** 配置与固定任务幂等同步；重复保存或重启不会新建重复任务。 */
export function syncSystemScheduleJobs(db: Db, cfg = readSystemSchedules(db)) {
  const definitions = [
    ...scheduleDefinitions(SCHEDULED_JOB_PREFIX.radar, "radar", cfg.radar, cfg.enabled),
    ...scheduleDefinitions(SCHEDULED_JOB_PREFIX.metricsCollect, "chrome-metrics", cfg.metricsCollect, cfg.enabled),
    { id: SCHEDULED_JOB_PREFIX.weeklyDigest, type: "weekly-digest", enabled: cfg.enabled && cfg.weeklyDigest.enabled, schedule: { mode: "weekly" as const, weekdays: String(cfg.weeklyDigest.weekday), time: cfg.weeklyDigest.time }, payload: {} },
  ];
  const now = new Date().toISOString();
  const apply = (tx: typeof db) => {
    for (const definition of definitions) {
      const values = {
        type: definition.type,
        payload: JSON.stringify(definition.payload),
        status: "queued",
        mode: definition.schedule.mode,
        intervalMinutes: "intervalMinutes" in definition.schedule ? definition.schedule.intervalMinutes : null,
        weekdays: "weekdays" in definition.schedule ? definition.schedule.weekdays : null,
        time: "time" in definition.schedule ? definition.schedule.time : null,
        updatedAt: now,
      };
      const nextRunAt = computeNextRunAt(definition.schedule, new Date());
      const result = tx.insert(jobs).values({ id: definition.id, ...values, nextRunAt }).onConflictDoUpdate({
        target: jobs.id,
        set: { ...values, ...(definition.enabled ? { nextRunAt } : { nextRunAt: null }) },
      }).run();
      if (!definition.enabled && result.changes) {
        tx.update(jobs).set({ nextRunAt: null }).where(eq(jobs.id, definition.id)).run();
      }
    }
  };
  db.transaction((tx) => apply(tx as unknown as typeof db));
}

export function reloadJobScheduler(db: Db): { running: boolean } {
  syncSystemScheduleJobs(db);
  if (activeTimer) {
    clearInterval(activeTimer);
    activeTimer = null;
  }
  const cfg = readSystemSchedules(db);
  const shouldRun = process.env.JOB_SCHEDULE === "1" || cfg.enabled;
  if (!shouldRun) {
    logs("调度器已暂停（可在设置页「自动调度热配置」或 JOB_SCHEDULE=1 开启）");
    return { running: false };
  }
  startJobSchedulerLoop(db);
  return { running: true };
}

function startJobSchedulerLoop(db: Db) {
  const tick = async () => {
    let due: JobRow[] = [];
    try {
      due = listDueJobs(db);
    } catch (err) {
      logs("读取到期任务失败：", err instanceof Error ? err.message : String(err));
      return;
    }

    for (const job of due) {
      const taskKey = `job:${job.id}`;
      const lease = acquireLease(db, {
        taskKey,
        owner: INSTANCE_ID,
        ttlMs: LEASE_TTL_MS,
      });
      // 已有其它实例持有未过期租约：本轮跳过，避免重复执行
      if (!lease.acquired) continue;

      const handler = handlers.get(job.type);
      if (!handler) {
        updateJobStatus(db, job.id, "dead_lettered", {
          error: `未注册的任务类型：${job.type}`,
        });
        releaseLease(db, taskKey, INSTANCE_ID);
        continue;
      }

      if (!updateJobStatus(db, job.id, "running")) {
        releaseLease(db, taskKey, INSTANCE_ID);
        continue;
      }

      try {
        await handler(db, job);
        const nextRunAt = computeNextRunAt(scheduleOfJob(job), new Date());
        const now = new Date().toISOString();
        if (nextRunAt) {
          updateJobStatus(db, job.id, "queued", {
            nextRunAt,
            lastRunAt: now,
            error: null,
            progress: 1,
          });
        } else {
          updateJobStatus(db, job.id, "done", { lastRunAt: now, progress: 1 });
        }
        logs(`完成 ${job.id}（${job.type}）`);
      } catch (err) {
        const attempts = job.attempts + 1;
        const message = err instanceof Error ? err.message : String(err);
        if (attempts >= MAX_ATTEMPTS) {
          updateJobStatus(db, job.id, "dead_lettered", { attempts, error: message });
          logs(`放弃 ${job.id}（${job.type}）：${message}`);
        } else {
          updateJobStatus(db, job.id, "queued", {
            attempts,
            error: message,
            nextRunAt: new Date(Date.now() + RETRY_DELAY_MS).toISOString(),
          });
          logs(`重试 ${job.id}（${job.type}，第 ${attempts} 次）：${message}`);
        }
      } finally {
        releaseLease(db, taskKey, INSTANCE_ID);
      }
    }
  };

  activeTimer = setInterval(() => void tick(), TICK_MS);
  const stop = () => {
    if (activeTimer) {
      clearInterval(activeTimer);
      activeTimer = null;
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  logs(`已启用，每 ${TICK_MS / 1000}s 检查一次`);
}

export function startJobScheduler(db: Db) {
  reloadJobScheduler(db);
}
