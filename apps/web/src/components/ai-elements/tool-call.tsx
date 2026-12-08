import { memo } from "react";
import {
  Check,
  CircleAlert,
  ExternalLink,
  LoaderCircle,
  Search,
  ShieldQuestion,
  X,
} from "lucide-react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { cn } from "@/lib/cn";

/**
 * 工具调用在消息流里的形态。
 *
 * 跟 AI SDK 的 part.state 对齐：
 *   input-available / input-streaming  -> 正在准备入参
 *   approval-requested                 -> 等人确认
 *   output-available                   -> 已完成
 *   output-error / output-denied       -> 失败 / 被拒
 */
export type ToolPartState =
  | "input-streaming"
  | "input-available"
  | "approval-requested"
  | "approval-responded"
  | "output-available"
  | "output-error"
  | "output-denied";

export type ToolPartLike = {
  type: string;
  toolCallId?: string;
  state?: ToolPartState;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  approval?: { id?: string; approved?: boolean };
};

const TOOL_LABELS: Record<string, string> = {
  propose_brief: "提交立项",
  propose_fact_pack: "提交素材",
  propose_storyboard: "提交分镜",
  propose_draft: "提交成稿",
  save_image_prompt: "保存生图提示词",
  get_radar_context: "读取立项与热点上下文",
  web_search: "联网搜索",
  web_fetch: "读取网页正文",
  search_wechat_articles: "检索公众号文章库",
  read_wechat_article: "读取公众号文章",
  draft_note: "记备忘",
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

/** 从 tool-<name> 里取出工具名。 */
export function toolNameOf(type: string): string {
  return type.startsWith("tool-") ? type.slice(5) : type;
}

type Hit = { title?: string; url?: string; content?: string; snippet?: string };

/**
 * 从工具返回结果里尽量抽出「可点击的检索结果」。
 *
 * web_search / search_wechat_articles 的 output 里带 results 数组，
 * 展示成链接列表，用户可以直接点开核对原文——这是迁移到 AI Elements
 * 之后最实际的一个收益：检索过程从「看不见」变成「可核查」。
 */
function extractHits(output: unknown): Hit[] {
  if (!output || typeof output !== "object") return [];
  const o = output as Record<string, unknown>;
  const raw = o.results ?? o.hits ?? o.items ?? o.articles;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x) => ({
      title: typeof x.title === "string" ? x.title : undefined,
      url: typeof x.url === "string" ? x.url : undefined,
      content:
        typeof x.content === "string"
          ? x.content
          : typeof x.snippet === "string"
            ? x.snippet
            : undefined,
    }))
    .filter((h) => h.title || h.url);
}

function InputPreview({ input }: { input: unknown }) {
  if (!input || typeof input !== "object") {
    return <div className="text-xs text-muted-foreground">（无入参）</div>;
  }
  const o = input as Record<string, unknown>;
  const rows = Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => ({
      key: k,
      value: typeof v === "string" ? v : JSON.stringify(v),
    }));

  if (rows.length === 0) {
    return <div className="text-xs text-muted-foreground">（无入参）</div>;
  }

  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {rows.map((r) => (
        <div key={r.key} className="contents">
          <dt className="text-muted-foreground">{r.key}</dt>
          <dd className="min-w-0 break-words text-fg">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function HitList({ hits }: { hits: Hit[] }) {
  if (hits.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1.5">
      {hits.map((h, i) => (
        <li key={`${h.url ?? ""}-${i}`} className="text-xs">
          {h.url ? (
            <a
              href={h.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-full items-start gap-1 text-primary hover:underline outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
            >
              <span className="min-w-0 break-all">{h.title || h.url}</span>
              <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" />
            </a>
          ) : (
            <span className="text-fg">{h.title}</span>
          )}
          {h.content ? (
            <p className="mt-0.5 line-clamp-2 text-muted-foreground">{h.content}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * 一行工具调用。
 *
 * 已完成的调用默认折叠，点开能看到入参、出参和检索到的链接；
 * 失败和被拒的行直接展开，让人一眼看到出了什么问题。
 */
export const ToolCallRow = memo(function ToolCallRow({
  part,
  streaming,
}: {
  part: ToolPartLike;
  streaming?: boolean;
}) {
  const name = toolNameOf(part.type);
  const label = toolLabel(name);
  const state = part.state ?? "input-available";

  const failed = state === "output-error";
  const denied = state === "output-denied";
  const waiting = state === "approval-requested";
  const running = state === "input-streaming" || (streaming && !part.output);

  const hits = extractHits(part.output);
  const hasDetail =
    state === "output-available" ||
    state === "output-error" ||
    state === "output-denied" ||
    Boolean(part.input && Object.keys(part.input as object).length > 0);

  const status: "running" | "error" | "pending" | undefined = failed || denied
    ? "error"
    : running
      ? "running"
      : waiting
        ? "pending"
        : undefined;

  const title = denied
    ? `${label} · 已拒绝`
    : failed
      ? `${label} · 失败`
      : waiting
        ? `${label} · 等你确认`
        : running
          ? `${label} · 进行中`
          : label;

  const icon = failed || denied ? (
    <X />
  ) : running ? (
    <LoaderCircle className="animate-spin" />
  ) : waiting ? (
    <ShieldQuestion />
  ) : name.includes("search") || name.includes("fetch") ? (
    <Search />
  ) : (
    <Check />
  );

  const body = (
    <>
      <TraceIcon>{icon}</TraceIcon>
      <TraceTitle>{title}</TraceTitle>
    </>
  );

  if (!hasDetail) {
    return (
      <TraceLine status={status}>
        {body}
      </TraceLine>
    );
  }

  return (
    <TraceCollapsible defaultOpen={failed || denied || waiting}>
      <TraceCollapsibleTrigger>
        <TraceLine status={status}>{body}</TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="space-y-2">
        {part.input && Object.keys(part.input as object).length > 0 ? (
          <div>
            <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
              入参
            </div>
            <InputPreview input={part.input} />
          </div>
        ) : null}

        {state === "output-available" ? (
          hits.length > 0 ? (
            <div>
              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
                检索结果（{hits.length}）
              </div>
              <HitList hits={hits} />
            </div>
          ) : part.output ? (
            <div>
              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
                输出
              </div>
              {/* overscroll-contain：滚动到底不把滚动链传给 Agent 消息区 */}
              <pre className="max-h-48 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded border border-border bg-bg p-2 font-mono text-[11px] text-fg">
                {typeof part.output === "string"
                  ? part.output
                  : JSON.stringify(part.output, null, 2)}
              </pre>
            </div>
          ) : null
        ) : null}

        {failed && part.errorText ? (
          <div className="flex items-start gap-1.5 text-xs text-danger">
            <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{part.errorText}</span>
          </div>
        ) : null}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
});

/** 一组工具调用，整体包在 Trace 里。 */
export function ToolCallTrace({
  parts,
  streaming,
}: {
  parts: ToolPartLike[];
  streaming?: boolean;
}) {
  if (parts.length === 0) return null;
  return (
    <Trace>
      {parts.map((part, i) => (
        <ToolCallRow
          key={part.toolCallId ?? `${part.type}-${i}`}
          part={part}
          streaming={streaming}
        />
      ))}
    </Trace>
  );
}

/** 供外部判断某个 part 是否是工具调用。 */
export function isToolPart(part: unknown): part is ToolPartLike {
  return (
    !!part &&
    typeof part === "object" &&
    typeof (part as { type?: unknown }).type === "string" &&
    (part as { type: string }).type.startsWith("tool-")
  );
}

/** 审批请求的结构化摘要，替代 JSON.stringify 截断。 */
export function summarizeToolInput(input: unknown): {
  title: string;
  fields: Array<{ key: string; value: string }>;
} {
  const o =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const title =
    String(o.title ?? o.noteTitle ?? o.topic ?? o.page ?? o.name ?? "").trim() ||
    "待确认产物";
  /** 少数工具（如 IP 形象草案、立项方案）用英文字段键，按中文展示更易读 */
  const FIELD_LABELS: Record<string, string> = {
    name: "名称",
    description: "外貌与设定",
    styleNotes: "画风备注",
    roleTag: "角色代号",
    // 立项方案（propose_brief）
    angle: "切入角度",
    audience: "写给谁",
    promise: "看完能得到什么",
    pageCount: "建议篇幅",
    notes: "备注",
    // 分镜（propose_storyboard）
    onImageText: "图上文案",
    characters: "出场人物",
    scene: "画面场景",
    action: "本页目的",
    composition: "人物与场景位置",
    // 成稿（propose_draft）
    caption: "正文",
    noteTitle: "标题",
    tags: "话题标签",
  };
  const fields = Object.entries(o)
    .filter(([k, v]) => {
      if (k === "title" || k === "noteTitle" || k === "topic" || k === "page") return false;
      if (k === "name") return false;
      if (v === undefined || v === null || v === "") return false;
      if (typeof v === "string" && v.length > 400) return false;
      return true;
    })
    .map(([k, v]) => ({
      key: FIELD_LABELS[k] ?? k,
      value:
        typeof v === "string"
          ? v
          : Array.isArray(v)
            ? `${v.length} 项`
            : JSON.stringify(v).slice(0, 200),
    }));
  return { title, fields };
}

export const toolCallRowClass = cn();
