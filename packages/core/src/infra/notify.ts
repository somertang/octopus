import { settings, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import { stateEventBus } from "./state-events.js";

export type NotificationChannel = "wecom" | "feishu";

export type NotificationConfig = {
  enabled: boolean;
  wecomWebhook: string;
  feishuWebhook: string;
  events: {
    awaitingConfirm: boolean;
    published: boolean;
    error: boolean;
    digest: boolean;
  };
  lastTest?: {
    channel: NotificationChannel;
    ok: boolean;
    message: string;
    ts: string;
  } | null;
};

export const DEFAULT_NOTIFICATION_CONFIG: NotificationConfig = {
  enabled: false,
  wecomWebhook: "",
  feishuWebhook: "",
  events: {
    awaitingConfirm: true,
    published: true,
    error: true,
    digest: true,
  },
  lastTest: null,
};

const CONFIG_KEY = "notifications.config";

const FEISHU_COLORS: Array<[RegExp, string]> = [
  [/^(✅|🎉)/u, "green"],
  [/^(👉|⏰)/u, "orange"],
  [/^❌/u, "red"],
  [/^⚠️/u, "yellow"],
  [/^🚀/u, "blue"],
  [/^(📋|🔗)/u, "wathet"],
  [/^🩺/u, "turquoise"],
  [/^(📊|📈|🗓)/u, "purple"],
  [/^🌐/u, "indigo"],
];

export function pickFeishuColor(firstLine: string): string {
  for (const [re, color] of FEISHU_COLORS) {
    if (re.test(firstLine.trim())) return color;
  }
  return "blue";
}

export function buildFeishuCardPayload(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const title = (lines[0] ?? "Octopus 通知").trim() || "Octopus 通知";
  const body = lines.slice(1).join("\n").trim() || title;
  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: "plain_text", content: title.slice(0, 120) },
        template: pickFeishuColor(title),
      },
      elements: [
        {
          tag: "markdown",
          content: body.slice(0, 4000),
        },
      ],
    },
  };
}

export function buildWecomMarkdownPayload(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const title = (lines[0] ?? "Octopus 通知").trim() || "Octopus 通知";
  const color = /^(❌|⚠️)/u.test(title)
    ? "warning"
    : /^(✅|🎉)/u.test(title)
      ? "info"
      : "comment";
  const rest = lines.slice(1).join("\n").trim();
  const content = rest
    ? `**${title}**\n<font color="${color}">${rest}</font>`
    : `**${title}**`;
  return {
    msg_type: "markdown",
    markdown: {
      content: content.slice(0, 4000),
    },
  };
}

export function readNotificationConfig(db: Db): NotificationConfig {
  const raw = db
    .select()
    .from(settings)
    .where(eq(settings.key, CONFIG_KEY))
    .get()?.value;
  if (!raw) return { ...DEFAULT_NOTIFICATION_CONFIG, events: { ...DEFAULT_NOTIFICATION_CONFIG.events } };
  try {
    const parsed = JSON.parse(raw) as Partial<NotificationConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      wecomWebhook: typeof parsed.wecomWebhook === "string" ? parsed.wecomWebhook.trim() : "",
      feishuWebhook: typeof parsed.feishuWebhook === "string" ? parsed.feishuWebhook.trim() : "",
      events: {
        ...DEFAULT_NOTIFICATION_CONFIG.events,
        ...(parsed.events ?? {}),
      },
      lastTest: parsed.lastTest ?? null,
    };
  } catch {
    return { ...DEFAULT_NOTIFICATION_CONFIG, events: { ...DEFAULT_NOTIFICATION_CONFIG.events } };
  }
}

export function writeNotificationConfig(
  db: Db,
  patch: Partial<Omit<NotificationConfig, "events">> & {
    events?: Partial<NotificationConfig["events"]>;
  },
): NotificationConfig {
  const cur = readNotificationConfig(db);
  const next: NotificationConfig = {
    enabled: patch.enabled ?? cur.enabled,
    wecomWebhook:
      patch.wecomWebhook !== undefined ? patch.wecomWebhook.trim() : cur.wecomWebhook,
    feishuWebhook:
      patch.feishuWebhook !== undefined ? patch.feishuWebhook.trim() : cur.feishuWebhook,
    events: {
      ...cur.events,
      ...(patch.events ?? {}),
    },
    lastTest: patch.lastTest !== undefined ? patch.lastTest : cur.lastTest,
  };
  db.insert(settings)
    .values({ key: CONFIG_KEY, value: JSON.stringify(next) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(next), updatedAt: new Date().toISOString() },
    })
    .run();
  return next;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ChannelSendResult = {
  channel: NotificationChannel;
  ok: boolean;
  fallbackText?: boolean;
  error?: string;
};

async function postJson(
  url: string,
  payload: unknown,
  fetchImpl: FetchLike,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = (await res.json()) as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  return { status: res.status, json: parsed };
}

export async function sendFeishuMessage(
  webhook: string,
  text: string,
  fetchImpl: FetchLike = fetch,
): Promise<ChannelSendResult> {
  if (!webhook.trim()) {
    return { channel: "feishu", ok: false, error: "未配置飞书 Webhook" };
  }
  try {
    const first = await postJson(webhook, buildFeishuCardPayload(text), fetchImpl);
    const code = first.json?.code ?? first.json?.StatusCode;
    if (first.status >= 200 && first.status < 300 && (code === 0 || code === undefined)) {
      return { channel: "feishu", ok: true };
    }
    // 卡片被拒时自动降级纯文本（复刻麦田 feishu.mjs）
    const fb = await postJson(
      webhook,
      { msg_type: "text", content: { text } },
      fetchImpl,
    );
    const fbCode = fb.json?.code ?? fb.json?.StatusCode;
    if (fb.status >= 200 && fb.status < 300 && (fbCode === 0 || fbCode === undefined)) {
      return { channel: "feishu", ok: true, fallbackText: true };
    }
    const errMsg = String(fb.json?.msg ?? first.json?.msg ?? `HTTP ${fb.status}`);
    return { channel: "feishu", ok: false, fallbackText: true, error: errMsg.slice(0, 200) };
  } catch (err) {
    return {
      channel: "feishu",
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendWecomMessage(
  webhook: string,
  text: string,
  fetchImpl: FetchLike = fetch,
): Promise<ChannelSendResult> {
  if (!webhook.trim()) {
    return { channel: "wecom", ok: false, error: "未配置企业微信 Webhook" };
  }
  try {
    const first = await postJson(webhook, buildWecomMarkdownPayload(text), fetchImpl);
    const code = first.json?.errcode;
    if (first.status >= 200 && first.status < 300 && (code === 0 || code === undefined)) {
      return { channel: "wecom", ok: true };
    }
    // Markdown 失败自动降级纯文本
    const fb = await postJson(
      webhook,
      { msg_type: "text", text: { content: text } },
      fetchImpl,
    );
    const fbCode = fb.json?.errcode;
    if (fb.status >= 200 && fb.status < 300 && (fbCode === 0 || fbCode === undefined)) {
      return { channel: "wecom", ok: true, fallbackText: true };
    }
    const errMsg = String(fb.json?.errmsg ?? first.json?.errmsg ?? `HTTP ${fb.status}`);
    return { channel: "wecom", ok: false, fallbackText: true, error: errMsg.slice(0, 200) };
  } catch (err) {
    return {
      channel: "wecom",
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const dedupCache = new Map<string, string>();

/**
 * 向所有已启用的通道推送消息；支持按天 dedupKey 防刷屏。
 */
export async function dispatchNotification(
  db: Db,
  text: string,
  opts: {
    eventKind?: keyof NotificationConfig["events"];
    dedupKey?: string;
    force?: boolean;
    fetchImpl?: FetchLike;
  } = {},
): Promise<{ skipped?: string; results: ChannelSendResult[] }> {
  const cfg = readNotificationConfig(db);
  if (!opts.force && !cfg.enabled) {
    return { skipped: "通知开关未启用", results: [] };
  }
  if (!opts.force && opts.eventKind && !cfg.events[opts.eventKind]) {
    return { skipped: `事件 ${opts.eventKind} 未开启`, results: [] };
  }
  if (opts.dedupKey) {
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    if (dedupCache.get(opts.dedupKey) === today) {
      return { skipped: "今日已推送同类通知", results: [] };
    }
    dedupCache.set(opts.dedupKey, today);
  }

  const tasks: Array<Promise<ChannelSendResult>> = [];
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (cfg.wecomWebhook) {
    tasks.push(sendWecomMessage(cfg.wecomWebhook, text, fetchImpl));
  }
  if (cfg.feishuWebhook) {
    tasks.push(sendFeishuMessage(cfg.feishuWebhook, text, fetchImpl));
  }
  if (tasks.length === 0) {
    return { skipped: "尚未配置任何 Webhook", results: [] };
  }
  const results = await Promise.all(tasks);
  return { results };
}

export async function testNotificationChannel(
  db: Db,
  channel: NotificationChannel,
  overrideWebhook?: string,
  fetchImpl: FetchLike = fetch,
): Promise<ChannelSendResult> {
  const cfg = readNotificationConfig(db);
  const webhook =
    overrideWebhook !== undefined
      ? overrideWebhook.trim()
      : channel === "wecom"
        ? cfg.wecomWebhook
        : cfg.feishuWebhook;
  const text = `✅ Octopus 工作台 · 通知通道测试\n渠道：${channel === "wecom" ? "企业微信" : "飞书"}\n时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`;
  const result =
    channel === "wecom"
      ? await sendWecomMessage(webhook, text, fetchImpl)
      : await sendFeishuMessage(webhook, text, fetchImpl);

  writeNotificationConfig(db, {
    lastTest: {
      channel,
      ok: result.ok,
      message: result.ok
        ? result.fallbackText
          ? "发送成功（已降级纯文本）"
          : "发送成功"
        : result.error ?? "发送失败",
      ts: new Date().toISOString(),
    },
  });
  return result;
}

export function clearNotificationDedupCache() {
  dedupCache.clear();
}

let busAttached = false;

/**
 * 将通知中心接入 stateEventBus：当期次进入「待确认」或「已发布」时自动推送。
 */
export function attachNotificationBus(db: Db) {
  if (busAttached) return;
  busAttached = true;
  stateEventBus.on(
    "content:transition",
    (payload: {
      code: string;
      title: string;
      event: { eventType: string; toStage: string; toStatus: string; reason?: string | null };
    }) => {
      const { code, title, event } = payload;
      if (event.toStatus === "ready" || event.eventType === "ready") {
        const msg = `👉 等待确认｜${code} ${title}\n阶段：${event.toStage}\n${event.reason ? `说明：${event.reason}` : "请打开工作台确认后推进下一阶段。"}`;
        void dispatchNotification(db, msg, { eventKind: "awaitingConfirm" });
      } else if (event.eventType === "publish" || event.toStatus === "published") {
        const msg = `🎉 已发布｜${code} ${title}\n${event.reason ? `详情：${event.reason}` : "已标记发布完成，可在数据与复盘页持续追踪 T+1/T+3/T+7 表现。"}`;
        void dispatchNotification(db, msg, { eventKind: "published" });
      }
    },
  );
}
