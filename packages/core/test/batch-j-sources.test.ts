import { describe, expect, it } from "vitest";
import type { Db } from "@ws/db";
import { accounts, radarItems, radarSources, runMigrations, series } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_RADAR_SOURCES,
  deleteRadarSource,
  ensureRadarSources,
  isBuiltinRadarSourceId,
  listRadarItems,
  listRadarSources,
  radarSourceIntervalMs,
  reorderRadarSources,
  runRadar,
  upsertRadarSource,
} from "../src/radar/index.js";
import { urlIdentityKey } from "../src/radar/dedupe.js";

/** P2 扩源：来源类型覆盖、默认源补齐、数字 id 的 URL 身份。 */

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-src-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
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
  return { db: db as Db, sqlite, dir };
}

describe("P2 扩源", () => {
  it("默认源覆盖核心社媒热搜与 RSS / Tophub 源", () => {
    const kinds = DEFAULT_RADAR_SOURCES.map((s) => s.kind);
    for (const k of [
      "weibo",
      "zhihu",
      "baidu",
      "douyin",
      "toutiao",
      "bilibili",
      "tieba",
      "v2ex",
      "rss",
      "tophub",
      "twitter",
      "smzdm",
      "thepaper",
    ]) {
      expect(kinds).toContain(k);
    }
    // 对标 newsnow 扩源后：13 个原始默认源 + 4 个新增源
    expect(DEFAULT_RADAR_SOURCES.length).toBe(17);
    // 没有重复 id
    expect(new Set(DEFAULT_RADAR_SOURCES.map((s) => s.id)).size).toBe(
      DEFAULT_RADAR_SOURCES.length,
    );
  });

  it("老库只补缺失的源，不覆盖用户改过的配置", () => {
    const { db } = makeDb();
    // 模拟老库：只有微博，且用户改过名字与条数
    db.insert(radarSources)
      .values({
        id: "src_weibo",
        kind: "weibo",
        name: "我的微博源",
        enabled: false,
        fetchLimit: 7,
      })
      .run();

    const list = ensureRadarSources(db);
    expect(list.length).toBe(DEFAULT_RADAR_SOURCES.length);

    const weibo = list.find((s) => s.id === "src_weibo")!;
    expect(weibo.name).toBe("我的微博源");
    expect(weibo.enabled).toBe(false);
    expect(weibo.fetchLimit).toBe(7);

    // 新增的源默认启用
    const tieba = list.find((s) => s.id === "src_tieba")!;
    expect(tieba.enabled).toBe(true);
    expect(tieba.kind).toBe("tieba");
  });

  it("重复调用不产生重复行", () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    ensureRadarSources(db);
    expect(db.select().from(radarSources).all().length).toBe(
      DEFAULT_RADAR_SOURCES.length,
    );
  });

  it("靠 query 区分内容的路径不会被去掉 query", () => {
    // 贴吧热榜：同路径不同 topic_id
    const a = urlIdentityKey(
      "https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=28370139",
    );
    const b = urlIdentityKey(
      "https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=28370112",
    );
    expect(a).not.toBe(b);

    // HN 条目：同路径不同 id
    const h1 = urlIdentityKey("https://news.ycombinator.com/item?id=50603845");
    const h2 = urlIdentityKey("https://news.ycombinator.com/item?id=50602843");
    expect(h1).not.toBe(h2);

    // B站热搜只能指向搜索页
    const s1 = urlIdentityKey("https://search.bilibili.com/all?keyword=A");
    const s2 = urlIdentityKey("https://search.bilibili.com/all?keyword=B");
    expect(s1).not.toBe(s2);
  });

  it("普通文章页仍然去掉跟踪参数", () => {
    const a = urlIdentityKey("https://juejin.cn/post/7709778061000441910?utm=x");
    const b = urlIdentityKey("https://juejin.cn/post/7709778061000441910");
    expect(a).toBe(b);
  });

  it("fetchOneSource 在缺少 URL 或网络异常时优雅降级", async () => {
    const { fetchOneSource } = await import("../src/radar/fetchers.js");
    const r1 = await fetchOneSource({
      kind: "rss",
      name: "测试RSS",
      url: null,
      limit: 10,
    });
    expect(r1.status).toBe("failure");
    expect(r1.error).toContain("缺少 url");

    const r2 = await fetchOneSource({
      kind: "tophub",
      name: "测试Tophub",
      url: null,
      limit: 10,
    });
    expect(r2.status).toBe("failure");
    expect(r2.error).toContain("缺少 url");
  });

  it("fetchOneSource 能够成功抓取并解析 LINUX DO RSS", async () => {
    const { fetchOneSource } = await import("../src/radar/fetchers.js");
    const r = await fetchOneSource({
      kind: "rss",
      name: "LINUX DO 热门话题 (RSS)",
      url: "https://linuxdorss.longpink.com/top.xml",
      limit: 5,
    });
    expect(r.status).toBe("success");
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items[0]!.title).toBeTruthy();
    expect(r.items[0]!.url).toMatch(/^https?:\/\//);
  }, 20000);

  it("支持订阅源排序持久化与老库初始顺序补全", () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    const initial = listRadarSources(db);
    expect(initial.length).toBe(DEFAULT_RADAR_SOURCES.length);
    expect(initial[0]!.id).toBe(DEFAULT_RADAR_SOURCES[0]!.id);

    // 调整顺序：把最后一个移到第一位
    const ids = initial.map((s) => s.id);
    const swapped = [ids[ids.length - 1]!, ...ids.slice(0, -1)];
    const afterReorder = reorderRadarSources(db, swapped);
    expect(afterReorder.map((s) => s.id)).toEqual(swapped);
    expect(afterReorder[0]!.sortOrder).toBe(0);
    expect(afterReorder[1]!.sortOrder).toBe(1);

    // 再次 ensure 与查询，不覆盖用户保存的新顺序
    ensureRadarSources(db);
    const reloaded = listRadarSources(db);
    expect(reloaded.map((s) => s.id)).toEqual(swapped);

    // 新增源默认追加到末尾
    const added = upsertRadarSource(db, {
      kind: "rss",
      name: "新测试RSS",
      url: "https://example.com/feed.xml",
      fetchLimit: 10,
    });
    const withAdded = listRadarSources(db);
    expect(withAdded[withAdded.length - 1]!.id).toBe(added.id);
    expect(added.sortOrder).toBeGreaterThan(afterReorder[afterReorder.length - 1]!.sortOrder);
  });

  it("区分系统内置与自定义源：内置源禁改链接、禁删除，自定义源可改可删", () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    const sources = listRadarSources(db);

    // 内置源被标记
    const builtin = sources.find((s) => s.id === "src_weibo")!;
    expect(builtin.isBuiltin).toBe(true);

    // 带 url 的内置源（RSS / Tophub / Twitter）确实存在，且 url 已锁定
    const builtinRss = sources.find((s) => s.id === "src_rss_huxiu")!;
    expect(builtinRss.isBuiltin).toBe(true);
    expect(builtinRss.url).toBeTruthy();

    // 内置源：传入不同 url 直接拒绝
    expect(() =>
      upsertRadarSource(db, {
        id: "src_rss_huxiu",
        kind: "rss",
        name: builtinRss.name,
        url: "https://attacker.example.com/feed.xml",
      }),
    ).toThrow(/不允许修改 link/);

    // 内置源：传相同 url 或省略 url 时允许改名/调上限
    const renamed = upsertRadarSource(db, {
      id: "src_rss_huxiu",
      kind: "rss",
      name: "虎嗅精选（改名）",
      url: builtinRss.url,
      fetchLimit: 8,
    });
    expect(renamed.name).toBe("虎嗅精选（改名）");
    expect(renamed.url).toBe(builtinRss.url);
    expect(renamed.isBuiltin).toBe(true);

    // 内置源不可删除
    expect(() => deleteRadarSource(db, "src_weibo")).toThrow(/不允许删除/);

    // 自定义源：可创建、可改链接、可删除
    const custom = upsertRadarSource(db, {
      kind: "rss",
      name: "自定义测试源",
      url: "https://example.com/a.xml",
    });
    expect(custom.isBuiltin).toBe(false);
    const updated = upsertRadarSource(db, {
      id: custom.id,
      kind: "rss",
      name: custom.name,
      url: "https://example.com/b.xml",
    });
    expect(updated.url).toBe("https://example.com/b.xml");
    deleteRadarSource(db, custom.id);
    expect(listRadarSources(db).some((s) => s.id === custom.id)).toBe(false);
  });

  it("自定义源 link 校验：RSS 必须是合法 http(s) 链接", () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    expect(() =>
      upsertRadarSource(db, { kind: "rss", name: "坏链接", url: "not-a-url" }),
    ).toThrow(/合法的 RSS 链接/);
    expect(() =>
      upsertRadarSource(db, { kind: "rss", name: "空链接", url: "   " }),
    ).toThrow(/合法的 RSS 链接/);
    expect(() =>
      upsertRadarSource(db, { kind: "tophub", name: "坏节点", url: "存在空格 的节点" }),
    ).toThrow(/Tophub/);
  });
});

describe("对标 newsnow：冷却节流与排名变动", () => {
  it("新增源均为内置源，且带 url 的源是已实测可直连的 RSS", () => {
    for (const id of ["src_smzdm", "src_thepaper", "src_rss_ithome", "src_rss_wallstreetcn"]) {
      const src = DEFAULT_RADAR_SOURCES.find((s) => s.id === id);
      expect(src, `${id} 应存在`).toBeTruthy();
      expect(isBuiltinRadarSourceId(id)).toBe(true);
    }
    const ithome = DEFAULT_RADAR_SOURCES.find((s) => s.id === "src_rss_ithome");
    expect(ithome?.url).toBe("https://www.ithome.com/rss/");
    const wscn = DEFAULT_RADAR_SOURCES.find((s) => s.id === "src_rss_wallstreetcn");
    expect(wscn?.url).toBe("https://dedicated.wallstreetcn.com/rss.xml");
  });

  it("分源冷却间隔：热榜短、社区/托管长，且有合理上下界", () => {
    const weibo = radarSourceIntervalMs("weibo");
    const github = radarSourceIntervalMs("github");
    const apify = radarSourceIntervalMs("twitter");
    expect(weibo).toBeLessThan(github);
    expect(github).toBeLessThan(apify);
    // 所有类型的冷却都必须在 1 分钟到 2 小时之间，避免误配成 0（等于不冷却）
    for (const kind of ["weibo", "zhihu", "rss", "twitter", "reddit", "unknown-kind"]) {
      const ms = radarSourceIntervalMs(kind);
      expect(ms).toBeGreaterThanOrEqual(60_000);
      expect(ms).toBeLessThanOrEqual(2 * 3600_000);
    }
  });

  it("runRadar 尊重冷却：刚成功抓过的源被跳过，强制刷新则照常抓取", async () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    // 让所有源都处于「1 分钟前刚成功抓过」的状态
    const recent = new Date(Date.now() - 60_000).toISOString();
    db.update(radarSources)
      .set({ lastRunAt: recent, lastStatus: "success" })
      .run();

    const runOpts = {
      accountKey: "xhs" as const,
      gateway: { baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "none" } as never,
      route: { timeoutMs: 1000 } as never,
      score: false,
    };

    const cooled = await runRadar(db, { ...runOpts, respectInterval: true });
    // 全部源都在冷却内：一个都不应真的发请求
    expect(cooled.fetched).toBe(0);
    expect(cooled.sources.every((s) => s.status === "skipped")).toBe(true);

    const forced = await runRadar(db, {
      ...runOpts,
      respectInterval: false,
      onlySourceIds: ["src_weibo"],
    });
    // 强制刷新时不出现 skipped 状态（是否成功取决于网络，但一定真的抓了）
    expect(forced.sources.some((s) => s.status === "skipped")).toBe(false);
    expect(forced.sources.length).toBe(1);
  }, 60_000);

  it("listRadarItems 按源保底：源变多后靠后的源不会被 limit 截断", () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    const now = new Date().toISOString();
    // 造 5 个源，每个 10 条：源 A 分数最高，若不按源保底会吃掉全部额度
    const sources = ["源A", "源B", "源C", "源D", "源E"];
    let seq = 0;
    for (const [i, name] of sources.entries()) {
      for (let k = 0; k < 10; k += 1) {
        seq += 1;
        db.insert(radarItems)
          .values({
            id: `ri_${seq}`,
            accountId: "acct_xhs",
            sourceKind: "weibo",
            sourceName: name,
            title: `${name}-${k}`,
            url: `https://example.com/${name}/${k}`,
            score: i === 0 ? 9 : 5,
            fetchedAt: now,
          })
          .run();
      }
    }
    const list = listRadarItems(db, {
      accountKey: "xhs",
      limit: 20,
      includeBelowThreshold: true,
    });
    const names = new Set(list.items.map((it) => it.sourceName));
    // 5 个源必须都出现，不能只有分数最高的「源A」
    expect(names.size).toBe(5);
    expect(list.items.length).toBe(20);
  });

  it("toRadarDto 透出 rankDiff 与 excerpt", () => {
    const { db } = makeDb();
    ensureRadarSources(db);
    db.insert(radarItems)
      .values({
        id: "ri_rank",
        accountId: "acct_xhs",
        sourceKind: "weibo",
        sourceName: "微博热搜",
        title: "某热点",
        url: "https://example.com/hot",
        rank: 3,
        rankDiff: 5,
        excerpt: "微博热度 123456",
        fetchedAt: new Date().toISOString(),
      })
      .run();
    const list = listRadarItems(db, { accountKey: "xhs", limit: 10 });
    const hit = list.items.find((it) => it.id === "ri_rank");
    expect(hit?.rankDiff).toBe(5);
    expect(hit?.excerpt).toBe("微博热度 123456");
  });
});
