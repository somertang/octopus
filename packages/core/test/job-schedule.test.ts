import { describe, expect, it } from "vitest";
import { jobs, runMigrations } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  computeNextRunAt,
  createScheduledJob,
  listDueJobs,
  scheduleOfJob,
} from "../src/infra/job-schedule.js";

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-job-schedule-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  return { db, sqlite, dir };
}

describe("F② 周期任务调度", () => {
  it("once 不排下一次", () => {
    expect(computeNextRunAt({ mode: "once" }, new Date())).toBeNull();
  });

  it("interval 按分钟推进", () => {
    const from = new Date("2026-11-28T08:00:00");
    const next = computeNextRunAt({ mode: "interval", intervalMinutes: 90 }, from);
    expect(new Date(next!).getTime() - from.getTime()).toBe(90 * 60_000);
  });

  it("daily 当天未到点则当天，已过点则次日", () => {
    const before = computeNextRunAt(
      { mode: "daily", time: "09:00" },
      new Date("2026-11-28T08:00:00"),
    )!;
    const d1 = new Date(before);
    expect(d1.getDate()).toBe(28);
    expect(d1.getHours()).toBe(9);
    expect(d1.getMinutes()).toBe(0);

    const after = computeNextRunAt(
      { mode: "daily", time: "09:00" },
      new Date("2026-11-28T10:00:00"),
    )!;
    const d2 = new Date(after);
    expect(d2.getDate()).toBe(29);
    expect(d2.getHours()).toBe(9);
  });

  it("weekly 命中下一个指定星期", () => {
    // 2026-11-28 是周六；下一个周一
    const next = computeNextRunAt(
      { mode: "weekly", weekdays: "1", time: "09:00" },
      new Date("2026-11-28T12:00:00"),
    )!;
    const d = new Date(next);
    expect(d.getDay()).toBe(1);
    expect(d.getHours()).toBe(9);
  });

  it("非法时间 / 空星期返回 null", () => {
    expect(computeNextRunAt({ mode: "daily", time: "25:00" }, new Date())).toBeNull();
    expect(computeNextRunAt({ mode: "weekly", weekdays: "", time: "09:00" }, new Date())).toBeNull();
  });

  it("createScheduledJob 落库调度字段", () => {
    const { db, sqlite, dir } = makeDb();
    const job = createScheduledJob(db, {
      type: "radar",
      payload: { accountKey: "xhs" },
      schedule: { mode: "daily", time: "09:00" },
    });
    expect(job.mode).toBe("daily");
    expect(job.time).toBe("09:00");
    expect(job.status).toBe("queued");
    expect(job.nextRunAt).toBeTruthy();
    expect(scheduleOfJob(job)).toMatchObject({ mode: "daily", time: "09:00" });

    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("listDueJobs 只返回到期且 queued 的任务", () => {
    const { db, sqlite, dir } = makeDb();
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    db.insert(jobs)
      .values([
        { id: "job_due", type: "radar", status: "queued", nextRunAt: past },
        { id: "job_future", type: "radar", status: "queued", nextRunAt: future },
        { id: "job_done", type: "radar", status: "done", nextRunAt: past },
      ])
      .run();

    const due = listDueJobs(db);
    expect(due.map((j) => j.id)).toEqual(["job_due"]);

    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
