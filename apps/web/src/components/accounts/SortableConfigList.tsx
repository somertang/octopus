import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDown,
  ArrowUp,
  FileText,
  GripVertical,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { Badge, Button, Card } from "@/components/ui";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";

export type ConfigCardAction<T> = {
  item: T;
  onEdit: (item: T) => void;
  onDelete: (item: T) => void;
  onToggleActive: (item: T, next: boolean) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
};

function SortableItemWrapper({
  id,
  children,
}: {
  id: string;
  children: (dragHandleProps: Record<string, unknown>, isDragging: boolean) => ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleProps = { ...attributes, ...listeners };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(isDragging && "z-10 opacity-70")}
    >
      {children(handleProps, isDragging)}
    </div>
  );
}

export function SortableConfigList<T extends { id: string; active: boolean }>({
  items,
  onReorder,
  renderContent,
  onEdit,
  onDelete,
  onToggleActive,
  onDecompose,
  showActiveToggle = true,
  emptyMessage,
  emptyAction,
  onClearFilter,
}: {
  items: T[];
  onReorder: (nextItems: T[]) => void;
  renderContent: (item: T) => ReactNode;
  onEdit: (item: T) => void;
  onDelete: (item: T) => void;
  onToggleActive: (item: T, active: boolean) => void;
  /** 可选：为「参考素材」提供「拆解」动作（调 LLM 拆成选题候选） */
  onDecompose?: (item: T) => void;
  /** 素材这类不参与生成的配置没有「启用/停用」语义，可整组隐藏开关 */
  showActiveToggle?: boolean;
  emptyMessage?: string;
  /** 空态主操作，直接给出「新增」入口，不再依赖「点击右上角」这类位置描述 */
  emptyAction?: { label: string; onClick: () => void };
  /** 若当前处于筛选态导致列表为空，传入此项可显示「清除筛选」出口 */
  onClearFilter?: () => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = items.findIndex((i) => i.id === active.id);
    const newIndex = items.findIndex((i) => i.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    onReorder(arrayMove(items, oldIndex, newIndex));
  };

  const moveItem = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    onReorder(arrayMove(items, index, target));
  };

  if (items.length === 0) {
    return (
      <Card className="flex flex-col items-center gap-2 rounded-xl border-dashed px-4 py-10 text-center">
        <FileText className="h-5 w-5 text-muted-foreground/60" />
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          {emptyMessage || "暂无配置项。"}
        </p>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {onClearFilter ? (
            <Button size="sm" variant="outline" onClick={onClearFilter}>
              清除条件
            </Button>
          ) : null}
          {emptyAction ? (
            <Button size="sm" variant="primary" onClick={emptyAction.onClick}>
              <Plus className="h-3.5 w-3.5" />
              {emptyAction.label}
            </Button>
          ) : null}
        </div>
      </Card>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={items.map((i) => i.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="space-y-3">
          {items.map((item, index) => (
            <SortableItemWrapper key={item.id} id={item.id}>
              {(dragHandleProps, isDragging) => (
                <Card
                  className={cn(
                    "group relative flex flex-col justify-between gap-3 p-4 transition-all sm:flex-row sm:items-start",
                    !item.active && "border-border/60 bg-bg/40 opacity-75",
                    isDragging && "ring-2 ring-primary/40 shadow-md",
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    {/* 拖拽手柄 */}
                    <button
                      type="button"
                      {...dragHandleProps}
                      aria-label="拖拽重新排序"
                      className="mt-0.5 flex h-7 w-5 shrink-0 touch-none cursor-grab items-center justify-center rounded text-muted-foreground/80 transition-colors hover:bg-muted hover:text-fg active:cursor-grabbing"
                    >
                      <GripVertical className="h-4 w-4" />
                    </button>

                    {/* 正文内容区 */}
                    <div className="min-w-0 flex-1 space-y-2">
                      {renderContent(item)}
                    </div>
                  </div>

                  {/* 右侧动作区 */}
                  {/* pr 给右下角常驻的助手浮标让位，避免最右侧删除按钮被盖住 */}
                  <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/40 pt-2.5 sm:justify-end sm:border-t-0 sm:pr-10 sm:pt-0">
                    {/* 上下移微调按钮 */}
                    <div className="flex items-center gap-2">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-fg disabled:opacity-30"
                        disabled={index === 0}
                        onClick={() => moveItem(index, -1)}
                        title="上移一位"
                        aria-label="上移一位"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-fg disabled:opacity-30"
                        disabled={index === items.length - 1}
                        onClick={() => moveItem(index, 1)}
                        title="下移一位"
                        aria-label="下移一位"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                    </div>

                    {showActiveToggle ? (
                      <>
                        <Separator orientation="vertical" className="h-4 bg-border/60!" />

                        {/* 启用/停用：状态由开关与卡片置灰表达，不再重复文字标签 */}
                        <Switch
                          checked={item.active}
                          onCheckedChange={(next) => onToggleActive(item, next)}
                          aria-label={item.active ? "停用该配置" : "启用该配置"}
                          title={item.active ? "点击停用" : "点击启用"}
                        />

                        <Separator orientation="vertical" className="h-4 bg-border/60!" />
                      </>
                    ) : null}

                    {/* 编辑与删除 */}
                    <div className="flex items-center gap-2">
                      {onDecompose ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          onClick={() => onDecompose(item)}
                          title="拆解为选题候选"
                        >
                          <Sparkles className="h-3 w-3" />
                          拆解
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => onEdit(item)}
                      >
                        <Pencil className="h-3 w-3" />
                        编辑
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                        onClick={() => onDelete(item)}
                        title="删除该配置"
                        aria-label="删除该配置"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </Card>
              )}
            </SortableItemWrapper>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
