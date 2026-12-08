import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  BookmarkCheck,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  Flame,
  FolderKanban,
  FolderOpen,
  Gauge,
  LayoutTemplate,
  Library,
  Lightbulb,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  PenLine,
  Plus,
  Puzzle,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { getPlatformSpec, resolveWorkspaceColor, type Platform } from "@ws/shared";
import { OctopusLogo } from "./brand/OctopusLogo";
import { HealthDot } from "@/components/HealthDot";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";
import { useDismissOutside } from "@/lib/useDismissOutside";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button, Input } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  /** hover 层级说明：全空间共享 / 平台专属 */
  title?: string;
  /** 精确匹配路径（/topics 与 /topics/radar 是并列入口，不能互相包含） */
  exact?: boolean;
  tag?: string;
  /** 兼容子路由：这些路径命中时也高亮本项（融合页的旧入口） */
  activePaths?: string[];
  /** 平台属性角标：菜单全空间常驻，仅用极淡角标提示平台归属 */
  platformTag?: Platform;
  /** 尚未开放的功能：默认不展示，可在设置页开启「显示未开放的功能」 */
  hidden?: boolean;
};

type NavGroup = {
  id: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
  defaultOpen?: boolean;
};

/** 顶部直达入口：当前空间的内容项目，不嵌套进折叠分组 */
const TOP_NAV_ITEM: NavItem = {
  to: "/projects",
  label: "内容项目",
  icon: FolderKanban,
  title: "当前空间的内容项目与作品",
};

/**
 * 左侧菜单：1 个置顶 + 4 组高内聚分类（全部在空间内恒定可见，不随账号平台闪烁）。
 *
 * 1. 发现与选题（热点与灵感 / 参考与素材库 / 选题池与排期）—— L1 空间共享层
 * 2. 内容与多端（内容项目主干 + 双平台对等单点工具）—— L3 内容层 ⊃ L2 平台工具
 * 3. 数据与复盘（跨期复盘 + 平台后台看板三合一）—— L3 + L2
 * 4. 空间与资产（平台账号 + 技能库）—— L2 账号管理 + L1 资产
 */
const NAV_GROUPS: NavGroup[] = [
  {
    id: "inspiration",
    label: "发现与选题",
    icon: Lightbulb,
    defaultOpen: true,
    items: [
      {
        to: "/topics/radar",
        label: "热点与灵感",
        icon: Flame,
        title: "全空间共享 · 与当前账号平台无关",
        activePaths: ["/inspiration/library"],
      },
      {
        to: "/references",
        label: "参考与素材库",
        icon: BookmarkCheck,
        title: "全空间共享 · 与当前账号平台无关",
        activePaths: ["/resources/wechat-articles"],
      },
      { to: "/topics", label: "选题池", icon: BookOpen, title: "选题与排期 · 全空间共享，可一题多号" },
      {
        to: "/inspiration/benchmark",
        label: "爆款对标",
        icon: Gauge,
        hidden: true,
      },
    ],
  },
  {
    id: "create",
    label: "内容与多端",
    icon: Library,
    defaultOpen: true,
    items: [
      {
        to: "/projects",
        label: "内容项目",
        icon: FolderKanban,
        title: "一个主题下交付多件作品 · 作品形式与发布平台分别决定",
      },
      { to: "/tools/mp-format", label: "公众号排版", icon: LayoutTemplate, platformTag: "wechat_mp", title: "公众号平台专属 · 按本空间公众号账号主题排版，不落库" },
    ],
  },
  {
    id: "analytics",
    label: "数据与复盘",
    icon: BarChart3,
    defaultOpen: false,
    items: [
      { to: "/monitor", label: "多平台数据监控大屏", icon: BarChart3, title: "按「我的作品」配置平台动态展示 · 数据来自已绑定主页" },
      // 平台看板项不再写死：由 Sidebar 组件按当前空间活跃账号动态生成（dashboardItems）
    ],
  },
  {
    id: "assets",
    label: "空间与资产",
    icon: FolderOpen,
    defaultOpen: false,
    items: [
      { to: "/workspace/settings", label: "工作空间设置", icon: Settings, title: "L1.3 · 账号定位、写作风格、视觉与 IP 形象（全空间共享）" },
      { to: "/accounts", label: "我的作品", icon: ShieldCheck, title: "我的作品 · 绑定平台主页并采集作品" },
      { to: "/skills", label: "技能库", icon: Puzzle, title: "全空间共享 · Agent 技能与提示词资产" },
    ],
  },
];

const OPEN_KEY = "ws:nav-open";

/** 「显示未开放的功能」开关的 localStorage key（设置页与侧栏共用） */
export const SHOW_UNRELEASED_KEY = "octopus.showUnreleased";

/** 开关变更事件：设置页切换后广播给侧栏（同标签页内 storage 事件不触发） */
export const SHOW_UNRELEASED_EVENT = "octopus:show-unreleased";

export function readShowUnreleased(): boolean {
  try {
    return localStorage.getItem(SHOW_UNRELEASED_KEY) === "1";
  } catch {
    return false;
  }
}

/** 写入开关并广播变更；返回写入后的值 */
export function writeShowUnreleased(next: boolean): boolean {
  try {
    localStorage.setItem(SHOW_UNRELEASED_KEY, next ? "1" : "0");
  } catch {
    /* 存不了也不影响本次会话内的显示 */
  }
  window.dispatchEvent(new Event(SHOW_UNRELEASED_EVENT));
  return next;
}

function readOpenState(): Record<string, boolean> {
  const base: Record<string, boolean> = {};
  for (const g of NAV_GROUPS) base[g.id] = g.defaultOpen ?? false;
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Record<string, boolean>;
      for (const g of NAV_GROUPS) {
        const v = saved[g.id];
        if (typeof v === "boolean") base[g.id] = v;
      }
    }
  } catch {
    /* 读不到或解析失败就用默认 */
  }
  return base;
}

function isItemActive(pathname: string, item: NavItem): boolean {
  if (item.exact) return pathname === item.to;
  if (pathname === item.to) return true;
  if (item.activePaths?.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return true;
  }
  // /topics 不能把 /topics/radar 也算作自己的子路径：两者是并列入口
  if (item.to === "/topics") return false;
  return pathname.startsWith(item.to + "/");
}

/** 空间与账号控制台：空间下拉 + 空间内账号胶囊条 */
function SpaceAccountHub({
  collapsed,
  onCreateAccount,
}: {
  collapsed: boolean;
  onCreateAccount?: () => void;
}) {
  const {
    spaces,
    currentSpace,
    currentAccount,
    accounts,
    hasAccounts,
    switchSpace,
  } = useWorkspace();
  const [open, setOpen] = useState(false);
  /** 下拉内弹窗（新建/重命名/删除）是否打开：打开期间不响应外部点击，避免连带卸载弹窗 */
  const [dialogOpen, setDialogOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // 浮层内弹窗（新建/重命名/删除）打开期间暂停外部点击判定，
  // 避免点击 Portal 到 body 的弹窗内容时把下拉（连同弹窗）一起卸载。
  useDismissOutside(boxRef, {
    enabled: open,
    suspended: dialogOpen,
    closeOnEscape: true,
    onDismiss: () => setOpen(false),
  });

  const spaceAccounts = currentSpace?.accounts ?? accounts;
  const activeAccounts = spaceAccounts.filter((a) => a.status === "active");
  const spaceColor = resolveWorkspaceColor(
    currentSpace?.color ?? null,
    currentAccount.platform,
  );

  if (collapsed) {
    return (
      <div ref={boxRef} className="shrink-0 border-b border-border/40 px-1.5 py-2">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-label={currentSpace ? `当前空间：${currentSpace.name}` : "创作空间"}
                aria-expanded={open}
                className="relative mx-auto flex h-9 w-9 items-center justify-center rounded-xl text-xs font-bold text-white shadow-2xs transition-transform hover:scale-105"
                style={{
                  backgroundColor: "var(--card)", color: "var(--fg)", boxShadow: `inset 0 -3px ${spaceColor.light}`,
                }}
              >
                {(currentSpace?.name ?? "空").trim().slice(0, 1)}
                <span
                  className={cn(
                    "absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-sidebar",
                    hasAccounts ? "bg-success" : "bg-muted-foreground/40",
                  )}
                />
              </button>
            }
          />
          <TooltipContent side="right">
            {currentSpace?.name ?? "创作空间"} · 切换空间/账号
          </TooltipContent>
        </Tooltip>
        {open ? (
          <div className="absolute left-[56px] top-24 z-50 max-h-[calc(100dvh-7rem)] w-64 max-w-[calc(100vw-60px)] overflow-auto rounded-xl border border-border bg-card p-1.5 shadow-xl">
            <SpaceMenu
              spaces={spaces}
              currentSpaceId={currentSpace?.id ?? null}
              onPick={(id) => {
                switchSpace(id);
                setOpen(false);
              }}
              onDone={() => setOpen(false)}
              onDialogOpenChange={setDialogOpen}
              onCreateAccount={onCreateAccount}
            />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={boxRef} className="relative shrink-0 border-b border-border/40 px-2.5 py-2">
      <div className="rounded-xl border border-border/70 bg-card/70 p-1.5 shadow-2xs">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label="切换创作空间"
          className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-bg"
        >
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[13px] font-bold text-white"
            style={{
              backgroundColor: "var(--card)", color: "var(--fg)", boxShadow: `inset 0 -3px ${spaceColor.light}`,
            }}
          >
            {(currentSpace?.name ?? "空").trim().slice(0, 1)}
          </span>
          <span className="min-w-0 grow">
            <span className="block truncate text-xs font-semibold text-fg">
              {currentSpace?.name ?? "还没有创作空间"}
            </span>
            <span className="block truncate text-[10px] text-muted-foreground">
              {activeAccounts.length} 个平台账号
              {currentSpace?.pendingCount ? ` · ${currentSpace.pendingCount} 项待确认` : ""}
            </span>
          </span>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </button>

      </div>

      {open ? (
        <div className="absolute left-2.5 right-2.5 top-full z-50 mt-1 max-h-[calc(100dvh-8rem)] overflow-auto rounded-xl border border-border bg-card p-1.5 shadow-xl">
          <SpaceMenu
            spaces={spaces}
            currentSpaceId={currentSpace?.id ?? null}
            onPick={(id) => {
              switchSpace(id);
              setOpen(false);
            }}
            onDone={() => setOpen(false)}
            onDialogOpenChange={setDialogOpen}
            onCreateAccount={onCreateAccount}
          />
        </div>
      ) : null}
    </div>
  );
}

const DEFAULT_SPACE_ID = "ws_default";

/**
 * 空间选择与管理菜单：除了切换空间，也承载空间的增删改。
 * 原账号页顶部的 SpaceManagerBar 已合并到这里，避免与左栏空间控制台重复。
 */
function SpaceMenu({
  spaces,
  currentSpaceId,
  onPick,
  onDone,
  onDialogOpenChange,
  onCreateAccount,
}: {
  spaces: Array<{ id: string; name: string; accounts: Array<{ id: string }> }>;
  currentSpaceId: string | null;
  onPick: (id: string) => void;
  /** 切换账号等操作后关闭下拉（由调用方传入 setOpen(false)） */
  onDone?: () => void;
  /** 把「新建/重命名/删除」弹窗的开关同步给父级，弹窗期间不关闭下拉 */
  onDialogOpenChange?: (open: boolean) => void;
  /** 打开「新建平台账号」弹窗，避免只做页面跳转 */
  onCreateAccount?: () => void;
}) {
  const { switchSpace, switchAccount, accounts, currentAccount, refreshWorkspaces } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 任一弹窗打开时通知父级：父级的外部点击监听会暂停，避免点击弹窗内容把下拉（连同弹窗）卸载。
  useEffect(() => {
    onDialogOpenChange?.(creating || renameOpen || deleteOpen);
  }, [creating, renameOpen, deleteOpen, onDialogOpenChange]);

  const currentSpace = spaces.find((s) => s.id === currentSpaceId) ?? null;
  const isDefault = currentSpaceId === DEFAULT_SPACE_ID;
  /* 「本空间账号」只列当前空间的账号：全局 accounts 含其他空间，直接渲染会误导 */
  const spaceAccounts = accounts.filter((a) => a.workspaceId === currentSpaceId);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error("请填写空间名称");
      return;
    }
    setBusy(true);
    try {
      const res = await api.createSpace({
        name: name.trim(),
        description: description.trim() || null,
      });
      await refreshWorkspaces();
      setCreating(false);
      switchSpace(res.space.id);
      toast.success(`已创建空间「${res.space.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentSpace || !renameValue.trim()) return;
    setBusy(true);
    try {
      await api.updateSpace(currentSpace.id, { name: renameValue.trim() });
      await refreshWorkspaces();
      setRenameOpen(false);
      toast.success("已重命名空间");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!currentSpace) return;
    setBusy(true);
    try {
      const res = await api.deleteSpace(currentSpace.id);
      await refreshWorkspaces();
      setDeleteOpen(false);
      toast.success(
        res.movedAccounts > 0
          ? `已删除空间，${res.movedAccounts} 个账号已移到主创作空间`
          : "已删除空间",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-muted-foreground">
        创作空间
      </div>
      {spaces.length === 0 ? (
        <div className="px-2 py-2 text-[11px] text-muted-foreground">还没有空间</div>
      ) : (
        spaces.map((s) => {
          const active = s.id === currentSpaceId;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => onPick(s.id)}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                active
                  ? "bg-primary/10 font-semibold text-primary"
                  : "text-fg/85 hover:bg-bg",
              )}
            >
              <span className="min-w-0 grow truncate">{s.name}</span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                {s.accounts.length} 账号
              </span>
            </button>
          );
        })
      )}

      {/* 本空间账号：下拉内切换，替代原侧栏平铺胶囊，长名称/多账号不再挤占常驻区 */}
      <div className="mt-1 border-t border-border/50 pt-1">
        <div className="px-2 py-0.5 text-[10px] font-semibold tracking-wider text-muted-foreground">
          本空间账号
        </div>
        {spaceAccounts.length === 0 ? (
          <button
            type="button"
            onClick={() => {
              // 先收起下拉，再打开全局「新建平台账号」弹窗（复用 CreateWorkspaceDialog）。
              onDone?.();
              onCreateAccount?.();
            }}
            className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-bg hover:text-fg focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Plus className="h-3.5 w-3.5" /> 为本空间添加平台账号
          </button>
        ) : (
          spaceAccounts.map((a) => {
            const active = a.id === currentAccount.id;
            const dot =
              a.connectionStatus === "ok"
                ? "bg-success"
                : a.connectionStatus === "error"
                  ? "bg-danger"
                  : a.platform === "wechat_mp"
                    ? "bg-muted-foreground/50"
                    : "bg-success";
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => {
                  switchAccount(a.slug);
                  onDone?.();
                }}
                title={`${a.name} · ${a.platformLabel}${a.pendingCount ? ` · ${a.pendingCount} 项待确认` : ""}`}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                  active
                    ? "bg-primary/10 font-semibold text-primary"
                    : "text-fg/85 hover:bg-bg",
                )}
              >
                <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot)} />
                <span className="min-w-0 grow truncate">{a.name}</span>
                {a.pendingCount ? (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-attention-subtle px-1 text-[10px] font-bold text-attention-strong">
                    {a.pendingCount}
                  </span>
                ) : null}
                {active ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" /> : null}
              </button>
            );
          })
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          setName("");
          setDescription("");
          setCreating(true);
        }}
        className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-bg hover:text-fg"
      >
        <Plus className="h-3.5 w-3.5" /> 新建空间
      </button>

      {currentSpace ? (
        <div className="mt-1 flex items-center gap-1 border-t border-border/50 pt-1">
          <button
            type="button"
            onClick={() => {
              setRenameValue(currentSpace.name);
              setRenameOpen(true);
            }}
            className="flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-bg hover:text-fg"
          >
            <Pencil className="h-3 w-3" /> 重命名
          </button>
          <button
            type="button"
            onClick={() => setDeleteOpen(true)}
            disabled={isDefault || busy}
            title={isDefault ? "默认主空间不能删除（账号的兜底归属）" : "删除空间"}
            className="flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs text-danger hover:bg-danger/10 disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" /> 删除
          </button>
        </div>
      ) : null}

      <div className="mt-1 border-t border-border/50 pt-1">
        <Link
          to="/accounts"
          className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-bg hover:text-fg"
        >
          <Settings className="h-3.5 w-3.5" /> 管理空间与账号
        </Link>
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>新建创作空间</DialogTitle>
            <DialogDescription>
              空间代表一个创作者 IP / 品牌 / 赛道，可包含多个平台账号。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-3.5">
            <div className="space-y-1">
              <label htmlFor="ws-create-name" className="text-xs font-medium text-fg">空间名称 *</label>
              <Input
                id="ws-create-name"
                placeholder="例如：省钱避坑 IP"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="ws-create-desc" className="text-xs font-medium text-fg">一句话说明（可选）</label>
              <Input
                id="ws-create-desc"
                placeholder="例如：面向宝妈的消费避坑内容"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreating(false)} disabled={busy}>
                取消
              </Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "创建中…" : "创建空间"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>重命名空间</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleRename(e)} className="space-y-3.5">
            <div className="space-y-1">
              <label htmlFor="ws-rename-name" className="text-xs font-medium text-fg">空间名称</label>
              <Input
                id="ws-rename-name"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameOpen(false)} disabled={busy}>
                取消
              </Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteOpen}
        title={`删除空间「${currentSpace?.name ?? ""}」？`}
        description={
          currentSpace && currentSpace.accounts.length > 0
            ? `空间内的 ${currentSpace.accounts.length} 个账号会被移到主创作空间，账号本身与其内容不会被删除。`
            : "空间内没有账号，删除后不可恢复。"
        }
        confirmText="删除空间"
        destructive
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}

export function Sidebar({
  onOpenPalette,
  onCreateAccount,
  onCloseDrawer,
}: {
  onCloseDrawer?: () => void;
  onOpenPalette?: () => void;
  /** 直接打开「新建平台账号」弹窗（复用 AppLayout 的全局 CreateWorkspaceDialog） */
  onCreateAccount?: () => void;
}) {
  const { account, accounts, currentSpace, sidebarCollapsed, toggleSidebar, theme, toggleTheme } = useWorkspace();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [open, setOpen] = useState<Record<string, boolean>>(readOpenState);
  // 「显示未开放的功能」：设置页切换后立即生效（同一页面内的自定义事件）
  const [showUnreleased, setShowUnreleased] = useState(readShowUnreleased);

  useEffect(() => {
    const sync = () => setShowUnreleased(readShowUnreleased());
    window.addEventListener(SHOW_UNRELEASED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SHOW_UNRELEASED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  // 平台看板入口：按当前空间活跃账号的平台去重集合动态生成（同平台多账号只出一个入口）。
  const dashboardItems: NavItem[] = useMemo(() => {
    const spaceAccounts = currentSpace?.accounts ?? accounts ?? [];
    const platforms = [...new Set(
      spaceAccounts.filter((a) => a.status === "active").map((a) => a.platform),
    )];
    return platforms.flatMap((p) => {
      const spec = getPlatformSpec(p);
      const first = spec.dashboards[0];
      if (!first) return [];
      return [{
        to: `/dashboard/${p}/${first.key}`,
        label: `${spec.label}数据看板`,
        icon: Gauge,
        platformTag: p,
        title: `${spec.label}平台专属 · 共 ${spec.dashboards.length} 张看板`,
        activePaths: spec.dashboards.map((d) => `/dashboard/${p}/${d.key}`),
      }];
    });
  }, [accounts, currentSpace]);

  // 菜单项全部在空间内常驻：不再按当前账号平台过滤，避免切号时近半菜单消失。
  const visibleGroups = useMemo(
    () =>
      NAV_GROUPS.map((g) => {
        const items = g.items.filter((item) => !item.hidden || showUnreleased);
        const merged = g.id === "analytics" ? [...items, ...dashboardItems] : items;
        return { ...g, items: merged };
      }).filter((g) => g.items.length > 0),
    [showUnreleased, dashboardItems],
  );

  // 当前路径命中某个收起分组的子项时，自动展开该分组，避免激活项被折叠隐藏
  useEffect(() => {
    const activeGroup = visibleGroups.find((g) =>
      g.items.some((item) => isItemActive(pathname, item)),
    );
    if (!activeGroup) return;
    setOpen((prev) => (prev[activeGroup.id] ? prev : { ...prev, [activeGroup.id]: true }));
  }, [pathname, visibleGroups]);

  const toggleGroup = (id: string) => {
    setOpen((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* 存不了不影响本次展开 */
      }
      return next;
    });
  };

  /*
   * 折叠态是另一套渲染：品牌图标 + 空间双环按钮 + 各分组图标流 + 底部系统工具。
   */
  if (sidebarCollapsed && !onCloseDrawer) {
    const TopIcon = TOP_NAV_ITEM.icon;
    const topActive = isItemActive(pathname, TOP_NAV_ITEM);
    return (
      <TooltipProvider delay={120}>
        <aside
          className="flex h-full flex-col border-r border-border bg-sidebar select-none"
          aria-label="主菜单（已折叠）"
        >
          <div className="flex h-12 shrink-0 items-center justify-center border-b border-border/50">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Link
                    to="/projects"
                    aria-label="回到内容项目"
                    className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-bg focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <OctopusLogo size={22} variant="icon" mode="auto" />
                  </Link>
                }
              />
              <TooltipContent side="right">回到内容项目</TooltipContent>
            </Tooltip>
          </div>

          <SpaceAccountHub collapsed onCreateAccount={onCreateAccount} />

          <nav
            className="sidebar-nav flex-1 overflow-x-hidden overflow-y-auto px-1.5 py-2.5"
            aria-label="主导航"
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <Link
                    to={TOP_NAV_ITEM.to}
                    aria-label={TOP_NAV_ITEM.label}
                    aria-current={topActive ? "page" : undefined}
                    className={cn(
                      "relative flex h-9 w-full items-center justify-center rounded-lg transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                      topActive
                        ? "bg-primary/10 text-primary shadow-2xs"
                        : "text-muted-foreground hover:bg-bg hover:text-fg",
                    )}
                  >
                    <TopIcon className="h-4 w-4 shrink-0" />
                  </Link>
                }
              />
              <TooltipContent side="right">{TOP_NAV_ITEM.title ?? TOP_NAV_ITEM.label}</TooltipContent>
            </Tooltip>

            {visibleGroups.map((group) => (
              <div key={group.id} className="mt-1.5 space-y-0.5 border-t border-border/40 pt-1.5">
                {group.items.map((item) => {
                  const active = isItemActive(pathname, item);
                  const Icon = item.icon;
                  return (
                    <Tooltip key={item.to}>
                      <TooltipTrigger
                        render={
                          <Link
                            to={item.to}
                            aria-label={item.label}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                              "relative flex h-9 w-full items-center justify-center rounded-lg transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                              active
                                ? "bg-primary/10 text-primary shadow-2xs"
                                : "text-muted-foreground hover:bg-bg hover:text-fg",
                            )}
                          >
                            <Icon className="h-4 w-4 shrink-0" />
                          </Link>
                        }
                      />
                      <TooltipContent side="right">
                        {group.label} · {item.label}
                        {item.title ? ` — ${item.title}` : ""}
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="shrink-0 space-y-1 border-t border-border/50 p-1.5">
            <div className="flex flex-col items-center justify-center gap-1">
              {/* 折叠态只显示圆点：文字塞进 ~48px 容器会逐字换行 */}
              <HealthDot align="left" compact />
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? "切换到浅色" : "切换到深色"}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-bg hover:text-fg"
              >
                {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Link
                      to="/settings"
                      aria-label="设置"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-bg hover:text-fg"
                    >
                      <Settings className="h-4 w-4" />
                    </Link>
                  }
                />
                <TooltipContent side="right">设置</TooltipContent>
              </Tooltip>
            </div>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={toggleSidebar}
                    aria-label="展开菜单栏"
                    aria-expanded={false}
                    className="flex h-9 w-full items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-bg hover:text-fg focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                  </button>
                }
              />
              <TooltipContent side="right">展开菜单栏</TooltipContent>
            </Tooltip>
          </div>
        </aside>
      </TooltipProvider>
    );
  }

  const TopIcon = TOP_NAV_ITEM.icon;
  const topActive = isItemActive(pathname, TOP_NAV_ITEM);

  return (
    <aside className="flex h-full flex-col border-r border-border bg-sidebar select-none">
      {/* 1. 品牌与高频快捷区 */}
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border/50 px-2.5">
        <Link
          to="/projects"
          className="flex min-w-0 shrink-0 items-center gap-2 rounded-lg transition-transform duration-150 hover:scale-[1.02] active:scale-[0.98] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <OctopusLogo size={24} variant="full" showSubtitle={false} />
        </Link>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={onOpenPalette}
                  aria-label="搜索（⌘K）"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-bg hover:text-fg"
                >
                  <Search className="h-4 w-4" />
                </button>
              }
            />
            <TooltipContent side="bottom">搜索 · ⌘K</TooltipContent>
          </Tooltip>
          <button
            type="button"
            onClick={onCloseDrawer ?? toggleSidebar}
            title="收起菜单栏"
            aria-label="收起菜单栏"
            aria-expanded
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-bg hover:text-fg"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 2. 空间与多账号控制台 */}
      <SpaceAccountHub collapsed={false} onCreateAccount={onCreateAccount} />

      {/* 3. 恒定业务导航区 */}
      <nav className="sidebar-nav flex-1 space-y-1 overflow-y-auto px-2.5 py-2.5" aria-label="主导航">
        <div className="mb-1.5 border-b border-border/40 pb-2">
          <Link
            to={TOP_NAV_ITEM.to}
            title={TOP_NAV_ITEM.title}
            aria-current={topActive ? "page" : undefined}
            className={cn(
              "relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-all duration-150 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
              topActive
                ? "bg-primary/10 font-semibold text-primary shadow-2xs"
                : "text-fg/85 hover:bg-bg hover:text-fg",
            )}
          >
            {topActive ? (
              <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-primary" />
            ) : null}
            <TopIcon
              className={cn(
                "h-4 w-4 shrink-0 transition-colors",
                topActive ? "text-primary" : "text-muted-foreground",
              )}
            />
            <span className="grow truncate leading-snug">{TOP_NAV_ITEM.label}</span>
          </Link>
        </div>

        {visibleGroups.map((group) => {
          const GroupIcon = group.icon;
          const expanded = open[group.id] ?? false;
          const groupHasActive = group.items.some((i) => isItemActive(pathname, i));

          return (
            <div key={group.id} className="space-y-0.5">
              <button
                type="button"
                onClick={() => toggleGroup(group.id)}
                aria-expanded={expanded}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold tracking-wider transition-all duration-150",
                  groupHasActive
                    ? "text-fg"
                    : "text-muted-foreground hover:bg-bg/60 hover:text-fg",
                )}
              >
                <ChevronDown
                  className={cn(
                    "h-3 w-3 shrink-0 text-muted-foreground/60 transition-transform duration-150 motion-reduce:transition-none",
                    expanded ? "" : "-rotate-90",
                  )}
                />
                <GroupIcon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="grow text-left">{group.label}</span>
              </button>

              <div
                inert={!expanded}
                className={cn(
                  "grid overflow-hidden transition-all duration-150 motion-reduce:transition-none",
                  expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="relative min-h-0 space-y-0.5 pb-1 pl-3.5 ml-3 border-l border-border/40">
                  {group.items.map((item) => {
                    const active = isItemActive(pathname, item);
                    const Icon = item.icon;

                    return (
                      <Link
                        key={item.to}
                        to={item.to}
                        title={item.title}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "relative flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs transition-all duration-150 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                          active
                            ? "bg-primary/10 font-semibold text-primary shadow-2xs"
                            : "text-muted-foreground hover:bg-bg hover:text-fg hover:translate-x-0.5",
                        )}
                      >
                        {active ? (
                          <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-primary" />
                        ) : null}

                        <Icon
                          className={cn(
                            "h-3.5 w-3.5 shrink-0 transition-colors",
                            active ? "text-primary" : "text-muted-foreground/70",
                          )}
                        />

                        <span className="grow truncate leading-snug">{item.label}</span>

                        {item.platformTag ? (
                          <span
                            className={cn(
                              "rounded px-1 py-0.2 text-[9px] font-medium bg-acct-soft text-acct-text",
                            )}
                            title={item.platformTag === "xhs" ? "小红书平台专属" : "公众号平台专属"}
                          >
                            {getPlatformSpec(item.platformTag).tagLabel}
                          </span>
                        ) : null}
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}
      </nav>

      {/* 4. 底部全局状态与系统设置栏 */}
      <div className="shrink-0 border-t border-border/50 px-2 py-1.5">
        <div className="flex items-center gap-1">
          <HealthDot align="left" />
          <div className="ml-auto flex items-center gap-0.5">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "切换到浅色" : "切换到深色"}
              title={theme === "dark" ? "切换到浅色" : "切换到深色"}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-bg hover:text-fg"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <Link
              to="/settings"
              aria-label="设置"
              title="设置"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-bg hover:text-fg"
            >
              <Settings className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </div>
    </aside>
  );
}
