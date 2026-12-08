import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlaskConical, Loader2, RotateCcw, Sparkles, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card } from "@/components/ui";
import {
  api,
  type OutlineDocumentDto,
  type PluginCandidateDto,
  type PluginRunDto,
  type PluginStatusDto,
  type PluginUnitDto,
} from "@/lib/api";

type RunDetail = {
  run: PluginRunDto;
  units: PluginUnitDto[];
  candidates: PluginCandidateDto[];
  versionMismatch?: boolean;
};

const STATUS_LABELS: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  awaiting_confirm: "待确认大纲",
  partial: "部分完成",
  needs_review: "待核对",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

const STATUS_TONE: Record<string, "muted" | "acct" | "attention" | "success" | "danger"> = {
  queued: "muted",
  running: "acct",
  awaiting_confirm: "attention",
  partial: "attention",
  needs_review: "attention",
  succeeded: "success",
  failed: "danger",
  cancelled: "muted",
};

export function PluginRunPanel({
  workId,
  projectId,
  workspaceId,
  draftRevision,
  materials,
  onAdopted,
  disabled = false,
  disabledReason,
}: {
  workId: string;
  projectId: string;
  workspaceId?: string;
  draftRevision: number;
  materials: Array<{ id: string; title: string }>;
  onAdopted: (workId: string) => void;
  /** 回退（只读保全）态下不可调度新插件任务（A12） */
  disabled?: boolean;
  disabledReason?: string;
}) {
  const [plugin, setPlugin] = useState<PluginStatusDto | null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [characters, setCharacters] = useState<Array<{ id: string; path: string }>>([]);
  const [pickedMaterials, setPickedMaterials] = useState<string[]>([]);
  const [pickedCharacters, setPickedCharacters] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const skipExisting = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const loadRuns = useCallback(async () => {
    if (!workspaceId) return;
    const [{ plugins }, runs] = await Promise.all([
      api.plugins(),
      api.workPluginRuns(workId, workspaceId),
    ]);
    setPlugin(plugins[0] ?? null);
    const latest = runs.runs[0];
    if (latest && !skipExisting.current) {
      const next = await api.pluginRun(latest.id, workspaceId);
      setDetail(next);
    } else {
      setDetail(null);
    }
  }, [workId, workspaceId]);

  useEffect(() => {
    void loadRuns().catch((err) => {
      setError(err instanceof Error ? err.message : "插件状态读取失败。");
    });
  }, [loadRuns]);

  useEffect(() => {
    if (!open || !workspaceId) return;
    void api
      .projectCharacterAssets(projectId, workspaceId)
      .then(({ assets }) => setCharacters(assets))
      .catch(() => setCharacters([]));
  }, [open, projectId, workspaceId]);

  const pendingUnits = useMemo(() => {
    if (!detail) return [];
    const set = new Set(
      detail.candidates.filter((c) => c.kind === "image" && c.status === "pending").map((c) => c.unitId),
    );
    return [...set].sort();
  }, [detail]);

  const failedUnitEntries = useMemo(() => {
    if (!detail) return [];
    const latest = new Map<string, PluginUnitDto>();
    for (const unit of detail.units) {
      const prev = latest.get(unit.unitId);
      if (!prev || unit.attemptNo > prev.attemptNo) latest.set(unit.unitId, unit);
    }
    return [...latest.values()]
      .filter((u) => u.status === "failed")
      .sort((a, b) => a.unitId.localeCompare(b.unitId));
  }, [detail]);

  const failedUnits = useMemo(
    () => failedUnitEntries.map((u) => u.unitId),
    [failedUnitEntries],
  );

  /** 首轮即失败、尚未产出候选图片的单元，必须单独提供重试入口，不能依赖候选图片列表才渲染按钮。 */
  const failedUnitsWithoutImage = useMemo(() => {
    if (!detail) return [];
    const withImage = new Set(
      detail.candidates.filter((c) => c.kind === "image").map((c) => c.unitId),
    );
    return failedUnitEntries.filter((u) => !withImage.has(u.unitId));
  }, [detail, failedUnitEntries]);

  /** 结果未知、需人工核对的单元（外部可能已计费，系统不会自动重发）。 */
  const reviewUnits = useMemo(() => {
    if (!detail) return [];
    const latest = new Map<string, PluginUnitDto>();
    for (const unit of detail.units) {
      const prev = latest.get(unit.unitId);
      if (!prev || unit.attemptNo > prev.attemptNo) latest.set(unit.unitId, unit);
    }
    return [...latest.values()].filter((u) => u.status === "needs_review");
  }, [detail]);

  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});
  const [reviewTaskId, setReviewTaskId] = useState<Record<string, string>>({});

  async function reconcileUnit(
    unit: PluginUnitDto,
    verdict: "confirmed_succeeded" | "confirmed_failed",
  ) {
    if (!detail) return;
    const taskId = (reviewTaskId[unit.unitId] ?? unit.providerTaskId ?? "").trim();
    await guard(`reconcile:${unit.unitId}`, async () => {
      const res = await api.pluginRunReconcile(detail.run.id, {
        unitId: unit.unitId,
        verdict,
        note: reviewNote[unit.unitId]?.trim() || undefined,
        providerTaskId: taskId || undefined,
        workspace: workspaceId,
      });
      setDetail({
        run: res.run,
        units: res.units,
        candidates: res.candidates,
        versionMismatch: detail.versionMismatch,
      });
      toast.success(
        verdict === "confirmed_succeeded"
          ? `${unit.unitId} 已按外部证据判定成功`
          : `${unit.unitId} 已按外部证据判定失败，可按需另开一次尝试`,
      );
    });
  }

  async function guard(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : "操作失败。";
      setError(message);
    } finally {
      setBusy(null);
    }
  }

  async function togglePlugin() {
    if (!plugin) return;
    await guard("toggle", async () => {
      const { status } = await api.setPluginEnabled(plugin.id, !plugin.enabled);
      setPlugin(status);
    });
  }

  async function switchProvider(provider: "mock" | "real", imageModelKey?: string) {
    if (!plugin) return;
    await guard("provider", async () => {
      const { status } = await api.setPluginProvider(plugin.id, provider, imageModelKey);
      setPlugin(status);
      toast.success(
        provider === "real"
          ? "已切换为真实生图：生成时每页一次请求，按页计费。"
          : "已切换为模拟执行器，不调用外部服务。",
      );
    });
  }

  async function switchOutlineProvider(
    outlineProvider: "template" | "llm",
    outlineModelKey?: string,
  ) {
    if (!plugin) return;
    await guard("outline-provider", async () => {
      const { status } = await api.setPluginOutlineProvider(
        plugin.id,
        outlineProvider,
        outlineModelKey,
      );
      setPlugin(status);
      toast.success(
        outlineProvider === "llm"
          ? "大纲改由文本模型生成：每次大纲一次请求，按 token 计费。"
          : "大纲改由插件模板生成，不调用模型。",
      );
    });
  }

  async function createRun() {
    if (!plugin) return;
    if (pickedMaterials.length === 0) {
      setError("至少选择一份项目选材。");
      return;
    }
    if (plugin.requiresCharacters && pickedCharacters.length === 0) {
      setError("这个插件需要至少一张角色参考图；请先在「工作空间设置 → 视觉与 IP 形象」添加。");
      return;
    }
    await guard("create", async () => {
      const { run } = await api.createPluginRun(workId, {
        pluginId: plugin.id,
        materialIds: pickedMaterials,
        characterAssetIds: pickedCharacters,
        workspace: workspaceId,
      });
      skipExisting.current = false;
      const next = await api.pluginRunOutline(run.id, workspaceId);
      setDetail(next);
    });
  }

  /** 解析账本里的大纲文档；损坏时不抛错，交给 UI 显示「无法编辑」。 */
  const outlineDoc = useMemo<OutlineDocumentDto | null>(() => {
    if (!detail?.run.outline || detail.run.outline === "{}") return null;
    try {
      const parsed = JSON.parse(detail.run.outline) as OutlineDocumentDto;
      return Array.isArray(parsed.pages) && parsed.pages.length > 0 ? parsed : null;
    } catch {
      return null;
    }
  }, [detail?.run.outline]);

  /** 编辑中的草稿：页数固定，只允许改标题与正文。 */
  const [outlineDraft, setOutlineDraft] = useState<OutlineDocumentDto["pages"]>([]);
  const [outlineIssues, setOutlineIssues] = useState<string[]>([]);
  const [outlineWarnings, setOutlineWarnings] = useState<string[]>([]);

  useEffect(() => {
    setOutlineDraft(outlineDoc?.pages?.map((p) => ({ ...p })) ?? []);
    // 问题清单优先读持久化的那份：刷新页面后不必先点一次保存才看到禁词红框。
    // 老文档没有这两个字段时退回空数组（此时也确实是「未知」，不该凭空显示违规）。
    setOutlineIssues(outlineDoc?.issues ?? []);
    setOutlineWarnings(outlineDoc?.warnings ?? []);
  }, [outlineDoc]);

  const outlineLimits = plugin?.outlineLimits ?? { heading: 20, body: 120 };
  const outlineDirty = useMemo(() => {
    if (!outlineDoc) return false;
    if (outlineDraft.length !== outlineDoc.pages.length) return true;
    return outlineDraft.some((p, i) => {
      const o = outlineDoc.pages[i];
      return !o || o.heading !== p.heading || o.body !== p.body;
    });
  }, [outlineDoc, outlineDraft]);

  function editOutlinePage(index: number, patch: Partial<{ heading: string; body: string }>) {
    setOutlineDraft((prev) =>
      prev.map((p) => (p.index === index ? { ...p, ...patch } : p)),
    );
    // 用户一动笔，之前的违规提示就不再对应当前内容，先清空，保存时重新算
    setOutlineIssues([]);
    setOutlineWarnings([]);
  }

  async function saveOutline() {
    if (!detail || !outlineDoc) return;
    // 保存前先记下是否已有出图候选：改文字只改后续生成的配文，
    // 已经按旧文字出好的图不会跟着变，这一点必须让用户看见。
    const generatedCount = detail.candidates.filter((c) => c.kind === "image").length;
    await guard("outline-save", async () => {
      const res = await api.updatePluginRunOutline(detail.run.id, {
        pages: outlineDraft.map((p) => ({ index: p.index, heading: p.heading, body: p.body })),
        workspace: workspaceId,
      });
      setDetail((prev) => (prev ? { ...prev, run: res.run } : prev));
      setOutlineIssues(res.issues);
      setOutlineWarnings(res.warnings);
      if (res.issues.length > 0) {
        toast.success("已保存，但仍有违规项需修改");
      } else if (generatedCount > 0) {
        toast.success("大纲已保存；已出图的页仍使用旧正文，配文不会自动更新，需重跑该页");
      } else {
        toast.success("大纲已保存");
      }
    });
  }

  async function restoreOutline() {
    if (!detail) return;
    await guard("outline-restore", async () => {
      const res = await api.restorePluginRunOutline(detail.run.id, workspaceId);
      setDetail((prev) => (prev ? { ...prev, run: res.run } : prev));
      setOutlineIssues(res.issues);
      setOutlineWarnings(res.warnings);
      toast.success("已恢复模型原文（未重新调用模型，不产生费用）");
    });
  }

  async function confirmOutline() {
    if (!detail) return;
    if (outlineDirty) {
      setError("大纲有未保存的修改，请先保存再确认。");
      return;
    }
    await guard("confirm", async () => {
      await api.pluginRunConfirm(detail.run.id, workspaceId);
      setBusy("execute");
      const next = await api.pluginRunExecute(detail.run.id, workspaceId);
      setDetail(next);
    });
  }

  async function retryUnit(unitId: string) {
    if (!detail) return;
    await guard(`retry:${unitId}`, async () => {
      const result = await api.pluginRunRetry(detail.run.id, unitId, workspaceId);
      setDetail(result.run);
    });
  }

  async function adopt(mode: "merge" | "branch") {
    if (!detail) return;
    await guard(`adopt:${mode}`, async () => {
      const result = await api.pluginRunAdopt(detail.run.id, {
        expectedDraftRevision: draftRevision,
        mode,
        workspace: workspaceId,
      });
      toast.success(
        mode === "branch"
          ? `已另建草稿分支，采用 ${result.adopted} 页`
          : `已采用 ${result.adopted} 页到当前草稿（未自动定稿）`,
      );
      onAdopted(result.workId);
      await loadRuns();
    });
  }

  async function rejectAll() {
    if (!detail) return;
    await guard("reject", async () => {
      await api.pluginRunReject(detail.run.id, { workspace: workspaceId });
      const next = await api.pluginRun(detail.run.id, workspaceId);
      setDetail(next);
      toast.success("已拒绝本次候选，原稿未改动。");
    });
  }

  async function cancelRun() {
    if (!detail) return;
    await guard("cancel", async () => {
      const next = await api.pluginRunCancel(detail.run.id, workspaceId);
      setDetail(next);
      toast.success("已取消；晚到结果不会自动采用。");
    });
  }

  async function cleanupRun() {
    if (!detail) return;
    await guard("cleanup", async () => {
      await api.deletePluginRun(detail.run.id, workspaceId);
      setDetail(null);
      toast.success("已清理本次未采用的运行与候选文件。");
      await loadRuns();
    });
  }

  if (!plugin) {
    return error ? (
      <Card className="mb-4 space-y-2 rounded-lg p-4">
        <p className="text-sm font-medium">插件状态读取失败</p>
        <p className="text-sm text-danger [overflow-wrap:anywhere]">{error}</p>
        <Button variant="outline" type="button" onClick={() => void loadRuns()}>
          重试读取
        </Button>
      </Card>
    ) : null;
  }

  const status = detail?.run.status ?? "";
  const running = busy === "execute" || status === "running";

  return (
    <Card className="mb-4 space-y-3 rounded-lg p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FlaskConical className="size-4 text-primary" aria-hidden />
          <h2 className="text-sm font-semibold">{plugin.name}</h2>
          <Badge tone={plugin.enabled ? "success" : "muted"}>
            {plugin.enabled ? "已启用" : "未启用"}
          </Badge>
          <Badge tone="muted">v{plugin.version}</Badge>
          {detail && <Badge tone={STATUS_TONE[status] ?? "muted"}>{STATUS_LABELS[status] ?? status}</Badge>}
        </div>
        <div className="flex gap-2">
          <Button
            id="plugin-toggle"
            variant="outline"
            type="button"
            disabled={disabled}
            title={disabled ? disabledReason : undefined}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "收起工具" : "用六页 IP 图文"}
          </Button>
          {detail && (status === "queued" || status === "running" || status === "awaiting_confirm") && (
            <Button variant="outline" type="button" disabled={!!busy} onClick={() => void cancelRun()}>
              取消运行
            </Button>
          )}
        </div>
      </div>

      <p className="text-xs leading-5 text-muted-foreground">
        工具只读取本次勾选的选材与角色参考图，产出候选稿；采用后写入当前草稿，不会自动定稿。
        {plugin.provider === "mock" && " 当前为模拟执行器：不调用真实生图服务，不产生费用。"}
      </p>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-muted/40 p-2">
        <label htmlFor="plugin-provider" className="text-xs text-muted-foreground">
          执行器
        </label>
        <select
          id="plugin-provider"
          value={plugin.provider}
          disabled={!!busy}
          onChange={(e) => void switchProvider(e.target.value as "mock" | "real")}
          className="h-8 rounded-md border border-border bg-bg px-2 text-xs"
        >
          <option value="mock">模拟执行器（不产生费用）</option>
          <option value="real" disabled={plugin.imageModels.length === 0}>
            真实生图（每页一次请求，按页计费）
          </option>
        </select>
        {plugin.provider === "real" && plugin.imageModels.length > 0 && (
          <>
            <label htmlFor="plugin-image-model" className="text-xs text-muted-foreground">
              生图模型
            </label>
            <select
              id="plugin-image-model"
              value={plugin.selectedImageModel}
              disabled={!!busy}
              onChange={(e) => void switchProvider("real", e.target.value)}
              className="h-8 max-w-full rounded-md border border-border bg-bg px-2 text-xs"
            >
              {plugin.imageModels.map((m) => (
                <option key={m.key} value={m.key}>
                  {(m.displayName || m.modelId) + " · " + m.gatewayName}
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-muted/40 p-2">
        <label htmlFor="plugin-outline-provider" className="text-xs text-muted-foreground">
          大纲来源
        </label>
        <select
          id="plugin-outline-provider"
          value={plugin.outlineProvider}
          disabled={!!busy}
          onChange={(e) => void switchOutlineProvider(e.target.value as "template" | "llm")}
          className="h-8 rounded-md border border-border bg-bg px-2 text-xs"
        >
          <option value="template">插件模板（不产生费用）</option>
          <option value="llm" disabled={plugin.outlineModels.length === 0}>
            文本模型（一次请求，按 token 计费）
          </option>
        </select>
        {plugin.outlineProvider === "llm" && plugin.outlineModels.length > 0 && (
          <>
            <label htmlFor="plugin-outline-model" className="text-xs text-muted-foreground">
              大纲模型
            </label>
            <select
              id="plugin-outline-model"
              value={plugin.selectedOutlineModel}
              disabled={!!busy}
              onChange={(e) => void switchOutlineProvider("llm", e.target.value)}
              className="h-8 max-w-full rounded-md border border-border bg-bg px-2 text-xs"
            >
              {plugin.outlineModels.map((m) => (
                <option key={m.key} value={m.key}>
                  {(m.displayName || m.modelId) + " · " + m.gatewayName}
                </option>
              ))}
            </select>
          </>
        )}
        {/* 未就绪时不要再重复一遍 outlineNote：下面那块红色提示已经会说明原因 */}
        {plugin.outlineReady ? (
          <span className="text-xs text-muted-foreground">{plugin.outlineNote}</span>
        ) : null}
      </div>

      {/* 依赖说明按「最先挡住运行的环节」给出（大纲未就绪时会先说文本模型），
          因此只保留这一处红框，避免同一条原因渲染两次、也避免误报到图像模型。 */}
      {!plugin.dependencyReady && (
        <p className="rounded-md border border-danger/40 bg-danger/5 p-2 text-xs leading-5 text-danger">
          {plugin.dependencyNote}
        </p>
      )}

      {detail?.versionMismatch && (
        <p className="rounded-md border border-attention/40 bg-attention-subtle p-2 text-xs leading-5 text-attention-strong">
          该运行使用旧版插件，不能继续执行或重试；请核对该运行后另开一次新运行。
        </p>
      )}

      {error && (
        <div role="alert" className="rounded-md border border-danger/40 bg-danger/5 p-2 text-sm text-danger [overflow-wrap:anywhere]">
          {error}
        </div>
      )}

      {!plugin.enabled ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 p-3">
          <span className="text-sm">插件未启用，手工图文不受影响。</span>
          <Button variant="primary" type="button" disabled={!!busy} onClick={() => void togglePlugin()}>
            {busy === "toggle" ? "启用中…" : "启用插件"}
          </Button>
        </div>
      ) : null}

      {open && plugin.enabled && (
        <>
          {!detail ? (
            <div className="space-y-3 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium">1. 选择本次授权的项目选材</p>
                {materials.length === 0 ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    这个项目还没有选材。先回项目页「加入选材」，再回来运行工具。
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1">
                    {materials.map((material) => (
                      <li key={material.id}>
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            id={`plugin-material-${material.id}`}
                            type="checkbox"
                            checked={pickedMaterials.includes(material.id)}
                            onChange={(e) =>
                              setPickedMaterials((prev) =>
                                e.target.checked ? [...prev, material.id] : prev.filter((id) => id !== material.id),
                              )
                            }
                          />
                          {material.title}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <p className="text-sm font-medium">2. 选择角色参考图（IP 形象）</p>
                {characters.length === 0 ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    当前空间还没有 IP 形象参考图。这个插件需要至少一张；请先到「工作空间设置 → 视觉与 IP 形象」添加。
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1">
                    {characters.map((asset) => (
                      <li key={asset.id}>
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            id={`plugin-character-${asset.id}`}
                            type="checkbox"
                            checked={pickedCharacters.includes(asset.id)}
                            onChange={(e) =>
                              setPickedCharacters((prev) =>
                                e.target.checked ? [...prev, asset.id] : prev.filter((id) => id !== asset.id),
                              )
                            }
                          />
                          {asset.path.split("/").pop()}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <Button
                id="plugin-create-run"
                variant="primary"
                type="button"
                disabled={!!busy || materials.length === 0}
                onClick={() => void createRun()}
              >
                {busy === "create" ? (
                  <>
                    <Loader2 className="mr-1 size-4 animate-spin" aria-hidden />
                    生成大纲中…
                  </>
                ) : (
                  <>
                    <Sparkles className="mr-1 size-4" aria-hidden />
                    生成六页大纲
                  </>
                )}
              </Button>
              <p className="text-xs text-muted-foreground">确认大纲之前不会生成任何图片。</p>
            </div>
          ) : (
            <div className="space-y-3">
              {detail.run.error && (
                <p className="rounded-md border border-attention/40 bg-attention-subtle p-2 text-xs leading-5 text-attention-strong">
                  {detail.run.error}
                </p>
              )}

              {status === "needs_review" && (
                <p className="rounded-md border border-attention/40 bg-attention-subtle p-2 text-xs leading-5 text-attention-strong">
                  存在外部结果未知的页。先核对请求与计费记录，再决定是否另开一次尝试；系统不会自动重发。
                </p>
              )}

              {reviewUnits.length > 0 && (
                <div className="space-y-2 rounded-md border border-attention/40 bg-attention-subtle p-3">
                  <p className="text-sm font-medium">待核对的页（{reviewUnits.length}）</p>
                  <p className="text-xs leading-5 text-attention-strong">
                    这些页的外部请求可能已接单并计费，只是响应丢失。请凭提供方的请求 ID
                    或账单记录裁定；裁定不会发起任何新的外部请求。
                  </p>
                  <ul className="space-y-3">
                    {reviewUnits.map((unit) => (
                      <li key={unit.id} className="space-y-2 rounded-md border border-border bg-card p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium">{unit.unitId}</span>
                          <div className="flex items-center gap-2">
                            {unit.providerTaskId && (
                              <span className="text-[11px] text-muted-foreground">
                                请求 ID：{unit.providerTaskId}
                              </span>
                            )}
                            <Badge tone="attention">待核对</Badge>
                          </div>
                        </div>
                        {unit.error && (
                          <p className="text-xs leading-5 text-muted-foreground">{unit.error}</p>
                        )}
                        <div className="grid gap-2 sm:grid-cols-2">
                          <input
                            aria-label={`${unit.unitId} 提供方请求 ID`}
                            className="rounded-md border border-border bg-card px-2 py-1 text-xs"
                            placeholder="提供方请求 ID（可选）"
                            value={reviewTaskId[unit.unitId] ?? unit.providerTaskId ?? ""}
                            onChange={(e) =>
                              setReviewTaskId((prev) => ({ ...prev, [unit.unitId]: e.target.value }))
                            }
                          />
                          <input
                            aria-label={`${unit.unitId} 核对备注`}
                            className="rounded-md border border-border bg-card px-2 py-1 text-xs"
                            placeholder="核对备注（可选，如账单已确认 / 未接单）"
                            value={reviewNote[unit.unitId] ?? ""}
                            onChange={(e) =>
                              setReviewNote((prev) => ({ ...prev, [unit.unitId]: e.target.value }))
                            }
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="outline"
                            type="button"
                            disabled={!!busy || disabled}
                            onClick={() => void reconcileUnit(unit, "confirmed_succeeded")}
                          >
                            {busy === `reconcile:${unit.unitId}` ? (
                              <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />
                            ) : null}
                            外部已产出，判定成功
                          </Button>
                          <Button
                            variant="outline"
                            type="button"
                            disabled={!!busy || disabled}
                            onClick={() => void reconcileUnit(unit, "confirmed_failed")}
                          >
                            外部确认未产出，判定失败
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {status === "awaiting_confirm" && (
                <div className="space-y-2 rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium">3. 确认六页大纲</p>
                    {outlineDoc && (
                      <span className="text-xs text-muted-foreground">
                        {outlineDoc.source === "llm"
                          ? "来源：文本模型"
                          : outlineDoc.source === "manual"
                            ? "来源：人工修改"
                            : "来源：插件模板"}
                        {outlineDoc.source === "manual" && outlineDoc.original ? "（可恢复模型原文）" : ""}
                      </span>
                    )}
                  </div>

                  {!outlineDoc ? (
                    <p className="text-sm text-danger">大纲内容无法解析，请重新生成。</p>
                  ) : (
                    <>
                      <p className="text-xs text-muted-foreground">
                        可以逐页改标题与正文；页数与页序由插件固定。标题最多 {outlineLimits.heading} 字，正文最多{" "}
                        {outlineLimits.body} 字。
                      </p>
                      <p
                        id="plugin-outline-sync-hint"
                        className="text-xs text-muted-foreground"
                      >
                        正文同时是出图时的「本页要点」和配文。
                        {detail.candidates.some((c) => c.kind === "image")
                          ? "本运行已有出图候选，改正文不会自动替换它们的配文；需要新配文请重跑对应页。"
                          : "改动会作用于确认后生成的全部页面。"}
                      </p>
                      <ol className="space-y-2">
                        {outlineDraft.map((page) => {
                          const headingLen = Array.from(page.heading).length;
                          const bodyLen = Array.from(page.body).length;
                          return (
                            <li key={page.index} className="space-y-1 rounded-md border border-border p-2">
                              <div className="flex items-center gap-2">
                                <span className="w-6 shrink-0 text-xs text-muted-foreground">
                                  {page.index}.
                                </span>
                                <input
                                  aria-label={`第 ${page.index} 页标题`}
                                  className="h-8 w-full rounded-md border border-border bg-card px-2 text-sm"
                                  value={page.heading}
                                  disabled={!!busy}
                                  onChange={(e) =>
                                    editOutlinePage(page.index, { heading: e.target.value })
                                  }
                                />
                                <span
                                  className={
                                    headingLen > outlineLimits.heading
                                      ? "shrink-0 text-xs text-danger"
                                      : "shrink-0 text-xs text-muted-foreground"
                                  }
                                >
                                  {headingLen}/{outlineLimits.heading}
                                </span>
                              </div>
                              <div className="flex items-start gap-2 pl-8">
                                <textarea
                                  aria-label={`第 ${page.index} 页正文`}
                                  rows={2}
                                  className="w-full resize-y rounded-md border border-border bg-card px-2 py-1 text-sm"
                                  value={page.body}
                                  disabled={!!busy}
                                  onChange={(e) =>
                                    editOutlinePage(page.index, { body: e.target.value })
                                  }
                                />
                                <span
                                  className={
                                    bodyLen > outlineLimits.body
                                      ? "shrink-0 text-xs text-danger"
                                      : "shrink-0 text-xs text-muted-foreground"
                                  }
                                >
                                  {bodyLen}/{outlineLimits.body}
                                </span>
                              </div>
                            </li>
                          );
                        })}
                      </ol>

                      {(outlineIssues.length > 0 || outlineWarnings.length > 0) && (
                        <ul className="space-y-1 rounded-md border border-attention/40 bg-attention-subtle p-2 text-xs text-attention-strong">
                          {outlineIssues.map((issue, i) => (
                            <li key={`err-${i}`}>· {issue}（确认前必须修改）</li>
                          ))}
                          {outlineWarnings.map((w, i) => (
                            <li key={`warn-${i}`}>· {w}（建议修改）</li>
                          ))}
                        </ul>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <Button
                          id="plugin-outline-save"
                          variant="outline"
                          type="button"
                          disabled={!!busy || !outlineDirty}
                          onClick={() => void saveOutline()}
                        >
                          {busy === "outline-save" ? (
                            <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />
                          ) : null}
                          保存大纲修改
                        </Button>
                        {outlineDoc.original ? (
                          <Button
                            id="plugin-outline-restore"
                            variant="outline"
                            type="button"
                            disabled={!!busy}
                            onClick={() => void restoreOutline()}
                          >
                            恢复模型原文
                          </Button>
                        ) : null}
                      </div>
                    </>
                  )}

                  <Button
                    id="plugin-confirm"
                    variant="primary"
                    type="button"
                    disabled={!!busy || !outlineDoc || outlineDirty || outlineIssues.length > 0}
                    title={
                      outlineDirty
                        ? "有未保存的修改"
                        : outlineIssues.length > 0
                          ? "存在违规项，需先修改"
                          : undefined
                    }
                    onClick={() => void confirmOutline()}
                  >
                    {running ? (
                      <>
                        <Loader2 className="mr-1 size-4 animate-spin" aria-hidden />
                        正在生成六页…
                      </>
                    ) : (
                      "确认并开始出图"
                    )}
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    生成 {plugin.unitCount} 页，单次运行计费上限 {detail.run.costLimit} 个单元。
                    {outlineDirty ? " 当前有未保存的修改，保存后才能确认。" : ""}
                  </p>
                </div>
              )}

              {running && (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  正在逐页生成，完成后可逐页预览。
                </p>
              )}

              {(status === "partial" || status === "succeeded" || status === "failed" || status === "needs_review") && (
                <div className="space-y-2">
                  {(detail.candidates.some((c) => c.kind === "image") || failedUnitsWithoutImage.length > 0) && (
                    <p className="text-sm font-medium">候选项</p>
                  )}
                  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {detail.candidates
                      .filter((c) => c.kind === "image")
                      .sort((a, b) => a.seq - b.seq)
                      .map((candidate) => {
                        const caption = detail.candidates.find(
                          (c) => c.kind === "caption" && c.unitId === candidate.unitId,
                        );
                        const unit = [...detail.units]
                          .filter((u) => u.unitId === candidate.unitId)
                          .sort((a, b) => b.attemptNo - a.attemptNo)[0];
                        return (
                          <li key={candidate.id} className="rounded-md border border-border p-2">
                            <img
                              src={api.pluginCandidateUrl(detail.run.id, candidate.id, workspaceId)}
                              alt={`${candidate.unitId} 候选`}
                              className="aspect-[3/4] w-full rounded border border-border bg-surface-muted object-cover"
                              loading="lazy"
                              decoding="async"
                            />
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <span className="text-xs font-medium">{candidate.unitId}</span>
                              <Badge tone={candidate.status === "adopted" ? "success" : candidate.status === "rejected" ? "muted" : "acct"}>
                                {candidate.status === "adopted" ? "已采用" : candidate.status === "rejected" ? "已拒绝" : "待采用"}
                              </Badge>
                            </div>
                            {caption && (
                              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                                含配文 · 采用后写入该页说明
                              </p>
                            )}
                            {unit?.status === "failed" && (
                              <div className="mt-2">
                                <Button
                                  variant="outline"
                                  type="button"
                                  className="w-full"
                                  disabled={!!busy || disabled || !!detail.versionMismatch}
                                  onClick={() => void retryUnit(candidate.unitId)}
                                >
                                  {busy === `retry:${candidate.unitId}` ? (
                                    <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />
                                  ) : (
                                    <RotateCcw className="mr-1 size-3" aria-hidden />
                                  )}
                                  只重试这一页
                                </Button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    {failedUnitsWithoutImage.map((unit) => (
                      <li
                        key={unit.id}
                        className="flex flex-col justify-between rounded-md border border-danger/40 bg-danger/5 p-3"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium">{unit.unitId}</span>
                            <Badge tone="danger">生成失败</Badge>
                          </div>
                          {unit.providerTaskId && (
                            <p className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                              请求 ID：{unit.providerTaskId}
                            </p>
                          )}
                          <p className="text-xs leading-5 text-danger [overflow-wrap:anywhere]">
                            {unit.error || "该页生成失败，未产出候选图。"}
                          </p>
                        </div>
                        <Button
                          id={`plugin-retry-${unit.unitId}`}
                          variant="outline"
                          type="button"
                          className="mt-3 w-full"
                          disabled={!!busy || disabled || !!detail.versionMismatch}
                          onClick={() => void retryUnit(unit.unitId)}
                        >
                          {busy === `retry:${unit.unitId}` ? (
                            <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />
                          ) : (
                            <RotateCcw className="mr-1 size-3" aria-hidden />
                          )}
                          只重试这一页
                        </Button>
                      </li>
                    ))}
                  </ul>

                  {failedUnits.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      未完成的页：{failedUnits.join("、")}。其余页的结果保留，重试只影响该页。
                    </p>
                  )}

                  {pendingUnits.length > 0 && status !== "needs_review" && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        id="plugin-adopt-merge"
                        variant="primary"
                        type="button"
                        disabled={!!busy || disabled}
                        onClick={() => void adopt("merge")}
                      >
                        {busy === "adopt:merge" ? "采用中…" : `采用 ${pendingUnits.length} 页到当前草稿`}
                      </Button>
                      <Button variant="outline" type="button" disabled={!!busy || disabled} onClick={() => void adopt("branch")}>
                        另建草稿分支
                      </Button>
                      <Button variant="outline" type="button" disabled={!!busy || disabled} onClick={() => void rejectAll()}>
                        <XCircle className="mr-1 size-4" aria-hidden />
                        全部拒绝
                      </Button>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    采用会新增一次草稿修订，不会自动定稿；若你在启动后又改了稿，合并会被拒绝，可选择另建分支。
                  </p>
                  {status !== "needs_review" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        id="plugin-restart"
                        variant="outline"
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          skipExisting.current = true;
                          setPickedMaterials([]);
                          setPickedCharacters([]);
                          setDetail(null);
                        }}
                      >
                        再跑一次
                      </Button>
                      <Button
                        id="plugin-cleanup-run"
                        variant="outline"
                        type="button"
                        disabled={!!busy || disabled}
                        onClick={() => void cleanupRun()}
                      >
                        {busy === "cleanup" ? "清理中…" : "清理未采用候选"}
                      </Button>
                      {detail.candidates.some((c) => c.status === "adopted") && (
                        <span className="text-xs text-muted-foreground">
                          已包含被作品引用的候选：清理将被阻止以保留追溯。
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
              {status === "cancelled" && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    id="plugin-cleanup-run"
                    variant="outline"
                    type="button"
                    disabled={!!busy || disabled}
                    onClick={() => void cleanupRun()}
                  >
                    {busy === "cleanup" ? "清理中…" : "清理未采用候选"}
                  </Button>
                  {detail.candidates.some((c) => c.status === "adopted") && (
                    <span className="text-xs text-muted-foreground">
                      已包含被作品引用的候选：清理将被阻止以保留追溯。
                    </span>
                  )}
                </div>
              )}
              {status === "needs_review" && (
                <p className="text-xs text-muted-foreground">
                  含待核对外部请求，账本受保护；请先完成上方核对裁定后再决定重试或清理。
                </p>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export type { PluginStatusDto };
