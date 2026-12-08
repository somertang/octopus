import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 「章鱼小助手」非模态浮窗的位置与尺寸。
 *
 * 设计决定：
 *
 * 1. **位置/尺寸存 localStorage，不入库**。
 *    和主题、热点排序同类——这是「这台机器上我的窗口习惯」，属个人显示偏好；
 *    服务端只管业务数据（会话、消息）。
 *
 * 2. **存 left/top 而非 right/bottom**。
 *    拖动就是直接改 left/top，省去与视口尺寸互算。
 *
 * 3. **几何始终收在视口内**（x ∈ [0, vw-w]、y ∈ [0, vh-h]）。
 *    拖动时不做「允许露出一点」的容错，是因为浮窗里是输入区——
 *    半截露在屏幕外的浮窗既不好读也不好点；完全收在视口内也让
 *    「从大屏切到小屏」「浮窗整个消失」这类问题从根上不出现。
 *
 * 4. **拖动/缩放用 window 级 pointer 监听**。
 *    指针移出浮窗或移出窗口仍能继续拖动（pointer capture 在拖到窗口外时会失效），
 *    这是此前 `--agent-width` 拖拽把手踩过的坑，这里沿用同一套做法。
 */
const STORAGE_KEY = "ws.agentFloat";

/** 浮窗最小可用尺寸：再小就连输入区都放不下了 */
export const MIN_FLOAT_W = 340;
export const MIN_FLOAT_H = 400;

/**
 * 顶部页签栏高度（与 index.css `.app-shell` 的 `grid-template-rows: 42px` 一致）。
 *
 * 浮窗不允许压到这条栏上：页签切换和右上角的搜索/主题/设置是常驻导航，
 * 被浮窗永久盖住就点不到了。所以 42px 是浮窗的上边界，不是 0。
 */
export const TOP_RESERVED = 42;

export type FloatRect = { x: number; y: number; w: number; h: number };

/** 把宽度夹进 [MIN, 视口] —— 视口比最小尺寸还窄时以视口为准 */
function fitW(w: number, vw: number) {
  return Math.min(Math.max(w, Math.min(MIN_FLOAT_W, vw)), vw);
}
function fitH(h: number, vh: number) {
  return Math.min(Math.max(h, Math.min(MIN_FLOAT_H, vh)), vh);
}
/** 位置夹进 [TOP_RESERVED, 视口-尺寸]，尺寸大到放不下时退化为贴顶 */
function fitPos(v: number, size: number, vp: number) {
  const topLimit = Math.min(TOP_RESERVED, Math.max(vp - size, 0));
  return Math.min(Math.max(v, topLimit), Math.max(vp - size, topLimit));
}

function defaultRect(): FloatRect {
  if (typeof window === "undefined") return { x: 0, y: TOP_RESERVED, w: MIN_FLOAT_W, h: MIN_FLOAT_H };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = fitW(520, vw);
  // 高度上限扣除页签栏，浮窗永远不越过它
  const h = fitH(700, vh - TOP_RESERVED - 12);
  // 默认贴右下：距右 24px、距底 36px
  return { x: Math.round(vw - w - 24), y: Math.round(vh - h - 36), w, h };
}

/** 载入 / 视口变化时把矩形整体收进可用区域（页签栏以下、视口以内） */
function clampRect(r: FloatRect): FloatRect {
  if (typeof window === "undefined") return r;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = fitW(r.w, vw);
  const h = fitH(r.h, Math.max(vh - TOP_RESERVED, MIN_FLOAT_H));
  // 先用「页签栏以下」的空间夹位置，再夹高度，避免 y+h 溢出到屏外
  const y = Math.min(Math.max(r.y, TOP_RESERVED), Math.max(vh - h, TOP_RESERVED));
  return {
    x: Math.round(fitPos(r.x, w, vw)),
    y: Math.round(Math.min(y, Math.max(vh - h, TOP_RESERVED))),
    w: Math.round(w),
    h: Math.round(h),
  };
}

function readStored(): FloatRect | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const p: unknown = JSON.parse(raw);
    if (!p || typeof p !== "object") return null;
    const o = p as Record<string, unknown>;
    if (
      typeof o.x === "number" &&
      typeof o.y === "number" &&
      typeof o.w === "number" &&
      typeof o.h === "number" &&
      Number.isFinite(o.x) &&
      Number.isFinite(o.y) &&
      Number.isFinite(o.w) &&
      Number.isFinite(o.h)
    ) {
      return { x: o.x, y: o.y, w: o.w, h: o.h };
    }
  } catch {
    /* 隐私模式 / 数据损坏：忽略，回落到默认位置 */
  }
  return null;
}

export function useAgentFloat() {
  const [rect, setRect] = useState<FloatRect>(() => clampRect(readStored() ?? defaultRect()));
  const rectRef = useRef(rect);
  rectRef.current = rect;

  // 视口变化（窗口缩放、切换分辨率）后重新 clamp，避免浮窗跑到屏幕外
  useEffect(() => {
    const onResize = () => setRect((r) => clampRect(r));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const persist = useCallback((r: FloatRect) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(r));
    } catch {
      /* 忽略写入失败 */
    }
  }, []);

  /** 拖动标题栏移动浮窗 */
  const beginMove = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const base = rectRef.current;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "grabbing";
      /*
       * 用局部 latest 跟踪最后一帧，而不是在 pointerup 里读 rectRef：
       * setRect 触发的 re-render 是异步的，若用户在最后一帧 move 后立刻抬手，
       * rectRef 可能还停在上一帧，持久化出去的就是旧位置。
       */
      let latest = base;

      const onMove = (ev: PointerEvent) => {
        // 拖动只改位置，尺寸保持 base；位置夹进视口，浮窗不会移出去
        const x = fitPos(base.x + (ev.clientX - startX), base.w, vw);
        const y = fitPos(base.y + (ev.clientY - startY), base.h, vh);
        latest = { x: Math.round(x), y: Math.round(y), w: base.w, h: base.h };
        setRect(latest);
      };
      const onUp = () => {
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        persist(latest);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [persist],
  );

  /** 右下角握把缩放浮窗 */
  const beginResize = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const base = rectRef.current;
      // 右下角缩放：左上角固定，可用空间就是「视口 - 起点」
      const maxW = window.innerWidth - base.x;
      const maxH = window.innerHeight - base.y;
      document.body.style.userSelect = "none";
      let latest = base;

      const onMove = (ev: PointerEvent) => {
        const w = Math.min(fitW(base.w + (ev.clientX - startX), window.innerWidth), Math.max(maxW, 0));
        const h = Math.min(fitH(base.h + (ev.clientY - startY), window.innerHeight), Math.max(maxH, 0));
        latest = { x: base.x, y: base.y, w: Math.round(w), h: Math.round(h) };
        setRect(latest);
      };
      const onUp = () => {
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        persist(latest);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [persist],
  );

  return { rect, beginMove, beginResize };
}
