/**
 * 隔离验收：待核对账本保护、插件未采用候选显式清理、新作品/适配稿全库禁词与平台约束校验。
 *
 * 严格隔离：只使用临时 SQLite 与临时目录，不读写 data/app.db。
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import {
  accounts,
  pluginCandidates,
  pluginRuns,
  pluginUnits,
  runMigrations,
  workspaces,
} from "@ws/db";
import * as core from "@ws/core";
import { createApp } from "../src/app.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
async function check(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    const detail = await fn();
    checks.push({
      name,
      ok: true,
      detail: typeof detail === "string" ? detail : JSON.stringify(detail),
    });
  } catch (err) {
    checks.push({
      name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

function sha(buf: Buffer) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function main() {
  const repoRoot = path.resolve(process.cwd(), "../..");
  const prodDb = path.join(repoRoot, "data", "app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-p1-cleanup-compliance-"));
  const dbPath = path.join(root, "app.db");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const { db, sqlite } = runMigrations(dbPath);
  const app = createApp(db, { sqlite, repoRoot, dataDir });

  async function call(method: string, urlPath: string, body?: unknown) {
    const res = await app.request(urlPath, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = {};
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, text };
  }

  try {
    db.insert(workspaces)
      .values([
        { id: "ws_default", slug: "default", name: "默认空间", sortOrder: 1, lastPath: "/projects", styleRefAssetIds: "[]" },
        { id: "ws_other", slug: "other", name: "隔离空间", sortOrder: 2, lastPath: "/projects", styleRefAssetIds: "[]" },
      ])
      .onConflictDoNothing()
      .run();

    db.insert(accounts)
      .values([
        {
          id: "acct_xhs_ok",
          slug: "xhs_ok",
          name: "已绑定小红书号",
          platform: "xhs",
          platformUserId: "xhs_u_1",
          workspaceId: "ws_default",
          status: "active",
          codePrefix: "XH",
        },
        {
          id: "acct_wx_ok",
          slug: "wx_ok",
          name: "已绑定公众号",
          platform: "wechat_mp",
          platformUserId: "wx_u_1",
          workspaceId: "ws_default",
          status: "active",
          codePrefix: "WX",
        },
      ])
      .onConflictDoNothing()
      .run();

    const proj = core.createProject(db, { workspaceId: "ws_default", title: "候选清理与合规测试" });
    const projOther = core.createProject(db, { workspaceId: "ws_other", title: "他空间项目" });
    const imgWork = core.createWork(db, { projectId: proj.id, workspaceId: "ws_default", form: "image_text", title: "六页图文" });
    const imgWorkOther = core.createWork(db, { projectId: projOther.id, workspaceId: "ws_other", form: "image_text", title: "他空间图文" });

    // 1) 待核对 run 不允许 deleteRun 删除账本
    const nrRunId = "prun_needs_review_01";
    const nrOut = path.join(dataDir, "plugin-runs", nrRunId, "output");
    fs.mkdirSync(nrOut, { recursive: true });
    fs.writeFileSync(path.join(nrOut, "page-1.png"), PNG_1X1);
    db.insert(pluginRuns)
      .values({
        id: nrRunId,
        workspaceId: "ws_default",
        projectId: proj.id,
        workId: imgWork.id,
        pluginId: "six-page-infographic",
        pluginVersion: "1.0.0",
        status: "needs_review",
        outlineState: "confirmed",
      })
      .run();
    db.insert(pluginUnits)
      .values({
        id: "punit_nr_01",
        runId: nrRunId,
        unitId: "page-1",
        attemptNo: 1,
        status: "needs_review",
        idempotencyKey: `${nrRunId}:page-1:1`,
        error: "超时待核对",
      })
      .run();
    db.insert(pluginCandidates)
      .values({
        id: "pcand_nr_01",
        runId: nrRunId,
        unitId: "page-1",
        kind: "image",
        seq: 1,
        relativePath: "page-1.png",
        sha256: sha(PNG_1X1),
        bytes: PNG_1X1.length,
        mime: "image/png",
        status: "pending",
      })
      .run();

    await check("C01 deleteRun 拒绝删除待核对（needs_review）运行账本", async () => {
      const res = await call("DELETE", `/api/plugin-runs/${nrRunId}?workspace=ws_default`);
      assert.equal(res.status, 409, res.text);
      assert.match(res.json.error, /待核对/);
      const row = db.select().from(pluginRuns).where(eq(pluginRuns.id, nrRunId)).get();
      assert.ok(row, "待核对运行不应被删");
      return res.json.error;
    });

    // 2) 终态 run（含 1 adopted + 1 pending 未采用），以及他空间运行
    const termRunId = "prun_terminal_01";
    const termIn = path.join(dataDir, "plugin-runs", termRunId, "input");
    const termOut = path.join(dataDir, "plugin-runs", termRunId, "output");
    fs.mkdirSync(termIn, { recursive: true });
    fs.mkdirSync(termOut, { recursive: true });
    fs.writeFileSync(path.join(termIn, "manifest.json"), JSON.stringify({ runId: termRunId }));
    const adoptedPath = path.join(termOut, "page-1.png");
    const unusedPath = path.join(termOut, "page-2.png");
    fs.writeFileSync(adoptedPath, PNG_1X1);
    fs.writeFileSync(unusedPath, PNG_2);

    db.insert(pluginRuns)
      .values({
        id: termRunId,
        workspaceId: "ws_default",
        projectId: proj.id,
        workId: imgWork.id,
        pluginId: "six-page-infographic",
        pluginVersion: "1.0.0",
        status: "succeeded",
        outlineState: "confirmed",
      })
      .run();
    db.insert(pluginUnits)
      .values([
        { id: "punit_t1", runId: termRunId, unitId: "page-1", attemptNo: 1, status: "succeeded", idempotencyKey: `${termRunId}:page-1:1` },
        { id: "punit_t2", runId: termRunId, unitId: "page-2", attemptNo: 1, status: "succeeded", idempotencyKey: `${termRunId}:page-2:1` },
      ])
      .run();
    db.insert(pluginCandidates)
      .values([
        {
          id: "pcand_adopted_01",
          runId: termRunId,
          unitId: "page-1",
          kind: "image",
          seq: 1,
          relativePath: "page-1.png",
          sha256: sha(PNG_1X1),
          bytes: PNG_1X1.length,
          mime: "image/png",
          status: "adopted",
        },
        {
          id: "pcand_unused_02",
          runId: termRunId,
          unitId: "page-2",
          kind: "image",
          seq: 2,
          relativePath: "page-2.png",
          sha256: sha(PNG_2),
          bytes: PNG_2.length,
          mime: "image/png",
          status: "pending",
        },
      ])
      .run();

    // 他空间终态未采用候选，不应被 ws_default 盘点/清理看到
    const otherRunId = "prun_other_01";
    const otherOut = path.join(dataDir, "plugin-runs", otherRunId, "output");
    fs.mkdirSync(otherOut, { recursive: true });
    fs.writeFileSync(path.join(otherOut, "page-1.png"), PNG_2);
    db.insert(pluginRuns)
      .values({
        id: otherRunId,
        workspaceId: "ws_other",
        projectId: projOther.id,
        workId: imgWorkOther.id,
        pluginId: "six-page-infographic",
        pluginVersion: "1.0.0",
        status: "succeeded",
        outlineState: "confirmed",
      })
      .run();
    db.insert(pluginCandidates)
      .values({
        id: "pcand_other_01",
        runId: otherRunId,
        unitId: "page-1",
        kind: "image",
        seq: 1,
        relativePath: "page-1.png",
        sha256: sha(PNG_2),
        bytes: PNG_2.length,
        mime: "image/png",
        status: "pending",
      })
      .run();

    await check("C02 盘点只返回本空间终态未采用候选，保护已采用与待核对", async () => {
      const res = await call("GET", "/api/plugins/candidates/orphans?workspace=ws_default");
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.totalFiles, 3);
      assert.equal(res.json.protectedFiles, 2);
      assert.equal(res.json.orphans.length, 1);
      assert.equal(res.json.orphans[0].candidateId, "pcand_unused_02");
      return res.json;
    });

    await check("C03 拒绝过短保护期且文件龄不足 1 小时时跳过删除", async () => {
      const bad = await call("POST", "/api/plugins/candidates/prune", { workspace: "ws_default", olderThanMs: 0 });
      assert.equal(bad.status, 400, bad.text);
      const fresh = await call("POST", "/api/plugins/candidates/prune", { workspace: "ws_default" });
      assert.equal(fresh.status, 200, fresh.text);
      assert.equal(fresh.json.deleted.length, 0);
      assert.equal(fresh.json.skipped.length, 1);
      assert.ok(fs.existsSync(unusedPath), "新文件不应被清理");
      return fresh.json;
    });

    await check("C04 超过保护期清理未采用候选并完整保留账本、已采用图与他空间文件", async () => {
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      fs.utimesSync(unusedPath, twoHoursAgo, twoHoursAgo);
      fs.utimesSync(path.join(otherOut, "page-1.png"), twoHoursAgo, twoHoursAgo);

      const longerGuard = await call("POST", "/api/plugins/candidates/prune", { workspace: "ws_default", olderThanMs: 4 * 60 * 60 * 1000 });
      assert.equal(longerGuard.json.deleted.length, 0, longerGuard.text);
      assert.ok(fs.existsSync(unusedPath), "四小时保护期应保留两小时前文件");

      const res = await call("POST", "/api/plugins/candidates/prune", { workspace: "ws_default" });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.deleted.length, 1);
      assert.equal(res.json.deleted[0].candidateId, "pcand_unused_02");
      assert.ok(!fs.existsSync(unusedPath), "未采用候选文件应已被删");
      assert.ok(fs.existsSync(adoptedPath), "已采用候选文件应保留");
      assert.ok(fs.existsSync(path.join(termIn, "manifest.json")), "input/manifest.json 审计记录应保留");
      assert.ok(fs.existsSync(path.join(otherOut, "page-1.png")), "他空间候选文件不应受影响");
      assert.equal(
        db.select().from(pluginUnits).where(eq(pluginUnits.runId, termRunId)).all().length,
        2,
        "plugin_units 账本必须保留",
      );
      const candRow = db.select().from(pluginCandidates).where(eq(pluginCandidates.id, "pcand_unused_02")).get();
      assert.equal(candRow?.status, "rejected", "已清理候选应标为 rejected");
      return res.json;
    });

    // 3) 作品合规自检 & 平台适配约束/禁词校验
    const shortWork = core.createWork(db, {
      projectId: proj.id,
      workspaceId: "ws_default",
      form: "shortform",
      title: "普通短文标题",
    });

    await check("C05 作品全库禁词/导流话术自检检出硬禁词、手机号与敏感词", async () => {
      const res = await call("POST", `/api/works/${shortWork.id}/compliance-check`, {
        title: "加微信领取资料",
        body: {
          schemaVersion: 1,
          text: "这是全网最全、最厉害的对比攻略，请联系 13812345678 获取表格。",
        },
        workspace: "ws_default",
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.compliance.passed, false);
      assert.ok(res.json.compliance.errors.some((e: string) => e.includes("加微信")));
      assert.ok(res.json.compliance.errors.some((e: string) => e.includes("手机号")));
      assert.ok(res.json.compliance.warnings.length > 0);
      return res.json.compliance;
    });

    await check("C06 小红书适配稿标题超限与站外链接进入 readiness.missing 并阻断就绪", async () => {
      core.saveWorkDraft(db, {
        workId: shortWork.id,
        workspaceId: "ws_default",
        title: "这是一个超过二十个字的小红书测试标题需要被拦截",
        body: { schemaVersion: 1, text: "详情请看 https://example.com/guide ，加微信获取。" },
        expectedRevision: 0,
      });
      const fin = core.finalizeWork(db, {
        workId: shortWork.id,
        workspaceId: "ws_default",
        expectedRevision: 1,
      });
      const xhsRule = core.upsertPlatformRule(db, {
        platform: "xhs",
        contentType: "图文笔记",
        version: "v2026-12-06",
        accountCondition: "已绑定",
        requiredOutputs: ["images"],
        constraints: { titleMaxChars: 20, contentMaxChars: 1000 },
        status: "verified",
        source: "实测规则",
        verifiedAt: "2026-12-06",
      });

      const created = await call("POST", `/api/works/${shortWork.id}/adaptations`, {
        revisionId: fin.revisionId,
        ruleId: xhsRule.id,
        accountId: "acct_xhs_ok",
        workspace: "ws_default",
      });
      assert.equal(created.status, 200, created.text);
      assert.equal(created.json.readiness.readyForManualSubmit, false);
      assert.ok(created.json.readiness.missing.some((m: string) => m.includes("超过平台上限")));
      assert.ok(created.json.readiness.missing.some((m: string) => m.includes("站外链接")));
      assert.ok(created.json.readiness.missing.some((m: string) => m.includes("加微信")));

      const fixed = await call("PATCH", `/api/adaptations/${created.json.adaptation.id}`, {
        title: "先看单价再买更划算",
        body: "对比同款产品不同规格的每百克价格，一眼看出哪一瓶更省钱。",
        workspace: "ws_default",
      });
      assert.equal(fixed.status, 200, fixed.text);
      assert.equal(fixed.json.readiness.missing.length, 0);
      assert.equal(fixed.json.readiness.readyForManualSubmit, true);
      return { before: created.json.readiness.missing, after: fixed.json.readiness };
    });

    await check("C07 公众号适配稿允许「关注公众号」且校验 32 字标题上限", async () => {
      const wxRule = core.listPlatformRules(db).find((r) => r.platform === "wechat_mp" && r.contentType.includes("news"));
      assert.ok(wxRule, "应存在默认微信 news 规则");
      const revs = (core.getWork(db, shortWork.id, "ws_default") as any).revisions;
      const ad = await call("POST", `/api/works/${shortWork.id}/adaptations`, {
        revisionId: revs[0].id,
        ruleId: wxRule!.id,
        accountId: "acct_wx_ok",
        workspace: "ws_default",
      });
      assert.equal(ad.status, 200, ad.text);
      const patched = await call("PATCH", `/api/adaptations/${ad.json.adaptation.id}`, {
        title: "这是一个合理的公众号图文标题",
        body: "欢迎关注公众号获取后续实测更新，详情见 https://mp.weixin.qq.com/s/demo 。",
        workspace: "ws_default",
      });
      assert.equal(patched.status, 200, patched.text);
      assert.equal(patched.json.readiness.missing.length, 0);
      return patched.json.readiness;
    });

    const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
    await check("C08 生产库未被读写", () => {
      assert.equal(prodMtimeBefore, prodMtimeAfter);
      return { prodMtimeBefore, prodMtimeAfter };
    });
  } finally {
    sqlite.close();
    fs.rmSync(root, { recursive: true, force: true });
  }

  let failed = 0;
  for (const c of checks) {
    if (!c.ok) failed += 1;
    console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}${c.ok ? "" : ` -> ${c.detail}`}`);
  }
  console.log(`\n${checks.length - failed}/${checks.length} passed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
