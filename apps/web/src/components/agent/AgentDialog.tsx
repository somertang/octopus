import { useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useWorkspace } from "@/state/workspace";
import { useAgentFloat } from "@/lib/useAgentFloat";
import { AgentPanel } from "./AgentPanel";

/** 窄于这个宽度时浮窗拖拽/缩放体验差，强制走全屏弹窗 */
const MOBILE_MAX = 768;

function useIsNarrow() {
  const [narrow, setNarrow] = useState(() =>
    typeof window === "undefined" ? false : window.innerWidth <= MOBILE_MAX,
  );
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${MOBILE_MAX}px)`);
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

/**
 * 章鱼小助手外壳（方案 A + 方案 B）。
 *
 * 两档形态，互斥渲染：
 *
 * 1. **非模态浮窗（默认）** —— `agentWide === false` 且视口够宽。
 *    不用 Dialog，因为它会加遮罩并锁 body 滚动；浮窗必须能「边看稿边改」。
 *    可拖动标题栏改位置、拖右下角握把改尺寸，位置尺寸记在 localStorage。
 *
 * 2. **全屏模态弹窗** —— `agentWide === true`，或窄屏（≤768px）自动降级。
 *    复用 ui/dialog，焦点陷阱/ESC/滚动锁全部内置。
 *
 * 关闭即卸载 AgentPanel，重挂载时从 /api/chat/session 恢复历史。
 */
export function AgentDialog() {
  const { agentOpen, agentWide, setAgentOpen, activeContentPlatform } = useWorkspace();
  const narrow = useIsNarrow();
  const { rect, beginMove, beginResize } = useAgentFloat();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const mode = "generic";

  /**
   * 非模态浮窗会盖住主区右侧的「通过当前版本」等确认按钮。
   *
   * 这里把浮窗宽度写进 CSS 变量 `--agent-float-w`，主内容区据此让出右侧空间，
   * 内容自动左移而不是被压住。只在「浮窗形态 + 宽屏」时写入；
   * 全屏模态（有遮罩）和窄屏不参与，避免无谓压缩。
   */
  useEffect(() => {
    const root = document.documentElement;
    // 主区至少留 640px 可用宽度；视口不够时宁可不预留（浮窗仍可拖动/关闭），
    // 也不能把内容压成一条。用实际宽度判断，避免写死断点在中间尺寸失效。
    const MIN_MAIN_W = 640;
    const canReserve =
      agentOpen &&
      !agentWide &&
      !narrow &&
      window.innerWidth - rect.w >= MIN_MAIN_W;
    root.style.setProperty("--agent-float-w", canReserve ? `${rect.w}px` : "0px");
    return () => root.style.setProperty("--agent-float-w", "0px");
  }, [agentOpen, agentWide, narrow, rect.w]);

  // 非模态浮窗：不锁焦点（要边看稿边改），但 Esc 必须能关闭（与模态分支一致）
  // 注意：必须在 early return 之前注册，遵守 hooks 规则。
  useEffect(() => {
    if (agentWide || narrow || !agentOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAgentOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agentWide, narrow, agentOpen, setAgentOpen]);

  if (!agentOpen) return null;

  // 全屏弹窗：显式请求全屏，或窄屏强制
  if (agentWide || narrow) {
    return (
      <Dialog open onOpenChange={(open) => setAgentOpen(open)}>
        <DialogContent
          showCloseButton={false}
          /* p-0 / gap-0：内容由 AgentPanel 自己排版，弹窗外壳不参与内边距 */
          className={
            // 手机端接近全屏（96vw × 92dvh）。
            // sm:max-w-none 必须显式覆盖 DialogContent 基础类里的 sm:max-w-sm，否则宽度被锁在 384px。
            "flex h-[96dvh] w-[96vw] max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[min(840px,90dvh)] sm:w-[min(960px,92vw)] sm:max-w-none"
          }
        >
          {/* 视觉上由 AgentPanel 的 header 承载标题；这里保留供读屏与 Base UI a11y 使用 */}
          <DialogTitle className="sr-only">章鱼小助手</DialogTitle>
          <AgentPanel mode={mode} />
        </DialogContent>
      </Dialog>
    );
  }

  // 非模态浮窗
  return createPortal(
    <div
      role="dialog"
      aria-label="章鱼小助手"
      aria-modal="false"
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
      }}
      className="agent-float fixed z-40 flex flex-col overflow-hidden rounded-xl border border-border bg-popover shadow-2xl ring-1 ring-foreground/10"
    >
      <AgentPanel mode={mode} onHeaderPointerDown={beginMove} />
      {/* 右下角缩放握把 */}
      <div
        role="presentation"
        onPointerDown={beginResize}
        title="拖拽调整大小"
        className="agent-float-resize absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize"
      />
    </div>,
    document.body,
  );
}
