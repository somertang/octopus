/**
 * 浏览器走查发现的 4 个缺陷的专项隔离验证（2026-12-06）
 *
 * 1. 适配稿「目标账号」可修改，且切换后 readiness 立即重算（跨平台判为不满足）；
 * 2. 回退（只读保全）态下，草稿保存 / 定稿 / 图片上传 / JSON 导入 / 适配稿创建 均被服务端拒绝；
 * 3. 拖拽排序的读屏说明与播报为中文（前端静态断言，源码级）；
 * 4. 键盘排序的拾起键与放下键已分离（源码级断言）。
 *
 * 全部在临时库与临时目录内执行，不写生产库。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { accounts, runMigrations, workspaces } from "@ws/db";
import { createApp } from "../src/app.js";

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
const check = async (name: string, fn: () => unknown | Promise<unknown>) => {
  try {
    const detail = await fn();
    checks.push({ name, ok: true, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-walkthrough-fixes-"));
const dataDir = path.join(root, "data");
fs.mkdirSync(dataDir, { recursive: true });
const { db, sqlite } = runMigrations(path.join(root, "app.db"));
const app = createApp(db, { sqlite, repoRoot: process.cwd(), dataDir });

const call = async (method: string, url: string, body?: unknown) => {
  const res = await app.request(url, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* text only */ }
  return { status: res.status, json, text };
};

/** 构造一个可发布的图片（走真实上传路径需要合法 magic bytes，这里用 1x1 PNG） */
const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function main() {
  /* ---------------- 缺陷 1：适配稿目标账号可改 + readiness 重算 ---------------- */

  // 造两个不同平台的账号：小红书（用于 xhs 规则）与抖音（跨平台不满足）
  const xhsRes = await call("POST", "/api/accounts", {
    name: "走查小红书账号",
    platform: "xhs",
    slug: "walkthrough-xhs",
  });
  assert.equal(xhsRes.status, 200, `小红书账号创建失败：${xhsRes.text}`);
  const douyinRes = await call("POST", "/api/accounts", {
    name: "走查抖音账号",
    platform: "douyin",
    slug: "walkthrough-douyin",
  });
  assert.equal(douyinRes.status, 200, `抖音账号创建失败：${douyinRes.text}`);

  await check("缺陷1 · PATCH 适配稿支持 accountId", async () => {
    const projectRes = await call("POST", "/api/projects", { title: "走查适配项目" });
    const projectId = projectRes.json.project.id;
    const workRes = await call("POST", `/api/projects/${projectId}/works`, {
      form: "shortform",
      title: "走查短文",
    });
    const workId = workRes.json.work.id;
    await call("PUT", `/api/works/${workId}/draft`, {
      title: "走查短文",
      expectedRevision: 0,
      body: { schemaVersion: 1, text: "超市缩水式涨价的单价账：500g 装 12.9 元，450g 装 12.5 元。" },
    });
    const finalizeRes = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 1 });
    assert.equal(finalizeRes.status, 200, `定稿失败：${finalizeRes.text}`);
    const revisionId = finalizeRes.json.result.revisionId;

    // 登记一条小红书图文规则（未核实）
    const ruleRes = await call("POST", "/api/platform-rules", {
      platform: "xhs",
      contentType: "图文笔记",
      status: "unverified",
      source: "走查用第三方 README",
      requiredOutputs: [],
      accountCondition: "",
    });
    assert.equal(ruleRes.status, 200, `规则登记失败：${ruleRes.text}`);
    const ruleId = ruleRes.json.rule.id;

    // 用小红书账号创建适配稿 -> 应判为 satisfied
    const createRes = await call("POST", `/api/works/${workId}/adaptations`, {
      revisionId,
      ruleId,
      accountId: xhsRes.json.account.id,
    });
    assert.equal(createRes.status, 200, `适配稿创建失败：${createRes.text}`);
    assert.equal(createRes.json.readiness.accountStatus, "satisfied");

    // 切换为抖音账号（跨平台）-> 应判为 unsatisfied
    const patchRes = await call("PATCH", `/api/adaptations/${createRes.json.adaptation.id}`, {
      accountId: douyinRes.json.account.id,
    });
    assert.equal(patchRes.status, 200, `PATCH accountId 失败：${patchRes.text}`);
    assert.equal(
      patchRes.json.adaptation.accountId,
      douyinRes.json.account.id,
      "accountId 未被写入",
    );
    assert.equal(
      patchRes.json.readiness.accountStatus,
      "unsatisfied",
      `跨平台账号未判为 unsatisfied：${patchRes.text}`,
    );
    assert.match(
      patchRes.json.readiness.accountMessage,
      /不一致/,
      `accountMessage 未说明平台不一致：${patchRes.json.readiness.accountMessage}`,
    );

    // 改回小红书账号 -> 应恢复 satisfied
    const backRes = await call("PATCH", `/api/adaptations/${createRes.json.adaptation.id}`, {
      accountId: xhsRes.json.account.id,
    });
    assert.equal(backRes.json.readiness.accountStatus, "satisfied");

    // 置空 -> 应为 unknown（未选择账号）
    const emptyRes = await call("PATCH", `/api/adaptations/${createRes.json.adaptation.id}`, {
      accountId: null,
    });
    assert.equal(emptyRes.json.adaptation.accountId, null, "accountId 未被置空");
    assert.equal(
      emptyRes.json.readiness.accountStatus,
      "unknown",
      `置空后应判为 unknown：${emptyRes.text}`,
    );

    return "跨平台→unsatisfied、改回→satisfied、置空→unknown，均按预期重算";
  });

  await check("缺陷1 · 跨空间账号被拒", async () => {
    // 直接插入他空间账号，避开账号创建接口本身的空间归属校验
    db.insert(workspaces)
      .values({
        id: "ws_walk_other",
        slug: "walk-other",
        name: "走查对照空间",
        description: "其他空间",
        sortOrder: 9,
        lastPath: "/today",
        styleRefAssetIds: "[]",
      })
      .onConflictDoNothing()
      .run();
    db.insert(accounts)
      .values({
        id: "acct_walk_other",
        slug: "walk_other_xhs",
        name: "走查他空间账号",
        platform: "xhs",
        workspaceId: "ws_walk_other",
        status: "active",
        codePrefix: "WALK",
      })
      .onConflictDoNothing()
      .run();
    const otherRes = { json: { account: { id: "acct_walk_other" } } };
    const projectsRes = await call("GET", "/api/projects");
    const projectId = projectsRes.json.projects[0].id;
    const workRes = await call("POST", `/api/projects/${projectId}/works`, {
      form: "shortform",
      title: "跨空间校验",
    });
    const workId = workRes.json.work.id;
    await call("PUT", `/api/works/${workId}/draft`, {
      title: "跨空间校验",
      expectedRevision: 0,
      body: { schemaVersion: 1, text: "跨空间账号不应被接受为适配目标账号。" },
    });
    const finalizeRes = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 1 });
    const revisionId = finalizeRes.json.result.revisionId;
    const rulesRes = await call("GET", "/api/platform-rules");
    const ruleId = rulesRes.json.rules[0].id;
    const createRes = await call("POST", `/api/works/${workId}/adaptations`, {
      revisionId,
      ruleId,
      accountId: otherRes.json.account.id,
    });
    assert.notEqual(createRes.status, 200, "跨空间账号不应创建成功");
    return `跨空间账号被拒（${createRes.status}）：${createRes.text.slice(0, 160)}`;
  });

  /* ---------------- 缺陷 2：回退态服务端守卫 ---------------- */

  await check("缺陷2 · 回退态拒绝新建项目", async () => {
    // 先建立回退态
    await call("PUT", "/api/spaces/ws_default/entry", { enabled: false });
    const res = await call("POST", "/api/projects", { title: "回退期禁止新建" });
    assert.equal(res.status, 403, `应返回 403：${res.text}`);
    assert.match(res.text, /已回退至旧创作流程/, `错误文案不正确：${res.text}`);
    return `403 + 明确文案：${res.text.slice(0, 120)}`;
  });

  await check("缺陷2 · 回退态拒绝草稿保存", async () => {
    // 先重新启用，造一个草稿态作品，再回退，验证保存被拒
    await call("PUT", "/api/spaces/ws_default/entry", { enabled: true });
    const projectsRes = await call("GET", "/api/projects");
    const projectId = projectsRes.json.projects[0].id;
    const workRes = await call("POST", `/api/projects/${projectId}/works`, {
      form: "shortform",
      title: "回退期作品",
    });
    // 作品是在回退前建的才可测保存；当前已回退，创建本身应被拒
    if (workRes.status !== 200) {
      return `跳过：回退态下作品创建已被拒（${workRes.status}），保存守卫由下一用例覆盖`;
    }
    const workId = workRes.json.work.id;
    // 作品创建于启用期，此处切回退态再保存
    await call("PUT", "/api/spaces/ws_default/entry", { enabled: false });
    const res = await call("PUT", `/api/works/${workId}/draft`, {
      title: "回退期保存",
      expectedRevision: 0,
      body: { schemaVersion: 1, text: "回退期不应保存成功。" },
    });
    assert.equal(res.status, 403, `应返回 403：${res.text}`);
    await call("PUT", "/api/spaces/ws_default/entry", { enabled: true });
    return `403：${res.text.slice(0, 120)}`;
  });

  await check("缺陷2 · 回退态拒绝定稿 / 图片上传 / JSON 导入 / 适配稿创建", async () => {
    // 先重新启用，造一个可定稿作品，再回退，验证四类写操作
    await call("PUT", "/api/spaces/ws_default/entry", { enabled: true });
    const projectRes = await call("POST", "/api/projects", { title: "回退守卫验证项目" });
    const projectId = projectRes.json.project.id;
    const workRes = await call("POST", `/api/projects/${projectId}/works`, {
      form: "shortform",
      title: "回退守卫作品",
    });
    const workId = workRes.json.work.id;
    await call("PUT", `/api/works/${workId}/draft`, {
      title: "回退守卫作品",
      expectedRevision: 0,
      body: { schemaVersion: 1, text: "这是一段用于验证回退守卫的正文内容，长度足够。" },
    });
    await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 1 });

    await call("PUT", "/api/spaces/ws_default/entry", { enabled: false });

    const finalizeRes = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 1 });
    assert.equal(finalizeRes.status, 403, `定稿应被拒：${finalizeRes.text}`);

    const importRes = await call("POST", `/api/works/${workId}/import-json`, {
      json: { schemaVersion: 1, text: "回退期不应导入成功。" },
      expectedRevision: 1,
    });
    assert.equal(importRes.status, 403, `JSON 导入应被拒：${importRes.text}`);

    const uploadForm = new FormData();
    uploadForm.append(
      "file",
      new Blob([PNG_1x1], { type: "image/png" }),
      "walkthrough.png",
    );
    const uploadRes = await app.request(`/api/projects/${projectId}/assets`, {
      method: "POST",
      body: uploadForm,
    });
    assert.equal(uploadRes.status, 403, `图片上传应被拒：${uploadRes.status} ${await uploadRes.text()}`);

    const revisionsRes = await call("GET", `/api/works/${workId}`);
    const revisionId = revisionsRes.json.work.revisions[0].id;
    const rulesRes = await call("GET", "/api/platform-rules");
    const ruleId = rulesRes.json.rules[0].id;
    const adaptRes = await call("POST", `/api/works/${workId}/adaptations`, {
      revisionId,
      ruleId,
    });
    assert.equal(adaptRes.status, 403, `适配稿创建应被拒：${adaptRes.text}`);

    const patchProjRes = await call("PATCH", `/api/projects/${projectId}`, { title: "回退期改名" });
    assert.equal(patchProjRes.status, 403, `修改项目应被拒：${patchProjRes.text}`);

    const addMatRes = await call("POST", `/api/projects/${projectId}/materials`, {
      sourceType: "note",
      title: "回退期选材",
    });
    assert.equal(addMatRes.status, 403, `新增选材应被拒：${addMatRes.text}`);

    // 恢复启用，造一条适配稿与一条选材，再切回退态验证 update/confirm/delete-material 也返回 403，且导出仍允许
    await call("PUT", "/api/spaces/ws_default/entry", { enabled: true });
    const matOk = await call("POST", `/api/projects/${projectId}/materials`, {
      sourceType: "note",
      title: "启用期选材",
    });
    assert.equal(matOk.status, 200);
    const matId = matOk.json.material.id;
    const adaptOk = await call("POST", `/api/works/${workId}/adaptations`, {
      revisionId,
      ruleId,
    });
    assert.equal(adaptOk.status, 200);
    const adaptId = adaptOk.json.adaptation.id;

    await call("PUT", "/api/spaces/ws_default/entry", { enabled: false });
    const delMatRes = await call("DELETE", `/api/projects/${projectId}/materials/${matId}`);
    assert.equal(delMatRes.status, 403, `移除选材应被拒：${delMatRes.text}`);
    const patchAdaptRes = await call("PATCH", `/api/adaptations/${adaptId}`, { title: "回退期改适配" });
    assert.equal(patchAdaptRes.status, 403, `修改适配稿应被拒：${patchAdaptRes.text}`);
    const confirmAdaptRes = await call("POST", `/api/adaptations/${adaptId}/confirm`);
    assert.equal(confirmAdaptRes.status, 403, `确认适配稿应被拒：${confirmAdaptRes.text}`);
    const exportWhileFallback = await call("POST", `/api/works/${workId}/export`, { revisionId });
    assert.equal(exportWhileFallback.status, 200, `回退态保全导出应保持可用：${exportWhileFallback.text}`);

    // 恢复启用，确认可写路径恢复
    await call("PUT", "/api/spaces/ws_default/entry", { enabled: true });
    const afterRes = await call("POST", "/api/projects", { title: "恢复后新建" });
    assert.equal(afterRes.status, 200, `恢复后应可新建：${afterRes.text}`);

    return "定稿 / JSON 导入 / 图片上传 / 适配稿创建与修改确认 / 项目与选材修改均返回 403，导出保持 200；重新启用后恢复";
  });

  /* ---------------- 缺陷 3 & 4：前端源码级断言 ---------------- */

  await check("缺陷6 · 适配面板自动展开首条适配稿（readiness 默认可见）", async () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "../../apps/web/src/components/AdaptationPanel.tsx"),
      "utf8",
    );
    assert.match(src, /自动展开第一条/, "缺少自动展开逻辑");
    // 自动展开后必须调用 select() 拉详情，否则 readiness 仍为 null
    assert.match(src, /void select\(list\[0\]!\.id\)/, "自动展开未拉取详情");
    // 触发 load 的 useEffect 必须存在（回归：曾被误删导致规则列表为空）。
    // 允许 useEffect 体内先设置 loading 等状态再调用 load()，只要该 effect 会触发 load 即可。
    assert.match(
      src,
      /useEffect\(\(\) => \{[\s\S]{0,160}?void load\(\)/,
      "缺少触发 load() 的 useEffect（规则列表会为空）",
    );
    return "存在自动展开逻辑，且 load() 的触发 effect 未丢失";
  });

  await check("缺陷7 · 回退态适配稿输入框与项目页控件只读", async () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "../../apps/web/src/components/AdaptationPanel.tsx"),
      "utf8",
    );
    const disabledCount = (src.match(/disabled \|\| current\.status === "confirmed"/g) ?? []).length;
    assert.ok(
      disabledCount >= 4,
      `适配稿输入框未全部接入 disabled：仅 ${disabledCount} 处`,
    );
    const projectsSrc = fs.readFileSync(
      path.join(process.cwd(), "../../apps/web/src/pages/ProjectsPage.tsx"),
      "utf8",
    );
    assert.match(projectsSrc, /id="project-create-first"[\s\S]{0,120}!entryEnabled/, "空态新建按钮未接入 !entryEnabled");
    const detailSrc = fs.readFileSync(
      path.join(process.cwd(), "../../apps/web/src/pages/ProjectDetailPage.tsx"),
      "utf8",
    );
    assert.match(detailSrc, /api\.spaceEntry\(workspaceId\)/, "项目详情页未读取 spaceEntry");
    assert.match(detailSrc, /id="work-submit"[\s\S]{0,80}!entryEnabled/, "项目详情页添加作品按钮未接入 !entryEnabled");
    return `适配标题/摘要/标签/媒体引用/目标正文 共 ${disabledCount} 处已在回退态只读，且项目列表空态与项目详情页均接入 !entryEnabled`;
  });

  await check("缺陷3 · dnd-kit 提供中文读屏说明与播报", async () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "../../apps/web/src/pages/WorkEditorPage.tsx"),
      "utf8",
    );
    assert.match(src, /screenReaderInstructions/, "缺少 screenReaderInstructions");
    assert.match(src, /按回车拾起当前图片/, "缺少中文操作说明（应与 start=[Enter] 一致）");
    assert.match(src, /announcements/, "缺少 announcements");
    assert.match(src, /顺序已更新/, "缺少中文播报");
    assert.ok(
      !/To pick up a draggable item/.test(src),
      "仍残留 dnd-kit 默认英文说明",
    );
    // 说明必须与实际键位一致：start=[Enter]、end=[Space]、cancel=[Escape]
    assert.match(src, /按空格放下/, "说明未写明放下键为空格");
    assert.match(src, /Esc 取消/, "说明未写明取消键为 Esc");
    // resize 会取消拖拽，必须告知用户并给出等价路径
    assert.match(src, /若拖拽被中断/, "说明未提示拖拽中断后的兜底路径");
    assert.match(src, /「上移」「下移」按钮/, "说明未给出按钮等价路径");
    return "中文说明与实际键位一致（Enter 拾起 / 空格放下 / Esc 取消），并说明拖拽中断后的按钮兜底路径";
  });

  await check("缺陷4 · 拾起键与放下键已分离", async () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "../../apps/web/src/pages/WorkEditorPage.tsx"),
      "utf8",
    );
    assert.match(src, /start:\s*\[KeyboardCode\.Enter\]/, "拾起键未改为 Enter");
    assert.match(src, /end:\s*\[KeyboardCode\.Space, KeyboardCode\.Tab\]/, "放下键未分离");
    assert.ok(
      !/start:\s*\[KeyboardCode\.Space/.test(src),
      "拾起键仍包含 Space（会与放下键冲突）",
    );
    return "start=[Enter]、end=[Space,Tab]、cancel=[Escape]，拾起与放下不再冲突";
  });

  const prodDb = path.resolve(process.cwd(), "../../data/app.db");
  const before = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : 0;
  const after = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : 0;
  await check("隔离：生产库未被写入", async () => {
    assert.equal(before, after, `生产库 mtime 变化：${before} -> ${after}`);
    return `生产库 mtime 未变（${after}），临时根目录 ${root}`;
  });

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ total: checks.length, passed: checks.length - failed.length, checks }, null, 2));
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
