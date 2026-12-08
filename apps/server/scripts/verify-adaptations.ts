/**
 * docs/36 S4 隔离验收：平台适配稿与规则登记。
 *
 * 覆盖：
 *  - 规则必须带核验状态；未核实规则导出时明确标注，不能宣称可投；
 *  - 适配稿引用母稿版本、不改母稿；已确认的适配稿不可直接改写；
 *  - 缺少必需产物时列出缺项（视频/音频）；
 *  - 母稿更新后旧适配包仍可打开；
 *  - 跨空间一律 404。
 *
 * 只使用临时数据库与临时目录，不读写 data/app.db，不调用外部服务。
 */
const { runMigrations } = await import("@ws/db");
const { createApp } = await import("../src/app.js");
const fs = (await import("node:fs")).default;
const os = (await import("node:os")).default;
const path = (await import("node:path")).default;
const { execFileSync } = await import("node:child_process");

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-s4-"));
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

  /* ---------- 夹具 ---------- */
  const project = await call("POST", "/api/projects", { title: "适配夹具" });
  const projectId = (project.json as { project?: { id?: string } })?.project?.id ?? "";
  const work = await call("POST", `/api/projects/${projectId}/works`, {
    form: "longform",
    title: "看单价还是看售价",
  });
  const workId = (work.json as { work?: { id?: string } })?.work?.id ?? "";

  await call("PUT", `/api/works/${workId}/draft`, {
    title: "看单价还是看售价",
    body: { schemaVersion: 1, markdown: "## 为什么看单价\n\n包装改小后单价反而上升。" },
    expectedRevision: 0,
  });
  const finalize = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 1 });
  const rev1 = (finalize.json as { result?: { revisionId?: string } })?.result?.revisionId ?? "";
  check("S4-0 母稿定稿 v1", finalize.status === 200 && !!rev1, finalize.json);

  /* ---------- 规则登记 ---------- */
  const rules = await call("GET", "/api/platform-rules");
  const ruleList = (rules.json as { rules?: Array<{ id: string; platform: string; status: string }> }).rules ?? [];
  const verifiedCount = ruleList.filter((r) => r.status === "verified").length;
  check(
    "S4-1 至少两个已核实目标，未核实目标仍明确标注",
    verifiedCount >= 2 && ruleList.some((r) => r.status === "unverified"),
    { verified: verifiedCount, total: ruleList.length },
  );

  const verifiedRule = await call("POST", "/api/platform-rules", {
    platform: "xhs",
    contentType: "图文笔记",
    requiredOutputs: ["images"],
    requiredFields: ["title", "body"],
    status: "verified",
    source: "测试用规则（非真实平台核验）",
    verifiedAt: "2026-12-04",
    version: "v-test",
  });
  const verifiedRuleId =
    (verifiedRule.json as { rule?: { id?: string } })?.rule?.id ?? "";
  check("S4-2 可登记带来源与版本的规则", verifiedRule.status === 200 && !!verifiedRuleId, verifiedRule.json);

  const videoRule = await call("POST", "/api/platform-rules", {
    platform: "douyin",
    contentType: "视频",
    requiredOutputs: ["video_file"],
    status: "verified",
    source: "测试用规则（非真实平台核验）",
    version: "v-test",
  });
  const videoRuleId = (videoRule.json as { rule?: { id?: string } })?.rule?.id ?? "";

  /* ---------- 未核实规则：可导出但明确标注 ---------- */
  const unverifiedRuleId = ruleList.find((r) => r.platform === "xhs")!.id;
  const adaptUnverified = await call("POST", `/api/works/${workId}/adaptations`, {
    revisionId: rev1,
    ruleId: unverifiedRuleId,
  });
  const adaptUnverifiedId =
    (adaptUnverified.json as { adaptation?: { id?: string } })?.adaptation?.id ?? "";
  check("S4-3 用未核实规则创建适配稿", adaptUnverified.status === 200, adaptUnverified.json);

  await call("POST", `/api/adaptations/${adaptUnverifiedId}/confirm`);
  const exportedUnverified = await call("POST", `/api/adaptations/${adaptUnverifiedId}/export`);
  const unverifiedBody = exportedUnverified.json as { ruleStatus?: string; fileName?: string };
  check(
    "S4-4 未核实规则导出时标注 unverified",
    exportedUnverified.status === 200 && unverifiedBody.ruleStatus === "unverified",
    unverifiedBody,
  );

  const dl = await app.request(`/api/adaptations/${adaptUnverifiedId}/download`);
  const buf = Buffer.from(await dl.arrayBuffer());
  const zipPath = path.join(root, "adapt-unverified.zip");
  fs.writeFileSync(zipPath, buf);
  const outDir = path.join(root, "unzip-unverified");
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync("unzip", ["-o", "-q", zipPath, "-d", outDir]);
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8")) as {
    purpose: string;
    ruleStatus: string;
    note: string;
    master: { revisionNo: number; revisionId: string };
    files: Array<{ path: string }>;
  };
  check(
    "S4-5 适配包含清单、母稿版本与「不可宣称可投」说明",
    manifest.purpose === "adaptation" &&
      manifest.ruleStatus === "unverified" &&
      manifest.note.includes("不能宣称平台可投") &&
      manifest.master.revisionId === rev1,
    manifest,
  );

  /* ---------- 已核实规则 + 缺项 ---------- */
  const adaptVideo = await call("POST", `/api/works/${workId}/adaptations`, {
    revisionId: rev1,
    ruleId: videoRuleId,
  });
  const adaptVideoId = (adaptVideo.json as { adaptation?: { id?: string } })?.adaptation?.id ?? "";
  await call("POST", `/api/adaptations/${adaptVideoId}/confirm`);
  const exportedVideo = await call("POST", `/api/adaptations/${adaptVideoId}/export`);
  const videoBody = exportedVideo.json as { missing?: string[] };
  check(
    "S4-6 需要视频但只有长文时列出缺项",
    (videoBody.missing ?? []).some((m) => m.includes("可播放视频")),
    videoBody,
  );

  /* ---------- 母稿不被修改 ---------- */
  const workAfter = await call("GET", `/api/works/${workId}`);
  const workData = (workAfter.json as {
    work: { draftRevision: number; draftBody: { markdown?: string }; latestRevisionNo: number };
  }).work;
  check(
    "S4-7 创建与导出适配稿不改母稿",
    workData.draftRevision === 1 &&
      workData.latestRevisionNo === 1 &&
      workData.draftBody.markdown === "## 为什么看单价\n\n包装改小后单价反而上升。",
    { draftRevision: workData.draftRevision, latestRevisionNo: workData.latestRevisionNo },
  );

  /* ---------- 已确认适配稿不可改写 ---------- */
  const patchConfirmed = await call("PATCH", `/api/adaptations/${adaptVideoId}`, {
    title: "改标题",
  });
  check("S4-8 已确认适配稿不可直接改写（409）", patchConfirmed.status === 409, patchConfirmed.json);

  /* ---------- 母稿 v2 后旧适配包仍可打开 ---------- */
  await call("PUT", `/api/works/${workId}/draft`, {
    title: "看单价还是看售价（v2）",
    body: { schemaVersion: 1, markdown: "## v2\n\n新增一段。" },
    expectedRevision: 1,
  });
  const v2 = await call("POST", `/api/works/${workId}/finalize`, { expectedRevision: 2 });
  const rev2 = (v2.json as { result?: { revisionId?: string } })?.result?.revisionId ?? "";
  const oldPackage = await app.request(`/api/adaptations/${adaptUnverifiedId}/download`);
  check(
    "S4-9 母稿升到 v2 后旧适配包仍可下载",
    oldPackage.status === 200 && rev2 !== rev1,
    { status: oldPackage.status, rev1, rev2 },
  );

  const diff = await call("GET", `/api/adaptations/${adaptUnverifiedId}/diff`);
  const diffBody = diff.json as { master?: { title?: string }; target?: { title?: string } };
  check(
    "S4-10 差异预览仍指向原母稿版本",
    diff.status === 200 && diffBody.master?.title === "看单价还是看售价",
    diffBody.master,
  );

  /* ---------- 跨空间 ---------- */
  const cross = await call("GET", `/api/adaptations/${adaptUnverifiedId}?workspace=ws_other`);
  const crossWork = await call("GET", `/api/works/${workId}/adaptations?workspace=ws_other`);
  check("S4-11 跨空间读适配稿被拒（404）", cross.status === 404, cross.status);
  check("S4-12 跨空间列适配稿被拒（404）", crossWork.status === 404, crossWork.status);

  /* ---------- 隔离 ---------- */
  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  check("S4-隔离：生产库未被写入", prodMtimeBefore === prodMtimeAfter, { tempRoot: root });

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  sqlite.close();
  process.exitCode = failed.length ? 1 : 0;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
