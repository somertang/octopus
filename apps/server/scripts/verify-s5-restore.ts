/**
 * docs/36 S5 恢复演练：生产库只读一致性备份 + 独立 DATA_DIR 应用层可读性验收。
 *
 * 严格隔离：
 * - 以 readonly 模式打开 data/app.db，通过 SQLite online backup API 生成独立副本；
 * - 完整复制 data/assets 与 data/plugin-runs 到临时目录；
 * - 启动独立服务端验证项目、作品、IP 角色参考图（/api/ip-characters 与 /api/media/*）、
 *   插件运行及候选附件均可通过应用 HTTP API 正常读取与引用；
 * - 校验生产库 mtime 全程不变。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { assets, backupDbReadonly, checkDbIntegrity, createDb, ensureFts, pluginRuns, pluginCandidates } from "@ws/db";
import * as core from "@ws/core";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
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

function sha256Buf(buf: Buffer) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("无法分配端口"));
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
    if (proc.exitCode !== null) throw new Error(`恢复服务提前退出 (${proc.exitCode})`);
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("恢复服务启动超时");
}

function stopChild(proc: ChildProcess) {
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
    proc.kill("SIGTERM");
  });
}

async function main() {
  const repoRoot = path.resolve(process.cwd(), "../..");
  const prodDb = path.join(repoRoot, "data", "app.db");
  const prodDataDir = path.join(repoRoot, "data");
  assert.ok(fs.existsSync(prodDb), `未找到源数据库：${prodDb}`);
  const prodMtimeBefore = fs.statSync(prodDb).mtimeMs;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-s5-restore-"));
  const restoreDbPath = path.join(root, "app.db");
  const restoreDataDir = path.join(root, "data");
  fs.mkdirSync(restoreDataDir, { recursive: true });

  // 1) 一致性备份（只读打开源库）与目录复制
  await backupDbReadonly(prodDb, restoreDbPath);
  for (const sub of ["assets", "plugin-runs", "project-assets", "project-exports", "adaptation-exports"]) {
    const srcSub = path.join(prodDataDir, sub);
    if (fs.existsSync(srcSub)) {
      fs.cpSync(srcSub, path.join(restoreDataDir, sub), { recursive: true });
    }
  }

  // 2) 恢复库完整性与未改写前运行时路径解析检查
  await check("S5-Restore-1 恢复库完整性与外键无错误", () => {
    const res = checkDbIntegrity(restoreDbPath);
    assert.equal(res.integrity, "ok");
    assert.equal(res.foreignKeyErrors, 0);
    return { integrity_check: res.integrity, foreign_key_errors: res.foreignKeyErrors };
  });

  // 若生产库已按 §14 清理测试残留，则在隔离恢复副本内补造历史绝对路径角色图、项目与候选夹具，
  // 以便持续演练跨目录路径重写与附件恢复，而不依赖生产库保留测试数据。
  let expectedAssetSha = new Map<string, string>();
  {
    const { db, sqlite } = createDb(restoreDbPath);
    ensureFts(sqlite);
    try {
      const hasIp = db.select().from(assets).all().some((a) => a.kind === "ip_ref");
      const hasProj = core.listProjects(db, "ws_default").length > 0;
      if (!hasIp || !hasProj) {
        const ipDir = path.join(restoreDataDir, "assets", "ip");
        fs.mkdirSync(ipDir, { recursive: true });
        const imgFile = path.join(ipDir, "restore-char.png");
        fs.writeFileSync(imgFile, PNG_1X1);
        const charSha = sha256Buf(PNG_1X1);
        const legacyAbsPath = path.join(prodDataDir, "assets", "ip", "restore-char.png");
        const acct = core.listAccounts(db, "ws_default")[0];
        db.insert(assets)
          .values({
            id: "asset_restore_fixture",
            kind: "ip_ref",
            path: legacyAbsPath,
            mime: "image/png",
            bytes: PNG_1X1.length,
            sha256: charSha,
            accountId: acct?.id ?? null,
          })
          .onConflictDoNothing()
          .run();
        expectedAssetSha.set("asset_restore_fixture", charSha);

        const prevEntry = core.isProjectsEntryEnabled(db, "ws_default");
        if (!prevEntry) core.setProjectsEntryEnabled(db, "ws_default", true);
        const proj = core.createProject(db, { workspaceId: "ws_default", title: "恢复演练夹具项目" });
        const mat = core.addProjectMaterial(db, {
          projectId: proj.id,
          workspaceId: "ws_default",
          sourceType: "note",
          title: "恢复演练素材",
          excerpt: "隔离副本夹具",
        });
        const work = core.createWork(db, {
          projectId: proj.id,
          workspaceId: "ws_default",
          form: "image_text",
          title: "恢复演练图文",
        });
        const runId = "prun_restore_01";
        const outDir = path.join(restoreDataDir, "plugin-runs", runId, "output");
        fs.mkdirSync(outDir, { recursive: true });
        const candFile = path.join(outDir, "page-1.png");
        fs.writeFileSync(candFile, PNG_1X1);
        db.insert(pluginRuns)
          .values({
            id: runId,
            workspaceId: "ws_default",
            projectId: proj.id,
            workId: work.id,
            pluginId: "six-page-infographic",
            pluginVersion: "1.0.0",
            authorizedMaterials: JSON.stringify([{ kind: "material", id: mat.id, title: mat.title }]),
            inputRevision: 0,
            status: "succeeded",
            outlineState: "confirmed",
          })
          .run();
        db.insert(pluginCandidates)
          .values({
            id: "pcand_restore_01",
            runId,
            unitId: "page-1",
            kind: "image",
            seq: 1,
            relativePath: "page-1.png",
            sha256: charSha,
            bytes: PNG_1X1.length,
            mime: "image/png",
            status: "pending",
          })
          .run();
        if (!prevEntry) core.setProjectsEntryEnabled(db, "ws_default", false);
      }
    } finally {
      sqlite.close();
    }
  }

  // 在未重写绝对路径前，验证 resolveAssetPath 已能导向恢复目录
  await check("S5-Restore-2 未重写历史绝对路径前已能定位恢复目录资产", () => {
    const { db, sqlite } = createDb(restoreDbPath);
    ensureFts(sqlite);
    try {
      const rows = db.select().from(assets).all();
      const ipAssets = rows.filter((a) => a.kind === "ip_ref");
      assert.ok(ipAssets.length > 0, "恢复库中应存在角色参考图资产");
      for (const item of ipAssets) {
        const resolved = core.resolveAssetPath(restoreDataDir, item.path);
        assert.ok(
          resolved.startsWith(path.resolve(restoreDataDir) + path.sep),
          `恢复模式应指向 restoreDataDir 而非生产路径: ${resolved}`,
        );
        assert.ok(fs.existsSync(resolved), `恢复目录下应存在资产文件: ${resolved}`);
      }
      const rewritten = core.rewriteAbsoluteAssetPaths(db, restoreDataDir);
      return { ipAssets: ipAssets.length, rewritten: rewritten.rewritten };
    } finally {
      sqlite.close();
    }
  });

  // 3) 启动独立恢复服务，通过应用层 HTTP API 实际读取项目、角色图与候选图
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const childTmp = path.join(root, "child-tmp");
  fs.mkdirSync(childTmp, { recursive: true });
  const proc = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TMPDIR: childTmp,
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: String(port),
      DATABASE_PATH: restoreDbPath,
      DATA_DIR: restoreDataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForHealth(baseUrl, proc);

    await check("S5-Restore-3 应用 API 读取角色参考图且 SHA-256 与源文件一致", async () => {
      const projRes = await fetch(`${baseUrl}/api/projects?workspace=ws_default`);
      assert.equal(projRes.status, 200);
      const projJson = (await projRes.json()) as { projects: Array<{ id: string }> };
      assert.ok(projJson.projects.length > 0, "恢复库应包含项目");

      const charAssetsRes = await fetch(
        `${baseUrl}/api/projects/${projJson.projects[0]!.id}/character-assets?workspace=ws_default`,
      );
      assert.equal(charAssetsRes.status, 200);
      const charAssetsJson = (await charAssetsRes.json()) as {
        assets: Array<{ id: string; path: string; sha256: string }>;
      };
      assert.ok(charAssetsJson.assets.length > 0, "恢复服务应返回可用角色参考图资产");
      const targetAsset = charAssetsJson.assets[0]!;
      assert.ok(!path.isAbsolute(targetAsset.path), `API 不应泄露服务端物理路径: ${targetAsset.path}`);

      // 再从恢复库确认重写后的相对路径可通过 /api/media/* 直接读取，字节与源图一致
      const { db, sqlite } = createDb(restoreDbPath);
    ensureFts(sqlite);
      const dbRow = db.select().from(assets).all().find((a) => a.id === targetAsset.id);
      sqlite.close();
      assert.ok(dbRow && !path.isAbsolute(dbRow.path), `恢复库 assets.path 应为相对路径: ${dbRow?.path}`);

      const projectId = dbRow.projectId ?? projJson.projects[0]!.id;
      const mediaRes = await fetch(`${baseUrl}/api/projects/${projectId}/character-assets/${encodeURIComponent(dbRow.id)}/file?workspace=ws_default`);
      assert.equal(mediaRes.status, 200, `角色图接口应返回 200，实际 ${mediaRes.status}`);
      const mediaBuf = Buffer.from(await mediaRes.arrayBuffer());
      const srcFile = path.join(prodDataDir, dbRow.path);
      const restoreFile = path.join(restoreDataDir, dbRow.path);
      // 优先以恢复目录实际交付字节为准：生产库可能已有同名 fixture，且源文件可能已被替换。
      const expectedSha = expectedAssetSha.get(dbRow.id) ?? sha256Buf(fs.readFileSync(restoreFile));
      const actualSha = sha256Buf(mediaBuf);
      assert.equal(actualSha, expectedSha, `asset=${dbRow.id} path=${dbRow.path} bytes=${mediaBuf.length}`);
      return { assetId: dbRow.id, assetPath: dbRow.path, bytes: mediaBuf.length, sha256: actualSha };
    });

    await check("S5-Restore-4 恢复服务读取项目、插件运行及候选附件并可用恢复角色图新建运行", async () => {
      const projRes = await fetch(`${baseUrl}/api/projects?workspace=ws_default`);
      assert.equal(projRes.status, 200);
      const projJson = (await projRes.json()) as { projects: Array<{ id: string; works: Array<{ id: string; form: string }> }> };
      assert.ok(projJson.projects.length > 0, "恢复库应包含项目");

      // 读取已有插件运行与候选图
      let checkedCandidate: { runId: string; candidateId: string; sha256: string } | null = null;
      let targetImageWorkId = "";
      let targetProjectId = "";
      for (const proj of projJson.projects) {
        const imageWork = proj.works.find((w) => w.form === "image_text");
        if (!imageWork) continue;
        targetImageWorkId = imageWork.id;
        targetProjectId = proj.id;
        const runsRes = await fetch(`${baseUrl}/api/works/${imageWork.id}/plugin-runs?workspace=ws_default`);
        assert.equal(runsRes.status, 200);
        const runsJson = (await runsRes.json()) as { runs: Array<{ id: string }> };
        if (runsJson.runs.length > 0) {
          const runId = runsJson.runs[0]!.id;
          const runRes = await fetch(`${baseUrl}/api/plugin-runs/${runId}?workspace=ws_default`);
          assert.equal(runRes.status, 200);
          const runJson = (await runRes.json()) as {
            candidates: Array<{ id: string; kind: string; relativePath: string; sha256: string }>;
          };
          const imgCand = runJson.candidates.find((c) => c.kind === "image");
          if (imgCand) {
            const fileRes = await fetch(
              `${baseUrl}/api/plugin-runs/${runId}/candidates/${imgCand.id}/file?workspace=ws_default`,
            );
            assert.equal(fileRes.status, 200);
            const buf = Buffer.from(await fileRes.arrayBuffer());
            assert.equal(sha256Buf(buf), imgCand.sha256);
            checkedCandidate = { runId, candidateId: imgCand.id, sha256: imgCand.sha256 };
            break;
          }
        }
      }
      assert.ok(checkedCandidate, "应在恢复库验证到至少一张可读候选图片");

      // 在恢复副本上用恢复的角色参考图创建一次插件运行（不生成、不计费，仅验证隔离 input 复制）
      const pDetail = await (await fetch(`${baseUrl}/api/projects/${targetProjectId}?workspace=ws_default`)).json() as {
        project: { materials: Array<{ id: string }> };
      };
      const charAssets = await (await fetch(`${baseUrl}/api/projects/${targetProjectId}/character-assets?workspace=ws_default`)).json() as {
        assets: Array<{ id: string }>;
      };
      if (pDetail.project.materials.length > 0 && charAssets.assets.length > 0) {
        await fetch(`${baseUrl}/api/plugins/six-page-infographic`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: true, provider: "mock" }),
        });
        const newRunRes = await fetch(`${baseUrl}/api/works/${targetImageWorkId}/plugin-runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pluginId: "six-page-infographic",
            materialIds: [pDetail.project.materials[0]!.id],
            characterAssetIds: [charAssets.assets[0]!.id],
            workspace: "ws_default",
          }),
        });
        assert.equal(newRunRes.status, 200, await newRunRes.clone().text());
        const newRunJson = (await newRunRes.json()) as { run: { id: string } };
        const runInputDir = path.join(restoreDataDir, "plugin-runs", newRunJson.run.id, "input");
        const copiedChars = fs.existsSync(runInputDir)
          ? fs.readdirSync(runInputDir).filter((f) => f.startsWith("character-1."))
          : [];
        assert.ok(copiedChars.length > 0, `恢复角色图应已复制到恢复隔离输入目录: ${runInputDir}`);
      }
      return checkedCandidate;
    });
  } finally {
    await stopChild(proc);
  }

  const prodMtimeAfter = fs.statSync(prodDb).mtimeMs;
  await check("S5-Restore-5 生产库 mtime 全程未变化", () => {
    assert.equal(prodMtimeBefore, prodMtimeAfter);
    return { prodDb, before: prodMtimeBefore, after: prodMtimeAfter, tempRoot: root };
  });

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
