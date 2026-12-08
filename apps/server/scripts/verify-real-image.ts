/**
 * docs/36 S3 遗留：真实生图通道验收。
 *
 * 与 verify-plugin-runtime.ts 的区别：
 *  - 那份用模拟执行器，不调用外部；
 *  - 这份走 provider=real，由宿主调用「模型目录」里的 image 模型，会真实产生 1 次生图费用。
 *
 * 只生成 page-1 一页，用于验证通道、契约与候选校验，不批量出图。
 * 其余页的状态与候选保持为空，用来确认「按需生成」而非「一次性全跑」。
 */
process.env.OCTOPUS_PLUGIN_TIMEOUT_MS = "1500";

const { runMigrations } = await import("@ws/db");
const { createApp } = await import("../src/app.js");
const fs = (await import("node:fs")).default;
const os = (await import("node:os")).default;
const path = (await import("node:path")).default;

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-real-img-"));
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

  /* ---------- 1. 没有 image 模型时不能切真实执行器 ---------- */
  const noModel = await call("PATCH", "/api/plugins/six-page-infographic", {
    provider: "real",
    imageModelKey: "gw_missing:not-exists",
  });
  check("IMG-1 无可用生图模型时切换被拒", noModel.status >= 400, noModel.json);

  /* ---------- 2. 网关连接信息由调用方通过环境变量传入，不写入临时库以外的位置 ---------- */
  const gwBase = process.env.OCTOPUS_TEST_GATEWAY_URL ?? "";
  const gwKey = process.env.OCTOPUS_TEST_GATEWAY_KEY ?? "";
  if (!gwBase) {
    check("IMG-0 提供可复用的模型网关", false, "缺少 OCTOPUS_TEST_GATEWAY_URL");
    console.log(JSON.stringify({ checks }, null, 2));
    sqlite.close();
    process.exitCode = 1;
    return;
  }
  check("IMG-0 提供可复用的模型网关", true, { baseUrl: gwBase });

  sqlite
    .prepare(
      "INSERT INTO model_gateways (id,name,base_url,api_key,protocol,request_protocol) VALUES ('gw_test','验收网关',?,?,'openai','chat_completions')",
    )
    .run(gwBase, gwKey);
  const MODEL_KEY = "gw_test:ai-studio/gemini-3.1-flash-image";
  sqlite
    .prepare(
      "INSERT INTO catalog_models (key,gateway_id,model_id,provider,category,modalities) VALUES (?,?,?,?, 'image', '[\"text\",\"image\"]')",
    )
    .run(MODEL_KEY, "gw_test", "ai-studio/gemini-3.1-flash-image", "ai-studio");

  const listed = await call("GET", "/api/plugins");
  const status = (listed.json as { plugins?: Array<Record<string, unknown>> }).plugins?.[0];
  check(
    "IMG-2 状态里列出可用生图模型",
    Array.isArray(status?.imageModels) && (status!.imageModels as unknown[]).length === 1,
    status?.imageModels,
  );

  /* ---------- 3. 切到真实执行器 ---------- */
  const switched = await call("PATCH", "/api/plugins/six-page-infographic", {
    provider: "real",
    imageModelKey: MODEL_KEY,
  });
  check(
    "IMG-3 切换到真实生图并选中模型",
    switched.status === 200 &&
      (switched.json as { status?: { provider?: string; selectedImageModel?: string } }).status
        ?.provider === "real" &&
      (switched.json as { status?: { selectedImageModel?: string } }).status?.selectedImageModel ===
        MODEL_KEY,
    switched.json,
  );
  await call("PATCH", "/api/plugins/six-page-infographic", { enabled: true });

  /* ---------- 4. 夹具 ---------- */
  const created = await call("POST", "/api/projects", { title: "真实生图验收项目" });
  const projectId = (created.json as { project?: { id?: string } })?.project?.id ?? "";
  const material = await call("POST", `/api/projects/${projectId}/materials`, {
    sourceType: "note",
    title: "净含量与标价对照",
    excerpt: "500g 12.9 元，450g 12.5 元；按每 100g 单价比较",
  });
  const materialId = (material.json as { material?: { id?: string } })?.material?.id ?? "";
  const work = await call("POST", `/api/projects/${projectId}/works`, {
    form: "image_text",
    title: "真实生图候选",
  });
  const workId = (work.json as { work?: { id?: string } })?.work?.id ?? "";

  const characterFile = path.join(root, "character.png");
  fs.writeFileSync(characterFile, PNG_1X1);
  sqlite
    .prepare("INSERT INTO assets (id, kind, path, sha256, provenance) VALUES (?, 'ip_ref', ?, 'abc', '{}')")
    .run("asset_real_char", characterFile);

  /* ---------- 5. 未确认大纲不产生任何生图调用 ---------- */
  const runRes = await call("POST", `/api/works/${workId}/plugin-runs`, {
    pluginId: "six-page-infographic",
    materialIds: [materialId],
    characterAssetIds: ["asset_real_char"],
  });
  const runId = (runRes.json as { run?: { id?: string } })?.run?.id ?? "";
  const early = await call("POST", `/api/plugin-runs/${runId}/execute`);
  check("IMG-4 未确认大纲时执行被拒", early.status >= 400, early.json);

  const outline = await call("POST", `/api/plugin-runs/${runId}/outline`);
  check("IMG-5 大纲生成成功（本地模板，不调用外部）", outline.status === 200, outline.status);
  await call("POST", `/api/plugin-runs/${runId}/confirm`);

  /* ---------- 6. 只真实生成第 1 页 ---------- */
  const started = Date.now();
  const page1 = await call("POST", `/api/plugin-runs/${runId}/retry`, { unitId: "page-1" });
  const elapsed = Date.now() - started;
  const outcome = (page1.json as { outcome?: { unitId?: string; status?: string; error?: string } })
    ?.outcome;
  check(
    "IMG-6 第 1 页真实生图成功",
    page1.status === 200 && outcome?.status === "succeeded",
    { outcome, elapsedMs: elapsed },
  );

  /* ---------- 7. 候选校验：仅 page-1，且是真实图片 ---------- */
  const detail = await call("GET", `/api/plugin-runs/${runId}`);
  const candidates =
    (detail.json as { candidates?: Array<Record<string, unknown>> }).candidates ?? [];
  const units = (detail.json as { units?: Array<Record<string, unknown>> }).units ?? [];
  const page1Images = candidates.filter((c) => c.unitId === "page-1" && c.kind === "image");
  const otherUnits = new Set(candidates.map((c) => String(c.unitId)));
  check(
    "IMG-7 只登记 page-1 的候选，其余页未被生成",
    page1Images.length === 1 && otherUnits.size === 1,
    { candidates: candidates.map((c) => `${c.unitId}:${c.kind}`), units: units.length },
  );

  const image = page1Images[0];
  const bytes = Number(image?.bytes ?? 0);
  const mime = String(image?.mime ?? "");
  const relativePath = String(image?.relativePath ?? "");
  check(
    "IMG-8 产物是有效图片且大小合理",
    ["image/png", "image/jpeg", "image/webp"].includes(mime) && bytes > 20_000,
    { mime, bytes, relativePath },
  );
  check(
    "IMG-8b 候选扩展名与真实格式一致",
    (mime === "image/png" && relativePath.endsWith(".png")) ||
      (mime === "image/jpeg" && /\.jpe?g$/.test(relativePath)) ||
      (mime === "image/webp" && relativePath.endsWith(".webp")),
    { mime, relativePath },
  );

  const fileRes = await app.request(
    `/api/plugin-runs/${runId}/candidates/${String(image?.id ?? "")}/file`,
  );
  const buf = Buffer.from(await fileRes.arrayBuffer());
  const magicOk =
    mime === "image/png"
      ? buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      : mime === "image/jpeg"
        ? buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
        : buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
  check(
    "IMG-9 候选文件可下载且字节与声明一致",
    fileRes.status === 200 && magicOk && buf.length === bytes,
    { status: fileRes.status, bytes: buf.length, magicOk, contentType: fileRes.headers.get("content-type") },
  );

  const captions = candidates.filter((c) => c.unitId === "page-1" && c.kind === "caption");
  const captionFile = path.join(dataDir, "plugin-runs", runId, "output", "page-1.txt");
  const captionText = fs.existsSync(captionFile) ? fs.readFileSync(captionFile, "utf8") : "";
  check(
    "IMG-10 同时产出本页配文候选",
    captions.length === 1 && Number(captions[0]?.bytes ?? 0) > 0,
    captions.map((c) => c.bytes),
  );
  check(
    "IMG-10b 配文取自确认过的大纲，而不是退化占位",
    captionText.length > 10 && captionText.includes("净含量"),
    { captionText: captionText.slice(0, 80) },
  );

  /* ---------- 8. 切回 mock 不影响已产出的真实候选 ---------- */
  const back = await call("PATCH", "/api/plugins/six-page-infographic", {
    provider: "mock",
    imageModelKey: MODEL_KEY,
  });
  const detailAfter = await call("GET", `/api/plugin-runs/${runId}`);
  const stillThere =
    (detailAfter.json as { candidates?: Array<Record<string, unknown>> }).candidates?.length ?? 0;
  check(
    "IMG-11 切回模拟执行器不删除真实候选",
    back.status === 200 && stillThere === candidates.length,
    { provider: (back.json as { status?: { provider?: string } }).status?.provider, stillThere },
  );

  const failed = checks.filter((c) => !c.ok);
  console.log(
    JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2),
  );
  sqlite.close();
  process.exitCode = failed.length ? 1 : 0;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
