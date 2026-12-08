import { describe, expect, it } from "vitest";
import type { Db } from "@ws/db";
import {
  accounts,
  materials,
  contentProjectMaterials,
  contentProjects,
  radarItems,
  radarSources,
  runMigrations,
  series,
  topicTargets,
  topics,
} from "@ws/db";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  dedupeAndMerge,
  urlIdentityKey,
  titleStem,
  type TaggedItem,
} from "../src/radar/dedupe.js";
import {
  ensureRadarSources,
  ignoreRadarItem,
  launchRadarItem,
  listRadarItems,
  radarEnrichBlocks,
  readRadarThreshold,
  sendRadarItemToTopics,
  writeRadarThreshold,
} from "../src/radar/index.js";

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-radar-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  seedAccounts(db);
  return { db, sqlite, dir };
}

function seedAccounts(db: Db) {
  db.insert(accounts)
    .values([
      { id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs" },
      { id: "acct_gzh", slug: "gzh", name: "人间晚记", platform: "wechat_mp" },
    ])
    .onConflictDoNothing()
    .run();
  db.insert(series)
    .values([
      { id: "series_xhs_ep", accountId: "acct_xhs", name: "省钱先避坑", codePrefix: "EP", nextNo: 1 },
    ])
    .onConflictDoNothing()
    .run();
}

function item(over: Partial<TaggedItem> & { title: string; url: string }): TaggedItem {
  return {
    sourceId: over.url,
    rank: null,
    heat: null,
    excerpt: null,
    kind: "weibo",
    sourceName: "微博热搜",
    category: null,
    ...over,
  };
}

describe("热点去重（03 §10.3 同一事件跨平台已合并）", () => {
  it("普通文章页去掉跟踪参数后同键", () => {
    expect(urlIdentityKey("https://36kr.com/p/123?utm_source=x")).toBe("36kr.com/p/123");
    expect(urlIdentityKey("https://www.36kr.com/p/123/")).toBe("36kr.com/p/123");
  });

  it("搜索页保留 query，避免所有条目并成一条", () => {
    const a = urlIdentityKey("https://s.weibo.com/weibo?q=%23甲%23");
    const b = urlIdentityKey("https://s.weibo.com/weibo?q=%23乙%23");
    expect(a).not.toBe(b);
  });

  it("百度搜索页不同关键词不被合并", () => {
    const a = urlIdentityKey("https://m.baidu.com/s?word=AAA");
    const b = urlIdentityKey("https://m.baidu.com/s?word=BBB");
    expect(a).not.toBe(b);
  });

  it("URL 完全相同只留排名靠前的", () => {
    const r = dedupeAndMerge([
      item({ title: "甲", url: "https://a.com/x", rank: 5 }),
      item({ title: "乙", url: "https://a.com/x", rank: 2 }),
    ]);
    expect(r.afterUrl).toHaveLength(1);
    expect(r.afterUrl[0]!.title).toBe("乙");
  });

  it("同标题跨源合并，其他来源并列保留", () => {
    const r = dedupeAndMerge([
      item({ title: "双11价保退差价难", url: "https://weibo.com/a", rank: 4, sourceName: "微博热搜" }),
      item({
        title: "双11价保退差价难",
        url: "https://douyin.com/b",
        rank: 9,
        kind: "douyin",
        sourceName: "抖音热榜",
      }),
    ]);
    expect(r.afterTitle).toHaveLength(1);
    expect(r.afterTitle[0]!.mergedSources).toHaveLength(1);
    expect(r.afterTitle[0]!.mergedSources[0]!.name).toBe("抖音热榜");
    expect(r.titleRemoved).toBe(1);
  });

  it("标题归一化去掉标点与引号", () => {
    expect(titleStem("「双 11 价保」退差价难！")).toBe(titleStem("双11价保退差价难"));
  });
});

describe("热点雷达入库与动作", () => {
  it("首次访问写入默认订阅源", () => {
    const { db } = makeDb();
    const list = ensureRadarSources(db);
    expect(list.length).toBeGreaterThanOrEqual(4);
    const kinds = list.map((s) => s.kind);
    expect(kinds).toContain("weibo");
    expect(kinds).toContain("zhihu");
    expect(kinds).toContain("baidu");
    expect(kinds).toContain("douyin");
  });

  it("门槛按账号单独存，默认 6.5", () => {
    const { db } = makeDb();
    expect(readRadarThreshold(db, "xhs")).toBe(6.5);
    writeRadarThreshold(db, "xhs", 4);
    expect(readRadarThreshold(db, "xhs")).toBe(4);
    // 另一个账号不受影响
    expect(readRadarThreshold(db, "gzh")).toBe(6.5);
  });

  it("列表默认只返回过门槛的", () => {
    const { db } = makeDb();
    writeRadarThreshold(db, "xhs", 6);
    insertRadar(db, { id: "r1", title: "高分", score: 8 });
    insertRadar(db, { id: "r2", title: "低分", score: 3 });

    const gated = listRadarItems(db, { accountKey: "xhs" });
    expect(gated.items.map((i) => i.title)).toEqual(["高分"]);
    expect(gated.passed).toBe(1);

    const all = listRadarItems(db, {
      accountKey: "xhs",
      includeBelowThreshold: true,
    });
    expect(all.items).toHaveLength(2);
  });

  it("忽略的当天不再出现", () => {
    const { db } = makeDb();
    insertRadar(db, { id: "r1", title: "高分", score: 8 });
    ignoreRadarItem(db, "r1");
    const list = listRadarItems(db, { accountKey: "xhs", includeBelowThreshold: true });
    expect(list.items).toHaveLength(0);
  });

  it("送进选题池：状态 reserve 且记下来源热点", () => {
    const { db } = makeDb();
    insertRadar(db, { id: "r1", title: "双11价保退差价难", score: 8.6 });
    const r = sendRadarItemToTopics(db, "r1");
    expect(r.created).toBe(true);

    const topic = db.select().from(topics).where(eq(topics.id, r.topicId)).get()!;
    expect(topic.status).toBe("reserve");
    expect(topic.title).toBe("双11价保退差价难");
    expect(JSON.parse(topic.sourceInspirationIds)).toEqual(["radar:r1"]);

    const item = db.select().from(radarItems).where(eq(radarItems.id, "r1")).get()!;
    expect(item.status).toBe("sent");
    expect(item.topicId).toBe(r.topicId);
  });

  it("重复送进选题池不会建第二条", () => {
    const { db } = makeDb();
    insertRadar(db, { id: "r1", title: "甲", score: 8 });
    const first = sendRadarItemToTopics(db, "r1");
    const second = sendRadarItemToTopics(db, "r1");
    expect(second.created).toBe(false);
    expect(second.topicId).toBe(first.topicId);
    expect(db.select().from(topics).all()).toHaveLength(1);
  });

  it("订阅源可增删，删掉后不再返回", () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    const before = db.select().from(radarSources).all().length;
    db.delete(radarSources).where(eq(radarSources.id, "src_weibo")).run();
    expect(db.select().from(radarSources).all().length).toBe(before - 1);
  });
});

describe("补背景区块（03 §10.3 补背景和讨论）", () => {
  it("两个账号各有自己的一套区块定义", () => {
    const xhs = radarEnrichBlocks("xhs").map((b) => b.id);
    const gzh = radarEnrichBlocks("gzh").map((b) => b.id);
    expect(xhs).toContain("merchant_calculation");
    expect(xhs).toContain("consumer_countermeasure");
    expect(gzh).toContain("human_angle");
    expect(gzh).not.toContain("merchant_calculation");
  });

  it("小红书必填三块、分镜可选", () => {
    const blocks = radarEnrichBlocks("xhs");
    const byId = new Map(blocks.map((b) => [b.id, b]));
    expect(byId.get("summary")?.required).toBe(true);
    expect(byId.get("merchant_calculation")?.required).toBe(true);
    expect(byId.get("visual_comic_angle")?.required).toBe(false);
  });

  it("补背景存进条目，并按配置顺序输出", () => {
    const { db } = makeDb();
    insertRadar(db, { id: "r1", title: "甲", score: 8 });
    db.update(radarItems)
      .set({
        enrichment: JSON.stringify({
          merchant_calculation: { title: "商家的隐蔽算盘", content: "算盘内容" },
          summary: { title: "这条热点在说什么", content: "摘要内容" },
        }),
      })
      .where(eq(radarItems.id, "r1"))
      .run();

    const dto = listRadarItems(db, { accountKey: "xhs" }).items[0]!;
    expect(dto.enrichment.summary?.content).toBe("摘要内容");
    expect(dto.enrichment.merchant_calculation?.content).toBe("算盘内容");
  });

  it("送进选题池时把热点背景写成素材", () => {
    const { db } = makeDb();
    insertRadar(db, { id: "r1", title: "双11价保退差价难", score: 8.6 });
    db.update(radarItems)
      .set({
        enrichment: JSON.stringify({
          summary: { title: "这条热点在说什么", content: "摘要内容" },
          merchant_calculation: { title: "商家的隐蔽算盘", content: "算盘内容" },
        }),
      })
      .where(eq(radarItems.id, "r1"))
      .run();

    const r = sendRadarItemToTopics(db, "r1");
    const mats = db.select().from(materials).all();
    expect(mats).toHaveLength(1);
    expect(mats[0]!.radarItemId).toBe("r1");
    expect(mats[0]!.topicId).toBe(r.topicId);
    expect(mats[0]!.excerpt).toContain("摘要内容");
    expect(mats[0]!.excerpt).toContain("算盘内容");
    // 可信度跟分数挂钩
    expect(mats[0]!.credibility).toBeCloseTo(0.86, 2);
  });

  it("重复送进选题池不会把素材写成两份", () => {
    const { db } = makeDb();
    insertRadar(db, { id: "r1", title: "甲", score: 8 });
    sendRadarItemToTopics(db, "r1");
    sendRadarItemToTopics(db, "r1");
    expect(db.select().from(materials).all()).toHaveLength(1);
  });

  it("抽屉选定方向后立项：真实回填 angle 与初始 brief 草稿，并支持公众号 Pxx", () => {
    const { db } = makeDb();
    const now = new Date().toISOString();
    db.insert(radarItems)
      .values({
        id: "r_gzh",
        accountId: "acct_gzh",
        sourceKind: "zhihu",
        sourceName: "知乎热榜",
        title: "35岁后如何重建家庭现金流安全垫",
        url: "https://www.zhihu.com/question/123",
        rank: 2,
        heat: "1200万",
        score: null,
        fetchedAt: now,
        publishedAt: now,
        status: "new",
      })
      .run();

    const res = launchRadarItem(db, "r_gzh", "gzh", {
      direction: "理性观察",
      angle: "拆解家庭现金流与固定支出结构",
    });
    expect(res.created).toBe(true);
    expect(res.code).toBeNull();
    expect(res.projectId).toBeTruthy();

    const target = db.select().from(topicTargets).all()[0]!;
    expect(target.angle).toBe("【理性观察】拆解家庭现金流与固定支出结构");

    const project = db.select().from(contentProjects).where(eq(contentProjects.id, res.projectId)).get();
    expect(project?.intent).toContain("【理性观察】拆解家庭现金流与固定支出结构");
    const material = db.select().from(contentProjectMaterials).where(eq(contentProjectMaterials.projectId, res.projectId)).get();
    expect(material?.title).toBe("35岁后如何重建家庭现金流安全垫");
    expect(material?.sourceUrl).toBe("https://www.zhihu.com/question/123");
  });
});

function insertRadar(
  db: Db,
  opts: { id: string; title: string; score: number | null },
) {
  const now = new Date().toISOString();
  db.insert(radarItems)
    .values({
      id: opts.id,
      accountId: "acct_xhs",
      sourceKind: "weibo",
      sourceName: "微博热搜",
      title: opts.title,
      url: `https://s.weibo.com/weibo?q=${encodeURIComponent(opts.title)}`,
      rank: 1,
      heat: "100",
      score: opts.score,
      scoreParts: JSON.stringify({ relevance: 8, freshness: 9, extendability: 7 }),
      scoreReason: "测试",
      summary: "测试摘要",
      tags: JSON.stringify(["测试"]),
      angles: JSON.stringify(["从单价切入"]),
      fetchedAt: now,
      publishedAt: now,
      status: "new",
    })
    .run();
}
