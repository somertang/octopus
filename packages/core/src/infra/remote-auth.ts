import { settings, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import crypto from "node:crypto";
import fs from "node:fs";
import { dispatchNotification, readNotificationConfig } from "./notify.js";

const AUTH_CONFIG_KEY = "security.remoteAuth";
const AUTH_SESSIONS_KEY = "security.remoteSessions";

export type RemoteAuthConfig = {
  /** 仅手动开启开关时生效（默认 false） */
  enabled: boolean;
  /** SHA-256 哈希后的口令（空串表示未设置） */
  passcodeHash: string;
  /** 是否允许通过企微/飞书 Webhook 发送 6 位动态验证码登录 */
  allowWebhookOtp: boolean;
  /** 会话有效期（天，默认 30） */
  sessionTtlDays: number;
  /** 是否开启 cloudflared 隧道巡检自愈 */
  tunnelEnabled: boolean;
  /** 隧道转发目标本地地址 */
  tunnelTargetUrl: string;
  updatedAt: string;
};

export type RemoteAuthPublicStatus = {
  enabled: boolean;
  hasPasscode: boolean;
  allowWebhookOtp: boolean;
  webhookConfigured: boolean;
  sessionTtlDays: number;
  tunnelEnabled: boolean;
  tunnelTargetUrl: string;
  cloudflaredAvailable: boolean;
  cloudflaredBin: string | null;
  activeSessionsCount: number;
  updatedAt: string;
};

type StoredSession = {
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  ip: string;
};

type ActiveOtpRecord = {
  codeHash: string;
  expiresAtMs: number;
  attempts: number;
  maxAttempts: number;
  requestedAtMs: number;
  ip: string;
};

/** 内存态 OTP 与 IP 速率/防爆破状态 */
const otpStore = new Map<string, ActiveOtpRecord>();
const ipFailureStore = new Map<string, { count: number; resetAtMs: number }>();

export function hashSecret(raw: string): string {
  return crypto.createHash("sha256").update(`ws-remote-auth:${raw}`).digest("hex");
}

export function readRemoteAuthConfig(db: Db): RemoteAuthConfig {
  const raw = db
    .select()
    .from(settings)
    .where(eq(settings.key, AUTH_CONFIG_KEY))
    .get()?.value;
  const fallback: RemoteAuthConfig = {
    enabled: false,
    passcodeHash: "",
    allowWebhookOtp: true,
    sessionTtlDays: 30,
    tunnelEnabled: false,
    tunnelTargetUrl: "http://127.0.0.1:8787",
    updatedAt: new Date(0).toISOString(),
  };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<RemoteAuthConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      passcodeHash: typeof parsed.passcodeHash === "string" ? parsed.passcodeHash : "",
      allowWebhookOtp: parsed.allowWebhookOtp ?? true,
      sessionTtlDays:
        typeof parsed.sessionTtlDays === "number" && parsed.sessionTtlDays >= 1
          ? Math.min(90, Math.floor(parsed.sessionTtlDays))
          : 30,
      tunnelEnabled: Boolean(parsed.tunnelEnabled),
      tunnelTargetUrl:
        typeof parsed.tunnelTargetUrl === "string" && parsed.tunnelTargetUrl.trim()
          ? parsed.tunnelTargetUrl.trim()
          : fallback.tunnelTargetUrl,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : fallback.updatedAt,
    };
  } catch {
    return fallback;
  }
}

export function writeRemoteAuthConfig(
  db: Db,
  patch: {
    enabled?: boolean;
    /** 传入明文口令时更新哈希；传入空串且 clearPasscode=true 时清空 */
    passcode?: string;
    clearPasscode?: boolean;
    allowWebhookOtp?: boolean;
    sessionTtlDays?: number;
    tunnelEnabled?: boolean;
    tunnelTargetUrl?: string;
  },
): RemoteAuthConfig {
  const current = readRemoteAuthConfig(db);
  let passcodeHash = current.passcodeHash;
  if (patch.clearPasscode) {
    passcodeHash = "";
  } else if (typeof patch.passcode === "string" && patch.passcode.trim().length > 0) {
    if (patch.passcode.trim().length < 4) {
      throw new Error("远程访问口令至少需要 4 位字符");
    }
    passcodeHash = hashSecret(patch.passcode.trim());
  }

  const next: RemoteAuthConfig = {
    enabled: patch.enabled ?? current.enabled,
    passcodeHash,
    allowWebhookOtp: patch.allowWebhookOtp ?? current.allowWebhookOtp,
    sessionTtlDays:
      typeof patch.sessionTtlDays === "number"
        ? Math.max(1, Math.min(90, Math.floor(patch.sessionTtlDays)))
        : current.sessionTtlDays,
    tunnelEnabled: patch.tunnelEnabled ?? current.tunnelEnabled,
    tunnelTargetUrl:
      typeof patch.tunnelTargetUrl === "string" && patch.tunnelTargetUrl.trim()
        ? patch.tunnelTargetUrl.trim()
        : current.tunnelTargetUrl,
    updatedAt: new Date().toISOString(),
  };

  if (next.enabled && !next.passcodeHash && !next.allowWebhookOtp) {
    throw new Error("开启远程访问鉴权前，请至少设置访问口令或启用企微/飞书验证码登录");
  }

  db.insert(settings)
    .values({ key: AUTH_CONFIG_KEY, value: JSON.stringify(next) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(next), updatedAt: next.updatedAt },
    })
    .run();

  return next;
}

function readStoredSessions(db: Db, nowMs = Date.now()): StoredSession[] {
  const raw = db
    .select()
    .from(settings)
    .where(eq(settings.key, AUTH_SESSIONS_KEY))
    .get()?.value;
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as StoredSession[];
    if (!Array.isArray(list)) return [];
    return list.filter((s) => {
      const exp = Date.parse(s.expiresAt);
      return Number.isFinite(exp) && exp > nowMs;
    });
  } catch {
    return [];
  }
}

function writeStoredSessions(db: Db, sessions: StoredSession[]) {
  const nowIso = new Date().toISOString();
  db.insert(settings)
    .values({ key: AUTH_SESSIONS_KEY, value: JSON.stringify(sessions.slice(-50)) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(sessions.slice(-50)), updatedAt: nowIso },
    })
    .run();
}

export function issueRemoteSession(
  db: Db,
  opts: { ip?: string; nowMs?: number } = {},
): { token: string; expiresAt: string } {
  const nowMs = opts.nowMs ?? Date.now();
  const cfg = readRemoteAuthConfig(db);
  const rawToken = crypto.randomBytes(24).toString("hex");
  const tokenHash = hashSecret(rawToken);
  const expiresAt = new Date(nowMs + cfg.sessionTtlDays * 86_400_000).toISOString();
  const sessions = readStoredSessions(db, nowMs);
  sessions.push({
    tokenHash,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt,
    ip: opts.ip ?? "unknown",
  });
  writeStoredSessions(db, sessions);
  return { token: rawToken, expiresAt };
}

export function verifyRemoteSessionToken(
  db: Db,
  rawToken: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!rawToken || typeof rawToken !== "string" || rawToken.trim().length < 16) {
    return false;
  }
  const targetHash = hashSecret(rawToken.trim());
  const sessions = readStoredSessions(db, nowMs);
  return sessions.some((s) => s.tokenHash === targetHash);
}

export function revokeAllRemoteSessions(db: Db): void {
  writeStoredSessions(db, []);
}

/**
 * 发送 6 位动态验证码到已配置的企微/飞书 Webhook（借鉴麦田 login.mjs）。
 * - 同一 IP 60 秒冷却期
 * - 5 分钟有效期，最多 5 次试错（超过立即作废）
 */
export async function requestRemoteOtp(
  db: Db,
  opts: {
    ip?: string;
    nowMs?: number;
    cooldownMs?: number;
    fetchImpl?: typeof fetch;
    /** 仅用于单测获取生成码断言 */
    _debugExposeCode?: boolean;
  } = {},
): Promise<{ ok: boolean; expiresInSec: number; deliveredChannels: number; debugCode?: string }> {
  const ip = opts.ip ?? "default";
  const nowMs = opts.nowMs ?? Date.now();
  const cooldownMs = opts.cooldownMs ?? 60_000;

  const cfg = readRemoteAuthConfig(db);
  if (!cfg.allowWebhookOtp) {
    throw new Error("当前未启用企微/飞书动态验证码登录");
  }

  const existing = otpStore.get("global");
  if (existing && nowMs - existing.requestedAtMs < cooldownMs && existing.ip === ip) {
    const waitSec = Math.ceil((cooldownMs - (nowMs - existing.requestedAtMs)) / 1000);
    throw new Error(`验证码发送过于频繁，请 ${waitSec} 秒后再试`);
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const record: ActiveOtpRecord = {
    codeHash: hashSecret(code),
    expiresAtMs: nowMs + 5 * 60_000,
    attempts: 0,
    maxAttempts: 5,
    requestedAtMs: nowMs,
    ip,
  };
  otpStore.set("global", record);

  const text = [
    "🔐 Octopus 工作台远程登录验证码",
    `验证码：${code}`,
    "有效期：5 分钟（连续输错 5 次自动作废）",
    `请求来源：${ip}`,
  ].join("\n");

  const dispatched = await dispatchNotification(db, text, {
    force: true,
    fetchImpl: opts.fetchImpl,
  });
  const okCount = dispatched.results.filter((r) => r.ok).length;
  if (okCount === 0) {
    otpStore.delete("global");
    throw new Error("验证码发送失败：请先在「设置 → 消息通知中心」配置可用的企业微信或飞书 Webhook");
  }

  return {
    ok: true,
    expiresInSec: 300,
    deliveredChannels: okCount,
    ...(opts._debugExposeCode ? { debugCode: code } : {}),
  };
}

function checkIpLockout(ip: string, nowMs: number) {
  const rec = ipFailureStore.get(ip);
  if (!rec) return;
  if (nowMs > rec.resetAtMs) {
    ipFailureStore.delete(ip);
    return;
  }
  if (rec.count >= 10) {
    throw new Error("登录失败次数过多，已临时锁定 5 分钟");
  }
}

function recordIpFailure(ip: string, nowMs: number) {
  const rec = ipFailureStore.get(ip);
  if (!rec || nowMs > rec.resetAtMs) {
    ipFailureStore.set(ip, { count: 1, resetAtMs: nowMs + 5 * 60_000 });
  } else {
    rec.count += 1;
  }
}

export function verifyRemoteLogin(
  db: Db,
  params: {
    mode: "passcode" | "otp";
    secret: string;
    ip?: string;
    nowMs?: number;
  },
): { token: string; expiresAt: string } {
  const ip = params.ip ?? "default";
  const nowMs = params.nowMs ?? Date.now();
  checkIpLockout(ip, nowMs);

  const cfg = readRemoteAuthConfig(db);
  const secret = (params.secret ?? "").trim();
  if (!secret) {
    throw new Error("请输入口令或验证码");
  }

  if (params.mode === "passcode") {
    if (!cfg.passcodeHash) {
      throw new Error("尚未设置远程访问口令");
    }
    if (hashSecret(secret) !== cfg.passcodeHash) {
      recordIpFailure(ip, nowMs);
      throw new Error("访问口令错误");
    }
    ipFailureStore.delete(ip);
    return issueRemoteSession(db, { ip, nowMs });
  }

  // mode === "otp"
  const otp = otpStore.get("global");
  if (!otp || nowMs > otp.expiresAtMs) {
    otpStore.delete("global");
    recordIpFailure(ip, nowMs);
    throw new Error("验证码已过期或不存在，请重新获取");
  }

  otp.attempts += 1;
  if (hashSecret(secret) !== otp.codeHash) {
    recordIpFailure(ip, nowMs);
    const remaining = otp.maxAttempts - otp.attempts;
    if (remaining <= 0) {
      otpStore.delete("global");
      throw new Error("验证码错误次数已达 5 次上限，该验证码已作废，请重新获取");
    }
    throw new Error(`验证码错误（剩余可尝试 ${remaining} 次）`);
  }

  otpStore.delete("global");
  ipFailureStore.delete(ip);
  return issueRemoteSession(db, { ip, nowMs });
}

const PUBLIC_AUTH_PATHS = new Set([
  "/api/auth/remote/status",
  "/api/auth/remote/request-otp",
  "/api/auth/remote/login",
]);

/**
 * 判断 API 路径是否属于免会话白名单（健康检查、公开登录端点、扫码领取只读页、iOS 小组件只读 Token 接口）。
 * 注意：/api/auth/remote/config 与 /api/auth/remote/logout 在开启鉴权后仍需有效会话，防止未授权篡改配置。
 */
export function isRemoteAuthExemptPath(pathname: string): boolean {
  if (!pathname.startsWith("/api/")) return true;
  if (pathname === "/api/health") return true;
  if (PUBLIC_AUTH_PATHS.has(pathname)) return true;
  if (pathname.startsWith("/api/claim/")) return true;
  if (pathname.startsWith("/api/media/")) return true;
  if (pathname === "/api/widget" || pathname === "/api/widget/code") return true;
  return false;
}

/**
 * CSRF Origin / Sec-Fetch-Site 校验（借鉴麦田 web.mjs:209-211, 261-264）。
 */
export function checkCsrfOrigin(input: {
  method: string;
  origin?: string | null;
  host?: string | null;
  secFetchSite?: string | null;
}): { ok: boolean; reason?: string } {
  const method = input.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return { ok: true };
  }
  if (input.origin && input.origin.startsWith("chrome-extension://")) {
    return { ok: true };
  }
  if (input.secFetchSite === "cross-site") {
    return { ok: false, reason: "拒绝跨站写请求（Sec-Fetch-Site: cross-site）" };
  }
  if (input.origin && input.host) {
    try {
      const originHost = new URL(input.origin).host;
      if (originHost !== input.host) {
        return {
          ok: false,
          reason: `CSRF Origin 不匹配（Origin: ${originHost}, Host: ${input.host}）`,
        };
      }
    } catch {
      return { ok: false, reason: "非法 Origin 头" };
    }
  }
  return { ok: true };
}

/**
 * 探测本机 cloudflared 可执行文件与隧道输出解析（借鉴麦田 tunnel.mjs）。
 */
export function detectCloudflaredBin(): string | null {
  const candidates = [
    process.env.CLOUDFLARED_BIN,
    "/opt/homebrew/bin/cloudflared",
    "/usr/local/bin/cloudflared",
    "/usr/bin/cloudflared",
  ].filter((x): x is string => Boolean(x));
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

export function parseTryCloudflareUrl(logOutput: string): string | null {
  if (!logOutput) return null;
  const m = logOutput.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  return m ? m[0] : null;
}

export function evaluateTunnelHealth(params: {
  consecutiveFailures: number;
  maxFailures?: number;
}): { healthy: boolean; shouldRestart: boolean } {
  const max = params.maxFailures ?? 3;
  const shouldRestart = params.consecutiveFailures >= max;
  return {
    healthy: params.consecutiveFailures === 0,
    shouldRestart,
  };
}

export function getRemoteAuthPublicStatus(db: Db): RemoteAuthPublicStatus {
  const cfg = readRemoteAuthConfig(db);
  const notifyCfg = readNotificationConfig(db);
  const sessions = readStoredSessions(db);
  const bin = detectCloudflaredBin();
  return {
    enabled: cfg.enabled,
    hasPasscode: Boolean(cfg.passcodeHash),
    allowWebhookOtp: cfg.allowWebhookOtp,
    webhookConfigured: Boolean(notifyCfg.wecomWebhook || notifyCfg.feishuWebhook),
    sessionTtlDays: cfg.sessionTtlDays,
    tunnelEnabled: cfg.tunnelEnabled,
    tunnelTargetUrl: cfg.tunnelTargetUrl,
    cloudflaredAvailable: Boolean(bin),
    cloudflaredBin: bin,
    activeSessionsCount: sessions.length,
    updatedAt: cfg.updatedAt,
  };
}

export function resetRemoteAuthMemoryState(): void {
  otpStore.clear();
  ipFailureStore.clear();
}
