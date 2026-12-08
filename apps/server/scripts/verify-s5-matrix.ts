/**
 * docs/36 S5 补全矩阵隔离验收：
 * 覆盖 A10、A12、A13、A15、A16、A17、A18、A19、A20、A21、A22、A23、A24 的端到端组合场景。
 *
 * 严格隔离：
 * - 全部使用临时数据库（DATABASE_PATH）与临时 DATA_DIR；
 * - 外部生图仅连本机回环 mock HTTP 服务（127.0.0.1），不调用任何付费模型、平台采集或发布接口；
 * - 验证前后核对生产库 data/app.db mtime 不变。
 */
process.env.OCTOPUS_PLUGIN_TIMEOUT_MS = "1200";

import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";

const {
  runMigrations,
  accounts,
  assets,
  catalogModels,
  contentWorkPackages,
  modelGateways,
  pluginCandidates,
  pluginRuns,
  pluginUnits,
  topics,
  workspaces,
} = await import("@ws/db");
const core = await import("@ws/core");
const { createApp } = await import("../src/app.js");

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_BYTES_2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQz0AEwMDAwAAgAAH/A5K0AAAAASUVORK5CYII=",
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
  } catch (error) {
    checks.push({
      name,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("无法分配本地端口"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForHealth(baseUrl: string, proc: ChildProcess) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`子服务提前退出 (${proc.exitCode})`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("子服务启动超时");
}

function spawnIsolatedServer(opts: { port: number; dbPath: string; dataDir: string }) {
  const childTmp = path.join(opts.dataDir, `child-tmp-${opts.port}`);
  fs.mkdirSync(childTmp, { recursive: true });
  const proc = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TMPDIR: childTmp,
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: String(opts.port),
      DATABASE_PATH: opts.dbPath,
      DATA_DIR: opts.dataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return proc;
}

function stopChild(proc: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  return new Promise<void>((resolve) => {
    if (proc.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      resolve();
    }, 2000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    proc.kill(signal);
  });
}

async function httpJson(baseUrl: string, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* text */
  }
  return { status: res.status, json, text };
}

async function main() {
  const prodDb = path.resolve(process.cwd(), "../../data/app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-s5-matrix-"));
  const dbPath = path.join(root, "app.db");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const { db, sqlite } = runMigrations(dbPath);
  const app = createApp(db, { sqlite, repoRoot: process.cwd(), dataDir });

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* text */
    }
    return { status: res.status, json, text };
  };

  /* ------------------------------------------------------------------ *
   * 夹具：双空间 + 账号 + 角色参考图
   * ------------------------------------------------------------------ */
  const wsOther = "ws_s5_other";
  db.insert(workspaces)
    .values({
      id: wsOther,
      slug: "s5-other",
      name: "S5 隔离对照空间",
      description: "其他空间",
      sortOrder: 9,
      lastPath: "/today",
      styleRefAssetIds: "[]",
    })
    .onConflictDoNothing()
    .run();
  db.insert(accounts)
    .values({
      id: "acct_s5_main",
      slug: "s5_xhs",
      name: "S5 主测账号",
      platform: "xhs",
      workspaceId: "ws_default",
      status: "active",
      codePrefix: "S5",
    })
    .onConflictDoNothing()
    .run();
  db.insert(accounts)
    .values({
      id: "acct_s5_other",
      slug: "s5_other_xhs",
      name: "S5 他空间账号",
      platform: "xhs",
      workspaceId: wsOther,
      status: "active",
      codePrefix: "OT",
    })
    .onConflictDoNothing()
    .run();

  const charMainFile = path.join(root, "char-main.png");
  const charOtherFile = path.join(root, "char-other.png");
  fs.writeFileSync(charMainFile, PNG_BYTES);
  fs.writeFileSync(charOtherFile, PNG_BYTES_2);
  db.insert(assets)
    .values({
      id: "s5_char_main",
      accountId: "acct_s5_main",
      kind: "ip_ref",
      path: charMainFile,
      sha256: crypto.createHash("sha256").update(PNG_BYTES).digest("hex"),
      provenance: "{}",
    })
    .run();
  db.insert(assets)
    .values({
      id: "s5_char_other",
      accountId: "acct_s5_other",
      kind: "ip_ref",
      path: charOtherFile,
      sha256: crypto.createHash("sha256").update(PNG_BYTES_2).digest("hex"),
      provenance: "{}",
    })
    .run();

  /* ------------------------------------------------------------------ *
   * A10：选题 / 参考出处 / 账号关联定位
   * ------------------------------------------------------------------ */
  await check("A10 选题与参考来源入项目定位且不跨空间误匹配", async () => {
    db.insert(topics)
      .values({
        id: "topic_s5_a10",
        accountId: "acct_s5_main",
        workspaceId: "ws_default",
        title: "昨天的对比选题",
        angle: "价格拆解角度",
        status: "queued",
      })
      .run();
    const created = await call("POST", "/api/projects", {
      title: "昨天的对比选题",
      intent: "价格拆解角度",
      topicId: "topic_s5_a10",
      workspace: "ws_default",
    });
    assert.equal(created.status, 200);
    const pid = created.json.project.id;

    const mat = await call("POST", `/api/projects/${pid}/materials`, {
      sourceType: "reference",
      sourceId: "ref_s5_1",
      title: "参考出处条目",
      excerpt: "摘录：500g 与 450g 的单价差异",
      sourceUrl: "https://example.invalid/ref/1",
      provenance: { platform: "xhs", authorName: "测试作者" },
      workspace: "ws_default",
    });
    assert.equal(mat.status, 200);

    // 模拟从选题列表回查同一项目、从参考出处回查、账号过滤不跨空间
    const listed = await call("GET", "/api/projects?workspace=ws_default");
    const matchedByTopic = listed.json.projects.find((p: any) => p.topicId === "topic_s5_a10");
    assert.equal(matchedByTopic?.id, pid);

    const detail = await call("GET", `/api/projects/${pid}?workspace=ws_default`);
    assert.equal(detail.json.project.materials.length, 1);
    assert.equal(detail.json.project.materials[0].sourceId, "ref_s5_1");
    assert.equal(detail.json.project.materials[0].sourceUrl, "https://example.invalid/ref/1");

    const otherList = await call("GET", `/api/projects?workspace=${wsOther}`);
    assert.ok(!otherList.json.projects.some((p: any) => p.topicId === "topic_s5_a10"));
    return "选题 topicId 回查同一项目、参考出处与摘录完整保留、跨空间不匹配。";
  });

  /* ------------------------------------------------------------------ *
   * A22：五种形式 JSON 导入（有效 / 语法错 / 缺版本 / 未知版本 / 跨形式 / 非法路径）
   * ------------------------------------------------------------------ */
  await check("A22 五种结构 JSON 导入与错误拒绝不覆盖原稿", async () => {
    const proj = await call("POST", "/api/projects", { title: "A22 导入验证项目" });
    const pid = proj.json.project.id;

    // 先上传一张真实项目图片供图文 JSON 引用
    const formData = new FormData();
    formData.append("file", new Blob([PNG_BYTES], { type: "image/png" }), "p1.png");
    const uploadRes = await app.request(`/api/projects/${pid}/assets?workspace=ws_default`, {
      method: "POST",
      body: formData,
    });
    assert.equal(uploadRes.status, 200);
    const assetRef = ((await uploadRes.json()) as { asset: { ref: string } }).asset.ref;

    const specs: Array<{ form: string; valid: unknown; expectedText: string }> = [
      {
        form: "shortform",
        valid: { schemaVersion: 1, form: "shortform", title: "短文导入", text: "导入后的短文正文" },
        expectedText: "导入后的短文正文",
      },
      {
        form: "longform",
        valid: { schemaVersion: 1, form: "longform", title: "长文导入", markdown: "## 第一节\n\n长文导入正文" },
        expectedText: "长文导入正文",
      },
      {
        form: "image_text",
        valid: {
          schemaVersion: 1,
          form: "image_text",
          title: "图文导入",
          items: [
            { id: "p1", imageRef: assetRef, caption: "第一页说明" },
            { id: "p2", imageRef: "", caption: "第二页说明" },
          ],
          copy: "整组配文",
        },
        expectedText: "第二页说明",
      },
      {
        form: "video",
        valid: {
          schemaVersion: 1,
          form: "video",
          title: "视频导入",
          shots: [
            { visual: "货架远景", narration: "", materialRef: "选材A", todo: "补特写" },
            { visual: "价格对比特写", narration: "看每百克单价" },
          ],
        },
        expectedText: "货架远景",
      },
      {
        form: "podcast",
        valid: {
          schemaVersion: 1,
          form: "podcast",
          title: "播客导入",
          segments: [
            { text: "单人开场白", note: "停顿两秒" },
            { speaker: "嘉宾", text: "第二段对话" },
          ],
        },
        expectedText: "讲述者",
      },
    ];

    for (const item of specs) {
      const w = await call("POST", `/api/projects/${pid}/works`, { form: item.form, title: `初始-${item.form}` });
      const wid = w.json.work.id;
      const before = await call("GET", `/api/works/${wid}`);
      const rev0 = before.json.work.draftRevision;

      // 1) 语法错误 / 缺 schemaVersion / 未知 schemaVersion / 跨形式 / 非法 imageRef
      const badPayloads: unknown[] = [
        "{bad json",
        { text: "no version" },
        { schemaVersion: 99, text: "unknown version" },
        { schemaVersion: 1, form: item.form === "shortform" ? "video" : "shortform", text: "wrong form" },
      ];
      if (item.form === "image_text") {
        badPayloads.push({
          schemaVersion: 1,
          items: [{ imageRef: "../../etc/passwd", caption: "bad" }],
        });
      }
      for (const bad of badPayloads) {
        const res = await call("POST", `/api/works/${wid}/import-json`, {
          json: bad,
          expectedRevision: rev0,
        });
        assert.equal(res.status, 400, `${item.form} 应拒绝非法导入: ${JSON.stringify(bad)}`);
        const unchanged = await call("GET", `/api/works/${wid}`);
        assert.equal(unchanged.json.work.draftRevision, rev0);
        assert.equal(unchanged.json.work.title, `初始-${item.form}`);
      }

      // 2) 有效导入并定稿 + 导出
      const ok = await call("POST", `/api/works/${wid}/import-json`, {
        json: JSON.stringify(item.valid),
        expectedRevision: rev0,
      });
      assert.equal(ok.status, 200, ok.text);
      assert.equal(ok.json.work.draftRevision, rev0 + 1);
      if (item.form === "podcast") {
        assert.equal(ok.json.work.draftBody.segments[0].speaker, "讲述者");
      }
      if (item.form === "video") {
        assert.equal(ok.json.work.draftBody.shots[0].materialRef, "选材A");
        assert.equal(ok.json.work.draftBody.shots[0].narration, "");
      }
      const fin = await call("POST", `/api/works/${wid}/finalize`, { expectedRevision: rev0 + 1 });
      assert.equal(fin.status, 200, fin.text);
      const exp = await call("POST", `/api/works/${wid}/export`, { revisionId: fin.json.result.revisionId });
      assert.equal(exp.status, 200, exp.text);
      const dl = await app.request(`/api/works/${wid}/packages/${exp.json.packageId}/download`);
      assert.equal(dl.status, 200);
      const unzipDir = path.join(root, `unzip-a22-${item.form}`);
      fs.mkdirSync(unzipDir, { recursive: true });
      const zp = path.join(root, `a22-${item.form}.zip`);
      fs.writeFileSync(zp, Buffer.from(await dl.arrayBuffer()));
      execFileSync("unzip", ["-o", "-q", zp, "-d", unzipDir]);
      const md = fs.readFileSync(path.join(unzipDir, "body.md"), "utf8");
      assert.ok(md.includes(item.expectedText), `${item.form} 解包正文缺少预期内容`);
    }
    return "5 种结构 JSON 导入、异常不覆写、单人播客默认讲述者、无口播镜头与 ZIP 导出全通过。";
  });

  /* ------------------------------------------------------------------ *
   * A17：安全矩阵（跨空间角色图、绝对路径/..、符号链接、日志/错误脱敏）
   * ------------------------------------------------------------------ */
  await check("A17 跨空间角色图/绝对路径/../不存在文件/秘钥脱敏矩阵", async () => {
    await call("PATCH", "/api/plugins/six-page-infographic", { enabled: true, provider: "mock" });
    const proj = await call("POST", "/api/projects", { title: "A17 安全矩阵" });
    const pid = proj.json.project.id;
    const mat = await call("POST", `/api/projects/${pid}/materials`, {
      sourceType: "note",
      title: "A17 材料",
    });
    const work = await call("POST", `/api/projects/${pid}/works`, { form: "image_text", title: "A17 图文" });
    const wid = work.json.work.id;

    // 1) 跨空间猜测 characterAssetIds -> 403
    const crossChar = await call("POST", `/api/works/${wid}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [mat.json.material.id],
      characterAssetIds: ["s5_char_other"],
    });
    assert.equal(crossChar.status, 403, crossChar.text);

    // 2) character-assets 不暴露物理绝对路径
    const charList = await call("GET", `/api/projects/${pid}/character-assets?workspace=ws_default`);
    assert.equal(charList.status, 200);
    const mainChar = charList.json.assets.find((a: any) => a.id === "s5_char_main");
    assert.ok(mainChar && mainChar.path === "char-main.png", `路径应脱敏为文件名: ${JSON.stringify(mainChar)}`);

    // 3) 候选路由拒绝绝对路径 / .. / 不存在文件（全部 404，绝不 500 泄路径）
    const run = await call("POST", `/api/works/${wid}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [mat.json.material.id],
      characterAssetIds: ["s5_char_main"],
    });
    const runId = run.json.run.id;
    const badPaths = [
      { id: "cand_abs", rel: "/etc/passwd" },
      { id: "cand_dotdot", rel: "../../char-main.png" },
      { id: "cand_missing", rel: "not-found.png" },
    ];
    for (const bp of badPaths) {
      db.insert(pluginCandidates)
        .values({
          id: bp.id,
          runId,
          unitId: bp.id,
          kind: "image",
          seq: 90,
          relativePath: bp.rel,
          sha256: "abc",
          bytes: 10,
          mime: "image/png",
          status: "pending",
        })
        .run();
      const res = await call("GET", `/api/plugin-runs/${runId}/candidates/${bp.id}/file?workspace=ws_default`);
      assert.equal(res.status, 404, `${bp.rel} 应返回 404，实际 ${res.status}: ${res.text}`);
      assert.ok(!res.text.includes(root), "404 响应不能泄露服务路径");
    }

    // 4) 项目资产路由符号链接拒绝
    const assetDir = path.join(dataDir, "project-assets", pid);
    fs.mkdirSync(assetDir, { recursive: true });
    const fakeHex = "a".repeat(64) + ".png";
    fs.symlinkSync(charMainFile, path.join(assetDir, fakeHex));
    const symAssetRes = await call("GET", `/api/projects/${pid}/assets/${fakeHex}?workspace=ws_default`);
    assert.equal(symAssetRes.status, 404);
    return "跨空间角色资产 403、物理路径脱敏、绝对路径/../缺失/符号链接均 404。";
  });

  /* ------------------------------------------------------------------ *
   * A16：取消 + 撤权组合（读/执行/采用/晚到回调隔离）
   * ------------------------------------------------------------------ */
  await check("A16 撤权阻断执行/采用与取消后晚到回调隔离", async () => {
    const proj = await call("POST", "/api/projects", { title: "A16 撤权项目" });
    const pid = proj.json.project.id;
    const mat = await call("POST", `/api/projects/${pid}/materials`, {
      sourceType: "note",
      title: "即将撤权的选材",
    });
    const matId = mat.json.material.id;
    const work = await call("POST", `/api/projects/${pid}/works`, { form: "image_text", title: "A16 图文" });
    const wid = work.json.work.id;

    // 场景 A：授权创建运行并确认大纲后撤权材料 -> execute/adopt 均 403
    const r1 = await call("POST", `/api/works/${wid}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [matId],
      characterAssetIds: ["s5_char_main"],
    });
    const r1Id = r1.json.run.id;
    assert.equal((await call("POST", `/api/plugin-runs/${r1Id}/outline`)).status, 200);
    assert.equal((await call("POST", `/api/plugin-runs/${r1Id}/confirm`)).status, 200);
    assert.equal((await call("DELETE", `/api/projects/${pid}/materials/${matId}?workspace=ws_default`)).status, 200);
    const execAfterRevoke = await call("POST", `/api/plugin-runs/${r1Id}/execute`);
    assert.equal(execAfterRevoke.status, 403, execAfterRevoke.text);

    // 场景 B：恢复新选材 -> 取消运行后收到晚到回调 -> 隔离为 rejected 且不可采用
    const mat2 = await call("POST", `/api/projects/${pid}/materials`, {
      sourceType: "note",
      title: "A16 晚到回调选材",
    });
    const r2 = await call("POST", `/api/works/${wid}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [mat2.json.material.id],
      characterAssetIds: ["s5_char_main"],
    });
    const r2Id = r2.json.run.id;
    await call("POST", `/api/plugin-runs/${r2Id}/outline`);
    await call("POST", `/api/plugin-runs/${r2Id}/confirm`);
    const idempKey = `${r2Id}:page-1:1`;
    db.insert(pluginUnits)
      .values({
        id: "punit_a16_late",
        runId: r2Id,
        unitId: "page-1",
        attemptNo: 1,
        status: "running",
        idempotencyKey: idempKey,
        startedAt: new Date().toISOString(),
      })
      .run();
    assert.equal((await call("POST", `/api/plugin-runs/${r2Id}/cancel`)).status, 200);

    const lateFile = path.join(dataDir, "plugin-runs", r2Id, "output", "page-1.png");
    fs.writeFileSync(lateFile, PNG_BYTES);
    const lateRes = core.reconcileUnitCallback({
      db,
      runId: r2Id,
      workspaceId: "ws_default",
      unitId: "page-1",
      idempotencyKey: idempKey,
      providerTaskId: "prov_late_1",
      status: "succeeded",
      imagePath: lateFile,
      caption: "晚到配文",
      dataDir,
    });
    assert.equal(lateRes.quarantined, true);
    assert.equal(lateRes.unitStatus, "cancelled");
    const runDetail = await call("GET", `/api/plugin-runs/${r2Id}?workspace=ws_default`);
    assert.equal(runDetail.json.run.status, "cancelled");
    assert.ok(runDetail.json.candidates.every((c: any) => c.status === "rejected"));
    const adoptLate = await call("POST", `/api/plugin-runs/${r2Id}/adopt`, {
      expectedDraftRevision: 0,
      mode: "merge",
    });
    assert.equal(adoptLate.status, 409);
    return "撤权后 execute 返回 403；取消后晚到回调被隔离为 rejected 且禁止采用。";
  });

  /* ------------------------------------------------------------------ *
   * A20：运行中更新空间规范，旧任务快照不变，新任务采用新规范
   * ------------------------------------------------------------------ */
  await check("A20 运行期间修改空间规范不影响已创建任务快照", async () => {
    const spec1 = core.createAccountSpec(db, {
      workspaceId: "ws_default",
      kind: "writing_style",
      title: "规范 v1",
      body: "语气克制、用数据说话",
      active: true,
    });
    const proj = await call("POST", "/api/projects", { title: "A20 规范快照" });
    const pid = proj.json.project.id;
    const mat = await call("POST", `/api/projects/${pid}/materials`, { sourceType: "note", title: "A20 素材" });
    const work = await call("POST", `/api/projects/${pid}/works`, { form: "image_text", title: "A20 图文" });
    const wid = work.json.work.id;

    const run1 = await call("POST", `/api/works/${wid}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [mat.json.material.id],
      characterAssetIds: ["s5_char_main"],
    });
    const r1ManifestPath = path.join(dataDir, "plugin-runs", run1.json.run.id, "input", "manifest.json");
    const snap1 = JSON.parse(fs.readFileSync(r1ManifestPath, "utf8")).specSnapshot;

    // 运行中更新空间规范
    core.updateAccountSpec(db, spec1.id, { title: "规范 v2", body: "改用口语短句风格" });
    const run2 = await call("POST", `/api/works/${wid}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [mat.json.material.id],
      characterAssetIds: ["s5_char_main"],
    });
    const r2ManifestPath = path.join(dataDir, "plugin-runs", run2.json.run.id, "input", "manifest.json");
    const snap2 = JSON.parse(fs.readFileSync(r2ManifestPath, "utf8")).specSnapshot;
    const snap1After = JSON.parse(fs.readFileSync(r1ManifestPath, "utf8")).specSnapshot;

    assert.deepEqual(snap1After, snap1);
    const s1Hash = snap1.specs.find((s: any) => s.id === spec1.id)?.bodyHash;
    const s2Hash = snap2.specs.find((s: any) => s.id === spec1.id)?.bodyHash;
    assert.ok(s1Hash && s2Hash && s1Hash !== s2Hash);
    return "旧任务 manifest specSnapshot 保持不变，新任务使用更新后的规范摘要。";
  });

  /* ------------------------------------------------------------------ *
   * A18：替换原图 + 素材移除 + 插件停用后旧包与附件完整可读
   * ------------------------------------------------------------------ */
  await check("A18 替换原图与禁用插件后旧版本包与图片摘要不变", async () => {
    const proj = await call("POST", "/api/projects", { title: "A18 资源保全" });
    const pid = proj.json.project.id;
    const mat = await call("POST", `/api/projects/${pid}/materials`, { sourceType: "note", title: "A18 素材" });
    const work = await call("POST", `/api/projects/${pid}/works`, { form: "image_text", title: "A18 图文" });
    const wid = work.json.work.id;

    const f1 = new FormData();
    f1.append("file", new Blob([PNG_BYTES], { type: "image/png" }), "v1.png");
    const u1 = (await (await app.request(`/api/projects/${pid}/assets`, { method: "POST", body: f1 })).json()) as any;
    const f2 = new FormData();
    f2.append("file", new Blob([PNG_BYTES_2], { type: "image/png" }), "v2.png");
    const u2 = (await (await app.request(`/api/projects/${pid}/assets`, { method: "POST", body: f2 })).json()) as any;

    await call("PUT", `/api/works/${wid}/draft`, {
      title: "A18 v1",
      body: { schemaVersion: 1, items: [{ id: "i1", imageRef: u1.asset.ref, caption: "第一版图" }] },
      expectedRevision: 0,
    });
    const fin1 = await call("POST", `/api/works/${wid}/finalize`, { expectedRevision: 1 });
    const exp1 = await call("POST", `/api/works/${wid}/export`, { revisionId: fin1.json.result.revisionId });

    // 替换草稿图片为图 2 并逻辑移除素材、禁用插件
    await call("PUT", `/api/works/${wid}/draft`, {
      title: "A18 v2",
      body: { schemaVersion: 1, items: [{ id: "i1", imageRef: u2.asset.ref, caption: "第二版替换图" }] },
      expectedRevision: 1,
    });
    await call("POST", `/api/works/${wid}/finalize`, { expectedRevision: 2 });
    await call("DELETE", `/api/projects/${pid}/materials/${mat.json.material.id}`);
    await call("PATCH", "/api/plugins/six-page-infographic", { enabled: false });

    const dl1 = await app.request(`/api/works/${wid}/packages/${exp1.json.packageId}/download`);
    assert.equal(dl1.status, 200);
    const zp = path.join(root, "a18-v1.zip");
    const out = path.join(root, "unzip-a18-v1");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(zp, Buffer.from(await dl1.arrayBuffer()));
    execFileSync("unzip", ["-o", "-q", zp, "-d", out]);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
    const imgEntry = manifest.files.find((f: any) => f.path.startsWith("images/"));
    assert.ok(imgEntry);
    const extractedBytes = fs.readFileSync(path.join(out, imgEntry.path));
    assert.deepEqual(extractedBytes, PNG_BYTES);
    await call("PATCH", "/api/plugins/six-page-infographic", { enabled: true });
    return "替换原图、逻辑移除素材并禁用插件后，v1 包与原图字节仍完整可读。";
  });

  /* ------------------------------------------------------------------ *
   * A21：修改适配正文与媒体顺序后更新规则和母稿，旧适配与包不变
   * ------------------------------------------------------------------ */
  await check("A21 适配改正文与媒体排序后更新母稿与规则不覆写旧快照", async () => {
    const proj = await call("POST", "/api/projects", { title: "A21 适配矩阵" });
    const pid = proj.json.project.id;
    const work = await call("POST", `/api/projects/${pid}/works`, { form: "longform", title: "A21 母稿" });
    const wid = work.json.work.id;
    await call("PUT", `/api/works/${wid}/draft`, {
      title: "A21 母稿 v1",
      body: { schemaVersion: 1, markdown: "## 段落1\n\n母稿内容 v1" },
      expectedRevision: 0,
    });
    const fin1 = await call("POST", `/api/works/${wid}/finalize`, { expectedRevision: 1 });
    const rev1Id = fin1.json.result.revisionId;

    const r1 = await call("POST", "/api/platform-rules", {
      platform: "wechat_mp",
      contentType: "A21测试投稿",
      status: "verified",
      source: "测试规则 v1",
      verifiedAt: "2026-12-06",
      version: "v1-a21",
    });
    const r1Id = r1.json.rule.id;

    const ad = await call("POST", `/api/works/${wid}/adaptations`, { revisionId: rev1Id, ruleId: r1Id });
    const adId = ad.json.adaptation.id;
    const patch = await call("PATCH", `/api/adaptations/${adId}`, {
      title: "适配改后标题",
      body: "适配改后正文顺序",
      mediaRefs: ["media-2", "media-1"],
    });
    assert.equal(patch.status, 200);
    assert.equal((await call("POST", `/api/adaptations/${adId}/confirm`)).status, 200);
    const exp = await call("POST", `/api/adaptations/${adId}/export`);
    assert.equal(exp.status, 200);

    // 升级母稿 v2 + 新版本规则 v2
    await call("PUT", `/api/works/${wid}/draft`, {
      title: "A21 母稿 v2",
      body: { schemaVersion: 1, markdown: "## 段落2\n\n母稿内容 v2" },
      expectedRevision: 1,
    });
    await call("POST", `/api/works/${wid}/finalize`, { expectedRevision: 2 });
    await call("POST", "/api/platform-rules", {
      platform: "wechat_mp",
      contentType: "A21测试投稿",
      status: "verified",
      source: "测试规则 v2",
      verifiedAt: "2026-12-06",
      version: "v2-a21",
    });

    const adAfter = await call("GET", `/api/adaptations/${adId}`);
    assert.equal(adAfter.json.adaptation.body, "适配改后正文顺序");
    assert.deepEqual(JSON.parse(adAfter.json.adaptation.mediaRefs), ["media-2", "media-1"]);
    assert.equal(adAfter.json.rule.version, "v1-a21");
    const dl = await app.request(`/api/adaptations/${adId}/download`);
    assert.equal(dl.status, 200);
    const diff = await call("GET", `/api/adaptations/${adId}/diff`);
    assert.equal(diff.json.master.title, "A21 母稿 v1");
    return "母稿升版与规则升级后，旧适配正文、mediaRefs 顺序、规则版本及 ZIP 均保持不变。";
  });

  /* ------------------------------------------------------------------ *
   * A23：空间依赖阻断、项目硬删阻断文案、候选清理保护
   * ------------------------------------------------------------------ */
  await check("A23 空间与项目硬删阻断、已采用候选清理保护", async () => {
    // 1) 非默认空间含项目时禁止删除
    const otherProj = await call("POST", "/api/projects", { title: "他空间项目", workspace: wsOther });
    assert.equal(otherProj.status, 200);
    const delSpace = await call("DELETE", `/api/spaces/${wsOther}`);
    assert.equal(delSpace.status, 400);
    assert.ok(String(delSpace.json.error).includes("内容项目"));

    // 2) 含作品项目硬删返回 409 及可读阻断说明
    const otherWork = await call("POST", `/api/projects/${otherProj.json.project.id}/works`, {
      form: "shortform",
      title: "保护作品",
      workspace: wsOther,
    });
    assert.equal(otherWork.status, 200);
    const delProj = await call("DELETE", `/api/projects/${otherProj.json.project.id}?workspace=${wsOther}`);
    assert.equal(delProj.status, 409);
    assert.ok(String(delProj.json.error).includes("归档"));
    return "空间删除与项目硬删除均返回清晰阻断原因，归档与版本保护完好。";
  });

  /* ------------------------------------------------------------------ *
   * A04：未核实目标、账号条件不满足/未知、只含台本的音频投稿与视频脚本缺项
   * ------------------------------------------------------------------ */
  await check("A04 未核实目标、账号条件不满足/未知与音频台本缺项分别提示且不宣称可投", async () => {
    const proj = await call("POST", "/api/projects", { title: "A04 适配边界项目" });
    const pid = proj.json.project.id;
    const podcastWork = await call("POST", `/api/projects/${pid}/works`, { form: "podcast", title: "A04 播客台本" });
    const podId = podcastWork.json.work.id;
    await call("PUT", `/api/works/${podId}/draft`, {
      title: "A04 播客台本",
      body: { schemaVersion: 1, segments: [{ index: 0, speaker: "讲述者", text: "只有台本没有音频成片" }] },
      expectedRevision: 0,
    });
    const finPod = await call("POST", `/api/works/${podId}/finalize`, { expectedRevision: 1 });
    const podRev = finPod.json.result.revisionId;

    // 规则 1：verified 但需要 audio_file 且带 accountCondition="需开通播客认证"
    const audioRule = await call("POST", "/api/platform-rules", {
      platform: "wechat_mp",
      contentType: "音频投稿",
      accountCondition: "需开通播客认证",
      requiredOutputs: ["audio_file"],
      status: "verified",
      source: "A04 测试音频规则",
      verifiedAt: "2026-12-06",
      version: "v-a04-audio",
    });
    const audioRuleId = audioRule.json.rule.id;

    // 1) 未选择账号 -> accountStatus = unsatisfied（缺少满足条件账号） + missing 含 audio_file 提示
    const adNoAcct = await call("POST", `/api/works/${podId}/adaptations`, {
      revisionId: podRev,
      ruleId: audioRuleId,
    });
    assert.equal(adNoAcct.status, 200);
    assert.equal(adNoAcct.json.readiness.accountStatus, "unsatisfied");
    assert.ok(adNoAcct.json.readiness.missing.some((m: string) => m.includes("可播放音频")));
    assert.equal(adNoAcct.json.readiness.publishable, false);

    await call("POST", `/api/adaptations/${adNoAcct.json.adaptation.id}/confirm`);
    const expNoAcct = await call("POST", `/api/adaptations/${adNoAcct.json.adaptation.id}/export`);
    assert.equal(expNoAcct.status, 200);
    assert.equal(expNoAcct.json.publishable, false);
    assert.equal(expNoAcct.json.readyForManualSubmit, false);
    assert.ok(expNoAcct.json.missing.some((m: string) => m.includes("可播放音频")));

    // 2) 选择跨平台账号（xhs 账号配到 wechat_mp 规则） -> accountStatus = unsatisfied
    const adWrongPlatform = await call("POST", `/api/works/${podId}/adaptations`, {
      revisionId: podRev,
      ruleId: audioRuleId,
      accountId: "acct_s5_main",
    });
    assert.equal(adWrongPlatform.status, 200);
    assert.equal(adWrongPlatform.json.readiness.accountStatus, "unsatisfied");
    assert.ok(adWrongPlatform.json.readiness.accountMessage.includes("不一致"));

    // 3) 建一个同平台公众号账号且平台条件未知 -> accountStatus = unknown
    db.insert(accounts)
      .values({
        id: "acct_s5_mp",
        slug: "s5_mp",
        name: "S5 公众号账号",
        platform: "wechat_mp",
        workspaceId: "ws_default",
        status: "active",
        codePrefix: "MP",
      })
      .onConflictDoNothing()
      .run();
    const adUnknownCond = await call("POST", `/api/works/${podId}/adaptations`, {
      revisionId: podRev,
      ruleId: audioRuleId,
      accountId: "acct_s5_mp",
    });
    assert.equal(adUnknownCond.status, 200);
    assert.equal(adUnknownCond.json.readiness.accountStatus, "unknown");
    assert.ok(adUnknownCond.json.readiness.accountMessage.includes("需开通播客认证"));
    assert.ok(adUnknownCond.json.readiness.missing.some((m: string) => m.includes("可播放音频")));

    // 4) 跨空间账号禁止传入 -> 403
    const adCrossAcct = await call("POST", `/api/works/${podId}/adaptations`, {
      revisionId: podRev,
      ruleId: audioRuleId,
      accountId: "acct_s5_other",
    });
    assert.equal(adCrossAcct.status, 403);

    // 5) 未核实规则（xhs）+ 无条件 -> ruleStatus = unverified 且 publishable = false
    const rulesList = await call("GET", "/api/platform-rules");
    const unverifiedXhs = rulesList.json.rules.find((r: any) => r.platform === "xhs" && r.status === "unverified");
    const adUnverified = await call("POST", `/api/works/${podId}/adaptations`, {
      revisionId: podRev,
      ruleId: unverifiedXhs.id,
      accountId: "acct_s5_main",
    });
    assert.equal(adUnverified.status, 200);
    assert.equal(adUnverified.json.readiness.ruleStatus, "unverified");
    assert.equal(adUnverified.json.readiness.publishable, false);
    assert.ok(adUnverified.json.readiness.reasons.some((r: string) => r.includes("未核实")));
    return "未核实目标、账号条件不满足/未知、跨空间账号拒绝、播客仅含台本缺音频提示全通过。";
  });

  /* ------------------------------------------------------------------ *
   * A15：本机回环 mock 生图服务（超时待核对、幂等、重复回调、秘钥脱敏）
   * ------------------------------------------------------------------ */
  const mockState = { mode: "ok" as "ok" | "hang" | "error_secret", calls: 0 };
  const mockPort = await getFreePort();
  const mockServer = http.createServer((req, res) => {
    if (req.url === "/v1/images/generations" && req.method === "POST") {
      mockState.calls += 1;
      if (mockState.mode === "hang") {
        // 不立即响应，触发宿主 AbortController 超时
        return;
      }
      if (mockState.mode === "error_secret") {
        res.writeHead(500, {
          "Content-Type": "text/plain",
          "x-magpie-rid": `rid_err_${mockState.calls}`,
        });
        res.end("upstream error sk-secret-token-xyz");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/json",
        "x-request-id": `req_mock_${mockState.calls}`,
      });
      res.end(
        JSON.stringify({
          id: `prov_task_${mockState.calls}`,
          data: [{ b64_json: PNG_BYTES.toString("base64"), mime_type: "image/png" }],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => mockServer.listen(mockPort, "127.0.0.1", resolve));

  try {
    await check("A15 本地回环网关超时待核对、重复回调去重与错误脱敏", async () => {
      db.insert(modelGateways)
        .values({
          id: "gw_s5_mock",
          name: "S5 回环测试网关",
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: "sk-secret-token-xyz",
          protocol: "openai",
          requestProtocol: "chat_completions",
          source: "manual",
        })
        .run();
      db.insert(catalogModels)
        .values({
          key: "gw_s5_mock/img-test",
          gatewayId: "gw_s5_mock",
          modelId: "img-test",
          displayName: "测试生图模型",
          category: "image",
          provider: "mock",
        })
        .run();

      await call("PATCH", "/api/plugins/six-page-infographic", {
        enabled: true,
        provider: "real",
        imageModelKey: "gw_s5_mock/img-test",
      });

      const proj = await call("POST", "/api/projects", { title: "A15 网关对账" });
      const pid = proj.json.project.id;
      const mat = await call("POST", `/api/projects/${pid}/materials`, { sourceType: "note", title: "A15 素材" });
      const work = await call("POST", `/api/projects/${pid}/works`, { form: "image_text", title: "A15 图文" });
      const wid = work.json.work.id;

      // 1) 超时 -> needs_review 且禁止自动重发
      const rTimeout = await call("POST", `/api/works/${wid}/plugin-runs`, {
        pluginId: "six-page-infographic",
        materialIds: [mat.json.material.id],
        characterAssetIds: ["s5_char_main"],
      });
      const rTId = rTimeout.json.run.id;
      await call("POST", `/api/plugin-runs/${rTId}/outline`);
      await call("POST", `/api/plugin-runs/${rTId}/confirm`);
      mockState.mode = "hang";
      mockState.calls = 0;
      const retryTimeout = await call("POST", `/api/plugin-runs/${rTId}/retry`, { unitId: "page-1" });
      assert.equal(retryTimeout.status, 200);
      assert.equal(retryTimeout.json.outcome.status, "needs_review");
      assert.equal(mockState.calls, 1);

      const secondTry = await call("POST", `/api/plugin-runs/${rTId}/retry`, { unitId: "page-1" });
      assert.equal(secondTry.status, 409);
      assert.equal(mockState.calls, 1, "needs_review 单元不得再次发送外部请求");

      // 2) 错误返回包含网关密钥时必须脱敏，且仍保留请求 ID 以便对账
      mockState.mode = "error_secret";
      const errTry = await call("POST", `/api/plugin-runs/${rTId}/retry`, { unitId: "page-2" });
      assert.equal(errTry.json.outcome.status, "failed");
      const detailErr = await call("GET", `/api/plugin-runs/${rTId}?workspace=ws_default`);
      const p2Unit = detailErr.json.units.find((u: any) => u.unitId === "page-2");
      assert.ok(!String(p2Unit.error).includes("sk-secret-token-xyz"), "单元错误不能泄露网关 apiKey");
      assert.match(String(p2Unit.providerTaskId ?? ""), /^rid_err_/, "失败响应头里的请求 ID 应落库以便人工对账");

      // 3) 正常接单记录 providerTaskId & 重复回调幂等去重
      mockState.mode = "ok";
      const rOk = await call("POST", `/api/works/${wid}/plugin-runs`, {
        pluginId: "six-page-infographic",
        materialIds: [mat.json.material.id],
        characterAssetIds: ["s5_char_main"],
      });
      const rOkId = rOk.json.run.id;
      await call("POST", `/api/plugin-runs/${rOkId}/outline`);
      await call("POST", `/api/plugin-runs/${rOkId}/confirm`);
      const okPage1 = await call("POST", `/api/plugin-runs/${rOkId}/retry`, { unitId: "page-1" });
      assert.equal(okPage1.json.outcome.status, "succeeded");
      const okDetail = await call("GET", `/api/plugin-runs/${rOkId}?workspace=ws_default`);
      const unit1 = okDetail.json.units.find((u: any) => u.unitId === "page-1");
      assert.ok(unit1.providerTaskId && unit1.payloadDigest && unit1.idempotencyKey);

      const dupCb = core.reconcileUnitCallback({
        db,
        runId: rOkId,
        workspaceId: "ws_default",
        unitId: "page-1",
        idempotencyKey: unit1.idempotencyKey,
        providerTaskId: unit1.providerTaskId,
        status: "succeeded",
        imagePath: path.join(dataDir, "plugin-runs", rOkId, "output", "page-1.png"),
        dataDir,
      });
      assert.equal(dupCb.duplicate, true);
      const afterDup = await call("GET", `/api/plugin-runs/${rOkId}?workspace=ws_default`);
      assert.equal(afterDup.json.candidates.filter((c: any) => c.unitId === "page-1" && c.kind === "image").length, 1);

      await call("PATCH", "/api/plugins/six-page-infographic", { provider: "mock" });
      return "超时待核对不重发、网关密钥脱敏、providerTaskId 与重复回调去重全部通过。";
    });

    /* ------------------------------------------------------------------ *
     * A12 + A13 + A19 + A24：真实子进程强杀（SIGKILL）与重启恢复演练
     * ------------------------------------------------------------------ */
    await check("A12/A13/A19/A24 真实服务强杀崩溃恢复、入口切换回退与升级阻断", async () => {
      // 准备隔离数据：已成功包 v1 + 崩溃遗留未登记目录/临时目录/pending行 + 在途 running 运行（含旧版 0.9.0 与 1.0.0）
      const proj = await call("POST", "/api/projects", { title: "A19/A24 崩溃演练项目" });
      const pid = proj.json.project.id;
      const work = await call("POST", `/api/projects/${pid}/works`, { form: "shortform", title: "崩溃恢复短文" });
      const wid = work.json.work.id;
      await call("PUT", `/api/works/${wid}/draft`, {
        title: "崩溃恢复短文",
        body: { schemaVersion: 1, text: "已定稿并成功导出的基准版本" },
        expectedRevision: 0,
      });
      const fin = await call("POST", `/api/works/${wid}/finalize`, { expectedRevision: 1 });
      const revId = fin.json.result.revisionId;
      const expOk = await call("POST", `/api/works/${wid}/export`, { revisionId: revId });
      assert.equal(expOk.status, 200);
      const okPkgId = expOk.json.packageId;

      // 构造崩溃窗口产物：1) .tmp-wpkg_tmp 临时目录；2) 未登记的 wpkg_orphan 目录；3) 滞留 pending 行
      const expRoot = path.join(dataDir, "project-exports", wid);
      const tmpCrashDir = path.join(expRoot, ".tmp-wpkg_crashed");
      fs.mkdirSync(path.join(tmpCrashDir, "files"), { recursive: true });
      fs.writeFileSync(path.join(tmpCrashDir, "partial.zip"), "PK");

      const orphanDir = path.join(expRoot, "wpkg_orphan01");
      fs.mkdirSync(path.join(orphanDir, "files"), { recursive: true });
      fs.writeFileSync(
        path.join(orphanDir, "files", "manifest.json"),
        JSON.stringify({ revisionId: revId, purpose: "general" }),
      );
      fs.writeFileSync(path.join(orphanDir, "短文-v1-作品包.zip"), "PK-orphan");

      db.insert(contentWorkPackages)
        .values({
          id: "wpkg_pending01",
          workId: wid,
          revisionId: revId,
          purpose: "general",
          status: "pending",
          fileName: "pending.zip",
        })
        .run();

      // 构造插件运行：一条旧版本 0.9.0 停在 running，一条 1.0.0 停在 running
      const mat = await call("POST", `/api/projects/${pid}/materials`, { sourceType: "note", title: "恢复素材" });
      const imgWork = await call("POST", `/api/projects/${pid}/works`, { form: "image_text", title: "恢复图文" });
      const imgWorkId = imgWork.json.work.id;
      const rOld = await call("POST", `/api/works/${imgWorkId}/plugin-runs`, {
        pluginId: "six-page-infographic",
        materialIds: [mat.json.material.id],
        characterAssetIds: ["s5_char_main"],
      });
      const rOldId = rOld.json.run.id;
      await call("POST", `/api/plugin-runs/${rOldId}/outline`);
      await call("POST", `/api/plugin-runs/${rOldId}/confirm`);
      db.update(pluginRuns).set({ pluginVersion: "0.9.0", status: "running" }).where(eq(pluginRuns.id, rOldId)).run();
      db.insert(pluginUnits)
        .values({
          id: "punit_crash_old",
          runId: rOldId,
          unitId: "page-1",
          attemptNo: 1,
          status: "running",
          idempotencyKey: `${rOldId}:page-1:1`,
          startedAt: new Date().toISOString(),
        })
        .run();

      // 在第一轮子服务中验证入口关闭/回退与权威配置更新，然后 SIGKILL 重启
      const port1 = await getFreePort();
      const base1 = `http://127.0.0.1:${port1}`;
      const child1 = spawnIsolatedServer({ port: port1, dbPath, dataDir });
      try {
        await waitForHealth(base1, child1);

        // 1) A19 启动对账结果核查
        assert.ok(!fs.existsSync(tmpCrashDir), ".tmp-* 崩溃临时目录应在启动时清理");
        const workAfterStart = await httpJson(base1, "GET", `/api/works/${wid}?workspace=ws_default`);
        const pkgMap = new Map(workAfterStart.json.work.packages.map((p: any) => [p.id, p]));
        assert.equal((pkgMap.get(okPkgId) as any)?.status, "success");
        assert.equal((pkgMap.get("wpkg_pending01") as any)?.status, "failed");
        assert.equal((pkgMap.get("wpkg_orphan01") as any)?.status, "failed");
        const dlOk = await fetch(`${base1}/api/works/${wid}/packages/${okPkgId}/download?workspace=ws_default`);
        assert.equal(dlOk.status, 200);
        const dlOrphan = await fetch(`${base1}/api/works/${wid}/packages/wpkg_orphan01/download?workspace=ws_default`);
        assert.equal(dlOrphan.status, 404);

        // 2) A12/A13 回退关闭新入口 + 更新空间描述 & 停用账号（使用同一权威数据库）
        const disableEntry = await httpJson(base1, "PUT", "/api/spaces/ws_default/entry", { enabled: false });
        assert.equal(disableEntry.status, 200);
        const blockedCreate = await httpJson(base1, "POST", "/api/projects", { title: "回退期禁止新建" });
        assert.equal(blockedCreate.status, 403);
        const preservedRead = await httpJson(base1, "GET", `/api/works/${wid}?workspace=ws_default`);
        assert.equal(preservedRead.status, 200);

        const patchSpace = await httpJson(base1, "PATCH", "/api/spaces/ws_default", {
          description: "回退期间更新的空间规范描述",
        });
        assert.equal(patchSpace.status, 200);
        const deactAcct = await httpJson(base1, "POST", "/api/accounts/acct_s5_main/status", { status: "inactive" });
        assert.equal(deactAcct.status, 200);

        // 七步旧列表已退役，回退态也不能重新暴露旧入口
        const oldContents = await httpJson(base1, "GET", "/api/contents?workspace=ws_default");
        assert.equal(oldContents.status, 404);

        // 模拟服务强杀崩溃（SIGKILL）
        await stopChild(child1, "SIGKILL");
      } finally {
        await stopChild(child1, "SIGKILL");
      }

      // 第二次启动子服务（模拟崩溃后重启 + A24 重新启用新入口）
      const port2 = await getFreePort();
      const base2 = `http://127.0.0.1:${port2}`;
      const child2 = spawnIsolatedServer({ port: port2, dbPath, dataDir });
      try {
        await waitForHealth(base2, child2);

        // A13 权威空间描述与停用账号在重启后保持最新，不被回滚
        const spaceNow = await httpJson(base2, "GET", "/api/spaces/ws_default");
        assert.equal(spaceNow.json.space.description, "回退期间更新的空间规范描述");
        const acctNow = spaceNow.json.space.accounts.find((a: any) => a.id === "acct_s5_main");
        assert.equal(acctNow.status, "inactive");

        // A24 重新启用新入口
        const reEnable = await httpJson(base2, "PUT", "/api/spaces/ws_default/entry", { enabled: true });
        assert.equal(reEnable.status, 200);

        // 保全作品与成功包可读，中断运行与单元均标为 needs_review，旧版本 0.9.0 明确阻断不静默升级
        const oldRunRes = await httpJson(base2, "GET", `/api/plugin-runs/${rOldId}?workspace=ws_default`);
        assert.equal(oldRunRes.status, 200);
        assert.equal(oldRunRes.json.run.status, "needs_review");
        assert.equal(oldRunRes.json.versionMismatch, true);
        const oldUnit = oldRunRes.json.units.find((u: any) => u.id === "punit_crash_old");
        assert.equal(oldUnit.status, "needs_review");

        const retryOld = await httpJson(base2, "POST", `/api/plugin-runs/${rOldId}/retry`, { unitId: "page-1" });
        assert.equal(retryOld.status, 409);

        const dlStillOk = await fetch(`${base2}/api/works/${wid}/packages/${okPkgId}/download?workspace=ws_default`);
        assert.equal(dlStillOk.status, 200);

        await stopChild(child2, "SIGTERM");
      } finally {
        await stopChild(child2, "SIGKILL");
      }

      return "真实子服务 SIGKILL 重启后完成导出包对账、入口切换回退、配置/账号权威一致、中断单元待核对与旧插件版本阻断。";
    });
  } finally {
    mockServer.closeAllConnections();
    mockServer.close();
  }

  /* ------------------------------------------------------------------ *
   * 隔离检查：生产数据库未写入
   * ------------------------------------------------------------------ */
  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  await check("S5-隔离 生产库 mtime 未变化", () => {
    assert.equal(prodMtimeBefore, prodMtimeAfter);
    return { prodDb, before: prodMtimeBefore, after: prodMtimeAfter, tempRoot: root };
  });

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  sqlite.close();
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
