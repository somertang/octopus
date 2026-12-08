import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ExternalLink, Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card } from "@/components/ui";
import { api } from "@/lib/api";

type PubItem = Awaited<ReturnType<typeof api.publications>>["publications"][number];

const PLATFORMS = [
  { id: "xhs", label: "小红书" },
  { id: "wechat_mp", label: "公众号" },
  { id: "bilibili", label: "B站" },
  { id: "douyin", label: "抖音" },
  { id: "channels", label: "视频号" },
];

/** 快照时间只到分钟，避免长串 ISO 挤占列表 */
function formatSnapshotTime(iso: string): string {
  if (!iso) return "未知时间";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const STATES = [
  { id: "planned", label: "计划中" },
  { id: "filled", label: "已填好" },
  { id: "awaiting_user", label: "待你点发布" },
  { id: "scheduled", label: "已定时" },
  { id: "published", label: "已发布" },
  { id: "skipped", label: "跳过" },
];

export function MultiPlatformPublishCard({
  code,
  defaultPlatform,
}: {
  code: string;
  defaultPlatform: string;
}) {
  const [items, setItems] = useState<PubItem[]>([]);
  const [platform, setPlatform] = useState(defaultPlatform || "xhs");
  const [state, setState] = useState("published");
  const [url, setUrl] = useState("");
  const [plannedAt, setPlannedAt] = useState("");
  const [publishedAt, setPublishedAt] = useState("");
  const [detail, setDetail] = useState("");
  const [saving, setSaving] = useState(false);
  /** 矩阵摘要的筛选状态：null=全部 */
  const [stateFilter, setStateFilter] = useState<string | null>(null);
  /** 已展开文案快照的平台 id 集合 */
  const [expandedSnapshots, setExpandedSnapshots] = useState<Set<string>>(new Set());
  const [capturing, setCapturing] = useState<string | null>(null);
  /** 公众号草稿箱推送 */
  const [pushing, setPushing] = useState(false);
  const [pushInfo, setPushInfo] = useState<{
    mediaId: string;
    action: "created" | "updated";
    warnings: string[];
  } | null>(null);
  const isWechatAccount = defaultPlatform === "wechat_mp";

  function toggleSnapshot(id: string) {
    setExpandedSnapshots((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function pushToWechatDraft() {
    setPushing(true);
    try {
      const res = await api.pushWechatDraft(code);
      if (!res.ok || !res.mediaId) {
        const err = typeof res.error === "string" ? { message: res.error } : res.error;
        if (err && "egressIp" in err && err.egressIp) {
          toast.error(
            `出口 IP ${err.egressIp} 不在白名单，请到公众号后台添加后重试`,
          );
        } else {
          toast.error(err?.message ?? "推送失败");
        }
        return;
      }
      setPushInfo({
        mediaId: res.mediaId,
        action: res.action ?? "created",
        warnings: res.warnings ?? [],
      });
      toast.success(res.action === "updated" ? "已更新公众号草稿" : "已存入公众号草稿箱");
      for (const w of res.warnings ?? []) {
        toast.warning(w);
      }
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "推送失败");
    } finally {
      setPushing(false);
    }
  }

  async function overwriteSnapshot(platform: string) {
    setCapturing(platform);
    try {
      await api.capturePublicationSnapshot(code, platform);
      toast.success("已用当前草稿覆盖该平台的文案快照");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "覆盖快照失败");
    } finally {
      setCapturing(null);
    }
  }

  /** 按状态分组计数（F1：一眼看出哪个平台卡在哪一步） */
  const groups = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of items) map.set(it.state, (map.get(it.state) ?? 0) + 1);
    return map;
  }, [items]);

  /**
   * 摘要顺序：最需要动手的排最前。
   * 未在固定顺序里的状态（failed / not_logged_in 等）追加在后面，不丢信息。
   */
  const groupOrder = useMemo(() => {
    const known = ["awaiting_user", "scheduled", "filled", "planned", "published", "skipped"];
    const present = [...groups.keys()];
    return [
      ...known.filter((id) => groups.has(id)),
      ...present.filter((id) => !known.includes(id)),
    ];
  }, [groups]);

  const visibleItems = stateFilter
    ? items.filter((it) => it.state === stateFilter)
    : items;

  const labelOf = (state: string) =>
    STATES.find((s) => s.id === state)?.label ??
    items.find((it) => it.state === state)?.stateLabel ??
    state;

  const load = useCallback(async () => {
    try {
      const res = await api.publications(code);
      setItems(res.publications);
    } catch {
      // 忽略首次空态加载失败
    }
  }, [code]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(force = false) {
    setSaving(true);
    try {
      await api.upsertPublication(code, platform, {
        state,
        url: url.trim() || null,
        plannedAt: plannedAt ? new Date(plannedAt).toISOString() : undefined,
        publishedAt: publishedAt ? new Date(publishedAt).toISOString() : undefined,
        detail: detail.trim() || null,
        force,
      });
      toast.success("平台发布状态已更新");
      setUrl("");
      setDetail("");
      await load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存失败";
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="rounded-2xl border-border bg-card p-5 space-y-4 text-sm shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-bold text-base text-fg">多平台发布追踪与防重锁</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            按平台独立记录发布状态、回填作品链接；已到位状态（已填好/待点发布/已定时/已发布）自动受防重锁保护。
          </p>
        </div>
        <Badge tone="muted">{items.length} 个平台已登记</Badge>
      </div>

      {/* 公众号草稿箱：只创建/更新草稿，不自动发表 */}
      {isWechatAccount ? (
        <div className="rounded-xl border border-border/70 bg-bg/60 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-fg">公众号草稿箱</div>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                把当前成稿与排版推进草稿箱；已推送过则原地更新同一条草稿，不会重复堆积。
              </p>
            </div>
            <Button size="sm" disabled={pushing} onClick={() => void pushToWechatDraft()}>
              {pushing ? "推送中…" : "存入公众号草稿箱"}
            </Button>
          </div>
          {pushInfo ? (
            <div className="text-[11px] text-muted-foreground">
              {pushInfo.action === "created" ? "已创建草稿" : "已更新草稿"} ·
              <span className="ml-1 font-mono">{pushInfo.mediaId}</span>
              {pushInfo.warnings.length > 0 ? (
                <div className="mt-1 text-attention-strong">
                  {pushInfo.warnings.map((w) => (
                    <div key={w}>· {w}</div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 矩阵摘要：按状态分组计数，点击分组筛选下方列表（「待你点发布」置顶） */}
      {items.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setStateFilter(null)}
            className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
              stateFilter === null
                ? "border-primary/25 bg-primary/10 font-semibold text-primary"
                : "border-border text-muted-foreground hover:bg-bg hover:text-fg"
            }`}
          >
            全部 {items.length}
          </button>
          {groupOrder.map((state) => {
            const active = stateFilter === state;
            return (
              <button
                key={state}
                type="button"
                onClick={() => setStateFilter(active ? null : state)}
                aria-pressed={active}
                className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                  active
                    ? "border-primary/25 bg-primary/10 font-semibold text-primary"
                    : state === "awaiting_user"
                      ? "border-attention/40 bg-attention-subtle/40 text-attention-strong hover:bg-attention-subtle/60"
                      : "border-border text-muted-foreground hover:bg-bg hover:text-fg"
                }`}
              >
                {labelOf(state)} {groups.get(state)}
              </button>
            );
          })}
        </div>
      ) : null}

      {items.length > 0 ? (
        <div className="space-y-2">
          {visibleItems.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-bg/60 px-3 py-2.5"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-fg">{item.platformLabel}</span>
                  <Badge
                    tone={
                      item.state === "published"
                        ? "success"
                        : item.state === "failed" || item.state === "not_logged_in"
                          ? "danger"
                          : item.locked
                            ? "acct"
                            : "muted"
                    }
                  >
                    {item.stateLabel}
                  </Badge>
                  {item.locked ? (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
                      title="已到位受防重锁保护"
                    >
                      <Lock className="h-3 w-3" />
                      防重锁
                    </span>
                  ) : null}
                  {item.drift.drifted ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-attention-strong">
                      <AlertTriangle className="h-3 w-3" />
                      {item.drift.message}
                    </span>
                  ) : null}
                </div>
                {item.detail ? (
                  <div className="text-xs text-muted-foreground">{item.detail}</div>
                ) : null}

                {/* F5：发布文案快照 —— 记录平台上实际发出去的那一版 */}
                {item.snapshot ? (
                  <div className="space-y-1 pt-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => toggleSnapshot(item.id)}
                        aria-expanded={expandedSnapshots.has(item.id)}
                        className="inline-flex items-center gap-1 text-muted-foreground hover:text-fg"
                      >
                        文案快照 · {formatSnapshotTime(item.snapshot.capturedAt)}
                        {item.snapshot.artifactVersion != null
                          ? ` · 草稿 v${item.snapshot.artifactVersion}`
                          : ""}
                        <ChevronDown
                          className={`h-3 w-3 transition-transform ${
                            expandedSnapshots.has(item.id) ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                      {item.snapshotDrift.changed ? (
                        <span className="text-attention-strong">
                          {item.snapshotDrift.message}
                        </span>
                      ) : (
                        <span className="text-muted-foreground/70">与当前草稿一致</span>
                      )}
                      <button
                        type="button"
                        disabled={capturing === item.platform}
                        onClick={() => void overwriteSnapshot(item.platform)}
                        className="text-[11px] text-muted-foreground underline-offset-2 hover:text-fg hover:underline disabled:opacity-50"
                        title="只在确认「现在这版才是发出去的版本」时使用；会覆盖已有快照"
                      >
                        {capturing === item.platform ? "覆盖中…" : "以当前草稿覆盖"}
                      </button>
                    </div>
                    {expandedSnapshots.has(item.id) ? (
                      <div className="rounded-lg border border-border/60 bg-bg/70 p-2.5 space-y-1.5">
                        <div className="text-xs font-medium text-fg">
                          {item.snapshot.title || "（无标题）"}
                        </div>
                        <div className="max-h-40 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
                          {item.snapshot.caption || "（无正文）"}
                        </div>
                        {item.snapshot.tags.length > 0 ? (
                          <div className="text-[11px] text-acct-text">
                            {item.snapshot.tags.map((t) => `#${t}`).join(" ")}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : item.locked ? (
                  <div className="pt-0.5 text-[11px] text-muted-foreground">
                    没有文案快照（记录早于快照功能，或当时还没有草稿）·
                    <button
                      type="button"
                      disabled={capturing === item.platform}
                      onClick={() => void overwriteSnapshot(item.platform)}
                      className="underline-offset-2 hover:text-fg hover:underline disabled:opacity-50"
                    >
                      {capturing === item.platform ? "捕获中…" : "用当前草稿补一份"}
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                {item.url ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-acct-text hover:underline"
                  >
                    查看作品 <ExternalLink className="h-3 w-3" />
                  </a>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setPlatform(item.platform);
                    setState(item.state);
                    setUrl(item.url ?? "");
                    setDetail(item.detail ?? "");
                  }}
                >
                  编辑
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
          暂未登记平台发布记录，可在下方登记小红书 / 公众号等平台的发布状态与回填链接。
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 border-t border-border/60 pt-3 sm:grid-cols-3">
        <select
          aria-label="发布平台"
          className="h-9 rounded-xl border border-border bg-bg px-2.5 text-xs text-fg"
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
        >
          {PLATFORMS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <select
          aria-label="发布状态"
          className="h-9 rounded-xl border border-border bg-bg px-2.5 text-xs text-fg"
          value={state}
          onChange={(e) => setState(e.target.value)}
        >
          {STATES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <input
          className="h-9 rounded-xl border border-border bg-bg px-3 text-xs text-fg"
          placeholder="作品链接 URL（可选）"
          aria-label="作品链接 URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <input
          type="datetime-local"
          className="h-9 rounded-xl border border-border bg-bg px-2.5 text-xs text-fg"
          title="计划定时发布时间（用于检测定时漂移）"
          aria-label="计划定时发布时间"
          value={plannedAt}
          onChange={(e) => setPlannedAt(e.target.value)}
        />
        <input
          type="datetime-local"
          className="h-9 rounded-xl border border-border bg-bg px-2.5 text-xs text-fg"
          title="平台实际发布/定时时间"
          aria-label="平台实际发布或定时时间"
          value={publishedAt}
          onChange={(e) => setPublishedAt(e.target.value)}
        />
        <input
          className="h-9 rounded-xl border border-border bg-bg px-3 text-xs text-fg"
          placeholder="备注（可选）"
          aria-label="发布备注"
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
        />
      </div>

      <div className="flex items-center justify-end gap-2">
        <Button size="sm" disabled={saving} onClick={() => void save(false)}>
          <Plus className="mr-1 h-3.5 w-3.5" />
          {saving ? "保存中…" : "登记 / 更新平台状态"}
        </Button>
      </div>
    </Card>
  );
}
