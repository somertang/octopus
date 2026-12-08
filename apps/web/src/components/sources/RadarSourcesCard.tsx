import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  LoaderCircle,
  Lock,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Badge, Button, Card, Input } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CompactSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { api, type RadarSource } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { AccountKey } from "@ws/shared";

/** 采集方式标签 */
export const SOURCE_METHOD: Record<string, string> = {
  weibo: "公开接口",
  zhihu: "公开接口",
  baidu: "公开接口",
  douyin: "公开接口",
  toutiao: "公开接口",
  bilibili: "公开接口",
  tieba: "公开接口",
  v2ex: "公开接口",
  juejin: "公开接口",
  hackernews: "公开接口",
  github: "公开接口",
  smzdm: "公开页面",
  thepaper: "公开接口",
  rss: "RSS 订阅",
  tophub: "Tophub 榜单",
  twitter: "Apify 托管 (Twitter)",
  reddit: "Apify 托管 (Reddit)",
};

const SOURCE_STATUS: Record<string, string> = {
  success: "正常",
  empty: "无内容",
  failure: "抓取失败",
  never: "未运行",
};

const KIND_ITEMS: Array<{ value: RadarSource["kind"]; label: string }> = [
  { value: "rss", label: "RSS 订阅源 (主力推荐)" },
  { value: "tophub", label: "Tophub 榜单节点" },
  { value: "twitter", label: "Twitter / X (Apify)" },
  { value: "reddit", label: "Reddit 社区 (Apify)" },
  { value: "weibo", label: "微博热搜" },
  { value: "zhihu", label: "知乎热榜" },
  { value: "baidu", label: "百度热搜" },
  { value: "douyin", label: "抖音热榜" },
  { value: "toutiao", label: "今日头条" },
  { value: "tieba", label: "百度贴吧" },
  { value: "bilibili", label: "B站热搜" },
  { value: "v2ex", label: "V2EX 热门" },
];

type SourceFilter = "all" | "builtin" | "custom" | "enabled" | "disabled" | "error";

function needsUrl(kind: RadarSource["kind"]) {
  return kind === "rss" || kind === "tophub" || kind === "twitter" || kind === "reddit";
}

function urlFieldLabel(kind: RadarSource["kind"]) {
  if (kind === "rss") return "RSS 订阅地址 (RSS link)";
  if (kind === "tophub") return "Tophub 链接或节点 ID (link)";
  if (kind === "twitter") return "监控博主用户名或关键词";
  return "目标 Subreddit 社区名";
}

function urlPlaceholder(kind: RadarSource["kind"]) {
  if (kind === "rss") return "https://36kr.com/feed";
  if (kind === "tophub") return "https://tophub.today/n/KqndgxeLl9";
  if (kind === "twitter") return "paulg,levelsio 或 search:AI";
  return "solopreneur,ExperiencedDevs";
}

/** 前端表单 link / rss link 格式校验，和服务端保持一致 */
function validateSourceUrlClient(kind: RadarSource["kind"], raw: string): string | null {
  if (!needsUrl(kind)) return null;
  const trimmed = raw.trim();
  if (!trimmed) {
    if (kind === "rss") return "请输入合法的 RSS 链接（需以 http:// 或 https:// 开头）";
    if (kind === "tophub") return "请填写 Tophub 链接或节点 ID";
    if (kind === "twitter") return "请填写监控博主用户名或关键词";
    return "请填写目标 Subreddit 社区名";
  }
  if (kind === "rss") {
    try {
      const u = new URL(trimmed);
      if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) {
        return "请输入合法的 RSS 链接（需以 http:// 或 https:// 开头）";
      }
    } catch {
      return "请输入合法的 RSS 链接（需以 http:// 或 https:// 开头）";
    }
  } else if (kind === "tophub") {
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const u = new URL(trimmed);
        if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) {
          return "请输入合法的 Tophub 链接或纯节点 ID";
        }
      } catch {
        return "请输入合法的 Tophub 链接或纯节点 ID";
      }
    } else if (!/^[\w-]+$/.test(trimmed)) {
      return "Tophub 节点 ID 仅支持字母、数字、下划线与短横线，或填写完整 http(s):// 链接";
    }
  } else if (/[\r\n]/.test(trimmed)) {
    return "采集配置不能包含换行符";
  }
  return null;
}

export function RadarSourcesCard({
  account,
  sources,
  loading = false,
  error = null,
  onSourcesChange,
  onReload,
}: {
  account: AccountKey;
  sources: RadarSource[];
  /** 首屏或重新拉取中：此时不渲染数量与空态，改用骨架，避免误报「共 0 个」 */
  loading?: boolean;
  /** 读取失败的原文：与「确实没有采集源」区分，给出重试入口 */
  error?: string | null;
  onSourcesChange: (next: RadarSource[]) => void;
  onReload: () => Promise<void>;
}) {
  // 筛选与排序反馈态
  const [filter, setFilter] = useState<SourceFilter>("all");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [orderState, setOrderState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const orderSavedTimerRef = useRef<number | null>(null);

  // 启停锁 & 抓取锁
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [runningSourceId, setRunningSourceId] = useState<string | null>(null);

  // 新增表单状态
  const [addOpen, setAddOpen] = useState(false);
  const [newKind, setNewKind] = useState<RadarSource["kind"]>("rss");
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newLimit, setNewLimit] = useState(20);
  const [addingSource, setAddingSource] = useState(false);
  const [testingNewSource, setTestingNewSource] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // 编辑弹窗状态
  const [editingSource, setEditingSource] = useState<RadarSource | null>(null);
  const [editName, setEditName] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editUrlError, setEditUrlError] = useState<string | null>(null);
  const [editLimit, setEditLimit] = useState(20);
  const [editEnabled, setEditEnabled] = useState(true);
  const [savingEdit, setSavingEdit] = useState(false);
  const [testingEditSource, setTestingEditSource] = useState(false);
  const [editTestResult, setEditTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // 删除确认弹窗
  const [deletingSource, setDeletingSource] = useState<RadarSource | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  useEffect(() => {
    return () => {
      if (orderSavedTimerRef.current) window.clearTimeout(orderSavedTimerRef.current);
    };
  }, []);

  const counts = useMemo(() => {
    let builtin = 0;
    let custom = 0;
    let enabled = 0;
    let disabled = 0;
    let error = 0;
    for (const s of sources) {
      if (s.isBuiltin) builtin += 1;
      else custom += 1;
      if (s.enabled) enabled += 1;
      else disabled += 1;
      if (s.lastStatus === "failure") error += 1;
    }
    return { total: sources.length, builtin, custom, enabled, disabled, error };
  }, [sources]);

  const filteredSources = useMemo(() => {
    if (filter === "builtin") return sources.filter((s) => s.isBuiltin);
    if (filter === "custom") return sources.filter((s) => !s.isBuiltin);
    if (filter === "enabled") return sources.filter((s) => s.enabled);
    if (filter === "disabled") return sources.filter((s) => !s.enabled);
    if (filter === "error") return sources.filter((s) => s.lastStatus === "failure");
    return sources;
  }, [sources, filter]);

  const canSort = filter === "all" && sources.length > 1;

  // 传感器配置：鼠标 5px 门槛、触控 140ms 防误触、键盘 ↑↓ 排序
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 140, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const commitReorder = async (nextList: RadarSource[], prevList: RadarSource[]) => {
    if (orderSavedTimerRef.current) {
      window.clearTimeout(orderSavedTimerRef.current);
      orderSavedTimerRef.current = null;
    }
    // 立即乐观更新 UI 顺序与 sortOrder 序号
    const optimistic = nextList.map((item, idx) => ({ ...item, sortOrder: idx }));
    onSourcesChange(optimistic);
    setOrderState("saving");

    try {
      const res = await api.reorderRadarSources(optimistic.map((s) => s.id));
      onSourcesChange(res.sources);
      setOrderState("saved");
      orderSavedTimerRef.current = window.setTimeout(() => {
        setOrderState("idle");
      }, 2400);
    } catch (err) {
      onSourcesChange(prevList);
      setOrderState("error");
      toast.error(
        `排序保存失败，已恢复原顺序：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
  };

  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = sources.findIndex((s) => s.id === String(active.id));
    const to = sources.findIndex((s) => s.id === String(over.id));
    if (from < 0 || to < 0) return;
    const moved = arrayMove(sources, from, to);
    void commitReorder(moved, sources);
  };

  const moveByDelta = (sourceId: string, delta: -1 | 1) => {
    if (!canSort) return;
    const idx = sources.findIndex((s) => s.id === sourceId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= sources.length) return;
    const moved = arrayMove(sources, idx, target);
    void commitReorder(moved, sources);
  };

  const toggleSourceEnabled = async (s: RadarSource, nextEnabled: boolean) => {
    if (togglingId) return;
    const prev = sources;
    setTogglingId(s.id);
    // 乐观更新当前开关，立即给出状态反馈
    onSourcesChange(sources.map((x) => (x.id === s.id ? { ...x, enabled: nextEnabled } : x)));
    try {
      await api.saveRadarSource({
        id: s.id,
        kind: s.kind,
        name: s.name,
        // 内置源不传 url 变更；自定义源沿用原 url
        ...(s.isBuiltin ? {} : { url: s.url }),
        fetchLimit: s.fetchLimit,
        enabled: nextEnabled,
      });
      toast.success(
        nextEnabled
          ? `已启用「${s.name}」（将参与全量抓取）`
          : `已停用「${s.name}」（已跳过全量抓取）`,
      );
      await onReload();
    } catch (e) {
      onSourcesChange(prev);
      toast.error(`切换失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTogglingId(null);
    }
  };

  const runOneSource = async (s: RadarSource) => {
    setRunningSourceId(s.id);
    try {
      const r = await api.runRadar({
        account,
        onlySourceIds: [s.id],
        maxItemsPerSource: s.fetchLimit,
      });
      const rep = r.sources[0];
      if (rep?.status === "failure") toast.error(`${s.name} 失败：${rep.error ?? "未知原因"}`);
      else toast.success(`${s.name} 抓到 ${rep?.count ?? 0} 条`);
      await onReload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setRunningSourceId(null);
    }
  };

  const onTestNewSource = async () => {
    const needUrl = needsUrl(newKind);
    const urlErr = validateSourceUrlClient(newKind, newUrl);
    if (urlErr) {
      toast.error(urlErr);
      return;
    }
    setTestingNewSource(true);
    setTestResult(null);
    try {
      const res = await api.testRadarSource({
        kind: newKind,
        name: newName.trim() || "测试连接",
        url: needUrl ? newUrl.trim() : null,
        fetchLimit: Math.min(newLimit, 10),
      });
      if (res.ok) {
        setTestResult({ ok: true, msg: `连通成功！成功解析到 ${res.count} 条内容` });
        toast.success(`测试连通成功（获取到 ${res.count} 条）`);
      } else {
        setTestResult({ ok: false, msg: `连接失败：${res.error || res.status}` });
        toast.error(`测试失败：${res.error || res.status}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, msg: `请求异常：${msg}` });
      toast.error(msg);
    } finally {
      setTestingNewSource(false);
    }
  };

  const addSource = async () => {
    const needUrl = needsUrl(newKind);
    const name = newName.trim() || (needUrl ? "" : SOURCE_METHOD[newKind] ?? "");
    if (!name) {
      toast.error("请填写来源名称");
      return;
    }
    const urlErr = validateSourceUrlClient(newKind, newUrl);
    if (urlErr) {
      toast.error(urlErr);
      return;
    }
    setAddingSource(true);
    try {
      await api.saveRadarSource({
        kind: newKind,
        name,
        url: needUrl ? newUrl.trim() : null,
        fetchLimit: Math.max(1, Math.min(100, Number(newLimit) || 20)),
      });
      toast.success(`已添加自定义源「${name}」到末尾`);
      setNewName("");
      setNewUrl("");
      setTestResult(null);
      setAddOpen(false);
      await onReload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setAddingSource(false);
    }
  };

  const openEditSource = (s: RadarSource) => {
    setEditingSource(s);
    setEditName(s.name);
    setEditUrl(s.url ?? "");
    setEditUrlError(null);
    setEditLimit(s.fetchLimit);
    setEditEnabled(s.enabled);
    setEditTestResult(null);
  };

  const onTestEditSource = async () => {
    if (!editingSource || editingSource.isBuiltin) return;
    const needUrl = needsUrl(editingSource.kind);
    const urlErr = validateSourceUrlClient(editingSource.kind, editUrl);
    if (urlErr) {
      setEditUrlError(urlErr);
      toast.error(urlErr);
      return;
    }
    setEditUrlError(null);
    setTestingEditSource(true);
    setEditTestResult(null);
    try {
      const res = await api.testRadarSource({
        kind: editingSource.kind,
        name: editName.trim() || editingSource.name,
        url: needUrl ? editUrl.trim() : null,
        fetchLimit: Math.min(editLimit, 10),
      });
      if (res.ok) {
        setEditTestResult({ ok: true, msg: `连通成功！成功解析到 ${res.count} 条内容` });
        toast.success(`测试连通成功（获取到 ${res.count} 条）`);
      } else {
        setEditTestResult({ ok: false, msg: `连接失败：${res.error || res.status}` });
        toast.error(`测试失败：${res.error || res.status}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setEditTestResult({ ok: false, msg: `请求异常：${msg}` });
      toast.error(msg);
    } finally {
      setTestingEditSource(false);
    }
  };

  const saveEditSource = async () => {
    if (!editingSource) return;
    if (!editName.trim()) {
      toast.error("名称不能为空");
      return;
    }
    const isCustom = !editingSource.isBuiltin;
    if (isCustom) {
      const urlErr = validateSourceUrlClient(editingSource.kind, editUrl);
      if (urlErr) {
        setEditUrlError(urlErr);
        toast.error(urlErr);
        return;
      }
    }
    setEditUrlError(null);
    setSavingEdit(true);
    try {
      await api.saveRadarSource({
        id: editingSource.id,
        kind: editingSource.kind,
        name: editName.trim(),
        // 系统内置源禁止修改 link / rss link（不传递变更）
        ...(isCustom && needsUrl(editingSource.kind) ? { url: editUrl.trim() } : {}),
        fetchLimit: Math.max(1, Math.min(100, Number(editLimit) || 20)),
        enabled: editEnabled,
      });
      toast.success(`已更新「${editName.trim()}」配置`);
      setEditingSource(null);
      await onReload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingEdit(false);
    }
  };

  const confirmDelete = async () => {
    if (!deletingSource || deletingSource.isBuiltin) return;
    setDeletingBusy(true);
    try {
      await api.deleteRadarSource(deletingSource.id);
      toast.success(`已删除自定义源「${deletingSource.name}」`);
      setDeletingSource(null);
      await onReload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setDeletingBusy(false);
    }
  };

  const activeSource = useMemo(
    () => (activeId ? sources.find((s) => s.id === activeId) ?? null : null),
    [activeId, sources],
  );

  const filterOptions: Array<{ key: SourceFilter; label: string; count: number }> = [
    { key: "all", label: "全部", count: counts.total },
    { key: "builtin", label: "系统内置", count: counts.builtin },
    { key: "custom", label: "自定义", count: counts.custom },
    { key: "enabled", label: "已启用", count: counts.enabled },
    { key: "disabled", label: "已停用", count: counts.disabled },
    { key: "error", label: "抓取异常", count: counts.error },
  ];

  return (
    <Card className="space-y-0 p-0! overflow-hidden">
      {/* 顶部标题区与操作 */}
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">选题灵感与热点采集源</h2>
            {loading ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <LoaderCircle className="h-3 w-3 animate-spin" />
                正在读取采集源…
              </span>
            ) : error ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-danger">
                <AlertCircle className="h-3 w-3" />
                采集源读取失败
              </span>
            ) : (
              <span className="text-xs text-muted-foreground tabular-nums">
                共 {counts.total} 个 · 已启用 {counts.enabled} · 已停用 {counts.disabled}
              </span>
            )}
            {orderState === "saving" ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                <LoaderCircle className="h-3 w-3 animate-spin" />
                保存排序中…
              </span>
            ) : orderState === "saved" ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">
                <Check className="h-3 w-3" />
                排序已保存
              </span>
            ) : orderState === "error" ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-danger/15 px-2 py-0.5 text-[11px] font-medium text-danger">
                <AlertCircle className="h-3 w-3" />
                排序保存失败
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            支持自定义 RSS 订阅、Tophub 榜单与公开热榜直连。拖动左侧手柄调整顺序，顺序将持久保存并同步作为热点广场默认顺序。
          </p>
        </div>

        <Button
          size="sm"
          variant={addOpen ? "ghost" : "outline"}
          onClick={() => {
            setAddOpen((v) => !v);
            setTestResult(null);
          }}
        >
          {addOpen ? (
            <>
              <X className="h-3.5 w-3.5" />
              <span>收起</span>
            </>
          ) : (
            <>
              <Plus className="h-3.5 w-3.5" />
              <span>新增订阅源</span>
            </>
          )}
        </Button>
      </div>

      {/* 快捷筛选条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/70 bg-bg/40 px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {filterOptions.map((opt) => {
            const active = filter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setFilter(opt.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition cursor-pointer",
                  active
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "bg-card text-muted-foreground border border-border/80 hover:text-fg hover:bg-bg",
                )}
              >
                <span>{opt.label}</span>
                <span
                  className={cn(
                    "tabular-nums text-[11px]",
                    active ? "text-primary-foreground/80" : "text-muted-foreground",
                  )}
                >
                  {loading || error ? "—" : opt.count}
                </span>
              </button>
            );
          })}
        </div>

        {!canSort && sources.length > 1 ? (
          <span className="text-[11px] text-muted-foreground">
            当前处于筛选视图，切换回「全部」可拖拽调整排序
          </span>
        ) : null}
      </div>

      {/* 新增订阅源展开表单 */}
      {addOpen ? (
        <div className="space-y-3 border-b border-border bg-bg/60 px-4 py-3.5">
          <div className="text-xs font-semibold text-fg">配置新订阅源</div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12 md:items-end">
            <div className="md:col-span-3">
              <label className="text-xs text-muted-foreground block mb-1">
                来源类型 <span className="text-danger">*</span>
              </label>
              <CompactSelect
                ariaLabel="来源类型"
                size="full"
                className="mt-0 h-9 rounded-md bg-card text-sm"
                value={newKind}
                onValueChange={(v) => {
                  setNewKind(v as RadarSource["kind"]);
                  setTestResult(null);
                }}
                items={KIND_ITEMS}
              />
            </div>

            <div className={cn(needsUrl(newKind) ? "md:col-span-3" : "md:col-span-5")}>
              <label htmlFor="new-source-name" className="text-xs text-muted-foreground block mb-1">
                来源名称 <span className="text-danger">*</span>
              </label>
              <Input
                id="new-source-name"
                placeholder="例如：36氪资讯"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>

            {needsUrl(newKind) ? (
              <div className="md:col-span-4">
                <label htmlFor="new-source-url" className="text-xs text-muted-foreground block mb-1">
                  {urlFieldLabel(newKind)} <span className="text-danger">*</span>
                </label>
                <Input
                  id="new-source-url"
                  placeholder={urlPlaceholder(newKind)}
                  value={newUrl}
                  onChange={(e) => {
                    setNewUrl(e.target.value);
                    setTestResult(null);
                  }}
                />
              </div>
            ) : null}

            <div className="md:col-span-2">
              <label htmlFor="new-source-limit" className="text-xs text-muted-foreground block mb-1">
                抓取上限（条）
              </label>
              <Input
                id="new-source-limit"
                type="number"
                min={1}
                max={100}
                value={newLimit}
                onChange={(e) => setNewLimit(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button
              size="sm"
              variant="outline"
              disabled={testingNewSource}
              onClick={() => void onTestNewSource()}
            >
              {testingNewSource ? "测试中…" : "测试连接"}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={addingSource}
              onClick={() => void addSource()}
            >
              {addingSource ? "添加中…" : "确认添加"}
            </Button>
          </div>

          {testResult ? (
            <div
              className={cn(
                "rounded-md border px-2.5 py-1.5 text-xs flex items-center gap-1.5",
                testResult.ok
                  ? "border-success/30 bg-success/10 text-success"
                  : "border-danger/30 bg-danger/10 text-danger",
              )}
            >
              <span>{testResult.ok ? "●" : "▲"}</span>
              <span>{testResult.msg}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 表头（仅宽屏 lg 及以上显示：800px 视口主内容区约 500px，避免列宽挤爆被裁剪） */}
      <div className="hidden lg:grid lg:grid-cols-[40px_minmax(180px,1.5fr)_104px_96px_74px_124px_176px] items-center gap-2 border-b border-border/80 bg-bg px-3 py-2 text-xs font-medium text-muted-foreground">
        <span className="text-center">排序</span>
        <span>来源名称 / 链接</span>
        <span>启用开关</span>
        <span>类型</span>
        <span>每次上限</span>
        <span>采集状态</span>
        <span className="text-right pr-1">操作</span>
      </div>

      {/* 可拖拽列表区 */}
      {loading ? (
        // 加载中：骨架占位，避免在数据到达前误渲染「暂无采集源」空态
        <div className="divide-y divide-border/80" data-testid="radar-sources-skeleton">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 px-3 py-3">
              <div className="h-7 w-7 shrink-0 animate-pulse rounded-md bg-border" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="h-3 w-1/3 animate-pulse rounded bg-border" />
                <div className="h-2.5 w-1/2 animate-pulse rounded bg-border" />
              </div>
              <div className="h-5 w-9 shrink-0 animate-pulse rounded-full bg-border" />
            </div>
          ))}
        </div>
      ) : error ? (
        // 读取失败：给出原因与重试，绝不显示「暂无采集源」以免被误读为数据被清空
        <div className="px-4 py-8 text-center" data-testid="radar-sources-error">
          <div className="mx-auto flex max-w-sm flex-col items-center gap-2">
            <AlertCircle className="h-6 w-6 text-danger" />
            <div className="text-sm font-medium text-fg">采集源读取失败</div>
            <div className="break-words text-xs text-muted-foreground">{error}</div>
            <Button size="sm" variant="outline" onClick={() => void onReload()}>
              重试
            </Button>
          </div>
        </div>
      ) : filteredSources.length === 0 ? (
        <div className="py-10 text-center text-xs text-muted-foreground">
          {sources.length === 0 ? "暂无采集源，点击右上角「新增订阅源」添加" : "当前筛选条件下暂无采集源"}
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setActiveId(null)}
        >
          <SortableContext
            items={filteredSources.map((s) => s.id)}
            strategy={verticalListSortingStrategy}
          >
            <div
              className="max-h-[460px] divide-y divide-border/80 overflow-y-auto"
              data-testid="radar-sources-list"
            >
              {filteredSources.map((s, idx) => (
                <SortableSourceRow
                  key={s.id}
                  source={s}
                  index={idx}
                  total={filteredSources.length}
                  canSort={canSort}
                  isToggling={togglingId === s.id}
                  isRunning={runningSourceId === s.id}
                  onToggle={(next) => void toggleSourceEnabled(s, next)}
                  onMoveUp={() => moveByDelta(s.id, -1)}
                  onMoveDown={() => moveByDelta(s.id, 1)}
                  onEdit={() => openEditSource(s)}
                  onRun={() => void runOneSource(s)}
                  onDelete={() => setDeletingSource(s)}
                />
              ))}
            </div>
          </SortableContext>

          <DragOverlay
            dropAnimation={{
              duration: 180,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            {activeSource ? (
              <div className="pointer-events-none flex items-center justify-between gap-3 rounded-lg border-2 border-primary/50 bg-card px-3.5 py-2.5 shadow-xl ring-4 ring-primary/15">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
                    <GripVertical className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-fg">
                        {activeSource.name}
                      </span>
                      <Badge tone={activeSource.enabled ? "success" : "muted"}>
                        {activeSource.enabled ? "已启用" : "已停用"}
                      </Badge>
                    </div>
                    {activeSource.url ? (
                      <div className="truncate text-[11px] text-muted-foreground max-w-xs">
                        {activeSource.url}
                      </div>
                    ) : null}
                  </div>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {activeSource.fetchLimit} 条
                </span>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* 编辑订阅源标准 Dialog（支持 Esc 关闭与焦点管理） */}
      <Dialog open={Boolean(editingSource)} onOpenChange={(open) => !open && setEditingSource(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>编辑订阅源</DialogTitle>
            <DialogDescription>
              {editingSource ? (
                <>
                  来源归属：
                  <span className={editingSource.isBuiltin ? "font-medium text-fg" : "font-medium text-primary"}>
                    {editingSource.isBuiltin ? "系统内置（链接已锁定）" : "自定义（可修改链接）"}
                  </span>
                  {" · "}类型：{SOURCE_METHOD[editingSource.kind] ?? editingSource.kind}
                </>
              ) : (
                ""
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-sm">
            <div>
              <label htmlFor="edit-source-name" className="text-xs text-muted-foreground block mb-1">
                来源名称 <span className="text-danger">*</span>
              </label>
              <Input
                id="edit-source-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="来源名称"
              />
            </div>

            {editingSource && needsUrl(editingSource.kind) ? (
              <div>
                <label htmlFor="edit-source-url" className="text-xs text-muted-foreground block mb-1">
                  {urlFieldLabel(editingSource.kind)}{" "}
                  {editingSource.isBuiltin ? null : <span className="text-danger">*</span>}
                </label>
                <Input
                  id="edit-source-url"
                  value={editUrl}
                  onChange={(e) => setEditUrl(e.target.value)}
                  placeholder={urlPlaceholder(editingSource.kind)}
                  readOnly={editingSource.isBuiltin}
                  disabled={editingSource.isBuiltin}
                  aria-describedby="edit-source-url-hint"
                  className={editingSource.isBuiltin ? "cursor-not-allowed bg-muted/40" : undefined}
                />
                <p
                  id="edit-source-url-hint"
                  className={cn(
                    "mt-1 text-[11px]",
                    editingSource.isBuiltin ? "text-muted-foreground" : "text-muted-foreground/80",
                  )}
                >
                  {editingSource.isBuiltin
                    ? "系统内置源不可修改 link 或 rss link；可调整名称、抓取上限或启停状态"
                    : "自定义源可随时修改链接，保存前会校验格式"}
                </p>
              </div>
            ) : editingSource?.isBuiltin ? (
              <p className="rounded-md border border-border bg-bg/50 px-3 py-2 text-[11px] text-muted-foreground">
                使用系统内置固定采集端点（不可修改 link）
              </p>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:items-end">
              <div>
                <label htmlFor="edit-source-limit" className="text-xs text-muted-foreground block mb-1">
                  单次抓取上限（条）
                </label>
                <Input
                  id="edit-source-limit"
                  type="number"
                  min={1}
                  max={100}
                  value={editLimit}
                  onChange={(e) => setEditLimit(Number(e.target.value))}
                />
              </div>
              <div className="flex h-9 items-center justify-between rounded-md border border-border bg-bg/50 px-3">
                <span className="text-xs font-medium text-fg">
                  {editEnabled ? "已启用（参与全量抓取）" : "已停用（跳过全量抓取）"}
                </span>
                <Switch
                  aria-label="编辑页启用状态开关"
                  checked={editEnabled}
                  onCheckedChange={setEditEnabled}
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditingSource(null)}>
              取消
            </Button>
            <Button variant="primary" disabled={savingEdit} onClick={() => void saveEditSource()}>
              {savingEdit ? "保存中…" : "保存配置"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除订阅源二次确认 */}
      <ConfirmDialog
        open={Boolean(deletingSource)}
        title={`确认删除「${deletingSource?.name ?? ""}」？`}
        description="删除后该来源配置会被移除，但已经抓取进热榜或选题池的历史内容不会丢失。"
        confirmText={deletingBusy ? "删除中…" : "确认删除"}
        destructive
        onCancel={() => !deletingBusy && setDeletingSource(null)}
        onConfirm={() => void confirmDelete()}
      />
    </Card>
  );
}

function SortableSourceRow({
  source,
  index,
  total,
  canSort,
  isToggling,
  isRunning,
  onToggle,
  onMoveUp,
  onMoveDown,
  onEdit,
  onRun,
  onDelete,
}: {
  source: RadarSource;
  index: number;
  total: number;
  canSort: boolean;
  isToggling: boolean;
  isRunning: boolean;
  onToggle: (next: boolean) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onEdit: () => void;
  onRun: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: source.id,
    disabled: !canSort,
  });

  if (isDragging) {
    return (
      <div
        ref={setNodeRef}
        style={{
          transform: CSS.Transform.toString(transform),
          transition: transition ?? "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        data-source-row={source.id}
        data-dragging="true"
        aria-hidden
        className="flex min-h-[60px] items-center justify-center border-2 border-dashed border-primary/50 bg-primary-subtle/30 px-4 py-3 text-xs font-medium text-primary"
      >
        松手放置到此处 · {source.name}
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: transition ?? "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      data-source-row={source.id}
      data-dragging="false"
      data-enabled={source.enabled ? "true" : "false"}
      className={cn(
        "group/row transition-colors",
        // 停用行整体降噪；启用行正常明度
        source.enabled ? "bg-card hover:bg-bg/45" : "bg-muted/25 hover:bg-muted/40",
        // 宽屏 lg(>=1024) 严格对齐 7 列表头；中小屏主区较窄时采用清晰的双行卡片流，零裁剪
        "flex flex-col gap-2.5 p-3.5 lg:grid lg:grid-cols-[40px_minmax(180px,1.5fr)_104px_96px_74px_124px_176px] lg:items-center lg:gap-2 lg:px-3 lg:py-2.5",
      )}
    >
      {/* 头部：拖拽手柄 + 名称 + Switch */}
      <div className="flex items-center justify-between gap-2 lg:contents">
        {/* 1. 排序列：仅此处可拖，触控热区 ≥ 36x36px */}
        <div className="flex items-center justify-center shrink-0">
          <button
            type="button"
            disabled={!canSort}
            {...(canSort ? attributes : {})}
            {...(canSort ? listeners : {})}
            aria-label={
              canSort
                ? `拖拽调整「${source.name}」顺序（支持键盘空格与方向键）`
                : "筛选模式下暂不可拖拽排序"
            }
            title={canSort ? "按住拖拽排序（支持键盘方向键）" : "切换回「全部」可拖拽排序"}
            className={cn(
              "flex h-9 w-9 lg:h-8 lg:w-8 items-center justify-center rounded-md border border-transparent select-none transition-colors",
              canSort
                ? "touch-none cursor-grab text-muted-foreground hover:border-border hover:bg-bg hover:text-fg focus-visible:border-primary focus-visible:bg-primary-subtle focus-visible:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 active:cursor-grabbing active:bg-primary-subtle active:text-primary"
                : "cursor-not-allowed text-muted-foreground/35",
            )}
          >
            <GripVertical className="h-4 w-4" />
          </button>
        </div>

        {/* 2. 来源名称 / 链接 */}
        <div className={cn("min-w-0 flex-1 transition-opacity", !source.enabled && "opacity-60")}>
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-mono text-muted-foreground/70 tabular-nums shrink-0">
              #{index + 1}
            </span>
            <span className="truncate text-sm font-medium text-fg" title={source.name}>
              {source.name}
            </span>
            <span
              className={cn(
                "shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none whitespace-nowrap",
                source.isBuiltin
                  ? "border-border bg-bg text-muted-foreground"
                  : "border-primary/25 bg-primary/10 text-primary",
              )}
            >
              {source.isBuiltin ? "系统内置" : "自定义"}
            </span>
          </div>
          {source.url ? (
            <div
              className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-muted-foreground/85"
              title={source.isBuiltin ? `${source.url}（内置链接不可修改）` : source.url}
            >
              {source.isBuiltin ? (
                <Lock className="h-3 w-3 shrink-0 text-muted-foreground/60" aria-hidden />
              ) : null}
              <span className="truncate">{source.url}</span>
            </div>
          ) : source.isBuiltin ? (
            <div className="mt-0.5 text-[11px] text-muted-foreground/70">
              使用系统内置固定采集端点
            </div>
          ) : null}
        </div>

        {/* 启用开关：中窄屏居右，宽屏在独立第三列 */}
        <div className="flex items-center gap-2 shrink-0 lg:order-none">
          <Switch
            aria-label={`${source.enabled ? "停用" : "启用"}「${source.name}」`}
            checked={source.enabled}
            disabled={isToggling}
            onCheckedChange={onToggle}
          />
          <span
            className={cn(
              "inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap",
              source.enabled ? "text-success" : "text-muted-foreground",
            )}
          >
            {isToggling ? (
              <LoaderCircle className="h-3 w-3 animate-spin" />
            ) : (
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  source.enabled ? "bg-success" : "bg-muted-foreground/50",
                )}
              />
            )}
            <span>{source.enabled ? "已启用" : "已停用"}</span>
          </span>
        </div>
      </div>

      {/* 4~7 列：中窄屏收进第二行，宽屏独立分列 */}
      <div className="flex flex-wrap items-center justify-between gap-2 pl-11 lg:pl-0 lg:contents">
        {/* 4. 类型 */}
        <div className={cn("text-xs text-muted-foreground", !source.enabled && "opacity-60")}>
          <span className="inline-block rounded bg-border/60 px-1.5 py-0.5 whitespace-nowrap">
            {SOURCE_METHOD[source.kind] ?? source.kind}
          </span>
        </div>

        {/* 5. 每次上限 */}
        <div
          className={cn(
            "text-xs tabular-nums text-muted-foreground whitespace-nowrap",
            !source.enabled && "opacity-60",
          )}
        >
          {source.fetchLimit} 条
        </div>

        {/* 6. 采集状态与时间 */}
        <div className={cn("min-w-0", !source.enabled && "opacity-60")}>
          <div className="flex items-center gap-1.5">
            <Badge
              tone={
                source.lastStatus === "success"
                  ? "success"
                  : source.lastStatus === "failure"
                    ? "danger"
                    : "muted"
              }
            >
              {SOURCE_STATUS[source.lastStatus] ?? source.lastStatus}
            </Badge>
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground truncate">
            {source.lastRunAt ? new Date(source.lastRunAt).toLocaleString("zh-CN") : "未抓取过"}
          </div>
          {source.lastError ? (
            <div className="mt-0.5 text-[11px] text-danger truncate max-w-[160px]" title={source.lastError}>
              {source.lastError}
            </div>
          ) : null}
        </div>

        {/* 7. 操作列：含单点上移/下移无障碍兜底、编辑、抓取、删除 */}
        <div className="flex items-center justify-end gap-1 ml-auto lg:ml-0">
          {canSort ? (
            <div className="inline-flex items-center gap-0.5 mr-1">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={index === 0}
                onClick={onMoveUp}
                title="上移一位"
                aria-label={`上移「${source.name}」`}
                className="h-8 w-8 lg:h-7 lg:w-7 text-muted-foreground"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={index >= total - 1}
                onClick={onMoveDown}
                title="下移一位"
                aria-label={`下移「${source.name}」`}
                className="h-8 w-8 lg:h-7 lg:w-7 text-muted-foreground"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : null}
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            onClick={onEdit}
            title={`编辑「${source.name}」`}
            aria-label={`编辑「${source.name}」`}
            className="h-8 w-8 lg:h-7 lg:w-7"
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            disabled={isRunning}
            onClick={onRun}
            title={`立即抓取「${source.name}」`}
            aria-label={`立即抓取「${source.name}」`}
            className="h-8 w-8 lg:h-7 lg:w-7"
          >
            {isRunning ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin text-primary" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </Button>
          {source.isBuiltin ? (
            <span
              className="inline-flex h-8 w-8 lg:h-7 lg:w-7 items-center justify-center rounded-md text-muted-foreground/45"
              title="系统内置源不可删除，可通过左侧开关停用"
              aria-label="系统内置源不可删除"
            >
              <Lock className="h-3.5 w-3.5" />
            </span>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              onClick={onDelete}
              title={`删除「${source.name}」`}
              aria-label={`删除「${source.name}」`}
              className="h-8 w-8 lg:h-7 lg:w-7 text-danger hover:text-danger hover:bg-danger/10"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
