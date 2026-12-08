import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { runMigrations, contentWorkPackages, pluginCandidates, pluginUnits, assets } from "@ws/db";
import * as core from "@ws/core";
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
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-s5-residual-"));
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
  return { status: res.status, json, text, bytes: Buffer.from(text) };
};

async function main() {
  const projectRes = await call("POST", "/api/projects", { title: "S5 residual fixture" });
  const projectId = projectRes.json.project.id;
  const materialRes = await call("POST", `/api/projects/${projectId}/materials`, {
    sourceType: "note", title: "保全素材", excerpt: "冻结版本引用的摘录",
  });
  const materialId = materialRes.json.material.id;
  const imageWorkRes = await call("POST", `/api/projects/${projectId}/works`, {
    form: "image_text", title: "插件隔离作品",
  });
  const imageWorkId = imageWorkRes.json.work.id;
  const shortWorkRes = await call("POST", `/api/projects/${projectId}/works`, {
    form: "shortform", title: "版本校验作品",
  });
  const shortWorkId = shortWorkRes.json.work.id;

  const imagePath = path.join(root, "character.jpg");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x00]);
  fs.writeFileSync(imagePath, jpeg);
  db.insert(assets).values({
    id: "s5_char", kind: "ip_ref", path: imagePath,
    sha256: crypto.createHash("sha256").update(jpeg).digest("hex"), provenance: "{}",
  }).run();
  await call("PATCH", "/api/plugins/six-page-infographic", { enabled: true, provider: "mock" });

  const runRes = await call("POST", `/api/works/${imageWorkId}/plugin-runs`, {
    pluginId: "six-page-infographic", materialIds: [materialId], characterAssetIds: ["s5_char"],
  });
  const runId = runRes.json.run.id;
  await call("POST", `/api/plugin-runs/${runId}/outline`);
  await call("POST", `/api/plugin-runs/${runId}/confirm`);
  assert.equal((await call("POST", `/api/plugin-runs/${runId}/execute`)).status, 200);

  await check("A16 取消后新执行被拒且运行记录可审计", async () => {
    const pendingRun = await call("POST", `/api/works/${imageWorkId}/plugin-runs`, {
      pluginId: "six-page-infographic", materialIds: [materialId], characterAssetIds: ["s5_char"],
    });
    const pendingId = pendingRun.json.run.id;
    await call("POST", `/api/plugin-runs/${pendingId}/outline`);
    await call("POST", `/api/plugin-runs/${pendingId}/confirm`);
    db.insert(pluginUnits).values({
      id: "s5_running_unit", runId: pendingId, unitId: "page-1", attemptNo: 1,
      status: "running", idempotencyKey: `${pendingId}:page-1:1`, startedAt: new Date().toISOString(),
    }).run();
    assert.equal((await call("POST", `/api/plugin-runs/${pendingId}/cancel`)).status, 200);
    assert.notEqual((await call("POST", `/api/plugin-runs/${pendingId}/execute`)).status, 200);
    const after = await call("GET", `/api/plugin-runs/${pendingId}?workspace=ws_default`);
    assert.equal(after.status, 200);
    assert.equal(after.json.run.status, "cancelled");
    return "模拟运行中单元取消后可审计；后续 execute 被拒，未触发外部提交。";
  });

  await check("A17 候选符号链接越界读取拒绝", async () => {
    const out = path.join(dataDir, "plugin-runs", runId, "output");
    const outside = path.join(root, "outside-secret.txt");
    fs.writeFileSync(outside, "S5-PRIVATE");
    fs.symlinkSync(outside, path.join(out, "escape.jpg"));
    db.insert(pluginCandidates).values({
      id: "s5_symlink_candidate", runId, unitId: "escape", kind: "image", seq: 99,
      relativePath: "escape.jpg", sha256: "x", bytes: 10, mime: "image/jpeg", status: "pending",
    }).run();
    const res = await call("GET", `/api/plugin-runs/${runId}/candidates/s5_symlink_candidate/file?workspace=ws_default`);
    assert.equal(res.status, 404, res.text);
    return "外指符号链接被 HTTP 404 拒绝，未返回目标文件内容。";
  });

  await check("A17 候选文件类型/大小/摘要伪造拒绝", async () => {
    const out = path.join(dataDir, "plugin-runs", runId, "output");
    const fake = path.join(out, "forged.jpg");
    fs.writeFileSync(fake, "not-a-real-jpeg");
    db.insert(pluginCandidates).values({
      id: "s5_forged_candidate", runId, unitId: "forged", kind: "image", seq: 98,
      relativePath: "forged.jpg", sha256: crypto.createHash("sha256").update("not-a-real-jpeg").digest("hex"),
      bytes: fs.statSync(fake).size, mime: "image/jpeg", status: "pending",
    }).run();
    const res = await call("GET", `/api/plugin-runs/${runId}/candidates/s5_forged_candidate/file?workspace=ws_default`);
    assert.equal(res.status, 404, res.text);

    const valid = path.join(out, "valid.jpg");
    fs.writeFileSync(valid, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    db.insert(pluginCandidates).values({
      id: "s5_mismatched_candidate", runId, unitId: "mismatch", kind: "image", seq: 97,
      relativePath: "valid.jpg", sha256: "wrong-digest", bytes: 6, mime: "image/jpeg", status: "pending",
    }).run();
    const mismatch = await call("GET", `/api/plugin-runs/${runId}/candidates/s5_mismatched_candidate/file?workspace=ws_default`);
    assert.equal(mismatch.status, 404, mismatch.text);
    return "伪造 JPEG 内容与登记摘要不匹配均返回 404，不暴露候选字节。";
  });

  await check("A18 逻辑移除素材后冻结修订保留引用与摘录", async () => {
    const before = await call("GET", `/api/projects/${projectId}?workspace=ws_default`);
    const mat = before.json.project.materials.find((m: any) => m.id === materialId);
    assert.equal((await call("PUT", `/api/works/${shortWorkId}/draft`, {
      title: "版本校验作品", body: { schemaVersion: 1, text: "已引用素材的正文" }, expectedRevision: 0,
    })).status, 200);
    const final = await call("POST", `/api/works/${shortWorkId}/finalize`, { expectedRevision: 1 });
    assert.equal(final.status, 200);
    const dbmod = await import("@ws/db");
    const rev = db.select().from(dbmod.contentWorkRevisions)
      .where((await import("drizzle-orm")).eq(dbmod.contentWorkRevisions.id, final.json.result.revisionId)).get()!;
    assert.equal((await call("DELETE", `/api/projects/${projectId}/materials/${materialId}?workspace=ws_default`)).status, 200);
    const retained = db.select().from(dbmod.contentProjectMaterials)
      .where((await import("drizzle-orm")).eq(dbmod.contentProjectMaterials.id, materialId)).get()!;
    assert.ok(retained.removedAt);
    assert.ok(JSON.parse(rev.materialIds).includes(materialId));
    assert.equal(mat.excerpt, retained.excerpt);
    return "逻辑移除不删素材摘录；冻结版本仍记录 materialId。";
  });

  await check("A19 ZIP 写出但包登记失败不返回成功", async () => {
    assert.equal((await call("PUT", `/api/works/${shortWorkId}/draft`, {
      title: "导出故障注入", body: { schemaVersion: 1, text: "崩溃窗口正文" }, expectedRevision: 1,
    })).status, 200);
    const final = await call("POST", `/api/works/${shortWorkId}/finalize`, { expectedRevision: 2 });
    assert.equal(final.status, 200);
    const proxy = new Proxy(db as any, {
      get(target, prop) {
        if (prop === "insert") return (table: unknown) => {
          if (table === contentWorkPackages) throw new Error("injected crash before registration");
          return target.insert(table);
        };
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const before = db.select().from(contentWorkPackages).all().length;
    let failed = false;
    try {
      await core.exportWorkPackage(proxy, {
        workId: shortWorkId, workspaceId: "ws_default", revisionId: final.json.result.revisionId, dataDir,
      });
    } catch { failed = true; }
    const after = db.select().from(contentWorkPackages).all().length;
    const exportDir = path.join(dataDir, "project-exports", shortWorkId);
    const zips: string[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file); else if (file.endsWith(".zip")) zips.push(file);
      }
    };
    walk(exportDir);
    assert.ok(failed);
    assert.equal(after, before);
    assert.ok(zips.length > 0);
    return `登记失败无成功包行；留下 ZIP ${zips.length} 个。此为故障注入，不是进程强杀。`;
  });

  await check("A20 角色只传入显式授权任务，短文不依赖角色", async () => {
    const short = await call("GET", `/api/works/${shortWorkId}?workspace=ws_default`);
    assert.equal(short.status, 200);
    const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, "plugin-runs", runId, "input", "manifest.json"), "utf8"));
    assert.deepEqual(manifest.characters, ["character-1.jpg"]);
    assert.ok(!JSON.stringify(short.json.work).includes("s5_char"));
    return "短文不依赖角色；插件输入只含显式选定角色。运行中设置变更快照未验证。";
  });

  await check("A22 未知 schemaVersion 拒绝且不改稿", async () => {
    const before = await call("GET", `/api/works/${shortWorkId}?workspace=ws_default`);
    const revision = before.json.work.draftRevision;
    for (const version of [999, undefined]) {
      const body = version === undefined ? { text: "bad" } : { schemaVersion: version, text: "bad" };
      const bad = await call("PUT", `/api/works/${shortWorkId}/draft`, {
        title: "不应写入", body, expectedRevision: revision,
      });
      assert.equal(bad.status, 400);
      const after = await call("GET", `/api/works/${shortWorkId}?workspace=ws_default`);
      assert.equal(after.json.work.draftRevision, revision);
      assert.equal(after.json.work.title, before.json.work.title);
    }
    return "未知/缺失版本均被拒，草稿标题及修订号不变；JSON 导入路径未实现。";
  });

  await check("A23 项目拒绝硬删，归档恢复保留作品", async () => {
    const del = await call("DELETE", `/api/projects/${projectId}?workspace=ws_default`);
    assert.notEqual(del.status, 200);
    assert.equal((await call("PATCH", `/api/projects/${projectId}`, {
      status: "archived", workspace: "ws_default",
    })).status, 200);
    const restored = await call("PATCH", `/api/projects/${projectId}`, {
      status: "active", workspace: "ws_default",
    });
    assert.equal(restored.status, 200);
    assert.ok(restored.json.project.works.some((work: any) => work.id === imageWorkId));
    return "硬删被拒；归档恢复后作品仍在。候选引用保护未覆盖。";
  });

  const failed = checks.filter((item) => !item.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  sqlite.close();
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  sqlite.close();
  process.exitCode = 1;
});
