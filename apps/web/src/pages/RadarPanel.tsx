import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeft,
  ArrowRight,
  EyeOff,
  GripVertical,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { Badge, Button, Card, Input } from "@/components/ui";
import { CheckField } from "@/components/ui/check-field";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SortableSourceCard,
  SortableSourceGrid,
  type SortableSourceDragProps,
} from "@/components/radar/SortableSourceGrid";
import { TopicAnalysisDrawer } from "@/components/TopicAnalysisDrawer";
import { api, type RadarItem, type RadarRunInfo, type RadarSource } from "@/lib/api";
import { cn } from "@/lib/cn";
import { applySourceOrder, useRadarSourceOrder } from "@/lib/useRadarOrder";
import { useWorkspace } from "@/state/workspace";

/**
 * 平台品牌色彩映射（对标宇宙第一工作台热点广场）
 */
export function getPlatformColor(sourceName: string): string {
  const name = sourceName.toLowerCase();
  if (name.includes("微博") || name.includes("weibo")) return "#E6162D";
  if (name.includes("知乎") || name.includes("zhihu")) return "#0066FF";
  if (name.includes("抖音") || name.includes("douyin")) return "#161823";
  if (name.includes("头条") || name.includes("toutiao")) return "#ED4040";
  if (name.includes("b站") || name.includes("bilibili")) return "#FB7299";
  if (name.includes("百度") || name.includes("baidu")) return "#2932E1";
  if (name.includes("贴吧") || name.includes("tieba")) return "#3385FF";
  if (name.includes("twitter") || name.includes("推特") || name.includes("出海")) return "#1DA1F2";
  if (name.includes("reddit")) return "#FF4500";
  if (name.includes("v2ex")) return "#778087";
  if (name.includes("hacker") || name.includes("hn")) return "#FF6600";
  if (name.includes("github")) return "#24292E";
  if (name.includes("36氪") || name.includes("虎嗅") || name.includes("rss")) return "#F26522";
  if (name.includes("tophub")) return "#FF5722";
  return "var(--primary)";
}

/** 不把原始 JSON / HTTP 状态码 / 英文栈暴露给用户 */
function formatError(e: unknown, fallback = "操作失败，请稍后重试"): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]" || text.startsWith("{") || text.startsWith("[")) {
    return fallback;
  }
  return text;
}

function formatUpdateTime(iso?: string | null): string {
  // 没有 run 数据时不能谎报「刚刚」，由调用方显示「尚未抓取」
  if (!iso) return "尚未抓取";
  const d = new Date(iso);
  const month = (d.getMonth() + 1).toString().padStart(2, "0");
  const day = d.getDate().toString().padStart(2, "0");
  const hour = d.getHours().toString().padStart(2, "0");
  const min = d.getMinutes().toString().padStart(2, "0");
  return `${month}/${day} ${hour}:${min}`;
}

export function RadarPanel({ onCount }: { onCount?: (n: number) => void } = {}) {
  const { account, currentAccount, currentSpace } = useWorkspace();
  const navigate = useNavigate();
  const [threshold, setThreshold] = useState(6.5);
  const [draftThreshold, setDraftThreshold] = useState(6.5);
  const [onlyPassed, setOnlyPassed] = useState(false);
  const [items, setItems] = useState<RadarItem[]>([]);
  const [sources, setSources] = useState<RadarSource[]>([]);
  const [activePlatform, setActivePlatform] = useState<string>("all");
  /** 领域频道：all = 全部，其余见 channels（消费生活/短视频/商业财经/科技数码/海外前沿） */
  const [activeChannel, setActiveChannel] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [total, setTotal] = useState(0);
  const [passed, setPassed] = useState(0);
  const [run, setRun] = useState<RadarRunInfo>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [refreshingSource, setRefreshingSource] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showThresholdConfig, setShowThresholdConfig] = useState(false);
  /** 抓取失败保留在页内（含失败源），不再只靠一闪而过的 toast */
  const [fetchError, setFetchError] = useState<{ message: string; sources: string[] } | null>(null);

  /**
   * 正在看「选题分析」抽屉的条目 id（null = 抽屉关闭）。
   * 存 id 而不是整个 RadarItem：条目对象每次打分/收藏都会换引用，
   * 直接存对象会让父组件连带 22 张卡片全量重渲染。
   */
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);

  /** 由 id 派生当前条目；条目被忽略移除时自动关闭抽屉，不会拿到 undefined */
  const analyzingItem = useMemo(
    () => (analyzingId ? (items.find((x) => x.id === analyzingId) ?? null) : null),
    [items, analyzingId],
  );

  /** 稳定引用：抽屉内部把它放进 ref，不作为 effect 依赖 */
  const handleAnalyze = useCallback((item: RadarItem) => setAnalyzingId(item.id), []);
  const handleCloseAnalysis = useCallback(() => setAnalyzingId(null), []);
  const handleScored = useCallback((updated: RadarItem) => {
    // 只更新列表里的这一条；抽屉的 item 由 analyzingId 派生，无需再写一次状态
    setItems((list) => list.map((x) => (x.id === updated.id ? updated : x)));
  }, []);
  const { sourceOrder, hasCustomOrder, setSourceOrder, resetSourceOrder } =
    useRadarSourceOrder(account);

  /**
   * 竞态保护：切账号时旧账号的请求可能后到，会把新账号的热点覆盖掉。
   * 用 ref 记录「当前正在加载的账号」，响应回来时若账号已变则丢弃。
   */
  const loadAccountRef = useRef(account);

  /**
   * 把「当前列表条数」上报给融合页的 Tab。
   * 用 ref 传回调：若直接进依赖数组，父组件每次渲染都会触发一次全量重拉。
   */
  const onCountRef = useRef(onCount);
  useEffect(() => {
    onCountRef.current = onCount;
  }, [onCount]);
  useEffect(() => {
    onCountRef.current?.(items.length);
  }, [items.length]);

  const load = useCallback(async () => {
    const forAccount = account;
    const forSpace = currentSpace?.id;
    const loadKey = `${forAccount}:${forSpace ?? ""}`;
    loadAccountRef.current = loadKey;
    const [settings, list, runInfo, srcRes] = await Promise.all([
      api.radarSettings(forAccount),
      api.radarItems(forAccount, { includeBelow: true, limit: 400, workspaceId: forSpace }),
      api.radarRun(forAccount),
      api.radarSources(),
    ]);
    if (loadAccountRef.current !== loadKey) return;
    setThreshold(settings.threshold);
    setDraftThreshold(settings.threshold);
    setItems(list.items);
    setTotal(list.total);
    setPassed(list.passed);
    setRun(runInfo.run);
    setSources(srcRes.sources);
  }, [account, currentSpace?.id]);

  const sourceIdByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sources) map.set(s.name, s.id);
    return map;
  }, [sources]);

  // 按平台统计分布（受「仅看高分」开关影响，保证胶囊计数与列表一致）
  const visiblePool = useMemo(() => {
    if (!onlyPassed) return items;
    return items.filter(
      (it) => it.starred || (it.score != null && it.score >= threshold),
    );
  }, [items, onlyPassed, threshold]);

  // 领域频道：把 8 个 category 归并成 5 个可读分组。
  // 数据源从 17 个扩到 20+ 后，一排平台胶囊会折成好几行占满首屏，
  // 先用频道收窄再选平台，才是可扩展的导航方式。
  const sourceCategoryByName = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const s of sources) map.set(s.name, s.category ?? null);
    return map;
  }, [sources]);

  const channelOfCategory = (category: string | null): string => {
    switch (category) {
      case "consumer-exposure":
      case "consumer-psychology":
      case "daily-life-trends":
        return "消费生活";
      case "short-video-trends":
        return "短视频";
      case "industry-insights":
        return "商业财经";
      case "digital-lifestyle":
      case "tech-community":
        return "科技数码";
      case "tech-frontier":
        return "海外前沿";
      default:
        return "其他";
    }
  };

  const channels = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of visiblePool) {
      const ch = channelOfCategory(sourceCategoryByName.get(it.sourceName) ?? null);
      map.set(ch, (map.get(ch) ?? 0) + 1);
    }
    const order = ["消费生活", "短视频", "商业财经", "科技数码", "海外前沿", "其他"];
    return order
      .filter((ch) => map.has(ch))
      .map((ch) => ({ name: ch, count: map.get(ch) ?? 0 }));
  }, [visiblePool, sourceCategoryByName]);

  const effectiveOrder = useMemo(() => {
    if (sourceOrder && sourceOrder.length > 0) return sourceOrder;
    return sources.map((s) => s.name);
  }, [sourceOrder, sources]);

  // 选中频道后，平台胶囊只保留该频道下的源，避免一次性平铺 20+ 个
  const poolInChannel = useMemo(() => {
    if (activeChannel === "all") return visiblePool;
    return visiblePool.filter(
      (it) => channelOfCategory(sourceCategoryByName.get(it.sourceName) ?? null) === activeChannel,
    );
  }, [visiblePool, activeChannel, sourceCategoryByName]);

  const platforms = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of poolInChannel) {
      map.set(it.sourceName, (map.get(it.sourceName) ?? 0) + 1);
    }
    const raw = Array.from(map.entries()).map(([name, count]) => ({ name, count }));
    return applySourceOrder(raw, effectiveOrder, (p) => p.name);
  }, [poolInChannel, effectiveOrder]);

  // 综合过滤：频道 + 平台 + 关键词搜索
  const filteredItems = useMemo(() => {
    let result = poolInChannel;
    if (activePlatform !== "all") {
      result = result.filter((it) => it.sourceName === activePlatform);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter(
        (it) =>
          it.title.toLowerCase().includes(q) ||
          (it.summary && it.summary.toLowerCase().includes(q)) ||
          (it.excerpt && it.excerpt.toLowerCase().includes(q)),
      );
    }
    return result;
  }, [poolInChannel, activePlatform, searchQuery]);

  // 切频道时清掉已选的平台，否则会停留在别的频道的平台筛选上出现空列表
  useEffect(() => {
    setActivePlatform("all");
  }, [activeChannel]);

  useEffect(() => {
    setLoading(true);
    void load()
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [load]);

  const onRun = async () => {
    setRunning(true);
    setFetchError(null);
    try {
      // 全量热榜 + 按需打分：抓取阶段跳过全量 LLM 打分，节省 Token 且秒级入库
      const r = await api.runRadar({ account, score: false });
      if (r.status === "failure") {
        // 失败源与中文原因留在页内，不再把后端 error 原文直接弹给用户
        const failedSources = r.sources
          .filter((s) => s.status === "failure" || s.error)
          .map((s) => s.name);
        const message =
          "全网抓取未完成，部分数据源暂时不可用。可稍后重试，也可在对应平台卡片单独刷新。";
        setFetchError({ message, sources: failedSources });
        toast.error(message);
      } else {
        // 冷却跳过的源要明确告知，否则用户会以为「抓了但没新内容」
        const skipped = r.sources.filter((s) => s.status === "skipped");
        const base = `全网抓取 ${r.fetched} 条 → 合并 ${r.afterTopicDedup} 个事件`;
        if (skipped.length) {
          toast.success(
            `${base}；跳过 ${skipped.length} 个刚抓取过的源（可在单卡点刷新强制拉新）`,
          );
        } else {
          toast.success(`${base}（按需打分模式，零模型消耗）`);
        }
      }
      await load();
    } catch (e) {
      const message = formatError(e, "抓取失败，请稍后重试");
      setFetchError({ message, sources: [] });
      toast.error(message);
    } finally {
      setRunning(false);
    }
  };

  /** 单平台列级刷新（只抓该源，跳过全量打分） */
  const onRefreshSource = async (sourceName: string) => {
    const sourceId = sourceIdByName.get(sourceName);
    if (!sourceId) {
      toast.error(`未找到「${sourceName}」对应的订阅源配置`);
      return;
    }
    setRefreshingSource(sourceName);
    setFetchError(null);
    try {
      const r = await api.runRadar({
        account,
        onlySourceIds: [sourceId],
        score: false,
      });
      const entry = r.sources[0];
      if (entry?.status === "failure") {
        const message = `「${sourceName}」刷新失败，该数据源暂时不可用。可稍后重试其他源后再单独刷新。`;
        setFetchError({ message, sources: [sourceName] });
        toast.error(message);
      } else {
        toast.success(`${sourceName} 已刷新，抓到 ${entry?.count ?? r.fetched} 条`);
      }
      await load();
    } catch (e) {
      const message = formatError(e, `「${sourceName}」刷新失败，请稍后重试`);
      setFetchError({ message, sources: [sourceName] });
      toast.error(message);
    } finally {
      setRefreshingSource(null);
    }
  };

  /** 复制标题 */
  const onCopy = async (item: RadarItem) => {
    try {
      await navigator.clipboard.writeText(item.title);
      toast.success("标题已复制，可以贴到别处用");
    } catch {
      toast.error("浏览器不允许写剪贴板，请手动选中复制");
    }
  };

  /** 收藏 / 取消收藏 */
  const onStar = async (item: RadarItem) => {
    const next = !item.starred;
    setItems((list) =>
      list.map((x) => (x.id === item.id ? { ...x, starred: next } : x)),
    );
    try {
      await api.starRadarItem(item.id, next);
      toast.success(next ? "已收藏（不受门槛与忽略限制）" : "已取消收藏");
      await load();
    } catch (e) {
      setItems((list) =>
        list.map((x) => (x.id === item.id ? { ...x, starred: !next } : x)),
      );
      toast.error(formatError(e));
    }
  };

  /** 忽略（当天不再显示；已收藏项不受影响） */
  const onIgnore = async (item: RadarItem) => {
    if (item.starred) {
      toast("已收藏的热点不会因忽略而隐藏，如需移除请先取消收藏");
      return;
    }
    setBusyId(item.id);
    try {
      await api.ignoreRadarItem(item.id);
      setItems((list) => list.filter((x) => x.id !== item.id));
      toast.success("已忽略，今天不再显示");
    } catch (e) {
      toast.error(formatError(e));
    } finally {
      setBusyId(null);
    }
  };

  const onThresholdCommit = async (value: number) => {
    try {
      const r = await api.saveRadarSettings({ account, threshold: value });
      setThreshold(r.threshold);
      toast.success(`门槛已调整为 ${r.threshold} 分`);
      await load();
    } catch (e) {
      toast.error(formatError(e, "门槛保存失败，请稍后重试"));
    }
  };

  /** 鼠标/触摸/键盘/失焦共用同一提交口径，并避免同一次调整重复保存 */
  const committedThreshold = useRef(draftThreshold);
  const commitThresholdFrom = (value: number) => {
    if (!Number.isFinite(value) || value === committedThreshold.current) return;
    committedThreshold.current = value;
    void onThresholdCommit(value);
  };

  const onSend = async (item: RadarItem, opts?: { angle?: string }) => {
    setBusyId(item.id);
    try {
      const r = await api.sendRadarItem(item.id, opts);
      toast.success(r.created ? "已送进选题池（备用）" : "已更新选题池切入方向");
      await load();
    } catch (e) {
      toast.error(formatError(e));
    } finally {
      setBusyId(null);
    }
  };

  const onLaunch = async (
    item: RadarItem,
    opts?: { direction?: string; angle?: string },
  ) => {
    setBusyId(item.id);
    try {
      const r = await api.launchRadarItem(item.id, account, opts);
      toast.success(r.notes[0] ?? "已直接立项");
      setAnalyzingId(null);
      await load();
      if (r.projectId) await navigate({ to: "/projects/$projectId", params: { projectId: r.projectId } });
    } catch (e) {
      toast.error(formatError(e));
    } finally {
      setBusyId(null);
    }
  };

  const accountLabel = currentAccount.name;

  return (
    <div className="space-y-4">
      {/* 顶部大 Header 卡片（对标宇宙第一工作台 02-hotspots.png） */}
      <Card className="rounded-2xl border-border bg-card p-5 space-y-4 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-fg flex items-center gap-2">
              <span>热点广场</span>
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              浏览各平台热榜，找到值得写的下一篇。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* 平台数与更新时间 */}
            <div className="text-xs text-muted-foreground flex items-center gap-2 mr-1">
              {run ? (
                <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              ) : null}
              <span>{platforms.length} 个平台</span>
              <span className="text-border">•</span>
              <span>{run ? `更新于 ${formatUpdateTime(run.finishedAt)}` : "尚未抓取"}</span>
            </div>

            {hasCustomOrder ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  resetSourceOrder();
                  toast.success("已恢复数据源默认排序");
                }}
                className="h-8 rounded-lg text-xs gap-1.5 border-border bg-bg/50 hover:bg-bg"
                title="恢复数据源卡片默认顺序"
                aria-label="重置数据源卡片排序"
              >
                <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
                <span>重置排序</span>
              </Button>
            ) : null}

            {/* 紧凑微型筛选控制器按钮 */}
            <div className="relative">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowThresholdConfig((v) => !v)}
                className="h-8 rounded-lg text-xs gap-1.5 border-border bg-bg/50 hover:bg-bg"
                title="全量热榜与高分筛选设置"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                <span>{onlyPassed ? `只看及格的 ≥${threshold}` : "全量热榜"}</span>
              </Button>

              {/* 展开的微型筛选浮层 */}
              {showThresholdConfig ? (
                <div className="absolute right-0 top-full mt-2 z-40 w-64 rounded-xl border border-border bg-card p-3 shadow-xl backdrop-blur-md space-y-2.5 animate-in fade-in zoom-in-95 duration-150">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-fg">{accountLabel}及格线</span>
                    <span className="font-mono font-bold text-primary tabular-nums">{draftThreshold} 分</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    AI 给每条热点打 0–10 分，低于 {draftThreshold} 分的先不显示。拉到 0 可以看全部。
                  </p>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={0.5}
                    value={draftThreshold}
                    onChange={(e) => setDraftThreshold(Number(e.target.value))}
                    onMouseUp={(e) => commitThresholdFrom(Number(e.currentTarget.value))}
                    onTouchEnd={(e) => commitThresholdFrom(Number(e.currentTarget.value))}
                    onKeyUp={(e) => commitThresholdFrom(Number(e.currentTarget.value))}
                    onBlur={(e) => commitThresholdFrom(Number(e.currentTarget.value))}
                    aria-label="及格线，方向键调整后自动保存"
                    className="h-1.5 w-full accent-[var(--primary)] cursor-pointer"
                  />
                  <div className="flex items-center justify-between border-t border-border/60 pt-2 text-xs">
                    <CheckField
                      checked={onlyPassed}
                      onCheckedChange={setOnlyPassed}
                      label="只看达到及格线的"
                      labelClassName="text-muted-foreground hover:text-fg"
                    />
                    <span className="text-[11px] text-muted-foreground">
                      已评高分 <b>{passed}</b> / {total}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>

            {/* 立即抓取按钮 */}
            <Button
              size="sm"
              variant="primary"
              disabled={running}
              onClick={() => void onRun()}
              className="h-8 rounded-lg text-xs font-medium px-3.5 shadow-xs"
              title="抓取全网热榜（按需打分模式，不消耗模型额度）"
            >
              {running ? "抓取中…" : "立即抓取"}
            </Button>
          </div>
        </div>

        {/* 搜索框与自适应弹性流式平台过滤 Tabs */}
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3.5 border-t border-border/60 pt-3">
          {/* 左侧搜索框 */}
          <div className="relative w-full lg:w-64 xl:w-72 shrink-0">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground/70" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜热点关键词..."
              aria-label="搜索热点关键词"
              className="pl-9 h-9 text-xs rounded-xl bg-bg/50 border-border focus:bg-card shadow-2xs"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="清除搜索关键词"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-2.5 text-xs text-muted-foreground hover:text-fg cursor-pointer p-0.5"
              >
                ✕
              </button>
            ) : null}
          </div>

          {/* 右侧：先领域频道、后平台，两级收窄，避免 20+ 源把顶栏撑成多行 */}
          <div className="flex-1 flex flex-col gap-2 min-w-0">
            {/* 第一级：领域频道（数据源变多后，先按领域圈定范围） */}
            {channels.length > 1 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground/70 mr-0.5">领域</span>
                <button
                  type="button"
                  onClick={() => setActiveChannel("all")}
                  className={cn(
                    "rounded-md px-2 py-0.5 text-[11px] font-medium transition cursor-pointer border",
                    activeChannel === "all"
                      ? "border-primary/40 bg-primary-subtle text-primary font-semibold"
                      : "border-border/70 bg-bg/60 text-muted-foreground hover:bg-bg hover:text-fg",
                  )}
                >
                  全部领域
                </button>
                {channels.map((ch) => (
                  <button
                    key={ch.name}
                    type="button"
                    onClick={() => setActiveChannel(ch.name)}
                    className={cn(
                      "rounded-md px-2 py-0.5 text-[11px] font-medium transition cursor-pointer border tabular-nums",
                      activeChannel === ch.name
                        ? "border-primary/40 bg-primary-subtle text-primary font-semibold"
                        : "border-border/70 bg-bg/60 text-muted-foreground hover:bg-bg hover:text-fg",
                    )}
                  >
                    {ch.name} {ch.count}
                  </button>
                ))}
              </div>
            ) : null}

            {/* 第二级：平台胶囊（只列当前频道内的源） */}
            <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setActivePlatform("all")}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer flex items-center gap-1.5",
                activePlatform === "all"
                  ? "bg-primary text-primary-foreground shadow-xs font-semibold"
                  : "bg-bg/80 text-muted-foreground hover:bg-bg hover:text-fg border border-border/80",
              )}
            >
              <span>全部</span>
              <span
                className={cn(
                  "text-[11px] tabular-nums",
                  activePlatform === "all" ? "text-white/80" : "text-muted-foreground",
                )}
              >
                {poolInChannel.length}
              </span>
            </button>
            {platforms.map((p) => {
              const active = activePlatform === p.name;
              const color = getPlatformColor(p.name);
              return (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => setActivePlatform(p.name)}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap",
                    active
                      ? "bg-primary text-primary-foreground shadow-xs font-semibold"
                      : "bg-bg/80 text-muted-foreground hover:bg-bg hover:text-fg border border-border/80",
                  )}
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <span>{p.name}</span>
                  <span
                    className={cn(
                      "text-[11px] tabular-nums",
                      active ? "text-white/80" : "text-muted-foreground",
                    )}
                  >
                    {p.count}
                  </span>
                </button>
              );
            })}
            </div>
          </div>
        </div>
      </Card>

      {fetchError ? (
        <div role="alert" className="mb-4 space-y-2 rounded-xl border border-danger/40 bg-danger/5 p-4 text-xs text-danger">
          <p className="text-sm font-medium">抓取失败</p>
          <p className="break-words text-muted-foreground">{fetchError.message}</p>
          {fetchError.sources.length ? (
            <p className="text-muted-foreground">
              失败数据源：{fetchError.sources.join("、")}。可到对应平台卡片单独点刷新重试。
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" variant="outline" disabled={running} onClick={() => void onRun()}>
              {running ? "重试中…" : "重试抓取"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setFetchError(null)}>
              关闭
            </Button>
          </div>
        </div>
      ) : null}

      {/* 响应式看板网格：默认全部 3 列，选中分类后单列满屏 */}
      {loading ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">正在加载全网热点…</Card>
      ) : filteredItems.length === 0 ? (
        <Card className="p-8 text-center space-y-1.5 text-sm text-muted-foreground">
          <div className="font-medium text-fg">
            {searchQuery
              ? `未找到包含「${searchQuery}」的相关热点。`
              : activePlatform !== "all"
                ? `「${activePlatform}」暂无数据。`
                : "当前暂无符合条件的热点。"}
          </div>
          <div className="text-xs">
            {onlyPassed
              ? "可点击右上角「立即抓取」刷新全网热榜，或在筛选里把及格线调低。"
              : "还没有抓到热点。点击右上角「立即抓取」，约 40 秒抓完 21 个平台的今日热榜（免费，不用模型）。"}
          </div>
        </Card>
      ) : (
        <PlatformBoard
          items={filteredItems}
          allSourceNames={platforms.map((p) => p.name)}
          isSinglePlatform={activePlatform !== "all"}
          sourceOrder={effectiveOrder}
          onReorderSources={setSourceOrder}
          threshold={threshold}
          busyId={busyId}
          refreshingSource={refreshingSource}
          sourceIdByName={sourceIdByName}
          onRefreshSource={onRefreshSource}
          onAnalyze={handleAnalyze}
          onSend={onSend}
          onLaunch={onLaunch}
          onStar={onStar}
          onIgnore={onIgnore}
          onCopy={onCopy}
        />
      )}

      {/* 选题分析抽屉（与参考站保持一致，从右侧滑出） */}
      {analyzingItem ? (
        <TopicAnalysisDrawer
          item={analyzingItem}
          onClose={handleCloseAnalysis}
          onSend={(opts) => void onSend(analyzingItem, opts)}
          onLaunch={(opts) => void onLaunch(analyzingItem, opts)}
          onScored={handleScored}
          busy={busyId === analyzingItem.id}
        />
      ) : null}
    </div>
  );
}

/**
 * 热点卡片看板：默认 3 列网格排布（支持按数据源卡片整体拖拽排序），选中单平台后满屏通栏
 */
const BOARD_COLLAPSED = 6;

function PlatformBoard({
  items,
  allSourceNames,
  isSinglePlatform = false,
  sourceOrder,
  onReorderSources,
  threshold,
  busyId,
  refreshingSource,
  sourceIdByName,
  onRefreshSource,
  onAnalyze,
  onSend,
  onLaunch,
  onStar,
  onIgnore,
  onCopy,
}: {
  items: RadarItem[];
  allSourceNames: string[];
  isSinglePlatform?: boolean;
  sourceOrder?: string[];
  onReorderSources: (nextOrder: string[]) => void;
  threshold: number;
  busyId: string | null;
  refreshingSource: string | null;
  sourceIdByName: Map<string, string>;
  onRefreshSource: (sourceName: string) => void;
  onAnalyze: (item: RadarItem) => void;
  onSend: (item: RadarItem, opts?: { angle?: string }) => void;
  onLaunch: (item: RadarItem, opts?: { direction?: string; angle?: string }) => void;
  onStar: (item: RadarItem) => void;
  onIgnore: (item: RadarItem) => void;
  onCopy: (item: RadarItem) => void;
}) {
  // 按平台源名称分组，内部条目严格按「最新批次 + 排名升序」排列（不再支持条目的拖拽排序）
  const groups = useMemo(() => {
    const map = new Map<string, RadarItem[]>();
    for (const it of items) {
      const list = map.get(it.sourceName);
      if (list) list.push(it);
      else map.set(it.sourceName, [it]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        const dayA = a.fetchedAt.slice(0, 13);
        const dayB = b.fetchedAt.slice(0, 13);
        if (dayA !== dayB) return dayB.localeCompare(dayA);
        return (a.rank ?? 9999) - (b.rank ?? 9999);
      });
    }
    const entries = Array.from(map.entries());
    return applySourceOrder(entries, sourceOrder, ([name]) => name);
  }, [items, sourceOrder]);

  const sourceNames = useMemo(() => groups.map(([name]) => name), [groups]);
  const single = isSinglePlatform || groups.length <= 1;

  // 若处于搜索或筛选状态只可见部分数据源，按当前完整序列将重排结果插回对应槽位，避免打乱不可见数据源
  const handleReorder = useCallback(
    (nextVisibleOrder: string[]) => {
      const base =
        allSourceNames.length > 0
          ? applySourceOrder(allSourceNames, sourceOrder, (n) => n)
          : sourceOrder ?? [];
      if (base.length === 0) {
        onReorderSources(nextVisibleOrder);
        return;
      }
      const visibleSet = new Set(nextVisibleOrder);
      let cursor = 0;
      const merged = base.map((name) =>
        visibleSet.has(name) ? (nextVisibleOrder[cursor++] ?? name) : name,
      );
      while (cursor < nextVisibleOrder.length) {
        const rest = nextVisibleOrder[cursor++];
        if (rest && !merged.includes(rest)) merged.push(rest);
      }
      onReorderSources(merged);
    },
    [allSourceNames, sourceOrder, onReorderSources],
  );

  // 单点移位（WCAG 2.2 AA：为拖拽提供单点与键盘按钮替代）
  const moveSource = useCallback(
    (sourceName: string, delta: -1 | 1) => {
      const idx = sourceNames.indexOf(sourceName);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= sourceNames.length) return;
      const next = [...sourceNames];
      const [moved] = next.splice(idx, 1);
      if (!moved) return;
      next.splice(target, 0, moved);
      handleReorder(next);
    },
    [sourceNames, handleReorder],
  );

  return (
    <SortableSourceGrid
      sourceNames={sourceNames}
      disabled={single}
      onReorder={handleReorder}
      className={cn(
        "w-full items-start",
        single
          ? "flex flex-col gap-4"
          : "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5",
      )}
      renderOverlay={(activeName) => {
        const found = groups.find(([n]) => n === activeName);
        if (!found) return null;
        const [, list] = found;
        const color = getPlatformColor(activeName);
        return (
          <div className="overflow-hidden rounded-2xl bg-card">
            <div className="flex items-center justify-between border-b border-border/80 bg-primary-subtle/35 px-3.5 py-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
                  <GripVertical className="h-4 w-4" />
                </span>
                <span
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: color }}
                />
                <span className="truncate text-sm font-bold text-fg">{activeName}</span>
              </div>
              <span className="text-xs font-medium text-primary tabular-nums shrink-0">
                {list.length} 条
              </span>
            </div>
            <div className="divide-y divide-border/50 px-3.5 py-1.5">
              {list.slice(0, 3).map((it, i) => (
                <div key={it.id} className="flex min-w-0 items-center gap-2 py-2 text-xs text-fg/85">
                  <span className="w-4 shrink-0 text-[11px] font-mono text-muted-foreground">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{it.title}</span>
                </div>
              ))}
              {list.length > 3 ? (
                <div className="py-1.5 text-[11px] text-muted-foreground">
                  还有 {list.length - 3} 条热点…
                </div>
              ) : null}
            </div>
          </div>
        );
      }}
    >
      {groups.map(([sourceName, list], index) => (
        <SortableSourceCard key={sourceName} id={sourceName} disabled={single}>
          {(drag) => (
            <PlatformColumn
              sourceName={sourceName}
              list={list}
              isFullWidth={single}
              canMovePrev={!single && index > 0}
              canMoveNext={!single && index < groups.length - 1}
              onMovePrev={() => moveSource(sourceName, -1)}
              onMoveNext={() => moveSource(sourceName, 1)}
              drag={drag}
              threshold={threshold}
              busyId={busyId}
              canRefresh={sourceIdByName.has(sourceName)}
              refreshing={refreshingSource === sourceName}
              onRefresh={() => onRefreshSource(sourceName)}
              onAnalyze={onAnalyze}
              onSend={onSend}
              onLaunch={onLaunch}
              onStar={onStar}
              onIgnore={onIgnore}
              onCopy={onCopy}
            />
          )}
        </SortableSourceCard>
      ))}
    </SortableSourceGrid>
  );
}

/**
 * 单个数据源卡片（支持整卡拖拽调整顺序，卡片内条目不可拖拽）
 */
function PlatformColumn({
  sourceName,
  list,
  isFullWidth = false,
  canMovePrev = false,
  canMoveNext = false,
  onMovePrev,
  onMoveNext,
  drag,
  threshold,
  busyId,
  canRefresh,
  refreshing,
  onRefresh,
  onAnalyze,
  onSend,
  onLaunch,
  onStar,
  onIgnore,
  onCopy,
}: {
  sourceName: string;
  list: RadarItem[];
  isFullWidth?: boolean;
  canMovePrev?: boolean;
  canMoveNext?: boolean;
  onMovePrev?: () => void;
  onMoveNext?: () => void;
  drag: SortableSourceDragProps;
  threshold: number;
  busyId: string | null;
  canRefresh: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onAnalyze: (item: RadarItem) => void;
  onSend: (item: RadarItem, opts?: { angle?: string }) => void;
  onLaunch: (item: RadarItem, opts?: { direction?: string; angle?: string }) => void;
  onStar: (item: RadarItem) => void;
  onIgnore: (item: RadarItem) => void;
  onCopy: (item: RadarItem) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [batchOffset, setBatchOffset] = useState(0);
  const color = getPlatformColor(sourceName);
  const { handleProps, isDragging, isAnyDragging, HandleIcon } = drag;
  const sortableEnabled = !isFullWidth;

  // 该卡片自己的最新采集时间（各源冷却不同，不能用全局 run 时间代替）
  const latestFetchedAt = useMemo(() => {
    let max: string | null = null;
    for (const it of list) {
      if (!max || it.fetchedAt > max) max = it.fetchedAt;
    }
    return max;
  }, [list]);
  const relativeUpdated = useMemo(() => {
    if (!latestFetchedAt) return "未采集";
    const diff = Date.now() - new Date(latestFetchedAt).getTime();
    if (!Number.isFinite(diff) || diff < 0) return "刚刚";
    const min = Math.floor(diff / 60_000);
    if (min < 1) return "刚刚";
    if (min < 60) return `${min}分钟前`;
    const hour = Math.floor(min / 60);
    if (hour < 24) return `${hour}小时前`;
    return `${Math.floor(hour / 24)}天前`;
  }, [latestFetchedAt]);

  const safeOffset = batchOffset >= list.length ? 0 : batchOffset;
  const visible = showAll
    ? list
    : list.slice(safeOffset, safeOffset + BOARD_COLLAPSED);
  const remainingCount = Math.max(0, list.length - visible.length);
  const hasMore = list.length > BOARD_COLLAPSED;

  const onNextBatch = () => {
    setShowAll(false);
    setBatchOffset((prev) => {
      const next = prev + BOARD_COLLAPSED;
      return next >= list.length ? 0 : next;
    });
  };

  return (
    <section
      className={cn(
        "group/card flex flex-col rounded-2xl border bg-card shadow-xs overflow-hidden w-full transition-[border-color,box-shadow] duration-150",
        isAnyDragging && !isDragging
          ? "border-border/80 hover:border-primary/40"
          : "border-border hover:border-border/90 hover:shadow-md",
      )}
    >
      {/* 列头 Header：左侧显式拖拽手柄（仅此处可发起拖拽），中间为平台标题，右侧为计数、刷新与排序菜单 */}
      <header className="flex items-center justify-between gap-1.5 border-b border-border/80 px-3 py-2.5 bg-card">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {sortableEnabled ? (
            <button
              type="button"
              {...(handleProps as Record<string, unknown>)}
              aria-label={`拖拽调整「${sourceName}」卡片顺序（支持空格拾起与方向键移动）`}
              title="按住拖拽调整数据源排序（支持键盘方向键）"
              className={cn(
                "flex h-9 w-9 md:h-6 md:w-5 shrink-0 touch-none items-center justify-center rounded-md border border-transparent",
                "text-muted-foreground/75 transition-colors cursor-grab select-none",
                "hover:border-border/70 hover:bg-bg hover:text-fg",
                "focus-visible:border-primary focus-visible:bg-primary-subtle focus-visible:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                "active:cursor-grabbing active:bg-primary-subtle active:text-primary",
              )}
            >
              <HandleIcon className="h-4 w-4 md:h-3.5 md:w-3.5" />
            </button>
          ) : null}
          <span
            className="h-2 w-2 rounded-full shrink-0"
            style={{ backgroundColor: color }}
          />
          <span
            className={cn(
              "text-sm font-bold text-fg tracking-tight truncate",
              isFullWidth ? "text-base" : "min-w-0",
            )}
            title={sourceName}
          >
            {sourceName}
          </span>
        </div>

        <div className="flex items-center gap-2 md:gap-1 shrink-0">
          {/* 该卡片自己的最新采集时间：源一多，全局时间会误导「这条是刚抓的」 */}
          <span
            className="text-[11px] text-muted-foreground/70 font-normal whitespace-nowrap hidden md:inline"
            title={latestFetchedAt ? `最近采集：${latestFetchedAt}` : "尚未采集"}
          >
            {relativeUpdated}
          </span>
          <span className="text-[11px] text-muted-foreground font-medium tabular-nums whitespace-nowrap pr-0.5">
            {list.length}条
          </span>
          {canRefresh ? (
            <button
              type="button"
              disabled={refreshing}
              onClick={onRefresh}
              aria-label={`仅刷新「${sourceName}」`}
              title={`仅刷新「${sourceName}」`}
              className="flex h-9 w-9 md:h-6 md:w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-bg hover:text-primary transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={cn("h-4 w-4 md:h-3.5 md:w-3.5", refreshing && "animate-spin text-primary")} />
            </button>
          ) : null}
          {/* 单点前移/后移替代菜单（WCAG 2.2 AA：不挤压标题，同时满足单点与移动端操作） */}
          {sortableEnabled ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={`调整「${sourceName}」排序`}
                    title="调整卡片顺序"
                    className="flex h-9 w-9 md:h-6 md:w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-bg hover:text-fg transition cursor-pointer"
                  >
                    <MoreHorizontal className="h-4 w-4 md:h-3.5 md:w-3.5" />
                  </button>
                }
              />
              <DropdownMenuContent align="end" className="w-36">
                <DropdownMenuItem disabled={!canMovePrev} onClick={onMovePrev}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>前移一位</span>
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!canMoveNext} onClick={onMoveNext}>
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>后移一位</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>

      {/* 卡片内部条目列表：纯展示与操作，不可拖拽排序 */}
      <div className="divide-y divide-border/60">
        {visible.map((item) => (
          <RadarCard
            key={item.id}
            item={item}
            isFullWidth={isFullWidth}
            threshold={threshold}
            busy={busyId === item.id}
            onAnalyze={() => onAnalyze(item)}
            onSend={() => onSend(item)}
            onLaunch={() => onLaunch(item)}
            onStar={() => onStar(item)}
            onIgnore={() => onIgnore(item)}
            onCopy={() => onCopy(item)}
          />
        ))}
      </div>

      {/* 列底 Footer：剩余条数 + 换一批 + 展开全部 + 单列刷新 */}
      {hasMore || canRefresh ? (
        <footer className="border-t border-border/70 px-4 py-2.5 bg-bg/30 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            {showAll
              ? `已展示全部 ${list.length} 条`
              : hasMore
                ? `还有 ${remainingCount} 条`
                : `共 ${list.length} 条`}
          </span>
          <div className="flex items-center gap-3">
            {hasMore && !showAll ? (
              <button
                type="button"
                className="font-medium text-muted-foreground hover:text-primary transition cursor-pointer"
                onClick={onNextBatch}
              >
                换一批
              </button>
            ) : null}
            {hasMore ? (
              <button
                type="button"
                className="font-medium text-fg hover:text-primary transition cursor-pointer"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? "收起" : "展开全部"}
              </button>
            ) : null}
            {canRefresh ? (
              <button
                type="button"
                disabled={refreshing}
                className="font-medium text-muted-foreground hover:text-primary transition cursor-pointer disabled:opacity-50"
                onClick={onRefresh}
              >
                {refreshing ? "刷新中…" : "刷新"}
              </button>
            ) : null}
          </div>
        </footer>
      ) : null}
    </section>
  );
}

/**
 * 单条热点卡片（两层极简结构，支持多列与满屏自适应，含状态标识与忽略降噪）
 */
function RadarCard({
  item,
  isFullWidth = false,
  threshold,
  busy,
  onAnalyze,
  onLaunch,
  onStar,
  onIgnore,
  onCopy,
}: {
  item: RadarItem;
  isFullWidth?: boolean;
  threshold: number;
  busy: boolean;
  onAnalyze: () => void;
  onSend: () => void;
  onLaunch: () => void;
  onStar: () => void;
  onIgnore: () => void;
  onCopy: () => void;
}) {
  const below = item.score != null && item.score < threshold;

  // 格式化排名或热度标签（如：热搜 #1、2951万）
  const badgeText = useMemo(() => {
    if (item.rank != null && item.rank > 0) {
      return `热搜 #${item.rank}`;
    }
    if (item.heat) {
      return item.heat;
    }
    return "热点";
  }, [item.rank, item.heat]);

  return (
    <article
      className={cn(
        "group relative flex flex-col justify-between p-3.5 transition-colors hover:bg-bg/50",
        isFullWidth
          ? "md:flex-row md:items-center md:gap-4 md:space-y-0 space-y-2.5 p-4"
          : "space-y-2.5",
        below && "opacity-75",
      )}
    >
      {/* 1. 主标题（已点开过的外链自动置灰，一眼区分看没看过） */}
      <div className={cn("min-w-0", isFullWidth ? "grow" : "")}>
        <a
          href={item.url ?? "#"}
          target="_blank"
          rel="noreferrer"
          className={cn(
            "font-semibold leading-snug text-fg visited:text-muted-foreground group-hover:text-primary transition-colors cursor-pointer outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm",
            isFullWidth
              ? "text-sm md:text-base line-clamp-2 md:line-clamp-1"
              : "text-xs md:text-sm line-clamp-2",
          )}
          title={item.title}
        >
          {item.title}
        </a>
        {/* 源侧摘要：两行截断（单行在窄卡片里只剩十来个字，等于没有），悬停可看全文 */}
        {item.excerpt ? (
          <p
            className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground/80"
            title={item.excerpt}
          >
            {item.excerpt.replace(/\s+/g, " ").slice(0, 120)}
          </p>
        ) : null}
      </div>

      {/* 2. 状态与操作行 */}
      <div
        className={cn(
          "flex items-center gap-2 shrink-0 text-xs",
          isFullWidth ? "justify-end" : "justify-between w-full pt-0.5",
        )}
      >
        {/* 左侧：热度/排名 + 排名变动 + 评分 + 处置状态 */}
        <div className="flex items-center gap-1.5 min-w-0 shrink-0">
          <span className="rounded bg-bg px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground border border-border/60">
            {badgeText}
          </span>
          {/* 排名变动浮标：只在对榜单有意义时显示（有排名且确有变化） */}
          {item.rank != null && item.rankDiff != null && item.rankDiff !== 0 ? (
            <span
              className={cn(
                "rounded px-1 py-0.5 text-[10px] font-bold tabular-nums",
                item.rankDiff > 0
                  ? "bg-success/12 text-success"
                  : "bg-danger/12 text-danger",
              )}
              title={
                item.rankDiff > 0
                  ? `较上次上升 ${item.rankDiff} 位`
                  : `较上次下降 ${Math.abs(item.rankDiff)} 位`
              }
            >
              {item.rankDiff > 0 ? `↑${item.rankDiff}` : `↓${Math.abs(item.rankDiff)}`}
            </span>
          ) : null}
          {item.score != null ? (
            <span className="text-[11px] font-bold text-primary tabular-nums">
              ★ {item.score.toFixed(1)}
            </span>
          ) : null}
          {item.status === "sent" ? (
            <Badge tone="acct">已送池</Badge>
          ) : item.status === "launched" ? (
            <Badge tone="success">已立项</Badge>
          ) : null}
        </div>

        {/* 右侧：一个主操作（去创作）+ 次级文字/图标动作，避免四个动作同权重 */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onCopy}
            className="text-muted-foreground/60 hover:text-fg transition cursor-pointer text-xs"
            title="复制标题"
          >
            复制
          </button>
          <button
            type="button"
            onClick={onAnalyze}
            className="text-muted-foreground/70 hover:text-primary transition cursor-pointer text-xs"
            title="选题分析与查重（按需评估）"
          >
            分析选题
          </button>
          <button
            type="button"
            onClick={onLaunch}
            disabled={busy}
            className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground transition cursor-pointer hover:bg-primary/90 disabled:opacity-50"
            title={item.status === "launched" ? "打开已立项内容" : "一键立项并开始创作"}
          >
            {item.status === "launched" ? "打开内容" : "去创作"}
          </button>
          <button
            type="button"
            onClick={onStar}
            aria-label={item.starred ? "取消收藏热点" : "收藏热点"}
            aria-pressed={item.starred}
            className={cn(
              "text-xs font-bold transition cursor-pointer px-0.5",
              item.starred
                ? "text-amber-500 scale-110"
                : "text-muted-foreground/60 hover:text-amber-500",
            )}
            title={item.starred ? "取消收藏" : "收藏热点"}
          >
            {item.starred ? "★" : "☆"}
          </button>
          {!item.starred ? (
            <button
              type="button"
              onClick={onIgnore}
              disabled={busy}
              aria-label="忽略（今天不再显示）"
              className="text-muted-foreground/50 hover:text-danger transition cursor-pointer p-0.5"
              title="忽略（今天不再显示）"
            >
              <EyeOff className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
