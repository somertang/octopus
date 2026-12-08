import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CalendarDays,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Heart,
  LayoutGrid,
  Link2,
  ListTree,
  MessageCircle,
  MessageSquare,
  PlugZap,
  Plus,
  Sparkles,
  Star,
  ThumbsUp,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card, CardGridSkeleton, Input, PageHeader, PageScroll, Select } from "@/components/ui";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { api, type ContentRow, type ProjectDto, type ReferenceBloggerDto, type ReferenceItemDto } from "@/lib/api";
import { Markdown } from "@/components/ai-elements/markdown";
import { cn } from "@/lib/cn";
import { useConfirm } from "@/lib/useConfirm";
import { useWorkspace } from "@/state/workspace";

// ---------- 平台 / 类型 标签映射 ----------

const PLATFORM_LABEL: Record<string, string> = {
  xhs: "小红书",
  zhihu: "知乎",
  wechat_mp: "公众号",
  web: "网页/片段",
};

const PLATFORM_TONE: Record<string, "attention" | "acct" | "success" | "muted"> = {
  xhs: "acct",
  zhihu: "acct",
  wechat_mp: "acct",
  web: "muted",
};

const KIND_LABEL: Record<string, string> = {
  xhs_note: "笔记",
  zhihu_answer: "回答",
  zhihu_article: "文章",
  wechat_article: "文章",
  web_article: "网页",
  selection: "片段",
};

/** 数字缩写：12345 -> 1.2万 */
function compact(n?: number | null): string {
  if (n == null) return "—";
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}千`;
  return String(n);
}

/** 平台色点（与 TopicsPage 状态角标同源配色体系） */
function platformDot(platform: string): string {
  switch (platform) {
    case "xhs":
      return "bg-acct";
    case "zhihu":
      return "bg-info";
    case "wechat_mp":
      return "bg-acct";
    default:
      return "bg-muted-foreground/60";
  }
}

function timeShort(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  const day = 86400000;
  if (diff < day) return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (diff < day * 7) return `${Math.floor(diff / day)} 天前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function dateGroup(iso: string): string {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
  return `${y}-${m}-${day} · ${week}`;
}

type View = "gallery" | "timeline" | "bloggers";
type SortKey = "captured_desc" | "likes_desc" | "favorites_desc" | "published_desc";

const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: "captured_desc", label: "最新收录" },
  { value: "likes_desc", label: "点赞最高" },
  { value: "favorites_desc", label: "收藏最高" },
  { value: "published_desc", label: "发布时间" },
];

export function ReferenceLibraryPage({ onCount }: { onCount?: (n: number) => void } = {}) {
  const navigate = useNavigate();
  const { account, currentAccountId, currentSpace } = useWorkspace();
  const { confirmAsk } = useConfirm();

  /** 上报列表条数给融合页 Tab（ref 传回调，避免进入 load 的依赖数组）。 */
  const onCountRef = useRef(onCount);
  useEffect(() => {
    onCountRef.current = onCount;
  }, [onCount]);

  const [view, setView] = useState<View>("gallery");
  const [platform, setPlatform] = useState<string>("all");
  const [starredOnly, setStarredOnly] = useState(false);
  const [sort, setSort] = useState<SortKey>("captured_desc");

  const [items, setItems] = useState<ReferenceItemDto[]>([]);
  const [bloggers, setBloggers] = useState<ReferenceBloggerDto[]>([]);
  const [counts, setCounts] = useState({ total: 0, xhs: 0, zhihu: 0, wechat_mp: 0, web: 0, starred: 0, bloggers: 0 });
  const [loading, setLoading] = useState(true);

  // 用 counts.total（全量）而不是 items.length：items 会随「来源筛选」变化，
  // Tab 上应当是「库里一共收录了多少条」，不是当前筛选剩几条。
  useEffect(() => {
    onCountRef.current?.(counts.total);
  }, [counts.total]);

  const [detail, setDetail] = useState<ReferenceItemDto | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [attachProjectId, setAttachProjectId] = useState<string>("");
  const [attachingProject, setAttachingProject] = useState(false);

  const load = async (sortKey: SortKey = sort) => {
    setLoading(true);
    try {
      const res = await api.references({
        account,
        workspaceId: currentSpace?.id,
        sort: sortKey,
      });
      setItems(res.items);
      setCounts(res.counts);
      if (view === "bloggers") {
        const b = await api.referenceBloggers(account, currentSpace?.id);
        setBloggers(b.bloggers);
      }
    } catch {
      toast.error("参考库加载失败，请重试");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, view, currentSpace?.id]);

  useEffect(() => {
    void load(sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort]);

  const filtered = useMemo(() => {
    let list = items;
    if (platform !== "all") list = list.filter((i) => i.platform === platform);
    if (starredOnly) list = list.filter((i) => i.starred);
    return list;
  }, [items, platform, starredOnly]);

  const openDetail = (item: ReferenceItemDto) => {
    setDetail(item);
    setDetailOpen(true);
    setAttachProjectId("");
    // 预取当前账号内容列表与当前空间内容项目，供「附加到现有期次 / 加入内容项目选材」使用
    api
      .contents(account, currentSpace?.id)
      .catch(() => {});
    api
      .projects(currentSpace?.id)
      .then((r) => setProjects(r.projects))
      .catch(() => {});
  };

  /** A10：从参考库条目加入指定内容项目（或新建项目）并跳转，保留出处引用与摘录。 */
  const onAttachToProject = async (createNew = false) => {
    if (!detail) return;
    setAttachingProject(true);
    try {
      const spaceId = currentSpace?.id;
      let targetProjectId = createNew ? "" : attachProjectId;
      if (!targetProjectId) {
        const created = await api.createProject({
          title: detail.title,
          intent: detail.excerpt || "",
          accountId: currentAccountId,
          workspace: spaceId,
        });
        targetProjectId = created.project.id;
      }
      await api.addProjectMaterial(targetProjectId, {
        sourceType: "reference",
        sourceId: detail.id,
        title: detail.title,
        excerpt: (detail.contentMd || detail.excerpt || "").slice(0, 1200),
        sourceUrl: detail.sourceUrl ?? null,
        provenance: { platform: detail.platform, authorName: detail.authorName },
        workspace: spaceId,
      });
      toast.success("已保留参考出处并加入内容项目");
      setDetailOpen(false);
      await navigate({ to: "/projects/$projectId", params: { projectId: targetProjectId } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "加入内容项目失败");
    } finally {
      setAttachingProject(false);
    }
  };

  const onLaunch = async () => {
    if (!detail) return;
    try {
      const res = await api.launchFromReference(detail.id, { title: detail.title });
      if (res.ok && res.projectId) {
        toast.success(res.created ? "已创建内容项目" : "已打开已有内容项目");
        setDetailOpen(false);
        navigate({ to: "/projects/$projectId", params: { projectId: res.projectId } });
      } else { toast.error("立项失败，请重试"); }
    } catch (e) { toast.error(e instanceof Error ? e.message : "立项失败"); }
  };

  const onToTopic = async () => {
    if (!detail) return;
    const res = await api.convertReferenceToTopic(detail.id, { title: detail.title });
    if (res.ok) {
      toast.success(res.created ? "已加入选题池" : "选题池已有对应选题");
      setDetailOpen(false);
      navigate({ to: "/topics" });
    } else {
      toast.error("加入选题池失败");
    }
  };

  const onDelete = async (item: ReferenceItemDto) => {
    try {
      await api.deleteReferenceItem(item.id);
      toast.success("已删除");
      setDetailOpen(false);
      void load(sort);
    } catch {
      toast.error("删除失败，请重试");
    }
  };

  const onToggleStar = async (item: ReferenceItemDto) => {
    const next = !item.starred;
    setDetail({ ...item, starred: next });
    try {
      await api.updateReferenceItem(item.id, { starred: next });
      void load(sort);
    } catch {
      setDetail(item);
      toast.error("更新星标失败，请重试");
    }
  };

  // ---------- 渲染 ----------

  const pill = (key: string, label: string, count: number) => (
    <button
      key={key}
      onClick={() => {
        if (key === "star") setStarredOnly((v) => !v);
        else setPlatform(key);
      }}
      className={cn(
        "h-7 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors",
        (key === "star" ? starredOnly : platform === key)
          ? "border-primary/40 bg-primary/10 text-primary"
          : "border-border bg-card text-muted-foreground hover:bg-bg",
      )}
    >
      {label} {count}
    </button>
  );

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="参考库"
        sub={`已收录 ${counts.total} 条 · 对标博主 ${counts.bloggers} 位 · 从浏览器一键剪藏，在这里拆解爆款、直接立项`}
        right={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setGuideOpen(true)}>
              <PlugZap className="size-3.5" />
              安装插件
            </Button>
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="size-3.5" />
              手动新建
            </Button>
          </div>
        }
      />

      {/* 视图切换 + 排序 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-0.5">
          {(
            [
              { key: "gallery", label: "画廊", icon: LayoutGrid },
              { key: "timeline", label: "时间轴", icon: ListTree },
              { key: "bloggers", label: "博主", icon: Users },
            ] as Array<{ key: View; label: string; icon: typeof LayoutGrid }>
          ).map((t) => (
            <button
              key={t.key}
              onClick={() => setView(t.key)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors",
                view === t.key ? "bg-fg text-bg" : "text-muted-foreground hover:text-fg",
              )}
            >
              <t.icon className="size-3.5" />
              {t.label}
            </button>
          ))}
        </div>
        {view !== "bloggers" && (
          <Select
            aria-label="参考库排序方式"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            className="h-7 w-32 text-xs"
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
      </div>

      {/* 来源筛选 pill（带计数，沿用 R2 规范）；窄视口横向滚动，避免最后一项独占一行 */}
      {view !== "bloggers" && (
        <div className="mb-4 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {pill("all", "全部", counts.total)}
          {pill("xhs", "小红书", counts.xhs)}
          {pill("zhihu", "知乎", counts.zhihu)}
          {pill("wechat_mp", "公众号", counts.wechat_mp)}
          {pill("web", "网页/片段", counts.web)}
          {pill("star", "★ 星标", counts.starred)}
        </div>
      )}

      {loading ? (
        <CardGridSkeleton count={6} />
      ) : view === "bloggers" ? (
        <BloggerView
          bloggers={bloggers}
          items={items}
          onOpen={openDetail}
          onCreate={() => setCreateOpen(true)}
          onGuide={() => setGuideOpen(true)}
          onDeleteBlogger={async (id) => {
            try {
              await api.deleteReferenceBlogger(id);
              toast.success("已删除博主");
              void load(sort);
            } catch {
              toast.error("删除博主失败，请重试");
            }
          }}
        />
      ) : items.length === 0 ? (
        <EmptyGuide onCreate={() => setCreateOpen(true)} onGuide={() => setGuideOpen(true)} />
      ) : view === "timeline" ? (
        <TimelineView items={filtered} onOpen={openDetail} />
      ) : (
        <GalleryView
          items={filtered}
          onOpen={openDetail}
          onToggleStar={async (item) => {
            try {
              await api.updateReferenceItem(item.id, { starred: !item.starred });
              void load(sort);
            } catch {
              toast.error("更新星标失败，请重试");
            }
          }}
          onClearFilters={() => {
            setPlatform("all");
            setStarredOnly(false);
          }}
        />
      )}

      {/* 详情抽屉 */}
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetContent
          side="right"
          overlayClassName="bg-black/35 backdrop-blur-sm"
          className="w-full gap-0 overflow-hidden p-0 data-[side=right]:sm:max-w-2xl"
        >
          {detail && (
            <>
              <SheetHeader className="shrink-0 gap-2 border-b border-border px-5 pb-4 pr-14 pt-5">
                <SheetTitle className="text-lg leading-snug">{detail.title}</SheetTitle>
                <SheetDescription className="flex flex-wrap items-center gap-2">
                  <Badge tone={PLATFORM_TONE[detail.platform] ?? "muted"}>
                    {PLATFORM_LABEL[detail.platform] ?? detail.platform}
                  </Badge>
                  <Badge tone="muted">{KIND_LABEL[detail.kind] ?? detail.kind}</Badge>
                  {detail.authorName && <span className="text-xs text-muted-foreground">作者 {detail.authorName}</span>}
                  {detail.publishedAt && (
                    <span className="text-xs text-muted-foreground">· {detail.publishedAt.slice(0, 10)}</span>
                  )}
                </SheetDescription>
              </SheetHeader>

              {/* 独立滚动区：头部与底部操作固定，只有正文滚动 */}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
                <div className="space-y-4">
                {/* 封面：有真实封面才占版面；缺失时头部已有标题/平台/作者，不放大块空白。
                    有图但加载失败时仍由 ReferenceCover 兜底，避免整块塌掉。 */}
                {detail.coverUrl || detail.localCoverPath ? (
                  <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg border border-border bg-border/40">
                    <ReferenceCover item={detail} variant="detail" />
                  </div>
                ) : null}

                {/* 互动指标 */}
                <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                  {detail.stats.likes != null && (
                    <span className="flex items-center gap-1">
                      <ThumbsUp className="size-3.5" /> {compact(detail.stats.likes)}
                    </span>
                  )}
                  {detail.stats.favorites != null && (
                    <span className="flex items-center gap-1">
                      <Star className="size-3.5" /> {compact(detail.stats.favorites)}
                    </span>
                  )}
                  {detail.stats.comments != null && (
                    <span className="flex items-center gap-1">
                      <MessageCircle className="size-3.5" /> {compact(detail.stats.comments)}
                    </span>
                  )}
                  {detail.publishedAt && (
                    <span className="flex items-center gap-1">
                      <CalendarDays className="size-3.5" /> {detail.publishedAt.slice(0, 10)}
                    </span>
                  )}
                  <a
                    href={detail.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 text-primary hover:underline"
                  >
                    <ExternalLink className="size-3.5" /> 打开原网页
                  </a>
                </div>

                {/* 正文 */}
                {detail.contentMd ? (
                  <div className="break-words rounded-lg border border-border bg-bg p-3 text-sm leading-relaxed">
                    <Markdown>{detail.contentMd}</Markdown>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{detail.excerpt ?? "暂无正文"}</p>
                )}

                {/* 标签 */}
                {detail.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {detail.tags.map((t) => (
                      <span key={t} className="rounded-full bg-border/60 px-2 py-0.5 text-xs text-muted-foreground">
                        #{t}
                      </span>
                    ))}
                  </div>
                )}

                {/* 高赞评论 */}
                {detail.comments.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold">高赞评论</h3>
                    {detail.comments.slice(0, 10).map((c, i) => (
                      <div key={c.id ?? i} className="rounded-lg border border-border bg-bg p-2.5 text-xs">
                        <div className="mb-1 flex items-center justify-between text-muted-foreground">
                          <span className="font-medium text-fg">{c.author ?? "匿名"}</span>
                          {c.likes != null && <span>赞 {c.likes}</span>}
                        </div>
                        <p className="leading-relaxed">{c.content}</p>
                        {c.subComments?.map((s, j) => (
                          <p key={j} className="mt-1 pl-3 text-muted-foreground">
                            {s.author ? `${s.author}：` : ""}
                            {s.content}
                          </p>
                        ))}
                      </div>
                    ))}
                  </div>
                )}

                {/* 人工批注 */}
                {detail.analysis.userNotes && (
                  <div className="rounded-lg border border-attention/30 bg-attention-subtle/30 p-3 text-xs">
                    <div className="mb-1 font-medium text-attention-strong">我的批注</div>
                    <p className="leading-relaxed">{detail.analysis.userNotes}</p>
                  </div>
                )}

                {/* 加入内容项目选材（A10 跨入口） */}
                <div className="rounded-lg border border-border bg-bg p-3">
                  <div className="mb-2 text-xs font-medium text-muted-foreground">加入内容项目选材（保留参考出处）</div>
                  <div className="flex flex-wrap gap-2">
                    <Select
                      aria-label="选择目标内容项目"
                      value={attachProjectId}
                      onChange={(e) => setAttachProjectId(e.target.value)}
                      className="h-8 min-w-0 flex-1"
                    >
                      <option value="">选择已有内容项目…</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </Select>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!attachProjectId || attachingProject}
                      onClick={() => void onAttachToProject(false)}
                    >
                      加入项目
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={attachingProject}
                      onClick={() => void onAttachToProject(true)}
                    >
                      以此新建项目
                    </Button>
                  </div>
                </div>

                </div>
              </div>

              <SheetFooter className="shrink-0 flex-row flex-wrap items-center gap-2 border-t border-border px-5 py-3">
                <Button variant="primary" onClick={onLaunch}>
                  <Sparkles className="size-3.5" />
                  以此立项 →
                </Button>
                <Button variant="outline" onClick={onToTopic}>
                  加入选题池
                </Button>
                <Button variant="ghost" size="icon-sm" onClick={() => onToggleStar(detail)} title={detail.starred ? "取消星标" : "星标"}>
                  <Star className={cn("size-4", detail.starred && "fill-attention text-attention")} />
                </Button>
                <span className="flex-1" />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => {
                    void (async () => {
                      const ok = await confirmAsk({
                        title: `删除「${detail.title}」？`,
                        description: "这条参考会从参考库移除，已立项的内容不受影响。",
                        confirmText: "删除",
                        destructive: true,
                      });
                      if (ok) void onDelete(detail);
                    })();
                  }}
                  title="删除"
                  aria-label="删除这条参考"
                >
                  <Trash2 className="size-4 text-danger" />
                </Button>
              </SheetFooter>
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* 手动新建 */}
      <CreateSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        account={account}
        onDone={() => {
          setCreateOpen(false);
          void load(sort);
        }}
      />

      {/* 安装插件指引 */}
      <GuideSheet open={guideOpen} onClose={() => setGuideOpen(false)} account={account} />
    </PageScroll>
  );
}

// ---------- 封面（真实图 + 平台化兜底） ----------

type CoverTone = {
  /** 兜底底色（平台语义色低透明度） */
  surface: string;
  /** 兜底文字与图标颜色 */
  ink: string;
  Icon: typeof Link2;
  label: string;
};

const COVER_TONE_WEB: CoverTone = {
  surface: "bg-border/40",
  ink: "text-muted-foreground",
  Icon: Globe,
  label: "网页",
};

const COVER_TONE: Record<string, CoverTone> = {
  xhs: { surface: "bg-acct/10", ink: "text-acct-text", Icon: Heart, label: "小红书" },
  zhihu: { surface: "bg-info/10", ink: "text-info", Icon: BookOpen, label: "知乎" },
  wechat_mp: { surface: "bg-acct/10", ink: "text-acct-text", Icon: MessageSquare, label: "公众号" },
  web: COVER_TONE_WEB,
};

function coverTone(platform: string): CoverTone {
  return COVER_TONE[platform] ?? COVER_TONE_WEB;
}

/** 摘要里常带 Markdown 图片/链接语法，兜底封面只展示纯文本 */
function plainExcerpt(s?: string | null): string {
  if (!s) return "";
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 参考条目封面。
 *
 * 三类情况统一在这里处理，避免每个视图各写一套：
 * 1. 有封面地址 → 先铺平台色骨架，加载成功淡入；`onError` 自动切兜底（接口 404 / 防盗链 / 图挂了都覆盖）。
 * 2. 无封面地址 → 直接渲染兜底封面，不再是灰色空框。
 * 3. 比例不一致 → 外层 aspect 容器固定比例，图片统一 `object-cover`，不撑破卡片也不留黑边。
 */
function ReferenceCover({
  item,
  variant = "card",
}: {
  item: ReferenceItemDto;
  variant?: "card" | "detail";
}) {
  const { currentSpace } = useWorkspace();
  const hasCover = Boolean(item.coverUrl || item.localCoverPath);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(hasCover ? "loading" : "failed");
  const tone = coverTone(item.platform);

  if (!hasCover || status === "failed") {
    return <CoverFallback item={item} tone={tone} variant={variant} />;
  }

  return (
    <>
      {status === "loading" && (
        <div className={cn("absolute inset-0 animate-pulse", tone.surface)} aria-hidden="true" />
      )}
      <img
        src={`/api/references/cover/${item.id}?workspace=${encodeURIComponent(currentSpace?.id ?? "")}`}
        alt={item.title}
        loading="lazy"
        decoding="async"
        onLoad={() => setStatus("ready")}
        onError={() => setStatus("failed")}
        className={cn(
          "h-full w-full object-cover transition-[opacity,transform] duration-300",
          status === "ready" ? "opacity-100" : "opacity-0",
          variant === "card" && "group-hover:scale-[1.03]",
        )}
      />
    </>
  );
}

function CoverFallback({
  item,
  tone,
  variant,
}: {
  item: ReferenceItemDto;
  tone: CoverTone;
  variant: "card" | "detail";
}) {
  const { Icon } = tone;
  const excerptText = variant === "card" ? plainExcerpt(item.excerpt) : "";
  return (
    <div className={cn("relative flex h-full w-full flex-col justify-between overflow-hidden p-3.5", tone.surface)}>
      {/* 平台图标水印：只营造氛围，不承载信息，对读屏隐藏 */}
      <Icon
        aria-hidden="true"
        strokeWidth={1.25}
        className={cn(
          "pointer-events-none absolute -right-4 -bottom-6 opacity-[0.09]",
          variant === "card" ? "size-28" : "size-36",
          tone.ink,
        )}
      />
      <span className={cn("relative flex items-center gap-1.5 text-[11px] font-medium", tone.ink)}>
        <Icon className="size-3.5" aria-hidden="true" />
        {tone.label}
      </span>
      {variant === "card" ? (
        // 卡片下方已有标题，这里放摘要：信息互补，而不是把同一段话读两遍
        excerptText ? (
          <p className={cn("relative line-clamp-2 text-xs leading-relaxed opacity-70", tone.ink)}>{excerptText}</p>
        ) : null
      ) : (
        <p className={cn("relative line-clamp-2 text-base font-semibold leading-snug", tone.ink)}>{item.title}</p>
      )}
    </div>
  );
}

// ---------- 画廊视图 ----------

function GalleryView({
  items,
  onOpen,
  onToggleStar,
  onClearFilters,
}: {
  items: ReferenceItemDto[];
  onOpen: (item: ReferenceItemDto) => void;
  onToggleStar: (item: ReferenceItemDto) => void;
  /** 筛选后为空时给一条出路，避免用户停在死胡同里 */
  onClearFilters?: () => void;
}) {
  if (items.length === 0)
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border py-14">
        <p className="text-sm text-muted-foreground">当前筛选下没有参考条目</p>
        {onClearFilters && (
          <Button variant="outline" size="sm" onClick={onClearFilters}>
            清空筛选
          </Button>
        )}
      </div>
    );
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      {items.map((item) => (
        <article
          key={item.id}
          role="button"
          tabIndex={0}
          onClick={() => onOpen(item)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpen(item);
            }
          }}
          aria-label={`打开参考：${item.title}`}
          className="group flex cursor-pointer flex-col overflow-hidden rounded-lg border border-border bg-card transition-[box-shadow,border-color] duration-200 hover:border-border/70 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <div className="relative aspect-[16/9] w-full overflow-hidden bg-border/40">
            <ReferenceCover item={item} />
            {/* 星标：hover 时出现，键盘聚焦或已星标时也常驻可见，避免「只有鼠标才能用」 */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleStar(item);
              }}
              aria-label={item.starred ? "取消星标" : "加星标"}
              aria-pressed={item.starred}
              className={cn(
                "absolute right-2 top-2 rounded-full bg-black/45 p-1.5 text-white backdrop-blur-sm transition-opacity",
                "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100",
                item.starred && "opacity-100",
              )}
            >
              <Star className={cn("size-3.5", item.starred && "fill-yellow-400 text-yellow-400")} />
            </button>
          </div>
          <div className="flex flex-1 flex-col gap-2 p-3.5">
            <div className="flex items-center gap-1.5">
              <span className={cn("size-1.5 rounded-full", platformDot(item.platform))} aria-hidden="true" />
              <Badge tone={PLATFORM_TONE[item.platform] ?? "muted"}>{PLATFORM_LABEL[item.platform] ?? item.platform}</Badge>
              {item.starred && <Star className="size-3 fill-attention text-attention" aria-label="已星标" />}
            </div>
            <p className="line-clamp-2 text-sm font-medium leading-snug">{item.title}</p>
            <div className="mt-auto flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate">{item.authorName ?? plainExcerpt(item.excerpt).slice(0, 14)}</span>
              <span className="flex shrink-0 items-center gap-2">
                {item.stats.likes != null && (
                  <span className="flex items-center gap-0.5">
                    <ThumbsUp className="size-3" aria-hidden="true" /> {compact(item.stats.likes)}
                  </span>
                )}
                {timeShort(item.capturedAt)}
              </span>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

// ---------- 时间轴视图 ----------

function TimelineView({
  items,
  onOpen,
}: {
  items: ReferenceItemDto[];
  onOpen: (item: ReferenceItemDto) => void;
}) {
  const groups = useMemo(() => {
    const map = new Map<string, ReferenceItemDto[]>();
    for (const item of items) {
      const key = dateGroup(item.capturedAt);
      const arr = map.get(key) ?? [];
      arr.push(item);
      map.set(key, arr);
    }
    return Array.from(map.entries());
  }, [items]);

  if (groups.length === 0)
    return <p className="py-12 text-center text-sm text-muted-foreground">当前筛选下没有参考条目</p>;

  return (
    <div className="space-y-6">
      {groups.map(([date, list]) => (
        <div key={date}>
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="size-2 rounded-full bg-border" />
            {date}
            <span className="text-muted-foreground/60">· {list.length} 条</span>
          </div>
          <div className="space-y-1.5">
            {list.map((item) => (
              <button
                key={item.id}
                onClick={() => onOpen(item)}
                className="flex w-full items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:bg-bg"
              >
                <span className={cn("size-2 shrink-0 rounded-full", platformDot(item.platform))} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{item.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {PLATFORM_LABEL[item.platform] ?? item.platform}
                    {item.authorName ? ` · ${item.authorName}` : ""}
                    {item.stats.likes != null ? ` · 赞 ${compact(item.stats.likes)}` : ""}
                  </span>
                </span>
                {item.starred && <Star className="size-3.5 shrink-0 fill-attention text-attention" />}
                <span className="shrink-0 text-xs text-muted-foreground">{timeShort(item.capturedAt)}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------- 博主视图 ----------

/** 博主头像：无地址或加载失败都退回首字，避免列表里出现破图 */
function BloggerAvatar({ url, name }: { url?: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-border text-xs text-muted-foreground">
        {name.slice(0, 1)}
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={name}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="size-9 shrink-0 rounded-full object-cover"
    />
  );
}

function BloggerView({
  bloggers,
  items,
  onOpen,
  onCreate,
  onGuide,
  onDeleteBlogger,
}: {
  bloggers: ReferenceBloggerDto[];
  items: ReferenceItemDto[];
  onOpen: (item: ReferenceItemDto) => void;
  onCreate: () => void;
  onGuide: () => void;
  onDeleteBlogger: (id: string) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const { confirmAsk } = useConfirm();
  const active = selected ? bloggers.find((b) => b.id === selected) : bloggers[0];

  useEffect(() => {
    if (!selected && bloggers.length) setSelected(bloggers[0]!.id);
  }, [bloggers, selected]);

  const notes = useMemo(
    () => (active ? items.filter((i) => i.bloggerId === active.id) : []),
    [items, active],
  );

  if (bloggers.length === 0)
    return (
      <Card className="space-y-3 py-14 text-center">
        <p className="text-sm font-medium text-fg">还没有订阅任何对标博主</p>
        <p className="mx-auto max-w-md text-xs text-muted-foreground">
          安装采集插件后在小红书博主页收录，或先手动建一条参考。
        </p>
        <div className="flex justify-center gap-2">
          <Button variant="primary" size="sm" onClick={onGuide}>
            <PlugZap className="size-3.5" />
            安装插件
          </Button>
          <Button variant="outline" size="sm" onClick={onCreate}>
            <Plus className="size-3.5" />
            手动新建
          </Button>
        </div>
      </Card>
    );

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[240px_1fr]">
      {/* 博主列表 */}
      <div className="space-y-1.5">
        {bloggers.map((b) => (
          <div
            key={b.id}
            role="button"
            tabIndex={0}
            onClick={() => setSelected(b.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setSelected(b.id);
              }
            }}
            aria-label={`查看博主 ${b.nickname}`}
            className={cn(
              "flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
              active?.id === b.id ? "border-primary/40 bg-primary/10" : "border-border bg-card hover:bg-bg",
            )}
          >
            <BloggerAvatar url={b.avatarUrl} name={b.nickname} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{b.nickname}</span>
              <span className="block truncate text-xs text-muted-foreground">
                粉 {compact(b.followersCount)} · {b.capturedNotesCount} 篇
              </span>
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void (async () => {
                  const ok = await confirmAsk({
                    title: `删除博主「${b.nickname}」？`,
                    description: "只会移除这条博主记录，已收录的笔记仍留在参考库里。",
                    confirmText: "删除",
                    destructive: true,
                  });
                  if (ok) onDeleteBlogger(b.id);
                })();
              }}
              aria-label={`删除博主 ${b.nickname}`}
              className="text-muted-foreground hover:text-danger"
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
      </div>

      {/* 该博主作品墙 */}
      <div className="space-y-3">
        {active && (
          <div className="text-sm text-muted-foreground">
            {active.nickname}
            {active.handle ? ` · 小红书号 ${active.handle}` : ""} · 收录 {notes.length} 篇
            {active.avgLikes ? ` · 平均赞 ${compact(Math.round(active.avgLikes))}` : ""}
          </div>
        )}
        {notes.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">该博主还没有收录的笔记</p>
        ) : (
          <GalleryView items={notes} onOpen={onOpen} onToggleStar={async () => {}} />
        )}
      </div>
    </div>
  );
}

// ---------- 空态引导（A8 空态分型：引导型） ----------

function EmptyGuide({ onCreate, onGuide }: { onCreate: () => void; onGuide: () => void }) {
  const steps = [
    { n: "01", title: "加载 Octopus 剪藏插件", desc: "在设置页或点右上角「安装插件」，把 dist 目录装入 Chrome。" },
    { n: "02", title: "浏览小红书 / 知乎 / 公众号 / 网页", desc: "点右下侧停靠胶囊、划词浮标「存金句」、快捷键 Alt+S 或打开插件面板随手写批注与标签。" },
    { n: "03", title: "在这里拆解爆款、直接立项", desc: "正文、高赞评论、原帖链接与你的拆解批注一起进库，一键转为选题或新期次。" },
  ];
  return (
    <div className="mx-auto max-w-2xl py-10">
      <div className="mb-6 text-center">
        <Sparkles className="mx-auto mb-2 size-8 text-primary" />
        <h2 className="text-lg font-semibold">参考库还是空的</h2>
        <p className="mt-1 text-sm text-muted-foreground">把刷到的爆款笔记、对标博主和深度长文沉淀成你的私有弹药库</p>
      </div>
      <div className="space-y-3">
        {steps.map((s) => (
          <div key={s.n} className="flex items-start gap-3 rounded-lg border border-border bg-card p-4">
            <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">{s.n}</span>
            <div className="min-w-0">
              <div className="text-sm font-medium">{s.title}</div>
              <p className="mt-0.5 text-xs text-muted-foreground">{s.desc}</p>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-6 flex justify-center gap-2">
        <Button variant="primary" onClick={onGuide}>
          <PlugZap className="size-3.5" />
          安装插件
        </Button>
        <Button variant="outline" onClick={onCreate}>
          <Plus className="size-3.5" />
          先手动建一条
        </Button>
      </div>
    </div>
  );
}

// ---------- 手动新建 ----------

function CreateSheet({
  open,
  onClose,
  account,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  account: string;
  onDone: () => void;
}) {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [platform, setPlatform] = useState<"xhs" | "zhihu" | "wechat_mp" | "web">("web");
  const [content, setContent] = useState("");
  const [tags, setTags] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setTitle("");
      setUrl("");
      setPlatform("web");
      setContent("");
      setTags("");
    }
  }, [open]);

  const submit = async () => {
    if (!title.trim()) {
      toast.error("标题不能为空");
      return;
    }
    setSaving(true);
    try {
      const res = await api.captureReferenceItem({
        account,
        item: {
          title: title.trim(),
          sourceUrl: url.trim() || `manual://${Date.now()}`,
          platform,
          contentMd: content.trim() || null,
          tags: tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        },
      });
      toast.success(res.duplicate ? "已更新已有条目" : "已收录");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "收录失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="right" className="w-full max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle>手动新建参考条目</SheetTitle>
          <SheetDescription>没装插件也能把文案或链接先沉淀进库</SheetDescription>
        </SheetHeader>
        <div className="space-y-3 px-4">
          <div>
            <label htmlFor="ref-create-title" className="mb-1 block text-xs font-medium text-muted-foreground">标题 *</label>
            <Input id="ref-create-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="给这条参考起个标题" />
          </div>
          <div>
            <label htmlFor="ref-create-url" className="mb-1 block text-xs font-medium text-muted-foreground">来源链接（可选）</label>
            <Input id="ref-create-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
          </div>
          <div>
            <label htmlFor="ref-create-platform" className="mb-1 block text-xs font-medium text-muted-foreground">平台</label>
            <Select id="ref-create-platform" value={platform} onChange={(e) => setPlatform(e.target.value as typeof platform)}>
              <option value="xhs">小红书</option>
              <option value="zhihu">知乎</option>
              <option value="wechat_mp">公众号</option>
              <option value="web">网页/片段</option>
            </Select>
          </div>
          <div>
            <label htmlFor="ref-create-content" className="mb-1 block text-xs font-medium text-muted-foreground">正文 / 摘要（Markdown）</label>
            <textarea
              id="ref-create-content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={8}
              className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
              placeholder="粘贴笔记正文或摘录重点…"
            />
          </div>
          <div>
            <label htmlFor="ref-create-tags" className="mb-1 block text-xs font-medium text-muted-foreground">标签（逗号分隔）</label>
            <Input id="ref-create-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="如：超市避坑, 低粉爆款" />
          </div>
        </div>
        <SheetFooter>
          <Button variant="primary" disabled={saving} onClick={submit}>
            {saving ? "收录中…" : "收录进参考库"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ---------- 安装插件指引 ----------

function GuideSheet({
  open,
  onClose,
  account,
}: {
  open: boolean;
  onClose: () => void;
  account: string;
}) {
  const [status, setStatus] = useState<{ extensionBuilt: boolean; extensionDistPath: string; accounts: Array<{ id: string; slug: string; name: string; platform: string }> } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      api.extensionStatus({ account }).then((s) => {
        setStatus({ extensionBuilt: s.extensionBuilt, extensionDistPath: s.extensionDistPath, accounts: s.accounts });
      }).catch(() => {});
    }
  }, [open, account]);

  const copyPath = async () => {
    if (!status?.extensionDistPath) return;
    await navigator.clipboard.writeText(status.extensionDistPath);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="right" className="w-full max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle>安装 Chrome 采集插件</SheetTitle>
          <SheetDescription>Octopus 采集助手 · 只做收录，不碰你的发布权限</SheetDescription>
        </SheetHeader>
        <div className="space-y-3 px-4 text-sm">
          <div className="flex items-center gap-2 rounded-lg border border-border bg-bg p-3">
            <span className={cn("size-2 rounded-full", status?.extensionBuilt ? "bg-success" : "bg-muted-foreground/60")} />
            <span>{status?.extensionBuilt ? "插件已构建，可直接加载" : "插件尚未构建（开发模式下运行 `pnpm --filter @ws/extension build`）"}</span>
          </div>
          <ol className="list-decimal space-y-2 pl-5 text-muted-foreground">
            <li>
              打开 Chrome，访问 <code className="rounded bg-bg px-1">chrome://extensions</code>
            </li>
            <li>右上角打开「开发者模式」</li>
            <li>点「加载已解压的扩展程序」，选择下面的目录</li>
          </ol>
          <div className="flex items-center gap-2 rounded-lg border border-border bg-bg p-2">
            <code className="min-w-0 flex-1 truncate text-xs">{status?.extensionDistPath ?? "…"}</code>
            <Button variant="outline" size="sm" onClick={copyPath}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "已复制" : "复制"}
            </Button>
          </div>
          <div className="rounded-lg border border-border bg-bg p-3 text-xs text-muted-foreground">
            安装后，在小红书笔记/博主、知乎回答/专栏、公众号文章页右下侧会出现停靠剪藏胶囊；在任意网页选中文字可一键「存金句 / 加批注」，或按快捷键 <code className="rounded bg-card px-1">Alt+S</code>（Mac 为 <code className="rounded bg-card px-1">Option+S</code>）秒存。
            <br />
            <br />
            当前已识别 {status?.accounts.length ?? 0} 个工作区账号，收录默认归入你正在使用的账号（创作者后台运营数据统一由「数据与复盘 → 只读自动采数」负责）。
          </div>
        </div>
        <SheetFooter>
          <Button variant="outline" onClick={onClose}>
            <X className="size-3.5" />
            知道了
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
