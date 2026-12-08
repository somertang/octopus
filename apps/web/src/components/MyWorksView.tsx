/**
 * 「我的作品」作品墙（参考图形态：带文件夹的稿件管理器）。
 *
 * - 我的账号区：圆形头像横排 + 首位「+ 添加账号」
 * - 文件夹（平铺）+ 作品网格/列表 + 空态
 * - 「创建账号档案」弹窗：粘贴主页链接或分享文案 → 本地识别 → 开始采集
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, FolderPlus, Loader2, Plus, X } from "lucide-react";
import { Badge, Button, Card, Input, PageHeader, PageScroll } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PlatformLogo } from "@/components/brand/PlatformLogo";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";
import {
  api,
  type MyWorkComment,
  type MyWorkFolder,
  type MyWorkItem,
  type MyWorkMedia,
} from "@/lib/api";

/**
 * 堵点 4：采集失败原因兜底解码。
 * 后端已把上游 JSON 解析成可读中文；这里再兜一层，避免任何漏网的 \uXXXX / 原始 JSON 泄漏到 toast。
 */
function friendlyCollectError(message: string | undefined): string | undefined {
  if (!message || !message.trim()) return undefined;
  const text = message.trim();
  // 兼容「HTTP 500: {"error":"..."}」这类外层状态码前缀：先剥前缀再做 JSON 解析
  const stripped = text.replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  const candidate = stripped || text;
  // {"error":"解析..."} 这类原始 JSON：解析并取字段，JSON.parse 会自动解码 unicode 转义
  if (candidate.startsWith("{")) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      for (const key of ["error", "message", "detail", "reason", "errmsg"]) {
        const value = parsed[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    } catch {
      /* 非 JSON，走下方 unicode 解码 */
    }
  }
  // 孤立的 \uXXXX 转义（无外层 JSON）
  if (/\\u[0-9a-fA-F]{4}/.test(candidate)) {
    try {
      return JSON.parse(`"${candidate.replace(/"/g, '\\"')}"`) as string;
    } catch {
      /* 解码失败用原文 */
    }
  }
  return candidate;
}

/** 加载类错误的统一中文兜底：复用采集错误的去壳逻辑，不外显 [object Object] */
function formatLoadError(e: unknown, fallback = "加载失败，请稍后重试"): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (!raw.trim() || raw.trim() === "[object Object]") return fallback;
  return friendlyCollectError(raw) ?? fallback;
}

/** 本地识别平台（与服务端 core 的 detectHomepagePlatform 保持一致） */
function detectLocally(raw: string): { platform: string; url: string } | null {
  const text = raw.trim();
  const m = text.match(/https?:\/\/[^\s，。；！？、]+/);
  const link = m ? m[0] : text;
  const lower = link.toLowerCase();
  if (/xiaohongshu\.com\/user\/profile\//.test(lower) || /xhslink\.com/.test(lower)) {
    return { platform: "xhs", url: link };
  }
  if (/douyin\.com\/user\//.test(lower) || /v\.douyin\.com/.test(lower)) {
    return { platform: "douyin", url: link };
  }
  if (/space\.bilibili\.com/.test(lower) || /bilibili\.com\/space\//.test(lower)) {
    return { platform: "bilibili", url: link };
  }
  return null;
}

const SUPPORTED_PLATFORMS = [
  { id: "xhs", label: "小红书" },
  { id: "douyin", label: "抖音" },
  { id: "bilibili", label: "B站" },
] as const;

const PLATFORM_LABEL: Record<string, string> = {
  xhs: "小红书",
  douyin: "抖音",
  bilibili: "B站",
  wechat_mp: "公众号",
};

function CreateProfileDialog({
  workspaceId,
  open,
  onOpenChange,
  onDone,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  /** 识别失败内联提示：不清空输入，用户可在原文上修改 */
  const [detectError, setDetectError] = useState(false);

  const detected = useMemo(() => detectLocally(url), [url]);

  const onCollect = async () => {
    if (!detected) {
      setDetectError(true);
      return;
    }
    setDetectError(false);
    setBusy(true);
    try {
      const r = await api.bindMyWorksProfile({ workspaceId, url: detected.url });
      if (r.ok) {
        toast.success(`已开始采集「${r.accountName ?? ""}」的最新作品`);
        onOpenChange(false);
        onDone();
      } else {
        toast.error(friendlyCollectError(r.error) ?? "采集失败");
      }
    } catch (e) {
      toast.error(friendlyCollectError(e instanceof Error ? e.message : "") ?? "采集失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          setUrl("");
          setDetectError(false);
        }
        onOpenChange(v);
      }}
    >
      <DialogContent className="gap-4 sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>创建账号档案</DialogTitle>
        </DialogHeader>

        <div className="space-y-1.5">
          <label htmlFor="profile-homepage-url" className="text-[13px] font-medium text-fg">
            主页 URL
          </label>
          <Input
            id="profile-homepage-url"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setDetectError(false);
            }}
            placeholder="粘贴主页链接或分享文案，自动识别其中的链接"
            autoFocus
            aria-invalid={detectError && !detected}
            aria-describedby={detectError && !detected ? "profile-url-error" : undefined}
          />
          {detectError && !detected ? (
            <p id="profile-url-error" role="alert" className="text-xs text-danger">
              无法识别，支持小红书/抖音/B站链接
            </p>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">支持平台</span>
          {SUPPORTED_PLATFORMS.map((p) => (
            <span key={p.id} className="flex items-center gap-1 rounded-md border border-border/60 px-2 py-1">
              <PlatformLogo platform={p.id} className="h-4 w-4" />
              <span className="text-xs text-fg">{p.label}</span>
            </span>
          ))}
        </div>

        {detected ? (
          <div className="flex items-center gap-2.5 rounded-lg border border-border bg-bg/60 px-3 py-2.5">
            <PlatformLogo platform={detected.platform} className="h-6 w-6" />
            <div className="min-w-0 grow">
              <div className="text-sm font-medium text-fg">
                {PLATFORM_LABEL[detected.platform] ?? detected.platform}
              </div>
              <div className="text-xs text-muted-foreground">将采集最近 20 条内容</div>
            </div>
            <Badge tone="success">可采集</Badge>
          </div>
        ) : null}

        {/* 采集是长耗时操作（解析链接 + 拉首批作品），必须说清"在做什么、要多久" */}
        {busy ? (
          <p className="text-[11px] text-muted-foreground">
            正在解析主页并拉取最近 20 条作品，首次采集约需 10–40 秒…
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            取消
          </Button>
          <Button type="button" variant="primary" onClick={() => void onCollect()} disabled={busy}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {busy ? "采集中…" : detected ? "开始采集" : "创建档案"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 全站统一时间格式：YYYY-MM-DD HH:mm（避免 toLocaleString 的美式 12 小时制） */
function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return "—";
  /* 抖音 create_time 是秒级时间戳字符串，直接 new Date("1730000000") 会解析失败 */
  const d = /^\d{10,13}$/.test(iso)
    ? new Date(Number(iso) * (iso.length === 13 ? 1 : 1000))
    : new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function MyWorksView({ onSwitchConfig }: { onSwitchConfig: () => void }) {
  const { currentSpace, accounts, refreshWorkspaces } = useWorkspace();
  const workspaceId = currentSpace?.id ?? "";

  const [sortDesc, setSortDesc] = useState(true);
  /* 作品区搜索 + 账号筛选（参考 Beav 的单账号内容搜索） */
  const [search, setSearch] = useState("");
  const [accountFilter, setAccountFilter] = useState<string | null>(null);
  /* 作品详情：内容 / 媒体 / 评论（参考 Beav 的三视图） */
  const [detailWork, setDetailWork] = useState<MyWorkItem | null>(null);
  const [detailTab, setDetailTab] = useState<"content" | "media" | "comments">("content");
  const [detailMedia, setDetailMedia] = useState<MyWorkMedia[]>([]);
  const [detailComments, setDetailComments] = useState<MyWorkComment[]>([]);
  const [detailBusy, setDetailBusy] = useState(false);
  const [folders, setFolders] = useState<MyWorkFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [works, setWorks] = useState<MyWorkItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  /** 加载失败持久错误态：与空态严格区分，失败时保留已加载数据 */
  const [worksError, setWorksError] = useState<string | null>(null);
  const [foldersError, setFoldersError] = useState<string | null>(null);
  const [reloadAttempt, setReloadAttempt] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  /** 「采集更多」进行中 / 已确认没有更多 */
  const [syncing, setSyncing] = useState(false);
  const [noMore, setNoMore] = useState(false);
  /* 新建文件夹弹窗（替代 window.prompt，保持与全站 Dialog 一致的样式与校验） */
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [brokenImgKeys, setBrokenImgKeys] = useState<Record<string, true>>({});
  const markBroken = useCallback((key: string) => {
    setBrokenImgKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const loadWorks = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const r = await api.myWorksWorks({
        workspaceId,
        folderId: activeFolderId === null ? null : activeFolderId,
        limit: 200,
      });
      setWorks(r.items);
      setTotal(r.total);
      setWorksError(null);
    } catch (e) {
      setWorksError(formatLoadError(e));
    } finally {
      setLoading(false);
    }
  }, [workspaceId, activeFolderId]);

  const loadFolders = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const r = await api.myWorksFolders(workspaceId);
      setFolders(r.items);
      setFoldersError(null);
    } catch (e) {
      setFoldersError(formatLoadError(e, "文件夹加载失败，请稍后重试"));
    }
  }, [workspaceId]);

  /* 工具栏移除后「新建文件夹」没有入口，这里恢复为文件夹行的常驻按钮 */
  const onCreateFolder = () => {
    if (!workspaceId) return;
    setFolderName("");
    setFolderError(null);
    setFolderOpen(true);
  };

  const submitFolder = async () => {
    const name = folderName.trim();
    if (!name) {
      setFolderError("请填写文件夹名称");
      return;
    }
    if (name.length > 20) {
      setFolderError("名称不超过 20 个字符");
      return;
    }
    setFolderBusy(true);
    try {
      await api.createMyWorksFolder({ workspaceId, name });
      await loadFolders();
      toast.success("已创建文件夹");
      setFolderOpen(false);
    } catch (e) {
      setFolderError(formatLoadError(e, "创建文件夹失败，请稍后重试"));
    } finally {
      setFolderBusy(false);
    }
  };

  const openDetail = async (w: MyWorkItem) => {
    setDetailWork(w);
    setDetailTab("content");
    setDetailMedia([]);
    setDetailComments([]);
    try {
      const [m, c] = await Promise.all([api.myWorkMedia(w.id), api.myWorkComments(w.id)]);
      setDetailMedia(m.items);
      setDetailComments(c.items);
    } catch {
      /* 详情辅助数据失败不影响主流程 */
    }
  };

  const syncComments = async () => {
    if (!detailWork) return;
    setDetailBusy(true);
    try {
      const r = await api.syncMyWorkComments(detailWork.id);
      if (!r.ok) {
        toast.error(r.error ?? "拉取评论失败");
        return;
      }
      toast.success(`已拉取 ${r.added} 条评论`);
      const c = await api.myWorkComments(detailWork.id);
      setDetailComments(c.items);
    } catch (e) {
      toast.error(formatLoadError(e, "拉取评论失败，请稍后重试"));
    } finally {
      setDetailBusy(false);
    }
  };

  useEffect(() => {
    void loadFolders();
    void loadWorks();
  }, [loadFolders, loadWorks, reloadAttempt]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();

    const base = works.filter((w) => {
      if (accountFilter && w.accountId !== accountFilter) return false;
      if (keyword && !(w.title ?? "").toLowerCase().includes(keyword)) return false;
      return true;
    });
    return [...base].sort((a, b) => {
      const av = a.publishedAt ?? a.updatedAt ?? "";
      const bv = b.publishedAt ?? b.updatedAt ?? "";
      return sortDesc ? bv.localeCompare(av) : av.localeCompare(bv);
    });
  }, [works, sortDesc, search, accountFilter]);

  const boundAccounts = accounts.filter((a) => a.homepageUrl);
  /** 「采集更多」的目标账号：优先当前筛选的账号，否则第一个已绑定主页的账号 */
  const targetAccountId = accountFilter ?? boundAccounts[0]?.id ?? null;

  /* 切换账号后重新允许「采集更多」（上一个账号的 noMore 不代表这个账号） */
  useEffect(() => {
    setNoMore(false);
  }, [targetAccountId]);

  const syncMore = async () => {
    if (!targetAccountId) return;
    setSyncing(true);
    try {
      const r = await api.syncMyWorksMore({ accountId: targetAccountId });
      if (!r.ok) {
        toast.error(r.error ?? "采集失败");
        return;
      }
      if (r.hasMore === false) setNoMore(true);
      toast.success(r.worksCount ? `新增 ${r.worksCount} 件作品` : "没有新作品");
      await loadWorks();
    } catch (e) {
      toast.error(formatLoadError(e, "采集失败，请稍后重试"));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="我的作品"
        sub={`当前空间：${currentSpace?.name ?? "—"} · 已绑定 ${boundAccounts.length} 个平台主页`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={onSwitchConfig}>
              账号与创作配置
            </Button>
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              添加平台主页
            </Button>
          </div>
        }
      />

      {/* 排序条 */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="relative max-w-xs flex-1">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索作品标题"
            aria-label="搜索作品标题"
            className="h-11 pr-8 text-xs sm:h-8"
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label="清除搜索"
              className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-fg"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setSortDesc((v) => !v)}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-bg hover:text-fg"
        >
          更新时间 <ChevronDown className={cn("h-3 w-3 transition-transform", sortDesc && "rotate-180")} />
          {sortDesc ? "倒序" : "正序"}
        </button>
      </div>

      {worksError || foldersError ? (
        <Card className="mb-4 space-y-2 border-danger/40 p-4">
          <p role="alert" className="text-sm font-medium text-danger">
            {worksError ?? foldersError}
          </p>
          <p className="text-xs text-muted-foreground">已有作品与文件夹保留显示，不会因加载失败而丢失。</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setWorksError(null);
              setFoldersError(null);
              setReloadAttempt((value) => value + 1);
            }}
          >
            重试加载
          </Button>
        </Card>
      ) : null}

      {/* 我的账号区：无账号时不渲染（添加入口只保留页头「添加平台主页」，避免同动作重复） */}
      {boundAccounts.length > 0 ? (
      <div className="mb-4">
        <div className="mb-1.5 text-xs font-medium text-fg">我的账号</div>
        {/* 头像 + 名称纵排：多账号时不再只靠 hover title 辨认（触屏无 hover） */}
        <div className="flex items-start gap-3">
          {boundAccounts.map((a) => (
            <div key={a.id} className="flex w-16 flex-col items-center gap-1">
              <button
                type="button"
                onClick={() => setAccountFilter((prev) => (prev === a.id ? null : a.id))}
                title={`${a.name} · ${a.platformLabel} · ${a.workCount ?? 0} 作品${
                  a.lastSyncedAt ? ` · ${fmtDateTime(a.lastSyncedAt)} 同步` : ""
                }`}
                aria-label={`筛选账号 ${a.name}（${a.platformLabel}）`}
                aria-pressed={accountFilter === a.id}
                className={cn(
                  "flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border bg-muted transition-all sm:h-10 sm:w-10",
                  accountFilter === a.id ? "border-primary ring-2 ring-primary/30" : "border-border/70",
                )}
              >
                {a.avatarUrl && !brokenImgKeys[`avatar:${a.id}`] ? (
                  <img
                    src={a.avatarUrl}
                    alt={a.name}
                    referrerPolicy="no-referrer"
                    onError={() => markBroken(`avatar:${a.id}`)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-xs font-bold text-fg">{a.ch}</span>
                )}
              </button>
              <span
                className={cn(
                  "w-full truncate text-center text-[10px]",
                  accountFilter === a.id ? "font-medium text-primary" : "text-muted-foreground",
                )}
              >
                {a.name}
              </span>
            </div>
          ))}
        </div>
        {accountFilter ? (
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            {(() => {
              const a = boundAccounts.find((x) => x.id === accountFilter);
              if (!a) return null;
              return `${a.name} · ${a.workCount ?? 0} 作品${
                a.lastSyncedAt ? ` · 最近同步 ${fmtDateTime(a.lastSyncedAt)}` : ""
              }`;
            })()}
            <button
              type="button"
              onClick={() => setAccountFilter(null)}
              className="ml-2 text-primary hover:underline"
            >
              看全部账号
            </button>
          </p>
        ) : null}
      </div>
      ) : null}

      {/* 文件夹：常驻一行，「新建文件夹」是唯一入口 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {folders.length > 0 ? (
          <>
            <button
              type="button"
              onClick={() => setActiveFolderId(null)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs transition-colors",
                activeFolderId === null ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-bg",
              )}
            >
              全部
            </button>
            {folders.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setActiveFolderId(f.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs transition-colors",
                  activeFolderId === f.id ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-bg",
                )}
              >
                {f.name}
              </button>
            ))}
          </>
        ) : null}
        <button
          type="button"
          onClick={() => void onCreateFolder()}
          className="flex min-h-11 items-center gap-1 rounded-md px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-bg hover:text-fg sm:min-h-8"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          新建文件夹
        </button>
      </div>

      {/* 作品区 */}
      {loading ? (
        <Card className="py-12 text-center text-xs text-muted-foreground">加载中…</Card>
      ) : filtered.length === 0 ? (
        <Card className="space-y-3 py-14 text-center">
          <p className="text-sm font-medium text-fg">
            {worksError || foldersError
              ? "作品暂时加载失败"
              : !boundAccounts.length
                ? "还没有绑定任何平台主页"
                : search
                  ? "没有找到匹配的作品"
                  : "当前文件夹还没有稿件"}
          </p>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            {worksError || foldersError
              ? "请重试加载；这不是空数据，已显示的内容会保留。"
              : !boundAccounts.length
                ? "贴上小红书 / 抖音 / B站 的主页链接，octopus 会把你的作品与数据抓回来。"
              : search
                ? `没有标题包含「${search}」的作品。`
                : "这个文件夹是空的。可以切到「全部」看其他作品，或用「采集更多」拉取新内容。"}
          </p>
          {/* 空态必须给出可直接执行的下一步（Empty States: message + action） */}
          <div className="flex justify-center">
            {worksError || foldersError ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setWorksError(null);
                  setFoldersError(null);
                  setReloadAttempt((value) => value + 1);
                }}
              >
                重试加载
              </Button>
            ) : !boundAccounts.length ? (
              <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                添加第一个平台主页
              </Button>
            ) : search ? (
              <Button size="sm" variant="outline" onClick={() => setSearch("")}>
                清除搜索
              </Button>
            ) : activeFolderId !== null ? (
              <Button size="sm" variant="outline" onClick={() => setActiveFolderId(null)}>
                查看全部作品
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={syncing || !targetAccountId}
                onClick={() => void syncMore()}
              >
                {syncing ? "采集中…" : "采集更多"}
              </Button>
            )}
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {filtered.map((w, i) => (
            <button
              key={w.id}
              type="button"
              onClick={() => void openDetail(w)}
              className="group overflow-hidden rounded-lg border border-border/60 bg-card text-left transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <div className="aspect-[3/4] w-full overflow-hidden bg-muted">
                {w.coverUrl && !brokenImgKeys[`cover:${w.id}`] ? (
                  <img
                    src={w.coverUrl}
                    alt={w.title ?? ""}
                    /* 首屏 4 张立即加载：lazy 会让第一屏在慢网络下短暂空白 */
                    loading={i < 4 ? "eager" : "lazy"}
                    decoding="async"
                    /* 小红书 CDN 对非小红书站点的 Referer 返回 403，必须不带 Referer */
                    referrerPolicy="no-referrer"
                    /* 容器 bg-muted 作为骨架，加载完成后淡入，避免"空白卡片"观感 */
                    className="h-full w-full object-cover opacity-0 transition-opacity duration-300"
                    onLoad={(e) => {
                      e.currentTarget.classList.replace("opacity-0", "opacity-100");
                    }}
                    onError={() => markBroken(`cover:${w.id}`)}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                    无封面
                  </div>
                )}
              </div>
              <div className="space-y-1 p-2">
                <div className="line-clamp-2 text-xs font-medium text-fg">{w.title ?? "无标题"}</div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>
                    {w.likeCount != null ? `❤ ${w.likeCount}` : "—"}
                    {w.commentCount != null ? ` · 💬 ${w.commentCount}` : ""}
                  </span>
                  <Badge tone="muted" className="px-1 py-0 text-[9px]">
                    {PLATFORM_LABEL[w.platform] ?? w.platform}
                  </Badge>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {filtered.length !== total
            ? `筛选出 ${filtered.length} 件 / 共 ${total} 件作品`
            : `共 ${total} 件作品`}
        </span>
        {/* 首次采集固定 20 条；后端 hasMore=true 时用户此前没有任何入口继续加载 */}
        {targetAccountId && works.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={syncing || noMore}
            onClick={() => void syncMore()}
            title={syncing ? "正在从平台拉取新作品，通常 10–40 秒" : undefined}
            className="gap-1.5"
          >
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {syncing ? "采集中…" : noMore ? "已全部加载" : "采集更多"}
          </Button>
        ) : null}
      </div>

      <CreateProfileDialog
        workspaceId={workspaceId}
        open={createOpen}
        onOpenChange={setCreateOpen}
        onDone={() => {
          void loadFolders();
          void loadWorks();
          /* 绑定主页会写 accounts.homepage_url：必须刷新空间账号，
             否则顶部「已绑定 N 个平台主页」与账号头像区仍是旧值 */
          void refreshWorkspaces();
        }}
      />

      {/* 新建文件夹 */}
      <Dialog
        open={folderOpen}
        onOpenChange={(v) => {
          setFolderOpen(v);
          if (!v) setFolderError(null);
        }}
      >
        <DialogContent className="gap-4 sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>新建文件夹</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="folder-name" className="text-[13px] font-medium text-fg">
              文件夹名称
            </label>
            <Input
              id="folder-name"
              value={folderName}
              onChange={(e) => {
                setFolderName(e.target.value);
                setFolderError(null);
              }}
              placeholder="例如：已发布、草稿、爆款"
              maxLength={20}
              autoFocus
              aria-invalid={Boolean(folderError)}
              aria-describedby={folderError ? "folder-name-error" : undefined}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submitFolder();
                }
              }}
            />
            {folderError ? (
              <p id="folder-name-error" role="alert" className="text-xs text-danger">
                {folderError}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setFolderOpen(false)}>
              取消
            </Button>
            <Button size="sm" disabled={folderBusy} onClick={() => void submitFolder()}>
              {folderBusy ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 作品详情：内容 / 媒体 / 评论 */}
      <Dialog
        open={Boolean(detailWork)}
        onOpenChange={(v) => {
          if (!v) setDetailWork(null);
        }}
      >
        <DialogContent className="max-h-[86vh] overflow-y-auto sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle className="pr-8 text-sm">
              {detailWork?.title ?? "无标题"}
            </DialogTitle>
          </DialogHeader>
          {detailWork ? (
            <div className="space-y-3">
              <div className="flex gap-1 rounded-lg border border-border p-0.5">
                {(["content", "media", "comments"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setDetailTab(k)}
                    className={cn(
                      "flex-1 rounded-md px-2 py-1.5 text-xs transition-colors",
                      detailTab === k
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:bg-bg",
                    )}
                  >
                    {k === "content"
                      ? "内容"
                      : k === "media"
                        ? `媒体 ${detailMedia.length}`
                        : `评论 ${detailComments.length}`}
                  </button>
                ))}
              </div>

              {detailTab === "content" ? (
                <div className="space-y-2 text-xs text-muted-foreground">
                  <p>平台：{PLATFORM_LABEL[detailWork.platform] ?? detailWork.platform}</p>
                  <p>
                    发布时间：
                    {detailWork.publishedAt ? fmtDateTime(detailWork.publishedAt) : "未采集到"}
                  </p>
                  <p>
                    互动：❤ {detailWork.likeCount ?? "未采集"} · 💬 {detailWork.commentCount ?? "未采集"} · ⭐{" "}
                    {detailWork.collectCount ?? "未采集"} · ↗ {detailWork.shareCount ?? "未采集"}
                  </p>
                  <p className="text-[11px] text-muted-foreground/80">
                    小红书主页接口只返回点赞数与封面，发布时间、评论、收藏、分享显示为「未采集到」。
                  </p>
                  {detailWork.coverUrl ? (
                    <img
                      src={detailWork.coverUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="max-h-64 rounded-md border border-border/60 object-contain"
                    />
                  ) : null}
                  {detailWork.workUrl ? (
                    <a
                      href={detailWork.workUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-block text-primary hover:underline"
                    >
                      打开原帖 →
                    </a>
                  ) : null}
                </div>
              ) : null}

              {detailTab === "media" ? (
                detailMedia.length ? (
                  <div className="grid grid-cols-3 gap-2">
                    {detailMedia.map((m) => (
                      <a
                        key={m.id}
                        href={m.url}
                        target="_blank"
                        rel="noreferrer"
                        className="overflow-hidden rounded-md border border-border/60"
                      >
                        <img
                          src={m.url}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="aspect-square w-full object-cover"
                        />
                      </a>
                    ))}
                  </div>
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    这条作品没有采集到媒体
                  </p>
                )
              ) : null}

              {detailTab === "comments" ? (
                <div className="space-y-2">
                  {/* 评论采集目前只有抖音有接口：其他平台不展示按钮，避免点了必然报错 */}
                  {detailWork?.platform === "douyin" ? (
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">
                        已采集 {detailComments.length} 条
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={detailBusy}
                        onClick={() => void syncComments()}
                      >
                        {detailBusy ? "拉取中…" : "拉取评论"}
                      </Button>
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">
                      已采集 {detailComments.length} 条
                    </div>
                  )}
                  {detailComments.length ? (
                    detailComments.map((c) => (
                      <div key={c.id} className="rounded-md border border-border/60 p-2 text-xs">
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>{c.author ?? "匿名"}</span>
                          <span>❤ {c.likeCount}</span>
                        </div>
                        <p className="mt-1 text-fg">{c.text}</p>
                      </div>
                    ))
                  ) : (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      {detailWork?.platform === "douyin"
                        ? "还没有评论。点「拉取评论」从抖音采集"
                        : `${PLATFORM_LABEL[detailWork?.platform ?? ""] ?? "该平台"}暂不支持评论采集（当前仅抖音支持）`}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </PageScroll>
  );
}
