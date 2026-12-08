/**
 * docs/36 S1 隔离验收：零账号 → 项目 → 选材 → 短文 → 草稿/冲突 → 定稿 → 导出 → 解包。
 *
 * 只使用临时数据库与临时导出目录，不读写 data/app.db，不触发任何外部采集或模型调用。
 * 运行：cd apps/server && ./node_modules/.bin/tsx scripts/verify-projects.ts
 */
import { runMigrations } from "@ws/db";
import { createApp } from "../src/app.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Check = { name: string; ok: boolean; detail: string };

const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-s1-"));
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
      /* 非 JSON 保留原文 */
    }
    return { status: res.status, json, text };
  };

  // 1) 零账号创建项目
  const created = await call("POST", "/api/projects", {
    title: "超市包装变小后，怎样比较价格",
    intent: "帮读者用单价而不是售价判断",
  });
  check("A01-1 零账号创建项目", created.status === 200 && !!created.json, created.json);
  const projectId = (created.json as { project?: { id?: string } })?.project?.id ?? "";
  check("A01-2 项目归属默认空间", !!projectId, projectId);

  // 2) 选材：同一素材不复制（重复加入返回 409）
  const m1 = await call("POST", `/api/projects/${projectId}/materials`, {
    sourceType: "note", title: "净含量与标价对照表", excerpt: "两版包装净含量从 500g 变成 450g",
  });
  const m1id = (m1.json as { material?: { id?: string } })?.material?.id ?? "";
  const m2 = await call("POST", `/api/projects/${projectId}/materials`, {
    sourceType: "note", title: "包装照片示意",
  });
  const dup = await call("POST", `/api/projects/${projectId}/materials`, {
    sourceType: "note", title: "净含量与标价对照表", excerpt: "重复",
  });
  check("A01-3 选材写入", m1.status === 200 && m2.status === 200 && !!m1id, [m1.status, m2.status]);
  check("A01-4 重复选材被拒（409）", dup.status === 409, dup.json);

  // 3) 新建短文作品
  const w = await call("POST", `/api/projects/${projectId}/works`, { form: "shortform", title: "买之前先算单价" });
  const workId = (w.json as { work?: { id?: string } })?.work?.id ?? "";
  check("A01-5 项目下建短文作品", w.status === 200 && !!workId, w.json);

  // 4) 保存草稿（乐观并发）
  const saved = await call("PUT", `/api/works/${workId}/draft`, {
    title: "买之前先算单价",
    body: { schemaVersion: 1, text: "包装变小不等于涨价，先看每 100 克的单价。" },
    expectedRevision: 0,
  });
  check("A01-6 保存草稿", saved.status === 200, saved.json);

  const stale = await call("PUT", `/api/works/${workId}/draft`, {
    title: "旧窗口写入",
    body: { schemaVersion: 1, text: "旧内容" },
    expectedRevision: 0,
  });
  check("A14-1 过期修订写入被拒（409）", stale.status === 409, stale.json);

  // 5) 定稿（当前草稿修订应为 1）
  const fin = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 1 });
  const revisionId = (fin.json as { result?: { revisionId?: string } })?.result?.revisionId ?? "";
  check("A01-7 定稿生成版本", fin.status === 200 && !!revisionId, fin.json);

  const finStale = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 0 });
  check("A14-2 过期定稿被拒", finStale.status === 409, finStale.json);

  // 6) 导出并复用
  const exp1 = await call("POST", `/api/works/${workId}/export`, { revisionId });
  const exp2 = await call("POST", `/api/works/${workId}/export`, { revisionId });
  const pkgId = (exp1.json as { packageId?: string })?.packageId ?? "";
  check("A02-1 导出成功", exp1.status === 200 && (exp1.json as { status?: string })?.status === "success", exp1.json);
  check("A02-2 相同版本复用不重复构建", (exp2.json as { reused?: boolean })?.reused === true, exp2.json);
  check("A02-3 不回传服务端路径", !("filePath" in ((exp1.json as object) ?? {})), exp1.json);

  // 7) 下载包并解包检查内容
  const dl = await app.request(`/api/works/${workId}/packages/${pkgId}/download`);
  const buf = Buffer.from(await dl.arrayBuffer());
  const zipPath = path.join(root, "out.zip");
  fs.writeFileSync(zipPath, buf);
  const unzipDir = path.join(root, "unzip");
  fs.mkdirSync(unzipDir, { recursive: true });
  try {
    if (dl.status !== 200) throw new Error(`下载失败 ${dl.status}: ${buf.toString("utf8").slice(0, 200)}`);
    if (buf.subarray(0, 2).toString("latin1") !== "PK") {
      throw new Error(`下载内容不是 ZIP（前 40 字节：${buf.subarray(0, 40).toString("utf8")}）`);
    }
    const { execFileSync } = await import("node:child_process");
    execFileSync("unzip", ["-o", "-q", zipPath, "-d", unzipDir]);
    const bodyMd = fs.readFileSync(path.join(unzipDir, "body.md"), "utf8");
    const manifest = JSON.parse(fs.readFileSync(path.join(unzipDir, "manifest.json"), "utf8")) as {
      purpose?: string; revisionNo?: number; files?: Array<{ path: string; sha256: string }>;
    };
    const entries = fs.readdirSync(unzipDir).sort();
    check("A02-4 下载可解包且正文完整", bodyMd.includes("每 100 克的单价"), bodyMd.slice(0, 60));
    check(
      "A02-6 包内不含自身 ZIP 副本",
      entries.length === (manifest.files?.length ?? 0) + 1 &&
        entries.includes("body.md") &&
        entries.includes("manifest.json") &&
        entries.every((name) => !name.endsWith(".zip")),
      entries,
    );
    check(
      "A02-5 manifest 记录版本与文件摘要",
      manifest.purpose === "general" && manifest.revisionNo === 1 && (manifest.files?.length ?? 0) >= 3,
      manifest,
    );
  } catch (err) {
    check("A02-4 下载可解包且正文完整", false, err instanceof Error ? err.message : String(err));
    check("A02-5 manifest 记录版本与文件摘要", false, err instanceof Error ? err.message : String(err));
  }

  // 8) 未定稿草稿不可导出
  const w2 = await call("POST", `/api/projects/${projectId}/works`, { form: "longform", title: "长文草稿" });
  const work2 = (w2.json as { work?: { id?: string } })?.work?.id ?? "";
  const badExport = await call("POST", `/api/works/${work2}/export`, { revisionId: "wrev_missing" });
  check("A09-1 未定稿/不存在版本导出被拒", badExport.status === 404, badExport.json);

  // 9) 跨空间访问被拒
  sqlite.prepare("INSERT INTO workspaces (id, slug, name) VALUES ('ws_other','other','另一个空间')").run();
  const crossProject = await call("GET", `/api/projects/${projectId}?workspace=ws_other`);
  const crossWork = await call("GET", `/api/works/${workId}?workspace=ws_other`);
  check("A17-1 跨空间读项目被拒（404）", crossProject.status === 404, crossProject.json);
  check("A17-2 跨空间读作品被拒（404）", crossWork.status === 404, crossWork.json);

  // P2-13：保留来源账号，同时拒绝跨空间账号。
  sqlite.prepare("INSERT INTO accounts (id, slug, name, platform, workspace_id) VALUES ('acct_source','source','来源账号','xhs','ws_default')").run();
  const withSource = await call("POST", "/api/projects", { title: "带来源项目", intent: "原始意图", accountId: "acct_source", workspace: "ws_default" });
  check("P2-13-1 来源账号写入项目意图", withSource.status === 200 && String((withSource.json as any)?.project?.intent).includes("来源账号：来源账号（acct_source）"), withSource.json);
  const badSource = await call("POST", "/api/projects", { title: "非法来源", accountId: "acct_source", workspace: "ws_other" });
  check("P2-13-2 跨空间来源账号被拒", badSource.status === 404, badSource.json);
  const noAccount = await call("POST", "/api/projects", { title: "无账号项目", workspace: "ws_default" });
  check("P2-13-3 零账号仍可创建项目", noAccount.status === 200, noAccount.json);

  // 10) 原库未被写入：比较生产库文件 mtime
  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  check(
    "A12-隔离：生产库未被写入",
    prodMtimeBefore === prodMtimeAfter,
    { prodDb, before: prodMtimeBefore, after: prodMtimeAfter, tempRoot: root },
  );

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  sqlite.close();
  process.exitCode = failed.length ? 1 : 0;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
