import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Badge, Button, Card, Input, PageHeader, PageScroll } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { IpCharacterDto } from "@ws/shared";
import { IpCharacterEditDialog } from "@/components/accounts/AccountConfigDialogs";
import {
  api,
  type PluginCandidateOrphanReport,
  type ProjectAssetOrphanReport,
  type SpecRow,
} from "@/lib/api";
import { useWorkspace } from "@/state/workspace";
import { useConfirm } from "@/lib/useConfirm";
import { cn } from "@/lib/cn";

/**
 * L1.3 工作空间设置：账号定位 / 写作风格 / 视觉与 IP 形象。
 * 配置归属工作空间，同空间全部平台账号共享；与 /accounts（我的作品）完全分离。
 */

type TabKey = "positioning" | "style" | "visual";

const TABS: Array<{ key: TabKey; label: string; desc: string }> = [
  { key: "positioning", label: "账号定位", desc: "你是谁、面向谁、内容的底层主张" },
  { key: "style", label: "写作风格", desc: "怎么写、怎么排版、术语与运营规范" },
  { key: "visual", label: "视觉与 IP 形象", desc: "配色画风与固定角色，供生图与分镜复用" },
];

const POSITION_KINDS = new Set(["profile", "positioning", "radar_score", "radar_enrich"]);

const KIND_OPTIONS: Record<"positioning" | "style", Array<{ value: string; label: string }>> = {
  positioning: [
    { value: "profile", label: "账号人设" },
    { value: "positioning", label: "账号定位" },
  ],
  style: [
    { value: "copywriting", label: "文案风格" },
    { value: "design", label: "视觉规范" },
    { value: "ops", label: "运营 SOP" },
    { value: "research", label: "调研方法" },
    { value: "terminology", label: "术语与禁用词" },
    { value: "calendar", label: "内容日历" },
  ],
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type OrphanItemView = { key: string; label: string; bytes: number; note?: string };

function OrphanMaintenanceBlock({
  idPrefix,
  title,
  description,
  workspaceId,
  scanning,
  pruning,
  confirmPrune,
  error,
  summary,
  missingNote,
  items,
  retentionHours,
  onRetentionHoursChange,
  onScan,
  onOpenConfirm,
  onConfirmPrune,
  onCancelConfirm,
}: {
  idPrefix: string;
  title: string;
  description: string;
  workspaceId: string;
  scanning: boolean;
  pruning: boolean;
  confirmPrune: boolean;
  error: string;
  summary: string | null;
  missingNote?: string;
  items: OrphanItemView[];
  retentionHours: string;
  onRetentionHoursChange: (value: string) => void;
  onScan: () => void;
  onOpenConfirm: () => void;
  onConfirmPrune: () => void;
  onCancelConfirm: () => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <span className="text-xs font-medium">{title}</span>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            id={`${idPrefix}-scan`}
            size="sm"
            variant="outline"
            disabled={scanning || pruning || !workspaceId}
            onClick={onScan}
          >
            {scanning ? "盘点中…" : "盘点孤儿文件"}
          </Button>
          {retentionHours !== "1" && (
            <Button size="sm" variant="ghost" disabled={scanning || pruning} onClick={() => onRetentionHoursChange("1")}>
              重置为 1 小时
            </Button>
          )}
          {summary && items.length > 0 && !confirmPrune && (
            <Button
              id={`${idPrefix}-prune-open`}
              size="sm"
              variant="outline"
              className="text-danger"
              disabled={pruning}
              onClick={onOpenConfirm}
            >
              清理 {items.length} 个
            </Button>
          )}
        </div>
      </div>

      <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        保护期（小时）
        <Input
          id={`${idPrefix}-retention-hours`}
          type="number"
          min={1}
          max={8760}
          step={1}
          value={retentionHours}
          disabled={scanning || pruning || !workspaceId}
          onChange={(event) => onRetentionHoursChange(event.target.value)}
          className="h-7 w-24"
        />
        <span>仅清理文件龄超过该时长的无引用文件，范围 1–8760 小时。</span>
      </label>

      {error && (
        <p role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">
          {error}
        </p>
      )}

      {summary && (
        <div className="space-y-2">
          <p id={`${idPrefix}-scan-summary`} role="status" className="text-xs text-muted-foreground">
            {summary}
          </p>

          {missingNote && (
            <p className="text-xs text-attention-strong [overflow-wrap:anywhere]">{missingNote}</p>
          )}

          {confirmPrune && items.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-subtle p-2">
              <span className="text-xs text-danger">
                将删除 {items.length} 个文件，此操作不可撤销，且只影响本空间。
              </span>
              <Button
                id={`${idPrefix}-prune-confirm`}
                size="sm"
                variant="outline"
                className="text-danger"
                disabled={pruning}
                onClick={onConfirmPrune}
              >
                {pruning ? "清理中…" : "确认清理"}
              </Button>
              <Button
                id={`${idPrefix}-prune-cancel`}
                size="sm"
                variant="outline"
                disabled={pruning}
                onClick={onCancelConfirm}
              >
                取消
              </Button>
            </div>
          )}

          {confirmPrune && (
            <ul className="max-h-40 space-y-1 overflow-auto text-xs text-muted-foreground">
              {items.slice(0, 20).map((f) => (
                <li key={f.key} className="[overflow-wrap:anywhere]">
                  {f.label} · {formatBytes(f.bytes)}
                  {f.note ? ` · ${f.note}` : ""}
                </li>
              ))}
              {items.length > 20 && <li>…另有 {items.length - 20} 个</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkspaceSettingsPage() {
  const navigate = useNavigate();
  const { confirmAsk } = useConfirm();
  const { currentSpace, currentAccount } = useWorkspace();
  const workspaceId = currentSpace?.id ?? "";
  const accountKey = currentAccount?.slug;

  const [tab, setTab] = useState<TabKey>("positioning");
  const [specs, setSpecs] = useState<SpecRow[]>([]);
  const [characters, setCharacters] = useState<IpCharacterDto[]>([]);
  const [projectsEntryEnabled, setProjectsEntryEnabled] = useState<boolean>(true);
  const [togglingEntry, setTogglingEntry] = useState(false);
  const [loading, setLoading] = useState(true);
  /** 拉取失败与「确实没有配置」必须是两种界面：失败时给原因与重试入口 */
  const [loadError, setLoadError] = useState(false);

  /* 项目图片维护 & 插件候选文件维护：先只读盘点，确认后再清理 */
  const [orphanReport, setOrphanReport] = useState<ProjectAssetOrphanReport | null>(null);
  const [orphanError, setOrphanError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [confirmPrune, setConfirmPrune] = useState(false);
  const [assetRetentionHours, setAssetRetentionHours] = useState("1");

  const [candReport, setCandReport] = useState<PluginCandidateOrphanReport | null>(null);
  const [candError, setCandError] = useState("");
  const [scanningCand, setScanningCand] = useState(false);
  const [pruningCand, setPruningCand] = useState(false);
  const [confirmPruneCand, setConfirmPruneCand] = useState(false);
  const [candRetentionHours, setCandRetentionHours] = useState("1");

  const [specOpen, setSpecOpen] = useState(false);
  const [editingSpec, setEditingSpec] = useState<SpecRow | null>(null);
  const [kind, setKind] = useState("profile");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [specErrors, setSpecErrors] = useState<{ title?: string; body?: string }>({});

  /* IP 形象统一走完整编辑弹窗：角色信息 + 参考图选择/上传 + 风格说明 */
  const [ipDialogOpen, setIpDialogOpen] = useState(false);
  const [editingIp, setEditingIp] = useState<IpCharacterDto | null>(null);

  const loadSequence = useRef(0);
  const load = useCallback(async () => {
    if (!workspaceId) return;
    const sequence = ++loadSequence.current;
    setLoadError(false);
    try {
      const [s, c, entry] = await Promise.all([
        api.specs(accountKey, true, true, workspaceId),
        api.ipCharacters(accountKey, workspaceId),
        api.spaceEntry(workspaceId).catch(() => ({ workspaceId, enabled: true })),
      ]);
      if (sequence !== loadSequence.current) return;
      setSpecs(s.specs);
      setCharacters(c.characters);
      setProjectsEntryEnabled(entry.enabled);
    } catch {
      if (sequence === loadSequence.current) {
        setLoadError(true);
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [workspaceId, accountKey]);

  useEffect(() => {
    setLoadError(false);
    setOrphanReport(null);
    setOrphanError("");
    setConfirmPrune(false);
    setCandReport(null);
    setCandError("");
    setConfirmPruneCand(false);
    void load();
  }, [load]);

  const tabSpecs = useMemo(() => {
    if (tab === "visual") return [];
    return specs.filter((s) =>
      tab === "positioning" ? POSITION_KINDS.has(s.kind) : !POSITION_KINDS.has(s.kind),
    );
  }, [specs, tab]);

  const openCreateSpec = () => {
    const list = tab === "style" ? KIND_OPTIONS.style : KIND_OPTIONS.positioning;
    const first = list[0];
    setEditingSpec(null);
    setKind(first?.value ?? "profile");
    setTitle(first?.label ?? "");
    setBody("");
    setSpecErrors({});
    setSpecOpen(true);
  };

  const openEditSpec = (s: SpecRow) => {
    setEditingSpec(s);
    setKind(s.kind);
    setTitle(s.title);
    setBody(s.body);
    setSpecErrors({});
    setSpecOpen(true);
  };

  const saveSpec = async () => {
    const nextErrors: { title?: string; body?: string } = {};
    if (!title.trim()) nextErrors.title = "请填写标题";
    if (!body.trim()) nextErrors.body = "请填写内容";
    setSpecErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setSaving(true);
    try {
      if (editingSpec) {
        await api.updateSpec(editingSpec.id, { title, body, kind }, workspaceId);
        toast.success("已保存");
      } else {
        await api.createSpec({ account: accountKey, workspaceId, kind, title, body, active: true });
        toast.success("已创建");
      }
      setSpecOpen(false);
      await load();
    } catch {
      toast.error("保存失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  const toggleSpec = async (s: SpecRow) => {
    try {
      await api.setSpecActive(s.id, !s.active, workspaceId);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const removeSpec = async (s: SpecRow) => {
    const ok = await confirmAsk({
      title: `删除配置「${s.title}」？`,
      description: "删除后不可恢复，后续生成将不再引用该配置。",
      confirmText: "确认删除",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.deleteSpec(s.id, workspaceId);
      toast.success("已删除");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  /* 参考图按账号维度上传，空空间先引导去绑定账号 */
  const openIpDialog = (c: IpCharacterDto | null) => {
    if (!accountKey) {
      toast.error("本空间还没有自媒体账号，先到「我的作品」添加账号后再管理参考图");
      return;
    }
    setEditingIp(c);
    setIpDialogOpen(true);
  };

  const toggleIp = async (c: IpCharacterDto) => {
    try {
      await api.setIpCharacterActive(c.id, !c.active, workspaceId);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const removeIp = async (c: IpCharacterDto) => {
    const ok = await confirmAsk({
      title: `删除 IP 形象「${c.name}」？`,
      description: "删除后不可恢复，已关联的参考图绑定将一并解除。",
      confirmText: "确认删除",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.deleteIpCharacter(c.id, workspaceId);
      toast.success("已删除");
      await load();
    } catch {
      toast.error("删除失败，请重试");
    }
  };

  const activeTab = TABS.find((t) => t.key === tab) ?? TABS[0]!;

  const toggleProjectsEntry = async () => {
    if (!workspaceId || togglingEntry) return;
    setTogglingEntry(true);
    try {
      const next = !projectsEntryEnabled;
      await api.setSpaceEntry(workspaceId, next);
      setProjectsEntryEnabled(next);
      toast.success(
        next
          ? "已启用内容项目新入口，可继续新建项目与作品"
          : "已暂停新创作入口，已有作品与附件保持只读保全（可随时恢复）",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "切换失败");
    } finally {
      setTogglingEntry(false);
    }
  };

  /* 只读盘点：不删除任何文件，可反复执行 */
  const scanOrphans = async () => {
    if (!workspaceId || scanning) return;
    setScanning(true);
    setOrphanError("");
    setConfirmPrune(false);
    try {
      setOrphanReport(await api.projectAssetOrphans(workspaceId));
    } catch (e) {
      setOrphanError(e instanceof Error ? e.message : "盘点失败，请重试。");
    } finally {
      setScanning(false);
    }
  };

  const retentionMs = (value: string) => {
    const hours = Number(value);
    if (!Number.isInteger(hours) || hours < 1 || hours > 8760) throw new Error("保护期必须为 1–8760 之间的整数小时。");
    return hours * 60 * 60 * 1000;
  };

  /* 清理：仅删除盘点确认无引用、且超过所选保护期的文件 */
  const pruneOrphans = async () => {
    if (!workspaceId || pruning) return;
    setPruning(true);
    setOrphanError("");
    try {
      const res = await api.pruneProjectAssets({ workspace: workspaceId, olderThanMs: retentionMs(assetRetentionHours) });
      setOrphanReport({
        totalFiles: res.totalFiles,
        referencedFiles: res.referencedFiles,
        orphans: res.skipped,
        missing: res.missing,
      });
      setConfirmPrune(false);
      toast.success(
        res.deleted.length === 0
          ? "没有可清理的文件"
          : `已清理 ${res.deleted.length} 个文件，释放 ${formatBytes(res.deleted.reduce((n, f) => n + f.bytes, 0))}`,
      );
      if (res.skipped.length > 0) {
        toast.message(`${res.skipped.length} 个文件被保留（文件龄不足或删除失败）`);
      }
    } catch (e) {
      setOrphanError(e instanceof Error ? e.message : "清理失败，请重试。");
    } finally {
      setPruning(false);
    }
  };

  const scanCandOrphans = async () => {
    if (!workspaceId || scanningCand) return;
    setScanningCand(true);
    setCandError("");
    setConfirmPruneCand(false);
    try {
      setCandReport(await api.pluginCandidateOrphans(workspaceId));
    } catch (e) {
      setCandError(e instanceof Error ? e.message : "盘点失败，请重试。");
    } finally {
      setScanningCand(false);
    }
  };

  const pruneCandOrphans = async () => {
    if (!workspaceId || pruningCand) return;
    setPruningCand(true);
    setCandError("");
    try {
      const res = await api.prunePluginCandidates({ workspace: workspaceId, olderThanMs: retentionMs(candRetentionHours) });
      setCandReport({
        totalFiles: res.totalFiles,
        protectedFiles: res.protectedFiles,
        orphans: res.skipped,
      });
      setConfirmPruneCand(false);
      toast.success(
        res.deleted.length === 0
          ? "没有可清理的候选文件"
          : `已清理 ${res.deleted.length} 个候选文件，释放 ${formatBytes(res.deleted.reduce((n, f) => n + f.bytes, 0))}`,
      );
      if (res.skipped.length > 0) {
        toast.message(`${res.skipped.length} 个候选文件被保留（文件龄不足或删除失败）`);
      }
    } catch (e) {
      setCandError(e instanceof Error ? e.message : "清理失败，请重试。");
    } finally {
      setPruningCand(false);
    }
  };

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="工作空间设置"
        sub={`当前空间：${currentSpace?.name ?? "—"} · 对本空间全部内容与自媒体账号生效`}
        right={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/accounts" })}>
              我的作品
            </Button>
            {tab === "visual" ? (
              <Button size="sm" variant="primary" onClick={() => openIpDialog(null)}>
                <Plus className="h-3.5 w-3.5" />
                新建 IP 形象
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={openCreateSpec}>
                <Plus className="h-3.5 w-3.5" />
                新建配置
              </Button>
            )}
          </div>
        }
      />

      <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg p-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium">新创作入口（内容项目）</span>
            <Badge tone={projectsEntryEnabled ? "success" : "attention"}>
              {projectsEntryEnabled ? "已启用" : "已暂停（只读保全）"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            关闭后暂停新建项目、作品与插件调度，已有作品与附件仍可查看和下载；可随时恢复，不会丢失数据。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            id="space-entry-toggle"
            size="sm"
            variant="outline"
            disabled={togglingEntry || !workspaceId}
            onClick={() => void toggleProjectsEntry()}
          >
            {togglingEntry ? "切换中…" : projectsEntryEnabled ? "暂停新创作（只读保全）" : "恢复新创作"}
          </Button>
        </div>
      </Card>

      <Card className="mb-5 space-y-4 rounded-lg p-3">
        <OrphanMaintenanceBlock
          idPrefix="asset"
          title="项目图片文件"
          description="图文作品换图或删条目后会留下不再被引用的图片。先盘点、再清理；仍被草稿、冻结版本或插件任务引用的文件会保留。"
          workspaceId={workspaceId}
          scanning={scanning}
          pruning={pruning}
          confirmPrune={confirmPrune}
          error={orphanError}
          summary={
            orphanReport
              ? `共 ${orphanReport.totalFiles} 个文件，${orphanReport.referencedFiles} 个仍被引用，${orphanReport.orphans.length} 个可清理（${formatBytes(orphanReport.orphans.reduce((n, f) => n + f.bytes, 0))}）`
              : null
          }
          missingNote={
            orphanReport && orphanReport.missing.length > 0
              ? `另有 ${orphanReport.missing.length} 处引用了但磁盘缺失，属数据不一致，清理不会删除这些记录。`
              : undefined
          }
          retentionHours={assetRetentionHours}
          onRetentionHoursChange={setAssetRetentionHours}
          items={(orphanReport?.orphans ?? []).map((f) => ({
            key: `${f.projectId}/${f.fileName}`,
            label: f.fileName,
            bytes: f.bytes,
            note: f.referencedBy.join("；"),
          }))}
          onScan={() => void scanOrphans()}
          onOpenConfirm={() => setConfirmPrune(true)}
          onConfirmPrune={() => void pruneOrphans()}
          onCancelConfirm={() => setConfirmPrune(false)}
        />

        <div className="border-t border-border/60 pt-4">
          <OrphanMaintenanceBlock
            idPrefix="cand"
            title="插件候选文件"
            description="终态插件运行中未采用的候选图片可按需清理释放空间；运行账本、待核对任务与已采用文件不会被删除。"
            workspaceId={workspaceId}
            scanning={scanningCand}
            pruning={pruningCand}
            confirmPrune={confirmPruneCand}
            error={candError}
            summary={
              candReport
                ? `共 ${candReport.totalFiles} 个文件，${candReport.protectedFiles} 个受保护（已采用或待核对），${candReport.orphans.length} 个可清理（${formatBytes(candReport.orphans.reduce((n, f) => n + f.bytes, 0))}）`
                : null
            }
            retentionHours={candRetentionHours}
          onRetentionHoursChange={setCandRetentionHours}
          items={(candReport?.orphans ?? []).map((f) => ({
              key: f.candidateId,
              label: `${f.runId}/${f.relativePath}`,
              bytes: f.bytes,
              note: f.reason,
            }))}
            onScan={() => void scanCandOrphans()}
            onOpenConfirm={() => setConfirmPruneCand(true)}
            onConfirmPrune={() => void pruneCandOrphans()}
            onCancelConfirm={() => setConfirmPruneCand(false)}
          />
        </div>
      </Card>

      <div className="mb-5 flex flex-wrap items-center gap-1 rounded-lg border border-border/60 bg-card p-1">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={cn(
              "rounded-md px-3 py-1.5 text-xs transition-colors",
              tab === t.key
                ? "bg-primary/10 font-medium text-primary"
                : "text-muted-foreground hover:bg-bg hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <p className="mb-4 text-xs text-muted-foreground">{activeTab.desc}</p>

      {loading ? (
        <Card className="py-12 text-center text-xs text-muted-foreground">加载中…</Card>
      ) : loadError ? (
        <Card className="space-y-3 p-6">
          <p role="alert" className="text-sm font-medium text-danger">配置加载失败</p>
          <p className="text-xs text-muted-foreground">暂时无法读取本空间的配置，请重试。</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>重试加载</Button>
        </Card>
      ) : tab === "visual" ? (
        characters.length === 0 ? (
          <Card className="space-y-3 py-14 text-center">
            <p className="text-sm font-medium text-fg">还没有 IP 形象</p>
            <p className="mx-auto max-w-md text-xs text-muted-foreground">
              创建后，图文封面、公众号配图与分镜会共用同一角色库。
            </p>
            <div className="flex justify-center">
              {accountKey ? (
                <Button size="sm" variant="primary" onClick={() => openIpDialog(null)}>
                  新建 IP 形象
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void navigate({ to: "/accounts" })}
                >
                  先去「我的作品」绑定账号
                </Button>
              )}
            </div>
          </Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {characters.map((c) => (
              <Card key={c.id} className="flex flex-col gap-2 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-fg">{c.name}</span>
                      {c.active ? <Badge tone="success">启用</Badge> : <Badge tone="muted">停用</Badge>}
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                      {c.description || "未填写角色描述"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="sm" variant="ghost" onClick={() => openIpDialog(c)}>
                      编辑
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void toggleIp(c)}>
                      {c.active ? "停用" : "启用"}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void removeIp(c)} aria-label={`删除 IP 形象 ${c.name}`}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  参考图 {c.refAssetIds.length} 张
                </div>
              </Card>
            ))}
          </div>
        )
      ) : tabSpecs.length === 0 ? (
        <Card className="space-y-3 py-14 text-center">
          <p className="text-sm font-medium text-fg">
            {tab === "positioning" ? "还没有账号定位配置" : "还没有写作风格配置"}
          </p>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            {tab === "positioning"
              ? "先写清「你是谁、服务谁」，Agent 的选题与语气会据此收敛。"
              : "补充文案风格、术语与运营规范后，同空间所有平台账号都会生效。"}
          </p>
          <div className="flex justify-center">
            <Button size="sm" variant="primary" onClick={openCreateSpec}>
              {tab === "positioning" ? "新建账号定位" : "新建写作风格"}
            </Button>
          </div>
        </Card>
      ) : (
        <div className="space-y-3">
          {tabSpecs.map((s) => (
            <Card key={s.id} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-fg">{s.title}</span>
                    <Badge tone="muted">{s.kind}</Badge>
                    <Badge tone="muted">v{s.version}</Badge>
                    {s.active ? <Badge tone="success">启用</Badge> : <Badge tone="muted">停用</Badge>}
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{s.body}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => openEditSpec(s)}>
                    编辑
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void toggleSpec(s)}>
                    {s.active ? "停用" : "启用"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void removeSpec(s)} aria-label={`删除配置 ${s.title}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={specOpen} onOpenChange={setSpecOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle>{editingSpec ? "编辑配置" : "新建配置"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {!editingSpec ? (
              <label className="block space-y-2">
                <span className="text-[13px] font-medium text-fg">类型</span>
                <select
                  aria-label="配置类型"
                  value={kind}
                  onChange={(e) => setKind(e.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-card px-2 text-sm"
                >
                  {(tab === "style" ? KIND_OPTIONS.style : KIND_OPTIONS.positioning).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="space-y-2">
              <label htmlFor="spec-title" className="block text-[13px] font-medium text-fg">标题</label>
              <Input
                id="spec-title"
                value={title}
                aria-invalid={Boolean(specErrors.title)}
                aria-describedby={specErrors.title ? "spec-title-error" : undefined}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (e.target.value.trim()) setSpecErrors((s) => ({ ...s, title: undefined }));
                }}
              />
              {specErrors.title ? (
                <p id="spec-title-error" role="alert" className="text-xs text-danger">{specErrors.title}</p>
              ) : null}
            </div>
            <div className="space-y-2">
              <label htmlFor="spec-body" className="block text-[13px] font-medium text-fg">内容</label>
              <textarea
                id="spec-body"
                value={body}
                aria-invalid={Boolean(specErrors.body)}
                aria-describedby={specErrors.body ? "spec-body-error" : undefined}
                onChange={(e) => {
                  setBody(e.target.value);
                  if (e.target.value.trim()) setSpecErrors((s) => ({ ...s, body: undefined }));
                }}
                rows={10}
                className="w-full rounded-md border border-border bg-card p-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              />
              {specErrors.body ? (
                <p id="spec-body-error" role="alert" className="text-xs text-danger">{specErrors.body}</p>
              ) : null}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSpecOpen(false)}>
              取消
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => void saveSpec()}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <IpCharacterEditDialog
        open={ipDialogOpen}
        onOpenChange={setIpDialogOpen}
        account={accountKey ?? ""}
        character={editingIp}
        onSaved={load}
      />
    </PageScroll>
  );
}
