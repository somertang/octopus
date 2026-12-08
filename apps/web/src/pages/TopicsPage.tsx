import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Lightbulb, Plus } from "lucide-react";
import { toast } from "sonner";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { Badge, Button, Card, CardGridSkeleton, Input, PageHeader, PageScroll } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CheckField } from "@/components/ui/check-field";
import { api, type TopicRow } from "@/lib/api";
import { cn } from "@/lib/cn";
import { parseAngleTag } from "@/lib/topicAngle";
import { InspirationSection } from "@/components/InspirationSection";
import { useWorkspace } from "@/state/workspace";
import { formatEpisodeWithCode } from "@ws/shared";

const segmentClass = "h-7 rounded px-2 text-xs text-muted-foreground hover:text-fg focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-fg aria-pressed:shadow-sm aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-border";

const STRATEGY_LABELS: Record<string, string> = {
  single: "单平台",
  primary: "主次",
  dual: "双原生",
  material: "只共享素材",
};

const STATUS_LABELS: Record<string, string> = {
  inbox: "待评估",
  reserve: "备用",
  scheduled: "已排期",
  used: "已用",
  dropped: "弃用",
};

/** score 列存的是 JSON；优先取 total，没有就取各分项平均。 */
function scoreText(raw: string): string {
  try {
    const s = JSON.parse(raw) as Record<string, unknown>;
    if (typeof s.total === "number") return s.total.toFixed(1);
    const nums = Object.values(s).filter((v): v is number => typeof v === "number");
    if (nums.length) return (nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1);
  } catch {
    /* 非 JSON 时原样显示 */
    if (raw && raw !== "{}") return raw;
  }
  return "—";
}

/** 生成未来 n 天的日期（YYYY-MM-DD） */
function nextDays(n: number): string[] {
  const days: string[] = [];
  const base = new Date();
  for (let i = 0; i < n; i++) {
    const d = new Date(base);
    d.setDate(d.getDate() + i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    days.push(`${y}-${m}-${day}`);
  }
  return days;
}

function dateLabel(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  const today = localDateStr(new Date());
  const week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
  return date === today ? `今天 · ${week}` : `${date.slice(5).replace("-", "/")} · ${week}`;
}

/** 用本地时区拼 YYYY-MM-DD（toISOString 在 UTC+8 的凌晨会偏到前一天） */
function localDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * 统一错误文案：避免 String(e) 把对象弹成 [object Object]，
 * 也不把原始 JSON / HTTP 状态码直接暴露给用户。
 */
function formatError(e: unknown, fallback = "操作失败，请稍后重试"): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]") return fallback;
  if (text.startsWith("{") || text.startsWith("[")) {
    if (text.startsWith("{")) {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        for (const key of ["error", "message", "detail"]) {
          const value = parsed[key];
          if (typeof value === "string" && value.trim()) return value.trim();
        }
      } catch {
        /* 解析失败走中文兜底 */
      }
    }
    return fallback;
  }
  return text;
}

/** 某月（YYYY-MM）的日历网格，周一开始，补齐整周 */
function monthGrid(cursor: string): string[] {
  const y = Number(cursor.slice(0, 4));
  const m = Number(cursor.slice(5, 7));
  const first = new Date(y, m - 1, 1);
  const offset = (first.getDay() + 6) % 7; // 周一 = 0
  const daysInMonth = new Date(y, m, 0).getDate();
  const total = Math.ceil((offset + daysInMonth) / 7) * 7;
  const cells: string[] = [];
  for (let i = 0; i < total; i++) {
    const d = new Date(y, m - 1, 1 - offset + i);
    cells.push(localDateStr(d));
  }
  return cells;
}

function shiftMonth(cursor: string, delta: number): string {
  const y = Number(cursor.slice(0, 4));
  const m = Number(cursor.slice(5, 7));
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** 内容状态角标：docs/15 第七节定的六态配色 */
const CONTENT_STATUS_DOT: Record<string, { cls: string; label: string }> = {
  draft: { cls: "bg-muted-foreground/60", label: "草稿" },
  awaiting: { cls: "bg-attention", label: "待你确认" },
  running: { cls: "bg-info", label: "生成中" },
  ready: { cls: "bg-orange-500", label: "待发布" },
  published: { cls: "bg-success", label: "已发布" },
  stale: { cls: "bg-danger", label: "需重做" },
};

/** 日期列（droppable）：拖选题进来即改期 */
function CalendarColumn({
  id,
  label,
  count,
  children,
}: {
  id: string;
  label: string;
  count: number;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex w-44 shrink-0 flex-col gap-2 rounded-lg border p-2",
        isOver ? "border-primary bg-primary/5" : "border-border/70 bg-card/40",
      )}
    >
      <div className="flex items-center justify-between px-1 text-xs font-medium text-fg">
        <span>{label}</span>
        <span className="text-muted-foreground">{count}</span>
      </div>
      <div className="flex min-h-16 flex-col gap-1.5">{children}</div>
    </div>
  );
}

/** 日历视图里的简化选题卡片（draggable） */
function CalendarTopicCard({ topic }: { topic: TopicRow }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: topic.id });
  const { tag: angleTag, text: angleText } = parseAngleTag(topic.angle);
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      style={transform ? { transform: `translate(${transform.x}px, ${transform.y}px)` } : undefined}
      className={cn(
        "cursor-grab rounded-md border border-border bg-card p-2 text-xs shadow-xs",
        isDragging && "opacity-60 ring-1 ring-primary",
      )}
    >
      <div className="line-clamp-2 font-medium text-fg">{topic.title}</div>
      {angleTag || angleText ? (
        <div className="mt-1 flex items-center gap-1 text-muted-foreground">
          {angleTag ? (
            <span className="shrink-0 rounded bg-primary/10 px-1 text-[10px] font-medium text-primary">
              {angleTag.label}
            </span>
          ) : null}
          {angleText ? <span className="line-clamp-1">{angleText}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/** 月视图格子（droppable）：拖选题进来即改期 */
function MonthCell({
  date,
  inMonth,
  isToday,
  count,
  children,
}: {
  date: string;
  inMonth: boolean;
  isToday: boolean;
  count: number;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: date });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex min-h-[88px] flex-col gap-1 rounded-md border p-1.5 transition-colors",
        inMonth ? "border-border/60 bg-card" : "border-transparent bg-bg/30",
        isToday && "ring-1 ring-primary/50",
        isOver && "border-primary bg-primary/5",
      )}
    >
      <div className="flex items-center justify-between px-0.5 text-[11px] leading-none">
        <span
          className={cn(
            "tabular-nums",
            isToday ? "font-semibold text-primary" : inMonth ? "text-muted-foreground" : "text-muted-foreground/50",
          )}
        >
          {Number(date.slice(8))}
        </span>
        {count > 0 ? <span className="text-muted-foreground/70 tabular-nums">{count}</span> : null}
      </div>
      <div className="flex flex-col gap-1">{children}</div>
    </div>
  );
}

/** 月视图里的紧凑选题条（draggable），带内容状态角标 */
function MonthTopicChip({ topic }: { topic: TopicRow }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: topic.id });
  const dot = topic.contentStatus ? CONTENT_STATUS_DOT[topic.contentStatus] : null;
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      style={transform ? { transform: `translate(${transform.x}px, ${transform.y}px)` } : undefined}
      className={cn(
        "cursor-grab rounded border border-border bg-card px-1 py-0.5 text-[11px] leading-tight shadow-2xs",
        isDragging && "opacity-60 ring-1 ring-primary",
      )}
      title={dot ? `${topic.title} · ${dot.label}` : topic.title}
    >
      <div className="flex items-center gap-1">
        {dot ? <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot.cls)} /> : null}
        <span className="truncate">{topic.title}</span>
      </div>
    </div>
  );
}

/** 月视图下的未排期区（droppable） */
function UnscheduledZone({ topics }: { topics: TopicRow[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: "unscheduled" });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "mt-3 rounded-lg border border-dashed p-2",
        isOver ? "border-primary bg-primary/5" : "border-border/80 bg-bg/40",
      )}
    >
      <div className="mb-1.5 flex items-center gap-2 px-1 text-xs font-medium text-fg">
        <span>未排期</span>
        <span className="text-muted-foreground">{topics.length}</span>
      </div>
      {topics.length === 0 ? (
        <div className="px-1 text-[11px] text-muted-foreground">把上面的选题拖到这里可以取消排期。</div>
      ) : (
        <div className="flex flex-wrap gap-1">
          {topics.map((t) => (
            <div key={t.id} className="w-40">
              <MonthTopicChip topic={t} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function TopicsPage() {
  const { account, currentAccount, currentAccountId, accounts, currentSpace } = useWorkspace();
  const navigate = useNavigate();
  const [rows, setRows] = useState<TopicRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadAttempt, setReloadAttempt] = useState(0);
  const [launching, setLaunching] = useState<string | null>(null);
  const [openingProject, setOpeningProject] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  // 找灵感是辅助入口：默认收起，让已有选题列表保持首屏可见
  const [inspOpen, setInspOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  /** 提交时的行内错误：按钮不再预禁用，点击后告诉用户缺什么 */
  const [newError, setNewError] = useState<string | null>(null);
  const [newAngle, setNewAngle] = useState("");
  const [creating, setCreating] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [relation, setRelation] = useState<{ label: string; strategy: string } | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "calendar" | "month">("list");
  /** 月视图当前所在的月份（YYYY-MM），默认本月 */
  const [monthCursor, setMonthCursor] = useState(() => localDateStr(new Date()).slice(0, 7));
  /** 选题视角：当前账号（默认）｜全部账号（空间级共享视角） */
  const [scope, setScope] = useState<"account" | "space">("account");
  // 一题多号立项
  const [multiOpen, setMultiOpen] = useState(false);
  const [multiBusy, setMultiBusy] = useState(false);
  const [multiTopic, setMultiTopic] = useState<TopicRow | null>(null);
  const [multiSelected, setMultiSelected] = useState<Set<string>>(new Set());
  /** 少选时的内联提示：按钮保持可点，点击后明确告知原因 */
  const [multiError, setMultiError] = useState<string | null>(null);

  /**
   * 竞态保护：切账号/切视角时旧请求可能后到，会把新结果覆盖掉。
   * 用 ref 记录「当前正在加载的 key（账号:视角）」，响应回来时若 key 已变则丢弃。
   */
  const spaceKey = currentSpace?.id ?? "";
  const loadKeyRef = useRef(`${account}:${scope}:${spaceKey}`);

  const load = () => {
    const key = `${account}:${scope}:${spaceKey}`;
    loadKeyRef.current = key;
    return api
      .topics(account, scope, currentSpace?.id)
      .then((r) => {
        if (loadKeyRef.current === key) setRows(r.topics);
      })
      .catch((err) => {
        if (loadKeyRef.current === key) {
          setLoadError(formatError(err, "选题加载失败，请稍后重试"));
        }
      });
  };

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    void load().finally(() => {
      if (loadKeyRef.current === `${account}:${scope}:${spaceKey}`) setLoading(false);
    });
  }, [account, scope, spaceKey, reloadAttempt]);

  // 顶部显示当前账号关系与默认策略（03 §11.3）
  useEffect(() => {
    void api
      .accounts()
      .then((r) => {
        const rel = r.relations[0];
        if (!rel) return setRelation(null);
        const label =
          rel.relation === "separate"
            ? "不会撞题"
            : rel.relation === "adjacent"
              ? "部分重叠"
              : "容易撞题";
        const strategy =
          rel.defaultStrategy === "single"
            ? "单平台"
            : rel.defaultStrategy === "primary"
              ? "主次"
              : rel.defaultStrategy === "dual"
                ? "双原生"
                : "只共享素材";
        setRelation({ label: `${label} · ${rel.score} 分`, strategy });
      })
      .catch(() => setRelation(null));
  }, [account]);

  const onLaunch = async (t: TopicRow) => {
    setLaunching(t.id);
    try {
      const r = await api.launchTopic(t.id, { account: currentAccountId ? account : null });
      toast.success(r.notes[0] ?? "已创建内容项目");
      await load();
      if (r.projectId) await navigate({ to: "/projects/$projectId", params: { projectId: r.projectId } });
    } catch (e) {
      toast.error(formatError(e));
    } finally {
      setLaunching(null);
    }
  };

  /** A10：从选题进入内容项目；若已有绑定该选题的项目则返回同一项目，否则新建项目。 */
  const onOpenOrCreateProject = async (t: TopicRow) => {
    const spaceId = currentSpace?.id;
    setOpeningProject(t.id);
    try {
      const { projects } = await api.projects(spaceId);
      const existing = projects.find((p) => p.topicId === t.id);
      if (existing) {
        await navigate({ to: "/projects/$projectId", params: { projectId: existing.id } });
        return;
      }
      const { project } = await api.createProject({
        title: t.title,
        intent: t.angle || "",
        topicId: t.id,
        accountId: t.accountId ?? currentAccountId,
        workspace: spaceId,
      });
      toast.success("已创建内容项目");
      await navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    } catch (e) {
      toast.error(formatError(e));
    } finally {
      setOpeningProject(null);
    }
  };

  const onLaunchMulti = async () => {
    if (!multiTopic) return;
    const slugs = accounts.filter((a) => multiSelected.has(a.id)).map((a) => a.slug);
    if (slugs.length < 2) {
      setMultiError("一题多号至少选两个平台账号，请先勾选两个或更多平台账号");
      return;
    }
    setMultiError(null);
    setMultiBusy(true);
    try {
      const r = await api.launchTopicMulti(multiTopic.id, slugs);
      if (r.error) throw new Error(r.error);
      if (!r.projectId) throw new Error(r.results[0]?.error ?? "创建项目失败");
      toast.success("已创建内容项目，账号目标可在平台适配中选择");
      setMultiOpen(false);
      setMultiSelected(new Set());
      await load();
      await navigate({ to: "/projects/$projectId", params: { projectId: r.projectId } });
    } catch (e) {
      toast.error(formatError(e));
    } finally { setMultiBusy(false); }
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const handleDrop = async (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over) return;
    const topicId = String(active.id);
    const target = String(over.id); // 列 id = 日期（YYYY-MM-DD）或 "unscheduled"
    const topic = rows.find((t) => t.id === topicId);
    if (!topic) return;
    const nextDate = target === "unscheduled" ? null : target;
    if (topic.plannedDate === nextDate) return;
    try {
      await api.updateTopic(topicId, { plannedDate: nextDate });
      setRows((prev) =>
        prev.map((t) => (t.id === topicId ? { ...t, plannedDate: nextDate } : t)),
      );
      toast.success(nextDate ? `已排期到 ${nextDate}` : "已移到未排期");
    } catch (err) {
      toast.error(formatError(err));
    }
  };

  const onCreate = async () => {
    const title = newTitle.trim();
    // 按规范：提交按钮不预禁用，点击后再校验并指出缺什么
    if (!title) {
      setNewError("请填写选题标题");
      document.getElementById("new-topic-title")?.focus();
      return;
    }
    setNewError(null);
    setCreating(true);
    try {
      await api.createTopic({
        // 零账号空间必须传 null，否则占位账号 acct_xhs 会写进 topics.account_id 外键
        account: currentAccountId ? account : null,
        workspace: currentSpace?.id ?? null,
        title,
        angle: newAngle.trim() || undefined,
      });
      toast.success("已新建选题");
      setNewTitle("");
      setNewAngle("");
      setNewOpen(false);
      await load();
    } catch (e) {
      toast.error(formatError(e));
    } finally {
      setCreating(false);
    }
  };

  const accountId = currentAccount.id;
  /* 0 账号空间：currentAccount 是全局回退值，不能拿它的名字当本空间标题 */
  const spaceHasAccounts = (currentSpace?.accounts?.length ?? 0) > 0;
  const spaceLabel = currentSpace?.name ?? "本空间";
  const accountNameById = new Map(accounts.map((a) => [a.id, a.name]));
  const isTemplateTopic = (t: TopicRow) =>
    t.title.includes("_立项卡") || t.title.includes("_模板");
  const allAssigned = rows.filter((t) => t.accountId === accountId);
  const templateCount = allAssigned.filter(isTemplateTopic).length;
  const assigned = showTemplates
    ? allAssigned
    : allAssigned.filter((t) => !isTemplateTopic(t));
  const unassigned = rows.filter((t) => t.accountId === null);
  const otherAssigned = rows.filter(
    (t) => t.accountId !== null && t.accountId !== accountId,
  );

  /**
   * 参照「宇宙第一工作台」的卡片设计：
   * - 顶部：策略标签 + 状态标签 + 高亮评分胶囊（一眼扫出高潜爆款）
   * - 主体：两行截断加粗标题 + 浅底切入视角引用框（突出选题角度）
   * - 底部：账号与排期信息 + 核心立项按钮（防误触）
   * - 交互：hover 微浮动与品牌色边框光效反馈
   */
  const renderCard = (t: TopicRow, isUnassigned: boolean) => {
    const score = scoreText(t.score);
    const { tag: angleTag, text: angleText } = parseAngleTag(t.angle);
    const isUsed = t.status === "used";
    const numScore = parseFloat(score);
    const isHighScore = !isNaN(numScore) && numScore >= 7.5;

    return (
      <div
        key={t.id}
        className={cn(
          "group relative flex flex-col justify-between rounded-xl border border-border bg-card p-4 transition-all duration-200",
          "hover:border-primary/50 hover:shadow-sm hover:-translate-y-0.5",
          isUsed && "opacity-75 bg-card/60",
        )}
      >
        {/* 卡头：策略、状态、潜力评分 */}
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={t.strategy === "dual" ? "attention" : t.strategy === "primary" ? "acct" : "muted"}>
              {t.strategy ? (STRATEGY_LABELS[t.strategy] ?? t.strategy) : "单平台"}
            </Badge>
            {t.targets && t.targets.length > 1 ? (
              <span title={`已分发到 ${t.targets.length} 个平台账号`}>
                <Badge tone="attention">一题 {t.targets.length} 号</Badge>
              </span>
            ) : null}
            <Badge tone={t.status === "scheduled" ? "success" : t.status === "reserve" ? "acct" : "muted"}>
              {STATUS_LABELS[t.status] ?? t.status}
            </Badge>
          </div>
          <div
            className={cn(
              "flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums",
              isHighScore
                ? "bg-primary/10 text-primary border border-primary/25"
                : "bg-border/60 text-muted-foreground",
            )}
            title="选题潜力评分"
          >
            <span>★</span>
            <span>{score}</span>
          </div>
        </div>

        {/* 卡身：标题与切入点 */}
        <div className="mb-3 space-y-2 grow">
          <h3
            className="text-sm font-semibold leading-snug text-fg group-hover:text-primary transition-colors line-clamp-2"
            title={t.title}
          >
            {t.title}
          </h3>
          {angleTag || angleText ? (
            <div className="rounded-md bg-bg/80 border border-border/60 p-2 text-xs text-muted-foreground leading-relaxed">
              <div className="mb-1 flex items-center gap-1.5">
                <span className="font-medium text-fg/80">切入角度</span>
                {angleTag ? <Badge tone={angleTag.tone}>{angleTag.label}</Badge> : null}
              </div>
              {angleText ? <span className="line-clamp-2">{angleText}</span> : null}
            </div>
          ) : null}
          {t.why ? (
            <div className="text-xs leading-relaxed text-muted-foreground/90">
              {/* 该文案是打分时的中性判断依据（可能正向也可能负向），不要写成「为什么值得写」 */}
              <span className="font-medium text-fg/70">评分依据：</span>
              <span className="line-clamp-2" title={t.why}>
                {t.why}
              </span>
            </div>
          ) : null}
        </div>

        {/* 卡底：账号、排期与动作 */}
        <div className="mt-auto border-t border-border/60 pt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 font-medium text-fg/70">
              {isUnassigned
                ? "未分配"
                : (t.accountId ? accountNameById.get(t.accountId) : null) ?? currentAccount.name}
            </span>
            <span className="shrink-0 text-border">•</span>
            <span className="shrink-0 tabular-nums">
              {t.plannedDate ? t.plannedDate : "未排期"}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isUnassigned ? (
              <Button
                size="sm"
                variant="outline"
                disabled={launching === t.id || isUsed}
                title="一题多号：同一选题在多个平台账号各开一期"
                onClick={() => {
                  setMultiTopic(t);
                  setMultiSelected(new Set());
                  setMultiError(null);
                  setMultiOpen(true);
                }}
                className="shrink-0"
              >
                一题多号
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={openingProject === t.id}
              title="按此选题打开或新建内容项目（多作品与适配）"
              onClick={() => void onOpenOrCreateProject(t)}
              className="shrink-0"
            >
              {openingProject === t.id ? "打开中…" : "内容项目"}
            </Button>
            <Button
              size="sm"
              variant={isUsed ? "outline" : "primary"}
              disabled={launching === t.id || isUsed}
              title={isUsed ? "这个选题已经立过项" : `立项：创建一期${currentAccount.platformLabel}内容`}
              onClick={() => void onLaunch(t)}
              className="shrink-0"
            >
              {launching === t.id ? "立项中…" : isUsed ? "已立项" : "立项 →"}
            </Button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="选题池"
        sub={
          loading
            ? "加载中…"
            : scope === "space"
              ? `${currentSpace?.name ?? "空间"} · 共 ${rows.length} 个选题，其中 ${unassigned.length} 个未分配`
              : assigned.length === 0
                ? `${spaceHasAccounts ? currentAccount.name : spaceLabel} · 还没有选题`
                : `${spaceHasAccounts ? currentAccount.name : spaceLabel} · 共 ${assigned.length} 个选题，其中 ${unassigned.length} 个还没分配账号`
        }
        right={
            <Button
              size="sm"
              variant="primary"
              aria-expanded={newOpen}
              aria-controls={newOpen ? "new-topic-form" : undefined}
              onClick={() => {
                setNewError(null);
                setNewOpen((v) => !v);
              }}
            >
              <Plus aria-hidden className="size-3.5" />新建选题
            </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div role="group" aria-label="选题范围" className="inline-flex rounded-md border border-border bg-muted p-0.5">
          {([ ["account", "当前账号"], ["space", "全部账号"] ] as const).map(([key, label]) => (
            <button key={key} type="button" className={segmentClass} aria-pressed={scope === key}
              onClick={() => setScope(key)}>{label}</button>
          ))}
        </div>
        <div role="group" aria-label="选题视图" className="inline-flex rounded-md border border-border bg-muted p-0.5">
          {([ ["list", "列表", "列表视图"], ["calendar", "7 天", "7 天视图"], ["month", "月", "月视图"] ] as const).map(([key, label, name]) => (
            <button key={key} type="button" className={segmentClass} aria-label={name} aria-pressed={viewMode === key}
              onClick={() => setViewMode(key)}>{label}</button>
          ))}
        </div>
      </div>

      {relation ? (
        <p className="mb-3 text-xs text-muted-foreground">
          两个账号<b>{relation.label}</b> · 默认策略「{relation.strategy}」。
          换策略或改答案到「平台账号」。
        </p>
      ) : null}

      {newOpen ? (
        <Card className="mb-4">
          <form id="new-topic-form" aria-label="新建选题" className="space-y-3" noValidate
            onSubmit={(e) => { e.preventDefault(); if (!creating) void onCreate(); }}>
          <div className="text-sm font-medium">新建选题</div>
          <div className="space-y-1">
            <label htmlFor="new-topic-title" className="text-xs font-medium text-fg">
              选题标题
            </label>
            <Input
              id="new-topic-title"
              autoFocus
              required
              placeholder="例如：为什么你的选题总在第一天就没人看"
              value={newTitle}
              onChange={(e) => {
                setNewTitle(e.target.value);
                if (newError && e.target.value.trim()) setNewError(null);
              }}
              aria-invalid={Boolean(newError)}
              aria-describedby={newError ? "new-topic-title-error" : undefined}
            />
            {newError ? (
              <p id="new-topic-title-error" role="alert" className="text-xs text-danger">
                {newError}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <label htmlFor="new-topic-angle" className="text-xs font-medium text-fg">
              切入点<span className="ml-1 font-normal text-muted-foreground">（可选）</span>
            </label>
            <Input
              id="new-topic-angle"
              placeholder="例如：从数据反推、从反常识切入"
              value={newAngle}
              onChange={(e) => setNewAngle(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setNewOpen(false)}>
              取消
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={creating}>
              {creating ? "创建中…" : "创建"}
            </Button>
          </div>
          </form>
        </Card>
      ) : null}

      {/*
        「找灵感」按辅助入口处理：选题池的主任务是管已有选题，所以默认收起，
        需要时再展开（热点广场是完整榜单，这里只是三条精选）。
      */}
      {!loading && !newOpen ? (
        <div className="mb-5 overflow-hidden rounded-xl border border-border/70 bg-card">
          <button
            type="button"
            onClick={() => setInspOpen((v) => !v)}
            aria-expanded={inspOpen}
            className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-2.5 text-left transition hover:bg-bg/50"
          >
            <span className="flex items-center gap-2 text-sm font-medium text-fg">
              <Lightbulb className="h-3.5 w-3.5 text-attention" />
              找灵感 · 今日三条精选
              <span className="text-[11px] font-normal text-muted-foreground">（辅助入口，展开查看）</span>
            </span>
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
              {inspOpen ? "收起" : "展开"}
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", inspOpen && "rotate-180")} />
            </span>
          </button>
          {inspOpen ? (
            <div className="border-t border-border/60 p-4">
              <InspirationSection onSent={() => void load()} />
            </div>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <CardGridSkeleton count={6} />
      ) : loadError ? (
        <Card className="space-y-3 p-6">
          <p role="alert" className="text-sm font-medium text-danger">选题加载失败</p>
          <p className="break-words text-xs text-muted-foreground">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => setReloadAttempt((value) => value + 1)}>
            重试加载
          </Button>
        </Card>
      ) : rows.length === 0 ? (
        <Card className="p-8 text-center space-y-3">
          <div className="text-sm font-medium text-fg">还没有任何选题</div>
          <div className="text-xs text-muted-foreground max-w-sm mx-auto">
            先去「热点广场」挑一条热点，点「送选题池」——上面「找灵感」里的 3 条可以直接送。
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setNewError(null);
                setNewOpen(true);
              }}
            >
              手动新建选题
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/topics/radar" })}
            >
              去热点广场
            </Button>
          </div>
        </Card>
      ) : (
        <div className="space-y-6">
          {/* 当前账号专属选题 */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
                <span>{spaceHasAccounts ? `${currentAccount.name} 的选题` : `${spaceLabel} · 还没有账号`}</span>
                <Badge tone="acct">{assigned.length}</Badge>
              </h2>
              {templateCount > 0 ? (
                <CheckField
                  checked={showTemplates}
                  onCheckedChange={setShowTemplates}
                  label={`显示历史模板 (${templateCount})`}
                  labelClassName="text-xs text-muted-foreground"
                />
              ) : null}
            </div>

            {assigned.length === 0 ? (
              <Card className="p-6 text-center text-sm text-muted-foreground">
                当前账号暂无专属选题。可以从下方公共选题认领，或点击右上角新建。
              </Card>
            ) : viewMode === "month" ? (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={(e) => void handleDrop(e)}
              >
                <div className="rounded-xl border border-border bg-card/40 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        aria-label="上个月"
                        onClick={() => setMonthCursor((c) => shiftMonth(c, -1))}
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </Button>
                      <span className="min-w-24 text-center text-sm font-medium tabular-nums">
                        {monthCursor.slice(0, 4)} 年 {Number(monthCursor.slice(5))} 月
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        aria-label="下个月"
                        onClick={() => setMonthCursor((c) => shiftMonth(c, 1))}
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      aria-label="回到本月"
                      onClick={() => setMonthCursor(localDateStr(new Date()).slice(0, 7))}
                    >
                      回到本月
                    </Button>
                  </div>
                  <div className="grid grid-cols-7 gap-1">
                    {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
                      <div key={d} className="pb-1 text-center text-[11px] font-medium text-muted-foreground">
                        周{d}
                      </div>
                    ))}
                    {monthGrid(monthCursor).map((date) => {
                      const dayTopics = assigned.filter((t) => t.plannedDate === date);
                      const shown = dayTopics.slice(0, 3);
                      return (
                        <MonthCell
                          key={date}
                          date={date}
                          inMonth={date.slice(0, 7) === monthCursor}
                          isToday={date === localDateStr(new Date())}
                          count={dayTopics.length}
                        >
                          {shown.map((t) => (
                            <MonthTopicChip key={t.id} topic={t} />
                          ))}
                          {dayTopics.length > shown.length ? (
                            <span className="px-0.5 text-[10px] text-muted-foreground">
                              +{dayTopics.length - shown.length} 条
                            </span>
                          ) : null}
                        </MonthCell>
                      );
                    })}
                  </div>
                  <UnscheduledZone topics={assigned.filter((t) => !t.plannedDate)} />
                </div>
              </DndContext>
            ) : viewMode === "calendar" ? (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={(e) => void handleDrop(e)}
              >
                <div className="flex gap-3 overflow-x-auto pb-2">
                  {nextDays(7).map((date) => {
                    const dayTopics = assigned.filter((t) => t.plannedDate === date);
                    return (
                      <CalendarColumn
                        key={date}
                        id={date}
                        label={dateLabel(date)}
                        count={dayTopics.length}
                      >
                        {dayTopics.map((t) => (
                          <CalendarTopicCard key={t.id} topic={t} />
                        ))}
                      </CalendarColumn>
                    );
                  })}
                  <CalendarColumn
                    id="unscheduled"
                    label="未排期"
                    count={assigned.filter((t) => !t.plannedDate).length}
                  >
                    {assigned
                      .filter((t) => !t.plannedDate)
                      .map((t) => (
                        <CalendarTopicCard key={t.id} topic={t} />
                      ))}
                  </CalendarColumn>
                </div>
              </DndContext>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {assigned.map((t) => renderCard(t, false))}
              </div>
            )}
          </div>

          {/* 其他平台账号的选题（仅「全部账号」视角）：空间级共享，跨账号可见 */}
          {scope === "space" && otherAssigned.length > 0 ? (
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
                <span>其他平台账号的选题</span>
                <Badge tone="muted">{otherAssigned.length}</Badge>
              </h2>
              {Array.from(new Set(otherAssigned.map((t) => t.accountId!))).map((aid) => {
                const list = otherAssigned.filter((t) => t.accountId === aid);
                return (
                  <div key={aid} className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">
                      {accountNameById.get(aid) ?? aid}
                    </div>
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                      {list.map((t) => renderCard(t, false))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {/* 未分配选题：独立分区分块展示，边界清晰 */}
          {unassigned.length > 0 ? (
            <div className="space-y-3 rounded-xl border border-dashed border-border/80 bg-bg/40 p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
                    <span>公共未分配选题</span>
                    <Badge tone="muted">{unassigned.length}</Badge>
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    尚未指定账号归属，空间内所有平台账号均可见，点击立项即可在当前账号立项
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {unassigned.map((t) => renderCard(t, true))}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* 一题多号立项弹窗：同一选题在多个平台账号各开一期 */}
      <Dialog open={multiOpen} onOpenChange={setMultiOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>一题多号立项</DialogTitle>
            <DialogDescription>
              {multiTopic
                ? `把「${multiTopic.title}」同时在多个平台账号各开一期，每期独立创作。`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            {accounts.map((a) => (
              <label
                key={a.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm transition hover:border-primary/40"
              >
                <input
                  type="checkbox"
                  checked={multiSelected.has(a.id)}
                  onChange={(e) => {
                    const next = new Set(multiSelected);
                    if (e.target.checked) next.add(a.id);
                    else next.delete(a.id);
                    setMultiSelected(next);
                    setMultiError(null);
                  }}
                />
                <span className="font-medium text-fg">{a.name}</span>
                <span className="text-xs text-muted-foreground">{a.platformLabel}</span>
              </label>
            ))}
          </div>
          <p className={cn("text-xs", multiSelected.size >= 2 ? "text-success" : "text-muted-foreground")}>
            已选 {multiSelected.size} 个，至少 2 个
          </p>
          {multiError ? (
            <p role="alert" className="text-xs text-danger">{multiError}</p>
          ) : null}
          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="outline" onClick={() => setMultiOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={multiBusy}
              onClick={() => void onLaunchMulti()}
            >
              {multiBusy ? "立项中…" : `立项 ${multiSelected.size} 期`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PageScroll>
  );
}
