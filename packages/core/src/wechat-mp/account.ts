import { accountWechatConfigs, accounts, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "../secrets.js";
import {
  WechatMpError,
  getAccessToken,
  invalidateToken,
  listDrafts,
} from "./client.js";

export type WechatConfigStatus = "unconfigured" | "ok" | "error";

export type WechatConfigView = {
  accountId: string;
  appId: string;
  /** 只回「有没有存过」，永不回显明文 */
  hasSecret: boolean;
  status: WechatConfigStatus;
  statusMessage: string | null;
  verifiedName: string | null;
  lastEgressIp: string | null;
  checkedAt: string | null;
  connectedAt: string | null;
};

const WECHAT_PLATFORM = "wechat_mp";

function requireWechatAccount(db: Db, accountId: string) {
  const acct = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!acct) throw new Error("账号不存在");
  if (acct.platform !== WECHAT_PLATFORM) {
    throw new Error("只有公众号账号可以配置公众号连接");
  }
  return acct;
}

export function getWechatConfig(db: Db, accountId: string): WechatConfigView | null {
  const row = db
    .select()
    .from(accountWechatConfigs)
    .where(eq(accountWechatConfigs.accountId, accountId))
    .get();
  if (!row) return null;
  return {
    accountId: row.accountId,
    appId: row.appId,
    hasSecret: Boolean(row.appSecretEnc),
    status: (row.status as WechatConfigStatus) ?? "unconfigured",
    statusMessage: row.statusMessage ?? null,
    verifiedName: row.verifiedName ?? null,
    lastEgressIp: row.lastEgressIp ?? null,
    checkedAt: row.checkedAt ?? null,
    connectedAt: row.connectedAt ?? null,
  };
}

export function getWechatCredentials(
  db: Db,
  accountId: string,
): { appId: string; appSecret: string } | null {
  const row = db
    .select()
    .from(accountWechatConfigs)
    .where(eq(accountWechatConfigs.accountId, accountId))
    .get();
  if (!row) return null;
  return { appId: row.appId, appSecret: decryptSecret(row.appSecretEnc) };
}

export function saveWechatConfig(
  db: Db,
  accountId: string,
  input: { appId: string; appSecret?: string | null },
): WechatConfigView {
  requireWechatAccount(db, accountId);
  const appId = input.appId.trim();
  if (!appId) throw new Error("AppID 不能为空");

  const existing = db
    .select()
    .from(accountWechatConfigs)
    .where(eq(accountWechatConfigs.accountId, accountId))
    .get();

  const secret = input.appSecret?.trim();
  if (!existing && !secret) {
    throw new Error("首次配置必须填写 AppSecret");
  }

  const now = new Date().toISOString();
  const secretEnc = secret ? encryptSecret(secret) : existing!.appSecretEnc;

  // 凭据变了，旧 token 立即失效
  invalidateToken(appId);
  if (existing && existing.appId !== appId) invalidateToken(existing.appId);

  if (existing) {
    db.update(accountWechatConfigs)
      .set({
        appId,
        appSecretEnc: secretEnc,
        status: "unconfigured",
        statusMessage: null,
        lastEgressIp: null,
        updatedAt: now,
      })
      .where(eq(accountWechatConfigs.accountId, accountId))
      .run();
  } else {
    db.insert(accountWechatConfigs)
      .values({
        accountId,
        appId,
        appSecretEnc: secretEnc,
        status: "unconfigured",
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
  return getWechatConfig(db, accountId)!;
}

export function clearWechatConfig(db: Db, accountId: string) {
  const row = db
    .select()
    .from(accountWechatConfigs)
    .where(eq(accountWechatConfigs.accountId, accountId))
    .get();
  if (row) invalidateToken(row.appId);
  db.delete(accountWechatConfigs)
    .where(eq(accountWechatConfigs.accountId, accountId))
    .run();
}

export type WechatTestResult = {
  ok: boolean;
  config: WechatConfigView;
  /** 成功时的草稿总数（只读探测） */
  draftTotal?: number;
  error?: {
    code: string;
    message: string;
    /** 命中白名单失败时给出检测到的出口 IP */
    egressIp?: string;
  };
};

/**
 * 连接测试：token → 草稿箱只读查询。
 * 不创建任何草稿。失败不抛异常，把原因写进配置状态供界面展示。
 */
export async function testWechatConnection(
  db: Db,
  accountId: string,
): Promise<WechatTestResult> {
  const creds = getWechatCredentials(db, accountId);
  if (!creds) {
    throw new Error("还没有配置 AppID / AppSecret");
  }
  const now = new Date().toISOString();

  try {
    const token = await getAccessToken(creds.appId, creds.appSecret, {
      forceRefresh: true,
    });
    const drafts = await listDrafts(token);
    db.update(accountWechatConfigs)
      .set({
        status: "ok",
        statusMessage: "连接正常，可以创建草稿",
        lastEgressIp: null,
        connectedAt: now,
        checkedAt: now,
        updatedAt: now,
      })
      .where(eq(accountWechatConfigs.accountId, accountId))
      .run();
    return {
      ok: true,
      config: getWechatConfig(db, accountId)!,
      draftTotal: drafts.total,
    };
  } catch (err) {
    const e = err as WechatMpError;
    const code = e instanceof WechatMpError ? e.code : "UNKNOWN";
    const message = e?.message ?? "连接失败";
    const egressIp = e instanceof WechatMpError ? e.egressIp : undefined;

    db.update(accountWechatConfigs)
      .set({
        status: "error",
        statusMessage: message,
        lastEgressIp: egressIp ?? null,
        checkedAt: now,
        updatedAt: now,
      })
      .where(eq(accountWechatConfigs.accountId, accountId))
      .run();

    return {
      ok: false,
      config: getWechatConfig(db, accountId)!,
      error: { code, message, egressIp },
    };
  }
}
