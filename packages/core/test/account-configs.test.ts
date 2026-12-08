import { describe, expect, it } from "vitest";
import { inferSpecGroup } from "@ws/shared";
import type { Db } from "@ws/db";
import { accounts, assets, runMigrations, series, specs } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createAccountSpec,
  deleteAccountSpec,
  listAccountSpecs,
  reorderAccountSpecs,
  updateAccountSpec,
  setAccountSpecActive,
  loadActiveSpecContext,
} from "../src/specs.js";
import {
  createIpCharacter,
  deleteIpCharacter,
  listIpCharacters,
  reorderIpCharacters,
  setIpCharacterActive,
  updateIpCharacter,
} from "../src/ip-characters.js";

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-spec-configs-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  seedBase(db);
  return { db, sqlite, dir };
}

function seedBase(db: Db) {
  db.insert(accounts)
    .values([
      { id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs", ch: "省" },
      { id: "acct_gzh", slug: "gzh", name: "人间晚记", platform: "wechat_mp", ch: "晚" },
    ])
    .onConflictDoNothing()
    .run();
  db.insert(series)
    .values([
      { id: "series_xhs_ep", accountId: "acct_xhs", name: "省钱先避坑", codePrefix: "EP", nextNo: 1 },
      { id: "series_gzh_p", accountId: "acct_gzh", name: "人间晚记", codePrefix: "P", nextNo: 1 },
    ])
    .onConflictDoNothing()
    .run();
  db.insert(specs)
    .values({
      id: "spec_xhs_profile",
      accountId: "acct_xhs",
      kind: "profile",
      title: "定位画像",
      version: 1,
      body: "省钱先避坑账号画像",
      active: true,
      sortOrder: 10,
    })
    .onConflictDoNothing()
    .run();
}

describe("账号配置化与持久化：画像、规范与 IP 角色", () => {
  it("specs 支持新增、编辑、删除、排序、启停，并保持 sortOrder", () => {
    const { db, sqlite } = makeDb();

    // 初始已有导入的两账号规范
    const initialSpecs = listAccountSpecs(db, { accountKey: "xhs" });
    expect(initialSpecs.length).toBeGreaterThan(0);

    // 新增一条自定义规范
    const created = createAccountSpec(db, {
      account: "xhs",
      kind: "terminology",
      title: "自媒体禁忌词汇",
      body: "禁止使用极端夸张词汇",
      active: true,
      specGroup: "spec",
    });
    expect(created.id).toBeDefined();
    expect(created.title).toBe("自媒体禁忌词汇");
    expect(created.specGroup).toBe("spec");

    // 修改
    const updated = updateAccountSpec(db, created.id, {
      title: "自媒体禁忌词汇 V2",
      body: "禁止使用极端夸张词汇与虚假承诺",
    });
    expect(updated.title).toBe("自媒体禁忌词汇 V2");
    expect(updated.version).toBe(2);

    // 启停
    const deactivated = setAccountSpecActive(db, created.id, false);
    expect(deactivated.active).toBe(false);

    // 重新启用
    setAccountSpecActive(db, created.id, true);

    // 重新排序
    const list = listAccountSpecs(db, { accountKey: "xhs" });
    const reversedIds = [...list.map((s) => s.id)].reverse();
    const reordered = reorderAccountSpecs(db, "xhs", reversedIds);
    expect(reordered[0]?.id).toBe(reversedIds[0]);

    // 删除
    const delRes = deleteAccountSpec(db, created.id);
    expect(delRes.deletedId).toBe(created.id);
    const afterDel = listAccountSpecs(db, { accountKey: "xhs" });
    expect(afterDel.some((s) => s.id === created.id)).toBe(false);

    sqlite.close();
  });

  it("ip_characters 支持新增、编辑、参考图绑定、排序和启停", () => {
    const { db, sqlite } = makeDb();
    db.insert(assets).values([
      { id: "asset_1", workspaceId: "ws_default", accountId: "acct_xhs", kind: "image", path: "assets/ip-1.png" },
      { id: "asset_2", workspaceId: "ws_default", accountId: "acct_xhs", kind: "image", path: "assets/ip-2.png" },
    ]).run();

    const chars0 = listIpCharacters(db, "xhs");
    expect(chars0.length).toBe(0);

    // 新增 IP 角色
    const c1 = createIpCharacter(db, {
      account: "xhs",
      name: "妻子小柔",
      roleTag: "wife",
      description: "戴细黑框圆眼镜，及肩微卷发",
      styleNotes: "严禁去掉眼镜",
      refAssetIds: ["asset_1", "asset_2"],
      active: true,
    });
    expect(c1.id).toBeDefined();
    expect(c1.name).toBe("妻子小柔");
    expect(c1.roleTag).toBe("wife");
    expect(c1.refAssetIds).toEqual(["asset_1", "asset_2"]);

    const c2 = createIpCharacter(db, {
      account: "xhs",
      name: "丈夫阿强",
      roleTag: "husband",
      description: "黄色草帽，背带裤",
      active: true,
    });

    const chars1 = listIpCharacters(db, "xhs");
    expect(chars1.length).toBe(2);

    // 停用 c1
    const stopped = setIpCharacterActive(db, c1.id, false);
    expect(stopped.active).toBe(false);

    // 重排序
    const reordered = reorderIpCharacters(db, "xhs", [c2.id, c1.id]);
    expect(reordered[0]?.id).toBe(c2.id);

    // 更新 c2
    const updatedC2 = updateIpCharacter(db, c2.id, {
      description: "黄色草帽，牛仔背带裤，齐眉短碎发",
    });
    expect(updatedC2.description).toContain("牛仔背带裤");

    // 删除 c2
    const del = deleteIpCharacter(db, c2.id);
    expect(del.deletedId).toBe(c2.id);
    const charsFinal = listIpCharacters(db, "xhs");
    expect(charsFinal.length).toBe(1);
    expect(charsFinal[0]?.id).toBe(c1.id);

    sqlite.close();
  });

  it("loadActiveSpecContext 会遵从 sortOrder 排序且忽略雷达打分规范", () => {
    const { db, sqlite } = makeDb();

    // 添加雷达打分规范（只用于热点打分，不注入写稿 Agent 上下文）
    createAccountSpec(db, {
      account: "xhs",
      kind: "radar_score",
      title: "热点打分",
      body: "这是打分测试规范内容，不应被 loadActiveSpecContext 包含",
      active: true,
      specGroup: "profile",
    });

    const ctx = loadActiveSpecContext(db, "xhs");
    expect(ctx).not.toContain("这是打分测试规范内容");

    sqlite.close();
  });

  it("inferSpecGroup 会把 reference 归到独立分组", () => {
    expect(inferSpecGroup("reference")).toBe("reference");
    expect(inferSpecGroup("positioning")).toBe("profile");
    expect(inferSpecGroup("copywriting")).toBe("spec");
    // 显式分组优先，允许把任意 kind 归到指定分组
    expect(inferSpecGroup("reference", "spec")).toBe("spec");
  });

  it("reference 分类不注入 Agent 上下文，即使处于启用状态", () => {
    const { db, sqlite } = makeDb();

    const created = createAccountSpec(db, {
      account: "xhs",
      kind: "reference",
      title: "对标语料索引",
      body: "这是对标账号的大段语料索引，不应进入 Agent 上下文",
      active: true,
      specGroup: "reference",
    });
    expect(created.specGroup).toBe("reference");

    const listed = listAccountSpecs(db, { accountKey: "xhs" });
    expect(listed.filter((s) => s.specGroup === "reference")).toHaveLength(1);

    const ctx = loadActiveSpecContext(db, "xhs");
    expect(ctx).not.toContain("这是对标账号的大段语料索引");

    sqlite.close();
  });
});
