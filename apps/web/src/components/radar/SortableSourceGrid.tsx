import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export type SortableSourceDragProps = {
  /** 仅绑定在 Header 左侧拖拽手柄上的 ref / 事件 / 无障碍属性 */
  handleProps: Record<string, unknown>;
  isDragging: boolean;
  isAnyDragging: boolean;
  /** 拖拽句柄图标，方便卡片内部按一致样式渲染 */
  HandleIcon: typeof GripVertical;
};

/**
 * 可整体拖拽排序的数据源卡片外壳（网格级）。
 *
 * 交互与防误触设计：
 * - 只有 Header 左侧拖拽手柄绑定 listeners 与 touch-none；
 * - 卡片主体与内部条目按钮、外链、刷新/展开按钮完全保持原生点击与滚动，互不干扰；
 * - 拖拽中原位保留虚线高亮占位框（Placeholder），防止列表突然塌陷。
 */
export function SortableSourceCard({
  id,
  disabled,
  children,
}: {
  id: string;
  disabled?: boolean;
  children: (drag: SortableSourceDragProps) => ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
    active,
  } = useSortable({ id, disabled });

  const isAnyDragging = Boolean(active);

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: transition ?? "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      data-source-card={id}
      data-dragging={isDragging ? "true" : "false"}
      className={cn(
        "relative w-full min-w-0 rounded-2xl transition-[box-shadow,opacity,transform] duration-150",
        isDragging && "z-20",
      )}
    >
      {isDragging ? (
        /* 原位拖拽占位框：清晰提示放置插槽位置，同时避免卡片内容抖动 */
        <div
          aria-hidden
          className="relative w-full rounded-2xl border-2 border-dashed border-primary/55 bg-primary-subtle/35 shadow-inner"
        >
          <div className="pointer-events-none opacity-0 select-none" inert>
            {children({
              handleProps: {},
              isDragging: true,
              isAnyDragging,
              HandleIcon: GripVertical,
            })}
          </div>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-card/90 px-3 py-1 text-xs font-medium text-primary shadow-xs">
              <GripVertical className="h-3.5 w-3.5" />
              松手放置到此处 · {id}
            </span>
          </div>
        </div>
      ) : (
        children({
          handleProps: disabled ? {} : { ...attributes, ...listeners },
          isDragging: false,
          isAnyDragging,
          HandleIcon: GripVertical,
        })
      )}
    </div>
  );
}

/**
 * 热点广场数据源卡片网格的可拖拽排序容器。
 *
 * 传感器策略：
 * - PointerSensor (distance: 5)：避免桌面端轻点误触发拖拽；
 * - TouchSensor (delay: 140, tolerance: 6)：适配移动端长按手柄起拖，不干扰页面纵向滑动；
 * - KeyboardSensor：支持空格/回车拾起，方向键调整数据源位置。
 */
export function SortableSourceGrid({
  sourceNames,
  disabled,
  className,
  onReorder,
  renderOverlay,
  children,
}: {
  sourceNames: string[];
  disabled?: boolean;
  className?: string;
  onReorder: (nextOrder: string[]) => void;
  /** 拖拽过程中随指针移动的紧凑浮起卡片预览 */
  renderOverlay: (sourceName: string) => ReactNode;
  children: ReactNode;
}) {
  const [activeName, setActiveName] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 140, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const items = useMemo(() => sourceNames, [sourceNames]);

  const onDragStart = (e: DragStartEvent) => {
    setActiveName(String(e.active.id));
  };

  const onDragEnd = (e: DragEndEvent) => {
    setActiveName(null);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = items.indexOf(String(active.id));
    const to = items.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(items, from, to));
  };

  const onDragCancel = () => setActiveName(null);

  if (disabled) {
    return <div className={className}>{children}</div>;
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <SortableContext items={items} strategy={rectSortingStrategy}>
        <div className={className}>{children}</div>
      </SortableContext>

      <DragOverlay
        dropAnimation={{
          duration: 180,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        {activeName ? (
          <div className="pointer-events-none w-[min(380px,90vw)] scale-[1.02] cursor-grabbing rounded-2xl border border-primary/50 bg-card shadow-2xl ring-4 ring-primary/15">
            {renderOverlay(activeName)}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
