/**
 * 隔离验收：插件真实生图有限并发、needs_review 防重发、适配包原子导出与对账、前端交互补全与仓库卫生。
 *
 * 严格隔离：只使用临时 SQLite、临时目录与本机回环 HTTP mock 网关，不读写 data/app.db。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import {
  accounts,
  assets,
  catalogModels,
  modelGateways,
  pluginCandidates,
  pluginUnits,
  runMigrations,
  workspaces,
} from "@ws/db";
import * as core from "@ws/core";
import { createApp } from "../src/app.js";

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_1X1 = Buffer.from(PNG_1X1_B64, "base64");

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

async function main() {
  const repoRoot = path.resolve(process.cwd(), "../..");
  const prodDb = path.join(repoRoot, "data", "app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-p1-conc-atomic-"));
  const dbPath = path.join(root, "app.db");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(path.join(dataDir, "assets", "ip"), { recursive: true });
  const { db, sqlite } = runMigrations(dbPath);

  let inFlight = 0;
  let maxInFlight = 0;
  let totalGatewayCalls = 0;
  let delayMs = 160;
  let onRequest: (() => void) | null = null;

  const server = http.createServer((req, res) => {
    if (req.url === "/v1/images/generations" && req.method === "POST") {
      totalGatewayCalls += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      onRequest?.();
      setTimeout(() => {
        inFlight -= 1;
        res.writeHead(200, {
          "Content-Type": "application/json",
          "x-request-id": `rid_mock_${totalGatewayCalls}`,
        });
        res.end(
          JSON.stringify({
            id: `img_mock_${totalGatewayCalls}`,
            data: [{ b64_json: PNG_1X1_B64, mime_type: "image/png" }],
          }),
        );
      }, delayMs);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert(address && typeof address === "object");
  const gatewayBase = `http://127.0.0.1:${address.port}/v1`;

  try {
    db.insert(workspaces)
      .values({
        id: "ws_default",
        slug: "default",
        name: "默认空间",
        sortOrder: 1,
        lastPath: "/projects",
        styleRefAssetIds: "[]",
      })
      .onConflictDoNothing()
      .run();
    db.insert(accounts)
      .values({
        id: "acct_xhs_ok",
        slug: "xhs_ok",
        name: "小红书账号",
        platform: "xhs",
        platformUserId: "xhs_1",
        workspaceId: "ws_default",
        status: "active",
        codePrefix: "XH",
      })
      .onConflictDoNothing()
      .run();
    db.insert(modelGateways)
      .values({
        id: "gw_mock",
        name: "回环测试网关",
        baseUrl: gatewayBase,
        apiKey: "sk-test-secret",
        isDefault: true,
        enabled: true,
      })
      .onConflictDoNothing()
      .run();
    db.insert(catalogModels)
      .values({
        key: "mock/image-1",
        gatewayId: "gw_mock",
        modelId: "mock-image",
        displayName: "Mock Image",
        category: "image",
        provider: "mock",
        supportsImageInput: true,
      })
      .onConflictDoNothing()
      .run();

    const charRel = "assets/ip/char.png";
    fs.writeFileSync(path.join(dataDir, charRel), PNG_1X1);
    db.insert(assets)
      .values({
        id: "asset_char_1",
        kind: "ip_ref",
        path: charRel,
        accountId: "acct_xhs_ok",
        provenance: "{}",
      })
      .run();

    const proj = core.createProject(db, { workspaceId: "ws_default", title: "并发与原子导出测试" });
    const mat = core.addProjectMaterial(db, {
      projectId: proj.id,
      workspaceId: "ws_default",
      sourceType: "note",
      title: "选材 A",
      excerpt: "用于并发测试的选材摘要",
    });
    const imgWork = core.createWork(db, {
      projectId: proj.id,
      workspaceId: "ws_default",
      form: "image_text",
      title: "六页并发图文",
    });

    core.setPluginEnabled(db, "six-page-infographic", true);
    core.setPluginProvider(db, "six-page-infographic", "real", "mock/image-1");

    await check("P01 real 模式有限并发执行 6 页并显著快于串行", async () => {
      const created = core.createPluginRun({
        db,
        workspaceId: "ws_default",
        workId: imgWork.id,
        pluginId: "six-page-infographic",
        materialIds: [mat.id],
        characterAssetIds: ["asset_char_1"],
        dataDir,
      });
      await core.runOutline(db, created.run.id, "ws_default", dataDir);
      core.confirmOutline(db, created.run.id, "ws_default");

      maxInFlight = 0;
      totalGatewayCalls = 0;
      const t0 = Date.now();
      const finished = await core.executeRun(db, created.run.id, "ws_default", dataDir);
      const elapsed = Date.now() - t0;

      assert.equal(finished.run.status, "succeeded");
      assert.equal(totalGatewayCalls, 6);
      assert.equal(maxInFlight, 2);
      assert.equal(finished.candidates.filter((c) => c.kind === "image").length, 6);
      // 6 * 160ms 串行约 960ms，2 并发约 480ms
      assert.ok(elapsed < 850, `并发耗时异常偏高: ${elapsed}ms`);
      return { elapsedMs: elapsed, maxInFlight, totalGatewayCalls };
    });

    await check("P02 存在 needs_review 单元时 executeRun 拒绝重复发起", async () => {
      const r = core.createPluginRun({
        db,
        workspaceId: "ws_default",
        workId: imgWork.id,
        pluginId: "six-page-infographic",
        materialIds: [mat.id],
        characterAssetIds: ["asset_char_1"],
        dataDir,
      });
      await core.runOutline(db, r.run.id, "ws_default", dataDir);
      core.confirmOutline(db, r.run.id, "ws_default");
      db.insert(pluginUnits)
        .values({
          id: "punit_nr_1",
          runId: r.run.id,
          unitId: "page-1",
          attemptNo: 1,
          status: "needs_review",
          error: "超时待核对",
        })
        .run();

      const beforeCalls = totalGatewayCalls;
      let blockedCode = "";
      try {
        await core.executeRun(db, r.run.id, "ws_default", dataDir);
      } catch (err) {
        if (err instanceof core.PluginError) blockedCode = err.code;
      }
      assert.equal(blockedCode, "needs_review");
      assert.equal(totalGatewayCalls, beforeCalls);
      return { blockedCode };
    });

    await check("P03 并发执行中途 cancelRun 停止派发剩余页并隔离晚到结果", async () => {
      const r = core.createPluginRun({
        db,
        workspaceId: "ws_default",
        workId: imgWork.id,
        pluginId: "six-page-infographic",
        materialIds: [mat.id],
        characterAssetIds: ["asset_char_1"],
        dataDir,
      });
      await core.runOutline(db, r.run.id, "ws_default", dataDir);
      core.confirmOutline(db, r.run.id, "ws_default");

      delayMs = 120;
      const callsBefore = totalGatewayCalls;
      let cancelled = false;
      onRequest = () => {
        if (!cancelled && totalGatewayCalls - callsBefore >= 2) {
          cancelled = true;
          core.cancelRun(db, r.run.id, "ws_default");
        }
      };
      const done = await core.executeRun(db, r.run.id, "ws_default", dataDir);
      onRequest = null;

      const sentInRun = totalGatewayCalls - callsBefore;
      assert.equal(done.run.status, "cancelled");
      assert.ok(sentInRun <= 3, `取消后仍派发了过多请求: ${sentInRun}`);
      const cands = db.select().from(pluginCandidates).where(eq(pluginCandidates.runId, r.run.id)).all();
      assert.ok(cands.every((c) => c.status === "rejected"), "晚到结果必须隔离为 rejected");
      return { sentInRun, quarantinedCandidates: cands.length };
    });

    await check("P04 适配包原子导出与启动清理孤立 .tmp-* 目录", async () => {
      const longWork = core.createWork(db, {
        projectId: proj.id,
        workspaceId: "ws_default",
        form: "longform",
        title: "母稿标题",
      });
      core.saveWorkDraft(db, {
        workId: longWork.id,
        workspaceId: "ws_default",
        expectedRevision: 0,
        title: "母稿标题",
        body: { schemaVersion: 1, markdown: "母稿正文内容，包含足够文字以便确认并导出适配包。" },
      });
      const finalized = core.finalizeWork(db, {
        workId: longWork.id,
        workspaceId: "ws_default",
        expectedRevision: 1,
      });
      core.ensureDefaultRules(db);
      const rules = core.listPlatformRules(db);
      const wxRule = rules.find((r) => r.platform === "wechat_mp")!;
      const createdAdapt = core.createAdaptation(db, {
        workspaceId: "ws_default",
        workId: longWork.id,
        revisionId: finalized.revisionId,
        ruleId: wxRule.id,
        accountId: null,
      });
      core.confirmAdaptation(db, createdAdapt.adaptation.id, "ws_default");
      const exported = await core.exportAdaptationPackage(db, {
        adaptationId: createdAdapt.adaptation.id,
        workspaceId: "ws_default",
        dataDir,
      });
      assert.ok(fs.existsSync(exported.filePath));
      const adaptRoot = path.join(dataDir, "adaptation-exports", createdAdapt.adaptation.id);
      assert.equal(
        fs.readdirSync(adaptRoot).some((n) => n.startsWith(".tmp-")),
        false,
        "正常原子发布后不得残留 .tmp-* 目录",
      );

      // 构造崩溃残留的 .tmp-* 目录，挂载路由时应清理且不影响已发布包
      const staleTmp = path.join(adaptRoot, ".tmp-apkg_crashed");
      fs.mkdirSync(path.join(staleTmp, "files"), { recursive: true });
      fs.writeFileSync(path.join(staleTmp, "files", "partial.txt"), "broken");

      createApp(db, { sqlite, repoRoot, dataDir });
      assert.equal(fs.existsSync(staleTmp), false, ".tmp-* 临时目录应在启动时被清理");
      assert.equal(fs.existsSync(exported.filePath), true, "既有成功适配包不得受影响");
      return { packageId: exported.packageId, cleanedStaleTmp: true };
    });

    await check("P05 PluginRunPanel 源码包含无候选失败页重试、providerTaskId 展示与 needs_review 清理保护", () => {
      const panelPath = path.join(repoRoot, "apps", "web", "src", "components", "PluginRunPanel.tsx");
      const src = fs.readFileSync(panelPath, "utf8");
      assert.ok(src.includes("failedUnitsWithoutImage"));
      assert.ok(src.includes("plugin-retry-${unit.unitId}"));
      assert.ok(src.includes("unit.providerTaskId"));
      assert.ok(src.includes("含待核对外部请求，账本受保护"));
      return "ok";
    });

    await check("P06 .gitignore 覆盖 data/chrome-profiles 与运行期产物目录", () => {
      const gi = fs.readFileSync(path.join(repoRoot, ".gitignore"), "utf8");
      for (const entry of [
        "data/chrome-profiles/",
        "data/plugin-runs/",
        "data/project-assets/",
        "data/project-exports/",
        "data/adaptation-exports/",
      ]) {
        assert.ok(gi.includes(entry), `.gitignore 缺少 ${entry}`);
      }
      return "ok";
    });

    await check("P07 生产库 data/app.db 未被读写", () => {
      const after = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
      assert.equal(after, prodMtimeBefore);
      return { prodMtimeBefore, prodMtimeAfter: after };
    });

    const failed = checks.filter((c) => !c.ok);
    console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    sqlite.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
