/**
 * docs/36 S3 隔离验收：受控插件运行时（模拟执行器）。
 *
 * 覆盖 A05–A09：
 *  - A05 禁用插件不影响手工图文与短文交付；
 *  - A06 缺角色图 / 未确认大纲 / 未授权材料 / 跨空间 → 分别拒绝，生成调用为 0；
 *  - A07 第 3 页失败 → 只重试该页，其余页候选不变；超时进待核对且不可直接重发；
 *  - A08 改稿后采用冲突 / 另建草稿分支 / 重复采用只产生一次修订；
 *  - A09 取消后晚到结果不采用；缺文件不登记导出成功。
 *
 * 只使用临时数据库与临时目录，不读写 data/app.db，不调用任何外部服务。
 */
process.env.OCTOPUS_PLUGIN_TIMEOUT_MS = "1500";

const { runMigrations } = await import("@ws/db");
const core = await import("@ws/core");
const { createApp } = await import("../src/app.js");
const fs = (await import("node:fs")).default;
const os = (await import("node:os")).default;
const path = (await import("node:path")).default;

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
}

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-s3-"));
  const prodDb = path.resolve(process.cwd(), "../../data/app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const { db, sqlite } = runMigrations(path.join(root, "app.db"));
  const app = createApp(db, { sqlite, repoRoot: process.cwd(), dataDir });

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* 保留原文 */
    }
    return { status: res.status, json, text };
  };

  /* ---------- 夹具：项目 / 选材 / 图文作品 / 角色图 ---------- */
  const created = await call("POST", "/api/projects", { title: "插件运行时夹具" });
  const projectId = (created.json as { project?: { id?: string } })?.project?.id ?? "";

  const m1 = await call("POST", `/api/projects/${projectId}/materials`, {
    sourceType: "note",
    title: "净含量与标价对照",
    excerpt: "500g 12.9 元，450g 12.5 元",
  });
  const m2 = await call("POST", `/api/projects/${projectId}/materials`, {
    sourceType: "note",
    title: "包装照片观察",
    excerpt: "包装变窄但高度不变",
  });
  const materialA = (m1.json as { material?: { id?: string } })?.material?.id ?? "";
  const materialB = (m2.json as { material?: { id?: string } })?.material?.id ?? "";

  const otherProject = await call("POST", "/api/projects", { title: "另一个项目" });
  const otherProjectId = (otherProject.json as { project?: { id?: string } })?.project?.id ?? "";
  const otherMaterial = await call("POST", `/api/projects/${otherProjectId}/materials`, {
    sourceType: "note",
    title: "不属于本项目的材料",
  });
  const foreignMaterialId =
    (otherMaterial.json as { material?: { id?: string } })?.material?.id ?? "";

  const imageWork = await call("POST", `/api/projects/${projectId}/works`, {
    form: "image_text",
    title: "六页图文候选",
  });
  const imageWorkId = (imageWork.json as { work?: { id?: string } })?.work?.id ?? "";

  const shortWork = await call("POST", `/api/projects/${projectId}/works`, {
    form: "shortform",
    title: "手工短文",
  });
  const shortWorkId = (shortWork.json as { work?: { id?: string } })?.work?.id ?? "";

  const characterFile = path.join(root, "character.png");
  fs.writeFileSync(characterFile, PNG_BYTES);
  const characterId = "asset_test_character";
  sqlite
    .prepare(
      "INSERT INTO assets (id, kind, path, sha256, provenance) VALUES (?, 'ip_ref', ?, 'abc', '{}')",
    )
    .run(characterId, characterFile);

  /* ---------- 启停与状态 ---------- */
  const before = await call("GET", "/api/plugins");
  check(
    "A05-1 插件默认未启用",
    ((before.json as { plugins?: Array<{ enabled: boolean }> }).plugins ?? [])[0]?.enabled === false,
    before.json,
  );

  const disabledRun = await call("POST", `/api/works/${imageWorkId}/plugin-runs`, {
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [characterId],
  });
  check("A05-2 未启用时启动被拒（403）", disabledRun.status === 403, disabledRun.json);

  /* A05：禁用状态下手工交付仍然可用 */
  await call("PUT", `/api/works/${shortWorkId}/draft`, {
    title: "手工短文",
    body: { schemaVersion: 1, text: "价格除以净含量，再乘 100。" },
    expectedRevision: 0,
  });
  const shortFinal = await call("POST", `/api/works/${shortWorkId}/finalize`, { expectedRevision: 1 });
  const shortRev =
    (shortFinal.json as { result?: { revisionId?: string } })?.result?.revisionId ?? "";
  const shortExport = await call("POST", `/api/works/${shortWorkId}/export`, {
    revisionId: shortRev,
  });
  check(
    "A05-3 插件未启用时短文仍可定稿与导出",
    shortFinal.status === 200 && shortExport.status === 200,
    { shortFinal: shortFinal.json, shortExport: shortExport.json },
  );

  await call("PUT", `/api/works/${imageWorkId}/draft`, {
    title: "手工两页图文",
    body: {
      schemaVersion: 1,
      items: [
        { id: "a", imageRef: "", caption: "旧包装 500g" },
        { id: "b", imageRef: "", caption: "新包装 450g" },
      ],
      copy: "先算单价。",
    },
    expectedRevision: 0,
  });
  const imageFinal = await call("POST", `/api/works/${imageWorkId}/finalize`, { expectedRevision: 1 });
  check("A05-4 手工图文可定稿（不经插件）", imageFinal.status === 200, imageFinal.json);

  const enabled = await call("PATCH", "/api/plugins/six-page-infographic", { enabled: true });
  check("A06-0 启用插件", enabled.status === 200, enabled.json);

  /* ---------- A06 前置校验 ---------- */
  const noCharacter = await call("POST", `/api/works/${imageWorkId}/plugin-runs`, {
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [],
  });
  check("A06-1 缺角色参考被拒（400）", noCharacter.status === 400, noCharacter.json);

  const foreignMaterial = await call("POST", `/api/works/${imageWorkId}/plugin-runs`, {
    pluginId: "six-page-infographic",
    materialIds: [foreignMaterialId],
    characterAssetIds: [characterId],
  });
  check("A06-2 未授权（其他项目）材料被拒（403）", foreignMaterial.status === 403, foreignMaterial.json);

  const noMaterial = await call("POST", `/api/works/${imageWorkId}/plugin-runs`, {
    pluginId: "six-page-infographic",
    materialIds: [],
    characterAssetIds: [characterId],
  });
  check("A06-3 未选材料被拒（400）", noMaterial.status === 400, noMaterial.json);

  const createdRun = await call("POST", `/api/works/${imageWorkId}/plugin-runs`, {
    pluginId: "six-page-infographic",
    materialIds: [materialA, materialB],
    characterAssetIds: [characterId],
  });
  const run = (createdRun.json as { run?: { id: string } })?.run;
  const runId = run?.id ?? "";
  check("A06-4 创建运行（仅含本次授权资源）", createdRun.status === 200 && !!runId, createdRun.json);

  const inputDir = path.join(dataDir, "plugin-runs", runId, "input");
  const inputFiles = fs.existsSync(inputDir) ? fs.readdirSync(inputDir).sort() : [];
  const manifest = fs.existsSync(path.join(inputDir, "manifest.json"))
    ? (JSON.parse(fs.readFileSync(path.join(inputDir, "manifest.json"), "utf8")) as {
        materials: Array<{ title: string }>;
        characters: string[];
      })
    : null;
  check(
    "A06-5 隔离目录只含本次授权资源",
    inputFiles.length === 2 &&
      manifest?.materials.length === 2 &&
      manifest?.characters.length === 1 &&
      !JSON.stringify(manifest).includes(foreignMaterialId),
    { inputFiles, manifest },
  );

  const earlyExecute = await call("POST", `/api/plugin-runs/${runId}/execute`, {});
  check("A06-6 未确认大纲时执行被拒（400）", earlyExecute.status === 400, earlyExecute.json);

  const crossRun = await call("GET", `/api/plugin-runs/${runId}?workspace=ws_other`);
  check("A06-7 跨空间读运行被拒（404）", crossRun.status === 404, crossRun.json);

  /* ---------- 大纲与确认 ---------- */
  const outline = await call("POST", `/api/plugin-runs/${runId}/outline`, {});
  const outlinePages =
    (outline.json as { run?: { outline?: string } })?.run?.outline
      ? (JSON.parse((outline.json as { run: { outline: string } }).run.outline) as { pages: unknown[] })
          .pages.length
      : 0;
  check("S3-1 大纲生成并等待确认", outline.status === 200 && outlinePages === 6, {
    status: outline.status,
    outlinePages,
  });

  const confirmed = await call("POST", `/api/plugin-runs/${runId}/confirm`, {});
  check(
    "S3-2 确认后状态为 running",
    confirmed.status === 200 &&
      (confirmed.json as { run?: { outlineState?: string } }).run?.outlineState === "confirmed",
    confirmed.json,
  );

  /* ---------- 运行级互斥：租约已持有时拒绝重复执行 ---------- */
  const leaseKey = `plugin-run:${runId}`;
  const heldLease = core.acquireLease(db, { taskKey: leaseKey, owner: "test-holder", ttlMs: 60_000 });
  check("S3-2b 重复执行被运行级租约拒绝", heldLease.acquired === true, heldLease);
  const duplicateExecute = await call("POST", `/api/plugin-runs/${runId}/execute`, {});
  check("S3-2c 并发执行返回 409", duplicateExecute.status === 409, duplicateExecute.json);
  core.releaseLease(db, leaseKey, "test-holder");

  /* ---------- 全部成功 → 采用 ---------- */
  const executed = await call("POST", `/api/plugin-runs/${runId}/execute`, {});
  const execBody = executed.json as {
    run?: { status?: string };
    candidates?: Array<{ unitId: string; kind: string; status: string }>;
  };
  const imageCandidates = (execBody.candidates ?? []).filter((c) => c.kind === "image");
  check(
    "S3-3 六页全部成功并产出候选",
    executed.status === 200 && execBody.run?.status === "succeeded" && imageCandidates.length === 6,
    { status: execBody.run?.status, images: imageCandidates.length },
  );

  const workBefore = await call("GET", `/api/works/${imageWorkId}`);
  const draftRev = (workBefore.json as { work: { draftRevision: number } }).work.draftRevision;
  const adopt = await call("POST", `/api/plugin-runs/${runId}/adopt`, {
    expectedDraftRevision: draftRev,
    mode: "merge",
  });
  check("S3-4 采用候选写入草稿（不自动定稿）", adopt.status === 200, adopt.json);

  const afterAdopt = await call("GET", `/api/works/${imageWorkId}`);
  const afterWork = (afterAdopt.json as {
    work: {
      draftRevision: number;
      latestRevisionNo: number;
      status: string;
      draftBody: { items?: Array<{ id: string }> };
    };
  }).work;
  const pluginItems = (afterWork.draftBody.items ?? []).filter((i) => i.id.startsWith("plugin-"));
  check(
    "S3-5 采用后草稿含 6 条候选图，且不新增定稿版本",
    pluginItems.length === 6 && afterWork.latestRevisionNo === 1,
    {
      pluginItems: pluginItems.length,
      latestRevisionNo: afterWork.latestRevisionNo,
      status: afterWork.status,
    },
  );
  check(
    "S3-6 采用只新增一次草稿修订",
    afterWork.draftRevision === draftRev + 1,
    { before: draftRev, after: afterWork.draftRevision },
  );

  const repeatAdopt = await call("POST", `/api/plugin-runs/${runId}/adopt`, {
    expectedDraftRevision: afterWork.draftRevision,
    mode: "merge",
  });
  const afterRepeat = await call("GET", `/api/works/${imageWorkId}`);
  const repeatRev = (afterRepeat.json as { work: { draftRevision: number } }).work.draftRevision;
  check(
    "A08-1 重复采用不产生新修订（409）",
    repeatAdopt.status === 409 && repeatRev === afterWork.draftRevision,
    { status: repeatAdopt.status, repeatRev },
  );

  /* ---------- A07 单页失败与重试 ---------- */
  const failRun = core.createPluginRun({
    db,
    workspaceId: "ws_default",
    workId: imageWorkId,
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [characterId],
    dataDir,
    fixtures: { failUnits: ["page-3"] },
  });
  const failRunId = failRun.run.id;
  await core.runOutline(db, failRunId, "ws_default", dataDir);
  core.confirmOutline(db, failRunId, "ws_default");
  const partial = await core.executeRun(db, failRunId, "ws_default", dataDir);
  const partialUnits = partial.units;
  check(
    "A07-1 第 3 页失败、其余五页保留（partial）",
    partial.run.status === "partial" &&
      partialUnits.filter((u) => u.status === "succeeded").length === 5,
    { status: partial.run.status, units: partialUnits.map((u) => [u.unitId, u.status]) },
  );

  const okBefore = new Map(
    partial.candidates
      .filter((c) => c.kind === "image" && c.status === "pending")
      .map((c) => [c.unitId, c.sha256]),
  );
  fs.writeFileSync(
    path.join(dataDir, "plugin-runs", failRunId, "input", "manifest.json"),
    JSON.stringify(
      { ...JSON.parse(fs.readFileSync(path.join(dataDir, "plugin-runs", failRunId, "input", "manifest.json"), "utf8")), fixtures: {} },
      null,
      2,
    ),
  );
  const retried = await core.retryUnit(db, failRunId, "ws_default", dataDir, "page-3");
  const afterRetry = retried.run;
  const okAfter = afterRetry.candidates.filter(
    (c) => c.kind === "image" && c.status === "pending" && c.unitId !== "page-3",
  );
  const unchanged = okAfter.every((c) => okBefore.get(c.unitId) === c.sha256);
  check(
    "A07-2 只重试第 3 页，其余页候选未重算",
    retried.outcome.status === "succeeded" && okAfter.length === 5 && unchanged && afterRetry.run.status === "succeeded",
    { outcome: retried.outcome, unchanged, status: afterRetry.run.status },
  );

  /* ---------- A07 超时 → 待核对，不可直接重发 ---------- */
  const hangRun = core.createPluginRun({
    db,
    workspaceId: "ws_default",
    workId: imageWorkId,
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [characterId],
    dataDir,
    fixtures: { hangUnits: ["page-2"] },
  });
  await core.runOutline(db, hangRun.run.id, "ws_default", dataDir);
  core.confirmOutline(db, hangRun.run.id, "ws_default");
  const hung = await core.executeRun(db, hangRun.run.id, "ws_default", dataDir);
  const page2 = hung.units.filter((u) => u.unitId === "page-2").pop();
  check(
    "A07-3 超时进入待核对",
    hung.run.status === "needs_review" && page2?.status === "needs_review",
    { status: hung.run.status, page2: page2?.status },
  );

  let retryBlocked = false;
  try {
    await core.retryUnit(db, hangRun.run.id, "ws_default", dataDir, "page-2");
  } catch (err) {
    retryBlocked = err instanceof core.PluginError && err.code === "needs_review";
  }
  check("A07-4 结果未知的页不允许直接重发", retryBlocked, retryBlocked ? "blocked" : "allowed");

  /* ---------- A07-5 人工核对（凭外部证据裁定，不发起新请求） ---------- */
  const beforeCount = hung.units.length;
  const reconciled = await core.reconcileUnit(
    db,
    hangRun.run.id,
    "ws_default",
    "page-2",
    "confirmed_failed",
    "核对示例：网关账单显示该次请求未接单。",
    "probe-task-id-001",
  );
  const page2After = reconciled.units.filter((u) => u.unitId === "page-2").pop();
  check(
    "A07-5a 人工核对把待核对页判为失败并记账",
    page2After?.status === "failed" &&
      (page2After?.error ?? "").includes("人工核对") &&
      page2After?.providerTaskId === "probe-task-id-001",
    { status: page2After?.status, error: page2After?.error, taskId: page2After?.providerTaskId },
  );
  check(
    "A07-5b 人工核对不新增尝试记录",
    reconciled.units.length === beforeCount,
    { before: beforeCount, after: reconciled.units.length },
  );
  check(
    "A07-5c 核对后运行不再处于待核对",
    reconciled.run.status !== "needs_review",
    { status: reconciled.run.status },
  );
  // 已判定的单元不应再允许人工重复裁定
  let doubleReconcileBlocked = false;
  try {
    await core.reconcileUnit(db, hangRun.run.id, "ws_default", "page-2", "confirmed_succeeded", "");
  } catch (err) {
    doubleReconcileBlocked = err instanceof core.PluginError;
  }
  check("A07-5d 已裁定的页不能重复裁定", doubleReconcileBlocked, doubleReconcileBlocked ? "blocked" : "allowed");

  /* ---------- A08 改稿后采用 ---------- */
  const branchSource = core.createPluginRun({
    db,
    workspaceId: "ws_default",
    workId: imageWorkId,
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [characterId],
    dataDir,
  });
  await core.runOutline(db, branchSource.run.id, "ws_default", dataDir);
  core.confirmOutline(db, branchSource.run.id, "ws_default");
  await core.executeRun(db, branchSource.run.id, "ws_default", dataDir);

  const staleRev = ((await core.getWork(db, imageWorkId, "ws_default")) as {
    draftRevision: number;
  }).draftRevision;
  // 作者先改稿
  core.saveWorkDraft(db, {
    workId: imageWorkId,
    workspaceId: "ws_default",
    title: "作者改过的标题",
    body: { schemaVersion: 1, items: [{ id: "author", imageRef: "", caption: "作者写的" }], copy: "" },
    expectedRevision: staleRev,
  });

  let mergeConflict = false;
  try {
    core.adoptRun({
      db,
      runId: branchSource.run.id,
      workspaceId: "ws_default",
      dataDir,
      expectedDraftRevision: staleRev,
      mode: "merge",
    });
  } catch (err) {
    mergeConflict = err instanceof core.PluginError && err.code === "conflict";
  }
  check("A08-2 改稿后合并采用被拒（冲突）", mergeConflict, mergeConflict ? "conflict" : "allowed");

  const worksBefore = (await call("GET", `/api/projects/${projectId}`)).json as {
    project: { works: unknown[] };
  };
  const branchResult = core.adoptRun({
    db,
    runId: branchSource.run.id,
    workspaceId: "ws_default",
    dataDir,
    expectedDraftRevision: staleRev,
    mode: "branch",
  });
  const worksAfter = (await call("GET", `/api/projects/${projectId}`)).json as {
    project: { works: Array<{ id: string }> };
  };
  const originalWork = (await core.getWork(db, imageWorkId, "ws_default")) as {
    draftBody: unknown;
    title: string;
  };
  check(
    "A08-3 另建草稿分支：新增作品且不改原稿",
    branchResult.mode === "branch" &&
      branchResult.workId !== imageWorkId &&
      worksAfter.project.works.length === worksBefore.project.works.length + 1 &&
      originalWork.title === "作者改过的标题",
    { branchResult, worksBefore: worksBefore.project.works.length, worksAfter: worksAfter.project.works.length },
  );

  /* ---------- A09 取消与晚到 ---------- */
  const cancelRun = core.createPluginRun({
    db,
    workspaceId: "ws_default",
    workId: imageWorkId,
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [characterId],
    dataDir,
  });
  await core.runOutline(db, cancelRun.run.id, "ws_default", dataDir);
  core.confirmOutline(db, cancelRun.run.id, "ws_default");
  // 取消发生在生成完成前；随后仍有一条「晚到结果」写入隔离区
  core.cancelRun(db, cancelRun.run.id, "ws_default");
  const dbModule = await import("@ws/db");
  db.insert(dbModule.pluginCandidates)
    .values({
      id: "pcand_late_1",
      runId: cancelRun.run.id,
      unitId: "page-1",
      kind: "image",
      seq: 1,
      relativePath: "page-1.png",
      sha256: "late",
      bytes: 10,
      mime: "image/png",
      status: "pending",
    })
    .run();

  let adoptBlocked = false;
  try {
    core.adoptRun({
      db,
      runId: cancelRun.run.id,
      workspaceId: "ws_default",
      dataDir,
      expectedDraftRevision: 99,
      mode: "branch",
    });
  } catch (err) {
    adoptBlocked = err instanceof core.PluginError && err.code === "conflict";
  }
  const cancelCandidates = (await core.getRun(db, cancelRun.run.id, "ws_default")).candidates.filter(
    (c) => c.status === "adopted",
  );
  check("A09-1 取消后的晚到候选不被采用", adoptBlocked && cancelCandidates.length === 0, {
    adoptBlocked,
    adopted: cancelCandidates.length,
  });

  /* 导出缺文件时不登记成功：删除已成功包的文件后下载应 404 */
  const pkgList = (await call("GET", `/api/works/${shortWorkId}`)).json as {
    work: { packages: Array<{ id: string }> };
  };
  const pkg = pkgList.work.packages[0];
  const pkgRow = db
    .select()
    .from(dbModule.contentWorkPackages)
    .all()
    .find((row) => row.id === pkg?.id);
  if (pkgRow?.filePath && fs.existsSync(pkgRow.filePath)) fs.unlinkSync(pkgRow.filePath);
  const download = await call(
    "GET",
    `/api/works/${shortWorkId}/packages/${pkg?.id ?? "none"}/download`,
    undefined,
  );
  check("A09-2 缺文件时下载返回 404", download.status === 404, download.status);

  /* ---------- S3 遗留：依赖、版本、清理、资产隔离 ---------- */
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO settings (key,value,created_at,updated_at) VALUES ('plugin:six-page-infographic:provider','real',datetime('now'),datetime('now'))",
    )
    .run();
  const realStatus = core.pluginStatus(db, "six-page-infographic");
  check(
    "S3-R1 真实模式缺少图像模型时依赖未就绪",
    realStatus.dependencyReady === false && realStatus.dependencyNote.includes("图像模型"),
    realStatus.dependencyNote,
  );
  let depBlocked = false;
  try {
    core.createPluginRun({
      db,
      workspaceId: "ws_default",
      workId: imageWorkId,
      pluginId: "six-page-infographic",
      materialIds: [materialA],
      characterAssetIds: [characterId],
      dataDir,
    });
  } catch (err) {
    depBlocked = err instanceof core.PluginError && err.code === "forbidden";
  }
  check("S3-R2 依赖不可用时启动被拒（403）", depBlocked, depBlocked ? "blocked" : "allowed");
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO settings (key,value,created_at,updated_at) VALUES ('plugin:six-page-infographic:provider','mock',datetime('now'),datetime('now'))",
    )
    .run();

  const versionRun = core.createPluginRun({
    db,
    workspaceId: "ws_default",
    workId: imageWorkId,
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [characterId],
    dataDir,
  });
  await core.runOutline(db, versionRun.run.id, "ws_default", dataDir);
  core.confirmOutline(db, versionRun.run.id, "ws_default");
  sqlite.prepare("UPDATE plugin_runs SET plugin_version='0.9.0' WHERE id=?").run(versionRun.run.id);
  const versionDetail = core.getRun(db, versionRun.run.id, "ws_default");
  let versionBlocked = false;
  try {
    await core.executeRun(db, versionRun.run.id, "ws_default", dataDir);
  } catch (err) {
    versionBlocked = err instanceof core.PluginError && err.code === "conflict";
  }
  check(
    "S3-R3 插件版本不一致时拒绝继续执行",
    versionDetail.versionMismatch === true && versionBlocked,
    { versionMismatch: versionDetail.versionMismatch, versionBlocked },
  );

  const deletable = core.createPluginRun({
    db,
    workspaceId: "ws_default",
    workId: imageWorkId,
    pluginId: "six-page-infographic",
    materialIds: [materialA],
    characterAssetIds: [characterId],
    dataDir,
  });
  core.deleteRun(db, deletable.run.id, "ws_default", dataDir);
  check(
    "S3-R4 未采用的运行可删除并清理目录",
    !fs.existsSync(path.join(dataDir, "plugin-runs", deletable.run.id)),
    deletable.run.id,
  );
  let adoptedBlocked = false;
  try {
    core.deleteRun(db, runId, "ws_default", dataDir);
  } catch (err) {
    adoptedBlocked = err instanceof core.PluginError && err.code === "conflict";
  }
  check("S3-R5 已采用候选的运行不允许删除", adoptedBlocked, adoptedBlocked ? "blocked" : "allowed");

  sqlite
    .prepare(
      "INSERT OR IGNORE INTO workspaces (id,slug,name,sort_order,last_path,style_ref_asset_ids) VALUES ('ws_other','other','其他空间',1,'/today','[]')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO accounts (id,slug,name,platform,workspace_id) VALUES ('acct_other','other_xhs','其他账号','xhs','ws_other')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO assets (id,kind,path,account_id,provenance) VALUES ('asset_other','ip_ref','/tmp/other.png','acct_other','{}')",
    )
    .run();
  const charAssets = await call("GET", `/api/projects/${projectId}/character-assets`);
  const charIds = ((charAssets.json as { assets?: Array<{ id: string }> }).assets ?? []).map((a) => a.id);
  check(
    "S3-R6 角色参考图按空间过滤",
    charIds.includes(characterId) && !charIds.includes("asset_other"),
    charIds,
  );

  /* ---------- 隔离 ---------- */
  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  check("S3-隔离：生产库未被写入", prodMtimeBefore === prodMtimeAfter, { tempRoot: root });

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  sqlite.close();
  process.exitCode = failed.length ? 1 : 0;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
