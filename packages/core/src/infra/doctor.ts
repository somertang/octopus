import fs from "node:fs";
import {
  accounts,
  catalogModels,
  contentProjects,
  contentWorks,
  workMetricDaily,
  jobs,
  modelCategoryDefaults,
  modelGateways,
  settings,
  type Db,
} from "@ws/db";
import { eq } from "drizzle-orm";
import { readNotificationConfig } from "./notify.js";

export type ScheduleRule =
  | { mode: "interval"; minutes: number }
  | { mode: "daily"; times: string[] };

export type SystemSchedulesConfig = {
  enabled: boolean;
  radar: ScheduleRule;
  metricsCollect: ScheduleRule;
  weeklyDigest: {
    enabled: boolean;
    /** 0=周日, 1=周一 ... 6=周六 */
    weekday: number;
    time: string;
  };
  updatedAt?: string;
};

export const DEFAULT_SYSTEM_SCHEDULES: SystemSchedulesConfig = {
  enabled: false,
  radar: { mode: "daily", times: ["09:00"] },
  metricsCollect: { mode: "interval", minutes: 360 },
  weeklyDigest: { enabled: true, weekday: 1, time: "09:30" },
};

const SCHEDULES_KEY = "system.schedules";
const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function normalizeScheduleRule(rule: unknown): ScheduleRule {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
    throw new Error("调度规则格式无效");
  }
  const r = rule as Record<string, unknown>;
  if (r.mode === "interval") {
    const minutes = Number(r.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      throw new Error("间隔分钟数必须是 1–1440 之间的整数");
    }
    return { mode: "interval", minutes };
  }
  if (r.mode === "daily") {
    if (!Array.isArray(r.times) || r.times.length === 0 || r.times.length > 24) {
      throw new Error("每日定时至少需要 1 个有效时刻（HH:MM），最多 24 个");
    }
    const clean = r.times.map((t) => String(t).trim());
    if (!clean.every((t) => HHMM_RE.test(t))) {
      throw new Error("每日定时时刻格式必须为 24 小时制 HH:MM（如 09:00）");
    }
    if (new Set(clean).size !== clean.length) {
      throw new Error("每日定时时刻不能重复");
    }
    return { mode: "daily", times: [...clean].sort() };
  }
  throw new Error("调度模式只支持 interval（间隔分钟）或 daily（每日定时）");
}

export function normalizeSystemSchedules(input: unknown): SystemSchedulesConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return structuredClone(DEFAULT_SYSTEM_SCHEDULES);
  }
  const obj = input as Record<string, unknown>;
  const weeklyRaw = (obj.weeklyDigest ?? {}) as Record<string, unknown>;
  const weekday = Number(weeklyRaw.weekday ?? 1);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    throw new Error("周报星期必须在 0–6 之间（0=周日，1=周一）");
  }
  const time = String(weeklyRaw.time ?? "09:30").trim();
  if (!HHMM_RE.test(time)) {
    throw new Error("周报推送时刻格式必须为 HH:MM");
  }
  return {
    enabled: Boolean(obj.enabled),
    radar: obj.radar ? normalizeScheduleRule(obj.radar) : DEFAULT_SYSTEM_SCHEDULES.radar,
    metricsCollect: obj.metricsCollect
      ? normalizeScheduleRule(obj.metricsCollect)
      : DEFAULT_SYSTEM_SCHEDULES.metricsCollect,
    weeklyDigest: {
      enabled: weeklyRaw.enabled !== false,
      weekday,
      time,
    },
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : undefined,
  };
}

export function readSystemSchedules(db: Db): SystemSchedulesConfig {
  const raw = db.select().from(settings).where(eq(settings.key, SCHEDULES_KEY)).get()?.value;
  if (!raw) return structuredClone(DEFAULT_SYSTEM_SCHEDULES);
  try {
    return normalizeSystemSchedules(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_SYSTEM_SCHEDULES);
  }
}

export function writeSystemSchedules(
  db: Db,
  input: Omit<SystemSchedulesConfig, "updatedAt">,
  opts?: { expectedUpdatedAt?: string | null; beforeCommit?: () => void },
): SystemSchedulesConfig {
  const current = readSystemSchedules(db);
  if (
    opts?.expectedUpdatedAt !== undefined &&
    opts.expectedUpdatedAt !== null &&
    current.updatedAt &&
    current.updatedAt !== opts.expectedUpdatedAt
  ) {
    throw Object.assign(new Error("调度配置已被其他页面修改，请刷新后重试"), { status: 409 });
  }
  const normalized = normalizeSystemSchedules({
    ...input,
    updatedAt: new Date().toISOString(),
  });
  const save = () => db.insert(settings)
    .values({ key: SCHEDULES_KEY, value: JSON.stringify(normalized) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(normalized), updatedAt: new Date().toISOString() },
    })
    .run();
  if (opts?.beforeCommit) {
    db.transaction((tx) => {
      opts.beforeCommit!();
      save();
    });
  } else {
    save();
  }
  return normalized;
}

export type DoctorStatus = "ok" | "warn" | "error";

export type DoctorCheckItem = {
  id: string;
  name: string;
  status: DoctorStatus;
  detail: string;
  suggestion?: string;
};

export type SystemDoctorReport = {
  checkedAt: string;
  overall: DoctorStatus;
  items: DoctorCheckItem[];
};

export function detectLocalChromeBin(overrideBin?: string): string | null {
  const candidates = [
    overrideBin,
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter((x): x is string => Boolean(x));

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // 忽略无权访问路径
    }
  }
  return null;
}

/**
 * 一键系统体检（对标麦田 doctor）：
 * 检查数据库、文本/生图模型、通知中心、调度器与本机 Chrome 只读采集环境。
 */
export function runSystemDoctor(
  db: Db,
  opts: {
    schedulerActive?: boolean;
    chromeBinOverride?: string;
  } = {},
): SystemDoctorReport {
  const items: DoctorCheckItem[] = [];

  // 1. 数据库与核心业务表
  try {
    const acctCount = db.select({ id: accounts.id }).from(accounts).all().length;
    const projectCount = db.select({ id: contentProjects.id }).from(contentProjects).all().length;
    const workCount = db.select({ id: contentWorks.id }).from(contentWorks).all().length;
    const metricCount = db.select({ id: workMetricDaily.id }).from(workMetricDaily).all().length;
    items.push({
      id: "database",
      name: "本地数据库（SQLite）",
      status: acctCount > 0 ? "ok" : "warn",
      detail: `账号 ${acctCount} 个 · 项目 ${projectCount} 个 · 作品 ${workCount} 件 · 指标快照 ${metricCount} 条`,
      suggestion: acctCount === 0 ? "尚未创建运营账号，请先在账号页初始化。" : undefined,
    });
  } catch (err) {
    items.push({
      id: "database",
      name: "本地数据库（SQLite）",
      status: "error",
      detail: err instanceof Error ? err.message : String(err),
      suggestion: "请检查数据库文件权限或运行数据库迁移。",
    });
  }

  // 2. 文本与生图模型配置
  const gateways = db.select().from(modelGateways).all();
  const models = db.select().from(catalogModels).all();
  const defaults = db.select().from(modelCategoryDefaults).all();
  const textDefault = defaults.find((d) => d.category === "text");
  const imageDefault = defaults.find((d) => d.category === "image");
  const hasEnvKey = Boolean(process.env.GATEWAY_API_KEY);
  const hasAnyKey = hasEnvKey || gateways.some((g) => Boolean(g.apiKey.trim()));

  items.push({
    id: "text_model",
    name: "文本模型网关",
    status: gateways.length > 0 && hasAnyKey ? "ok" : "warn",
    detail:
      gateways.length > 0
        ? `已配置 ${gateways.length} 个网关 / ${models.filter((m) => m.category === "text").length} 个文本模型${
            textDefault?.modelKey ? `（默认：${textDefault.modelKey}）` : ""
          }`
        : "尚未在模型目录中添加网关",
    suggestion:
      gateways.length === 0 || !hasAnyKey
        ? "请在「设置 → 模型网关」配置至少一个可用网关和 API Key。"
        : undefined,
  });

  items.push({
    id: "image_model",
    name: "图像生成模型",
    status: imageDefault?.modelKey || models.some((m) => m.category === "image") ? "ok" : "warn",
    detail: imageDefault?.modelKey
      ? `默认生图模型：${imageDefault.modelKey}`
      : `目录中生图模型 ${models.filter((m) => m.category === "image").length} 个`,
    suggestion:
      !imageDefault?.modelKey && !models.some((m) => m.category === "image")
        ? "如需自动生图，请在「设置 → 模型网关」同步或添加图像模型。"
        : undefined,
  });

  // 3. 通知中心
  const notifyCfg = readNotificationConfig(db);
  const channels = [
    notifyCfg.wecomWebhook ? "企业微信" : null,
    notifyCfg.feishuWebhook ? "飞书" : null,
  ].filter(Boolean);
  items.push({
    id: "notifications",
    name: "消息通知（企微 / 飞书）",
    status: notifyCfg.enabled && channels.length > 0 ? "ok" : "warn",
    detail:
      notifyCfg.enabled && channels.length > 0
        ? `已启用：${channels.join(" + ")}`
        : channels.length > 0
          ? `已填写 ${channels.join(" + ")} Webhook，但总开关未启用`
          : "未配置通知 Webhook",
    suggestion:
      !notifyCfg.enabled || channels.length === 0
        ? "在设置页填写企业微信或飞书机器人 Webhook 并开启推送，即可在手机及时收到确认提醒与周报。"
        : undefined,
  });

  // 4. 自动调度器
  const schedCfg = readSystemSchedules(db);
  const jobCount = db.select({ id: jobs.id }).from(jobs).all().length;
  const active = Boolean(opts.schedulerActive ?? (schedCfg.enabled || process.env.JOB_SCHEDULE === "1"));
  items.push({
    id: "scheduler",
    name: "周期自动调度器",
    status: active ? "ok" : "warn",
    detail: active
      ? `运行中（热配置：${schedCfg.enabled ? "开" : "关"} / 环境变量：${process.env.JOB_SCHEDULE === "1" ? "开" : "关"} / 任务表 ${jobCount} 条）`
      : `未开启（任务表 ${jobCount} 条）`,
    suggestion: !active ? "在下方「自动调度热配置」直接开启即可实时生效，无需重启服务。" : undefined,
  });

  // 5. 本地只读采集浏览器（M5）
  const chromeBin = detectLocalChromeBin(opts.chromeBinOverride);
  items.push({
    id: "chrome_collect",
    name: "只读采数浏览器环境（M5）",
    status: chromeBin ? "ok" : "warn",
    detail: chromeBin ? `已检测到浏览器：${chromeBin}` : "未检测到本机 Chrome/Edge 可执行文件",
    suggestion: chromeBin
      ? "可在数据页按引导打开专用 Profile 扫码登录小红书/公众号，启用只读数据回采。"
      : "请安装 Google Chrome 或设置 CHROME_BIN 环境变量后再启用自动采数。",
  });

  const overall: DoctorStatus = items.some((i) => i.status === "error")
    ? "error"
    : items.some((i) => i.status === "warn")
      ? "warn"
      : "ok";

  return {
    checkedAt: new Date().toISOString(),
    overall,
    items,
  };
}
