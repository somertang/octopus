import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "@ws/db";
import {
  buildFeishuCardPayload,
  buildWecomMarkdownPayload,
  clearNotificationDedupCache,
  dispatchNotification,
  pickFeishuColor,
  readNotificationConfig,
  sendFeishuMessage,
  sendWecomMessage,
  testNotificationChannel,
  writeNotificationConfig,
} from "../src/infra/notify.js";

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-notify-test-"));
  return runMigrations(path.join(dir, "app.db"));
}

describe("M2 企业微信 + 飞书双支持 Webhook 通知中心", () => {
  beforeEach(() => {
    clearNotificationDedupCache();
  });

  it("飞书卡片根据首行 Emoji 正确选色并构造 interactive payload", () => {
    expect(pickFeishuColor("✅ 发布完成")).toBe("green");
    expect(pickFeishuColor("👉 等待确认")).toBe("orange");
    expect(pickFeishuColor("❌ 采集异常")).toBe("red");
    expect(pickFeishuColor("📈 第 3 期复盘")).toBe("purple");

    const card = buildFeishuCardPayload("📈 第 3 期复盘\n播放 12,000\n互动率 6.2%");
    expect(card.msg_type).toBe("interactive");
    expect(card.card.header.template).toBe("purple");
    expect(card.card.header.title.content).toBe("📈 第 3 期复盘");
    expect(card.card.elements[0]?.content).toContain("播放 12,000");
  });

  it("飞书卡片被拒时自动降级为纯文本发送", async () => {
    const calls: Array<{ body: Record<string, unknown> }> = [];
    const mockFetch = async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ body });
      if (calls.length === 1) {
        return new Response(JSON.stringify({ code: 9999, msg: "card rejected" }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 0, msg: "ok" }), { status: 200 });
    };

    const res = await sendFeishuMessage("https://feishu.test/hook", "⚠️ 测试降级\n详情", mockFetch);
    expect(res.ok).toBe(true);
    expect(res.fallbackText).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.msg_type).toBe("interactive");
    expect(calls[1]?.body.msg_type).toBe("text");
  });

  it("企业微信 Markdown 组装及失败降级纯文本", async () => {
    const md = buildWecomMarkdownPayload("❌ 抓取异常\n小红书登录态过期");
    expect(md.msg_type).toBe("markdown");
    expect(md.markdown.content).toContain('color="warning"');

    let step = 0;
    const mockFetch = async (_url: string, init: RequestInit) => {
      step++;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (step === 1) {
        expect(body.msg_type).toBe("markdown");
        return new Response(JSON.stringify({ errcode: 40008, errmsg: "bad md" }), { status: 200 });
      }
      expect(body.msg_type).toBe("text");
      return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
    };

    const res = await sendWecomMessage("https://wecom.test/hook", "❌ 异常\n测试", mockFetch);
    expect(res.ok).toBe(true);
    expect(res.fallbackText).toBe(true);
  });

  it("支持双通道并行推送、按天去重防刷屏与测试状态持久化", async () => {
    const { db, sqlite } = setupDb();
    try {
      writeNotificationConfig(db, {
        enabled: true,
        wecomWebhook: "https://wecom.test/hook",
        feishuWebhook: "https://feishu.test/hook",
      });

      const urls: string[] = [];
      const mockFetch = async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify({ code: 0, errcode: 0 }), { status: 200 });
      };

      const r1 = await dispatchNotification(db, "🗓 周报\n本周新增 5000", {
        eventKind: "digest",
        dedupKey: "weekly:2026-11-23",
        fetchImpl: mockFetch,
      });
      expect(r1.results).toHaveLength(2);
      expect(r1.results.every((r) => r.ok)).toBe(true);
      expect(urls).toHaveLength(2);

      // 相同 dedupKey 当日第二次被拦截防刷屏
      const r2 = await dispatchNotification(db, "🗓 周报\n重复", {
        eventKind: "digest",
        dedupKey: "weekly:2026-11-23",
        fetchImpl: mockFetch,
      });
      expect(r2.skipped).toContain("今日已推送");
      expect(urls).toHaveLength(2);

      // 测试发送写入 lastTest
      const tRes = await testNotificationChannel(db, "wecom", undefined, mockFetch);
      expect(tRes.ok).toBe(true);
      const saved = readNotificationConfig(db);
      expect(saved.lastTest?.channel).toBe("wecom");
      expect(saved.lastTest?.ok).toBe(true);
    } finally {
      sqlite.close();
    }
  });
});
