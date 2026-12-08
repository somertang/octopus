import { beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeNotificationConfig } from "../src/infra/notify.js";
import {
  checkCsrfOrigin,
  evaluateTunnelHealth,
  getRemoteAuthPublicStatus,
  isRemoteAuthExemptPath,
  parseTryCloudflareUrl,
  readRemoteAuthConfig,
  requestRemoteOtp,
  resetRemoteAuthMemoryState,
  revokeAllRemoteSessions,
  verifyRemoteLogin,
  verifyRemoteSessionToken,
  writeRemoteAuthConfig,
} from "../src/infra/remote-auth.js";

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-m6-auth-"));
  return runMigrations(path.join(dir, "app.db"));
}

describe("M6 远程安全访问（口令 / 企微飞书 6 位验证码 / CSRF / 隧道自愈）", () => {
  beforeEach(() => {
    resetRemoteAuthMemoryState();
  });

  it("默认关闭（仅手动开启开关时生效），口令哈希存储与会话签发/吊销正常", () => {
    const { db, sqlite } = makeDb();
    const initial = readRemoteAuthConfig(db);
    expect(initial.enabled).toBe(false);

    // 未配置口令且关闭 OTP 时禁止开启
    expect(() =>
      writeRemoteAuthConfig(db, { enabled: true, allowWebhookOtp: false }),
    ).toThrow(/至少设置访问口令或启用/);

    const updated = writeRemoteAuthConfig(db, {
      enabled: true,
      passcode: "octopus-2026",
      allowWebhookOtp: true,
      sessionTtlDays: 30,
    });
    expect(updated.enabled).toBe(true);
    expect(updated.passcodeHash).not.toBe("octopus-2026");
    expect(updated.passcodeHash.length).toBe(64);

    // 错误口令拦截
    expect(() =>
      verifyRemoteLogin(db, { mode: "passcode", secret: "wrong-pass" }),
    ).toThrow(/访问口令错误/);

    // 正确口令签发会话
    const session = verifyRemoteLogin(db, { mode: "passcode", secret: "octopus-2026" });
    expect(verifyRemoteSessionToken(db, session.token)).toBe(true);
    expect(getRemoteAuthPublicStatus(db).activeSessionsCount).toBe(1);

    // 吊销所有会话
    revokeAllRemoteSessions(db);
    expect(verifyRemoteSessionToken(db, session.token)).toBe(false);
    sqlite.close();
  });

  it("企微/飞书 6 位动态验证码：60 秒冷却期、5 次试错作废与正确核验", async () => {
    const { db, sqlite } = makeDb();
    writeNotificationConfig(db, {
      enabled: true,
      wecomWebhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=mock",
      feishuWebhook: "",
      events: { awaitingConfirm: true, published: true, error: true, digest: true },
    });
    writeRemoteAuthConfig(db, { enabled: true, allowWebhookOtp: true });

    const mockFetch = (async () =>
      new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 })) as typeof fetch;

    const req1 = await requestRemoteOtp(db, {
      ip: "203.0.113.5",
      nowMs: 1_000_000,
      fetchImpl: mockFetch,
      _debugExposeCode: true,
    });
    expect(req1.ok).toBe(true);
    expect(req1.debugCode).toMatch(/^\d{6}$/);

    // 60 秒内同 IP 重复请求被冷却拦截
    await expect(
      requestRemoteOtp(db, {
        ip: "203.0.113.5",
        nowMs: 1_020_000,
        fetchImpl: mockFetch,
      }),
    ).rejects.toThrow(/过于频繁/);

    // 连续输错 5 次后该验证码自动作废
    for (let i = 1; i <= 4; i++) {
      expect(() =>
        verifyRemoteLogin(db, {
          mode: "otp",
          secret: "000000",
          ip: `198.51.100.${i}`,
          nowMs: 1_030_000,
        }),
      ).toThrow(/剩余可尝试/);
    }
    expect(() =>
      verifyRemoteLogin(db, {
        mode: "otp",
        secret: "000000",
        ip: "198.51.100.5",
        nowMs: 1_030_000,
      }),
    ).toThrow(/已达 5 次上限，该验证码已作废/);

    const firstPin = req1.debugCode ?? "";
    // 作废后即使输入刚才正确的码也无法通过
    expect(() =>
      verifyRemoteLogin(db, {
        mode: "otp",
        secret: firstPin,
        ip: "198.51.100.6",
        nowMs: 1_031_000,
      }),
    ).toThrow(/已过期或不存在/);

    // 重新申请并输入正确验证码
    const req2 = await requestRemoteOtp(db, {
      ip: "203.0.113.5",
      nowMs: 1_070_000,
      fetchImpl: mockFetch,
      _debugExposeCode: true,
    });
    const secondPin = req2.debugCode ?? "";
    const session = verifyRemoteLogin(db, {
      mode: "otp",
      secret: secondPin,
      ip: "203.0.113.5",
      nowMs: 1_075_000,
    });
    expect(verifyRemoteSessionToken(db, session.token, 1_075_000)).toBe(true);
    sqlite.close();
  });

  it("CSRF 校验、免鉴权白名单与 Cloudflare 隧道自愈判定", () => {
    // 公开登录、扫码领取、iOS 小组件豁免；但修改配置 /api/auth/remote/config 必须受保护
    expect(isRemoteAuthExemptPath("/api/health")).toBe(true);
    expect(isRemoteAuthExemptPath("/api/auth/remote/login")).toBe(true);
    expect(isRemoteAuthExemptPath("/api/auth/remote/config")).toBe(false);
    expect(isRemoteAuthExemptPath("/api/claim/EP01")).toBe(true);
    expect(isRemoteAuthExemptPath("/api/widget")).toBe(true);
    expect(isRemoteAuthExemptPath("/api/settings")).toBe(false);

    // CSRF 跨站写请求拦截
    expect(
      checkCsrfOrigin({
        method: "POST",
        secFetchSite: "cross-site",
      }).ok,
    ).toBe(false);
    expect(
      checkCsrfOrigin({
        method: "PUT",
        origin: "https://evil.example.com",
        host: "my-tunnel.trycloudflare.com",
      }).ok,
    ).toBe(false);
    expect(
      checkCsrfOrigin({
        method: "POST",
        origin: "https://my-tunnel.trycloudflare.com",
        host: "my-tunnel.trycloudflare.com",
      }).ok,
    ).toBe(true);

    // Cloudflare 隧道输出解析与连续 3 次断流自愈判定
    expect(
      parseTryCloudflareUrl(
        "INF |  https://octopus-demo-123.trycloudflare.com  |",
      ),
    ).toBe("https://octopus-demo-123.trycloudflare.com");
    expect(evaluateTunnelHealth({ consecutiveFailures: 2 }).shouldRestart).toBe(false);
    expect(evaluateTunnelHealth({ consecutiveFailures: 3 }).shouldRestart).toBe(true);
  });
});
