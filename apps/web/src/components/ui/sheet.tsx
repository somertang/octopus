"use client"

import { X } from "lucide-react"
import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { cn } from "@/lib/cn"

import { Button } from "@/components/ui/button"

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/10 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
        className
      )}
      {...props}
    />
  )
}

/** 侧边抽屉可拖拽调宽的边界与默认值 */
const SHEET_MIN_WIDTH = 320
const SHEET_MAX_WIDTH = 1280
/** 窄屏下保持各抽屉自己的全宽布局，不接管宽度 */
const SHEET_RESIZE_QUERY = "(min-width: 640px)"

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  overlayClassName,
  resizable = true,
  minWidth = SHEET_MIN_WIDTH,
  maxWidth = SHEET_MAX_WIDTH,
  resizeKey,
  style,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  /** 可选：覆盖遮罩样式。默认沿用全局 bg-black/10，仅在需要更强模态层次的抽屉上传入。 */
  overlayClassName?: string
  /** 左右侧边抽屉是否可拖拽调宽（上下抽屉不适用，始终忽略） */
  resizable?: boolean
  minWidth?: number
  maxWidth?: number
  /** 宽度记忆分组键，默认按 side 共享：同类侧边抽屉拖一次即可保持一致 */
  resizeKey?: string
}) {
  const isVerticalSide = side === "left" || side === "right"
  const resizeEnabled = resizable && isVerticalSide
  const storageKey = `octopus.sheet.width.${resizeKey ?? side}`

  const [width, setWidth] = React.useState<number | null>(null)
  const [dragging, setDragging] = React.useState(false)
  const [isWideViewport, setIsWideViewport] = React.useState(true)
  const [measured, setMeasured] = React.useState<number | null>(null)

  const dragRef = React.useRef<{
    pointerId: number
    startX: number
    startW: number
    moved: boolean
  } | null>(null)
  const widthRef = React.useRef<number | null>(null)
  const handleRef = React.useRef<HTMLDivElement | null>(null)

  const clampWidth = React.useCallback(
    (next: number) => {
      const viewport = typeof window === "undefined" ? 1440 : window.innerWidth
      const upper = Math.max(minWidth, Math.min(maxWidth, Math.floor(viewport * 0.92)))
      return Math.min(Math.max(Math.round(next), minWidth), upper)
    },
    [minWidth, maxWidth],
  )

  // 恢复上次拖拽的宽度；没有记录时保持调用方 className 决定的原始宽度
  React.useEffect(() => {
    if (!resizeEnabled) return
    try {
      const saved = Number(window.localStorage.getItem(storageKey))
      if (Number.isFinite(saved) && saved > 0) {
        const next = clampWidth(saved)
        widthRef.current = next
        setWidth(next)
      }
    } catch {
      /* localStorage 不可用时静默降级为不可记忆 */
    }
  }, [resizeEnabled, storageKey, clampWidth])

  React.useEffect(() => {
    if (typeof window === "undefined") return
    const mq = window.matchMedia(SHEET_RESIZE_QUERY)
    const apply = () => setIsWideViewport(mq.matches)
    apply()
    mq.addEventListener("change", apply)
    return () => mq.removeEventListener("change", apply)
  }, [])

  // 只读测量真实宽度：供 aria 展示使用，不改变布局。
  // 注意：抽屉关闭时 SheetContent 已挂载但 Popup 里的手柄还没渲染，
  // 所以首次测量必须放在手柄的 callback ref 里，不能只依赖 effect。
  React.useEffect(() => {
    if (!resizeEnabled || !isWideViewport) return
    const el = handleRef.current?.parentElement
    if (!el) return
    const measure = () => setMeasured(Math.round(el.getBoundingClientRect().width))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [resizeEnabled, isWideViewport, width])

  const attachHandle = React.useCallback(
    (node: HTMLDivElement | null) => {
      handleRef.current = node
      if (!node) return
      const parent = node.parentElement
      if (!parent) return

      // 抽屉常驻挂载、只是反复开关，所以每次打开都要重新读一次同组宽度，
      // 否则「在详情里拖过、再开手动新建」会退回各自默认宽度。
      try {
        const saved = Number(window.localStorage.getItem(storageKey))
        if (Number.isFinite(saved) && saved > 0) {
          const next = clampWidth(saved)
          widthRef.current = next
          setWidth(next)
        }
      } catch {
        /* localStorage 不可用时保持默认宽度 */
      }

      // 延后一拍，避开进场位移动画对宽度的影响
      window.setTimeout(() => {
        if (!node.isConnected) return
        setMeasured(Math.round(parent.getBoundingClientRect().width))
      }, 0)
    },
    [storageKey, clampWidth],
  )

  /** 拖拽与键盘都以 DOM 真实宽度为起点，避免依赖尚未测量的 state */
  const liveWidth = () => {
    const el = handleRef.current?.parentElement
    if (el) return el.getBoundingClientRect().width
    return width ?? measured ?? 480
  }

  const currentWidth = width ?? measured ?? 480

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const el = handleRef.current?.parentElement
    if (!el) return
    event.preventDefault()
    const startW = el.getBoundingClientRect().width
    // 先只记录起点：单击手柄不应把宽度锁死成当前值
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startW, moved: false }
    widthRef.current = Math.round(startW)
    setDragging(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
      // preventDefault 会拦住默认聚焦，这里手动补上，鼠标点完也能继续用方向键微调
      event.currentTarget.focus({ preventScroll: true })
    } catch {
      /* 某些合成事件不支持捕获，退化为普通事件流 */
    }
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    // 3px 死区，避免手抖或误触改变宽度
    if (!drag.moved) {
      if (Math.abs(dx) < 3) return
      drag.moved = true
    }
    // 右手抽屉向左拖变大，左手抽屉向右拖变大
    const direction = side === "right" ? -1 : 1
    const next = clampWidth(drag.startW + dx * direction)
    widthRef.current = next
    setWidth(next)
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    setDragging(false)
    try {
      event.currentTarget.releasePointerCapture(drag.pointerId)
    } catch {
      /* 已释放或未捕获 */
    }
    if (drag.moved && widthRef.current != null) {
      try {
        window.localStorage.setItem(storageKey, String(widthRef.current))
      } catch {
        /* 忽略写入失败 */
      }
    }
  }

  const onHandleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16
    const direction = side === "right" ? -1 : 1
    const base = liveWidth()
    let next: number | null = null
    if (event.key === "ArrowLeft") next = base - step * direction
    else if (event.key === "ArrowRight") next = base + step * direction
    else if (event.key === "Home") next = minWidth
    else if (event.key === "End") next = clampWidth(Number.POSITIVE_INFINITY)
    if (next == null) return
    event.preventDefault()
    const clamped = clampWidth(next)
    widthRef.current = clamped
    setWidth(clamped)
    setMeasured(clamped)
    try {
      window.localStorage.setItem(storageKey, String(clamped))
    } catch {
      /* 忽略写入失败 */
    }
  }

  const resizeStyle: React.CSSProperties | undefined =
    resizeEnabled && isWideViewport && width != null
      ? {
          width: `${width}px`,
          // 覆盖基类 data-[side=*]:sm:max-w-sm，否则宽度会被 384px 截断
          maxWidth: `min(${maxWidth}px, 92vw)`,
          ...(dragging ? { transition: "none" } : null),
        }
      : dragging
        ? { transition: "none" }
        : undefined

  const ariaMax =
    typeof window === "undefined"
      ? maxWidth
      : Math.max(minWidth, Math.min(maxWidth, Math.floor(window.innerWidth * 0.92)))

  return (
    <SheetPortal>
      <SheetOverlay className={overlayClassName} />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-side={side}
        data-resizing={dragging ? "true" : undefined}
        style={{ ...resizeStyle, ...style }}
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg transition duration-200 ease-in-out data-ending-style:opacity-0 data-starting-style:opacity-0 data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=bottom]:data-ending-style:translate-y-[2.5rem] data-[side=bottom]:data-starting-style:translate-y-[2.5rem] data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=left]:data-ending-style:translate-x-[-2.5rem] data-[side=left]:data-starting-style:translate-x-[-2.5rem] data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=right]:data-ending-style:translate-x-[2.5rem] data-[side=right]:data-starting-style:translate-x-[2.5rem] data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=top]:data-ending-style:translate-y-[-2.5rem] data-[side=top]:data-starting-style:translate-y-[-2.5rem] data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
          dragging && "select-none",
          className
        )}
        {...props}
      >
        {children}
        {resizeEnabled && (
          <div
            ref={attachHandle}
            role="separator"
            aria-orientation="vertical"
            aria-label="拖拽调整面板宽度"
            aria-valuenow={Math.round(currentWidth)}
            aria-valuemin={minWidth}
            aria-valuemax={ariaMax}
            aria-valuetext={`${Math.round(currentWidth)} 像素`}
            tabIndex={0}
            onPointerDown={beginDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={onHandleKeyDown}
            className={cn(
              "group/handle absolute inset-y-0 z-20 hidden w-2 cursor-col-resize touch-none select-none sm:block",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
              side === "right" ? "left-0" : "right-0",
            )}
          >
            {/* 可见的拖拽 bar：贴边细线 + 居中胶囊手柄；默认就看得见，hover/拖拽时变主色 */}
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-y-0 w-px transition-colors",
                side === "right" ? "left-0" : "right-0",
                dragging ? "bg-primary" : "bg-border group-hover/handle:bg-primary/50",
              )}
            />
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute top-1/2 h-10 w-1.5 -translate-y-1/2 rounded-full shadow-sm transition-colors",
                side === "right" ? "left-0.5" : "right-0.5",
                dragging
                  ? "bg-primary"
                  : "bg-muted-foreground/45 group-hover/handle:bg-primary",
              )}
            />
          </div>
        )}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-3 right-3"
                size="icon-sm"
              />
            }
          >
            <X />
            <span className="sr-only">关闭</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-0.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "cn-font-heading text-base font-medium text-foreground",
        className
      )}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
