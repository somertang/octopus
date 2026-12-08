import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { FileText, Gauge, RefreshCw } from "lucide-react";
import type { AccountDto } from "@ws/shared";
import { Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { api } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";
import { LoginRequired } from "./LoginRequired";
import { useDashboardLogin } from "./useDashboardLogin";

type Kind = "works" | "fans";
type Snapshot = { day: string; collectedAt: string; payload: Record<string, unknown> };
type Snapshots = Partial<Record<Kind, Snapshot>>;
const tabs = [{ key: "works", label: "作品数据", icon: Gauge }, { key: "fans", label: "粉丝数据", icon: FileText }] as const;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
/** 采集/读取错误统一映射为中文原因，不露出原始 JSON / HTTP 码 / 英文栈 */
function formatError(e: unknown, fallback: string): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]" || text.startsWith("{") || text.startsWith("[")) {
    return fallback;
  }
  return text;
}
const labelTime = (iso: string) => Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : "未记录";

function Source({ account, snapshot }: { account: AccountDto; snapshot: Snapshot }) {
  const p = snapshot.payload;
  const source = object(p.source);
  const sec = text(source.secUid);
  const bound = text(account.platformUserId);
  const handle = text(source.douyinId) || text(p.douyinId);
  const name = text(source.nickname) || text(p.identity);
  // sec_uid 与公开抖音号不属于同一种标识。昵称、内部 slug、当前登录人均不作比对依据。
  const state = !sec || !bound ? "unknown" : sec === bound ? "match" : "conflict";
  const fields = [
    ["工作台绑定账号", [account.name, bound && `主页 ID：${bound}`].filter(Boolean).join(" · ")],
    ["快照来源", [name, handle && `抖音号：${handle}`, sec && `主页 ID：${sec}`].filter(Boolean).join(" · ") || "未记录"],
    ["统计周期", text(p.period) || "未记录"], ["采集时间", labelTime(snapshot.collectedAt)],
  ];
  return <section aria-label="快照归属" className="space-y-3">
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-x-4 gap-y-3">
      {fields.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs leading-5 text-muted-foreground">{label}</dt><dd className="break-words text-sm font-medium [overflow-wrap:anywhere]">{value}</dd></div>)}
    </dl>
    <p role={state === "conflict" ? "alert" : "status"} className={cn("rounded-md border-l-4 px-3 py-2 text-sm", state === "match" ? "border-success bg-success/5" : "border-attention bg-attention-subtle")}>
      {state === "match" ? "来源已核实：快照与绑定账号的主页 ID 一致。" : state === "conflict" ? "账号不一致：以下指标来自快照来源账号，不属于工作台绑定账号。" : "来源未核实：缺少可比对的主页 ID，无法确认以下指标属于绑定账号。"}
    </p>
  </section>;
}

function Metrics({ title, rows }: { title: string; rows: unknown }) {
  const metrics = Array.isArray(rows) ? rows.map(object).filter(m => text(m.label)) : [];
  if (!metrics.length) return null;
  return <section className="space-y-2"><h3 className="text-base font-semibold leading-6">{title}</h3>
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2">
      {metrics.map((m, i) => <div key={`${m.label}-${i}`} className="min-w-0 rounded-lg border border-border bg-bg p-3">
        <dt className="text-xs leading-5 text-muted-foreground">{text(m.label)}</dt>
        <dd className="mt-1 break-words text-lg font-semibold tabular-nums">{typeof m.value === "number" && Number.isFinite(m.value) ? `${m.value.toLocaleString("zh-CN")}${text(m.unit)}` : "未记录"}</dd>
      </div>)}
    </dl></section>;
}

function Payload({ p, type }: { p: Record<string, unknown>; type: Kind }) {
  const urls = Array.isArray(p._sniffed) ? p._sniffed.map(r => text(object(r).url)).filter(Boolean) : [];
  const groups = [["数据总览", p.overview], [type === "works" ? "作品数据" : "粉丝数据", p.metrics], ...(type === "works" ? [["投稿分析（历史作品）", p.contentMetrics]] : [])] as [string, unknown][];
  return <>
    {groups.map(([title, rows]) => <Metrics key={title} title={title} rows={rows}/>)}
    {!groups.some(([, rows]) => Array.isArray(rows) && rows.some(r => text(object(r).label))) && <p className="text-sm text-muted-foreground">本次快照没有可展示的结构化指标。</p>}
    {p.profileLocked === true && <p className="text-xs leading-5 text-muted-foreground">粉丝画像需粉丝数达到 300 后次日产出，当前暂不可见。</p>}
    <details className="rounded-lg border border-border p-3 text-xs leading-5 text-muted-foreground"><summary className="cursor-pointer">原始页面数据{urls.length ? ` · ${urls.length} 个接口响应` : ""}</summary>
      {urls.map((url, i) => <div key={i} className="mt-1 [overflow-wrap:anywhere]">{url}</div>)}
      {text(p.rawText) && <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{text(p.rawText)}</p>}
    </details>
  </>;
}

type Notice = { tone: "success" | "warning" | "error"; message: string };
// 多个入口/页签共享同一进行中的采集，不会因为快速切页或双击重复提交。
const pending = new Map<string, ReturnType<typeof api.collectDashboard>>();
function collectOnce(slug: string) {
  let job = pending.get(slug);
  if (!job) {
    job = api.collectDashboard(slug).finally(() => pending.delete(slug));
    pending.set(slug, job);
  }
  return job;
}

function AccountDashboard({ account, type }: { account: AccountDto; type: Kind }) {
  const slug = account.slug;
  const login = useDashboardLogin(slug);
  const [snapshots, setSnapshots] = useState<Snapshots>({});
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState("");
  const [collecting, setCollecting] = useState(() => pending.has(slug));
  const [notice, setNotice] = useState<Notice | null>(null);
  const seq = useRef(0);
  const mounted = useRef(false);
  const busy = useRef(false);
  const load = useCallback(async () => {
    const id = ++seq.current;
    setReading(true); setReadError("");
    try {
      const r = await api.dashboardSnapshots(slug);
      if (!r.ok || !r.snapshots || (r.accountSlug && r.accountSlug !== slug)) throw new Error(formatError(r.error, "快照响应不完整，请稍后重试"));
      if (mounted.current && id === seq.current) {
        const errors = r.readErrors ?? {};
        const fresh = r.snapshots;
        setSnapshots(prev => Object.fromEntries(tabs.flatMap(t => {
          const snap = fresh[t.key] ?? (errors[t.key] ? prev[t.key] : undefined);
          return snap ? [[t.key, snap]] : [];
        })));
        setIssues(errors);
      }
    } catch (e) {
      if (mounted.current && id === seq.current) setReadError(formatError(e, "读取快照失败，请稍后重试"));
    } finally { if (mounted.current && id === seq.current) setReading(false); }
  }, [slug]);
  const observe = useCallback(async (request: ReturnType<typeof api.collectDashboard>) => {
    if (busy.current) return;
    busy.current = true; setCollecting(true); setNotice(null);
    try {
      const r = await request;
      if (!mounted.current) return;
      if (!r.ok || !r.results) throw new Error(formatError(r.error, "采集未完成，请稍后重试"));
      const good = tabs.filter(t => r.results?.[t.key]?.ok);
      const bad = tabs
        .filter(t => !r.results?.[t.key]?.ok)
        .map(t => `${t.label}：${formatError(r.results?.[t.key]?.error, "该看板采集未完成，请稍后重试")}`);
      setNotice({ tone: bad.length ? good.length ? "warning" : "error" : "success", message: good.length ? `已采集${good.map(t => t.label).join("、")}。${bad.length ? `部分看板未采集成功：${bad.join("；")}` : ""}` : `采集未完成：${bad.join("；")}` });
      if (good.length) await load();
    } catch (e) { if (mounted.current) setNotice({ tone: "error", message: `采集未完成：${formatError(e, "请稍后重试")}` }); }
    finally { busy.current = false; if (mounted.current) setCollecting(false); }
  }, [load]);
  useEffect(() => {
    mounted.current = true;
    void load();
    const job = pending.get(slug);
    if (job) void observe(job);
    return () => { mounted.current = false; seq.current++; };
  }, [load, observe, slug]);
  const snap = snapshots[type];
  const issue = readError || issues[type];
  const collect = () => { if (!busy.current && login.status === "logged-in") void observe(collectOnce(slug)); };
  const collectButton = (label: string) => <Button size="sm" variant="primary" onClick={collect} disabled={collecting || reading} aria-busy={collecting}><RefreshCw aria-hidden className={cn("h-4 w-4", collecting && "animate-spin")}/>{collecting ? "采集中…" : label}</Button>;
  return <PageScroll className="px-4 py-5 md:px-6"><PageHeader title="抖音数据看板" sub={`工作台绑定账号：${account.name}`} right={snap && login.status === "logged-in" ? collectButton("采集两个看板") : undefined}/>
    <nav aria-label="抖音看板视图" className="mb-4 flex flex-wrap gap-1 border-b border-border pb-2">{tabs.map(t => <Link key={t.key} to="/dashboard/$platform/$type" params={{platform: "douyin", type: t.key}} aria-current={type === t.key ? "page" : undefined} className={cn("flex items-center gap-2 rounded-md px-3 py-2 text-sm", type === t.key ? "bg-primary-subtle font-medium text-primary" : "text-muted-foreground")}><t.icon className="h-4 w-4" aria-hidden/>{t.label}</Link>)}</nav>
    <div className="space-y-4">
      {login.status === "checking" && <p role="status" className="text-sm text-muted-foreground">正在检测抖音创作者中心登录态…</p>}
      {login.status === "logged-out" && <LoginRequired platformLabel="抖音" opening={login.opening} openError={login.openError} checkError={login.checkError} onOpenLogin={() => void login.openLogin()} onRefresh={() => login.check()}/>}
      {notice && <p role={notice.tone === "success" ? "status" : "alert"} className={cn("rounded-md border-l-4 bg-card p-3 text-sm", notice.tone === "error" ? "border-danger" : notice.tone === "warning" ? "border-attention" : "border-success")}>{notice.message}</p>}
      {issue && <Card className="space-y-2 border-danger/50 p-4"><p role="alert" className="text-sm">{snap ? "快照刷新失败，保留上次读取的数据" : "读取快照失败"}：{issue}</p><Button variant="outline" size="sm" disabled={reading} onClick={() => void load()}>重试读取</Button></Card>}
      {reading && <p role="status" className="text-sm text-muted-foreground">{snap ? "正在刷新快照…" : "正在读取快照…"}</p>}
      {snap ? <Card className="space-y-5 p-4"><Source account={account} snapshot={snap}/><Payload p={snap.payload} type={type}/></Card> : !reading && !issue ? <Card className="space-y-3 p-5"><h2 className="text-base font-semibold">暂无{type === "works" ? "作品" : "粉丝"}快照</h2><p className="text-sm text-muted-foreground">该账号尚无可展示的本地快照。</p>{login.status === "logged-in" && collectButton("立即采集")}</Card> : null}
    </div>
  </PageScroll>;
}

export function DouyinDashboard({ type }: { type: string }) {
  const { currentAccount, currentSpace, accountsLoaded } = useWorkspace();
  const choices = currentSpace?.accounts ?? [currentAccount];
  const eligible = choices.filter(a => a.platform === "douyin" && a.status === "active");
  const account = eligible.find(a => a.id === currentAccount.id) ?? eligible[0];
  if (!accountsLoaded || !account) return <PageScroll className="px-4 py-5 md:px-6"><PageHeader title="抖音数据看板"/><Card className="p-5 text-sm">{accountsLoaded ? "这个空间还没有绑定抖音账号" : "正在读取工作台绑定账号…"}</Card></PageScroll>;
  return <AccountDashboard key={account.id} account={account} type={type === "fans" ? "fans" : "works"}/>;
}
