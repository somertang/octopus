import { useMemo, useState } from "react";
import {
  COPY_LIBRARY_GROUPS,
  DECORATION_GROUPS,
  DEFAULT_TOPIC_GROUPS,
  EMOJI_GROUPS,
  NOTE_TEMPLATES,
  NOTE_TEMPLATE_CATEGORIES,
  TITLE_INSPIRATION_GROUPS,
  TYPOGRAPHY_THEMES,
  type NoteTemplate,
} from "@ws/shared";
import {
  FileText,
  Hash,
  Palette,
  PawPrint,
  Search,
  Smile,
  Sparkles,
  Type,
  type LucideIcon,
} from "lucide-react";

export type EditorToolKey =
  | "template"
  | "theme"
  | "emoji"
  | "title"
  | "copy"
  | "topic"
  | "decoration";

export type EditorToolMeta = {
  key: EditorToolKey;
  label: string;
  /** 用 Lucide 图标组件，不再用 emoji：emoji 跨平台渲染不一致，也与全站图标体系冲突 */
  icon: LucideIcon;
};

export const EDITOR_TOOLS: EditorToolMeta[] = [
  { key: "template", label: "模版", icon: FileText },
  { key: "theme", label: "主题", icon: Palette },
  { key: "emoji", label: "表情", icon: Smile },
  { key: "title", label: "标题", icon: Type },
  { key: "copy", label: "文案", icon: Sparkles },
  { key: "topic", label: "话题", icon: Hash },
  { key: "decoration", label: "装饰", icon: PawPrint },
];

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="text-[11px] font-bold text-muted-foreground">{title}</div>
      {children}
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
  title,
  className = "",
}: {
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`rounded-lg border px-2 py-1 text-left text-xs leading-snug transition-colors ${
        active
          ? "border-primary bg-primary/10 text-fg"
          : "border-border bg-bg/60 text-muted-foreground hover:border-primary/50 hover:text-fg"
      } ${className}`}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* 模版                                                                */
/* ------------------------------------------------------------------ */

export function TemplatePanel({
  onApply,
}: {
  onApply: (tpl: NoteTemplate) => void;
}) {
  const [cat, setCat] = useState<string>(NOTE_TEMPLATE_CATEGORIES[0]!.id);
  const list = useMemo(
    () => NOTE_TEMPLATES.filter((t) => t.category === cat),
    [cat],
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {NOTE_TEMPLATE_CATEGORIES.map((c) => (
          <Chip key={c.id} active={cat === c.id} onClick={() => setCat(c.id)}>
            {c.label}
          </Chip>
        ))}
      </div>
      <Section title={`模板（${list.length}）`}>
        <div className="space-y-1.5">
          {list.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onApply(t)}
              className="w-full rounded-lg border border-border bg-bg/60 p-2 text-left transition-colors hover:border-primary/50"
            >
              <div className="truncate text-xs font-semibold text-fg">{t.title}</div>
              <div className="mt-0.5 line-clamp-2 text-[10px] leading-relaxed text-muted-foreground">
                {t.body.replace(/\n+/g, " ")}
              </div>
            </button>
          ))}
          {list.length === 0 ? (
            <div className="py-4 text-center text-[11px] text-muted-foreground">
              该分类暂无模板
            </div>
          ) : null}
        </div>
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 主题                                                                */
/* ------------------------------------------------------------------ */

export function ThemePanel({ onInsert }: { onInsert: (symbol: string) => void }) {
  const [themeId, setThemeId] = useState(TYPOGRAPHY_THEMES[0]!.id);
  const theme = TYPOGRAPHY_THEMES.find((t) => t.id === themeId)!;
  const slots: Array<[string, string]> = [
    ["小标题", theme.symbols.heading],
    ["有序列表", theme.symbols.ordered],
    ["无序列表", theme.symbols.unordered],
    ["任务列表", theme.symbols.task],
    ["分割线", theme.symbols.divider],
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {TYPOGRAPHY_THEMES.map((t) => (
          <Chip key={t.id} active={themeId === t.id} onClick={() => setThemeId(t.id)}>
            {t.label}
          </Chip>
        ))}
      </div>
      <Section title={`「${theme.label}」符号装配`}>
        <div className="space-y-1.5">
          {slots.map(([label, sym]) => (
            <button
              key={label}
              type="button"
              onClick={() => onInsert(sym)}
              className="flex w-full items-center justify-between rounded-lg border border-border bg-bg/60 px-2 py-1.5 text-left transition-colors hover:border-primary/50"
            >
              <span className="text-[11px] text-muted-foreground">{label}</span>
              <span className="text-sm text-fg">{sym}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() =>
              onInsert(
                `${theme.quote?.prefix ?? "「"}金句内容${theme.quote?.suffix ?? "」"}`,
              )
            }
            className="flex w-full items-center justify-between rounded-lg border border-border bg-bg/60 px-2 py-1.5 text-left transition-colors hover:border-primary/50"
          >
            <span className="text-[11px] text-muted-foreground">引用</span>
            <span className="text-sm text-fg">
              {theme.quote?.prefix ?? "「"}…{theme.quote?.suffix ?? "」"}
            </span>
          </button>
        </div>
      </Section>
      <div className="rounded-lg border border-border/60 bg-bg/40 p-2 text-[10px] leading-relaxed text-muted-foreground">
        点击符号即插入正文；主题只改变符号样式，不改动已有正文内容。
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 表情                                                                */
/* ------------------------------------------------------------------ */

export function EmojiPanel({
  onInsert,
  custom,
  onAddCustom,
}: {
  onInsert: (emoji: string) => void;
  custom: string[];
  onAddCustom: (emoji: string) => void;
}) {
  const [groupId, setGroupId] = useState(EMOJI_GROUPS[0]!.id);
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const base = EMOJI_GROUPS.map((g) => ({ ...g }));
    if (custom.length > 0) {
      base.push({ id: "custom", label: "自定义", emojis: custom });
    }
    return base;
  }, [custom]);
  const group = groups.find((g) => g.id === groupId) ?? groups[0]!;
  const emojis = useMemo(() => {
    const src = group.emojis;
    if (!q.trim()) return src;
    // 搜索：命中 emoji 本身或分组名
    return src.filter((e) => e.includes(q.trim()) || group.label.includes(q.trim()));
  }, [group, q]);

  return (
    <div className="space-y-2.5">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索表情"
          aria-label="搜索表情"
          className="w-full rounded-lg border border-border bg-bg/60 py-1.5 pl-7 pr-2 text-xs text-fg outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </div>
      <div className="flex flex-wrap gap-1">
        {groups.map((g) => (
          <Chip key={g.id} active={groupId === g.id} onClick={() => setGroupId(g.id)}>
            {g.label}
          </Chip>
        ))}
      </div>
      <div className="grid grid-cols-8 gap-1">
        {emojis.map((e, i) => (
          <button
            key={`${e}-${i}`}
            type="button"
            onClick={() => onInsert(e)}
            className="rounded-md py-1 text-base leading-none transition-colors hover:bg-primary/10"
            title="点击插入；右键收藏到自定义"
            onContextMenu={(ev) => {
              ev.preventDefault();
              onAddCustom(e);
            }}
          >
            {e}
          </button>
        ))}
      </div>
      {emojis.length === 0 ? (
        <div className="py-4 text-center text-[11px] text-muted-foreground">
          没有匹配的表情
        </div>
      ) : null}
      <div className="text-[10px] text-muted-foreground">
        右键表情可收藏到「自定义」分组。
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 标题灵感                                                            */
/* ------------------------------------------------------------------ */

export function TitlePanel({
  onApply,
}: {
  onApply: (text: string) => void;
}) {
  const [groupId, setGroupId] = useState(TITLE_INSPIRATION_GROUPS[0]!.id);
  const group = TITLE_INSPIRATION_GROUPS.find((g) => g.id === groupId)!;
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-1">
        {TITLE_INSPIRATION_GROUPS.map((g) => (
          <Chip key={g.id} active={groupId === g.id} onClick={() => setGroupId(g.id)}>
            {g.label}
          </Chip>
        ))}
      </div>
      <div className="space-y-1">
        {group.patterns.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onApply(p.text)}
            className="w-full rounded-lg border border-border bg-bg/60 px-2 py-1.5 text-left text-xs text-fg transition-colors hover:border-primary/50"
          >
            {p.text}
          </button>
        ))}
      </div>
      <div className="text-[10px] text-muted-foreground">
        点击插入标题；把「xx」替换成你的主题即可。
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 文案库                                                              */
/* ------------------------------------------------------------------ */

export function CopyPanel({
  onInsert,
}: {
  onInsert: (text: string) => void;
}) {
  const [groupId, setGroupId] = useState(COPY_LIBRARY_GROUPS[0]!.id);
  const group = COPY_LIBRARY_GROUPS.find((g) => g.id === groupId)!;
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-1">
        {COPY_LIBRARY_GROUPS.map((g) => (
          <Chip key={g.id} active={groupId === g.id} onClick={() => setGroupId(g.id)}>
            {g.label}
          </Chip>
        ))}
      </div>
      <div className="space-y-1">
        {group.items.map((t, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onInsert(t)}
            className="w-full rounded-lg border border-border bg-bg/60 px-2 py-1.5 text-left text-xs leading-relaxed text-fg transition-colors hover:border-primary/50"
          >
            {t}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 话题                                                                */
/* ------------------------------------------------------------------ */

export function TopicPanel({
  selected,
  onToggle,
  customGroups,
  onAddTopic,
}: {
  selected: string[];
  onToggle: (topic: string) => void;
  customGroups: Array<{ id: string; label: string; topics: string[] }>;
  onAddTopic: (topic: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const groups = [...DEFAULT_TOPIC_GROUPS, ...customGroups];
  return (
    <div className="space-y-3">
      <div className="flex gap-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="新增自定义话题"
          aria-label="新增自定义话题"
          className="min-w-0 flex-1 rounded-lg border border-border bg-bg/60 px-2 py-1.5 text-xs text-fg outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <button
          type="button"
          disabled={!draft.trim()}
          onClick={() => {
            onAddTopic(draft.trim().replace(/^#/, ""));
            setDraft("");
          }}
          className="shrink-0 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-40"
        >
          添加
        </button>
      </div>
      {groups.map((g) => (
        <Section key={g.id} title={g.label}>
          <div className="flex flex-wrap gap-1">
            {g.topics.map((t) => (
              <Chip
                key={t}
                active={selected.includes(t)}
                onClick={() => onToggle(t)}
              >
                #{t}
              </Chip>
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 装饰                                                                */
/* ------------------------------------------------------------------ */

export function DecorationPanel({
  onInsert,
}: {
  onInsert: (text: string) => void;
}) {
  return (
    <div className="space-y-3">
      {DECORATION_GROUPS.map((g) => (
        <Section key={g.id} title={g.label}>
          <div className="flex flex-wrap gap-1">
            {g.items.map((t) => (
              <Chip key={t} onClick={() => onInsert(t)}>
                {t}
              </Chip>
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
}
