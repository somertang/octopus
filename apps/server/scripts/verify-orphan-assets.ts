/**
 * 项目图片孤儿盘点与清理的隔离验收（docs/43 · P2 孤儿文件清理）。
 *
 * 只使用临时数据库与临时目录，不读写 data/app.db。
 * 重点：仍在被草稿 / 冻结版本引用的图片不得被清理；盘点本身不得删除文件。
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

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from("WEBPVP8 "),
  Buffer.alloc(16, 1),
]);

const A = `${"a".repeat(64)}.png`; // 被冻结版本引用
const B = `${"b".repeat(64)}.jpg`; // 被当前草稿引用
const C = `${"c".repeat(64)}.webp`; // 无任何引用
const D = `${"d".repeat(64)}.png`; // 仅在草稿里引用、磁盘不存在

const imageBody = (id: string, file: string, caption: string) => ({
  schemaVersion: 1,
  items: [{ id, imageRef: `asset:${file}`, caption }],
  copy: "",
});

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-orphan-"));
  const dataDir = path.join(root, "data");
  const prodDb = path.resolve(process.cwd(), "../../data/app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  const { db } = runMigrations(path.join(root, "app.db"));

  const project = core.createProject(db, { workspaceId: "ws_default", title: "孤儿盘点验收" });
  const work = core.createWork(db, {
    projectId: project.id,
    workspaceId: "ws_default",
    form: "image_text",
    title: "图文验收",
  });
  const dir = path.join(dataDir, "project-assets", project.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, A), PNG);
  fs.writeFileSync(path.join(dir, B), JPG);
  fs.writeFileSync(path.join(dir, C), WEBP);

  // 先定稿引用 A，再把草稿换成引用 B —— A 只剩冻结版本在用
  let rev = (core.getWork(db, work.id, "ws_default") as { draftRevision: number }).draftRevision;
  core.saveWorkDraft(db, {
    workId: work.id,
    workspaceId: "ws_default",
    title: "图文验收",
    body: imageBody("i1", A, "第一页"),
    expectedRevision: rev,
  });
  rev = (core.getWork(db, work.id, "ws_default") as { draftRevision: number }).draftRevision;
  core.finalizeWork(db, { workId: work.id, workspaceId: "ws_default", expectedRevision: rev });
  rev = (core.getWork(db, work.id, "ws_default") as { draftRevision: number }).draftRevision;
  core.saveWorkDraft(db, {
    workId: work.id,
    workspaceId: "ws_default",
    title: "图文验收",
    body: imageBody("i2", B, "第二页"),
    expectedRevision: rev,
  });

  const report = core.inspectProjectAssetOrphans(db, { dataDir, workspaceId: "ws_default" });
  check("O01 扫到全部 3 个项目图片", report.totalFiles === 3, report.totalFiles);
  check("O02 草稿与冻结版本引用的图片均计为已引用", report.referencedFiles === 2, report.referencedFiles);
  check(
    "O03 只有真正无引用的文件被判为孤儿",
    report.orphans.length === 1 && report.orphans[0]?.fileName === C,
    report.orphans.map((o) => o.fileName),
  );
  check(
    "O04 盘点不删除任何文件",
    [A, B, C].every((f) => fs.existsSync(path.join(dir, f))),
    fs.readdirSync(dir),
  );

  // 默认保护期：刚写入的文件不应被清理
  const guarded = core.pruneProjectAssetOrphans(db, { dataDir, workspaceId: "ws_default" });
  check(
    "O05 文件龄不足一小时时跳过清理",
    guarded.deleted.length === 0 && guarded.skipped.length === 1 && fs.existsSync(path.join(dir, C)),
    { deleted: guarded.deleted.length, skipped: guarded.skipped.length },
  );

  // 自定义更长保护期优先于默认值
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(path.join(dir, C), old, old);
  const longerGuard = core.pruneProjectAssetOrphans(db, { dataDir, workspaceId: "ws_default", olderThanMs: 4 * 60 * 60 * 1000 });
  check("O05b 自定义四小时保护期跳过两小时前文件", longerGuard.deleted.length === 0 && fs.existsSync(path.join(dir, C)), longerGuard.skipped);

  // 恢复默认一小时保护期后清理
  const pruned = core.pruneProjectAssetOrphans(db, { dataDir, workspaceId: "ws_default" });
  check(
    "O06 超过保护期的孤儿被删除",
    pruned.deleted.length === 1 && pruned.deleted[0]?.fileName === C && !fs.existsSync(path.join(dir, C)),
    pruned.deleted.map((d) => d.fileName),
  );
  check(
    "O07 仍在引用的图片未被误删",
    fs.existsSync(path.join(dir, A)) && fs.existsSync(path.join(dir, B)),
    { A: fs.existsSync(path.join(dir, A)), B: fs.existsSync(path.join(dir, B)) },
  );

  // 引用了但磁盘缺失：应单独报出，而不是当成孤儿删掉
  rev = (core.getWork(db, work.id, "ws_default") as { draftRevision: number }).draftRevision;
  core.saveWorkDraft(db, {
    workId: work.id,
    workspaceId: "ws_default",
    title: "图文验收",
    body: imageBody("i3", D, "缺图页"),
    expectedRevision: rev,
  });
  const afterMissing = core.inspectProjectAssetOrphans(db, { dataDir, workspaceId: "ws_default" });
  check(
    "O08 引用了但磁盘缺失的文件报为数据不一致",
    afterMissing.missing.length === 1 && afterMissing.missing[0]?.fileName === D,
    afterMissing.missing.map((m) => m.fileName),
  );

  // 同空间多项目：孤儿应一并纳入；另一空间则不应看见本空间文件
  const otherProject = core.createProject(db, {
    workspaceId: "ws_default",
    title: "同空间第二个项目",
  });
  const otherDir = path.join(dataDir, "project-assets", otherProject.id);
  fs.mkdirSync(otherDir, { recursive: true });
  const E = `${"e".repeat(64)}.png`;
  fs.writeFileSync(path.join(otherDir, E), PNG);
  const scoped = core.inspectProjectAssetOrphans(db, { dataDir, workspaceId: "ws_default" });
  check(
    "O09 同空间多项目的孤儿一并纳入盘点",
    scoped.orphans.some((o) => o.fileName === E) && scoped.totalFiles === 3,
    { orphanFiles: scoped.orphans.map((o) => o.fileName), totalFiles: scoped.totalFiles },
  );

  const foreign = core.inspectProjectAssetOrphans(db, { dataDir, workspaceId: "ws_other" });
  check(
    "O10 其他空间盘点不含本空间文件",
    foreign.totalFiles === 0 && foreign.orphans.length === 0,
    { totalFiles: foreign.totalFiles, orphans: foreign.orphans.length },
  );

  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  check("O11 生产库未被读写", prodMtimeBefore === prodMtimeAfter, {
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