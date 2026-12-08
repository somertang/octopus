import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";

type ConfirmOptions = {
  title: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
};

/** 当前弹窗的请求内容；resolve 单独存在 ref 里，避免每次渲染重建 */
type ConfirmRequest = ConfirmOptions;

type ConfirmContextValue = {
  /** 弹确认框，返回用户是否点了「确定」 */
  confirmAsk: (opts: ConfirmOptions) => Promise<boolean>;
};

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

/**
 * 用受控弹窗替代 window.confirm。
 *
 * window.confirm 会阻塞整个页面、样式不可控、深色模式下与本应用风格割裂，
 * 也没法承载多行说明。这个 Provider 提供一个 Promise 式的确认接口：
 *
 *   if (await confirmAsk({ title: "确定要撤回吗？" })) { ... }
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  const resolverRef = useRef<((ok: boolean) => void) | null>(null);

  const confirmAsk = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setReq(opts);
    });
  }, []);

  const settle = useCallback((ok: boolean) => {
    resolverRef.current?.(ok);
    resolverRef.current = null;
    setReq(null);
  }, []);

  const value = useMemo(() => ({ confirmAsk }), [confirmAsk]);

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      <ConfirmDialog
        open={req !== null}
        title={req?.title ?? ""}
        description={req?.description}
        confirmText={req?.confirmText}
        cancelText={req?.cancelText}
        destructive={req?.destructive}
        onConfirm={() => settle(true)}
        onCancel={() => settle(false)}
      />
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmContextValue {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error("useConfirm 必须在 <ConfirmProvider> 内使用");
  }
  return ctx;
}
