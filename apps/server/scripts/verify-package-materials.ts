/**
 * 制作包素材清单校验的隔离验收（docs/43 · P2 制作包不校验素材是否齐备）。
 *
 * 只使用临时数据库与临时目录，不读写 data/app.db。
 * 重点：定稿后移除 / 删除选材，制作包与导出结果必须能说明哪一项已不可用。
 */
const { runMigrations } = await import("@ws/db");
const core = await import("@ws/core");
const fs = (await import("node:fs")).default;
const os = (await import("node:os")).default;
const path = (await import("node:path")).default;

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
}

function readManifest(packagePath: string): {
  materials?: Array<{ index: number; title: string; status: string }>;
  pending?: string[];
} | null {
  const manifestPath = path.join(path.dirname(packagePath), "files", "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  return JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    materials?: Array<{ index: number; title: string; status: string }>;
    pending?: string[];
  };
}

const videoBody = {
  schemaVersion: 1,
  shots: [{ index: 0, visual: "货架前，手持两瓶同款饮料", narration: "先看净含量，再算单价。" }],
};

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-pkg-materials-"));
  const dataDir = path.join(root, "data");
  const prodDb = path.resolve(process.cwd(), "../../data/app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  const { db, sqlite } = runMigrations(path.join(root, "app.db"));

  const project = core.createProject(db, { workspaceId: "ws_default", title: "素材清单验收" });
  const m1 = core.addProjectMaterial(db, {
    projectId: project.id,
    workspaceId: "ws_default",
    sourceType: "note",
    title: "超市价签照片",
    excerpt: "同一规格换成小包装后，单价从 0.32 元/100ml 涨到 0.41 元/100ml。",
    sourceUrl: "manual://note-1",
  });
  const m2 = core.addProjectMaterial(db, {
    projectId: project.id,
    workspaceId: "ws_default",
    sourceType: "reference",
    title: "某平台的包装缩水报道",
    excerpt: "多家品牌在 2024 年调整了包装容量。",
    sourceUrl: "https://example.com/report",
  });

  const work = core.createWork(db, {
    projectId: project.id,
    workspaceId: "ws_default",
    form: "video",
    title: "视频验收",
  });
  let rev = (core.getWork(db, work.id, "ws_default") as { draftRevision: number }).draftRevision;
  core.saveWorkDraft(db, {
    workId: work.id,
    workspaceId: "ws_default",
    title: "视频验收",
    body: videoBody,
    expectedRevision: rev,
  });
  rev = (core.getWork(db, work.id, "ws_default") as { draftRevision: number }).draftRevision;
  const finalized = core.finalizeWork(db, {
    workId: work.id,
    workspaceId: "ws_default",
    expectedRevision: rev,
  }) as { revisionId: string };

  const workDetail = core.getWork(db, work.id, "ws_default") as {
    revisions: Array<{ id: string; revisionNo: number }>;
  };
  const revisionId = finalized.revisionId ?? workDetail.revisions[0]!.id;

  // 第一次导出：两项素材都可用
  const first = await core.exportWorkPackage(db, {
    workId: work.id,
    workspaceId: "ws_default",
    revisionId,
    purpose: "production",
    dataDir,
  });
  const firstFiles = path.join(path.dirname(first.filePath), "files");
  check(
    "P01 首次导出无待补齐事项",
    first.status === "success" && (first.pending ?? []).length === 0 && (first.staleMaterials ?? []).length === 0,
    { pending: first.pending, staleMaterials: first.staleMaterials },
  );
  check(
    "P02 制作包生成可读的 materials.md",
    fs.existsSync(path.join(firstFiles, "materials.md")),
    fs.existsSync(firstFiles) ? fs.readdirSync(firstFiles) : "no files dir",
  );
  const firstMaterialsMd = fs.existsSync(path.join(firstFiles, "materials.md"))
    ? fs.readFileSync(path.join(firstFiles, "materials.md"), "utf8")
    : "";
  check(
    "P03 清单含两项素材标题与可用状态",
    firstMaterialsMd.includes("超市价签照片") &&
      firstMaterialsMd.includes("某平台的包装缩水报道") &&
      firstMaterialsMd.includes("可用"),
    firstMaterialsMd.slice(0, 200),
  );
  const firstManifest = readManifest(first.filePath);
  check(
    "P04 manifest 写入结构化素材清单",
    !!firstManifest &&
      (firstManifest.materials ?? []).length === 2 &&
      (firstManifest.materials ?? []).every((m) => m.status === "ok"),
    firstManifest?.materials,
  );

  // 移除第一项后复用同版本：旧包内容不变，但导出结果必须提示素材已不可用
  core.removeProjectMaterial(db, {
    projectId: project.id,
    workspaceId: "ws_default",
    materialId: m1.id,
  });
  const second = await core.exportWorkPackage(db, {
    workId: work.id,
    workspaceId: "ws_default",
    revisionId,
    purpose: "production",
    dataDir,
  });
  check(
    "P05 复用既有包时仍返回已移除素材",
    second.reused === true &&
      (second.staleMaterials ?? []).some((s) => s.includes("已移除") && s.includes("超市价签照片")),
    { reused: second.reused, staleMaterials: second.staleMaterials },
  );
  const secondManifest = readManifest(second.filePath);
  check(
    "P06 复用不覆盖旧包内的素材快照",
    (secondManifest?.materials ?? []).length === 2 &&
      (secondManifest?.materials ?? []).every((m) => m.status === "ok"),
    secondManifest?.materials,
  );

  // 硬删第二项：模拟「素材记录已不存在」
  sqlite.prepare("DELETE FROM content_project_materials WHERE id = ?").run(m2.id);
  const third = await core.exportWorkPackage(db, {
    workId: work.id,
    workspaceId: "ws_default",
    revisionId,
    purpose: "production",
    dataDir,
  });
  check(
    "P07 素材记录被硬删后报为缺失",
    (third.staleMaterials ?? []).some((s) => s.includes("缺失") && s.includes("某平台的包装缩水报道")),
    third.staleMaterials,
  );

  // 无选材的项目：制作包不应凭空生成空清单
  const bareProject = core.createProject(db, { workspaceId: "ws_default", title: "无选材项目" });
  const bareWork = core.createWork(db, {
    projectId: bareProject.id,
    workspaceId: "ws_default",
    form: "video",
    title: "无选材视频",
  });
  let bareRev = (core.getWork(db, bareWork.id, "ws_default") as { draftRevision: number }).draftRevision;
  core.saveWorkDraft(db, {
    workId: bareWork.id,
    workspaceId: "ws_default",
    title: "无选材视频",
    body: videoBody,
    expectedRevision: bareRev,
  });
  bareRev = (core.getWork(db, bareWork.id, "ws_default") as { draftRevision: number }).draftRevision;
  const bareFinal = core.finalizeWork(db, {
    workId: bareWork.id,
    workspaceId: "ws_default",
    expectedRevision: bareRev,
  }) as { revisionId: string };
  const bare = await core.exportWorkPackage(db, {
    workId: bareWork.id,
    workspaceId: "ws_default",
    revisionId: bareFinal.revisionId,
    purpose: "production",
    dataDir,
  });
  check(
    "P08 无选材时不生成 materials.md",
    !fs.existsSync(path.join(path.dirname(bare.filePath), "files", "materials.md")),
    fs.readdirSync(path.join(path.dirname(bare.filePath), "files")),
  );

  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  check("P09 生产库未被读写", prodMtimeBefore === prodMtimeAfter, {
    before: prodMtimeBefore,
    after: prodMtimeAfter,
  });

  fs.rmSync(root, { recursive: true, force: true });
}

await main();

let failed = 0;
for (const c of checks) {
  if (!c.ok) failed += 1;
  console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}${c.ok ? "" : ` -> ${c.detail}`}`);
}
console.log(`\n${checks.length - failed}/${checks.length} passed`);
if (failed > 0) process.exitCode = 1;