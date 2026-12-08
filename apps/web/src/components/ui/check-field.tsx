import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";

/**
 * 「勾选框 + 文字」的一体控件。
 *
 * 项目里有多处这种形态（仅看已过门槛、显示门槛以下条目、
 * 显示历史模板、首行缩进 2 字）。原生 <input type="checkbox"> 的
 * 外观在各平台不一致，深色模式下也不跟主题走。
 *
 * 这里换成 shadcn Checkbox（Base UI 底座），但保留原生表单语义：
 *   - Checkbox.Root 渲染成 button，需要用 <label> 关联才能点文字切换，
 *     所以这里用 onClick 显式转发，避免 label 点击失效；
 *   - 保留 aria-label，屏幕阅读器读到的仍是完整文案。
 */
export function CheckField({
  checked,
  onCheckedChange,
  label,
  className,
  labelClassName,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: React.ReactNode;
  className?: string;
  labelClassName?: string;
}) {
  return (
    <label
      className={cn("flex cursor-pointer items-center gap-1.5", labelClassName)}
      onClick={(e) => {
        // label 点击会尝试聚焦并转发给内部控件；这里直接切换，
        // 避免与 Checkbox 自身的 click 重复触发。
        e.preventDefault();
        onCheckedChange(!checked);
      }}
    >
      <Checkbox
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next)}
        aria-label={typeof label === "string" ? label : undefined}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      />
      <span>{label}</span>
    </label>
  );
}
