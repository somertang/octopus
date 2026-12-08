import { ShieldQuestion } from "lucide-react";
import { Button } from "@/components/ui";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";

export function Confirmation({
  title,
  fields,
  costLabel = "约 ¥0 · 失败不计费",
  consequence = "只存为待确认稿：不推进阶段、不发布",
  onApprove,
  onReject,
  busy,
  approveText = "批准存稿",
}: {
  title: string;
  /** 结构化字段摘要，替代原来 JSON.stringify 截断的 800 字符 */
  fields?: Array<{ key: string; value: string }>;
  costLabel?: string;
  consequence?: string;
  onApprove: () => void;
  onReject: () => void;
  busy?: boolean;
  /** 确认按钮文案：不同产物语义不同（存稿 / 创建） */
  approveText?: string;
}) {
  return (
    <Item variant="outline" size="sm" className="border-attention/40 bg-attention-subtle">
      <ItemMedia variant="icon" className="text-attention-strong">
        <ShieldQuestion />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="text-attention-strong">{title}</ItemTitle>
        <ItemDescription className="text-fg/80">
          {fields && fields.length > 0 ? (
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              {fields.map((f) => (
                <div key={f.key} className="contents">
                  <dt className="text-muted-foreground">{f.key}</dt>
                  <dd className="min-w-0 break-words text-fg/90">{f.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
            <span className="rounded bg-card px-1.5 py-0.5">{costLabel}</span>
            <span className="rounded bg-card px-1.5 py-0.5">{consequence}</span>
          </div>
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button size="sm" variant="outline" onClick={onReject} disabled={busy}>
          拒绝
        </Button>
        <Button size="sm" variant="primary" onClick={onApprove} disabled={busy}>
          {approveText}
        </Button>
      </ItemActions>
    </Item>
  );
}
