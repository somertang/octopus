import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as dbSchema from "@ws/db";
import {
  accounts,
  assets,
  contentProjects,
  contentWorkPackages,
  contentWorkRevisions,
  contentWorks,
  ipCharacters,
  platformAdaptations,
  platformRules,
  pluginRuns,
  runMigrations,
  topics,
  workMetricDaily,
  workMetricSamples,
  workPublications,
  works,
  workspaces,
  series,
  type Db,
} from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteAccount, listAccounts } from "../src/accounts.js";
import { getWorkspace } from "../src/workspaces.js";
import { listIpCharacters } from "../src/ip-characters.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function makeDb(): Db {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-p3b-account-test-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  cleanups.push(() => sqlite.close());
  db.insert(accounts).values([
    { id: "acct_a", slug: "a", name: "账号 A", platform: "xhs", workspaceId: "ws_default" },
    { id: "acct_b", slug: "b", name: "账号 B", platform: "wechat_mp", workspaceId: "ws_default" },
  ]).run();
  return db;
}

function seedWork(db: Db) {
  db.insert(contentProjects).values({ id: "project_1", workspaceId: "ws_default", title: "项目" }).run();
  db.insert(contentWorks).values([
    { id: "work_1", projectId: "project_1", workspaceId: "ws_default", form: "longform", title: "草稿" },
    { id: "work_2", projectId: "project_1", workspaceId: "ws_default", form: "longform", title: "待发布" },
    { id: "work_3", projectId: "project_1", workspaceId: "ws_default", form: "longform", title: "已发布" },
    { id: "work_shared", projectId: "project_1", workspaceId: "ws_default", form: "longform", title: "空间共享" },
  ]).run();
  db.insert(contentWorkRevisions).values(
    ["work_1", "work_2", "work_3", "work_shared"].map((workId) => ({
      id: `rev_${workId}`, workId, revisionNo: 1, title: "版本", body: "{}", contentHash: `hash_${workId}`,
    })),
  ).run();
  db.insert(platformRules).values({ id: "rule_1", platform: "xhs", contentType: "图文" }).run();
  db.insert(platformAdaptations).values([
    { id: "adapt_draft", workspaceId: "ws_default", workId: "work_1", revisionId: "rev_work_1", ruleId: "rule_1", platform: "xhs", contentType: "图文", accountId: "acct_a", status: "draft" },
    { id: "adapt_ready", workspaceId: "ws_default", workId: "work_2", revisionId: "rev_work_2", ruleId: "rule_1", platform: "xhs", contentType: "图文", accountId: "acct_a", status: "confirmed" },
    { id: "adapt_published", workspaceId: "ws_default", workId: "work_3", revisionId: "rev_work_3", ruleId: "rule_1", platform: "xhs", contentType: "图文", accountId: "acct_a", status: "confirmed" },
  ]).run();
  db.insert(contentWorkPackages).values([
    { id: "package_ready", workId: "work_2", revisionId: "rev_work_2", purpose: "production", status: "success", fileName: "ready.zip" },
    { id: "package_published", workId: "work_3", revisionId: "rev_work_3", purpose: "production", status: "success", fileName: "published.zip" },
  ]).run();
  db.insert(workPublications).values([
    { id: "pub_1", workspaceId: "ws_default", workId: "work_3", revisionId: "rev_work_3", adaptationId: "adapt_published", accountId: "acct_a", platform: "xhs", contentType: "图文", state: "published", idempotencyKey: "pub-1" },
    { id: "pub_shared", workspaceId: "ws_default", workId: "work_shared", revisionId: "rev_work_shared", accountId: "acct_b", platform: "wechat_mp", contentType: "图文", state: "planned", idempotencyKey: "pub-shared" },
  ]).run();
  db.insert(pluginRuns).values({ id: "run_1", workspaceId: "ws_default", projectId: "project_1", workId: "work_shared", pluginId: "plugin", pluginVersion: "1", status: "awaiting_confirm" }).run();
}

describe("P3b 账号与空间新模型兼容", () => {
  it("账号计数与待确认使用新模型，空间共享运行只计一次", () => {
    const db = makeDb();
    seedWork(db);
    const accountA = listAccounts(db).find((a) => a.id === "acct_a")!;
    const accountB = listAccounts(db).find((a) => a.id === "acct_b")!;
    expect(accountA.contentsCount).toBe(3);
    expect(accountA.pendingCount).toBe(3); // 草稿 + 已确认待发布 + 共享插件任务
    expect(accountB.contentsCount).toBe(1);
    expect(getWorkspace(db, "ws_default")?.pendingCount).toBe(3);
  });

  it("删除账号清理独占发布/适配/指标但保留空间作品、包和共享运行", () => {
    const db = makeDb();
    seedWork(db);
    db.insert(series).values({ id: "series_1", accountId: "acct_a", name: "序列", codePrefix: "EP" }).run();
    db.insert(assets).values({ id: "asset_1", workspaceId: "ws_default", accountId: "acct_a", adaptationId: "adapt_draft", kind: "image", path: "assets/a.png" }).run();
    deleteAccount(db, "acct_a");
    expect(db.select().from(accounts).where(eq(accounts.id, "acct_a")).all()).toHaveLength(0);
    expect(db.select().from(contentWorks).all()).toHaveLength(4);
    expect(db.select().from(contentWorkPackages).all()).toHaveLength(2);
    expect(db.select().from(platformAdaptations).all()).toHaveLength(0);
    expect(db.select().from(workPublications).all().map((r) => r.id)).toEqual(["pub_shared"]);
    expect(db.select().from(pluginRuns).all().map((r) => r.id)).toEqual(["run_1"]);
    expect(db.select().from(assets).all()).toHaveLength(0);
    expect(db.select().from(series).all().map((r) => r.accountId)).toEqual([null]);
  });

  it("删除发布与适配时解除指标和平台作品桥接，并删除账号指标", () => {
    const db = makeDb();
    seedWork(db);
    db.insert(works).values({ id: "platform_work", accountId: "acct_a", platform: "xhs", platformWorkId: "external_1", firstSeenAt: "2026-12-07", lastSyncedAt: "2026-12-07", linkedPublicationId: "pub_1", linkedAdaptationId: "adapt_published" }).run();
    const metric = { workspaceId: "ws_default", workId: "work_3", platform: "xhs", scopeKey: "publication:pub_1", day: "2026-12-07", collectedAt: "2026-12-07T00:00:00.000Z" };
    db.insert(workMetricDaily).values({ id: "metric_pub", ...metric, publicationId: "pub_1", adaptationId: "adapt_published", accountId: null }).run();
    db.insert(workMetricSamples).values({ id: "sample_pub", ...metric, publicationId: "pub_1", adaptationId: "adapt_published", accountId: null, ts: "2026-12-07T00:00:00.000Z" }).run();
    db.insert(workMetricDaily).values({ id: "metric_account", ...metric, scopeKey: "work:work_3", accountId: "acct_a" }).run();
    deleteAccount(db, "acct_a");
    expect(db.select().from(workMetricDaily).all()).toHaveLength(1);
    expect(db.select().from(workMetricSamples).all()).toHaveLength(1);
    expect(db.select().from(workMetricDaily).get()?.publicationId).toBeNull();
    expect(db.select().from(workMetricSamples).get()?.adaptationId).toBeNull();
    // works 是平台抓取账本，与 content_works 无外键，仅校验未误删。
    // works 有账号级联约束，账号删除后由数据库级联清理。
    expect(db.select().from(works).all()).toHaveLength(0);
  });

  it("最后一个启用账号仍不可删除", () => {
    const db = makeDb();
    db.update(accounts).set({ status: "inactive" }).where(eq(accounts.id, "acct_b")).run();
    expect(() => deleteAccount(db, "acct_a")).toThrow("至少保留一个启用中的工作区账号");
    expect(db.select().from(accounts).all()).toHaveLength(2);
  });

  it("选题被新项目引用时拒绝删除，不留下半清理状态", () => {
    const db = makeDb();
    seedWork(db);
    db.insert(topics).values({ id: "topic_1", accountId: "acct_a", title: "选题" }).run();
    db.update(contentProjects).set({ topicId: "topic_1" }).run();
    expect(() => deleteAccount(db, "acct_a")).toThrow("内容项目引用");
    expect(db.select().from(accounts).all()).toHaveLength(2);
    expect(db.select().from(platformAdaptations).all()).toHaveLength(3);
  });

  it("账号、空间、IP 读取与账号删除均不访问旧表，contentCode 为 null", () => {
    const db = makeDb();
    seedWork(db);
    db.insert(assets).values({ id: "asset_ref", workspaceId: "ws_default", accountId: "acct_a", kind: "image", path: "assets/ref.png" }).run();
    db.insert(ipCharacters).values({ id: "char_1", workspaceId: "ws_default", accountId: "acct_a", name: "角色", refAssetIds: '["asset_ref"]' }).run();
    for (const name of ["contents", "artifacts", "publishRecords", "metricSnapshots", "qcReports", "reviews"] as const) {
      expect(dbSchema).not.toHaveProperty(name);
    }
    expect(listAccounts(db).find((a) => a.id === "acct_a")?.contentsCount).toBe(3);
    expect(getWorkspace(db, "ws_default")?.pendingCount).toBe(3);
    expect(listIpCharacters(db, { accountKey: "a" })[0]?.refAssets[0]?.contentCode).toBeNull();
    expect(() => deleteAccount(db, "acct_a")).not.toThrow();
  });
});
