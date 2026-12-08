import { describe, expect, it } from "vitest";
import { accounts, runMigrations } from "@ws/db";
import { seedWork } from "./helpers/work-facts.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordContentMetric, recordFollowerSnapshot } from "../src/infra/metrics.js";
import {
  buildScriptableLoaderSnippet,
  buildScriptableWidgetCode,
  buildWidgetPayload,
  readWidgetConfig,
  verifyWidgetToken,
  writeWidgetConfig,
} from "../src/infra/widget.js";

let seeded: any;
function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-m7-widget-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  db.insert(accounts)
    .values([{ id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs", workspaceId: "ws_default" }])
    .onConflictDoNothing()
    .run();
  const w1 = seedWork(db, { title: "超市酸奶避坑" });
  const w2 = seedWork(db, { title: "纸巾克重实测", adaptation: true, publishedAt: "2026-11-28T10:00:00+08:00" });
  seeded = { w1, w2 };
  return { db, sqlite };
}

describe("M7 iOS Scriptable 只读数据小组件", () => {
  it("只读 widgetToken 初始化、校验、停用拦截与一键轮换", () => {
    const { db, sqlite } = makeDb();
    const initial = readWidgetConfig(db);
    expect(initial.enabled).toBe(true);
    expect(initial.token.startsWith("wgt_")).toBe(true);
    expect(verifyWidgetToken(db, initial.token)).toBe(true);
    expect(verifyWidgetToken(db, "wgt_wrong")).toBe(false);

    // 停用后同一 token 拒绝访问
    writeWidgetConfig(db, { enabled: false });
    expect(verifyWidgetToken(db, initial.token)).toBe(false);

    // 重新启用并轮换 token，旧 token 立即失效
    const rotated = writeWidgetConfig(db, {
      enabled: true,
      rotateToken: true,
      baseUrl: "https://demo.trycloudflare.com/",
    });
    expect(rotated.token).not.toBe(initial.token);
    expect(rotated.baseUrl).toBe("https://demo.trycloudflare.com");
    expect(verifyWidgetToken(db, initial.token)).toBe(false);
    expect(verifyWidgetToken(db, rotated.token)).toBe(true);
    sqlite.close();
  });

  it("buildWidgetPayload 正确聚合粉丝、最新一期指标与待确认/待发布计数", () => {
    const { db, sqlite } = makeDb();
    recordContentMetric(db, {
      contentCode: seeded.w2.work.id,
      platform: "xhs",
      day: new Date().toISOString().slice(0, 10),
      views: 15800,
      likes: 620,
      favorites: 480,
      comments: 45,
      shares: 35,
    });
    recordFollowerSnapshot(db, {
      accountKey: "xhs",
      platform: "xhs",
      day: new Date().toISOString().slice(0, 10),
      total: 12500,
      gain: 180,
    });

    const payload = buildWidgetPayload(db, { accountKey: "xhs" });
    expect(payload.account.name).toBe("省钱先避坑");
    expect(payload.followers.total).toBe(12500);
    expect(payload.totals.views).toBe(15800);
    expect(payload.tasks.awaitingConfirm).toBe(0);
    expect(payload.tasks.readyToPublish).toBe(0);
    expect(payload.latestEpisode?.code).toBe(seeded.w2.work.id);
    expect(payload.latestEpisode?.displayCode).toBe(seeded.w2.work.id);
    expect(payload.latestEpisode?.views).toBe(15800);
    sqlite.close();
  });

  it("P9：账号已不存在（重置后残留旧 slug）时返回空 payload 而非抛错", () => {
    const { db, sqlite } = makeDb();
    // 用一个不存在的 slug 模拟「重置后 widget 仍绑定到已删除的旧账号」
    const payload = buildWidgetPayload(db, { accountKey: "xhs_removed" });
    expect(payload.account.name).toBe("未绑定账号");
    expect(payload.followers.total).toBeNull();
    expect(payload.totals.views).toBe(0);
    expect(payload.tasks.awaitingConfirm).toBe(0);
    expect(payload.latestEpisode).toBeNull();
    sqlite.close();
  });

  it("生成 Scriptable 自动更新 Loader 与渲染代码包含关键协议字段", () => {
    const loader = buildScriptableLoaderSnippet({
      baseUrl: "https://octopus.trycloudflare.com",
      token: "wgt_123456",
      accountSlug: "xhs",
    });
    expect(loader).toContain("/api/widget/code?token=");
    expect(loader).toContain("octopus-widget-core.js");
    expect(loader).toContain("renderOctopusWidget");

    const widgetCore = buildScriptableWidgetCode();
    expect(widgetCore).toContain("async function renderOctopusWidget");
    expect(widgetCore).toContain("new ListWidget()");
  });
});
