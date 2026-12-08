import {
  MODEL_CATEGORY_LABELS,
  PROVIDER_LABELS,
  type CatalogModel,
  type ModelCatalog,
} from "@ws/shared";
import {
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  FileText,
  Globe,
  Plus,
  Square,
  X,
} from "lucide-react";
import { useMemo, useRef } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";

/** 思考档位（按弱到强）。实际可用档位由模型的元数据决定。 */
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof EFFORT_ORDER)[number];

const EFFORT_LABELS: Record<string, string> = {
  none: "关闭",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最高",
};

/** 从模型元数据里取思考档位；模型不支持时给空数组。 */
export function effortsOfModel(
  models: CatalogModel[],
  modelKeyOrId: string | null,
): string[] {
  if (!modelKeyOrId) return [];
  const m =
    models.find((x) => x.key === modelKeyOrId) ??
    models.find((x) => x.modelId === modelKeyOrId);
  if (!m) return [];
  return m.reasoningLevels;
}

function formatSize(size: number): string {
  if (size < 1024) return `${size}B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)}KB`;
  return `${(size / 1024 / 1024).toFixed(1)}MB`;
}

/* ------------------------------------------------------------------ */
/* 合并的「模型 + 思考强度」级联选择器                                  */
/* ------------------------------------------------------------------ */

/**
 * 触发器胶囊 + 向上弹出的一级菜单：
 *  - 上半部分：网关列表，向左展开二级模型列表（按供应商分组）
 *  - 分隔线下方：思考强度，向左展开二级档位列表
 * 对应附件里的模型树与思考强度 UI。
 */
export function ModelAndReasoningPicker({
  catalog,
  models,
  value,
  onChange,
  effort,
  onEffortChange,
  availableEfforts,
  defaultModelId,
}: {
  catalog: ModelCatalog;
  models: CatalogModel[];
  value: string | null;
  onChange: (modelKey: string | null) => void;
  effort: ReasoningEffort | null;
  onEffortChange: (effort: ReasoningEffort | null) => void;
  availableEfforts: string[];
  defaultModelId: string | null;
}) {
  const active =
    models.find((m) => m.key === value) ??
    models.find((m) => m.modelId === value) ??
    null;
  const defaultModel =
    models.find((m) => m.modelId === defaultModelId) ??
    models.find((m) => m.key === catalog.defaults.text.modelKey) ??
    null;
  const shown = active ?? defaultModel;

  const gateways = useMemo(() => {
    const withModels = catalog.gateways
      .map((g) => ({
        gateway: g,
        models: models.filter((m) => m.gatewayId === g.id),
      }))
      .filter((g) => g.models.length > 0);
    // 含默认模型的网关排在最前；其余按名称
    return withModels.sort((a, b) => {
      const aDef = a.models.some((m) => m.key === shown?.key) ? 0 : 1;
      const bDef = b.models.some((m) => m.key === shown?.key) ? 0 : 1;
      return aDef - bDef || a.gateway.name.localeCompare(b.gateway.name);
    });
  }, [catalog.gateways, models, shown?.key]);

  const byProvider = useMemo(() => {
    const map = new Map<string, Map<string, CatalogModel[]>>();
    for (const g of gateways) {
      const providers = new Map<string, CatalogModel[]>();
      for (const m of g.models) {
        const list = providers.get(m.provider) ?? [];
        list.push(m);
        providers.set(m.provider, list);
      }
      map.set(g.gateway.id, providers);
    }
    return map;
  }, [gateways]);

  const orderedEfforts = EFFORT_ORDER.filter((e) => availableEfforts.includes(e));
  const effortDisabled = availableEfforts.length === 0;

  const badge = (label: string) => (
    <span className="flex size-4 shrink-0 items-center justify-center rounded bg-foreground/10 text-[9px] font-semibold uppercase">
      {label.slice(0, 1)}
    </span>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            title={`模型：${shown?.modelId ?? "默认"} · 思考：${effort ? EFFORT_LABELS[effort] : "自动"}`}
            className="flex h-7 max-w-[220px] items-center gap-1.5 rounded-md border border-border bg-bg px-2 text-[11px] text-fg outline-hidden transition-colors hover:border-primary/50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {shown ? badge(PROVIDER_LABELS[shown.provider] ?? shown.provider) : null}
            <span className="min-w-0 truncate">{shown ? shown.displayName ?? shown.modelId : "默认模型"}</span>
            <span className="shrink-0 text-muted-foreground">
              · {effort ? EFFORT_LABELS[effort] : "自动"}
            </span>
            <ChevronDown className="size-3 shrink-0 opacity-60" />
          </button>
        }
      />
      <DropdownMenuContent
        side="top"
        align="end"
        sideOffset={8}
        className="w-60 max-h-[420px] overflow-y-auto"
      >
        {/* 默认模型项 */}
        <DropdownMenuItem onClick={() => onChange(null)}>
          <span className="flex size-4 items-center justify-center text-[10px] text-muted-foreground">
            ★
          </span>
          <span className="flex-1">默认模型</span>
          {value === null ? <Check className="size-3.5" /> : null}
        </DropdownMenuItem>

        {gateways.length === 0 ? (
          <div className="px-2 py-3 text-center text-xs text-muted-foreground">
            还没有配置模型。到「设置 · 模型与网关」里添加网关并拉取模型。
          </div>
        ) : null}

        {/* 网关 → 模型 二级树 */}
        {gateways.map(({ gateway, models: gwModels }) => {
          const currentHere = shown?.gatewayId === gateway.id;
          return (
            <DropdownMenuSub key={gateway.id}>
              <DropdownMenuSubTrigger>
                {badge(gateway.name)}
                <span className="flex-1 truncate">{gateway.name}</span>
                {currentHere ? <Check className="size-3.5 text-primary" /> : null}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent side="left" sideOffset={4} className="max-h-[360px] w-64 overflow-y-auto">
                {[...(byProvider.get(gateway.id)?.entries() ?? [])].map(
                  ([provider, list]) => (
                    <div key={provider}>
                      <div className="px-1.5 py-1 text-[10px] font-medium text-muted-foreground">
                        {PROVIDER_LABELS[provider] ?? provider}
                      </div>
                      {list.map((m) => (
                        <DropdownMenuItem key={m.key} onClick={() => onChange(m.key)}>
                          <span className="flex-1 truncate font-mono text-xs" title={m.modelId}>
                            {m.displayName ?? m.modelId}
                          </span>
                          {(value ?? catalog.defaults.text.modelKey) === m.key ? (
                            <Check className="size-3.5" />
                          ) : null}
                        </DropdownMenuItem>
                      ))}
                    </div>
                  ),
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          );
        })}

        <DropdownMenuSeparator />

        {/* 思考强度 → 档位 二级树 */}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={effortDisabled}>
            <Brain className="size-3.5" />
            <span className="flex-1">思考强度</span>
            <span className="text-[10px] text-muted-foreground">
              {effort ? EFFORT_LABELS[effort] : "自动"}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent side="left" sideOffset={4} className="w-32">
            <DropdownMenuItem onClick={() => onEffortChange(null)}>
              <span className="flex-1">自动</span>
              {effort === null ? <Check className="size-3.5" /> : null}
            </DropdownMenuItem>
            {orderedEfforts.map((e) => (
              <DropdownMenuItem key={e} onClick={() => onEffortChange(e)}>
                <span className="flex-1">{EFFORT_LABELS[e] ?? e}</span>
                {effort === e ? <Check className="size-3.5" /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 联网搜索开关（左侧工具条）。 */
export function WebSearchToggle({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!enabled)}
      title={enabled ? "联网搜索已开启（点击关闭）" : "联网搜索（点击开启）"}
      aria-pressed={enabled}
      className={cn(
        "flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] whitespace-nowrap transition-colors outline-hidden focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50",
        enabled
          ? "border-primary/40 bg-primary/10 text-primary"
          : "border-transparent text-muted-foreground hover:bg-muted",
      )}
    >
      <Globe className="size-3.5 shrink-0" />
      <span className="whitespace-nowrap">联网搜索</span>
    </button>
  );
}

/** 输入框内部上方的附件胶囊（缩略图 / 图标 + 文件名 + 大小 + 移除）。 */
export function AttachmentStrip({
  files,
  onRemove,
}: {
  files: PendingAttachment[];
  onRemove: (id: string) => void;
}) {
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 border-b border-border px-2.5 pb-2 pt-2">
      {files.map((f) => (
        <span
          key={f.id}
          className="inline-flex min-w-0 max-w-[220px] items-center gap-1.5 rounded-md border border-border bg-card py-1 pl-1 pr-1.5 text-[11px]"
        >
          {f.mediaType.startsWith("image/") ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={f.url} alt={f.name} className="size-6 shrink-0 rounded object-cover" />
          ) : (
            <span className="flex size-6 shrink-0 items-center justify-center rounded bg-muted">
              <FileText className="size-3.5 text-muted-foreground" />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-fg">{f.name}</span>
            <span className="block text-[10px] text-muted-foreground">{formatSize(f.size)}</span>
          </span>
          <button
            type="button"
            onClick={() => onRemove(f.id)}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-fg"
            aria-label={`移除 ${f.name}`}
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

/** 上传附件的圆形 + 按钮（左侧工具条）。 */
export function AttachmentButton({
  onAdd,
  disabled,
}: {
  onAdd: (list: FileList | null) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="sr-only"
        accept="image/*,.pdf,.txt,.md,.csv,.json"
        onChange={(e) => {
          onAdd(e.target.files);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        title="上传附件"
        aria-label="上传附件"
        className="flex size-7 items-center justify-center rounded-full border border-border text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-fg focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
      >
        <Plus className="size-4" />
      </button>
    </>
  );
}

/** 发送 / 停止的圆形按钮（右侧）。 */
export function SendStopButton({
  busy,
  canSend,
  onSend,
  onStop,
}: {
  busy: boolean;
  canSend: boolean;
  onSend: () => void;
  onStop: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={busy ? "停止生成" : "发送"}
      title={busy ? "停止生成" : "发送"}
      disabled={!busy && !canSend}
      onClick={() => (busy ? onStop() : onSend())}
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-full text-white outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40",
        busy ? "bg-muted-foreground" : "bg-primary hover:bg-primary/90",
      )}
    >
      {busy ? <Square className="size-3 fill-current" /> : <ArrowUp className="size-3.5" />}
    </button>
  );
}

/** 待发送的附件（图片 / 文档）。 */
export type PendingAttachment = {
  id: string;
  name: string;
  mediaType: string;
  /** data URL，发给服务端用 */
  url: string;
  size: number;
};

/** 按扩展名规范化文本类附件的 MIME，避免浏览器返回空串或 application/json 导致网关适配器拒收。 */
function normalizeAttachmentMediaType(file: File): string {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".json")) return "text/plain";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return file.type || "application/octet-stream";
}

/** 把 File 读成 data URL（附件随消息一起发给服务端）。 */
export function fileToAttachment(file: File): Promise<PendingAttachment> {
  const mediaType = normalizeAttachmentMediaType(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
    reader.onload = () => {
      const raw = String(reader.result ?? "");
      // FileReader 对空 MIME 或 application/json 会生成对应前缀，统一替换成规范化后的 mediaType
      const url = raw.replace(/^data:[^;]*;/, `data:${mediaType};`);
      resolve({
        id: `${file.name}-${file.size}-${Date.now()}`,
        name: file.name,
        mediaType,
        url,
        size: file.size,
      });
    };
    reader.readAsDataURL(file);
  });
}

export { MODEL_CATEGORY_LABELS };
