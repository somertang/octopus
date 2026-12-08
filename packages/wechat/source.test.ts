import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadRssArticles,
  groupByAccount,
  isAllowedArticlePath,
  resolveArticleFile,
} from "./src/source/articles.js";

const REAL = process.env.WECHAT_MP_TOOLS_DATA_DIR?.trim() ?? "";
const HAS_REAL = Boolean(REAL) && fs.existsSync(path.join(REAL, "rss_articles.json"));

describe.skipIf(!HAS_REAL)("真实数据：读取 wechat-mp-tools 产物", () => {
  it("能读出文章，诊断完整", () => {
    const r = loadRssArticles(REAL);
    expect(r.diagnostics.fileFound).toBe(true);
    // 不写死条数：原项目还在持续抓取，这个文件每天在长。
    // 固定数字会让测试随真实数据变化而失败，那不是回归。
    expect(r.diagnostics.accountCount).toBeGreaterThan(0);
    expect(r.articles.length).toBeGreaterThan(0);
    expect(r.diagnostics.skipped).toBe(0);
    // 结构完整：条数应与诊断一致
    expect(r.diagnostics.articleCount).toBe(r.articles.length);
  });

  it("按发布时间倒序", () => {
    const r = loadRssArticles(REAL);
    for (let i = 1; i < r.articles.length; i++) {
      expect(r.articles[i - 1]!.updateTime).toBeGreaterThanOrEqual(r.articles[i]!.updateTime);
    }
  });

  it("账号聚合的数量与总数一致", () => {
    const r = loadRssArticles(REAL);
    const g = groupByAccount(r.articles);
    expect(g.size).toBe(r.diagnostics.accountCount);
    let sum = 0;
    for (const list of g.values()) sum += list.length;
    expect(sum).toBe(r.articles.length);
  });

  it("localPath 指向的是目录，能解析出 html", () => {
    const r = loadRssArticles(REAL);
    const withPath = r.articles.find((a) => a.localPath);
    expect(withPath).toBeDefined();
    expect(fs.statSync(withPath!.localPath!).isDirectory()).toBe(true);
    const file = resolveArticleFile(withPath!.localPath!);
    expect(file).not.toBeNull();
    expect(file!.endsWith(".html")).toBe(true);
    expect(fs.existsSync(file!)).toBe(true);
  });
});

describe("resolveArticleFile", () => {
  it("目录里优先返回同名 html", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-res-"));
    fs.mkdirSync(path.join(dir, "文章标题"));
    fs.writeFileSync(path.join(dir, "文章标题", "other.html"), "<p>x</p>");
    fs.writeFileSync(path.join(dir, "文章标题", "文章标题.html"), "<p>yes</p>");
    const r = resolveArticleFile(path.join(dir, "文章标题"));
    expect(path.basename(r!)).toBe("文章标题.html");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("没有同名时返回第一个 html", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-res-"));
    fs.mkdirSync(path.join(dir, "d"));
    fs.writeFileSync(path.join(dir, "d", "a.html"), "1");
    fs.writeFileSync(path.join(dir, "d", "b.html"), "2");
    expect(path.basename(resolveArticleFile(path.join(dir, "d"))!)).toBe("a.html");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("目录里没有 html 时返回 null", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-res-"));
    fs.mkdirSync(path.join(dir, "d"));
    fs.writeFileSync(path.join(dir, "d", "x.txt"), "1");
    expect(resolveArticleFile(path.join(dir, "d"))).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("文件直接返回自身", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-res-"));
    const f = path.join(dir, "a.html");
    fs.writeFileSync(f, "x");
    expect(resolveArticleFile(f)).toBe(f);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("路径安全边界", () => {
  it.skipIf(!HAS_REAL)("允许 articles_full 下的真实文章目录", () => {
    const r = loadRssArticles(REAL);
    const withPath = r.articles.find((a) => a.localPath);
    expect(isAllowedArticlePath(REAL, withPath!.localPath!)).toBe(true);
  });

  it.skipIf(!HAS_REAL)("拒绝 data 根下的凭据文件", () => {
    expect(isAllowedArticlePath(REAL, path.join(REAL, "accounts.json"))).toBe(false);
    expect(isAllowedArticlePath(REAL, path.join(REAL, "rss_articles.json"))).toBe(false);
    expect(isAllowedArticlePath(REAL, path.join(REAL, "app_settings.json"))).toBe(false);
  });

  it("拒绝穿越与外部路径", () => {
    const root = "/tmp/fake-data";
    expect(isAllowedArticlePath(root, "/etc/passwd")).toBe(false);
    expect(isAllowedArticlePath(root, "/tmp/fake-data/articles_full/../../../etc/passwd")).toBe(false);
  });

  it("拒绝不在白名单的扩展名（非目录）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-safe-"));
    fs.mkdirSync(path.join(dir, "articles_full"));
    fs.writeFileSync(path.join(dir, "articles_full", "a.sh"), "x");
    expect(isAllowedArticlePath(dir, path.join(dir, "articles_full", "a.sh"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("拒绝指向目录外的文件与目录软链接", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-safe-link-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ws-outside-"));
    fs.mkdirSync(path.join(dir, "articles_full"));
    const secret = path.join(outside, "secret.html");
    fs.writeFileSync(secret, "secret");
    fs.symlinkSync(secret, path.join(dir, "articles_full", "leak.html"));
    fs.symlinkSync(outside, path.join(dir, "articles_full", "leak-dir"));
    expect(isAllowedArticlePath(dir, path.join(dir, "articles_full", "leak.html"))).toBe(false);
    expect(isAllowedArticlePath(dir, path.join(dir, "articles_full", "leak-dir"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("允许 articles_full 内的正常软链接", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-safe-inner-"));
    fs.mkdirSync(path.join(dir, "articles_full"));
    const file = path.join(dir, "articles_full", "real.html");
    fs.writeFileSync(file, "ok");
    fs.symlinkSync(file, path.join(dir, "articles_full", "alias.html"));
    expect(isAllowedArticlePath(dir, path.join(dir, "articles_full", "alias.html"))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("结构漂移容错", () => {
  it("文件不存在 → 空结果不抛错", () => {
    const r = loadRssArticles("/tmp/no-such-dir-xyz");
    expect(r.articles).toEqual([]);
    expect(r.diagnostics.fileFound).toBe(false);
  });

  it("JSON 损坏 → 空结果 + 原因", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-bad-"));
    fs.writeFileSync(path.join(dir, "rss_articles.json"), "{bad");
    const r = loadRssArticles(dir);
    expect(r.articles).toEqual([]);
    expect(r.diagnostics.issues[0]).toContain("解析失败");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("顶层是数组 → 拒绝并说明", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-bad-"));
    fs.writeFileSync(path.join(dir, "rss_articles.json"), "[]");
    const r = loadRssArticles(dir);
    expect(r.articles).toEqual([]);
    expect(r.diagnostics.issues[0]).toContain("顶层结构异常");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("单条脏数据跳过，其余保留", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-bad-"));
    fs.writeFileSync(
      path.join(dir, "rss_articles.json"),
      JSON.stringify({
        好号: [{ title: "A", link: "l1", update_time: 100 }, "坏", { x: 1 }, { title: "B", link: "l2", update_time: 200 }],
        坏号: "不是数组",
      }),
    );
    const r = loadRssArticles(dir);
    expect(r.articles).toHaveLength(2);
    expect(r.diagnostics.skipped).toBe(3);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("update_time 是字符串也能转换", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-bad-"));
    fs.writeFileSync(
      path.join(dir, "rss_articles.json"),
      JSON.stringify({ 号: [{ title: "T", link: "l", update_time: "1700000000" }] }),
    );
    expect(loadRssArticles(dir).articles[0]!.updateTime).toBe(1700000000);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
