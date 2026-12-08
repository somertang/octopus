/**
 * 选题灵感库（对标宇宙第一工作台「选题灵感库」）。
 *
 * 与「热点广场」的分工：
 * - 广场看大势：全平台热榜浏览、复制、收藏、宏观扫描
 * - 灵感库做决策：提炼钩子类型、呈现「为什么会火」、深度排查撞题、选定切入视角并直接立项
 */

import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { episodeLabel, formatEpisodeWithCode } from "@ws/shared";
import { ChevronDown, Info, RefreshCw, Search, SlidersHorizontal, Sparkles } from "lucide-react";
import { Badge, Button, Card, Input, PageScroll } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CheckField } from "@/components/ui/check-field";
import { TopicAnalysisDrawer } from "@/components/TopicAnalysisDrawer";
import { api, type RadarItem } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useWorkspace } from "@/state/workspace";

type Filter = "pending" | "sent" | "launched" | "starred" | "all";

const FILTER_LABEL: Record<Filter, string> = {
  pending: "待处理",
  sent: "已进选题池",
  launched: "已立项",
  starred: "已收藏",
  all: "全部",
};

export type HookType =
  | "all"
  | "avoid-pit"
  | "counter-intuitive"
  | "empathy"
  | "practical"
  | "deep-insight";

export const HOOK_LABELS: Record<HookType, string> = {
  all: "全部钩子",
  "avoid-pit": "避坑指南",
  "counter-intuitive": "反常识认知",
  empathy: "情绪共鸣",
  practical: "实用建议",
  "deep-insight": "深度观察",
};

/**
 * 根据标题与标签智能推导自媒体心理钩子类型
 */
export function getHookCategory(item: RadarItem): {
  id: HookType;
  label: string;
  tone: "attention" | "acct" | "success" | "muted";
} {
  const text = (
    item.title +
    " " +
    (item.category ?? "") +
    " " +
    (item.tags ? item.tags.join(" ") : "")
  ).toLowerCase();

  if (
    text.includes("避坑") ||
    text.includes("套路") ||
    text.includes("骗局") ||
    text.includes("维权") ||
    text.includes("雷") ||
    text.includes("退差价") ||
    text.includes("扣费") ||
    text.includes("注意")
  ) {
    return { id: "avoid-pit", label: "避坑指南", tone: "attention" };
  }
  if (
    text.includes("反转") ||
    text.includes("真相") ||
    text.includes("为什么") ||
    text.includes("不是") ||
    text.includes("揭秘") ||
    text.includes("颠覆") ||
    text.includes("秘密") ||
    text.includes("原来")
  ) {
    return { id: "counter-intuitive", label: "反常识认知", tone: "acct" };
  }
  if (
    text.includes("共鸣") ||
    text.includes("崩溃") ||
    text.includes("治愈") ||
    text.includes("泪目") ||
    text.includes("扎心") ||
    text.includes("焦虑") ||
    text.includes("中年") ||
    text.includes("普通人") ||
    text.includes("打工人")
  ) {
    return { id: "empathy", label: "情绪共鸣", tone: "success" };
  }
  if (
    text.includes("指南") ||
    text.includes("建议") ||
    text.includes("方法") ||
    text.includes("干货") ||
    text.includes("清单") ||
    text.includes("如何") ||
    text.includes("自救") ||
    text.includes("怎么")
  ) {
    return { id: "practical", label: "实用建议", tone: "acct" };
  }
  return { id: "deep-insight", label: "深度观察", tone: "muted" };
}

/**
 * 提炼爆款底层传播逻辑（对标参考站「为什么会火」）
 */
export function getViralReason(item: RadarItem): string {
  if (item.status === "sent" && item.angles && item.angles[0]) {
    return item.angles[0];
  }
  if (item.scoreReason && item.scoreReason.length > 6) {
    return item.scoreReason;
  }
  if (item.angles && item.angles[0]) {
    return item.angles[0];
  }
  if (item.summary) {
    return item.summary.slice(0, 95);
  }
  return "公众关注度极高的话题，切中特定人群的现实痛点与利益因果。";
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

export function InspirationLibraryPage({ onCount }: { onCount?: (n: number) => void } = {}) {
  const {
    account,
    currentAccount,
    currentSpace,
    setActiveContentCode,
    setActiveContentPlatform,
  } = useWorkspace();
  const navigate = useNavigate();
  const [items, setItems] = useState<RadarItem[]>([]);
  const [loading, setLoading] = useState(true);
  /** 拉取失败与「暂无灵感」必须是两种界面：失败时给原因与重试入口 */
  const [loadError, setLoadError] = useState(false);
  const [scoringPending, setScoringPending] = useState(false);
  /** 评分口径说明（默认收起，点开才看，避免占首屏） */
  const [showScoreCriteria, setShowScoreCriteria] = useState(false);
  /** 「评估全部」的确认框（Q5 决策：先让用户确认条数与计费规则） */
  const [scoreAllConfirmOpen, setScoreAllConfirmOpen] = useState(false);
  /** 评估进度：已评估条数 / 总数 */
  const [scoreProgress, setScoreProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  /** 取消标志：置位后不再发起下一批 */
  const cancelRef = useRef(false);
  const [filter, setFilter] = useState<Filter>("pending");
  const [activeHook, setActiveHook] = useState<HookType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  /**
   * 抽屉条目存 id 而非对象：对象每次打分/收藏都会换引用，
   * 直接存对象会让整页卡片跟着重渲染。
   */
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const analyzing = useMemo(
    () => (analyzingId ? (items.find((x) => x.id === analyzingId) ?? null) : null),
    [items, analyzingId],
  );
  const handleAnalyze = useCallback((item: RadarItem) => setAnalyzingId(item.id), []);
  const handleCloseAnalysis = useCallback(() => setAnalyzingId(null), []);
  const handleScored = useCallback((updated: RadarItem) => {
    setItems((list) => list.map((x) => (x.id === updated.id ? updated : x)));
  }, []);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [draftThreshold, setDraftThreshold] = useState<number>(6.5);
  const [showBelow, setShowBelow] = useState(false);
  const [showThresholdConfig, setShowThresholdConfig] = useState(false);
  const thresholdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * 竞态保护：切账号时旧账号的请求可能后到，会把新账号的热点覆盖掉。
   * 用 ref 记录「当前正在加载的账号」，响应回来时若账号已变则丢弃。
   */
  const loadAccountRef = useRef(account);

  /** 上报列表条数给融合页 Tab（ref 传回调，避免进入 load 的依赖数组）。 */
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
    setLoadError(false);
    setLoading(true);
    try {
      // 与热点广场保持同一口径：拉全量候选（此前写死 200，导致排在 200 名之后的
      // 热点在灵感库里搜不到）。500 足以覆盖当前单次抓取规模（约 300+ 条）。
      const r = await api.radarItems(forAccount, {
        limit: 500,
        includeBelow: true,
        workspaceId: forSpace,
      });
      if (loadAccountRef.current !== loadKey) return;
      setItems(r.items);
      setThreshold(r.threshold);
      setDraftThreshold(r.threshold);
    } catch {
      if (loadAccountRef.current !== loadKey) return;
      setLoadError(true);
      toast.error("灵感加载失败，请重试");
      setItems([]);
    } finally {
      if (loadAccountRef.current === loadKey) setLoading(false);
    }
  }, [account, currentSpace?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const isPending = (i: RadarItem) => i.status === "new";
  const passesThreshold = useCallback(
    (i: RadarItem) =>
      showBelow ||
      i.starred ||
      i.score === null ||
      (i.score != null && threshold != null && i.score >= threshold),
    [showBelow, threshold],
  );

  // 当前状态标签下的基础列表（保证胶囊计数与列表条数 100% 一致）
  const stageList = useMemo(() => {
    switch (filter) {
      case "pending":
        return items.filter((i) => isPending(i) && passesThreshold(i));
      case "sent":
        return items.filter((i) => i.status === "sent");
      case "launched":
        return items.filter((i) => i.status === "launched");
      case "starred":
        return items.filter((i) => i.starred);
      default:
        return items;
    }
  }, [items, filter, passesThreshold]);

  // 综合复合过滤：状态 + 钩子类型 + 搜索关键词
  const filtered = useMemo(() => {
    let hookList = stageList;
    if (activeHook !== "all") {
      hookList = stageList.filter((i) => getHookCategory(i).id === activeHook);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      hookList = hookList.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          getViralReason(i).toLowerCase().includes(q) ||
          (i.sourceName && i.sourceName.toLowerCase().includes(q)),
      );
    }

    return hookList;
  }, [stageList, activeHook, searchQuery]);

  // 各状态计数（与 stageList 口径完全一致）
  const counts = useMemo(
    () => ({
      pending: items.filter((i) => isPending(i) && passesThreshold(i)).length,
      sent: items.filter((i) => i.status === "sent").length,
      launched: items.filter((i) => i.status === "launched").length,
      starred: items.filter((i) => i.starred).length,
      all: items.length,
    }),
    [items, passesThreshold],
  );

  // 钩子分类计数（基于当前状态标签列表）
  const hookCounts = useMemo(() => {
    const map: Record<HookType, number> = {
      all: stageList.length,
      "avoid-pit": 0,
      "counter-intuitive": 0,
      empathy: 0,
      practical: 0,
      "deep-insight": 0,
    };
    for (const it of stageList) {
      const cat = getHookCategory(it).id;
      map[cat] = (map[cat] ?? 0) + 1;
    }
    return map;
  }, [stageList]);

  /** 除「全部」外的钩子分类总数；为 0 时隐藏整行筛选 */
  const hookTotal = useMemo(
    () =>
      Object.entries(hookCounts).reduce(
        (sum, [k, v]) => (k === "all" ? sum : sum + v),
        0,
      ),
    [hookCounts],
  );

  const unscoredCount = useMemo(
    () => items.filter((i) => i.score === null && i.status !== "ignored").length,
    [items],
  );

  const onScorePending = async () => {
    setScoringPending(true);
    try {
      const r = await api.scorePendingRadar(account, 15);
      if (r.attempted === 0) {
        toast("当前没有待评估的热点");
      } else {
        toast.success(
          `已按需评估 ${r.scored} 条（达到及格线 ${r.passed} 条${r.failed ? `，${r.failed} 条失败` : ""}）`,
        );
      }
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setScoringPending(false);
    }
  };

  /**
   * 「评估全部」：分批循环调用现有的 score-pending 接口。
   *
   * 后端 limit 上限 30（radar-routes.ts），core 内也 clamp 到 30，
   * 所以这里前端循环，每批 30 条，逐批推进进度。
   * 用户可在任意时刻取消（cancelRef 置位后不再发起下一批）。
   */
  const onScoreAll = async () => {
    setScoringPending(true);
    cancelRef.current = false;
    const total = unscoredCount;
    let done = 0;
    let scored = 0;
    let failed = 0;
    try {
      // 第一批之前先取一次，拿到真实待评数（避免用陈旧的 unscoredCount）
      let batch = await api.scorePendingRadar(account, 30);
      if (batch.attempted === 0) {
        toast("当前没有待评估的热点");
        return;
      }
      scored += batch.scored;
      failed += batch.failed;
      done += batch.attempted;
      setScoreProgress({ done, total });
      await load();
      while (!cancelRef.current) {
        const remaining = batch.totalPending - batch.attempted;
        if (remaining <= 0) break;
        batch = await api.scorePendingRadar(account, 30);
        if (batch.attempted === 0) break;
        scored += batch.scored;
        failed += batch.failed;
        done += batch.attempted;
        setScoreProgress({ done, total: done + Math.max(0, batch.totalPending - batch.attempted) });
        await load();
      }
      if (cancelRef.current) {
        toast(`已停止评估：完成 ${done} 条，剩余未评估`);
      } else {
        toast.success(
          `评估完成：${scored} 条已打分${failed ? `，${failed} 条失败` : ""}，低于及格线的不会显示在推荐里`,
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setScoringPending(false);
      setScoreProgress(null);
      cancelRef.current = false;
    }
  };

  const onSend = async (item: RadarItem, opts?: { angle?: string }) => {
    setBusyId(item.id);
    try {
      const r = await api.sendRadarItem(item.id, opts);
      toast.success(r.created ? "已送进选题池（备用）" : "已更新选题池切入方向");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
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
      if (r.projectId) {
        toast.success(r.notes[0] ?? "已创建内容项目");
        setAnalyzingId(null);
        await load();
        await navigate({ to: "/projects/$projectId", params: { projectId: r.projectId } });
      } else {
        toast.error("立项未完成，请稍后重试");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const onStar = async (item: RadarItem) => {
    const next = !item.starred;
    setItems((list) =>
      list.map((x) => (x.id === item.id ? { ...x, starred: next } : x)),
    );
    try {
      await api.starRadarItem(item.id, next);
      toast.success(next ? "已收藏至灵感池" : "已取消收藏");
      await load();
    } catch (e) {
      setItems((list) =>
        list.map((x) => (x.id === item.id ? { ...x, starred: !next } : x)),
      );
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const onCopy = async (item: RadarItem) => {
    try {
      await navigator.clipboard.writeText(item.title);
      toast.success("标题已复制，可以贴到别处用");
    } catch {
      toast.error("写入剪贴板失败，请手动选中复制");
    }
  };

  const onThresholdCommit = (value: number) => {
    setThreshold(value);
    if (thresholdTimer.current) clearTimeout(thresholdTimer.current);
    thresholdTimer.current = setTimeout(() => {
      void api
        .saveRadarSettings({ account, threshold: value })
        .then(() => {
          toast.success(`及格线已更新为 ${value} 分`);
        })
        .catch((e: unknown) => {
          toast.error(e instanceof Error ? e.message : String(e));
        });
    }, 400);
  };

  const accountLabel = currentAccount.name;

  return (
    <PageScroll className="px-5 py-5 md:px-8 md:py-6 max-w-[1720px] mx-auto space-y-4">
      {/* 1. 顶部 Header 大卡片（与热点广场保持设计系统一致性） */}
      <Card className="rounded-2xl border-border bg-card p-5 space-y-4 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-fg flex items-center gap-2">
              <span>选题灵感库</span>
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              从全网热点里找出值得写的题：看看别人写过什么、选一个自己的角度。
            </p>
            {/* 评分口径：把「分数怎么来的、阈值怎么用、花不花钱」写在页面上 */}
            <button
              type="button"
              onClick={() => setShowScoreCriteria((v) => !v)}
              aria-expanded={showScoreCriteria}
              className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-fg"
            >
              <Info className="h-3 w-3" />
              评分口径
              <ChevronDown
                className={cn("h-3 w-3 transition-transform", showScoreCriteria && "rotate-180")}
              />
            </button>
            {showScoreCriteria ? (
              <div className="mt-2 max-w-2xl space-y-1 rounded-lg border border-border/60 bg-bg/50 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                <div>
                  · 维度：<span className="text-fg">相关性</span>（和账号定位贴不贴）、
                  <span className="text-fg">时效性</span>（现在还想不想看）、
                  <span className="text-fg">可延展性</span>（够不够撑一期），综合成 0–10 分
                </div>
                <div>
                  · 阈值：低于及格线（当前 <span className="text-fg">{threshold ?? "—"}</span> 分）默认不显示；
                  勾选「显示及格线以下的」可看全部
                </div>
                <div>· 成本：每条评估调用一次模型，按条计费，失败的条目不收费</div>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="text-xs text-muted-foreground flex items-center gap-2 mr-1 whitespace-nowrap">
              <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>当前账号：{accountLabel}</span>
              <span className="text-border">•</span>
              <span>待处理 {counts.pending} 个 · 共 {items.length} 条</span>
            </div>

            {unscoredCount > 0 ? (
              <Button
                size="sm"
                variant="primary"
                disabled={scoringPending}
                onClick={() => setScoreAllConfirmOpen(true)}
                className="h-8 rounded-lg text-xs gap-1.5 shadow-xs"
                title="按当前账号画像批量评估未打分热点（每条都要调用一次模型，失败不计费）"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", scoringPending && "animate-spin")} />
                <span>
                  {scoringPending
                    ? scoreProgress
                      ? `评估中 ${scoreProgress.done}/${scoreProgress.total}…`
                      : "评估中…"
                    : `AI 评估待评 (${unscoredCount})`}
                </span>
              </Button>
            ) : null}

            {/* 紧凑微型门槛控制器 */}
            <div className="relative">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowThresholdConfig((v) => !v)}
                className="h-8 rounded-lg text-xs gap-1.5 border-border bg-bg/50 hover:bg-bg"
                title="调整推荐打分门槛"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                <span>及格线: {threshold ?? "—"} 分</span>
              </Button>

              {showThresholdConfig ? (
                <div className="absolute right-0 top-full mt-2 z-40 w-64 rounded-xl border border-border bg-card p-3.5 shadow-xl backdrop-blur-md space-y-2.5 animate-in fade-in zoom-in-95 duration-150">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-fg">及格线调节</span>
                    <span className="font-mono font-bold text-primary tabular-nums">
                      {draftThreshold} 分
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    AI 按「相关性 / 时效性 / 可延展性」三项综合打 0–10 分，低于{" "}
                    {draftThreshold} 分的先不显示。拉到 0 可以看全部；未评估的条目不参与筛选。
                  </p>
                  <input
                    type="range"
                    aria-label="AI 评估分数阈值"
                    min={0}
                    max={10}
                    step={0.5}
                    value={draftThreshold}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setDraftThreshold(v);
                      onThresholdCommit(v);
                    }}
                    className="h-1.5 w-full accent-[var(--primary)] cursor-pointer"
                  />
                  <div className="flex items-center justify-between border-t border-border/60 pt-2 text-xs">
                    <CheckField
                      checked={showBelow}
                      onCheckedChange={setShowBelow}
                      label="显示及格线以下的"
                      labelClassName="text-muted-foreground hover:text-fg"
                    />
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* 1.5 待评估横幅：把「评估」这个动作说清楚——做什么、影响什么、要不要花钱 */}
        {unscoredCount > 0 ? (
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-sm font-semibold text-fg">
                {unscoredCount} 条热点还没评估
              </div>
              <p className="text-xs text-muted-foreground">
                AI 会按你的账号定位判断哪些值得写，并给出切入角度。每条都要调用一次模型，按条计费，失败的条目不计费。
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {scoreProgress ? (
                <span className="text-xs tabular-nums text-muted-foreground">
                  正在评估 {scoreProgress.done} / {scoreProgress.total}…
                </span>
              ) : null}
              {scoreProgress ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                  className="h-8 rounded-lg text-xs"
                >
                  停止
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={scoringPending}
                    onClick={() => void onScorePending()}
                    className="h-8 rounded-lg text-xs"
                  >
                    先看 15 条
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={scoringPending}
                    onClick={() => setScoreAllConfirmOpen(true)}
                    className="h-8 rounded-lg text-xs"
                  >
                    评估全部
                  </Button>
                </>
              )}
            </div>
          </div>
        ) : null}

        {/* 2. 全功能检索与过滤工具条 */}
        <div className="space-y-2.5 border-t border-border/60 pt-3.5">
          {/* 第一行：状态 Tab 切换 + 实时关键词搜索框 */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            {/* 状态胶囊组 */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => {
                const active = filter === f;
                return (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(f)}
                    className={cn(
                      "rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer flex items-center gap-1.5",
                      active
                        ? "bg-primary text-primary-foreground shadow-xs font-semibold"
                        : "bg-bg/80 text-muted-foreground hover:bg-bg hover:text-fg border border-border/80",
                    )}
                  >
                    <span>{FILTER_LABEL[f]}</span>
                    <span
                      className={cn(
                        "text-[11px] tabular-nums",
                        active ? "text-white/80" : "text-muted-foreground",
                      )}
                    >
                      {counts[f]}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 关键词实时搜索框 */}
            <div className="relative w-full md:w-64 lg:w-72 shrink-0">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground/70" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜选题、切入点或关键词..."
                aria-label="搜索选题、切入点或关键词"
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
          </div>

          {/* 第二行：钩子类型快捷标签（窄视口横向滚动，避免 5–6 个 pill 裂成两三行）
              全部计数为 0 时整行隐藏——空数据下显示 6 个「0」只是噪音 */}
          {hookTotal > 0 ? (
            <div className="flex items-center gap-1.5 overflow-x-auto pt-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <span className="mr-1 shrink-0 text-[11px] font-medium text-muted-foreground">钩子类型:</span>
              {(Object.keys(HOOK_LABELS) as HookType[]).map((h) => {
                const active = activeHook === h;
                return (
                  <button
                    key={h}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveHook(h)}
                    className={cn(
                      "flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs transition cursor-pointer",
                      active
                        ? "bg-fg text-bg font-semibold shadow-2xs"
                        : "bg-bg text-muted-foreground hover:text-fg border border-border/60",
                    )}
                  >
                    <span>{HOOK_LABELS[h]}</span>
                    <span className="text-[10px] tabular-nums opacity-80">
                      {hookCounts[h]}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </Card>

      {/* 3. 自适应 2~3 列灵感卡片网格 */}
      {loading ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">正在加载选题灵感池…</Card>
      ) : loadError ? (
        <Card className="space-y-3 p-8 text-center">
          <p role="alert" className="text-sm font-medium text-danger">选题灵感加载失败</p>
          <p className="text-xs text-muted-foreground">暂时无法读取灵感列表，请重试。</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>重试加载</Button>
        </Card>
      ) : filtered.length === 0 ? (
        <Card className="p-8 text-center space-y-2 text-sm text-muted-foreground">
          <div className="font-semibold text-fg">
            {searchQuery
              ? `未找到与「${searchQuery}」匹配的选题灵感。`
              : activeHook !== "all"
                ? `「${HOOK_LABELS[activeHook]}」分类下暂无条目。`
                : "当前筛选条件下暂无灵感条目。"}
          </div>
          <div className="text-xs">
            可前往「热点广场」发现今天全网新鲜事，或把及格线调低探索更多切入可能。
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-stretch">
          {filtered.map((item) => (
            <InspirationCard
              key={item.id}
              item={item}
              busy={busyId === item.id}
              onSend={() => void onSend(item)}
              onLaunch={() => void onLaunch(item)}
              onStar={() => void onStar(item)}
              onCopy={() => void onCopy(item)}
              onAnalyze={() => handleAnalyze(item)}
            />
          ))}
        </div>
      )}

      {/* 4. 选题分析抽屉（五拍结构完整联动） */}
      {analyzing ? (
        <TopicAnalysisDrawer
          item={analyzing}
          busy={busyId === analyzing.id}
          onClose={handleCloseAnalysis}
          onSend={(opts) => void onSend(analyzing, opts)}
          onLaunch={(opts) => void onLaunch(analyzing, opts)}
          onScored={handleScored}
        />
      ) : null}

      {/* 5. 「评估全部」确认框：先把条数与计费规则说清楚，用户确认后再跑 */}
      <Dialog open={scoreAllConfirmOpen} onOpenChange={setScoreAllConfirmOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>评估全部热点？</DialogTitle>
            <DialogDescription>
              将为 {unscoredCount} 条热点做 AI 评估。
              <br />
              每条都要调用一次模型，按条计费；失败的条目不计费。
              <br />
              评估后每条会得到 0–10 分和切入角度，低于及格线的不会显示在推荐里。
              <br />
              过程中可以随时点「停止」，已评估的部分会保留。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScoreAllConfirmOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setScoreAllConfirmOpen(false);
                void onScoreAll();
              }}
            >
              开始评估
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageScroll>
  );
}

/**
 * 单条灵感选题卡片（三层结构化设计，100% 对标宇宙第一工作台灵感库）
 */
function InspirationCard({
  item,
  busy,
  onSend,
  onLaunch,
  onStar,
  onCopy,
  onAnalyze,
}: {
  item: RadarItem;
  busy: boolean;
  onSend: () => void;
  onLaunch: () => void;
  onStar: () => void;
  onCopy: () => void;
  onAnalyze: () => void;
}) {
  const hook = useMemo(() => getHookCategory(item), [item]);
  const viralReason = useMemo(() => getViralReason(item), [item]);
  /**
   * 是否已评估。
   * 未评估时 getViralReason 会返回一句写死的兜底文案，若照常渲染，200 条卡片
   * 会显示完全相同的一句话——用户会直接判定这是假数据。
   * 因此未评估时**不渲染**切入角度框，改为一行「评估后 AI 给出切入角度」的提示。
   * 注意：getViralReason 同时被搜索过滤使用，它的兜底常量不能改。
   */
  const evaluated =
    item.score != null ||
    (item.angles && item.angles.length > 0) ||
    (item.scoreReason && item.scoreReason.length > 0) ||
    (item.summary && item.summary.length > 0);

  return (
    <div
      className={cn(
        "group relative flex flex-col justify-between rounded-2xl border border-border bg-card p-4.5 shadow-xs transition-all duration-200",
        "hover:border-primary/50 hover:shadow-md hover:-translate-y-0.5 space-y-3",
        item.status === "sent" && "border-acct/40 bg-card/75",
        item.status === "launched" && "border-success/40 bg-card/75",
      )}
    >
      {/* 1. 卡头：钩子类型胶囊 + 平台来源 + ★ 推荐评分 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Badge tone={hook.tone}>{hook.label}</Badge>
          <span className="text-[11px] text-muted-foreground truncate max-w-[120px]">
            {item.sourceName}
          </span>
          {item.status === "sent" ? <Badge tone="acct">已入池</Badge> : null}
          {item.status === "launched" ? <Badge tone="success">已立项</Badge> : null}
        </div>

        {item.score != null ? (
          <div className="flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold tabular-nums bg-primary/10 text-primary border border-primary/20 shrink-0">
            <span>★</span>
            <span>{item.score.toFixed(1)}</span>
          </div>
        ) : (
          <span className="rounded bg-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground shrink-0">
            待评估
          </span>
        )}
      </div>

      {/* 2. 卡身：自媒体爆款标题 + 💡 为什么会火专属高亮框 */}
      <div className="space-y-2.5 grow">
        <h3 className="text-sm md:text-base font-bold text-fg leading-snug line-clamp-2 group-hover:text-primary transition-colors">
          <a
            href={item.url ?? "#"}
            target="_blank"
            rel="noreferrer"
            className="outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
            title={item.title}
          >
            {item.title}
          </a>
        </h3>

        {/* 💡 为什么会火: 专属微引用框（仅已评估时渲染，避免 200 条重复占位文案） */}
        {evaluated ? (
          <div className="rounded-xl bg-primary/5 border border-primary/15 p-2.5 text-xs leading-relaxed space-y-1">
            <div className="font-semibold text-primary flex items-center gap-1 text-[11px]">
              <Sparkles className="h-3 w-3 shrink-0" />
              <span>为什么会火 / 切入点:</span>
            </div>
            <p className="text-muted-foreground/90 line-clamp-2 pl-4 text-[11px]">
              {viralReason}
            </p>
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground/80 pl-1">
            评估后 AI 给出切入角度
          </p>
        )}
      </div>

      {/* 3. 卡底：元数据 + 四键利落操作栏 */}
      <div className="border-t border-border/60 pt-3 flex items-center justify-between gap-2 text-xs">
        {/* 左侧元信息 */}
        <div className="text-muted-foreground text-[11px] truncate flex items-center gap-1">
          <span>
            {item.rank != null ? `排名 #${item.rank}` : item.heat ? `热度 ${item.heat}` : "热点"}
          </span>
          <span className="text-border">•</span>
          <span>{timeAgo(item.fetchedAt)}</span>
        </div>

        {/* 右侧动作按钮组 */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onCopy}
            className="text-muted-foreground hover:text-fg transition cursor-pointer text-xs"
            title="复制选题标题"
          >
            复制
          </button>
          <button
            type="button"
            onClick={onAnalyze}
            className="font-medium text-muted-foreground hover:text-primary transition cursor-pointer text-xs"
            title="选题分析与查重"
          >
            分析选题
          </button>
          <button
            type="button"
            onClick={onLaunch}
            disabled={busy || item.status === "launched"}
            className="font-semibold text-primary hover:underline transition cursor-pointer text-xs"
            title="一键立项并开始创作"
          >
            {item.status === "launched" ? "已立项" : "去创作 →"}
          </button>
          <button
            type="button"
            onClick={onStar}
            className={cn(
              "text-xs font-bold transition cursor-pointer px-0.5",
              item.starred
                ? "text-amber-500 scale-110"
                : "text-muted-foreground/60 hover:text-amber-500",
            )}
            title={item.starred ? "取消收藏" : "收藏至灵感池"}
          >
            {item.starred ? "★" : "☆"}
          </button>
        </div>
      </div>
    </div>
  );
}
