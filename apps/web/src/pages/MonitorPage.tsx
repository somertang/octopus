import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { Badge, Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { PlatformLogo } from "@/components/brand/PlatformLogo";
import { getPlatformSpec } from "@ws/shared";
import { api, type MyWorkItem } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";

/**
 * 多平台数据监控大屏。
 *
 * 参照麦田 board 大屏的「按已配置平台动态生成监控模块」思路：
 * - 平台列表来自「我的作品」中绑定了主页 URL 的账号（不硬编码平台）；
 * - 未配置的平台不展示，配置变化后（账号增删 / 主页绑定变化）自动同步；
 * - 每个平台一个监控模块：账号信息 + 粉丝/作品/互动指标 + 最近作品。
 */

function MonitorCover({ url }: { url?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return <div className="h-8 w-8 shrink-0 rounded bg-bg" aria-hidden="true" />;
  }
  return (
    <img
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-8 w-8 shrink-0 rounded object-cover"
    />
  );
}

/** 解析「1.2万」「1234」为数值，用于跨平台聚合 */
function num(v: string | null | undefined): number {
  if (v == null) return 0;
  const m = String(v).trim().match(/^([\d.]+)\s*(万|w|W)?/);
  if (!m) return 0;
  const n = parseFloat(m[1] ?? "");
  if (!Number.isFinite(n)) return 0;
  return m[2] ? n * 10000 : n;
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return "–";
  return n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : Math.round(n).toLocaleString("en-US");
}

function workInteract(w: MyWorkItem): number {
  return num(w.likeCount) + num(w.commentCount) + num(w.collectCount) + num(w.shareCount);
}

function fmtDay(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border/70 bg-bg/50 px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

export function MonitorPage() {
  const { currentSpace } = useWorkspace();
  const workspaceId = currentSpace?.id ?? null;

  // 「我的作品」中绑定了主页 URL 的活跃账号 = 已配置平台（随配置动态变化，不硬编码）
  const boundAccounts = useMemo(
    () => (currentSpace?.accounts ?? []).filter((a) => a.status === "active" && a.homepageUrl),
    [currentSpace],
  );
  const accountKey = boundAccounts.map((a) => a.id).join(",");

  const navigate = useNavigate();
  const [worksByAccount, setWorksByAccount] = useState<Record<string, MyWorkItem[]>>({});
  const [errorByAccount, setErrorByAccount] = useState<Record<string, string>>({});
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // 失败时保留上次成功的数据，避免把「没读到」误显示成「0 篇」
  const worksRef = useRef(worksByAccount);
  useEffect(() => {
    worksRef.current = worksByAccount;
  }, [worksByAccount]);

  useEffect(() => {
    if (!workspaceId || !boundAccounts.length) {
      setWorksByAccount({});
      setErrorByAccount({});
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorByAccount({});
    (async () => {
      const next: Record<string, MyWorkItem[]> = {};
      const errors: Record<string, string> = {};
      await Promise.all(
        boundAccounts.map(async (a) => {
          try {
            const res = await api.myWorksWorks({ workspaceId, accountId: a.id, limit: 20 });
            next[a.id] = res.items;
          } catch {
            // 读取失败不能吞成空数组：保留旧数据并单独记错，避免汇总被误读为 0
            next[a.id] = worksRef.current[a.id] ?? [];
            errors[a.id] = "作品数据读取失败，请检查账号采集状态或稍后重试";
          }
        }),
      );
      if (!cancelled) {
        setWorksByAccount(next);
        setErrorByAccount(errors);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // accountKey 变化 = 配置变化 → 重新拉取，实现「配置变化后同步更新」
  }, [workspaceId, accountKey]);

  /** 单账号重试：不影响其他平台已成功读取的数据 */
  const retryAccount = async (accountId: string) => {
    if (!workspaceId) return;
    setRetryingId(accountId);
    try {
      const res = await api.myWorksWorks({ workspaceId, accountId, limit: 20 });
      setWorksByAccount((prev) => ({ ...prev, [accountId]: res.items }));
      setErrorByAccount((prev) => {
        const next = { ...prev };
        delete next[accountId];
        return next;
      });
    } catch {
      setErrorByAccount((prev) => ({
        ...prev,
        [accountId]: "作品数据读取失败，请检查账号采集状态或稍后重试",
      }));
    } finally {
      setRetryingId(null);
    }
  };

  const failedAccounts = boundAccounts.filter((a) => errorByAccount[a.id]);
  const totalFollowers = boundAccounts.reduce((s, a) => s + num(a.followerCount), 0);
  const totalWorks = boundAccounts.reduce((s, a) => s + (worksByAccount[a.id]?.length ?? 0), 0);
  const totalInteract = boundAccounts.reduce(
    (s, a) => s + (worksByAccount[a.id] ?? []).reduce((x, w) => x + workInteract(w), 0),
    0,
  );

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="多平台数据监控大屏"
        sub={
          boundAccounts.length
            ? `${currentSpace?.name ?? "当前空间"} · 已配置 ${boundAccounts.length} 个平台主页 · 数据来自「我的作品」采集`
            : "数据来自「我的作品」绑定的平台主页"
        }
        right={
          boundAccounts.length ? (
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/accounts" })}>
              管理平台主页
            </Button>
          ) : undefined
        }
      />

      {!boundAccounts.length ? (
        <Card className="space-y-3 py-10 text-center">
          <div className="text-sm font-medium">还没有配置平台主页</div>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            多平台数据监控大屏按「我的作品」中绑定的平台主页动态展示，先到「我的作品」添加一个平台主页即可。
          </p>
          <Button size="sm" onClick={() => void navigate({ to: "/accounts" })}>
            去「我的作品」添加主页
          </Button>
        </Card>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <MetricCard label="已配置平台" value={String(boundAccounts.length)} />
            <MetricCard label="总粉丝" value={fmt(totalFollowers)} />
            <MetricCard label="已采集作品" value={loading ? "…" : String(totalWorks)} />
            <MetricCard label="作品总互动" value={loading ? "…" : fmt(totalInteract)} />
          </div>
          {failedAccounts.length ? (
            <div role="alert" className="mb-3 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
              <p className="font-medium">
                {failedAccounts.length} 个平台的作品数据读取失败，以上汇总仅包含{" "}
                {boundAccounts.length - failedAccounts.length} 个成功平台，不代表全量。
              </p>
              <div className="mt-1.5 flex flex-wrap gap-3">
                {failedAccounts.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    disabled={retryingId === a.id}
                    onClick={() => void retryAccount(a.id)}
                    className="font-medium underline underline-offset-2 hover:no-underline disabled:opacity-50"
                  >
                    {retryingId === a.id
                      ? `重试「${getPlatformSpec(a.platform).label}」中…`
                      : `重试「${getPlatformSpec(a.platform).label}」`}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <p className="mb-4 text-[11px] text-muted-foreground">
            统计口径：每个平台取「最近 20 篇」作品；读取失败的平台不计入汇总。
          </p>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {boundAccounts.map((acct) => {
              const works = worksByAccount[acct.id] ?? [];
              const interact = works.reduce((s, w) => s + workInteract(w), 0);
              const spec = getPlatformSpec(acct.platform);
              const worksShown = works.slice(0, 5);
              return (
                <Card key={acct.id} className="p-4">
                  <div className="flex items-center gap-3">
                    <PlatformLogo platform={acct.platform} className="h-8 w-8" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold">{spec.label}</span>
                        {acct.syncStatus === "ok" ? (
                          <Badge tone="success">已采集</Badge>
                        ) : acct.syncStatus === "degraded" ? (
                          <Badge tone="attention">降级</Badge>
                        ) : (
                          <Badge tone="muted">未同步</Badge>
                        )}
                      </div>
                      <div className="truncate text-xs text-muted-foreground" title={acct.homepageUrl ?? undefined}>
                        {acct.name}
                        {acct.homepageUrl
                          ? ` · ${acct.homepageUrl.replace(/^https?:\/\//, "").slice(0, 40)}`
                          : ""}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2">
                    <MetricCard label="粉丝" value={fmt(num(acct.followerCount))} />
                    <MetricCard
                      label="作品"
                      value={String(works.length || num(acct.workCount))}
                    />
                    <MetricCard label="互动" value={fmt(interact)} />
                  </div>

                  {errorByAccount[acct.id] ? (
                    <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
                      <span>{errorByAccount[acct.id]}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={retryingId === acct.id}
                        onClick={() => void retryAccount(acct.id)}
                      >
                        {retryingId === acct.id ? "重试中…" : "重试"}
                      </Button>
                    </div>
                  ) : null}

                  <div className="mt-3 space-y-1.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      最近作品{works.length ? `（共 ${works.length}）` : ""} · 口径为最近 20 篇
                    </div>
                    {worksShown.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {loading ? "采集中…" : "暂无采集到的作品。"}
                      </p>
                    ) : (
                      worksShown.map((w) => (
                        <div
                          key={w.id}
                          className="flex items-center gap-2 rounded-md border border-border/50 bg-bg/40 px-2 py-1.5"
                        >
                          <MonitorCover url={w.coverUrl} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs">{w.title ?? "（无标题）"}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {fmtDay(w.publishedAt)} · 互动{" "}
                              {workInteract(w) ? fmt(workInteract(w)) : "–"}
                            </div>
                          </div>
                          {w.workUrl ? (
                            <a
                              href={w.workUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="shrink-0 text-muted-foreground hover:text-fg"
                              title="打开作品"
                              aria-label={`打开作品 ${w.title ?? "详情"}`}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          ) : null}
                        </div>
                      ))
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      )}
    </PageScroll>
  );
}
