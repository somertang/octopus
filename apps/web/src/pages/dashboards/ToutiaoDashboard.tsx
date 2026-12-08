/**
 * 今日头条运营看板（CDP）：登录 mp.toutiao.com 采集作品分析 / 粉丝概览。
 * 对齐小红书 / 抖音看板的「专用 Chrome 登录 → 只读采集 → 快照落库」模式。
 * 头条创作中心是 SPA，初版展示已采集文本占位，待扫码真机校准具体字段解析。
 */

import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileText, Gauge, RefreshCw } from "lucide-react";
import { Badge, Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { api } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";
import { LoginRequired } from "@/pages/dashboards/LoginRequired";
import { useDashboardLogin } from "@/pages/dashboards/useDashboardLogin";

type ToutiaoDashType = "works" | "fans";

type Snapshot = { day: string; collectedAt: string; payload: Record<string, unknown> };

const TABS: { key: ToutiaoDashType; label: string; icon: typeof Gauge }[] = [
  { key: "works", label: "作品分析", icon: Gauge },
  { key: "fans", label: "粉丝概览", icon: FileText },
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

type MetricRow = { label: string; value: string | null; unit: string | undefined };
/** 兼容后台的 overview / metrics 两种指标数组，缺单位时不猜 */
function toMetricRows(v: unknown): MetricRow[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => x !== null && typeof x === "object" && !Array.isArray(x))
    .map((x) => {
      const o = x as Record<string, unknown>;
      const label =
        typeof o.label === "string" ? o.label : typeof o.title === "string" ? o.title : "";
      const raw = o.value ?? o.count;
      return label
        ? {
            label,
            value: raw == null ? null : String(raw),
            unit: typeof o.unit === "string" ? o.unit : undefined,
          }
        : null;
    })
    .filter((x): x is MetricRow => x !== null);
}

function ToutiaoPayloadView({ payload }: { payload: Record<string, unknown> }) {
  const rawText = typeof payload.rawText === "string" ? payload.rawText : "";
  const groups: Array<[string, MetricRow[]]> = [
    ["数据总览", toMetricRows(payload.overview)],
    ["作品指标", toMetricRows(payload.metrics)],
  ];
  const hasMetrics = groups.some(([, rows]) => rows.length > 0);
  return (
    <div className="space-y-3">
      {hasMetrics ? (
        groups.map(([title, rows]) =>
          rows.length ? (
            <section key={title} className="space-y-2">
              <h3 className="text-sm font-semibold">{title}</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {rows.map((r, i) => (
                  <div
                    key={`${r.label}-${i}`}
                    className="rounded-lg border border-border/70 bg-bg/50 px-3 py-2.5"
                  >
                    <div className="text-xs text-muted-foreground">
                      {r.label}
                      {r.unit ? `（${r.unit}）` : ""}
                    </div>
                    <div className="mt-0.5 text-lg font-semibold tabular-nums">{r.value ?? "–"}</div>
                  </div>
                ))}
              </div>
            </section>
          ) : null,
        )
      ) : (
        <p className="text-xs text-muted-foreground">
          本次快照暂无结构化指标；若已登录仍为空，可能是创作中心改版，需在专用 Chrome 校准选择器。
        </p>
      )}
      {rawText ? (
        <details className="rounded-lg border border-border/70 px-3 py-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">查看原始采集文本</summary>
          <p className="mt-2 whitespace-pre-wrap leading-relaxed text-muted-foreground">{rawText}</p>
        </details>
      ) : null}
    </div>
  );
}

type Notice = { message: string; tone: "error" | "success" };

export function ToutiaoDashboard({ type }: { type: string }) {
  const { account, currentPlatform, currentAccount, currentSpace } = useWorkspace();
  const navigate = useNavigate();
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot>>({});
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [toast, setToast] = useState<Notice | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const notify = (message: string, tone: Notice["tone"] = "success") =>
    setToast({ message, tone });

  const spaceToutiaoAccount = currentSpace?.accounts.find(
    (a) => a.platform === "toutiao" && a.status === "active",
  );
  const targetAccount =
    currentPlatform === "toutiao" ? account : (spaceToutiaoAccount?.slug ?? null);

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
              `${k === "works" ? "作品分析" : k === "fans" ? "粉丝概览" : k}：${formatError(r.error, "采集未完成，请稍后重试")}`,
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
        <PageHeader title="今日头条数据看板" sub="当前空间还没有今日头条账号" />
        <Card className="space-y-3 py-10 text-center">
          <div className="text-sm font-medium">这个空间还没有绑定今日头条账号</div>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            作品分析 / 粉丝概览 镜像今日头条创作中心（mp.toutiao.com），需要先为本空间添加一个头条账号并在专用 Chrome 登录。
          </p>
          <Button size="sm" onClick={() => void navigate({ to: "/accounts" })}>
            + 添加今日头条账号
          </Button>
        </Card>
      </PageScroll>
    );
  }

  const targetAccountName =
    currentPlatform === "toutiao" ? currentAccount?.name : spaceToutiaoAccount?.name;
  const snap = snapshots[type];

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="今日头条数据看板"
        sub={
          targetAccountName
            ? `${targetAccountName} · 今日头条创作中心数据镜像 · 手动采集，只读不写后台`
            : "今日头条创作中心数据镜像 · 手动采集，只读不写后台"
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
                {collecting ? "采集中（约 30 秒）…" : "采集两个看板"}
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
              params={{ platform: "toutiao", type: t.key }}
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
          正在检测今日头条创作中心登录态…
        </Card>
      ) : login.status === "logged-out" ? (
        <LoginRequired
          platformLabel="今日头条"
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
          <ToutiaoPayloadView payload={snap.payload} />
        </Card>
      ) : (
        <Card className="space-y-3 py-10 text-center">
          <div className="text-sm font-medium">还没有采集过这个看板</div>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            点右上角「采集两个看板」，复用已登录的专用 Chrome 读取今日头条创作中心，只读不写后台数据。
          </p>
          <Button size="sm" onClick={() => void collect()} disabled={collecting}>
            {collecting ? "采集中…" : "立即采集"}
          </Button>
        </Card>
      )}
    </PageScroll>
  );
}
