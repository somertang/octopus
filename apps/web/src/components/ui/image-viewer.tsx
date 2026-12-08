"use client";

import { useCallback, useEffect, useRef } from "react";
import Viewer from "viewerjs";
import "viewerjs/dist/viewer.css";

type ViewerOptions = NonNullable<ConstructorParameters<typeof Viewer>[1]>;

/** z-index 与项目体系对齐：盖住 z-50 的 Dialog，但不压 Toast */
const BASE_OPTIONS: ViewerOptions = {
  navbar: false,
  title: false,
  zIndex: 60,
  transition: true,
  // Esc 由下面的模块级监听接管，避免与 Dialog 的 Esc 冲突
  keyboard: false,
  movable: true,
  zoomable: true,
  scalable: true,
  rotatable: true,
  backdrop: true,
  toolbar: {
    zoomIn: 1,
    zoomOut: 1,
    oneToOne: 1,
    reset: 1,
    rotateLeft: 1,
    rotateRight: 1,
    flipHorizontal: 0,
    flipVertical: 0,
    prev: 1,
    next: 1,
  },
};

/** 当前挂载的所有预览实例 */
const viewers = new Set<Viewer>();
/** 当前可见的预览实例 */
const openViewers = new Set<Viewer>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setViewerOpen(viewer: Viewer, open: boolean) {
  const changed = open ? !openViewers.has(viewer) : openViewers.has(viewer);
  if (!changed) return;
  if (open) openViewers.add(viewer);
  else openViewers.delete(viewer);
  emit();
}

/** Dialog 用它判断「此刻是否正有图片预览打开」，从而忽略 Esc/外部点击导致的关闭 */
export function subscribePreviewOpen(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isPreviewOpen() {
  return openViewers.size > 0;
}

/**
 * 模块级 Esc 接管。必须在模块求值时注册，而不是组件 effect 里：
 * Base UI 的 Dialog 挂载时就把 keydown 挂到 document/window，组件 effect 注册更晚，
 * 同阶段按注册顺序执行会先被 Dialog 处理掉。模块求值早于任何组件挂载，能抢在前面。
 */
function handleEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" && e.key !== "Esc") return;
  // 用 DOM 判断可见性，不依赖实例内部属性名；再遍历实例关闭可见的那个
  if (!document.querySelector(".viewer-container:not(.viewer-hide)")) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  for (const viewer of viewers) viewer.hide();
}

/** 供 Dialog 判断：此刻是否正有图片预览可见（实时 DOM 查询，不依赖实例状态同步） */
export function isPreviewVisible() {
  return Boolean(document.querySelector(".viewer-container:not(.viewer-hide)"));
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", handleEscape, true);
}

/**
 * 给容器内所有 <img> 绑定 Viewer.js 预览。
 *
 * - 容器内任意图片点击即打开全屏预览（滚轮/双指缩放、拖拽、旋转、左右切换）
 * - 预览层挂在 document.body 上、position: fixed，不参与容器布局
 * - 三重保障，缺一都会漏掉某种时序：
 *   1. callback ref —— 容器在数据加载后才挂载
 *   2. active effect —— 节点不变但 Tab 分支切换
 *   3. MutationObserver —— 容器先挂载、图片后渲染（Viewer 构造时收集不到图片）
 */
export function useImageViewer(options?: ViewerOptions, active = true) {
  const viewerRef = useRef<Viewer | null>(null);
  const elRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<MutationObserver | null>(null);
  const visibilityObserverRef = useRef<MutationObserver | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const destroy = useCallback(() => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    visibilityObserverRef.current?.disconnect();
    visibilityObserverRef.current = null;
    if (viewerRef.current) {
      viewers.delete(viewerRef.current);
      openViewers.delete(viewerRef.current);
      viewerRef.current.destroy();
      viewerRef.current = null;
      emit();
    }
  }, []);

  const create = useCallback(() => {
    const el = elRef.current;
    destroy();
    if (!el) return;
    try {
      const viewer = new Viewer(el, { ...BASE_OPTIONS, ...optionsRef.current });
      viewerRef.current = viewer;
      viewers.add(viewer);

      // 图片是异步渲染的：容器先出现，img 后到。Viewer 只在构造时收集图片，
      // 之后新增的 img 需要 update() 才会被纳入预览与左右切换。
      const observer = new MutationObserver(() => viewer.update());
      observer.observe(el, { childList: true, subtree: true, attributeFilter: ["src"] });
      observerRef.current = observer;

      // 监听预览容器的 viewer-hide class，同步「是否有预览可见」的全局状态。
      // 注意：viewerjs 把容器挂在实例的 .viewer 上（不是 .container），
      // 类型声明里也没暴露，故用断言。
      const viewerEl = (viewer as unknown as { viewer?: HTMLElement }).viewer;
      if (viewerEl) {
        const sync = () => setViewerOpen(viewer, !viewerEl.classList.contains("viewer-hide"));
        const visibilityObserver = new MutationObserver(sync);
        visibilityObserver.observe(viewerEl, {
          attributes: true,
          attributeFilter: ["class"],
        });
        visibilityObserverRef.current = visibilityObserver;
        sync();
      }
    } catch (err) {
      console.error("[image-viewer] Viewer 初始化失败", err);
    }
  }, [destroy]);

  const containerRef = useCallback(
    (el: HTMLDivElement | null) => {
      elRef.current = el;
      if (el && active) create();
      else destroy();
    },
    [active, create, destroy],
  );

  // active 切换但节点未重建时，补一次创建/销毁
  useEffect(() => {
    if (active) create();
    else destroy();
  }, [active, create, destroy]);

  useEffect(() => () => destroy(), [destroy]);

  return {
    containerRef,
    /** 图片列表增删后调用，刷新 viewer 内部索引（MutationObserver 已自动处理，通常无需手动调） */
    refresh: () => viewerRef.current?.update(),
    /** 编程式打开第 index 张（顺序与容器内 img 的 DOM 顺序一致） */
    open: (index: number) => viewerRef.current?.view(index),
  };
}
