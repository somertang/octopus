import {
  accounts,
  accountWechatConfigs,
  ipCharacters,
  specs,
  type Db,
} from "@ws/db";
import { and, eq } from "drizzle-orm";

/**
 * 账号配置体检（F4 的轻量版）。
 *
 * 只检查「配置是否齐全」，不做真实平台登录检查——后者需要平台侧登录态，
 * octopus 目前没有这个能力，界面上也不能把这里说成「全部检查」。
 */

export type AccountConfigCheck = {
  key: string;
  label: string;
  status: "ok" | "warn";
  detail: string;
};

export type AccountConfigHealth = {
  accountId: string;
  slug: string;
  name: string;
  platform: string;
  status: "ok" | "warn";
  missing: number;
  checks: AccountConfigCheck[];
};

function hasActiveSpec(db: Db, accountId: string, kind: string): boolean {
  const row = db
    .select({ body: specs.body })
    .from(specs)
    .where(
      and(
        eq(specs.accountId, accountId),
        eq(specs.kind, kind),
        eq(specs.active, true),
      ),
    )
    .get();
  return Boolean(row?.body?.trim());
}

export function checkAccountConfigs(db: Db): AccountConfigHealth[] {
  const list = db.select().from(accounts).all();

  return list.map((a) => {
    const checks: AccountConfigCheck[] = [];

    checks.push({
      key: "description",
      label: "账号简介 / 领域",
      status: a.description?.trim() ? "ok" : "warn",
      detail: a.description?.trim() ? "已填写" : "还没写账号方向，选题相关度会偏",
    });

    checks.push({
      key: "profile",
      label: "账号人设",
      status: hasActiveSpec(db, a.id, "profile") ? "ok" : "warn",
      detail: hasActiveSpec(db, a.id, "profile") ? "已启用" : "没有启用的人设配置",
    });

    checks.push({
      key: "copywriting",
      label: "写作规范",
      status: hasActiveSpec(db, a.id, "copywriting") ? "ok" : "warn",
      detail: hasActiveSpec(db, a.id, "copywriting")
        ? "已启用"
        : "没有启用的写作规范，Agent 会按通用口吻写",
    });

    const ipCount = db
      .select({ id: ipCharacters.id })
      .from(ipCharacters)
      .where(and(eq(ipCharacters.accountId, a.id), eq(ipCharacters.active, true)))
      .all().length;
    checks.push({
      key: "ip",
      label: "IP 形象",
      status: ipCount > 0 ? "ok" : "warn",
      detail: ipCount > 0 ? `${ipCount} 个启用中的角色` : "没有启用中的 IP 形象",
    });

    if (a.platform === "wechat_mp") {
      const cfg = db
        .select()
        .from(accountWechatConfigs)
        .where(eq(accountWechatConfigs.accountId, a.id))
        .get();
      checks.push({
        key: "wechat",
        label: "公众号连接",
        status: cfg?.status === "ok" ? "ok" : "warn",
        detail: !cfg
          ? "还没配置 AppID / AppSecret"
          : cfg.status === "ok"
            ? "连接正常"
            : (cfg.statusMessage ?? "配置有误，需要重新测试连接"),
      });
    }

    const missing = checks.filter((c) => c.status === "warn").length;
    return {
      accountId: a.id,
      slug: a.slug,
      name: a.name,
      platform: a.platform,
      status: missing > 0 ? "warn" : "ok",
      missing,
      checks,
    };
  });
}
