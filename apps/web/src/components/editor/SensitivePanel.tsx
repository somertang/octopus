import {
  SENSITIVE_CATEGORIES,
  SENSITIVE_CATEGORY_LABELS,
  segmentSensitive,
  XHS_SENSITIVE_WORDS,
  type SensitiveCategory,
} from "@ws/shared";

/**
 * 敏感词检测面板（对标 Reditor 的「违规检测」）。
 *
 * 交互要点：
 * - 4 个行业分类可勾选，勾选结果即时影响检测
 * - 命中词以粉底标红（与 Reditor 一致的 #f1b2b5）
 * - 右上角显示「命中 N 处」，悬停说明给出命中字符数 / 总字数（换掉原先易误解的 0/0）
 */
export function SensitivePanel({
  title,
  body,
  categories,
  onToggleCategory,
}: {
  title: string;
  body: string;
  categories: SensitiveCategory[];
  onToggleCategory: (cat: SensitiveCategory) => void;
}) {
  const titleSegs = segmentSensitive(title, categories, XHS_SENSITIVE_WORDS);
  const bodySegs = segmentSensitive(body, categories, XHS_SENSITIVE_WORDS);

  const titleHits = titleSegs.filter((s) => s.hit).length;
  const bodyHits = bodySegs.filter((s) => s.hit).length;
  const titleHitChars = titleSegs
    .filter((s) => s.hit)
    .reduce((n, s) => n + s.text.length, 0);
  const bodyHitChars = bodySegs
    .filter((s) => s.hit)
    .reduce((n, s) => n + s.text.length, 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {SENSITIVE_CATEGORIES.map((c) => {
          const on = categories.includes(c);
          return (
            <button
              key={c}
              type="button"
              onClick={() => onToggleCategory(c)}
              className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
                on
                  ? "border-primary bg-primary/10 font-semibold text-fg"
                  : "border-border bg-bg/60 text-muted-foreground hover:text-fg"
              }`}
            >
              {on ? "✓ " : ""}
              {SENSITIVE_CATEGORY_LABELS[c]}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-lg border border-border bg-bg/60 p-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-fg">标题检测</span>
            <span
              className="text-[11px] tabular-nums text-muted-foreground"
              title={`命中 ${titleHitChars} 个字符 / 标题共 ${title.length} 字`}
            >
              {titleHits > 0 ? `敏感词 ${titleHits} 处` : "未命中"}
            </span>
          </div>
          <div className="min-h-16 whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
            {titleSegs.length === 0 ? (
              <span className="text-muted-foreground/60">（未填写标题）</span>
            ) : (
              titleSegs.map((s, i) =>
                s.hit ? (
                  <mark
                    key={i}
                    className="rounded-[3px] px-0.5 text-fg"
                    style={{ backgroundColor: "#f1b2b5" }}
                    title={`敏感词「${s.word}」· ${SENSITIVE_CATEGORY_LABELS[s.category ?? "general"]}`}
                  >
                    {s.text}
                  </mark>
                ) : (
                  <span key={i}>{s.text}</span>
                ),
              )
            )}
          </div>
          {titleHits > 0 ? (
            <div className="mt-1.5 text-[10px] text-danger">
              标题命中 {titleHits} 处敏感词，建议改写后再发布
            </div>
          ) : null}
        </div>

        <div className="rounded-lg border border-border bg-bg/60 p-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-fg">正文检测</span>
            <span
              className="text-[11px] tabular-nums text-muted-foreground"
              title={`命中 ${bodyHitChars} 个字符 / 正文共 ${body.length} 字`}
            >
              {bodyHits > 0 ? `敏感词 ${bodyHits} 处` : "未命中"}
            </span>
          </div>
          <div className="min-h-16 whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
            {bodySegs.length === 0 ? (
              <span className="text-muted-foreground/60">（未填写正文）</span>
            ) : (
              bodySegs.map((s, i) =>
                s.hit ? (
                  <mark
                    key={i}
                    className="rounded-[3px] px-0.5 text-fg"
                    style={{ backgroundColor: "#f1b2b5" }}
                    title={`敏感词「${s.word}」· ${SENSITIVE_CATEGORY_LABELS[s.category ?? "general"]}`}
                  >
                    {s.text}
                  </mark>
                ) : (
                  <span key={i}>{s.text}</span>
                ),
              )
            )}
          </div>
          {bodyHits > 0 ? (
            <div className="mt-1.5 text-[10px] text-danger">
              正文命中 {bodyHits} 处敏感词，建议改写后再发布
            </div>
          ) : null}
        </div>
      </div>

      <div className="text-[10px] leading-relaxed text-muted-foreground">
        命中词以粉底标红；右上角显示命中处数，鼠标悬停可看命中字符数与总字数。
        词库为本地自建，检测不联网、不上传正文，仅作发布前自检提醒，不构成法律意见。
      </div>
    </div>
  );
}
