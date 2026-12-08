import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  accountFollowers,
  accounts,
  workMetricDaily,
  runMigrations,
} from "@ws/db";
import { eq } from "drizzle-orm";
import {
  assertAccountIdentity,
  assertPlatformIdentityMatch,
  parseWechatMpStatsRows,
  parseXhsCreatorCards,
  readChromeCollectConfig,
  runChromeReadOnlyCollect,
  writeChromeCollectConfig,
} from "../src/infra/chrome-collect.js";
import { recordWorkMetric } from "../src/work-facts.js";
import { seedWork } from "./helpers/work-facts.js";
import { acquireLease, releaseLease } from "../src/infra/task-lease.js";

let fixtureResult: any;
function requireDb() { return { workPublications: workPublicationsTable }; }
import { workPublications as workPublicationsTable } from "@ws/db";
function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-chrome-test-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  db.insert(accounts)
    .values({ id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs", workspaceId: "ws_default" })
    .run();
  const fixture = seedWork(db, { title: "超市临期食品避坑指南", publishedAt: "2026-11-01T10:00:00+08:00" });
  fixtureResult = fixture;
  const { workPublications } = requireDb();
  db.update(workPublications).set({ externalId: "ext-35", url: "https://www.xiaohongshu.com/explore/ext-35" }).where(eq(workPublications.id, `wpub_${fixture.work.id}`)).run();
  return { db, sqlite, dataDir: dir, workId: fixtureResult.work.id };
}

describe("M5 小红书 / 公众号只读数据自动回采（独立 Profile + CDP）", () => {
  it("正确解析小红书与公众号只读 DOM 指标（含万/K 单位）", () => {
    const xhs = parseXhsCreatorCards([
      { title: "  超市临期食品避坑指南 ", views: "1.8万", likes: "420", comments: "35", favorites: "1.1K" },
      { title: "", views: "100" },
    ]);
    expect(xhs).toHaveLength(1);
    expect(xhs[0]?.views).toBe(18000);
    expect(xhs[0]?.favorites).toBe(1100);

    const mp = parseWechatMpStatsRows([
      { title: "深度长文测试", readCount: "6,017", likeCount: "210", wowCount: "88", shareCount: "45" },
    ]);
    expect(mp).toHaveLength(1);
    expect(mp[0]?.views).toBe(6017);
    expect(mp[0]?.favorites).toBe(88);
  });

  it("账号身份校验阻断登错号写入，防止历史数据串号", () => {
    expect(assertAccountIdentity("", "省钱先避坑").nextBoundIdentity).toBe("省钱先避坑");
    expect(assertAccountIdentity("省钱先避坑", "省钱先避坑").ok).toBe(true);
    expect(() => assertAccountIdentity("省钱先避坑", "别人的测试号")).toThrow(/不匹配/);
    expect(() => assertAccountIdentity("省钱先避坑", null)).toThrow(/未能从后台识别/);
  });

  it("稳定标识优先：标识一致即放行（昵称可改），标识冲突一律中止", () => {
    // 标识一致：昵称改过也放行，避免用户改昵称后被误判成串号
    expect(
      assertPlatformIdentityMatch({
        expectedName: "旧昵称",
        expectedPlatformIds: ["MS4wLjABAAAAxxx"],
        actualName: "新昵称",
        actualPlatformIds: ["MS4wLjABAAAAxxx"],
      }).ok,
    ).toBe(true);
    // 标识冲突：即使昵称相同也必须中止（两个账号可能重名）
    expect(() =>
      assertPlatformIdentityMatch({
        expectedName: "CRM 拆解笔记",
        expectedPlatformIds: ["MS4wLjABAAAAxxx"],
        actualName: "CRM 拆解笔记",
        actualPlatformIds: ["MS4wLjABAAAAyyy"],
      }),
    ).toThrow(/不是同一个/);
    // 一侧缺标识：退回昵称比较
    expect(
      assertPlatformIdentityMatch({
        expectedName: "省钱先避坑",
        expectedPlatformIds: [],
        actualName: "省钱先避坑",
        actualPlatformIds: ["MS4wLjABAAAAxxx"],
      }).ok,
    ).toBe(true);
    expect(() =>
      assertPlatformIdentityMatch({
        expectedName: "省钱先避坑",
        expectedPlatformIds: [],
        actualName: "别人的号",
        actualPlatformIds: ["MS4wLjABAAAAxxx"],
      }),
    ).toThrow(/不匹配/);
    // 期望侧完全没绑定：首次绑定，放行
    expect(
      assertPlatformIdentityMatch({
        expectedName: "",
        expectedPlatformIds: [],
        actualName: "新绑定号",
        actualPlatformIds: ["MS4wLjABAAAAxxx"],
      }).nextBoundIdentity,
    ).toBe("新绑定号");
  });

  it("采集配置可持久化稳定标识，供后续防串号比对", () => {
    const { db, sqlite, dataDir } = setupDb();
    try {
      writeChromeCollectConfig(db, "xhs", dataDir, {
        expectedPlatformId: "MS4wLjABAAAAxxx",
      });
      expect(readChromeCollectConfig(db, "xhs", dataDir).expectedPlatformId).toBe(
        "MS4wLjABAAAAxxx",
      );
    } finally {
      sqlite.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("正常回采匹配期次写入 metrics 与 followers，未匹配作品不乱建期次", async () => {
    const { db, sqlite, dataDir } = setupDb();
    try {
      const res = await runChromeReadOnlyCollect(db, {
        accountSlug: "xhs",
        dataDir,
        fetcher: async () => ({
          platform: "xhs",
          identity: "省钱先避坑",
          followers: 15800,
          works: parseXhsCreatorCards([
            { title: "超市临期食品避坑指南", externalId: "ext-35", views: "2.3万", likes: "510", comments: "42", favorites: "630" },
            { title: "早期未入库随手拍", views: "300", likes: "12" },
          ]),
        }),
      });

      expect(res.matched).toHaveLength(1);
      expect(res.matched[0]?.code).toBe(fixtureResult.work.id);
      expect(res.unmatched).toHaveLength(1);
      expect(res.followers).toBe(15800);

      const metrics = db.select().from(workMetricDaily).where(eq(workMetricDaily.workId, fixtureResult.work.id)).all();
      expect(metrics).toHaveLength(1);
      expect(metrics[0]?.views).toBe(23000);
      expect(metrics[0]?.source).toBe("chrome");

      const fans = db.select().from(accountFollowers).where(eq(accountFollowers.accountId, "acct_xhs")).all();
      expect(fans).toHaveLength(1);
      expect(fans[0]?.total).toBe(15800);

      // 自动绑定首次身份
      const cfg = readChromeCollectConfig(db, "xhs", dataDir);
      expect(cfg.expectedIdentity).toBe("省钱先避坑");
      expect(cfg.lastRun?.ok).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it("采集失败或身份不匹配时保留已有历史数据，且并发锁阻断重入", async () => {
    const { db, sqlite, dataDir } = setupDb();
    try {
      // 预先写入历史数据
      recordWorkMetric(db, {
        workspaceId: "ws_default", workId: fixtureResult.work.id, platform: "xhs", accountId: "acct_xhs",
        day: "2026-11-28",
        views: 9999,
        source: "manual",
      });
      writeChromeCollectConfig(db, "xhs", dataDir, { expectedIdentity: "省钱先避坑" });

      // 身份不匹配：报错且历史数据毫发无损
      await expect(
        runChromeReadOnlyCollect(db, {
          accountSlug: "xhs",
          dataDir,
          fetcher: async () => ({
            platform: "xhs",
            identity: "错登的小号",
            followers: 100,
            works: [{ title: "超市临期食品避坑指南", views: 1 }],
          }),
        }),
      ).rejects.toThrow(/不匹配/);

      const kept = db.select().from(workMetricDaily).where(eq(workMetricDaily.workId, fixtureResult.work.id)).get();
      expect(kept?.views).toBe(9999);
      const cfg = readChromeCollectConfig(db, "xhs", dataDir);
      expect(cfg.lastRun?.ok).toBe(false);
      expect(cfg.lastRun?.error).toContain("不匹配");

      // 并发锁测试：另一实例持有租约时立即拦截
      acquireLease(db, { taskKey: "chrome-collect:xhs", owner: "worker-A", ttlMs: 60_000 });
      await expect(
        runChromeReadOnlyCollect(db, {
          accountSlug: "xhs",
          dataDir,
          owner: "worker-B",
          fetcher: async () => ({ platform: "xhs", identity: "省钱先避坑", followers: null, works: [] }),
        }),
      ).rejects.toThrow(/正在采集中/);
      releaseLease(db, "chrome-collect:xhs", "worker-A");
    } finally {
      sqlite.close();
    }
  });
});
