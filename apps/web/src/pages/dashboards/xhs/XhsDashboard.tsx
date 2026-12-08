import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileText, Gauge, RefreshCw, Users } from "lucide-react";
import { Badge, Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { getPlatformSpec } from "@ws/shared";
import { api } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";
import { LoginRequired } from "@/pages/dashboards/LoginRequired";
import { useDashboardLogin } from "@/pages/dashboards/useDashboardLogin";

type DashType = "account" | "content" | "fans";

type AccountPayload = {
  identity?: string | null;
  period?: string | null;
  diagnosis?: Array<{ label: string; value: string; exceedPct: string }>;
  overview?: Array<{ title: string; value: string | null; tendency: string | null }>;
  watchSources?: {
    seven: Array<{ title: string; value: number; sourceType: number }> | null;
    thirty: Array<{ title: string; value: number; sourceType: number }> | null;
  } | null;
  watchPeriods?: {
    seven: Array<{ start: number; end: number; count: number }> | null;
    thirty: Array<{ start: number; end: number; count: number }> | null;
  } | null;
  /** 观看来源/时段为空时后台给出的原因（如「观看数不足 50，暂时无法分析」） */
  chartEmptyReason?: string | null;
};

type ContentPayload = {
  total?: string | null;
  pageCount?: number | null;
  rows?: Array<{
    title: string;
    publishedAt: string | null;
    exposure: string | null;
    views: string | null;
    coverCtr: string | null;
    likes: string | null;
    comments: string | null;
    favorites: string | null;
    followersGain: string | null;
    shares: string | null;
    avgWatchDuration: string | null;
    danmaku: string | null;
  }>;
};

type FansPayload = {
  overview?: Array<{ label: string; value: string | null }>;
  gender?: Array<{ label: string; value: string }>;
  sources?: Array<{ label: string; value: string }>;
  sourcesEmptyReason?: string | null;
  interests?: string[];
  activeFans?: Array<{ nickname: string; interactions: string }>;
  activeFansEmptyReason?: string | null;
  ageDistribution?: Array<{ label: string; value: number }>;
  cityDistribution?: Array<{ label: string; value: number }>;
  fansTrend?: {
    seven: {
      rise: Array<{ date: string; count: number }> | null;
      leave: Array<{ date: string; count: number }> | null;
      total: Array<{ date: string; count: number }> | null;
    } | null;
    thirty: {
      rise: Array<{ date: string; count: number }> | null;
      leave: Array<{ date: string; count: number }> | null;
      total: Array<{ date: string; count: number }> | null;
    } | null;
  } | null;
};

type Snapshot = { day: string; collectedAt: string; payload: Record<string, unknown> };

const TABS: { key: DashType; label: string; icon: typeof Gauge }[] = [
  { key: "account", label: "账号概览", icon: Gauge },
  { key: "content", label: "内容分析", icon: FileText },
  { key: "fans", label: "粉丝数据", icon: Users },
];

/** 不把后端原始错误文本（JSON / HTTP 码 / 英文栈）直接显示给用户 */
function formatError(e: unknown, fallback: string): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]" || text.startsWith("{") || text.startsWith("[")) {
    return fallback;
  }
  return text;
}

/** 缺值统一用「–」（全站约定），便于与数字区分 */
function fmtTime(iso: string | undefined) {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 短时间：MM-DD HH:mm（采集时间与日期分开展示，避免「日期 · 日期」重复） */
function fmtShortTime(iso: string | undefined) {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function MetricCard({ label, value, extra }: { label: string; value: string | null | undefined; extra?: string | null }) {
  return (
    <div className="rounded-lg border border-border/70 bg-bg/50 px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value ?? "–"}</div>
      {extra ? <div className="mt-0.5 text-[11px] text-muted-foreground">{extra}</div> : null}
    </div>
  );
}

function EmptyDashboard({ onCollect, collecting }: { onCollect: () => void; collecting: boolean }) {
  return (
    <Card className="space-y-3 py-10 text-center">
      <div className="text-sm font-medium">还没有采集过这个看板</div>
      <p className="mx-auto max-w-md text-xs text-muted-foreground">
        点右上角「采集三个看板」或下方按钮，复用已登录的专用 Chrome 读取小红书创作者后台，只读不写后台数据。
      </p>
      <Button size="sm" onClick={onCollect} disabled={collecting}>
        {collecting ? "采集中…" : "立即采集"}
      </Button>
    </Card>
  );
}

function AccountDashboard({
  payload,
  fansOverview,
}: {
  payload: AccountPayload;
  /** 粉丝数据看板的概览（总粉丝数 / 新增 / 流失），D1 口径要求出现在账号概览 */
  fansOverview?: Array<{ label: string; value: string | null }>;
}) {
  return (
    <div className="space-y-5">
      {payload.period ? (
        <div className="text-xs text-muted-foreground">统计周期：{payload.period}</div>
      ) : null}
      {(fansOverview?.length || 0) > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {fansOverview!.map((o) => (
            <MetricCard key={o.label} label={o.label} value={o.value} />
          ))}
        </div>
      ) : null}

      {payload.diagnosis && payload.diagnosis.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">账号诊断</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {payload.diagnosis.map((d) => (
              <MetricCard
                key={d.label}
                label={d.label}
                value={d.value}
                extra={`超过 ${d.exceedPct}% 同类创作者`}
              />
            ))}
          </div>
        </section>
      ) : null}

      {payload.overview && payload.overview.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">数据总览</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {payload.overview.map((o) => (
              <MetricCard key={o.title} label={o.title} value={o.value} extra={o.tendency} />
            ))}
          </div>
        </section>
      ) : null}

      {!(payload.watchSources?.seven?.length || payload.watchSources?.thirty?.length) &&
      !(payload.watchPeriods?.seven?.length || payload.watchPeriods?.thirty?.length) &&
      payload.chartEmptyReason ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">观看来源与时段</h3>
          <p className="rounded-lg border border-dashed border-border/70 bg-bg/40 px-3 py-2 text-xs text-muted-foreground">
            {payload.chartEmptyReason}
          </p>
        </section>
      ) : null}

      {payload.watchSources?.seven?.length || payload.watchSources?.thirty?.length ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">观看来源</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {([
              { key: "seven", label: "近 7 天" },
              { key: "thirty", label: "近 30 天" },
            ] as const).map(({ key, label }) => {
              const items = payload.watchSources?.[key];
              if (!items?.length) return null;
              return (
                <div key={key} className="rounded-lg border border-border/70 bg-bg/50 p-3">
                  <div className="mb-2 text-xs text-muted-foreground">{label}</div>
                  <div className="space-y-1.5">
                    {items.map((s) => (
                      <div key={s.title} className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">{s.title}</span>
                        <span className="font-medium tabular-nums">{s.value}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {payload.watchPeriods?.seven?.length || payload.watchPeriods?.thirty?.length ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">观看时段</h3>
          <div className="space-y-4">
            {([
              { key: "seven", label: "近 7 天" },
              { key: "thirty", label: "近 30 天" },
            ] as const).map(({ key, label }) => {
              const items = payload.watchPeriods?.[key];
              if (!items?.length) return null;
              // 全 0 时 max 不能是 0，否则柱高变成 NaN
              const max = Math.max(1, ...items.map((p) => p.count));
              const peak = items.reduce((a, b) => (b.count > a.count ? b : a), items[0]!);
              return (
                <div key={key}>
                  <div className="mb-1.5 text-xs text-muted-foreground">{label}</div>
                  <div
                    role="img"
                    aria-label={`${label}观看时段分布，共 ${items.length} 个时段，峰值 ${peak.start}-${peak.end} 点 ${peak.count} 次`}
                    className="flex items-end gap-px"
                  >
                    {items.map((p) => (
                      <div key={p.start} className="flex-1" title={`${p.start}-${p.end} 点：${p.count}`}>
                        <div
                          className="rounded-sm bg-primary/70"
                          style={{ height: `${Math.max(4, Math.round((p.count / max) * 64))}px` }}
                        />
                      </div>
                    ))}
                  </div>
                  <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
                    <span>0 点</span>
                    <span>12 点</span>
                    <span>24 点</span>
                  </div>
                  {/* 图表本身没有文本，给键盘/读屏用户一份逐时段数值表 */}
                  <details className="mt-2">
                    <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-fg">
                      查看逐时段数值
                    </summary>
                    <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px] sm:grid-cols-4">
                      {items.map((p) => (
                        <div
                          key={p.start}
                          className="flex items-center justify-between rounded bg-bg/60 px-1.5 py-0.5"
                        >
                          <span className="text-muted-foreground">
                            {p.start}–{p.end} 点
                          </span>
                          <span className="tabular-nums">{p.count}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function ContentDashboard({ payload }: { payload: ContentPayload }) {
  const rows = payload.rows ?? [];
  // [表头, 单位, 口径说明, 取值]：数字列必须带单位与口径，避免误读
  const cols: Array<[
    string,
    string,
    string,
    (r: NonNullable<ContentPayload["rows"]>[number]) => string | null | undefined,
  ]> = [
    ["曝光", "次", "笔记被展示的次数", (r) => r.exposure],
    ["观看", "次", "笔记被观看的次数", (r) => r.views],
    ["封面点击率", "%", "封面点击次数 / 曝光次数", (r) => r.coverCtr],
    ["点赞", "个", "笔记获赞数", (r) => r.likes],
    ["评论", "条", "笔记评论数", (r) => r.comments],
    ["收藏", "个", "笔记被收藏数", (r) => r.favorites],
    ["涨粉", "人", "该笔记带来的新增关注", (r) => r.followersGain],
    ["分享", "次", "笔记被分享次数", (r) => r.shares],
    ["人均观看时长", "秒", "每人平均观看时长，沿用后台原始展示值", (r) => r.avgWatchDuration],
    ["弹幕", "条", "笔记弹幕数", (r) => r.danmaku],
  ];
  if (rows.length === 0) {
    return <p className="text-xs text-muted-foreground">没有采集到笔记数据。</p>;
  }
  return (
    <div className="space-y-2">
      {payload.total ? <div className="text-xs text-muted-foreground">共 {payload.total} 条{payload.pageCount != null ? `（已翻页采全 ${payload.pageCount} 条）` : ""}</div> : null}
      {/* 12 列在窄视口必然溢出：外层给右缘渐隐做提示，首列 sticky 保留「在看哪条笔记」 */}
      <div className="relative">
        <div className="overflow-x-auto rounded-lg border border-border/70">
          <table className="w-full min-w-[880px] text-xs">
            <thead className="bg-bg/60 text-muted-foreground">
              <tr>
                <th className="sticky left-0 z-20 bg-bg px-3 py-2 text-left font-medium">笔记</th>
                {cols.map(([label, unit, description]) => (
                  <th
                    key={label}
                    title={description}
                    aria-label={`${label}，单位${unit}，${description}`}
                    className="px-2 py-2 text-right font-medium"
                  >
                    {label}
                    <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                      （{unit}）
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {rows.map((r, i) => (
                <tr key={i} className="group hover:bg-bg/40">
                  <td className="sticky left-0 z-10 bg-card px-3 py-2 group-hover:bg-bg">
                    <div className="max-w-56 truncate font-medium">{r.title}</div>
                    <div className="text-[11px] text-muted-foreground">{r.publishedAt ?? "–"}</div>
                  </td>
                  {cols.map(([label, , , get]) => (
                    <td key={`${i}-${label}`} className="px-2 py-2 text-right tabular-nums">
                      {get(r) ?? "–"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div
          className="pointer-events-none absolute inset-y-0 right-0 w-8 rounded-r-lg bg-gradient-to-l from-card to-transparent"
          title="表格可横向滚动查看更多列"
        />
      </div>
      <p className="text-[11px] text-muted-foreground">
        单位与口径见表头说明；「–」表示后台未提供该指标。
      </p>
    </div>
  );
}

function FansDashboard({ payload }: { payload: FansPayload }) {
  const list = (arr: Array<{ label: string; value: string }> | undefined) =>
    (arr ?? []).map((x) => (
      <div key={x.label} className="flex items-center justify-between rounded-lg border border-border/70 bg-bg/50 px-3 py-2">
        <span className="text-xs text-muted-foreground">{x.label}</span>
        <span className="text-sm font-semibold tabular-nums">{x.value}</span>
      </div>
    ));
  return (
    <div className="space-y-5">
      {payload.overview && payload.overview.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">粉丝数据概览</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {payload.overview.map((o) => (
              <MetricCard key={o.label} label={o.label} value={o.value} />
            ))}
          </div>
        </section>
      ) : null}

      {(payload.gender?.length || 0) > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">性别分布</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{list(payload.gender)}</div>
        </section>
      ) : null}

      {(payload.sources?.length || 0) > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">粉丝来源</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{list(payload.sources)}</div>
        </section>
      ) : payload.sourcesEmptyReason ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">粉丝来源</h3>
          <p className="rounded-lg border border-dashed border-border/70 bg-bg/40 px-3 py-2 text-xs text-muted-foreground">
            {payload.sourcesEmptyReason}
          </p>
        </section>
      ) : null}

      {(payload.interests?.length || 0) > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">兴趣分布</h3>
          <div className="flex flex-wrap gap-2">
            {(payload.interests ?? []).map((s) => (
              <span key={s} className="rounded-full bg-bg px-3 py-1 text-xs text-muted-foreground">{s}</span>
            ))}
          </div>
        </section>
      ) : null}

      {(payload.activeFans?.length || 0) > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">我的活跃粉丝</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {(payload.activeFans ?? []).map((f) => (
              <div key={f.nickname} className="flex items-center justify-between rounded-lg border border-border/70 bg-bg/50 px-3 py-2">
                <span className="truncate text-xs">{f.nickname}</span>
                <span className="ml-2 shrink-0 text-xs text-muted-foreground">互动 {f.interactions} 次</span>
              </div>
            ))}
          </div>
        </section>
      ) : payload.activeFansEmptyReason ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">我的活跃粉丝</h3>
          <p className="rounded-lg border border-dashed border-border/70 bg-bg/40 px-3 py-2 text-xs text-muted-foreground">
            {payload.activeFansEmptyReason}
          </p>
        </section>
      ) : null}

      {(payload.ageDistribution?.length || 0) > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">年龄分布</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {(payload.ageDistribution ?? []).map((a) => (
              <div key={a.label} className="flex items-center justify-between rounded-lg border border-border/70 bg-bg/50 px-3 py-2">
                <span className="text-xs text-muted-foreground">{a.label}</span>
                <span className="text-sm font-semibold tabular-nums">{a.value}%</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {(payload.cityDistribution?.length || 0) > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">地域分布</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {(payload.cityDistribution ?? []).map((c) => (
              <div key={c.label} className="flex items-center justify-between rounded-lg border border-border/70 bg-bg/50 px-3 py-2">
                <span className="text-xs text-muted-foreground">{c.label}</span>
                <span className="text-sm font-semibold tabular-nums">{c.value}%</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {payload.fansTrend?.seven || payload.fansTrend?.thirty ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">粉丝趋势</h3>
          <div className="space-y-4">
            {([
              { key: "seven", label: "近 7 天" },
              { key: "thirty", label: "近 30 天" },
            ] as const).map(({ key, label }) => {
              const period = payload.fansTrend?.[key];
              if (!period?.total?.length) return null;
              const rows = period.total.map((t) => ({
                date: t.date,
                total: t.count,
                rise: period.rise?.find((r) => r.date === t.date)?.count ?? null,
                leave: period.leave?.find((l) => l.date === t.date)?.count ?? null,
              }));
              return (
                <div key={key}>
                  <div className="mb-1.5 text-xs text-muted-foreground">{label}</div>
                  <div className="overflow-x-auto rounded-lg border border-border/70">
                    <table className="w-full text-xs">
                      <thead className="bg-bg/60 text-muted-foreground">
                        <tr>
                          <th className="px-2 py-1.5 text-left font-medium">日期</th>
                          <th className="px-2 py-1.5 text-right font-medium">总粉丝</th>
                          <th className="px-2 py-1.5 text-right font-medium">新增</th>
                          <th className="px-2 py-1.5 text-right font-medium">流失</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {rows.map((r) => (
                          <tr key={r.date}>
                            <td className="px-2 py-1 tabular-nums">{r.date.slice(5)}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{r.total}</td>
                            <td className="px-2 py-1 text-right tabular-nums text-success">{r.rise ?? "–"}</td>
                            <td className="px-2 py-1 text-right tabular-nums text-muted-foreground">{r.leave ?? "–"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

type Notice = { message: string; tone: "error" | "success" };

export function XhsDashboard({ type }: { type: DashType }) {
  const { account, currentPlatform, currentAccount, currentSpace } = useWorkspace();
  const navigate = useNavigate();
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot>>({});
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [toast, setToast] = useState<Notice | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const notify = (message: string, tone: Notice["tone"] = "success") =>
    setToast({ message, tone });

  // 跨空间智能定位：当前若不在小红书账号视角，自动取本空间的小红书账号；
  // 本空间确实没有小红书账号时才走温和引导，不再整页阻断。
  const spaceXhsAccount = currentSpace?.accounts.find(
    (a) => a.platform === "xhs" && a.status === "active",
  );
  const targetAccount = currentPlatform === "xhs" ? account : (spaceXhsAccount?.slug ?? null);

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
        const okCount = Object.values(res.results).filter((r) => r.ok).length;
        const failed = Object.entries(res.results)
          .filter(([, r]) => !r.ok)
          .map(
            ([k, r]) =>
              `${k === "account" ? "账号概览" : k === "content" ? "内容分析" : k === "fans" ? "粉丝数据" : k}：${formatError(r.error, "采集未完成，请稍后重试")}`,
          )
          .join("；");
        notify(
          `采集完成：${okCount}/3 个看板成功${failed ? `。未完成：${failed}` : ""}`,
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
        <PageHeader title="平台后台看板" sub="当前空间还没有小红书账号" />
        <Card className="space-y-3 py-10 text-center">
          <div className="text-sm font-medium">这个空间还没有绑定小红书账号</div>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            账号概览 / 内容分析 / 粉丝数据 镜像小红书创作者后台，需要先为本空间添加一个小红书账号。
          </p>
          <div className="pt-1">
            <Button onClick={() => void navigate({ to: "/accounts" })}>
              + 为本空间添加小红书账号
            </Button>
          </div>
        </Card>
      </PageScroll>
    );
  }

  const targetAccountName =
    currentPlatform === "xhs" ? currentAccount?.name : spaceXhsAccount?.name;
  const snap = snapshots[type];

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="平台后台看板"
        sub={
          targetAccountName
            ? `${targetAccountName} · 小红书创作者后台数据镜像 · 手动采集，只读不写后台`
            : "小红书创作者后台数据镜像 · 手动采集，只读不写后台"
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
              params={{ platform: "xhs", type: t.key }}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                active
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-bg hover:text-fg",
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
          正在检测小红书创作者后台登录态…
        </Card>
      ) : login.status === "logged-out" ? (
        <LoginRequired
          platformLabel="小红书"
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
          {type === "account" ? (
            <AccountDashboard
              payload={snap.payload as AccountPayload}
              fansOverview={
                ((snapshots.fans?.payload as FansPayload | undefined)?.overview) ?? []
              }
            />
          ) : type === "content" ? (
            <ContentDashboard payload={snap.payload as ContentPayload} />
          ) : (
            <FansDashboard payload={snap.payload as FansPayload} />
          )}
        </Card>
      ) : (
        <EmptyDashboard onCollect={() => void collect()} collecting={collecting} />
      )}
    </PageScroll>
  );
}
