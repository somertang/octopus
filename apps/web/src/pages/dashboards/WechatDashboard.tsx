/**
 * 公众号运营看板（CDP）：登录 mp.weixin.qq.com 采集昨日概况 / 图文分析 / 用户分析。
 * 对齐小红书看板的「专用 Chrome 登录 → 只读采集 → 快照落库」模式。
 */

import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileText, Gauge, RefreshCw, Users } from "lucide-react";
import { Badge, Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { api } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";
import { LoginRequired } from "@/pages/dashboards/LoginRequired";
import { useDashboardLogin } from "@/pages/dashboards/useDashboardLogin";

type WechatDashType = "overview" | "articles" | "users";

type Snapshot = { day: string; collectedAt: string; payload: Record<string, unknown> };

const TABS: { key: WechatDashType; label: string; icon: typeof Gauge }[] = [
  { key: "overview", label: "昨日概况", icon: Gauge },
  { key: "articles", label: "图文分析", icon: FileText },
  { key: "users", label: "用户分析", icon: Users },
];

function fmtShortTime(iso: string | undefined) {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 不把后端原始错误文本（JSON / HTTP 码 / 英文栈）直接显示给用户 */
function formatError(e: unknown, fallback: string): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]" || text.startsWith("{") || text.startsWith("[")) {
    return fallback;
  }
  return text;
}

function MetricCard({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="rounded-lg border border-border/70 bg-bg/50 px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value ?? "–"}</div>
    </div>
  );
}

function OverviewDashboard({ payload }: { payload: Record<string, unknown> }) {
  const str = (k: string) => (payload[k] == null ? null : String(payload[k]));
  const statRange = typeof payload.statRange === "string" ? payload.statRange : null;
  return (
    <div className="space-y-2">
      {statRange ? (
        <div className="text-[11px] text-muted-foreground">数据统计时间：{statRange}</div>
      ) : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MetricCard label="昨日新增关注" value={str("newFollowers")} />
        <MetricCard label="总用户数" value={str("totalFollowers")} />
        <MetricCard label="昨日阅读" value={str("readCount")} />
        <MetricCard label="昨日分享" value={str("shareCount")} />
      </div>
    </div>
  );
}

function ArticlesDashboard({ payload }: { payload: Record<string, unknown> }) {
  /** 当前展开阅读来源明细的行号；button 原生支持 Tab + Enter/空格 */
  const [openSource, setOpenSource] = useState<number | null>(null);
  const rows = (payload.rows ?? []) as Array<{
    title: string;
    publishedAt: string | null;
    readCount: string | null;
    readPct: string | null;
    sendCount?: string | null;
    shareCount?: string | null;
    followAfterRead?: string | null;
    readSources?: Array<{ name: string; percent: number; count?: number | null }> | null;
  }>;
  const total = typeof payload.total === "string" ? payload.total : null;
  const detailTotal = typeof payload.detailTotal === "number" ? payload.detailTotal : null;
  const detailCollected = typeof payload.detailCollected === "number" ? payload.detailCollected : null;
  const detailFailed = Array.isArray(payload.detailFailed)
    ? (payload.detailFailed as string[])
    : [];
  if (rows.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        未采集到图文数据（若已登录仍为空，可能是后台改版，需在专用 Chrome 校准选择器）。
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {total ? <span>阅读总人数：{total} 人</span> : null}
        {detailTotal != null ? (
          <span>
            逐篇详情：已采集 {detailCollected ?? 0}/{detailTotal} 篇
            {detailTotal === 0 ? "（列表页无详情链接）" : null}
          </span>
        ) : null}
      </div>
      {detailFailed.length > 0 ? (
        <p className="text-[11px] text-amber-600">
          {detailFailed.length} 篇详情未采集成功，指标显示为「–」：{detailFailed.join("；")}
        </p>
      ) : null}
      <div className="overflow-x-auto rounded-lg border border-border/70">
        <table className="w-full text-xs">
          <thead className="bg-bg/60 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left font-medium">图文</th>
              <th className="px-2 py-2 text-right font-medium">发布时间</th>
              <th className="px-2 py-2 text-right font-medium">阅读人数</th>
              <th className="px-2 py-2 text-right font-medium">占比</th>
              <th className="px-2 py-2 text-left font-medium">阅读来源</th>
              <th className="px-2 py-2 text-right font-medium">送达人数</th>
              <th className="px-2 py-2 text-right font-medium">分享人数</th>
              <th className="px-2 py-2 text-right font-medium">阅读后关注</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {rows.map((r, i) => (
              <tr key={i} className="hover:bg-bg/40">
                <td className="max-w-[300px] px-3 py-2 font-medium">
                  <span className="line-clamp-1">{r.title}</span>
                </td>
                <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                  {r.publishedAt ?? "–"}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{r.readCount ?? "–"}</td>
                <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                  {r.readPct ?? "–"}
                </td>
                <td className="max-w-[220px] px-2 py-2 text-left text-muted-foreground">
                  {(() => {
                    const src = (r.readSources ?? []).filter((s) => s.percent > 0);
                    if (src.length === 0) return "–";
                    const detail = src
                      .map(
                        (s) =>
                          `${s.name} ${s.count != null ? `${s.count} 人` : "人数未提供"} · ${s.percent.toFixed(1)}%`,
                      )
                      .join("；");
                    const expanded = openSource === i;
                    return (
                      <div>
                        <button
                          type="button"
                          tabIndex={0}
                          aria-expanded={expanded}
                          aria-label={`查看第 ${i + 1} 篇图文的阅读来源明细，共 ${src.length} 个渠道`}
                          title={detail}
                          onClick={() => setOpenSource(expanded ? null : i)}
                          className="line-clamp-1 cursor-pointer text-left hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        >
                          {src
                            .slice(0, 2)
                            .map((s) => `${s.name} ${s.percent.toFixed(1)}%`)
                            .join(" · ")}
                        </button>
                        {expanded ? (
                          <ul className="mt-1.5 space-y-0.5 rounded border border-border bg-card p-2 text-[11px]">
                            {src.map((s, j) => (
                              <li key={`${s.name}-${j}`}>
                                {s.name}：{s.count != null ? `${s.count} 人` : "人数未提供"} ·{" "}
                                {s.percent.toFixed(1)}%
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    );
                  })()}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{r.sendCount ?? "–"}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.shareCount ?? "–"}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.followAfterRead ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">
        「阅读来源」为后台「阅读渠道构成」口径（该渠道 UV / 总 UV）；同一用户可从多个渠道进入，各渠道合计可能超过 100%。点开阅读来源可看全部渠道与人数，支持 Tab 聚焦后用回车或空格展开。
      </p>
    </div>
  );
}

function UsersDashboard({ payload }: { payload: Record<string, unknown> }) {
  const str = (k: string) => (payload[k] == null ? null : String(payload[k]));
  const date = typeof payload.date === "string" ? payload.date : null;
  const attrAvailable = payload.attrAvailable === true;
  const attrReason = typeof payload.attrReason === "string" ? payload.attrReason : null;

  return (
    <div className="space-y-3">
      {date ? <div className="text-[11px] text-muted-foreground">数据日期：{date}</div> : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MetricCard label="新增关注" value={str("newFollowers")} />
        <MetricCard label="取消关注" value={str("unfollowers")} />
        <MetricCard label="净增关注" value={str("netGrowth")} />
        <MetricCard label="累计关注" value={str("totalFollowers")} />
      </div>
      <div className="rounded-lg border border-border/70 bg-bg/50 p-3 text-xs">
        <div className="mb-1 font-medium text-fg">用户属性（性别 / 年龄 / 城市 / 终端）</div>
        <p className="text-muted-foreground">
          {attrAvailable
            ? "后台已提供用户属性数据，正在按确认版接入明细。"
            : (attrReason ?? "后台暂未提供用户属性数据。")}
        </p>
      </div>
    </div>
  );
}

type Notice = { message: string; tone: "error" | "success" };

export function WechatDashboard({ type }: { type: string }) {
  const { account, currentPlatform, currentAccount, currentSpace } = useWorkspace();
  const navigate = useNavigate();
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot>>({});
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [toast, setToast] = useState<Notice | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const notify = (message: string, tone: Notice["tone"] = "success") =>
    setToast({ message, tone });

  const spaceWechatAccount = currentSpace?.accounts.find(
    (a) => a.platform === "wechat_mp" && a.status === "active",
  );
  const targetAccount =
    currentPlatform === "wechat_mp" ? account : (spaceWechatAccount?.slug ?? null);

  const login = useDashboardLogin(targetAccount);

  const load = useCallback(async () => {
    if (!targetAccount) {
      setSnapshots({});
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await api.dashboardSnapshots(targetAccount);
      setSnapshots((res.snapshots ?? {}) as Record<string, Snapshot>);
    } catch (e) {
      setLoadFailed(true);
      notify(formatError(e, "读取看板快照失败，请稍后重试"), "error");
    } finally {
      setLoading(false);
    }
  }, [targetAccount]);

  useEffect(() => {
    if (login.status === "logged-in") void load();
  }, [load, login.status]);

  async function collect() {
    if (!targetAccount) return;
    setCollecting(true);
    setToast(null);
    try {
      const res = await api.collectDashboard(targetAccount);
      if (res.ok && res.results) {
        const entries = Object.entries(res.results);
        const okCount = entries.filter(([, r]) => r.ok).length;
        const failed = entries
          .filter(([, r]) => !r.ok)
          .map(
            ([k, r]) =>
              `${k === "overview" ? "昨日概况" : k === "articles" ? "图文分析" : k === "users" ? "用户分析" : k}：${formatError(r.error, "采集未完成，请稍后重试")}`,
          )
          .join("；");
        notify(
          `采集完成：${okCount}/${entries.length} 个看板成功${failed ? `。未完成：${failed}` : ""}`,
          failed ? "error" : "success",
        );
      } else {
        notify(formatError(res.error, "采集失败，请稍后重试"), "error");
      }
      await load();
    } catch (e) {
      notify(formatError(e, "采集失败，请稍后重试"), "error");
    } finally {
      setCollecting(false);
    }
  }

  if (!targetAccount) {
    return (
      <PageScroll className="px-8 py-7">
        <PageHeader title="公众号数据看板" sub="当前空间还没有公众号账号" />
        <Card className="space-y-3 py-10 text-center">
          <div className="text-sm font-medium">这个空间还没有绑定公众号账号</div>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            昨日概况 / 图文分析 / 用户分析 镜像公众号后台（mp.weixin.qq.com），需要先为本空间添加一个公众号账号并在专用 Chrome 扫码登录。
          </p>
          <Button size="sm" onClick={() => void navigate({ to: "/accounts" })}>
            + 添加公众号账号
          </Button>
        </Card>
      </PageScroll>
    );
  }

  const targetAccountName =
    currentPlatform === "wechat_mp" ? currentAccount?.name : spaceWechatAccount?.name;
  const snap = snapshots[type];

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="公众号数据看板"
        sub={
          targetAccountName
            ? `${targetAccountName} · 公众号后台数据镜像 · 手动采集，只读不写后台`
            : "公众号后台数据镜像 · 手动采集，只读不写后台"
        }
        right={
          login.status === "logged-in" ? (
            <div className="flex flex-wrap items-center gap-2">
              {snap ? (
                <Badge tone="success">
                  已采集 · {snap.day} · {fmtShortTime(snap.collectedAt)}
                </Badge>
              ) : null}
              <Button size="sm" onClick={() => void collect()} disabled={collecting}>
                <RefreshCw className={`mr-1 h-3.5 w-3.5 ${collecting ? "animate-spin" : ""}`} />
                {collecting ? "采集中（约 30 秒）…" : "采集三个看板"}
              </Button>
            </div>
          ) : undefined
        }
      />

      <div className="mb-4 flex flex-wrap gap-1 rounded-lg border border-border/60 bg-bg/40 p-1">
        {TABS.map((t) => {
          const active = t.key === type;
          const Icon = t.icon;
          return (
            <Link
              key={t.key}
              to="/dashboard/$platform/$type"
              params={{ platform: "wechat_mp", type: t.key }}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                active ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-bg hover:text-fg",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </Link>
          );
        })}
      </div>

      {toast ? (
        <div
          role={toast.tone === "error" ? "alert" : "status"}
          aria-live={toast.tone === "error" ? "assertive" : "polite"}
          className={cn(
            "mb-4 rounded-md border px-3 py-2 text-xs",
            toast.tone === "error"
              ? "border-danger/40 bg-danger/5 text-danger"
              : "border-border bg-bg text-foreground",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="break-words">{toast.message}</span>
            <div className="flex gap-3">
              {loadFailed ? (
                <button
                  type="button"
                  className="font-medium underline underline-offset-2"
                  onClick={() => void load()}
                >
                  重试读取
                </button>
              ) : null}
              <button
                type="button"
                className="text-muted-foreground"
                onClick={() => setToast(null)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {login.status === "checking" ? (
        <Card className="py-10 text-center text-xs text-muted-foreground">
          正在检测公众号后台登录态…
        </Card>
      ) : login.status === "logged-out" ? (
        <LoginRequired
          platformLabel="公众号"
          opening={login.opening}
          openError={login.openError}
          checkError={login.checkError}
          onOpenLogin={() => void login.openLogin()}
          onRefresh={() => login.check()}
        />
      ) : loading ? (
        <Card className="py-10 text-center text-xs text-muted-foreground">加载快照中…</Card>
      ) : snap ? (
        <Card className="p-4">
          {type === "overview" ? (
            <OverviewDashboard payload={snap.payload} />
          ) : type === "articles" ? (
            <ArticlesDashboard payload={snap.payload} />
          ) : (
            <UsersDashboard payload={snap.payload} />
          )}
        </Card>
      ) : (
        <Card className="space-y-3 py-10 text-center">
          <div className="text-sm font-medium">还没有采集过这个看板</div>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            点右上角「采集三个看板」，复用已登录的专用 Chrome 读取公众号后台，只读不写后台数据。
          </p>
          <Button size="sm" onClick={() => void collect()} disabled={collecting}>
            {collecting ? "采集中…" : "立即采集"}
          </Button>
        </Card>
      )}
    </PageScroll>
  );
}
