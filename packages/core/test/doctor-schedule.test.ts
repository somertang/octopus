import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { accounts, runMigrations } from "@ws/db";
import {
  normalizeScheduleRule,
  readSystemSchedules,
  runSystemDoctor,
  writeSystemSchedules,
} from "../src/infra/doctor.js";
import { writeNotificationConfig } from "../src/infra/notify.js";

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-doctor-test-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  db.insert(accounts)
    .values({ id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs" })
    .run();
  return { db, sqlite };
}

describe("M4 系统体检（Doctor）与调度热配置", () => {
  it("调度规则严格校验间隔范围与每日 HH:MM 格式", () => {
    expect(normalizeScheduleRule({ mode: "interval", minutes: 60 })).toEqual({
      mode: "interval",
      minutes: 60,
    });
    expect(normalizeScheduleRule({ mode: "daily", times: ["20:00", "09:00"] })).toEqual({
      mode: "daily",
      times: ["09:00", "20:00"],
    });
    expect(() => normalizeScheduleRule({ mode: "interval", minutes: 0 })).toThrow();
    expect(() => normalizeScheduleRule({ mode: "daily", times: ["25:00"] })).toThrow();
    expect(() => normalizeScheduleRule({ mode: "daily", times: ["09:00", "09:00"] })).toThrow();
  });

  it("调度配置持久化与乐观锁冲突保护（409）", () => {
    const { db, sqlite } = setupDb();
    try {
      const saved1 = writeSystemSchedules(db, {
        enabled: true,
        radar: { mode: "daily", times: ["08:30", "18:30"] },
        metricsCollect: { mode: "interval", minutes: 120 },
        weeklyDigest: { enabled: true, weekday: 1, time: "09:30" },
      });
      expect(saved1.enabled).toBe(true);
      expect(saved1.updatedAt).toBeTruthy();

      const reloaded = readSystemSchedules(db);
      expect(reloaded.radar).toEqual({ mode: "daily", times: ["08:30", "18:30"] });

      // 传过期 expectedUpdatedAt 触发 409 冲突
      expect(() =>
        writeSystemSchedules(
          db,
          {
            enabled: false,
            radar: { mode: "interval", minutes: 60 },
            metricsCollect: { mode: "interval", minutes: 360 },
            weeklyDigest: { enabled: true, weekday: 1, time: "09:30" },
          },
          { expectedUpdatedAt: "2020-01-01T00:00:00.000Z" },
        ),
      ).toThrow(/已被其他页面修改/);
    } finally {
      sqlite.close();
    }
  });

  it("runSystemDoctor 返回完整体检项并随配置变更更新状态", () => {
    const { db, sqlite } = setupDb();
    try {
      const r1 = runSystemDoctor(db, { schedulerActive: false });
      expect(r1.items.length).toBeGreaterThanOrEqual(5);
      expect(r1.items.find((i) => i.id === "database")?.status).toBe("ok");
      expect(r1.items.find((i) => i.id === "notifications")?.status).toBe("warn");
      expect(r1.items.find((i) => i.id === "scheduler")?.status).toBe("warn");

      writeNotificationConfig(db, {
        enabled: true,
        wecomWebhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo",
      });
      const r2 = runSystemDoctor(db, { schedulerActive: true });
      expect(r2.items.find((i) => i.id === "notifications")?.status).toBe("ok");
      expect(r2.items.find((i) => i.id === "scheduler")?.status).toBe("ok");
    } finally {
      sqlite.close();
    }
  });
});
