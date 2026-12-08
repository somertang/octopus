/**
 * docs/42 §7.2 隔离验收：插件大纲阶段接入文本模型。
 *
 * 覆盖：
 *  - 默认走插件模板，不调用模型；
 *  - 切到 llm 但模型目录没有 text 类模型 → 状态不可运行、创建运行被拒（403）；
 *  - 补齐 text 模型后由宿主调用本机 stub 网关，产出 source=llm + original 快照；
 *  - 调用失败 / 页数不符 → 运行标 failed、大纲不落库，且记账保留原因；
 *  - 含硬禁词的大纲可以落库（不白花 token），但在确认时阻断；
 *  - 人工编辑只改标题正文、页数与页序不可变，original 快照保留，可一键恢复；
 *  - 跨空间 404、入口关闭 403。
 *
 * 严格隔离：临时 SQLite + 临时目录 + 本机回环 stub 网关，零真实付费调用。
 */
process.env.OCTOPUS_PLUGIN_TIMEOUT_MS = "1500";

const { runMigrations } = await import("@ws/db");
const { agentRuns, assets, catalogModels, modelGateways } = await import("@ws/db");
const core = await import("@ws/core");
const { createApp } = await import("../src/app.js");
const fs = (await import("node:fs")).default;
const http = (await import("node:http")).default;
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
const MODEL_KEY = "gw_text:text-mock";

/** stub 网关：只答 chat/completions，内容由 nextReply 控制。 */
type GatewayReply = { pages?: unknown; raw?: string; status?: number };
let nextReply: GatewayReply = { pages: [] };
let lastRequestText = "";
let gatewayCalls = 0;

const sixPages = (body: string, headings?: string[]) =>
  Array.from({ length: 6 }, (_, i) => ({
    index: i + 1,
    heading: headings?.[i] ?? `第 ${i + 1} 页要点`,
    body,
  }));

async function main() {
  const prodDb = path.resolve(process.cwd(), "../../data/app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-outline-llm-"));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const { db, sqlite } = runMigrations(path.join(root, "app.db"));
  const app = createApp(db, { sqlite, repoRoot: process.cwd(), dataDir });

  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    if (req.method === "POST" && url.includes("chat/completions")) {
      gatewayCalls += 1;
      let payload = "";
      req.on("data", (c) => (payload += c));
      req.on("end", () => {
        lastRequestText = payload;
        const reply = nextReply;
        if (reply.status && reply.status >= 400) {
          res.writeHead(reply.status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "stub 主动失败" } }));
          return;
        }
        const content = reply.raw ?? JSON.stringify({ pages: reply.pages ?? [] });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: `chatcmpl-${gatewayCalls}`,
            object: "chat.completion",
            created: 0,
            model: "text-mock",
            choices: [
              { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 },
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  const gatewayBase = `http://127.0.0.1:${port}/v1`;

  try {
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
    const project = await call("POST", "/api/projects", { title: "大纲 LLM 夹具" });
    const projectId = (project.json as { project?: { id?: string } })?.project?.id ?? "";
    const material = await call("POST", `/api/projects/${projectId}/materials`, {
      sourceType: "note",
      title: "净含量与标价对照",
      excerpt: "500g 12.9 元，450g 12.5 元",
    });
    const materialId = (material.json as { material?: { id?: string } })?.material?.id ?? "";
    const work = await call("POST", `/api/projects/${projectId}/works`, {
      form: "image_text",
      title: "六页图文（大纲测试）",
    });
    const workId = (work.json as { work?: { id?: string } })?.work?.id ?? "";

    const characterPath = path.join(root, "character.png");
    fs.writeFileSync(characterPath, PNG_1X1);
    db.insert(assets)
      .values({ id: "asset_outline_char", kind: "ip_ref", path: characterPath, sha256: "abc", provenance: "{}" })
      .run();

    await call("PATCH", "/api/plugins/six-page-infographic", { enabled: true });

    /* ---------- 1. 默认模板 ---------- */
    const initial = (await call("GET", "/api/plugins")).json as {
      plugins: Array<Record<string, unknown>>;
    };
    const p0 = initial.plugins[0];
    check(
      "OLL-1 默认走插件模板（不调用模型）",
      p0?.outlineProvider === "template" && p0?.outlineReady === true,
      { outlineProvider: p0?.outlineProvider, outlineReady: p0?.outlineReady },
    );
    check(
      "OLL-1b 状态里带页长上限与模型列表字段",
      (p0?.outlineLimits as { heading?: number; body?: number })?.heading === 20 &&
        (p0?.outlineLimits as { body?: number })?.body === 120 &&
        Array.isArray(p0?.outlineModels),
      p0?.outlineLimits,
    );

    const templateRun = await call("POST", `/api/works/${workId}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [materialId],
      characterAssetIds: ["asset_outline_char"],
    });
    const templateRunId = (templateRun.json as { run?: { id?: string } })?.run?.id ?? "";
    const templateOutline = await call("POST", `/api/plugin-runs/${templateRunId}/outline`, {});
    const templateDoc = JSON.parse(
      ((templateOutline.json as { run?: { outline?: string } })?.run?.outline ?? "{}") as string,
    ) as { source?: string; pages?: unknown[] };
    check(
      "OLL-2 模板大纲可用且不产生网关调用",
      templateOutline.status === 200 && templateDoc.source === "template" && gatewayCalls === 0,
      { status: templateOutline.status, source: templateDoc.source, gatewayCalls },
    );

    /* ---------- 2. 切 llm 但缺 text 模型 ---------- */
    const switchNoModel = await call("PATCH", "/api/plugins/six-page-infographic", {
      outlineProvider: "llm",
    });
    const statusNoModel = (switchNoModel.json as { status?: Record<string, unknown> })?.status;
    check(
      "OLL-3 缺 text 模型时大纲未就绪",
      switchNoModel.status === 200 &&
        statusNoModel?.outlineProvider === "llm" &&
        statusNoModel?.outlineReady === false &&
        statusNoModel?.dependencyReady === false,
      { outlineReady: statusNoModel?.outlineReady, dependencyReady: statusNoModel?.dependencyReady },
    );
    const blockedCreate = await call("POST", `/api/works/${workId}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [materialId],
      characterAssetIds: ["asset_outline_char"],
    });
    check(
      "OLL-4 缺文本模型时创建运行被拒，提示指向文本模型",
      blockedCreate.status === 403 &&
        (blockedCreate.json as { error?: string })?.error?.includes("text 类模型") === true,
      blockedCreate.json,
    );

    /* ---------- 3. 补齐目录后 LLM 成功 ---------- */
    db.insert(modelGateways)
      .values({
        id: "gw_text",
        name: "大纲验收网关",
        baseUrl: gatewayBase,
        apiKey: "stub-key",
        protocol: "openai",
        requestProtocol: "chat_completions",
      })
      .onConflictDoNothing()
      .run();
    db.insert(catalogModels)
      .values({
        key: MODEL_KEY,
        gatewayId: "gw_text",
        modelId: "text-mock",
        provider: "stub",
        displayName: "Stub Text",
        category: "text",
        modalities: JSON.stringify(["text"]),
      })
      .onConflictDoNothing()
      .run();

    const switchOk = await call("PATCH", "/api/plugins/six-page-infographic", {
      outlineProvider: "llm",
      outlineModelKey: MODEL_KEY,
    });
    const statusOk = (switchOk.json as { status?: Record<string, unknown> })?.status;
    check(
      "OLL-5 补齐 text 模型后大纲就绪",
      switchOk.status === 200 && statusOk?.outlineReady === true && statusOk?.selectedOutlineModel === MODEL_KEY,
      { outlineReady: statusOk?.outlineReady, selected: statusOk?.selectedOutlineModel },
    );

    const llmRun = await call("POST", `/api/works/${workId}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [materialId],
      characterAssetIds: ["asset_outline_char"],
    });
    const llmRunId = (llmRun.json as { run?: { id?: string } })?.run?.id ?? "";
    nextReply = {
      pages: sixPages("单价是比总价更可靠的判据，先做一次除法再决定。", [
        "包装变了没",
        "先看单价",
        "两个误区",
        "三秒算法",
        "避坑提醒",
        "下次怎么买",
      ]),
    };
    const llmOutline = await call("POST", `/api/plugin-runs/${llmRunId}/outline`, {});
    const llmDoc = JSON.parse(
      ((llmOutline.json as { run?: { outline?: string } })?.run?.outline ?? "{}") as string,
    ) as {
      source?: string;
      modelId?: string;
      generatedAt?: string;
      pages?: Array<{ index: number; heading: string; body: string }>;
      original?: { pages?: unknown[]; modelId?: string };
    };
    check(
      "OLL-6 大模型大纲落库为 source=llm 并保留原文快照",
      llmOutline.status === 200 &&
        llmDoc.source === "llm" &&
        llmDoc.modelId === "text-mock" &&
        llmDoc.pages?.length === 6 &&
        llmDoc.original?.pages?.length === 6 &&
        gatewayCalls === 1,
      { status: llmOutline.status, source: llmDoc.source, pages: llmDoc.pages?.length, gatewayCalls },
    );
    check(
      "OLL-7 提示词带上了本次素材与页数",
      lastRequestText.includes("净含量与标价对照") && lastRequestText.includes("6 页"),
      lastRequestText.slice(0, 200),
    );

    const outlineRuns = db.select().from(agentRuns).all().filter((r) => r.agent === "plugin-outline");
    check(
      "OLL-8 大纲调用记入 agent_runs（成功）",
      outlineRuns.length === 1 && outlineRuns[0]?.status === "done",
      outlineRuns.map((r) => ({ agent: r.agent, status: r.status, model: r.model })),
    );

    const confirmLlm = await call("POST", `/api/plugin-runs/${llmRunId}/confirm`, {});
    check(
      "OLL-9 合规大纲可确认",
      confirmLlm.status === 200 &&
        (confirmLlm.json as { run?: { outlineState?: string } })?.run?.outlineState === "confirmed",
      confirmLlm.json,
    );

    /* ---------- 4. 调用失败 → failed，不落大纲 ---------- */
    const failRun = await call("POST", `/api/works/${workId}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [materialId],
      characterAssetIds: ["asset_outline_char"],
    });
    const failRunId = (failRun.json as { run?: { id?: string } })?.run?.id ?? "";
    nextReply = { status: 500 };
    const failOutline = await call("POST", `/api/plugin-runs/${failRunId}/outline`, {});
    // guard 在失败时只回 {error, code}，运行状态要从详情接口再读一次。
    const failBody = (await call("GET", `/api/plugin-runs/${failRunId}`)).json as {
      run?: { status?: string; outline?: string; error?: string };
    };
    check(
      "OLL-10 网关报错时运行标 failed 且不落大纲",
      failOutline.status === 400 &&
        failBody.run?.status === "failed" &&
        failBody.run?.outline === "{}" &&
        (failBody.run?.error ?? "").includes("大纲模型调用失败"),
      { status: failBody.run?.status, outline: failBody.run?.outline, error: failBody.run?.error },
    );

    /* ---------- 5. 页数不符 → failed ---------- */
    const shortRun = await call("POST", `/api/works/${workId}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [materialId],
      characterAssetIds: ["asset_outline_char"],
    });
    const shortRunId = (shortRun.json as { run?: { id?: string } })?.run?.id ?? "";
    nextReply = { pages: sixPages("只有五页的正文。").slice(0, 5) };
    const shortOutline = await call("POST", `/api/plugin-runs/${shortRunId}/outline`, {});
    const shortBody = (await call("GET", `/api/plugin-runs/${shortRunId}`)).json as {
      run?: { status?: string; error?: string };
    };
    check(
      "OLL-11 页数不符时拒绝落库并说明原因",
      shortOutline.status === 400 &&
        shortBody.run?.status === "failed" &&
        (shortBody.run?.error ?? "").includes("必须是 6 页"),
      { status: shortBody.run?.status, error: shortBody.run?.error },
    );

    /* ---------- 6. 硬禁词：可落库，确认时阻断 ---------- */
    const bannedRun = await call("POST", `/api/works/${workId}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [materialId],
      characterAssetIds: ["asset_outline_char"],
    });
    const bannedRunId = (bannedRun.json as { run?: { id?: string } })?.run?.id ?? "";
    nextReply = { pages: sixPages("想了解更多就直接加微信，我给你发完整清单。") };
    const bannedOutline = await call("POST", `/api/plugin-runs/${bannedRunId}/outline`, {});
    check(
      "OLL-12 含硬禁词的大纲仍落库（不浪费这次调用）",
      bannedOutline.status === 200 &&
        JSON.parse(((bannedOutline.json as { run?: { outline?: string } })?.run?.outline ?? "{}") as string)
          .source === "llm",
      bannedOutline.status,
    );
    const bannedConfirm = await call("POST", `/api/plugin-runs/${bannedRunId}/confirm`, {});
    check(
      "OLL-13 硬禁词在确认时被阻断",
      bannedConfirm.status === 400 &&
        (bannedConfirm.json as { error?: string })?.error?.includes("合规检查") === true,
      bannedConfirm.json,
    );

    /* ---------- 7. 人工编辑与恢复 ---------- */
    const editRun = await call("POST", `/api/works/${workId}/plugin-runs`, {
      pluginId: "six-page-infographic",
      materialIds: [materialId],
      characterAssetIds: ["asset_outline_char"],
    });
    const editRunId = (editRun.json as { run?: { id?: string } })?.run?.id ?? "";
    nextReply = { pages: sixPages("按单价决策，先算清每克多少钱。") };
    await call("POST", `/api/plugin-runs/${editRunId}/outline`, {});
    const beforeEdit = JSON.parse(
      ((await call("GET", `/api/plugin-runs/${editRunId}`)).json as { run?: { outline?: string } })
        ?.run?.outline ?? "{}",
    ) as { pages: Array<{ index: number; heading: string; body: string }>; original?: unknown };

    const editedPages = beforeEdit.pages.map((p) => ({ ...p }));
    editedPages[0] = { ...editedPages[0], heading: "我先改过的标题", body: "我先改过的正文。" };
    const saveEdit = await call("PATCH", `/api/plugin-runs/${editRunId}/outline`, { pages: editedPages });
    const editDoc = JSON.parse(
      ((saveEdit.json as { run?: { outline?: string } })?.run?.outline ?? "{}") as string,
    ) as {
      source?: string;
      editedAt?: string;
      original?: { pages?: Array<{ heading: string }> };
      pages?: Array<{ heading: string }>;
    };
    check(
      "OLL-14 人工编辑落库为 source=manual 且保留原文快照",
      saveEdit.status === 200 &&
        editDoc.source === "manual" &&
        typeof editDoc.editedAt === "string" &&
        editDoc.pages?.[0]?.heading === "我先改过的标题" &&
        editDoc.original?.pages?.[0]?.heading === "第 1 页要点",
      { status: saveEdit.status, source: editDoc.source, head: editDoc.pages?.[0]?.heading },
    );

    const restore = await call("POST", `/api/plugin-runs/${editRunId}/outline/restore`, {});
    const restoredDoc = JSON.parse(
      ((restore.json as { run?: { outline?: string } })?.run?.outline ?? "{}") as string,
    ) as { source?: string; editedAt?: string; pages?: Array<{ heading: string }> };
    check(
      "OLL-15 恢复原文不重调模型、回到 source=llm",
      restore.status === 200 &&
        restoredDoc.source === "llm" &&
        restoredDoc.editedAt === undefined &&
        restoredDoc.pages?.[0]?.heading === "第 1 页要点" &&
        gatewayCalls === 5,
      { source: restoredDoc.source, gatewayCalls },
    );

    /* ---------- 8. 编辑边界 ---------- */
    const fivePages = editedPages.slice(0, 5);
    const badCount = await call("PATCH", `/api/plugin-runs/${editRunId}/outline`, { pages: fivePages });
    check(
      "OLL-16 不能增删页数",
      badCount.status === 400 && (badCount.json as { error?: string })?.error?.includes("不能增删") === true,
      badCount.json,
    );
    const badOrder = beforeEdit.pages.map((p) => ({ ...p }));
    badOrder[5] = { ...badOrder[5], index: 7 };
    const reorder = await call("PATCH", `/api/plugin-runs/${editRunId}/outline`, { pages: badOrder });
    check(
      "OLL-17 不能调整页序",
      reorder.status === 400 && (reorder.json as { error?: string })?.error?.includes("页码必须") === true,
      reorder.json,
    );
    const tooLong = beforeEdit.pages.map((p) => ({ ...p }));
    tooLong[1] = { ...tooLong[1], body: "很".repeat(121) };
    const longBody = await call("PATCH", `/api/plugin-runs/${editRunId}/outline`, { pages: tooLong });
    check(
      "OLL-18 正文超长被拒并指出页码",
      longBody.status === 400 && (longBody.json as { error?: string })?.error?.includes("第 2 页正文") === true,
      longBody.json,
    );

    /* ---------- 9. 跨空间与入口开关 ---------- */
    const crossEdit = await call(
      "PATCH",
      `/api/plugin-runs/${editRunId}/outline?workspace=ws_other`,
      { pages: beforeEdit.pages },
    );
    check("OLL-19 跨空间编辑被拒（404）", crossEdit.status === 404, crossEdit.json);

    const crossRestore = await call(
      "POST",
      `/api/plugin-runs/${editRunId}/outline/restore?workspace=ws_other`,
      {},
    );
    check("OLL-20 跨空间恢复被拒（404）", crossRestore.status === 404, crossRestore.json);

    core.setProjectsEntryEnabled(db, "ws_default", false);
    const entryOffEdit = await call("PATCH", `/api/plugin-runs/${editRunId}/outline`, {
      pages: beforeEdit.pages,
    });
    check("OLL-21 入口关闭后编辑被拒（403）", entryOffEdit.status === 403, entryOffEdit.json);
    core.setProjectsEntryEnabled(db, "ws_default", true);

    /* ---------- 10. 编辑后确认可用 ---------- */
    const saveAgain = await call("PATCH", `/api/plugin-runs/${editRunId}/outline`, {
      pages: beforeEdit.pages.map((p, i) =>
        i === 0 ? { ...p, body: "改过但合规的正文。" } : p,
      ),
    });
    const confirmEdited = await call("POST", `/api/plugin-runs/${editRunId}/confirm`, {});
    check(
      "OLL-22 编辑后合规大纲可确认",
      saveAgain.status === 200 && confirmEdited.status === 200,
      { save: saveAgain.status, confirm: confirmEdited.status },
    );

    /* ---------- 11. 失败记账 ---------- */
    const allRuns = db.select().from(agentRuns).all().filter((r) => r.agent === "plugin-outline");
    check(
      "OLL-23 失败的调用同样记账（带原因）",
      allRuns.some((r) => r.status === "failed" && String(r.usage).includes("大纲模型调用失败")),
      allRuns.map((r) => ({ status: r.status, usage: String(r.usage).slice(0, 80) })),
    );

    /* ---------- 12. 面板文案：改正文不同步已出候选 ---------- */
    // 本脚由 run-isolated-verify 以 apps/server 为 cwd 启动，仓库根需上溯两级
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), "../..", "apps/web/src/components/PluginRunPanel.tsx"),
      "utf8",
    );
    check(
      "OLL-24 面板提示「改正文不会自动替换已生成候选的配文」",
      panelSrc.includes("plugin-outline-sync-hint") &&
        panelSrc.includes("改正文不会自动替换它们的配文") &&
        panelSrc.includes("已出图的页仍使用旧正文"),
      {
        hintBlock: panelSrc.includes("plugin-outline-sync-hint"),
        standbyText: panelSrc.includes("改正文不会自动替换它们的配文"),
        saveToast: panelSrc.includes("已出图的页仍使用旧正文"),
      },
    );

    /* ---------- 隔离 ---------- */
    const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
    check("OLL-隔离：生产库未被写入", prodMtimeBefore === prodMtimeAfter, { tempRoot: root });
  } finally {
    server.close();
    sqlite.close();
  }

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
  process.exitCode = failed.length ? 1 : 0;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
