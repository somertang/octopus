/**
 * P0 适配包图片完整性专项（全流程走查新发现堵点）。
 *
 * 验证：图文适配稿导出的适配包必须把正文里的 asset: 引用图片打进 images/，
 * 并把引用改写为包内相对路径；图片缺失时明确记入 missing 且不可宣称可投；
 * 旧版（formatVersion 1、无图）缓存包必须失效重建；纯文字作品不受影响。
 *
 * 只使用临时数据库与临时导出目录，不读写 data/app.db，不触发外部采集或模型调用。
 * 运行：cd apps/server && ./node_modules/.bin/tsx scripts/verify-adaptation-images.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runMigrations } from "@ws/db";
import { createApp } from "../src/app.js";

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail ?? "ok") });
}

/** 1x1 PNG */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-adapt-images-"));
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
    try { json = JSON.parse(text); } catch { /* 非 JSON 保留原文 */ }
    return { status: res.status, json, text };
  };

  const created = await call("POST", "/api/projects", { title: "适配包图片专项" });
  const projectId = (created.json as { project?: { id?: string } })?.project?.id ?? "";
  assert.ok(projectId, "创建项目失败");

  /* 上传一张真实图片，拿到 asset: 引用 */
  const uploadForm = new FormData();
  uploadForm.append("file", new File([PNG_BYTES], "cover.png", { type: "image/png" }));
  const uploadRes = await app.request(`/api/projects/${projectId}/assets`, { method: "POST", body: uploadForm });
  const uploadJson = (await uploadRes.json()) as { asset?: { ref?: string } };
  const ref = uploadJson.asset?.ref ?? "";
  check("P0-0 图片上传返回 asset: 引用", uploadRes.status === 200 && ref.startsWith("asset:"), ref);

  const rulesRes = await call("GET", "/api/platform-rules");
  const rules = (rulesRes.json as { rules?: Array<{ id: string; contentType: string }> })?.rules ?? [];
  const picRule = rules.find((r) => r.contentType.includes("图片消息")) ?? rules[0]!;
  assert.ok(picRule, "没有可用的适配规则");

  async function newFinalizedWork(form: string, body: unknown, title: string) {
    const wr = await call("POST", `/api/projects/${projectId}/works`, { form, title });
    const workId = (wr.json as { work?: { id?: string } })?.work?.id ?? "";
    const saved = await call("PUT", `/api/works/${workId}/draft`, { title, body, expectedRevision: 0 });
    const rev = (saved.json as { work?: { draftRevision?: number } })?.work?.draftRevision ?? 0;
    const fin = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: rev });
    const revisionId = (fin.json as { result?: { revisionId?: string } })?.result?.revisionId ?? "";
    return { workId, revisionId, status: fin.status };
  }

  async function makeConfirmedAdaptation(workId: string, revisionId: string) {
    const ar = await call("POST", `/api/works/${workId}/adaptations`, { revisionId, ruleId: picRule.id });
    const adaptationId = (ar.json as { adaptation?: { id?: string } })?.adaptation?.id ?? "";
    const cf = await call("POST", `/api/adaptations/${adaptationId}/confirm`);
    return { adaptationId, status: cf.status };
  }

  /** 导出 ZIP 并解包，返回解包目录 */
  function unzipExport(filePath: string, label: string) {
    const outDir = path.join(root, `unzip-${label}`);
    fs.mkdirSync(outDir, { recursive: true });
    execFileSync("unzip", ["-o", "-q", filePath, "-d", outDir]);
    return outDir;
  }

  /* ---- 1. 图片进包 + 引用改写 ---- */
  const imgFinal = await newFinalizedWork(
    "image_text",
    {
      schemaVersion: 1,
      items: [
        { id: "a", imageRef: ref, caption: "第一页" },
        { id: "b", imageRef: ref, caption: "第二页" },
      ],
      copy: "两页配文",
    },
    "六页图文",
  );
  check("P0-1 图文定稿成功", imgFinal.status === 200 && !!imgFinal.revisionId, imgFinal);

  const { adaptationId } = await makeConfirmedAdaptation(imgFinal.workId, imgFinal.revisionId);
  const firstRes = await call("POST", `/api/adaptations/${adaptationId}/export`);
  const first = (firstRes.json as { packageId?: string; reused?: boolean; filePath?: string; missing?: string[] }) ?? {};
  check("P0-2 适配包导出成功且非复用", firstRes.status === 200 && first.reused === false, firstRes.json);

  const out1 = unzipExport(first.filePath!, "first");
  const imageFiles = fs.readdirSync(path.join(out1, "images"), { recursive: true })
    .filter((n) => /\.(png|jpg|webp)$/.test(String(n)));
  check("P0-3 适配包含 images/ 且图片已打包", imageFiles.length === 2, imageFiles);

  const md = fs.readFileSync(path.join(out1, "adaptation.md"), "utf8");
  check("P0-4 正文 asset: 引用已改写为包内相对路径", md.includes("images/") && !md.includes("asset:"), md.slice(0, 300));

  const manifest = JSON.parse(fs.readFileSync(path.join(out1, "manifest.json"), "utf8")) as {
    formatVersion: number;
    packagedImages: string[];
    missing: string[];
  };
  check("P0-5 manifest formatVersion 升为 2", manifest.formatVersion === 2, manifest.formatVersion);
  check("P0-6 manifest.packagedImages 记录打包图片", manifest.packagedImages.length === 2, manifest.packagedImages);
  check("P0-7 图片齐全时 missing 不含图片缺失", !manifest.missing.some((m) => m.includes("图片")), manifest.missing);

  /* ---- 2. 再次导出复用新包 ---- */
  const secondRes = await call("POST", `/api/adaptations/${adaptationId}/export`);
  const second = (secondRes.json as { reused?: boolean }) ?? {};
  check("P0-8 新格式包可安全复用", second.reused === true, secondRes.json);

  /* ---- 3. 旧缓存包（formatVersion 1、无图）必须失效重建 ---- */
  const staleManifestPath = path.join(path.dirname(first.filePath!), "files", "manifest.json");
  const staleManifest = JSON.parse(fs.readFileSync(staleManifestPath, "utf8")) as Record<string, unknown>;
  staleManifest.formatVersion = 1;
  staleManifest.packagedImages = [];
  fs.writeFileSync(staleManifestPath, JSON.stringify(staleManifest, null, 2));
  const rebuiltRes = await call("POST", `/api/adaptations/${adaptationId}/export`);
  const rebuilt = (rebuiltRes.json as { reused?: boolean; packageId?: string }) ?? {};
  check("P0-9 旧版无图缓存包被失效重建", rebuilt.reused === false && rebuilt.packageId !== first.packageId, rebuiltRes.json);

  /* ---- 4. 图片缺失场景 ---- */
  const missFinal = await newFinalizedWork(
    "image_text",
    {
      schemaVersion: 1,
      items: [{ id: "x", imageRef: `asset:${"a".repeat(64)}.png`, caption: "不存在的图" }],
      copy: "",
    },
    "缺图图文",
  );
  const missAdapt = await makeConfirmedAdaptation(missFinal.workId, missFinal.revisionId);
  const missRes = await call("POST", `/api/adaptations/${missAdapt.adaptationId}/export`);
  const miss = (missRes.json as { missing?: string[]; readyForManualSubmit?: boolean }) ?? {};
  check("P0-10 图片缺失记入 missing", (miss.missing ?? []).some((m) => m.includes("图片缺失")), miss.missing);
  check("P0-11 图片缺失时不可宣称可投", miss.readyForManualSubmit === false, miss.readyForManualSubmit);

  /* ---- 5. 纯文字作品不受影响 ---- */
  const textFinal = await newFinalizedWork(
    "shortform",
    { schemaVersion: 1, text: "纯文字内容不涉及图片打包。" },
    "短文",
  );
  const textAdapt = await makeConfirmedAdaptation(textFinal.workId, textFinal.revisionId);
  const textRes = await call("POST", `/api/adaptations/${textAdapt.adaptationId}/export`);
  const text = (textRes.json as { missing?: string[] }) ?? {};
  check("P0-12 纯文字作品无图片缺失误报", !(text.missing ?? []).some((m) => m.includes("图片缺失")), text.missing);

  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  check("P0-13 隔离：生产库未被写入", prodMtimeBefore === prodMtimeAfter, { prodMtimeBefore, prodMtimeAfter });

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  sqlite.close();
  process.exitCode = failed.length ? 1 : 0;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
