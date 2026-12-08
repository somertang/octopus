/**
 * 公众号文章浏览（资源 → 公众号文章）。
 *
 * 数据来自 wechat-mp-tools 的已抓取产物，**只读**：
 * - 列表：读它的 rss_articles.json
 * - 正文：读它的 articles_full/**，由工作台服务端代理（带路径白名单校验）
 *
 * 刻意不做的事：
 * - 不在这里提供「登录公众号」——那是 wechat-mp-tools 自己的界面
 * - 不把正文内容复制进工作台数据库——两边各存一份会立刻不同步
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Badge, Button, Card, PageHeader, PageScroll, TableSkeleton } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, type WechatAccountDto, type WechatArticleDto, type WechatSourceStatus } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";

function fmtDate(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 24 * 3600 * 1000) {
    const h = Math.floor(diff / 3600_000);
    return h < 1 ? `${Math.max(1, Math.floor(diff / 60_000))} 分钟前` : `${h} 小时前`;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

export function WechatArticlesPage({ onCount }: { onCount?: (n: number) => void } = {}) {
  const { currentPlatform } = useWorkspace();
  const [status, setStatus] = useState<WechatSourceStatus | null>(null);
  const [items, setItems] = useState<WechatArticleDto[]>([]);
  const [accounts, setAccounts] = useState<WechatAccountDto[]>([]);
  const [total, setTotal] = useState(0);

  /** 上报本地抓取库条数给融合页 Tab。 */
  const onCountRef = useRef(onCount);
  useEffect(() => {
    onCountRef.current = onCount;
  }, [onCount]);
  useEffect(() => {
    onCountRef.current?.(total);
  }, [total]);
  const [activeAccount, setActiveAccount] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [reading, setReading] = useState<WechatArticleDto | null>(null);
  const [search, setSearch] = useState("");
  /** 区分「未配置 / 加载失败 / 真的没文章」：失败必须可见且可重试，不能伪装成空态 */
  const [statusError, setStatusError] = useState("");
  const [articlesError, setArticlesError] = useState("");

  const loadStatus = useCallback(async () => {
    try {
      const s = await api.wechatSource();
      setStatus(s);
      setStatusError("");
      return s;
    } catch {
      // 配置读取失败：不置 null 冒充「未配置」，保留错误态供重试
      setStatusError("公众号抓取配置读取失败，请检查服务或重新检测后重试。");
      setStatus(null);
      return null;
    }
  }, []);

  const loadArticles = useCallback(async (account: string) => {
    setLoading(true);
    setArticlesError("");
    try {
      const r = await api.wechatArticles({ account: account || undefined, limit: 200 });
      setItems(r.items);
      setAccounts(r.accounts ?? []);
      setTotal(r.total);
    } catch {
      // 拉取失败不清空列表、不弹自动消失 toast：显示持久错误 + 重试入口
      setArticlesError("文章列表加载失败，请检查抓取服务后重试。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // 数据源是全局 wechat-mp-tools 产物，不依赖当前账号平台，任何视角都可读取。
    void (async () => {
      const s = await loadStatus();
      // 没配置就不去拉列表，避免打一个必然失败的请求
      if (s?.dataDirExists) await loadArticles("");
      else setLoading(false);
    })();
  }, [loadStatus, loadArticles]);

  const onPickAccount = (name: string) => {
    setActiveAccount(name);
    void loadArticles(name);
  };

  const filtered = useMemo(() => {
    const kw = search.trim().toLowerCase();
    if (!kw) return items;
    return items.filter(
      (a) => a.title.toLowerCase().includes(kw) || a.digest.toLowerCase().includes(kw),
    );
  }, [items, search]);

  // ---- 未配置 / 配置有问题的引导态 ----
  if (status && !status.dataDirExists) {
    return (
      <PageScroll className="px-8 py-7">
        <PageHeader title="公众号文章" sub="来自 wechat-mp-tools 的已抓取内容" />
        <Card className="space-y-3 border-attention/50">
          <div className="flex items-center gap-2">
            <Badge tone="attention">还没接通</Badge>
            <span className="text-sm text-muted-foreground">没有可读的公众号文章</span>
          </div>
          <p className="text-sm leading-relaxed">{status.hint}</p>
          <p className="text-xs text-muted-foreground">
            配置入口：设置 → 数据源 → 公众号抓取。需要填 wechat-mp-tools 的 data 目录绝对路径，
            例如 <code className="rounded bg-bg px-1">…/wechat-mp-tools/data</code>。
          </p>
          <p className="text-xs text-muted-foreground">
            这个页面只读：抓取、登录、风控都在 wechat-mp-tools 自己的界面里做。
          </p>
        </Card>
      </PageScroll>
    );
  }

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="公众号文章"
        sub={
          status?.diagnostics
            ? `${status.diagnostics.accountCount} 个公众号 · ${status.diagnostics.articleCount} 篇 · 只读`
            : "只读"
        }
        right={
          <div className="flex items-center gap-2">
            {status?.service ? (
              <Badge tone={status.service.online ? "success" : "muted"}>
                {status.service.online ? "抓取服务在线" : "抓取服务离线"}
              </Badge>
            ) : null}
            {/* 离线时给一条可点的恢复路径，而不是只有「刷新」让用户干等 */}
            {status?.service && !status.service.online ? (
              <Link
                to="/settings/sources"
                className="text-xs text-primary underline-offset-2 hover:underline"
              >
                检查配置
              </Link>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void (async () => {
                // 刷新同时重查配置：配置恢复后不必手动重新进页面
                await loadStatus();
                await loadArticles(activeAccount);
              })()}
            >
              刷新
            </Button>
          </div>
        }
      />

      {currentPlatform !== "wechat_mp" ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-bg/50 px-3 py-2 text-xs text-muted-foreground">
          <Badge tone="muted">全空间可用</Badge>
          <span>公众号文章库读取的是全局抓取产物，与当前账号平台无关。</span>
        </div>
      ) : null}

      {/* 账号筛选 */}
      {accounts.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => onPickAccount("")}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs",
              activeAccount === ""
                ? "bg-fg font-medium text-bg"
                : "border border-border text-muted-foreground hover:text-fg",
            )}
          >
            全部 <span className="tabular-nums opacity-70">{total}</span>
          </button>
          {accounts.map((a) => (
            <button
              key={a.name}
              onClick={() => onPickAccount(a.name)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs",
                activeAccount === a.name
                  ? "bg-fg font-medium text-bg"
                  : "border border-border text-muted-foreground hover:text-fg",
              )}
              title={`最近更新：${fmtDate(a.latest)}`}
            >
              {a.name} <span className="tabular-nums opacity-70">{a.count}</span>
            </button>
          ))}
        </div>
      ) : null}

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="搜索标题或摘要"
        aria-label="搜索公众号文章"
        className="mb-3 h-8 w-full max-w-md rounded-md border border-border bg-card px-2.5 text-sm text-fg outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
      />

      {statusError ? (
        <div role="alert" className="mb-3 space-y-2 rounded-lg border border-danger/40 bg-card p-3 text-sm text-danger">
          <p>{statusError}</p>
          <Button size="sm" variant="outline" onClick={() => void loadStatus()}>
            重新检测配置
          </Button>
        </div>
      ) : null}

      {articlesError ? (
        <div role="alert" className="mb-3 space-y-2 rounded-lg border border-danger/40 bg-card p-3 text-sm text-danger">
          <p>{articlesError}</p>
          <Button size="sm" variant="outline" onClick={() => void loadArticles(activeAccount)}>
            重试加载
          </Button>
        </div>
      ) : null}

      {loading ? (
        <Card className="overflow-x-auto p-0">
          <TableSkeleton rows={8} cols={4} />
        </Card>
      ) : filtered.length === 0 && !articlesError && !statusError ? (
        <Card className="space-y-2 text-sm text-muted-foreground">
          <div>{search ? "没有匹配的文章。" : status?.dataDirExists ? "这个公众号下还没有文章。" : "尚未读取到文章，请先检查抓取配置。"}</div>
          {search ? (
            <Button size="sm" variant="outline" onClick={() => setSearch("")}>
              清空搜索
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="space-y-1.5">
          {filtered.map((a) => (
            <Card
              key={`${a.account}-${a.link}-${a.title}`}
              className="flex items-start gap-3 p-3"
            >
              <div className="min-w-0 grow space-y-1">
                <div className="flex items-start gap-2">
                  <span className="shrink-0 rounded bg-border/60 px-1.5 text-xs text-muted-foreground">
                    {a.account}
                  </span>
                  {a.link ? (
                    <a
                      href={a.link}
                      target="_blank"
                      rel="noreferrer"
                      className="min-w-0 grow text-sm leading-snug font-medium hover:underline outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
                      title={a.title}
                    >
                      {a.title}
                    </a>
                  ) : (
                    <span className="min-w-0 grow text-sm leading-snug font-medium" title={a.title}>
                      {a.title} <span className="text-xs font-normal text-muted-foreground">（无原文链接）</span>
                    </span>
                  )}
                </div>
                {a.digest ? (
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{a.digest}</p>
                ) : null}
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{fmtDate(a.updateTime)}</span>
                  {a.localPath ? (
                    <span className="text-success">已存档</span>
                  ) : (
                    <span>仅链接</span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {a.localPath ? (
                  <Button size="sm" variant="outline" onClick={() => setReading(a)}>
                    读存档
                  </Button>
                ) : null}
                {a.link ? (
                  <a
                    href={a.link}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-[26px] items-center rounded-md border border-border px-2 text-xs text-fg hover:bg-bg outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
                  >
                    原文
                  </a>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* 存档阅读：Dialog 提供焦点移入/Tab 锁定/Esc 关闭/焦点回位；iframe 指向服务端代理 */}
      <Dialog open={Boolean(reading)} onOpenChange={(next) => { if (!next) setReading(null); }}>
        <DialogContent className="flex h-[85vh] max-w-4xl flex-col gap-0 p-0 sm:max-w-4xl">
          <DialogHeader className="shrink-0 border-b border-border px-3 py-2">
            <DialogTitle className="truncate text-sm">{reading?.title ?? "文章存档"}</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {reading?.account ?? ""} · 只读存档
            </DialogDescription>
          </DialogHeader>
          {reading?.localPath ? (
            <iframe
              title={reading.title}
              src={api.wechatArticleFile(reading.localPath)}
              className="min-h-0 w-full grow rounded-b-xl bg-white"
              sandbox="allow-same-origin"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </PageScroll>
  );
}
