import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, RefreshCw, Sparkles } from "lucide-react";
import { episodeLabel, formatEpisodeWithCode } from "@ws/shared";
import { Badge, Button } from "@/components/ui";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { api, type RadarAnalysis, type RadarItem } from "@/lib/api";
import { extractLatestAngleSuggestion } from "@/lib/radarAngles";
import { cn } from "@/lib/cn";
import { useWorkspace } from "@/state/workspace";

/**
 * 结构化创作方向预设模板（100% 对标宇宙第一工作台 03-topic-analysis-drawer.png）
 */
const DIRECTION_TEMPLATES = [
  {
    id: "civilian",
    title: "普通人视角",
    desc: "第一人称，讲身边的具体处境和收支账本",
    // 没有 AI 现算角度时的兜底：给两条可操作的具体切入，避免方向卡片只是空描述
    angles: [
      "从「我自己也遇到过」的第一人称经历开场，先讲当时的处境和花了多少钱",
      "把这件事换算成一张家庭月度账本：哪些钱本来可以不花",
    ],
  },
  {
    id: "empathy",
    title: "情感共鸣",
    desc: "戳大众共同记忆与情绪，先还原场景后给观点",
    angles: [
      "还原最让人委屈或后悔的那个具体瞬间，先不急着讲道理",
      "找一句大家私下都说过、但很少公开讲的话当开头",
    ],
  },
  {
    id: "rational",
    title: "理性观察",
    desc: "拆解宏观背景与底层逻辑链，给事实判断不站队",
    angles: [
      "把「钱到底花在哪几项」逐项拆开，用公开数据说话",
      "先查规则或标准怎么写的，再看商家宣传和实际差在哪",
    ],
  },
] as const;

/**
 * 热点「选题分析」右侧抽屉（对标宇宙第一工作台热点广场抽屉）。
 *
 * 结构对齐 5 拍节奏：
 * 1. 头部：标题与平台微标
 * 2. 热点来源 · 已核验（平台/排名/采集时间/原文 ↗）
 * 3. 你的相关历史选题 · 最多 5 条（安全查重：“暂无相关历史选题，可放心做”）
 * 4. 选一个创作方向（3 张结构化单选卡片：普通人视角 / 情感共鸣 / 理性观察）
 * 5. 底部固定主操作栏：[ 去公众号/小红书创作 → ] + [ 送进选题池 ]
 */
export function TopicAnalysisDrawer({
  item,
  onClose,
  onSend,
  onLaunch,
  onScored,
  busy,
}: {
  item: RadarItem;
  onClose: () => void;
  onSend: (opts?: { angle?: string }) => void;
  onLaunch: (opts?: { direction?: string; angle?: string }) => void;
  onScored?: (updated: RadarItem) => void;
  busy: boolean;
}) {
  const {
    account,
    currentAccount,
    currentPlatform,
    setActiveRadarItemId,
    triggerAgentPrompt,
    radarAngleSuggestions,
    setRadarAngleSuggestions,
  } = useWorkspace();
  const navigate = useNavigate();
  const [data, setData] = useState<RadarAnalysis | null>(null);
  const [scoring, setScoring] = useState(false);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickedDirection, setPickedDirection] = useState<number>(0);
  /**
   * 用户从「小助手建议」里采纳的角度。
   * 采纳后它优先于打分产出的 angles[idx]，因为那是模型针对本条热点现算的。
   * 切换创作方向时清空——角度是按方向给的，跨方向复用会串味。
   */
  const [adoptedAngle, setAdoptedAngle] = useState<string | null>(null);
  /**
   * 已完成加载的条目 id。
   * loading 由它派生，而不是每次 effect 重跑都 setLoading(true)——
   * 否则内容会被反复打回骨架屏，视觉上就是高频闪烁。
   */
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const autoScoredIdRef = useRef<string | null>(null);
  /** 请求序号：只允许最新一次请求的响应写入状态，防止晚到响应覆盖新内容 */
  const seqRef = useRef(0);
  /** 最新条目 id，供打分流程读取，避免把 item.id 放进 useCallback 依赖 */
  const itemIdRef = useRef(item.id);
  itemIdRef.current = item.id;
  /** 易变的外部引用统一走 ref，不进入依赖数组（父组件每次渲染都会换新引用） */
  const onScoredRef = useRef(onScored);
  const accountRef = useRef(account);
  useEffect(() => {
    onScoredRef.current = onScored;
    accountRef.current = account;
  });

  // 依赖为空：引用永不变化，effect 只会在条目真正切换时重跑
  const runOnDemandScore = useCallback(async () => {
    const id = itemIdRef.current;
    const seq = seqRef.current;
    setScoring(true);
    setScoreError(null);
    try {
      const res = await api.scoreRadarItem(id, accountRef.current);
      if (seq !== seqRef.current) return;
      onScoredRef.current?.(res.item);
      const fresh = await api.radarAnalysis(id);
      if (seq !== seqRef.current) return;
      setData(fresh);
    } catch (e) {
      if (seq !== seqRef.current) return;
      setScoreError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === seqRef.current) setScoring(false);
    }
  }, []);

  useEffect(() => {
    const seq = ++seqRef.current;
    // 换条目时先清空，避免短暂展示上一条目的内容
    setData(null);
    setPickedDirection(0);
    setAdoptedAngle(null);
    setLoadedId(null);
    setError(null);
    setScoreError(null);
    setScoring(false);

    void api
      .radarAnalysis(item.id)
      .then((r) => {
        if (seq !== seqRef.current) return;
        setData(r);
        setPickedDirection(0);
        if (r.score === null && autoScoredIdRef.current !== item.id) {
          autoScoredIdRef.current = item.id;
          void runOnDemandScore();
        }
      })
      .catch((e) => {
        if (seq !== seqRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (seq !== seqRef.current) return;
        setLoadedId(item.id);
      });

    return () => {
      // 卸载或切换条目时让在途响应失效
      seqRef.current++;
    };
  }, [item.id, runOnDemandScore]);

  const loading = loadedId !== item.id;

  /**
   * 抽屉打开时补拉一次会话，看看小助手是否已经为这条热点产出过角度。
   *
   * 为什么需要：用户点「让小助手想角度」→ 抽屉会关闭 → 浮窗里跑完 →
   * 用户再点开抽屉。此时 AgentPanel 早已卸载，内存态拿不到结果，
   * 只能从会话历史里解析。已经有同条目建议时就不再覆盖。
   */
  useEffect(() => {
    if (radarAngleSuggestions?.itemId === item.id) return;
    let cancelled = false;
    void api
      .chatSession(account, null)
      .then((s) => {
        if (cancelled) return;
        const found = extractLatestAngleSuggestion(s.messages ?? [], item.id);
        if (found) setRadarAngleSuggestions(found);
      })
      .catch(() => {
        // 拉取失败不影响抽屉主体，用户仍可手动选方向
      });
    return () => {
      cancelled = true;
    };
  }, [item.id, account, radarAngleSuggestions, setRadarAngleSuggestions]);

  // 抽屉打开时把焦点移进来（Sheet 自带 Esc 关闭与焦点陷阱）
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  const angles = data?.angles ?? item.angles ?? [];
  const launchButtonText =
    currentPlatform === "wechat_mp" ? "去公众号创作 →" : "去小红书创作 →";
  const selectedTemplate = DIRECTION_TEMPLATES[pickedDirection] ?? DIRECTION_TEMPLATES[0];
  /** 只认这一条目的建议，避免把别的热点的角度串过来 */
  const agentSuggestions =
    radarAngleSuggestions?.itemId === item.id ? radarAngleSuggestions.angles : [];
  /** 采纳的角度优先，其次是打分产出的同方向角度 */
  const selectedMatchedAngle = adoptedAngle ?? angles[pickedDirection];
  const selectedAnglePayload = selectedMatchedAngle
    ? `【${selectedTemplate.title}】${selectedMatchedAngle}`
    : `【${selectedTemplate.title}】${selectedTemplate.desc}`;
  const isLaunched = (data?.status ?? item.status) === "launched";
  const isSent = (data?.status ?? item.status) === "sent";

  return (
    <Sheet open onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side="right"
        showCloseButton={false}
        aria-label={`选题分析 · ${item.sourceName}`}
        className="flex h-full w-[440px] max-w-[95vw] flex-col gap-0 border-l border-border bg-card p-0 shadow-2xl"
      >
        {/* 1. 抽屉顶部 Header */}
        <header className="flex items-start justify-between gap-3 border-b border-border/80 px-5 py-3.5 bg-card shrink-0">
          <div className="min-w-0 grow">
            <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="font-semibold text-primary">※ 选题分析</span>
              <span>•</span>
              <span>{item.sourceName}</span>
            </div>
            <SheetTitle className="text-sm md:text-base font-bold leading-snug text-fg line-clamp-2">
              {item.title}
            </SheetTitle>
          </div>
          <button
            ref={closeRef}
            onClick={onClose}
            aria-label="关闭选题分析"
            className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-bg hover:text-fg transition cursor-pointer text-sm leading-none"
          >
            ✕
          </button>
        </header>

        {/* 2. 抽屉主滚动区域 */}
        <div className="min-h-0 grow space-y-4 overflow-y-auto px-5 py-4 text-xs md:text-sm">
          {loading ? (
            <div className="space-y-3 py-6">
              <div className="h-4 w-1/3 animate-pulse rounded bg-border" />
              <div className="h-20 animate-pulse rounded-xl bg-border/60" />
              <div className="h-4 w-1/2 animate-pulse rounded bg-border" />
              <div className="h-24 animate-pulse rounded-xl bg-border/60" />
            </div>
          ) : error ? (
            <div className="rounded-xl border border-danger/40 bg-danger/10 p-3.5 text-xs text-danger space-y-1">
              <div className="font-semibold">分析数据加载失败：{error}</div>
              <div className="text-muted-foreground">条目本身完好保存，可关闭后重新点击。</div>
            </div>
          ) : data ? (
            <>
              {/* 卡片 1: 热点来源 · 已核验 */}
              <section className="rounded-xl border border-border bg-bg/40 p-3.5 space-y-2.5">
                <SectionHeader title="热点来源 · 已核验" />
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-muted-foreground mr-1.5">平台:</span>
                    <span className="font-medium text-fg">{data.source.name}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground mr-1.5">排名:</span>
                    <span className="font-medium text-fg">
                      {data.source.rank != null ? `第 ${data.source.rank} 位` : "热度榜"}
                    </span>
                  </div>
                  <div className="col-span-2 flex items-center justify-between">
                    <div>
                      <span className="text-muted-foreground mr-1.5">采集时间:</span>
                      <span className="tabular-nums text-fg">
                        {new Date(data.source.fetchedAt).toLocaleString("zh-CN")}
                      </span>
                    </div>
                    {data.source.url ? (
                      <a
                        href={data.source.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary font-medium hover:underline inline-flex items-center gap-0.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
                      >
                        <span>查看原文</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                  </div>
                </div>

                {/* 采集时间微注说明 */}
                <div className="rounded-lg bg-bg/80 border border-border/60 px-2.5 py-1.5 text-[11px] text-muted-foreground leading-relaxed">
                  采集时间为平台榜单同步批次时间，不代表原文发布时间。
                </div>

                {data.source.mergedSources.length > 0 ? (
                  <div className="text-[11px] text-muted-foreground">
                    同一事件另见：
                    {data.source.mergedSources
                      .map((m) => `${m.name}${m.rank != null ? ` 第 ${m.rank} 位` : ""}`)
                      .join("、")}
                  </div>
                ) : null}
              </section>

              {/* 卡片 2: 你的相关历史选题 · 最多 5 条（对齐参考站安心提示） */}
              <section className="space-y-2">
                <SectionHeader title="你的相关历史选题 · 最多 5 条" />
                {data.duplicates.length === 0 ? (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-700 dark:text-emerald-400 space-y-1">
                    <div className="flex items-center gap-1.5 font-bold">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span>暂无相关历史选题</span>
                    </div>
                    <p className="text-[11px] leading-relaxed opacity-90 pl-5.5">
                      选题库里没有匹配到相近的题目，可以放心做新选题。
                    </p>
                  </div>
                ) : (
                  <div className="rounded-xl border border-border bg-card p-3 space-y-2">
                    <ul className="space-y-1.5">
                      {data.duplicates.map((d) => (
                        <li key={d.id} className="flex items-start gap-2 text-xs">
                          <span className="mt-0.5 shrink-0">
                            {d.code ? (
                              <Badge tone="acct">{formatEpisodeWithCode(d.code)}</Badge>
                            ) : (
                              <Badge>{d.status === "used" ? "已用" : "备用"}</Badge>
                            )}
                          </span>
                          <span className="min-w-0 font-medium text-fg line-clamp-1">
                            {d.title}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-[11px] text-muted-foreground border-t border-border/60 pt-2">
                      上面这些可能撞题，先确认角度差异，再决定要不要写。
                    </p>
                  </div>
                )}
              </section>

              {/* 卡片 3: 选一个创作方向（3 个结构化卡片单选交互，100% 对齐参考站） */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <SectionHeader title="选一个创作方向" />
                  <span className="text-[11px] text-muted-foreground">点击选择切入角度</span>
                </div>

                {/* 想不出角度时的兜底：交给小助手，按这条热点的真实事实现算 3 条 */}
                <div className="rounded-xl border border-dashed border-border bg-bg/40 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground leading-relaxed">
                      三个方向都太笼统？让小助手读完这条热点的来源与撞题情况，现算具体角度。
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 text-[11px]"
                      onClick={() => {
                        setActiveRadarItemId(item.id);
                        triggerAgentPrompt(
                          `帮我为这条热点《${item.title}》想创作角度。先用 get_radar_item_context 读事实，再用 suggest_topic_angles 给三个方向各一条具体角度。`,
                        );
                        // 抽屉是 z-50，会盖住 z-40 的浮窗，先收起让用户看到小助手
                        onClose();
                      }}
                    >
                      <Sparkles className="h-3 w-3" />
                      让小助手想角度
                    </Button>
                  </div>
                </div>

                {/* 小助手产出的建议：点一条即套用到对应方向 */}
                {agentSuggestions.length > 0 ? (
                  <div className="rounded-xl border border-primary/30 bg-primary/5 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-primary">小助手建议</span>
                      <span className="text-[10px] text-muted-foreground">点一条即采纳</span>
                    </div>
                    <ul className="space-y-1">
                      {agentSuggestions.map((s) => {
                        const idx = DIRECTION_TEMPLATES.findIndex((t) => t.id === s.direction);
                        const active = idx >= 0 && pickedDirection === idx && adoptedAngle === s.angle;
                        return (
                          <li key={`${s.direction}-${s.angle}`}>
                            <button
                              type="button"
                              onClick={() => {
                                if (idx < 0) return;
                                setPickedDirection(idx);
                                setAdoptedAngle(s.angle);
                              }}
                              className={cn(
                                "w-full rounded-lg border p-2 text-left transition cursor-pointer",
                                active
                                  ? "border-primary bg-primary/10"
                                  : "border-border bg-card hover:bg-bg/60",
                              )}
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-semibold text-primary">
                                  {DIRECTION_TEMPLATES[idx]?.title ?? s.direction}
                                </span>
                                {active ? (
                                  <span className="rounded bg-primary/15 px-1 text-[9px] font-semibold text-primary">
                                    已采纳
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 text-[11px] leading-relaxed text-fg">{s.angle}</p>
                              <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">
                                {s.why}
                              </p>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-2">
                  {DIRECTION_TEMPLATES.map((tmpl, idx) => {
                    const selected = pickedDirection === idx;
                    // 选中且采纳了建议时，优先展示采纳的那条角度
                    const matchedAngle =
                      selected && adoptedAngle ? adoptedAngle : angles[idx];

                    return (
                      <div
                        key={tmpl.id}
                        role="radio"
                        aria-checked={selected}
                        tabIndex={0}
                        onClick={() => {
                          setPickedDirection(idx);
                          // 角度是按方向给的，换方向就不再沿用上一条
                          setAdoptedAngle(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setPickedDirection(idx);
                            setAdoptedAngle(null);
                          }
                        }}
                        className={cn(
                          "rounded-xl border p-3 text-left transition cursor-pointer space-y-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                          selected
                            ? "border-primary bg-primary/5 ring-1 ring-primary/20 shadow-xs"
                            : "border-border bg-card hover:border-border hover:bg-bg/40",
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            {/* 单选 Radio 指示器 */}
                            <span
                              className={cn(
                                "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition",
                                selected
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-card",
                              )}
                            >
                              {selected ? (
                                <span className="h-1.5 w-1.5 rounded-full bg-white" />
                              ) : null}
                            </span>
                            <span className="font-semibold text-xs text-fg">
                              {tmpl.title}
                            </span>
                          </div>
                          {selected ? (
                            <span className="rounded bg-primary/10 px-1.5 py-0.2 text-[10px] font-semibold text-primary">
                              已选定
                            </span>
                          ) : null}
                        </div>

                        <p className="text-[11px] text-muted-foreground leading-relaxed pl-5.5">
                          {tmpl.desc}
                        </p>

                        {/* 具体切入点：优先 AI 现算/已采纳的角度；都没有时给两条可点的参考模板 */}
                        {matchedAngle ? (
                          <div className="ml-5.5 rounded-lg bg-bg/80 border border-border/60 p-2 text-[11px] text-fg leading-relaxed">
                            <span className="font-medium text-primary mr-1">切入点:</span>
                            <span>{matchedAngle}</span>
                          </div>
                        ) : (
                          <div className="ml-5.5 space-y-1">
                            <span className="text-[10px] text-muted-foreground">
                              参考切入（点一条采用，或让小助手按本条热点现算）
                            </span>
                            {tmpl.angles.map((a) => (
                              <button
                                key={a}
                                type="button"
                                onClick={(e) => {
                                  // 不要冒泡到方向卡片的 onClick，否则刚采纳的角度会被清掉
                                  e.stopPropagation();
                                  setPickedDirection(idx);
                                  setAdoptedAngle(a);
                                }}
                                className="w-full rounded-lg border border-border/60 bg-bg/60 p-2 text-left text-[11px] leading-relaxed text-fg transition cursor-pointer hover:border-primary/40 hover:bg-primary/5"
                              >
                                {a}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 卡片 4: 真实低粉爆文证据（口径说明） */}
              <section className="rounded-xl border border-dashed border-border/80 p-3 text-center space-y-1">
                <div className="text-xs font-semibold text-fg">真实低粉爆文证据 · 口径核验</div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  低粉爆文库需第三方账号阅读量基线支撑，当前不放虚构假数据。后续接通后将在此展示同赛道爆发倍率。
                </p>
              </section>

              {/* 评分依据 / 按需评估状态 */}
              {scoring ? (
                <section className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs text-primary flex items-center gap-2">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
                  <span>正在按「{currentAccount.name}」画像按需评估评分与切入角度…</span>
                </section>
              ) : data.score != null ? (
                <section className="rounded-xl border border-border bg-bg/40 p-3 text-xs text-muted-foreground space-y-1">
                  <div className="flex items-center justify-between font-semibold text-fg">
                    <span>AI 推荐评分（{currentAccount.name}）</span>
                    <span className="text-primary font-bold">{data.score.toFixed(1)} / 10 分</span>
                  </div>
                  {data.scoreReason ? (
                    <p className="text-[11px] leading-relaxed">{data.scoreReason}</p>
                  ) : null}
                </section>
              ) : (
                <section className="rounded-xl border border-border bg-bg/40 p-3 text-xs text-muted-foreground flex items-center justify-between gap-2">
                  <span className="text-[11px] leading-relaxed">
                    {scoreError
                      ? `暂未生成 AI 评分（${scoreError}），仍可直接选方向立项。`
                      : "尚未进行 AI 评分，可按需评估或直接选方向立项。"}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void runOnDemandScore()}
                    className="h-7 text-[11px] shrink-0"
                  >
                    {scoreError ? "重试评估" : "AI 评估"}
                  </Button>
                </section>
              )}
            </>
          ) : null}
        </div>

        {/* 3. 抽屉底部固定操作栏（100% 对齐参考站多账号拟态与说明） */}
        <footer className="border-t border-border px-5 py-3.5 bg-card shrink-0 space-y-2">
          <div className="flex items-center gap-2.5">
            {isLaunched && data?.contentCode ? (
              <Button
                variant="primary"
                onClick={() => {
                  onClose();
                  void navigate({ to: "/projects" });
                }}
                className="grow h-9 rounded-xl text-xs font-semibold shadow-xs flex items-center justify-center gap-1.5"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>打开已立项项目 →</span>
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={busy || isLaunched}
                onClick={() => {
                  onLaunch({
                    direction: selectedTemplate.title,
                    angle: selectedAnglePayload,
                  });
                }}
                className="grow h-9 rounded-xl text-xs font-semibold shadow-xs flex items-center justify-center gap-1.5"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>{launchButtonText}</span>
              </Button>
            )}

            {/* 次级按键：送进选题池 */}
            <Button
              variant="outline"
              disabled={busy || isSent || isLaunched}
              onClick={() => {
                // onSend 由父组件异步执行且不回传结果：不能在此断言成功，
                // 否则失败时也 toast「已送池」。改为中性提交提示，结果以选题池为准。
                onSend({ angle: selectedAnglePayload });
                toast("已提交送池请求，请到选题池确认结果");
                onClose();
              }}
              className="h-9 rounded-xl text-xs font-medium px-3 shrink-0"
            >
              {isSent ? "已送池" : "送进选题池"}
            </Button>
          </div>

          {/* 参考站核心声明：只回填，不自动生成 */}
          <div className="text-center text-[11px] text-muted-foreground">
            已选「<span className="text-fg font-medium">{selectedTemplate.title}</span>」，
            <span className="text-fg font-medium">只回填，不自动生成</span>
          </div>
        </footer>
      </SheetContent>
    </Sheet>
  );
}

function SectionHeader({ title }: { title: string }) {
  return <h3 className="text-xs font-bold text-fg tracking-tight">{title}</h3>;
}
