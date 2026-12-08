import { useEffect, useRef } from "react";

/**
 * 浮层内弹出的 Dialog / AlertDialog 会通过 Portal 渲染到 body，
 * 因此它们必然不在浮层容器的 DOM 子树里。若仅用 `container.contains(target)`
 * 判断「点击外部」，点击弹窗内容会被误判为外部点击，容器 `setState(false)`
 * 会卸载整棵子树（弹窗随之消失），表现为「点弹窗任意位置都关闭」。
 *
 * 这个选择器把弹窗内容排除在「外部点击」之外。普通 Dialog 与确认弹窗都覆盖。
 */
export const MODAL_CONTENT_SELECTOR =
  '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [role="dialog"], [role="alertdialog"]';

/** 判断事件目标是否位于弹窗内容内（Portal 渲染的 Dialog / AlertDialog）。 */
export function isInsideModalContent(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(MODAL_CONTENT_SELECTOR));
}

type DismissOutsideOptions = {
  /** 判定为外部点击时调用，通常是 `setOpen(false)` */
  onDismiss: () => void;
  /** 是否启用监听，通常传浮层的 `open` */
  enabled: boolean;
  /**
   * 临时挂起外部点击判定。典型场景：浮层内的弹窗打开期间，
   * 任何点击都不应关闭浮层，否则会连带卸载弹窗。
   */
  suspended?: boolean;
  /** 命中该选择器的点击不视为外部点击，默认排除弹窗内容 */
  ignoreSelector?: string;
  /** 是否额外响应 Esc 关闭，默认 false */
  closeOnEscape?: boolean;
};

/**
 * 浮层的「点击外部关闭」统一实现。
 *
 * 用法：
 * ```tsx
 * const boxRef = useRef<HTMLDivElement>(null);
 * useDismissOutside(boxRef, { enabled: open, onDismiss: () => setOpen(false) });
 * ```
 *
 * 与直接写 `document.addEventListener("mousedown")` 相比，它额外保证：
 * 1. 弹窗（Portal 到 body）内的点击不会被误判为外部点击；
 * 2. `suspended` 为真时完全暂停外部点击判定，给浮层内弹窗留出安全区；
 * 3. 回调走 ref，避免调用方每次渲染产生新函数导致监听重绑。
 */
export function useDismissOutside(
  ref: { readonly current: HTMLElement | null },
  {
    onDismiss,
    enabled,
    suspended = false,
    ignoreSelector = MODAL_CONTENT_SELECTOR,
    closeOnEscape = false,
  }: DismissOutsideOptions,
) {
  const onDismissRef = useRef(onDismiss);

  // 保持回调最新，但不作为 effect 依赖，避免父级重渲染时反复解绑/绑定。
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!enabled) return;

    const onDocClick = (e: MouseEvent) => {
      if (suspended) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(ignoreSelector)) return;
      if (!ref.current || !target || !ref.current.contains(target)) {
        onDismissRef.current();
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismissRef.current();
    };

    document.addEventListener("mousedown", onDocClick);
    if (closeOnEscape) document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("mousedown", onDocClick);
      if (closeOnEscape) document.removeEventListener("keydown", onKey);
    };
  }, [ref, enabled, suspended, ignoreSelector, closeOnEscape]);
}
