import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  accountFollowers,
  accounts,
  workMetricSamples,
  workMetricDaily,
  runMigrations,
} from "@ws/db";
import { eq } from "drizzle-orm";
import { seedWork } from "./helpers/work-facts.js";
import {
  buildEpisodeReview,
  buildWeeklyReport,
  getMetricsOverview,
  importMetricsCsv,
  parseMetricNumber,
  recordContentMetric,
  recordFollowerSnapshot,
} from "../src/infra/metrics.js";

let seedWorkResult: any;
function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-metrics-test-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));

  db.insert(accounts)
    .values([
      { id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs", workspaceId: "ws_default" },
      { id: "acct_gzh", slug: "gzh", name: "人间晚记", platform: "wechat_mp", workspaceId: "ws_default" },
    ])
    .run();

  const w1 = seedWork(db, { title: "超市临期套路拆解", publishedAt: "2026-11-10T10:00:00+08:00" });
  const w2 = seedWork(db, { title: "外卖满减避坑指南", publishedAt: "2026-11-17T10:00:00+08:00" });
  seedWork(db, { accountId: "acct_gzh", title: "长文测试", publishedAt: "2026-11-18T10:00:00+08:00" });
  seedWorkResult = { w1, w2 };

  return { db, sqlite, dir, w1: seedWorkResult.w1, w2: seedWorkResult.w2 };
}

describe("M1 真实数据模型 + 同龄复盘与周报引擎", () => {
  it("parseMetricNumber 正确解析中文/英文缩写和千分位", () => {
    expect(parseMetricNumber("1.2万")).toBe(12000);
    expect(parseMetricNumber("578.3 萬")).toBe(5783000);
    expect(parseMetricNumber("6,017")).toBe(6017);
    expect(parseMetricNumber("5.3K")).toBe(5300);
    expect(parseMetricNumber("1.5M")).toBe(1500000);
    expect(parseMetricNumber("2w")).toBe(20000);
    expect(parseMetricNumber("")).toBeNull();
    expect(parseMetricNumber("abc")).toBeNull();
  });

  it("录入指标同步双写日表与分钟级采样表，支持同龄对比复盘", () => {
    const { db, sqlite } = setupDb();
    try {
      // EP01 第 1 天与第 3 天快照
      recordContentMetric(db, {
        contentCode: seedWorkResult.w1.work.id,
        day: "2026-11-11",
        views: 5000,
        likes: 200,
        comments: 30,
        favorites: 120,
        shares: 20,
        collectedAt: "2026-11-11T09:00:00+08:00",
      });
      // EP02 第 1 天快照（2 倍于 EP01 同龄）
      recordContentMetric(db, {
        contentCode: seedWorkResult.w2.work.id,
        day: "2026-11-18",
        views: "1万",
        likes: 500,
        comments: 60,
        favorites: 300,
        shares: 40,
        collectedAt: "2026-11-18T09:00:00+08:00",
      });

      const samples = db
        .select()
        .from(workMetricSamples)
        .where(eq(workMetricSamples.workId, seedWorkResult.w2.work.id))
        .all();
      expect(samples).toHaveLength(1);
      expect(samples[0].views).toBe(10000);

      // 粉丝数据
      recordFollowerSnapshot(db, {
        accountKey: "xhs",
        day: "2026-11-17",
        total: 1000,
        source: "live",
      });
      recordFollowerSnapshot(db, {
        accountKey: "xhs",
        day: "2026-11-18",
        total: 1120,
        source: "live",
      });

      const rev = buildEpisodeReview(
        db,
        seedWorkResult.w2.work.id,
        1,
        Date.parse("2026-11-19T12:00:00+08:00"),
      );
      expect(rev.partial).toBe(false);
      expect(rev.current.views).toBe(10000);
      expect(rev.current.interactions).toBe(900);
      expect(rev.previous?.code).toBe(seedWorkResult.w1.work.id);
      expect(rev.previous?.views).toBe(5000);
      expect(rev.previous?.viewsRatio).toBeCloseTo(2.0);
      expect(rev.followersGain.total).toBe(120);
      expect(rev.summaryText).toContain("2.0 倍");
    } finally {
      sqlite.close();
    }
  });

  it("无历史同龄快照时不虚构增长倍数", () => {
    const { db, sqlite } = setupDb();
    try {
      recordContentMetric(db, {
        contentCode: seedWorkResult.w1.work.id,
        day: "2026-11-11",
        views: 3000,
        likes: 100,
        collectedAt: "2026-11-11T09:00:00+08:00",
      });
      const rev = buildEpisodeReview(
        db,
        seedWorkResult.w1.work.id,
        1,
        Date.parse("2026-11-12T12:00:00+08:00"),
      );
      expect(rev.previous).toBeNull();
      expect(rev.summaryText).not.toContain("同龄对比");
    } finally {
      sqlite.close();
    }
  });

  it("粉丝回填 backfill 绝不覆盖已有 live/manual 真实记录", () => {
    const { db, sqlite } = setupDb();
    try {
      const r1 = recordFollowerSnapshot(db, {
        accountKey: "xhs",
        day: "2026-11-20",
        total: 2050,
        source: "live",
      });
      expect(r1.saved).toBe(true);

      const r2 = recordFollowerSnapshot(db, {
        accountKey: "xhs",
        day: "2026-11-20",
        total: 1999,
        source: "backfill",
      });
      expect(r2.saved).toBe(false);
      expect(r2.skipped).toBe(true);

      const row = db
        .select()
        .from(accountFollowers)
        .where(eq(accountFollowers.day, "2026-11-20"))
        .get();
      expect(row?.total).toBe(2050);
      expect(row?.source).toBe("live");
    } finally {
      sqlite.close();
    }
  });

  it("CSV 批量导入支持中文表头与单位缩写并报告失败行", () => {
    const { db, sqlite } = setupDb();
    try {
      const csv = [
        "期号,平台,日期,曝光,点赞,评论,收藏,转发",
        `${seedWorkResult.w1.work.id},xhs,2026-11-12,1.2万,300,20,150,10`,
        "missing-work,xhs,2026-11-12,500,10,1,2,0",
      ].join("\n");
      const res = importMetricsCsv(db, { csv });
      expect(res.imported).toBe(1);
      expect(res.failed).toHaveLength(1);
      expect(res.failed[0].line).toBe(3);

      const ov = getMetricsOverview(db, {
        accountKey: "xhs",
        nowMs: Date.parse("2026-11-20T12:00:00+08:00"),
      });
      expect(ov.hasRealData).toBe(true);
      expect(ov.summary.totalViews).toBe(12000);
      expect(ov.summary.trackedEpisodes).toBe(1);
    } finally {
      sqlite.close();
    }
  });

  it("周报准确聚合上周增量与最能打期次", () => {
    const { db, sqlite } = setupDb();
    try {
      // 上周：2026-11-16(周一) ~ 2026-11-22(周日)
      // 在 2026-11-23(周一) 跑周报
      recordContentMetric(db, {
        contentCode: seedWorkResult.w1.work.id,
        day: "2026-11-15",
        views: 4000,
        collectedAt: "2026-11-15T18:00:00+08:00",
      });
      recordContentMetric(db, {
        contentCode: seedWorkResult.w1.work.id,
        day: "2026-11-20",
        views: 7000,
        collectedAt: "2026-11-20T18:00:00+08:00",
      });
      recordContentMetric(db, {
        contentCode: seedWorkResult.w2.work.id,
        day: "2026-11-21",
        views: 9500,
        collectedAt: "2026-11-21T18:00:00+08:00",
      });

      const wk = buildWeeklyReport(db, {
        accountKey: "xhs",
        nowMs: Date.parse("2026-11-23T10:00:00+08:00"),
      });
      expect(wk.periodStart).toBe("2026-11-16");
      expect(wk.periodEnd).toBe("2026-11-22");
      expect(wk.hasMetricData).toBe(true);
      // EP01 增量 3000 + EP02 增量 9500 = 12500
      expect(wk.viewsGain).toBe(12500);
      expect(wk.topContent?.code).toBe(seedWorkResult.w2.work.id);
      expect(wk.summaryText).toContain("12,500");
    } finally {
      sqlite.close();
    }
  });
});
