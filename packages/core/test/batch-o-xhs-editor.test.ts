import { describe, expect, it } from "vitest";
import {
  getPlatformSpec,
  XHS_SENSITIVE_WORDS,
  countBodyFor,
  countTitleFor,
  countXhsBody,
  countXhsTitle,
  createSensitiveProvider,
  detectSensitive,
  segmentSensitive,
  NOTE_TEMPLATES,
  NOTE_TEMPLATE_CATEGORIES,
  TITLE_INSPIRATION_GROUPS,
  TYPOGRAPHY_THEMES,
  EMOJI_GROUPS,
  DEFAULT_TOPIC_GROUPS,
  COPY_LIBRARY_GROUPS,
  DECORATION_GROUPS,
  normalizeForCopy,
} from "@ws/shared";

describe("小红书编辑器字数口径（按平台上限）", () => {
  it("标题上限 20、正文上限 1000（小红书 spec）", () => {
    expect(getPlatformSpec("xhs").textLimits.title).toBe(20);
    expect(getPlatformSpec("xhs").textLimits.body).toBe(1000);
  });

  it("按平台区分上限：公众号标题 64、正文 20000", () => {
    const wx = getPlatformSpec("wechat_mp").textLimits;
    const xhs = getPlatformSpec("xhs").textLimits;
    expect(countTitleFor("标".repeat(64), wx.title).over).toBe(false);
    expect(countTitleFor("标".repeat(65), wx.title).over).toBe(true);
    expect(countBodyFor("正".repeat(20000), wx.body).over).toBe(false);
    expect(countBodyFor("正".repeat(20001), wx.body).over).toBe(true);
    expect(countTitleFor("标".repeat(21), xhs.title).over).toBe(true);
  });

  it("字数按字符串 length 计（含换行与标点）", () => {
    const c = countXhsBody("实测违禁词检测标题");
    expect(c.used).toBe(9);
    expect(c.limit).toBe(1000);
    expect(c.over).toBe(false);
  });

  it("超限判定与剩余字数", () => {
    const c = countXhsBody("x".repeat(1001));
    expect(c.used).toBe(1001);
    expect(c.over).toBe(true);
    expect(c.remaining).toBe(0);
    const t = countXhsTitle("x".repeat(20));
    expect(t.over).toBe(false);
  });

  it("空内容不报错", () => {
    expect(countXhsTitle("").used).toBe(0);
    expect(countXhsBody(null).used).toBe(0);
  });
});

describe("敏感词检测引擎", () => {
  it("复现 Reditor 实测案例：命中字符数 = 各命中词长度之和", () => {
    // Reditor 实测：正文「我们保证全网最低价，效果最好，永久有效，速来抢购！」
    // 界面显示命中 13 / 总 54，命中词为 保证/全网最低价/最好/永久/抢购
    // 本实现词库把「效果最好」作为整体词条（更精确），故命中 15 而非 13；
    // 「加微信」属站外导流，Reditor 通用词库未收录，本实现收录。
    const text = "这是实测用的正文内容\n\n我们保证全网最低价，效果最好，永久有效，速来抢购！\n\n加微信 xxx888 领取内部优惠";
    const r = detectSensitive(text, ["general"], XHS_SENSITIVE_WORDS);
    const words = r.hits.map((h) => h.word);
    expect(words).toContain("保证");
    expect(words).toContain("全网最低价");
    expect(words).toContain("效果最好");
    expect(words).toContain("永久");
    expect(words).toContain("速来抢购");
    expect(words).toContain("加微信");
    // 2 + 5 + 4 + 2 + 4 + 3 = 20
    expect(r.hitChars).toBe(20);
    expect(r.totalChars).toBe(text.length);
    // 命中字数恒等于各命中词长度之和
    expect(r.hitChars).toBe(r.hits.reduce((s, h) => s + (h.end - h.start), 0));
  });

  it("最长优先：「全网最低价」不会被拆成「最低价」", () => {
    const r = detectSensitive("全网最低价", ["general"], XHS_SENSITIVE_WORDS);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]!.word).toBe("全网最低价");
  });

  it("命中区间互不重叠且按顺序", () => {
    const r = detectSensitive("永久保证最好", ["general"], XHS_SENSITIVE_WORDS);
    expect(r.hits.map((h) => h.word)).toEqual(["永久", "保证", "最好"]);
    for (let i = 1; i < r.hits.length; i++) {
      expect(r.hits[i]!.start).toBeGreaterThanOrEqual(r.hits[i - 1]!.end);
    }
  });

  it("分类隔离：只勾选 general 时不命中美妆词", () => {
    const r = detectSensitive("美白效果很好", ["general"], XHS_SENSITIVE_WORDS);
    expect(r.hits.some((h) => h.word === "美白")).toBe(false);
    const r2 = detectSensitive("美白效果很好", ["general", "beauty"], XHS_SENSITIVE_WORDS);
    expect(r2.hits.some((h) => h.word === "美白")).toBe(true);
  });

  it("未命中时 hits 为空、ratio 为 0", () => {
    const r = detectSensitive("今天分享一个普通好物", ["general"], XHS_SENSITIVE_WORDS);
    expect(r.hits).toHaveLength(0);
    expect(r.hitChars).toBe(0);
    expect(r.ratio).toBe(0);
  });

  it("命中词大小写不敏感（英文）", () => {
    const r = detectSensitive("加VX找我", ["general"], XHS_SENSITIVE_WORDS);
    expect(r.hits.some((h) => h.word.toLowerCase() === "vx")).toBe(true);
  });

  it("segmentSensitive 切出的片段可还原原文", () => {
    const text = "我们保证全网最低价，效果最好";
    const segs = segmentSensitive(text, ["general"], XHS_SENSITIVE_WORDS);
    expect(segs.map((s) => s.text).join("")).toBe(text);
    expect(segs.filter((s) => s.hit).map((s) => s.word)).toEqual([
      "保证",
      "全网最低价",
      "效果最好",
    ]);
  });

  it("空文本切分返回空数组", () => {
    expect(segmentSensitive("", ["general"], XHS_SENSITIVE_WORDS)).toEqual([]);
  });
});

describe("敏感词检测服务适配层", () => {
  it("无外部配置时直接走本地检测", async () => {
    const p = createSensitiveProvider(XHS_SENSITIVE_WORDS);
    expect(p.id).toBe("local");
    const r = await p.detect("永久有效", ["general"]);
    expect(r.hits.some((h) => h.word === "永久")).toBe(true);
  });

  it("外部服务失败时静默降级为本地检测", async () => {
    const p = createSensitiveProvider(XHS_SENSITIVE_WORDS, {
      endpoint: "http://127.0.0.1:1/never",
      timeoutMs: 300,
    });
    expect(p.id).toBe("external+local");
    const r = await p.detect("永久有效", ["general"]);
    expect(r.hits.some((h) => h.word === "永久")).toBe(true);
  });

  it("外部服务返回结果时优先采用外部命中", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ hits: [{ word: "外部命中", category: "general", start: 0, end: 4 }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    try {
      const p = createSensitiveProvider(XHS_SENSITIVE_WORDS, {
        endpoint: "https://example.invalid/detect",
      });
      const r = await p.detect("外部命中测试文本", ["general"]);
      expect(r.hits).toHaveLength(1);
      expect(r.hits[0]!.word).toBe("外部命中");
      expect(r.hitChars).toBe(4);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("一键复制保空行", () => {
  it("保留正文内部的空行（含连续空行），只去掉首尾多余空行", () => {
    const src = "第一段内容\n\n第二段内容\n\n\n第三段内容\n";
    const out = normalizeForCopy(src);
    // 内部两个 \n\n 与一个 \n\n\n 全部保留
    expect(out).toBe("第一段内容\n\n第二段内容\n\n\n第三段内容");
    expect(out.split("\n\n\n").length).toBe(2);
  });

  it("统一 Windows 换行符", () => {
    expect(normalizeForCopy("a\r\n\r\nb")).toBe("a\n\nb");
  });

  it("去掉开头与结尾的空行", () => {
    expect(normalizeForCopy("\n\n正文\n\n")).toBe("正文");
  });

  it("空内容不报错", () => {
    expect(normalizeForCopy("")).toBe("");
    expect(normalizeForCopy("\n\n\n")).toBe("");
  });

  it("不会把作者有意的多空行压成两个", () => {
    const src = "一\n\n\n\n二";
    expect(normalizeForCopy(src)).toBe("一\n\n\n\n二");
  });
});

describe("小红书内容库数据完整性", () => {
  it("标题灵感含分组与 xx 句式模板", () => {
    expect(TITLE_INSPIRATION_GROUPS.length).toBeGreaterThanOrEqual(6);
    const viral = TITLE_INSPIRATION_GROUPS.find((g) => g.id === "viral")!;
    expect(viral.patterns.length).toBeGreaterThan(10);
    expect(viral.patterns.some((p) => p.text.includes("xx"))).toBe(true);
  });

  it("排版主题每套都装配 6 类符号", () => {
    expect(TYPOGRAPHY_THEMES.length).toBeGreaterThanOrEqual(6);
    for (const t of TYPOGRAPHY_THEMES) {
      expect(Object.keys(t.symbols).sort()).toEqual(
        ["divider", "heading", "ordered", "task", "unordered"].sort(),
      );
      for (const v of Object.values(t.symbols)) {
        expect(v.length).toBeGreaterThan(0);
      }
    }
  });

  it("表情分组 id 唯一且有表情", () => {
    const ids = EMOJI_GROUPS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const g of EMOJI_GROUPS) {
      expect(g.emojis.length).toBeGreaterThan(0);
    }
  });

  it("笔记模板的分类 id 都能在分类表里找到", () => {
    const catIds = new Set(NOTE_TEMPLATE_CATEGORIES.map((c) => c.id));
    for (const t of NOTE_TEMPLATES) {
      expect(catIds.has(t.category)).toBe(true);
      expect(t.body.length).toBeGreaterThan(10);
    }
  });

  it("话题分组 / 文案库 / 装饰分组均非空", () => {
    expect(DEFAULT_TOPIC_GROUPS.length).toBeGreaterThan(3);
    expect(COPY_LIBRARY_GROUPS.length).toBeGreaterThanOrEqual(3);
    expect(DECORATION_GROUPS.length).toBeGreaterThanOrEqual(5);
    for (const g of DEFAULT_TOPIC_GROUPS) {
      expect(g.topics.length).toBeGreaterThan(0);
    }
    for (const g of COPY_LIBRARY_GROUPS) {
      expect(g.items.length).toBeGreaterThan(0);
    }
    for (const g of DECORATION_GROUPS) {
      expect(g.items.length).toBeGreaterThan(0);
    }
  });
});
