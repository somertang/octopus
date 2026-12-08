import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  KeyboardCode,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type KeyboardSensorOptions,
  type KeyboardSensorProps,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowLeft, ArrowUp, Download, FileCheck2, GripVertical, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card, Input, PageHeader, PageScroll, Select } from "@/components/ui";
import { PluginRunPanel } from "@/components/PluginRunPanel";
import { AdaptationPanel } from "@/components/AdaptationPanel";
import { api, type WorkComplianceDto, type WorkDetailDto } from "@/lib/api";
import { cn } from "@/lib/cn";
import { describeRequestFailure } from "@/lib/request-error";
import { useWorkspace } from "@/state/workspace";

const FORM_LABELS: Record<string, string> = {
  image_text: "图文",
  longform: "长文",
  shortform: "短文",
  video: "视频",
  podcast: "播客",
};

/** 视频与播客的交付终点是制作包，不能标成可直接发布。 */
const PRODUCTION_FORMS = new Set(["video", "podcast"]);

type PageState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; work: WorkDetailDto };

type Body = Record<string, unknown>;

type ImageItem = { id: string; imageRef: string; caption: string };
type Shot = { index: number; visual: string; narration: string; materialRef: string; todo: string };
type Segment = { index: number; speaker: string; text: string; note: string };

function imageItemSortId(item: ImageItem, index: number) {
  return item.id && item.id.trim().length > 0 ? item.id : `__img_${index}`;
}

function SortableImageRow({
  sortId,
  item,
  index,
  total,
  projectId,
  workspaceId,
  locked,
  onMoveUp,
  onMoveDown,
  onDelete,
  onCaptionChange,
}: {
  sortId: string;
  item: ImageItem;
  index: number;
  total: number;
  projectId: string;
  workspaceId?: string;
  locked: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
  onCaptionChange: (caption: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sortId,
    disabled: locked,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn(
        "flex gap-3 rounded-md border border-border bg-card p-3",
        isDragging && "z-10 opacity-80 shadow-md",
      )}
    >
      <div className="flex shrink-0 items-start pt-1">
        <button
          type="button"
          aria-label={`拖拽调整第 ${index + 1} 页顺序`}
          title="拖拽调整顺序"
          disabled={locked}
          {...attributes}
          {...listeners}
          className="flex h-8 w-6 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
      </div>
      <div className="flex w-24 shrink-0 flex-col gap-2">
        {item.imageRef ? (
          <img
            src={api.projectAssetUrl(projectId, item.imageRef, workspaceId)}
            alt={`第 ${index + 1} 页图片`}
            className="h-20 w-24 rounded border border-border object-cover"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="flex h-20 w-24 items-center justify-center rounded border border-dashed border-border text-xs text-muted-foreground">
            无图片
          </div>
        )}
        <div className="flex gap-1">
          <Button
            variant="outline"
            type="button"
            className="h-7 flex-1 px-1"
            aria-label={`第 ${index + 1} 页上移`}
            title="上移一页（与拖拽等价，可直接用回车触发）"
            disabled={locked || index === 0}
            onClick={onMoveUp}
          >
            <ArrowUp className="size-3" aria-hidden />
          </Button>
          <Button
            variant="outline"
            type="button"
            className="h-7 flex-1 px-1"
            aria-label={`第 ${index + 1} 页下移`}
            title="下移一页（与拖拽等价，可直接用回车触发）"
            disabled={locked || index === total - 1}
            onClick={onMoveDown}
          >
            <ArrowDown className="size-3" aria-hidden />
          </Button>
          <Button
            variant="outline"
            type="button"
            className="h-7 px-1"
            aria-label={`删除第 ${index + 1} 页`}
            disabled={locked}
            onClick={onDelete}
          >
            <Trash2 className="size-3" aria-hidden />
          </Button>
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <label htmlFor={`work-image-caption-${index}`} className="block text-xs font-medium text-muted-foreground">
          第 {index + 1} 页配文
        </label>
        <textarea
          id={`work-image-caption-${index}`}
          className="mt-1 min-h-20 w-full rounded-md border border-border bg-card px-2 py-1.5 text-sm leading-6 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
          value={item.caption ?? ""}
          disabled={locked}
          onChange={(e) => onCaptionChange(e.target.value)}
        />
      </div>
    </li>
  );
}

/** SQLite datetime('now') 存的是 UTC，展示前转本地时间，避免比本地时钟慢 8 小时。 */
function formatWhen(value: string) {
  const iso = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function newItemId() {
  return `img_${Math.random().toString(36).slice(2, 10)}`;
}

/** 不把原始 JSON / \u 转义 / 英文栈直接展示给用户。 */
function formatUserError(error: unknown, fallback: string): string {
  const raw = describeRequestFailure(error).trim();
  if (!raw) return fallback;
  if (/^[[{]|[\\]u[0-9a-fA-F]{4}|\bat\s+\S+\s*\(|\n\s*at\s|^(TypeError|Error|HTTP\s*\d+)/i.test(raw)) {
    return fallback;
  }
  return raw;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function WorkEditorPage({ projectId, workId }: { projectId: string; workId: string }) {
  const { currentSpace } = useWorkspace();
  const workspaceId = currentSpace?.id;
  const [state, setState] = useState<PageState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState<Body>({});
  const [materials, setMaterials] = useState<Array<{ id: string; title: string }>>([]);
  const [baseline, setBaseline] = useState("");
  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [selectedRevision, setSelectedRevision] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState("");
  const [entryEnabled, setEntryEnabled] = useState(true);
  const [importing, setImporting] = useState(false);
  const [checkingCompliance, setCheckingCompliance] = useState(false);
  const [compliance, setCompliance] = useState<WorkComplianceDto | null>(null);
  const [complianceError, setComplianceError] = useState("");
  const [lastExportNotices, setLastExportNotices] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!workspaceId) return;
    let current = true;
    setState({ status: "loading" });
    void api
      .work(workId, workspaceId)
      .then(({ work }) => {
        if (!current) return;
        setState({ status: "ready", work });
        setTitle(work.title);
        setBody(work.draftBody ?? {});
        setBaseline(JSON.stringify({ title: work.title, body: work.draftBody ?? {} }));
        setSelectedRevision(work.revisions[0]?.id ?? "");
        setConflict(false);
        setCompliance(null);
        setLastExportNotices([]);
      })
      .catch((err) => {
        if (current) {
          setState({
            status: "error",
            message: err instanceof Error ? err.message : "作品读取失败。",
          });
        }
      });
    void api
      .project(projectId, workspaceId)
      .then(({ project }) => {
        if (!current) return;
        setMaterials((project.materials ?? []).map((m) => ({ id: m.id, title: m.title })));
      })
      .catch(() => {
        if (current) setMaterials([]);
      });
    void api
      .spaceEntry(workspaceId)
      .then((entry) => {
        if (current) setEntryEnabled(entry.enabled);
      })
      .catch(() => {
        if (current) setEntryEnabled(true);
      });
    return () => {
      current = false;
    };
  }, [workId, workspaceId, attempt, projectId]);

  const work = state.status === "ready" ? state.work : null;
  const dirty = useMemo(() => {
    if (!work) return false;
    return JSON.stringify({ title, body }) !== baseline;
  }, [work, title, body, baseline]);

  // 有未保存草稿时拦截刷新 / 关闭标签页；站内跳转不在此拦截范围内。
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const imageSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    // 拾起键与放下键必须分离：dnd-kit 默认 start 与 end 都包含 Space/Enter，
    // 一次按键会同时完成拾起与放下，随即被判为取消，键盘排序无法使用。
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: {
        start: [KeyboardCode.Enter],
        cancel: [KeyboardCode.Esc],
        end: [KeyboardCode.Space, KeyboardCode.Tab],
      },
    }),
  );

  function commitDraft(next: { title?: string; body?: Body }) {
    setBody(next.body ?? body);
    if (next.title !== undefined) setTitle(next.title);
  }

  async function saveDraft(after?: () => Promise<void>) {
    if (!work || !workspaceId) return null;
    setSaving(true);
    setError("");
    try {
      const { work: next } = await api.saveWorkDraft(work.id, {
        title: title.trim(),
        body,
        expectedRevision: work.draftRevision,
        workspace: workspaceId,
      });
      setState({ status: "ready", work: next });
      setTitle(next.title);
      setBody(next.draftBody ?? {});
      setBaseline(JSON.stringify({ title: next.title, body: next.draftBody ?? {} }));
      setSelectedRevision(next.revisions[0]?.id ?? "");
      setConflict(false);
      setLastSavedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
      if (after) await after();
      return next;
    } catch (err) {
      const message = err instanceof Error ? err.message : "保存失败，请重试。";
      setError(message);
      if (/草稿已被其他窗口修改|修订/.test(message)) setConflict(true);
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    const next = await saveDraft();
    if (next) toast.success("草稿已保存");
  }

  async function importJsonDraft() {
    if (!work || !workspaceId) return;
    if (!importText.trim()) {
      setImportError("请粘贴或选择本版 JSON 数据。");
      return;
    }
    setImporting(true);
    setImportError("");
    try {
      const { work: next } = await api.importWorkJson(work.id, {
        json: importText,
        expectedRevision: work.draftRevision,
        workspace: workspaceId,
      });
      setState({ status: "ready", work: next });
      setTitle(next.title);
      setBody(next.draftBody ?? {});
      setBaseline(JSON.stringify({ title: next.title, body: next.draftBody ?? {} }));
      setSelectedRevision(next.revisions[0]?.id ?? "");
      setConflict(false);
      setImportText("");
      setImportOpen(false);
      toast.success("已按本版 schema 导入草稿，原顺序与引用已保留");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "导入失败，原稿未被改动。");
    } finally {
      setImporting(false);
    }
  }

  async function runComplianceCheck() {
    if (!work || !workspaceId || checkingCompliance) return;
    setCheckingCompliance(true);
    setComplianceError("");
    try {
      const res = await api.checkWorkCompliance(work.id, {
        title,
        body,
        workspace: workspaceId,
      });
      setCompliance(res.compliance);
    } catch (err) {
      // toast 会自动消失，失败必须常驻在合规结果区。
      setComplianceError(formatUserError(err, "合规自检失败，请重试"));
    } finally {
      setCheckingCompliance(false);
    }
  }

  async function finalize() {
    if (!work || !workspaceId) return;
    setFinalizing(true);
    setError("");
    try {
      let current = work;
      if (dirty) {
        const saved = await saveDraft();
        if (!saved) return;
        current = saved;
      }
      const { result } = await api.finalizeWork(current.id, {
        expectedRevision: current.draftRevision,
        workspace: workspaceId,
      });
      const { work: refreshed } = await api.work(current.id, workspaceId);
      setState({ status: "ready", work: refreshed });
      setTitle(refreshed.title);
      setBody(refreshed.draftBody ?? {});
      setBaseline(JSON.stringify({ title: refreshed.title, body: refreshed.draftBody ?? {} }));
      setSelectedRevision(result.revisionId);
      toast.success(`已定稿为 v${result.revisionNo}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "定稿失败，请重试。");
    } finally {
      setFinalizing(false);
    }
  }

  async function exportPackage() {
    if (!work || !workspaceId || !selectedRevision) return;
    setExporting(true);
    setError("");
    try {
      const isProduction = PRODUCTION_FORMS.has(work.form);
      const result = await api.exportWork(work.id, {
        revisionId: selectedRevision,
        purpose: isProduction ? "production" : "general",
        workspace: workspaceId,
      });
      const { work: refreshed } = await api.work(work.id, workspaceId);
      setState({ status: "ready", work: refreshed });
      const notices = [...new Set([...(result.staleMaterials ?? []), ...(result.pending ?? [])])];
      setLastExportNotices(notices);
      if (notices.length > 0) {
        // 交付包已生成，但有缺图 / 无口播 / 素材已移除等事项需在交给拍摄或录音前处理
        toast.warning(
          result.reused ? "已复用既有交付包，但有事项需交付前核对" : "已导出，但有事项需交付前核对",
          {
            description:
              notices.slice(0, 3).join("；") +
              (notices.length > 3 ? `；等 ${notices.length} 项` : ""),
          },
        );
      } else {
        toast.success(result.reused ? "已有相同版本的交付包，已复用" : `已导出 ${result.fileName}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出失败，请重试。");
    } finally {
      setExporting(false);
    }
  }

  async function uploadImage(file: File) {
    if (!work || !workspaceId) return;
    setUploading(true);
    setError("");
    try {
      const { asset } = await api.uploadProjectAsset(projectId, file, workspaceId);
      const items = asArray<ImageItem>(body.items);
      commitDraft({
        body: {
          ...body,
          items: [...items, { id: newItemId(), imageRef: asset.ref, caption: "" }],
        },
      });
      toast.success("图片已加入当前图文");
    } catch (err) {
      setError(err instanceof Error ? err.message : "图片上传失败，请重试。");
    } finally {
      setUploading(false);
    }
  }

  function move<T>(list: T[], from: number, to: number) {
    if (to < 0 || to >= list.length) return list;
    const next = list.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item as T);
    return next;
  }

  if (state.status === "loading") {
    return (
      <PageScroll className="px-4 py-4 sm:px-6 sm:py-6">
        <p role="status" className="text-sm text-muted-foreground">
          正在读取作品…
        </p>
      </PageScroll>
    );
  }

  if (state.status === "error") {
    return (
      <PageScroll className="px-4 py-4 sm:px-6 sm:py-6">
        <Card className="space-y-3 rounded-lg p-4">
          <p role="alert" className="text-sm font-medium">
            作品读取失败。
          </p>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{state.message}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              重试读取
            </Button>
            <Link
              to="/projects/$projectId"
              params={{ projectId }}
              className="self-center text-sm text-primary underline underline-offset-4"
            >
              返回项目
            </Link>
          </div>
        </Card>
      </PageScroll>
    );
  }

  const current = state.work;
  const formLabel = FORM_LABELS[current.form] ?? current.form;
  const isProduction = PRODUCTION_FORMS.has(current.form);
  const locked = saving || finalizing;
  // 回退态为只读保全：编辑区整体不可写，与服务端 assertProjectsEntryEnabled 保持一致（A12）
  const readOnly = locked || !entryEnabled;

  const imageItems = asArray<ImageItem>(body.items);
  const imageSortIds = (() => {
    const seen = new Set<string>();
    return imageItems.map((item, idx) => {
      let id = imageItemSortId(item, idx);
      while (seen.has(id)) id = `${id}__${idx}`;
      seen.add(id);
      return id;
    });
  })();
  function handleImageDragEnd(event: DragEndEvent) {
    if (readOnly) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = imageSortIds.indexOf(String(active.id));
    const newIndex = imageSortIds.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    setBody({ ...body, items: arrayMove(imageItems, oldIndex, newIndex) });
  }
  const shots = asArray<Shot>(body.shots);
  const segments = asArray<Segment>(body.segments);

  return (
    <PageScroll className="px-4 py-4 sm:px-6 sm:py-6">
      <PageHeader
        title={current.title || "未命名作品"}
        sub={`${formLabel} · 修订 ${current.draftRevision} · ${
          current.status === "finalized" ? `已定稿 v${current.latestRevisionNo}` : "草稿阶段"
        }${lastSavedAt ? ` · ${lastSavedAt} 已保存` : ""}`}
        right={
          <Link
            to="/projects/$projectId"
            params={{ projectId }}
            className="inline-flex items-center gap-1 text-sm text-primary underline underline-offset-4"
          >
            <ArrowLeft className="size-4" aria-hidden />
            返回项目
          </Link>
        }
      />

      {current.form === "image_text" && (
        <PluginRunPanel
          workId={current.id}
          projectId={projectId}
          workspaceId={workspaceId}
          draftRevision={current.draftRevision}
          materials={materials}
          disabled={!entryEnabled}
          disabledReason="当前空间已暂停新创作入口，插件调度已暂停；可在工作空间设置中恢复。"
          onAdopted={(nextWorkId) => {
            if (nextWorkId !== current.id) {
              window.location.href = `/projects/${projectId}/works/${nextWorkId}`;
              return;
            }
            setAttempt((n) => n + 1);
          }}
        />
      )}

      {!entryEnabled && (
        <p className="mb-4 rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
          当前空间已暂停新创作入口；本作品为只读保全，可查看与下载已交付内容，暂不可编辑、定稿或调度插件。可在工作空间设置中恢复。
        </p>
      )}

      <div className="mb-4 space-y-3 rounded-lg border border-border bg-card p-4">
        <div>
          <label htmlFor="work-title" className="block text-sm font-medium">
            作品标题
          </label>
          <Input
            id="work-title"
            className="mt-2 max-w-xl"
            value={title}
            disabled={readOnly}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        {current.form === "shortform" && (
          <div>
            <label htmlFor="work-body" className="block text-sm font-medium">
              正文
            </label>
            <textarea
              id="work-body"
              className="mt-2 min-h-80 w-full rounded-md border border-border bg-card px-3 py-2 font-mono text-sm leading-6 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
              value={String(body.text ?? "")}
              disabled={readOnly}
              placeholder="写一段可以直接发布的短正文…"
              onChange={(e) => setBody({ ...body, schemaVersion: 1, text: e.target.value })}
            />
          </div>
        )}

        {current.form === "longform" && (
          <div>
            <label htmlFor="work-body" className="block text-sm font-medium">
              正文（Markdown，支持分节标题）
            </label>
            <textarea
              id="work-body"
              className="mt-2 min-h-80 w-full rounded-md border border-border bg-card px-3 py-2 font-mono text-sm leading-6 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
              value={String(body.markdown ?? "")}
              disabled={readOnly}
              placeholder={"## 小标题\n\n正文段落…"}
              onChange={(e) => setBody({ ...body, schemaVersion: 1, markdown: e.target.value })}
            />
          </div>
        )}

        {current.form === "image_text" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">图片与配文（顺序即发布顺序）</p>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  id="work-image-input"
                  aria-label="选择要添加的图片（jpg、png 或 webp）"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void uploadImage(file);
                  }}
                />
                <Button
                  id="work-image-upload"
                  variant="outline"
                  type="button"
                  disabled={readOnly || uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploading ? (
                    <Loader2 className="mr-1 size-4 animate-spin" aria-hidden />
                  ) : (
                    <ImagePlus className="mr-1 size-4" aria-hidden />
                  )}
                  {uploading ? "上传中…" : "添加图片"}
                </Button>
              </div>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              支持 jpg / png / webp，单张不超过 10MB。图片会按条目顺带进导出包；未采用的图片不会被写入。
            </p>
            {imageItems.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                还没有图片。点「添加图片」开始编排；也可以只写配文后定稿。
              </p>
            ) : (
              <DndContext
                sensors={imageSensors}
                collisionDetection={closestCenter}
                onDragEnd={handleImageDragEnd}
                accessibility={{
                  screenReaderInstructions: {
                    draggable:
                      "按回车拾起当前图片；拾起后用上下方向键调整顺序；按空格放下，按 Esc 取消。" +
                      "若拖拽被中断，也可直接使用每行的「上移」「下移」按钮调整顺序（与拖拽等价）。",
                  },
                  announcements: {
                    onDragStart({ active }) {
                      return `已拾起第 ${imageSortIds.indexOf(String(active.id)) + 1} 页图片。`;
                    },
                    onDragOver({ active, over }) {
                      if (!over) return `第 ${imageSortIds.indexOf(String(active.id)) + 1} 页图片仍在原位。`;
                      return `第 ${imageSortIds.indexOf(String(active.id)) + 1} 页图片移动到第 ${
                        imageSortIds.indexOf(String(over.id)) + 1
                      } 页的位置。`;
                    },
                    onDragEnd({ active, over }) {
                      if (!over) return "拖拽已取消，顺序未改变。";
                      return `顺序已更新：第 ${imageSortIds.indexOf(String(active.id)) + 1} 页图片现在是第 ${
                        imageSortIds.indexOf(String(over.id)) + 1
                      } 页。`;
                    },
                    onDragCancel() {
                      return "拖拽已取消，顺序未改变。";
                    },
                  },
                }}
              >
                <SortableContext items={imageSortIds} strategy={verticalListSortingStrategy}>
                  <ol className="space-y-2">
                    {imageItems.map((item, i) => {
                      const sortId = imageSortIds[i]!;
                      return (
                        <SortableImageRow
                          key={sortId}
                          sortId={sortId}
                          item={item}
                          index={i}
                          total={imageItems.length}
                          projectId={projectId}
                          workspaceId={workspaceId}
                          locked={readOnly}
                          onMoveUp={() => setBody({ ...body, items: move(imageItems, i, i - 1) })}
                          onMoveDown={() => setBody({ ...body, items: move(imageItems, i, i + 1) })}
                          onDelete={() =>
                            setBody({ ...body, items: imageItems.filter((_, idx) => idx !== i) })
                          }
                          onCaptionChange={(caption) =>
                            setBody({
                              ...body,
                              items: imageItems.map((it, idx) =>
                                idx === i ? { ...it, caption } : it,
                              ),
                            })
                          }
                        />
                      );
                    })}
                  </ol>
                </SortableContext>
              </DndContext>
            )}
            <div>
              <label htmlFor="work-copy" className="block text-sm font-medium">
                整组配文（可选，放在图片说明之外）
              </label>
              <textarea
                id="work-copy"
                className="mt-2 min-h-24 w-full rounded-md border border-border bg-card px-3 py-2 text-sm leading-6 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
                value={String(body.copy ?? "")}
                disabled={readOnly}
                placeholder="整组图文的开场白或正文…"
                onChange={(e) => setBody({ ...body, copy: e.target.value })}
              />
            </div>
          </div>
        )}

        {current.form === "video" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">镜头表（顺序即拍摄顺序）</p>
              <Button
                variant="outline"
                type="button"
                disabled={readOnly}
                onClick={() =>
                  setBody({
                    ...body,
                    shots: [
                      ...shots,
                      { index: shots.length, visual: "", narration: "", materialRef: "", todo: "" },
                    ],
                  })
                }
              >
                添加镜头
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              画面说明必填；没有口播请填「无口播」。素材与待补写清楚，拍摄者据此开工。
            </p>
            {shots.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                还没有镜头。点「添加镜头」开始写脚本。
              </p>
            ) : (
              <ol className="space-y-2">
                {shots.map((shot, i) => (
                  <li key={`shot-${i}`} className="space-y-2 rounded-md border border-border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">镜头 {i + 1}</span>
                      <div className="flex gap-1">
                        <Button
                          variant="outline"
                          type="button"
                          className="h-7 px-1"
                          aria-label={`镜头 ${i + 1} 上移`}
                          disabled={readOnly || i === 0}
                          onClick={() => setBody({ ...body, shots: move(shots, i, i - 1) })}
                        >
                          <ArrowUp className="size-3" aria-hidden />
                        </Button>
                        <Button
                          variant="outline"
                          type="button"
                          className="h-7 px-1"
                          aria-label={`镜头 ${i + 1} 下移`}
                          disabled={readOnly || i === shots.length - 1}
                          onClick={() => setBody({ ...body, shots: move(shots, i, i + 1) })}
                        >
                          <ArrowDown className="size-3" aria-hidden />
                        </Button>
                        <Button
                          variant="outline"
                          type="button"
                          className="h-7 px-1"
                          aria-label={`删除镜头 ${i + 1}`}
                          disabled={readOnly}
                          onClick={() => setBody({ ...body, shots: shots.filter((_, idx) => idx !== i) })}
                        >
                          <Trash2 className="size-3" aria-hidden />
                        </Button>
                      </div>
                    </div>
                    <div>
                      <label htmlFor={`shot-visual-${i}`} className="block text-xs text-muted-foreground">
                        画面说明
                      </label>
                      <Input
                        id={`shot-visual-${i}`}
                        className="mt-1"
                        value={shot.visual ?? ""}
                        disabled={readOnly}
                        placeholder="镜头里看到什么：货架、包装对比…"
                        onChange={(e) =>
                          setBody({
                            ...body,
                            shots: shots.map((s, idx) => (idx === i ? { ...s, visual: e.target.value } : s)),
                          })
                        }
                      />
                    </div>
                    <div>
                      <label htmlFor={`shot-narration-${i}`} className="block text-xs text-muted-foreground">
                        口播（没有就写「无口播」）
                      </label>
                      <textarea
                        id={`shot-narration-${i}`}
                        className="mt-1 min-h-16 w-full rounded-md border border-border bg-card px-2 py-1.5 text-sm leading-6 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
                        value={shot.narration ?? ""}
                        disabled={readOnly}
                        onChange={(e) =>
                          setBody({
                            ...body,
                            shots: shots.map((s, idx) => (idx === i ? { ...s, narration: e.target.value } : s)),
                          })
                        }
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`shot-material-${i}`} className="block text-xs text-muted-foreground">
                          素材引用（可选）
                        </label>
                        <Input
                          id={`shot-material-${i}`}
                          className="mt-1"
                          value={shot.materialRef ?? ""}
                          disabled={readOnly}
                          placeholder="项目选材里的 A / B"
                          onChange={(e) =>
                            setBody({
                              ...body,
                              shots: shots.map((s, idx) =>
                                idx === i ? { ...s, materialRef: e.target.value } : s,
                              ),
                            })
                          }
                        />
                      </div>
                      <div>
                        <label htmlFor={`shot-todo-${i}`} className="block text-xs text-muted-foreground">
                          待补拍 / 待确认（可选）
                        </label>
                        <Input
                          id={`shot-todo-${i}`}
                          className="mt-1"
                          value={shot.todo ?? ""}
                          disabled={readOnly}
                          placeholder="例如：缺货架远景，需补拍"
                          onChange={(e) =>
                            setBody({
                              ...body,
                              shots: shots.map((s, idx) => (idx === i ? { ...s, todo: e.target.value } : s)),
                            })
                          }
                        />
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {current.form === "podcast" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">分段台本（顺序即录制顺序）</p>
              <Button
                variant="outline"
                type="button"
                disabled={readOnly}
                onClick={() =>
                  setBody({
                    ...body,
                    segments: [
                      ...segments,
                      { index: segments.length, speaker: "讲述者", text: "", note: "" },
                    ],
                  })
                }
              >
                添加段落
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              单人播客说话人默认「讲述者」；多人可改为主持 / 嘉宾。
            </p>
            {segments.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                还没有段落。点「添加段落」开始写台本。
              </p>
            ) : (
              <ol className="space-y-2">
                {segments.map((seg, i) => (
                  <li key={`seg-${i}`} className="space-y-2 rounded-md border border-border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">第 {i + 1} 段</span>
                      <div className="flex gap-1">
                        <Button
                          variant="outline"
                          type="button"
                          className="h-7 px-1"
                          aria-label={`第 ${i + 1} 段上移`}
                          disabled={readOnly || i === 0}
                          onClick={() => setBody({ ...body, segments: move(segments, i, i - 1) })}
                        >
                          <ArrowUp className="size-3" aria-hidden />
                        </Button>
                        <Button
                          variant="outline"
                          type="button"
                          className="h-7 px-1"
                          aria-label={`第 ${i + 1} 段下移`}
                          disabled={readOnly || i === segments.length - 1}
                          onClick={() => setBody({ ...body, segments: move(segments, i, i + 1) })}
                        >
                          <ArrowDown className="size-3" aria-hidden />
                        </Button>
                        <Button
                          variant="outline"
                          type="button"
                          className="h-7 px-1"
                          aria-label={`删除第 ${i + 1} 段`}
                          disabled={readOnly}
                          onClick={() =>
                            setBody({ ...body, segments: segments.filter((_, idx) => idx !== i) })
                          }
                        >
                          <Trash2 className="size-3" aria-hidden />
                        </Button>
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-[160px_1fr]">
                      <div>
                        <label htmlFor={`seg-speaker-${i}`} className="block text-xs text-muted-foreground">
                          说话人
                        </label>
                        <Input
                          id={`seg-speaker-${i}`}
                          className="mt-1"
                          value={seg.speaker ?? ""}
                          disabled={readOnly}
                          onChange={(e) =>
                            setBody({
                              ...body,
                              segments: segments.map((s, idx) =>
                                idx === i ? { ...s, speaker: e.target.value } : s,
                              ),
                            })
                          }
                        />
                      </div>
                      <div>
                        <label htmlFor={`seg-note-${i}`} className="block text-xs text-muted-foreground">
                          录音备注（可选）
                        </label>
                        <Input
                          id={`seg-note-${i}`}
                          className="mt-1"
                          value={seg.note ?? ""}
                          disabled={readOnly}
                          placeholder="例如：此处停顿两秒"
                          onChange={(e) =>
                            setBody({
                              ...body,
                              segments: segments.map((s, idx) =>
                                idx === i ? { ...s, note: e.target.value } : s,
                              ),
                            })
                          }
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor={`seg-text-${i}`} className="block text-xs text-muted-foreground">
                        台本文本
                      </label>
                      <textarea
                        id={`seg-text-${i}`}
                        className="mt-1 min-h-20 w-full rounded-md border border-border bg-card px-2 py-1.5 text-sm leading-6 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
                        value={seg.text ?? ""}
                        disabled={readOnly}
                        onChange={(e) =>
                          setBody({
                            ...body,
                            segments: segments.map((s, idx) =>
                              idx === i ? { ...s, text: e.target.value } : s,
                            ),
                          })
                        }
                      />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-md border border-danger/40 bg-danger/5 p-3">
            <p className="text-sm text-danger [overflow-wrap:anywhere]">{error}</p>
            {conflict && (
              <Button className="mt-2" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
                放弃本地修改并重新读取
              </Button>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            id="work-save"
            variant="outline"
            type="button"
            disabled={readOnly || !dirty}
            onClick={() => void save()}
          >
            {saving ? "保存中…" : dirty ? "保存草稿" : "草稿已保存"}
          </Button>
          <Button id="work-finalize" variant="primary" type="button" disabled={readOnly} onClick={() => void finalize()}>
            <FileCheck2 className="mr-1 size-4" aria-hidden />
            {finalizing ? "定稿中…" : "定稿"}
          </Button>
          <Button
            id="work-compliance-check"
            variant="outline"
            type="button"
            disabled={checkingCompliance}
            onClick={() => void runComplianceCheck()}
          >
            {checkingCompliance ? "自检中…" : "禁词与合规自检"}
          </Button>
          <Button
            id="work-import-json-toggle"
            variant="outline"
            type="button"
            disabled={readOnly || importing}
            onClick={() => {
              setImportOpen((v) => !v);
              setImportError("");
            }}
          >
            {importOpen ? "收起 JSON 导入" : "导入 JSON（schemaVersion 1）"}
          </Button>
        </div>

        {complianceError && (
          <div
            id="work-compliance-error"
            role="alert"
            className="rounded-md border border-danger/40 bg-danger/5 p-3 text-xs leading-5 text-danger [overflow-wrap:anywhere]"
          >
            <p className="font-medium">合规自检未完成，请重试。</p>
            <p>{complianceError}</p>
          </div>
        )}

        {compliance && (
          <div
            id="work-compliance-result"
            role={compliance.errors.length > 0 ? "alert" : "status"}
            className={
              compliance.errors.length > 0
                ? "rounded-md border border-danger/40 bg-danger/5 p-3 text-xs leading-5 text-danger"
                : compliance.warnings.length > 0
                  ? "rounded-md border border-attention/40 bg-attention-subtle p-3 text-xs leading-5 text-attention-strong"
                  : "rounded-md border border-border bg-surface-muted/40 p-3 text-xs leading-5 text-muted-foreground"
            }
          >
            <p className="font-medium">
              {compliance.errors.length > 0
                ? `检出 ${compliance.errors.length} 项高危导流或禁词`
                : compliance.warnings.length > 0
                  ? `未见硬禁词，有 ${compliance.warnings.length} 项敏感词/表达提示`
                  : "未检出高危禁词、导流话术或敏感词。"}
            </p>
            {(compliance.errors.length > 0 || compliance.warnings.length > 0) && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {compliance.errors.map((e) => (
                  <li key={e}>[高危] {e}</li>
                ))}
                {compliance.warnings.map((w) => (
                  <li key={w}>[提示] {w}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {importOpen && (
          <div className="space-y-2 rounded-md border border-border bg-surface-muted/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="work-json-import" className="text-xs font-medium text-muted-foreground">
                导入当前形式的结构化 JSON（必须包含 schemaVersion: 1；校验失败不改原稿）
              </label>
              <div>
                <input
                  ref={jsonFileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="sr-only"
                  aria-label="选择要导入的结构化 JSON 文件"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    void file.text().then((txt) => {
                      setImportText(txt);
                      setImportError("");
                    });
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={importing}
                  onClick={() => jsonFileInputRef.current?.click()}
                >
                  选择 .json 文件
                </Button>
              </div>
            </div>
            <textarea
              id="work-json-import"
              className="min-h-28 w-full rounded-md border border-border bg-card px-2 py-1.5 font-mono text-xs leading-5 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
              value={importText}
              disabled={importing}
              placeholder='{"schemaVersion": 1, ...}'
              onChange={(e) => {
                setImportText(e.target.value);
                setImportError("");
              }}
            />
            {importError && (
              <p role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">
                {importError}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                id="work-import-json-submit"
                variant="primary"
                size="sm"
                type="button"
                disabled={importing}
                onClick={() => void importJsonDraft()}
              >
                {importing ? "导入中…" : "确认导入到草稿"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={importing}
                onClick={() => {
                  setImportOpen(false);
                  setImportError("");
                }}
              >
                取消
              </Button>
            </div>
          </div>
        )}
        <p className="text-xs leading-5 text-muted-foreground">
          保存只更新草稿，不产生版本；定稿会检查必填内容并冻结一个不可变版本。导出只接受已定稿版本。
        </p>
      </div>

      <section aria-labelledby="revisions-heading" className="rounded-lg border border-border bg-card p-4">
        <h2 id="revisions-heading" className="text-sm font-semibold">
          版本与交付
        </h2>
        {revisionOptionsEmpty(current.revisions) ? (
          <p className="mt-2 text-sm text-muted-foreground">还没有定稿版本。完成内容后点「定稿」。</p>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="revision-select" className="block text-sm font-medium">
                  导出哪个版本
                </label>
                <Select
                  id="revision-select"
                  className="mt-2"
                  value={selectedRevision}
                  disabled={exporting}
                  onChange={(e) => setSelectedRevision(e.target.value)}
                >
                  {current.revisions.map((rev) => (
                    <option key={rev.id} value={rev.id}>
                      v{rev.revisionNo} · {formatWhen(rev.createdAt)}
                    </option>
                  ))}
                </Select>
              </div>
              <Button
                id="work-export"
                variant="primary"
                type="button"
                disabled={exporting || !selectedRevision}
                onClick={() => void exportPackage()}
              >
                <Download className="mr-1 size-4" aria-hidden />
                {exporting ? "导出中…" : isProduction ? "导出制作包" : "导出通用作品包"}
              </Button>
            </div>
            {isProduction && (
              <p className="rounded-md border border-warning/40 bg-warning/5 p-2 text-xs leading-5 text-warning">
                制作包只含脚本、镜头/台本与素材清单，<strong>不含成片或成音，不能直接标记为可发布</strong>。
              </p>
            )}
            {lastExportNotices.length > 0 && (
              <div
                id="work-export-notices"
                role="status"
                className="rounded-md border border-attention/40 bg-attention-subtle p-2.5 text-xs leading-5 text-attention-strong"
              >
                <p className="font-medium">交付前需核对以下事项（{lastExportNotices.length}）：</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {lastExportNotices.map((notice) => (
                    <li key={notice} className="[overflow-wrap:anywhere]">
                      {notice}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ul className="divide-y divide-border border-t border-border">
              {current.revisions.map((rev) => (
                <li key={rev.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="text-sm">
                    v{rev.revisionNo} · {rev.title || "未命名"} · {formatWhen(rev.createdAt)}
                  </span>
                  <span className="text-xs text-muted-foreground">摘要 {rev.contentHash.slice(0, 10)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {current.packages.length > 0 && (
          <>
            <h3 className="mt-4 text-sm font-medium">已导出的包</h3>
            <ul className="mt-2 divide-y divide-border">
              {current.packages.map((pkg) => (
                <li key={pkg.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge tone={pkg.status === "success" ? "success" : "acct"}>
                      {pkg.status === "success" ? "可下载" : pkg.status}
                    </Badge>
                    <Badge tone="muted">{pkg.purpose === "production" ? "制作包" : "作品包"}</Badge>
                    <span className="text-sm [overflow-wrap:anywhere]">{pkg.fileName}</span>
                  </span>
                  {pkg.status === "success" && (
                    <a
                      href={api.workPackageDownloadUrl(current.id, pkg.id, workspaceId)}
                      className="text-sm text-primary underline underline-offset-4"
                    >
                      下载 ZIP
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <AdaptationPanel
        workId={current.id}
        workspaceId={workspaceId}
        revisions={current.revisions}
        disabled={!entryEnabled}
      />
    </PageScroll>
  );
}

function revisionOptionsEmpty(revisions: unknown[]) {
  return revisions.length === 0;
}
