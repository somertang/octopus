import { describe, expect, it } from "vitest";
import type { Db } from "@ws/db";
import { accounts, radarItems, runMigrations } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ignoreRadarItem,
  listRadarItems,
  setRadarStarred,
  writeRadarThreshold,
} from "../src/radar/index.js";

/** 收藏（P0）：收藏项不受门槛与忽略影响，且刷新后仍在。 */

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-star-"));
  const { db } = runMigrations(path.join(dir, "app.db"));
  db.insert(accounts)
    .values({ id: "acct_xhs", slug: "xhs", name: "a", platform: "xhs" })
    .onConflictDoNothing()
    .run();
  return db;
}

function addRadar(db: Db, id: string, score: number | null) {
  db.insert(radarItems)
    .values({
      id,
      accountId: "acct_xhs",
      sourceKind: "weibo",
      sourceName: "微博热搜",
      title: `热点 ${id}`,
      url: `https://x/${id}`,
      rank: 1,
      score,
      fetchedAt: new Date().toISOString(),
      status: "new",
    })
    .run();
}

describe("收藏热点", () => {
  it("收藏后 starred 为 true，取消后为 false", () => {
    const db = makeDb();
    addRadar(db, "r1", 8);

    setRadarStarred(db, "r1", true);
    expect(listRadarItems(db, { accountKey: "xhs" }).items[0]!.starred).toBe(true);

    setRadarStarred(db, "r1", false);
    expect(listRadarItems(db, { accountKey: "xhs" }).items[0]!.starred).toBe(false);
  });

  it("收藏项不受门槛过滤：低分也能看到", () => {
    const db = makeDb();
    writeRadarThreshold(db, "xhs", 6);
    addRadar(db, "low", 2);

    // 未收藏时被门槛挡住
    expect(listRadarItems(db, { accountKey: "xhs" }).items).toHaveLength(0);

    setRadarStarred(db, "low", true);
    const after = listRadarItems(db, { accountKey: "xhs" });
    expect(after.items).toHaveLength(1);
    expect(after.items[0]!.id).toBe("low");
  });

  it("收藏项不受「忽略当天隐藏」影响", () => {
    const db = makeDb();
    addRadar(db, "r1", 8);
    setRadarStarred(db, "r1", true);
    ignoreRadarItem(db, "r1");

    const list = listRadarItems(db, { accountKey: "xhs" });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.starred).toBe(true);
  });

  it("未收藏的忽略项仍然当天隐藏", () => {
    const db = makeDb();
    addRadar(db, "r1", 8);
    ignoreRadarItem(db, "r1");
    expect(listRadarItems(db, { accountKey: "xhs" }).items).toHaveLength(0);
  });

  it("收藏不存在的条目会报错", () => {
    const db = makeDb();
    expect(() => setRadarStarred(db, "不存在", true)).toThrow("热点条目不存在");
  });

  it("收藏状态持久化：重新查询仍在", () => {
    const db = makeDb();
    addRadar(db, "r1", 8);
    setRadarStarred(db, "r1", true);
    // 模拟刷新后重新查询
    const again = listRadarItems(db, { accountKey: "xhs", includeBelowThreshold: true });
    expect(again.items[0]!.starred).toBe(true);
  });
});
