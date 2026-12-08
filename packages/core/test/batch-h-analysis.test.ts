import { describe, expect, it } from "vitest";
import type { Db } from "@ws/db";
import { accounts, radarItems, runMigrations, series, topics } from "@ws/db";
import { analyzeRadarItem, launchRadarItem } from "../src/radar/index.js";

/**
 * 选题分析（参照宇宙第一工作台的选题分析抽屉）。
 * 重点是撞题检查的准确性：宁可少报，不能乱报。
 */

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-ana-"));
  const { db } = runMigrations(path.join(dir, "app.db"));
  db.insert(accounts)
    .values({ id: "acct_xhs", slug: "xhs", name: "a", platform: "xhs" })
    .onConflictDoNothing()
    .run();
  return db;
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function addTopic(db: Db, id: string, title: string, status = "inbox") {
  db.insert(topics).values({ id, accountId: "acct_xhs", title, status }).run();
}

function addRadar(db: Db, id: string, title: string, over: Partial<{
  rank: number | null; heat: string | null; url: string | null; angles: string[];
}> = {}) {
  db.insert(radarItems).values({
    id,
    accountId: "acct_xhs",
    sourceKind: "weibo",
    sourceName: "微博热搜",
    title,
    url: over.url ?? `https://x/${id}`,
    // 显式传 null 时保留 null（?? 会把 null 当缺失）
    rank: over.rank !== undefined ? over.rank : 3,
    heat: over.heat ?? "120万",
    score: 7.2,
    scoreReason: "测试",
    angles: JSON.stringify(over.angles ?? ["方向甲", "方向乙"]),
    fetchedAt: new Date().toISOString(),
    status: "new",
  }).run();
}

describe("选题分析", () => {
  it("命中相近选题时列出，并带状态", () => {
    const db = makeDb();
    addTopic(db, "t1", "EP16 外卖点单「打包费与膨胀券刺客」");
    addRadar(db, "r1", "外卖打包费又涨了：一份菜收一次，你注意到了吗");

    const a = analyzeRadarItem(db, "r1");
    expect(a.duplicates.map((d) => d.id)).toContain("t1");
    expect(a.duplicates[0]!.status).toBe("inbox");
  });

  it("完全无关的热点不乱报撞题", () => {
    const db = makeDb();
    addTopic(db, "t1", "EP16 外卖点单「打包费与膨胀券刺客」");
    addRadar(db, "r1", "黎曼猜想被证明了？数学家集体回应");

    const a = analyzeRadarItem(db, "r1");
    expect(a.duplicates).toHaveLength(0);
  });

  it("来源核验字段完整：平台/排名/采集时间/原文", () => {
    const db = makeDb();
    addRadar(db, "r1", "某热点", { rank: 7, heat: "88万", url: "https://example.com/a" });

    const a = analyzeRadarItem(db, "r1");
    expect(a.source.name).toBe("微博热搜");
    expect(a.source.rank).toBe(7);
    expect(a.source.heat).toBe("88万");
    expect(a.source.url).toBe("https://example.com/a");
    expect(a.source.fetchedAt).toBeTruthy();
  });

  it("无排名的平台不伪造排名", () => {
    const db = makeDb();
    addRadar(db, "r1", "某热点", { rank: null });
    expect(analyzeRadarItem(db, "r1").source.rank).toBeNull();
  });

  it("创作方向来自打分结果，最多展示已有的那几条", () => {
    const db = makeDb();
    addRadar(db, "r1", "某热点", { angles: ["甲", "乙", "丙"] });
    expect(analyzeRadarItem(db, "r1").angles).toEqual(["甲", "乙", "丙"]);
  });

  it("没有角度的条目返回空数组，不编造", () => {
    const db = makeDb();
    addRadar(db, "r1", "某热点", { angles: [] });
    expect(analyzeRadarItem(db, "r1").angles).toEqual([]);
  });

  it("不存在的条目会报错", () => {
    const db = makeDb();
    expect(() => analyzeRadarItem(db, "不存在")).toThrow("热点条目不存在");
  });

  it("撞题最多返回 5 条", () => {
    const db = makeDb();
    for (let i = 0; i < 8; i += 1) {
      addTopic(db, `t${i}`, `外卖打包费的第 ${i} 种算法`);
    }
    addRadar(db, "r1", "外卖打包费又涨了");
    expect(analyzeRadarItem(db, "r1").duplicates.length).toBeLessThanOrEqual(5);
  });

  it("支持英文与中英混排的出海热点查重", () => {
    const db = makeDb();
    addTopic(db, "t_en", "Agentic commerce 与 AI Agent 商业化观察");
    addRadar(db, "r_en", "@paulg: RT @patrickc: Agentic commerce is growing extremely quickly");

    const a = analyzeRadarItem(db, "r_en");
    expect(a.duplicates.map((d) => d.id)).toContain("t_en");
  });

  it("英文通用停用词不乱报撞题", () => {
    const db = makeDb();
    addTopic(db, "t_en", "How to build a new app today");
    addRadar(db, "r_en", "How to make a good post about your new life");

    const a = analyzeRadarItem(db, "r_en");
    expect(a.duplicates).toHaveLength(0);
  });

  it("已立项热点在分析结果中返回对应期号 contentCode", () => {
    const db = makeDb();
    db.insert(series)
      .values({ id: "series_xhs_ep", accountId: "acct_xhs", name: "a", codePrefix: "EP", nextNo: 1 })
      .onConflictDoNothing()
      .run();
    addRadar(db, "r_launch", "超市临期食品折扣套路");
    const launched = launchRadarItem(db, "r_launch", "xhs", {
      direction: "普通人视角",
      angle: "算清临期折扣真实单价",
    });
    const a = analyzeRadarItem(db, "r_launch");
    expect(a.status).toBe("launched");
    expect(a.contentCode).toBe(launched.workId);
  });
});
