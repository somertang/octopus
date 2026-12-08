import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Layers, Menu, Plus } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AgentDialog } from "@/components/agent/AgentDialog";
import { FloatingAgentButton } from "@/components/agent/FloatingAgentButton";
import { CommandPalette } from "@/components/CommandPalette";
import { CreateWorkspaceDialog } from "@/components/CreateWorkspaceDialog";
import { Sidebar } from "@/components/Sidebar";
import { Button, CardGridSkeleton } from "@/components/ui";
import { useWorkspace } from "@/state/workspace";

/**
 * 空库引导：数据库里一个账号都没有时，不渲染任何业务页。
 *
 * 业务页的标题/副标题都依赖 currentAccount（内部有类型安全兜底常驻），
 * 直接渲染会让新人看到并不存在的「幽灵账号」。所以这里拦在布局层统一收口。
 */
function EmptyWorkspaceGuide({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-bg">
          <Layers className="h-6 w-6 text-muted-foreground" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-fg">还没有平台账号</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          先建一个平台账号（小红书或公众号），再开始抓热点、选选题和写内容。
        </p>
        <div className="mt-6 flex flex-col items-center gap-3">
          <Button onClick={onCreate} className="w-full">
            <Plus className="mr-1.5 h-4 w-4" />
            新建平台账号
          </Button>
          <Link
            to="/settings"
            className="text-xs text-muted-foreground underline-offset-4 hover:text-fg hover:underline"
          >
            先去设置模型与数据源
          </Link>
        </div>
      </div>
    </div>
  );
}

/**
 * 空空间引导：当前创作空间里一个平台账号都没有。
 *
 * 为什么不能直接渲染业务页：`currentAccount` 会回退到「上一个账号」（大量页面
 * 依赖它做类型安全兜底，不可能全部改成可空），于是页面会显示另一个空间的
 * 热点、内容期次和参考库——看起来像「空空间里长了别人的数据」。
 * 所以在布局层统一拦成空态，页面组件根本不挂载。
 */
function EmptySpaceGuide({
  spaceName,
  otherSpaces,
  onAddAccount,
  onSwitchSpace,
}: {
  spaceName: string;
  otherSpaces: { id: string; name: string }[];
  onAddAccount: () => void;
  onSwitchSpace: (id: string) => void;
}) {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-bg">
          <Layers className="h-6 w-6 text-muted-foreground" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-fg">「{spaceName}」还没有平台账号</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          创作空间是账号的容器：给这个空间接一个小红书或公众号账号，就能在这里抓热点、立项和写内容。
        </p>
        <div className="mt-6 flex flex-col items-center gap-3">
          <Button onClick={onAddAccount} className="w-full">
            <Plus className="mr-1.5 h-4 w-4" />
            为本空间添加账号
          </Button>
          {otherSpaces.length > 0 ? (
            <div className="w-full space-y-1.5 text-left">
              <p className="px-1 text-[11px] text-muted-foreground">或者切换到已有账号的空间</p>
              {otherSpaces.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSwitchSpace(s.id)}
                  className="flex w-full items-center justify-between rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg transition-colors hover:border-primary/40 hover:bg-primary/5"
                >
                  <span className="truncate">{s.name}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">切换</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function AppLayout() {
  const {
    agentOpen,
    setAgentOpen,
    sidebarCollapsed,
    accountsLoaded,
    allAccounts,
    spaces,
    currentSpace,
    spaceEmpty,
    switchSpace,
  } = useWorkspace();
  const [createOpen, setCreateOpen] = useState(false);
  const emptyWorkspace = accountsLoaded && allAccounts.length === 0;
  const [palette, setPalette] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 900px)");
    const resize = () => { setCompact(mq.matches); setMenuOpen(false); };
    mq.addEventListener("change", resize);
    return () => mq.removeEventListener("change", resize);
  }, []);
  useEffect(() => { setMenuOpen(false); }, [pathname]);
  // 项目创作与空间配置不依赖平台账号；其余页面仍避免用兜底账号渲染。
  const allowWithoutAccounts =
    pathname.startsWith("/projects") ||
    pathname.startsWith("/workspace") ||
    pathname.startsWith("/settings") ||
    pathname === "/accounts" ||
    pathname === "/topics" ||
    pathname === "/topics/radar" ||
    pathname === "/references" ||
    pathname === "/monitor";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (mod && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setAgentOpen(!agentOpen);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        // ⌘⇧A 轮切「创作空间」（空间 ⊃ 多账号），不再轮切旧工作区页签。
        if (spaces.length > 1) {
          const idx = spaces.findIndex((s) => s.id === currentSpace?.id);
          const next = spaces[(idx + 1) % spaces.length];
          if (next) switchSpace(next.id);
        }
        return;
      }
      if (e.key === "Escape") setPalette(false);
      if (typing) return;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spaces, currentSpace, switchSpace, agentOpen, setAgentOpen]);

  // 手机领取页：独立全屏布局，不显示侧栏 / 页签 / 小助手

  return (
    /*
     * 布局：顶部页签栏跨全宽 + 侧栏 + 主区。
     * Agent 已改为右下角悬浮按钮触发的全局弹窗（方案 A），
     * 不再占用 `.app-shell` 的 grid 第三列。
     *
     * data-sidebar 驱动侧栏列宽（240/220 → 56）：只写这一个属性，
     * 主区靠 grid 的 1fr 自动吃掉剩余宽度，无需测量或 JS 计算。
     */
    <div className="app-shell" data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}>
      {!compact && <Sidebar onOpenPalette={() => setPalette(true)} onCreateAccount={() => setCreateOpen(true)} />}
      <main className="min-w-0 flex flex-col overflow-hidden bg-bg">
        {compact && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-2 py-1">
            <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
              <DialogTrigger className="flex items-center gap-1.5 rounded px-2 py-1 text-sm text-fg"><Menu size={18} />主菜单</DialogTrigger>
              <DialogContent showCloseButton={false} className="left-0 top-0 flex h-dvh w-72 max-w-full translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 sm:max-w-full">
                <DialogTitle className="sr-only">主菜单</DialogTitle>
                <Sidebar onCloseDrawer={() => setMenuOpen(false)} onOpenPalette={() => { setMenuOpen(false); setPalette(true); }} onCreateAccount={() => { setMenuOpen(false); setCreateOpen(true); }} />
              </DialogContent>
            </Dialog>
          </div>
        )}
        {/*
          * 滚动策略（自上而下只允许存在一个纵向滚动容器）：
          *   1. 本层 overflow-hidden，不滚；
          *   2. 页面容器（Outlet）占满剩余高度，由每个页面自己负责滚动；
          *   3. footer 以 shrink-0 固定贴在视口底部。
          */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/*
           * 小助手浮窗打开时，主区右侧让出浮窗宽度（--agent-float-w 由 AgentDialog 写入）。
           * 否则浮窗会盖住「通过当前版本」等主区确认按钮。
           * 视口不够宽时该变量为 0，自动不预留。
           */}
          <div
            className="app-outlet min-h-0 min-w-0 flex-1 overflow-auto"
          >
            {!accountsLoaded ? (
              // 首次加载账号列表：先不渲染业务页，避免用兜底账号渲染出幽灵内容。
              // 加载态统一为骨架（与页内 skeleton 同一套视觉），不再用「转圈 + 文字」。
              <div className="space-y-4 p-6" aria-busy="true" aria-live="polite" aria-label="正在读取工作区">
                <div className="h-6 w-48 animate-pulse rounded bg-border" />
                <CardGridSkeleton count={6} />
              </div>
            ) : emptyWorkspace && !allowWithoutAccounts ? (
              <EmptyWorkspaceGuide onCreate={() => setCreateOpen(true)} />
            ) : spaceEmpty && currentSpace && !allowWithoutAccounts ? (
              <EmptySpaceGuide
                spaceName={currentSpace.name}
                otherSpaces={spaces
                  .filter((s) => s.id !== currentSpace.id && s.accounts.length > 0)
                  .map((s) => ({ id: s.id, name: s.name }))}
                onAddAccount={() => setCreateOpen(true)}
                onSwitchSpace={switchSpace}
              />
            ) : (
              <Outlet />
            )}
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-3 py-1 text-xs text-muted-foreground">
            {!compact && <span className="mr-auto">⌘K 命令面板 · ⌘⇧A 切换创作空间 · ⌘J 章鱼小助手</span>}
            {!spaceEmpty && <FloatingAgentButton docked={compact} />}
          </footer>
        </div>
      </main>
      {/* 空空间下不挂小助手：它会以「上一个账号」的身份回答，等于换个入口继续串数据。 */}
      {spaceEmpty ? null : (
        <AgentDialog />
      )}
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <CreateWorkspaceDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
