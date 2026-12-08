import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card, CardGridSkeleton, Input, PageHeader, PageScroll, Select } from "@/components/ui";
import { api, type ProjectDto, type WorkFormKey } from "@/lib/api";
import { describeRequestFailure } from "@/lib/request-error";
import { useWorkspace } from "@/state/workspace";

/** 不把原始 JSON / \u 转义 / 英文栈直接展示给用户。 */
function formatUserError(error: unknown, fallback: string): string {
  const raw = describeRequestFailure(error).trim();
  if (!raw) return fallback;
  if (/^[[{]|[\\]u[0-9a-fA-F]{4}|\bat\s+\S+\s*\(|\n\s*at\s|^(TypeError|Error|HTTP\s*\d+)/i.test(raw)) {
    return fallback;
  }
  return raw;
}

const FORM_LABELS: Record<string, string> = {
  image_text: "图文",
  longform: "长文",
  shortform: "短文",
  video: "视频",
  podcast: "播客",
};

/** S2 起五种形式都可手写；视频与播客的交付终点是制作包。 */
const EDITABLE_FORMS: Array<{ value: WorkFormKey; label: string }> = [
  { value: "shortform", label: "短文" },
  { value: "longform", label: "长文" },
  { value: "image_text", label: "图文" },
  { value: "video", label: "视频（制作包）" },
  { value: "podcast", label: "播客（制作包）" },
];

type DetailState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; project: ProjectDto };

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const { currentSpace } = useWorkspace();
  const workspaceId = currentSpace?.id;
  const navigate = useNavigate();
  const [state, setState] = useState<DetailState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [savingProject, setSavingProject] = useState(false);
  const [projectError, setProjectError] = useState("");
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [removeMaterialError, setRemoveMaterialError] = useState<string | null>(null);
  const [failedMaterialId, setFailedMaterialId] = useState<string | null>(null);
  const [removingMaterialId, setRemovingMaterialId] = useState<string | null>(null);

  const [materialOpen, setMaterialOpen] = useState(false);
  const [materialTitle, setMaterialTitle] = useState("");
  const [materialExcerpt, setMaterialExcerpt] = useState("");
  const [materialUrl, setMaterialUrl] = useState("");
  const [materialError, setMaterialError] = useState("");
  const [addingMaterial, setAddingMaterial] = useState(false);

  const [workForm, setWorkForm] = useState<WorkFormKey>("shortform");
  const [workTitle, setWorkTitle] = useState("");
  const [workError, setWorkError] = useState("");
  const [creatingWork, setCreatingWork] = useState(false);
  const [entryEnabled, setEntryEnabled] = useState(true);
  const busy = useRef(false);

  useEffect(() => {
    if (!workspaceId) return;
    let current = true;
    setState({ status: "loading" });
    void Promise.all([
      api.project(projectId, workspaceId),
      api.spaceEntry(workspaceId).catch(() => ({ workspaceId, enabled: true })),
    ])
      .then(([{ project }, entry]) => {
        if (current) {
          setEntryEnabled(entry.enabled);
          setState({ status: "ready", project });
        }
      })
      .catch((err) => {
        if (current) {
          setState({
            status: "error",
            message: formatUserError(err, "读取失败，请点重试"),
          });
        }
      });
    return () => {
      current = false;
    };
  }, [projectId, workspaceId, attempt]);

  async function saveProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.status !== "ready" || !workspaceId || busy.current) return;
    const form = new FormData(event.currentTarget);
    const title = String(form.get("title") ?? "").trim();
    const intent = String(form.get("intent") ?? "");
    if (!title) {
      setProjectError("项目标题不能为空。");
      return;
    }
    busy.current = true;
    setSavingProject(true);
    setProjectError("");
    try {
      const { project } = await api.patchProject(state.project.id, {
        title,
        intent,
        workspace: workspaceId,
      });
      setState({ status: "ready", project: { ...state.project, ...project } });
      toast.success("已保存项目信息");
    } catch (err) {
      setProjectError(formatUserError(err, "保存失败，请重试"));
    } finally {
      busy.current = false;
      setSavingProject(false);
    }
  }

  async function addMaterial(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.status !== "ready" || !workspaceId || busy.current) return;
    if (!materialTitle.trim()) {
      setMaterialError("请输入素材标题。");
      document.getElementById("material-title")?.focus();
      return;
    }
    busy.current = true;
    setAddingMaterial(true);
    setMaterialError("");
    try {
      const { material } = await api.addProjectMaterial(state.project.id, {
        sourceType: "note",
        title: materialTitle.trim(),
        excerpt: materialExcerpt.trim(),
        sourceUrl: materialUrl.trim() || null,
        workspace: workspaceId,
      });
      setState({
        status: "ready",
        project: { ...state.project, materials: [...(state.project.materials ?? []), material] },
      });
      setMaterialTitle("");
      setMaterialExcerpt("");
      setMaterialUrl("");
      setMaterialOpen(false);
      toast.success("已加入项目选材");
    } catch (err) {
      setMaterialError(formatUserError(err, "添加失败，请重试"));
    } finally {
      busy.current = false;
      setAddingMaterial(false);
    }
  }

  async function removeMaterial(materialId: string) {
    if (state.status !== "ready" || !workspaceId || removingMaterialId) return;
    setRemovingMaterialId(materialId);
    setRemoveMaterialError(null);
    setFailedMaterialId(null);
    try {
      await api.removeProjectMaterial(state.project.id, materialId, workspaceId);
      setState({
        status: "ready",
        project: {
          ...state.project,
          materials: (state.project.materials ?? []).filter((m) => m.id !== materialId),
        },
      });
      toast.success("已从项目选材移除（旧版本仍可追溯）");
      setRemoveMaterialError(null);
      setFailedMaterialId(null);
    } catch (err) {
      // 列表项仍保留在界面上，错误必须常驻，不能只靠会自动消失的 toast。
      setRemoveMaterialError(formatUserError(err, "移除失败，请重试"));
      setFailedMaterialId(materialId);
    } finally {
      setRemovingMaterialId(null);
    }
  }

  async function addWork(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.status !== "ready" || !workspaceId || busy.current) return;
    busy.current = true;
    setCreatingWork(true);
    setWorkError("");
    try {
      const { work } = await api.createWork(state.project.id, {
        form: workForm,
        title: workTitle.trim() || state.project.title,
        workspace: workspaceId,
      });
      toast.success(`已添加${FORM_LABELS[workForm] ?? workForm}作品`);
      await navigate({
        to: "/projects/$projectId/works/$workId",
        params: { projectId: state.project.id, workId: work.id },
      });
    } catch (err) {
      setWorkError(formatUserError(err, "添加作品失败，请重试"));
    } finally {
      busy.current = false;
      setCreatingWork(false);
    }
  }

  if (state.status === "loading") {
    return (
      <PageScroll className="px-4 py-4 sm:px-6 sm:py-6">
        <p role="status" className="mb-2 text-sm text-muted-foreground">
          正在读取项目…
        </p>
        <CardGridSkeleton count={2} />
      </PageScroll>
    );
  }

  if (state.status === "error") {
    return (
      <PageScroll className="px-4 py-4 sm:px-6 sm:py-6">
        <Card className="space-y-3 rounded-lg p-4">
          <p role="alert" className="text-sm font-medium">
            项目读取失败。
          </p>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{state.message}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              重试读取
            </Button>
            <Link to="/projects" className="self-center text-sm text-primary underline underline-offset-4">
              返回项目列表
            </Link>
          </div>
        </Card>
      </PageScroll>
    );
  }

  const { project } = state;
  const materials = project.materials ?? [];
  const works = project.works ?? [];

  return (
    <PageScroll className="px-4 py-4 sm:px-6 sm:py-6">
      <PageHeader
        title={project.title}
        sub="项目选材与作品列表；每件作品独立推进，不共享统一阶段。"
        right={
          <Link
            to="/projects"
            className="inline-flex items-center gap-1 text-sm text-primary underline underline-offset-4"
          >
            <ArrowLeft className="size-4" aria-hidden />
            返回项目列表
          </Link>
        }
      />

      {!entryEnabled && (
        <Card className="mb-4 rounded-lg border border-attention/40 bg-attention-subtle p-3 text-xs leading-5 text-attention-strong">
          当前空间已暂停新创作入口；本项目为只读保全，可继续查看与打开作品，暂不可修改信息、增删选材或新建作品。前往{" "}
          <Link to="/workspace/settings" className="underline underline-offset-4">
            工作空间设置
          </Link>{" "}
          可恢复新创作。
        </Card>
      )}

      <form onSubmit={saveProject} className="mb-4 space-y-3 rounded-lg border border-border bg-card p-4">
        <div>
          <label htmlFor="project-edit-title" className="block text-sm font-medium">
            项目标题
          </label>
          <Input
            id="project-edit-title"
            name="title"
            className="mt-2 max-w-xl"
            defaultValue={project.title}
            disabled={savingProject || !entryEnabled}
            aria-invalid={!!projectError && !project.title.trim()}
            aria-describedby={projectError ? "project-edit-error" : undefined}
          />
        </div>
        <div>
          <label htmlFor="project-edit-intent" className="block text-sm font-medium">
            创作意图
          </label>
          <textarea
            id="project-edit-intent"
            name="intent"
            className="mt-2 min-h-20 w-full max-w-2xl rounded-md border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
            defaultValue={project.intent}
            disabled={savingProject || !entryEnabled}
          />
        </div>
        {projectError && (
          <p id="project-edit-error" role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
            {projectError}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button id="project-save-info" variant="outline" type="submit" disabled={savingProject || !entryEnabled}>
            {savingProject ? "保存中…" : "保存项目信息"}
          </Button>
          <Button
            id="project-archive-toggle"
            variant="outline"
            type="button"
            disabled={savingProject || archiveBusy || deleteBusy || !entryEnabled}
            onClick={() => {
              if (!workspaceId || archiveBusy) return;
              const nextStatus = project.status === "archived" ? "active" : "archived";
              setArchiveBusy(true);
              setProjectError("");
              void api
                .patchProject(project.id, { status: nextStatus, workspace: workspaceId })
                .then(({ project: updated }) => {
                  setState({ status: "ready", project: { ...project, ...updated } });
                  toast.success(nextStatus === "archived" ? "项目已归档（作品与版本已保全）" : "项目已恢复活跃");
                })
                .catch((err) => setProjectError(formatUserError(err, "状态更新失败，请重试")))
                .finally(() => setArchiveBusy(false));
            }}
          >
            {archiveBusy
              ? project.status === "archived" ? "恢复中…" : "归档中…"
              : project.status === "archived" ? "恢复项目" : "归档项目"}
          </Button>
          <Button
            id="project-delete-attempt"
            variant="outline"
            type="button"
            disabled={savingProject || deleteBusy || archiveBusy}
            onClick={() => {
              if (!workspaceId || deleteBusy) return;
              setProjectError("");
              setDeleteBusy(true);
              void api
                .deleteProject(project.id, workspaceId)
                .catch((err) => setProjectError(formatUserError(err, "无法硬删除该项目，请重试")))
                .finally(() => setDeleteBusy(false));
            }}
          >
            <Trash2 className="mr-1 size-4" aria-hidden />
            {deleteBusy ? "删除中…" : "删除项目"}
          </Button>
        </div>
      </form>

      <section aria-labelledby="materials-heading" className="mb-4 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="materials-heading" className="text-sm font-semibold">
            项目选材（{materials.length}）
          </h2>
          <Button
            id="material-toggle"
            type="button"
            variant="outline"
            aria-expanded={materialOpen}
            disabled={!entryEnabled}
            onClick={() => setMaterialOpen((v) => !v)}
          >
            <Plus className="mr-1 size-4" aria-hidden />
            {materialOpen ? "收起" : "加入选材"}
          </Button>
        </div>

        <form hidden={!materialOpen} onSubmit={addMaterial} className="mt-3 space-y-3 border-t border-border pt-3">
          <div>
            <label htmlFor="material-title" className="block text-sm font-medium">
              素材标题
            </label>
            <Input
              id="material-title"
              className="mt-2 max-w-xl"
              value={materialTitle}
              disabled={addingMaterial}
              aria-invalid={!!materialError && !materialTitle.trim()}
              onChange={(e) => {
                setMaterialTitle(e.target.value);
                setMaterialError("");
              }}
            />
          </div>
          <div>
            <label htmlFor="material-excerpt" className="block text-sm font-medium">
              摘录（可选）
            </label>
            <textarea
              id="material-excerpt"
              className="mt-2 min-h-20 w-full max-w-2xl rounded-md border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
              value={materialExcerpt}
              disabled={addingMaterial}
              onChange={(e) => setMaterialExcerpt(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="material-url" className="block text-sm font-medium">
              来源链接（可选）
            </label>
            <Input
              id="material-url"
              className="mt-2 max-w-xl"
              value={materialUrl}
              disabled={addingMaterial}
              placeholder="https://"
              onChange={(e) => setMaterialUrl(e.target.value)}
            />
          </div>
          {materialError && (
            <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
              {materialError}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button id="material-submit" variant="primary" type="submit" disabled={addingMaterial}>
              {addingMaterial ? "添加中…" : "加入项目"}
            </Button>
            <Button variant="outline" type="button" disabled={addingMaterial} onClick={() => setMaterialOpen(false)}>
              取消
            </Button>
          </div>
        </form>

        {removeMaterialError && (
          <div role="alert" className="mt-3 rounded-md border border-danger/40 bg-danger/5 p-2 text-sm text-danger [overflow-wrap:anywhere]">
            <p className="font-medium">选材移除失败，该项仍保留在列表中。</p>
            <p>{removeMaterialError}</p>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              disabled={!!removingMaterialId || !failedMaterialId}
              onClick={() => {
                const id = failedMaterialId;
                if (id) void removeMaterial(id);
              }}
            >
              {removingMaterialId ? "重试中…" : "重试移除"}
            </Button>
          </div>
        )}

        {materials.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            还没有选材。选材只保存引用与来源，不会复制文件；同一份材料可被多件作品使用。
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {materials.map((material) => (
              <li key={material.id} className="flex min-w-0 items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium [overflow-wrap:anywhere]">{material.title}</p>
                  {material.excerpt && (
                    <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{material.excerpt}</p>
                  )}
                  {material.sourceUrl && (
                    <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      来源：{material.sourceUrl}
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!entryEnabled || removingMaterialId === material.id}
                  aria-label={`移除选材：${material.title}`}
                  onClick={() => void removeMaterial(material.id)}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="works-heading" className="rounded-lg border border-border bg-card p-4">
        <h2 id="works-heading" className="text-sm font-semibold">
          作品（{works.length}）
        </h2>

        <form onSubmit={addWork} className="mt-3 space-y-3 border-b border-border pb-4">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="work-form" className="block text-sm font-medium">
                作品形式
              </label>
              <Select
                id="work-form"
                className="mt-2"
                value={workForm}
                disabled={creatingWork || !entryEnabled}
                onChange={(e) => setWorkForm(e.target.value as WorkFormKey)}
              >
                {EDITABLE_FORMS.map((form) => (
                  <option key={form.value} value={form.value}>
                    {form.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-[12rem] flex-1">
              <label htmlFor="work-title" className="block text-sm font-medium">
                作品标题（可选）
              </label>
              <Input
                id="work-title"
                className="mt-2"
                value={workTitle}
                disabled={creatingWork || !entryEnabled}
                placeholder="留空则使用项目标题"
                onChange={(e) => setWorkTitle(e.target.value)}
              />
            </div>
            <Button id="work-submit" variant="primary" type="submit" disabled={creatingWork || !entryEnabled}>
              <Plus className="mr-1 size-4" aria-hidden />
              {creatingWork ? "添加中…" : "添加作品"}
            </Button>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            五种形式都能手工编写、定稿与导出：图文带图片进包，视频与播客导出制作包（不含成片或成音）；图文编辑页内可按需使用已启用的「六页 IP 图文」插件生成候选。
          </p>
          {workError && (
            <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
              {workError}
            </p>
          )}
        </form>

        {works.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">还没有作品。添加短文即可开始手工交付路径。</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {works.map((work) => (
              <li key={work.id}>
                <Link
                  to="/projects/$projectId/works/$workId"
                  params={{ projectId: project.id, workId: work.id }}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3 focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                      {work.title || "未命名作品"}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {FORM_LABELS[work.form] ?? work.form}
                      {work.latestRevisionNo > 0 ? ` · 已定稿 v${work.latestRevisionNo}` : " · 草稿阶段"}
                    </span>
                  </span>
                  <Badge
                    tone={
                      work.status !== "finalized"
                        ? "acct"
                        : work.form === "video" || work.form === "podcast"
                          ? "muted"
                          : "success"
                    }
                  >
                    {work.status !== "finalized"
                      ? "草稿"
                      : work.form === "video" || work.form === "podcast"
                        ? "制作包"
                        : "已定稿"}
                  </Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </PageScroll>
  );
}
