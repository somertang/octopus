import {
  MODEL_CATEGORY_LABELS,
  MODEL_CATEGORY_ORDER,
  PROVIDER_LABELS,
  type CatalogModel,
  type GatewayModelInfo,
  type ModelCatalog,
  type ModelCategory,
  type ModelGateway,
} from "@ws/shared";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CirclePlus,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input, Select } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { GatewayDialog } from "./gateway/GatewayDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { api } from "@/lib/api";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";

/**
 * 可搜索的模型选择器。
 * 模型目录常有上百项，原生 select 无法搜索、键盘定位也慢；
 * 这里用「输入框过滤 + 内联列表」，并复用全站的 dismiss-outside 行为。
 */
function ModelPicker({
  value,
  options,
  placeholder,
  onChange,
}: {
  value: string;
  options: Array<{ key: string; label: string }>;
  placeholder: string;
  onChange: (key: string) => void;
}) {
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number } | null>(null);
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState("");
  const open = anchor !== null;
  const selected = options.find((item) => item.key === value);
  const choices = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return [{ key: "", label: placeholder }, ...options].filter((item) =>
      item.label.toLowerCase().includes(kw) || item.key.toLowerCase().includes(kw),
    );
  }, [options, placeholder, query]);
  const active = Math.max(0, choices.findIndex((item) => item.key === activeKey));
  const activeId = choices[active] ? `${listId}-${active}` : undefined;

  const position = useCallback(() => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 300 && above > below;
    setAnchor({ left: r.left, width: r.width, maxHeight: Math.min(308, up ? above : below),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
    });
  }, []);
  const show = () => {
    setQuery("");
    setActiveKey(value);
    position();
  };
  const dismiss = () => {
    setAnchor(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (key: string) => {
    onChange(key);
    dismiss();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (e.target instanceof Node && !trigger.current?.contains(e.target) && !panel.current?.contains(e.target)) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [open, position]);
  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  return (
    <>
      <button ref={trigger} type="button" aria-label="默认模型" aria-describedby={`${listId}-value`}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        onClick={() => open ? dismiss() : show()}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); show(); }
        }}
        className="flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-card px-3 text-left text-sm hover:bg-bg focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span id={`${listId}-value`} className={cn("truncate", !selected && "text-muted-foreground")}>{selected?.label ?? placeholder}</span>
        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0", open && "rotate-180")} />
      </button>
      {anchor && createPortal(
        <div ref={panel} data-model-picker-panel style={anchor}
          className="fixed z-[70] flex flex-col rounded-lg border border-border bg-card p-1.5 shadow-xl">
          <Input autoFocus role="combobox" aria-label="搜索默认模型" aria-autocomplete="list"
            aria-controls={listId} aria-expanded={true} aria-activedescendant={activeId}
            value={query} onChange={(e) => { setQuery(e.target.value); setActiveKey(""); }}
            placeholder="搜索模型 ID 或网关…" className="mb-1.5 h-8 shrink-0 text-xs"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === "Tab") { dismiss(); return; }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
              if (e.key === "Enter") { e.preventDefault(); if (choices[active]) choose(choices[active].key); return; }
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const next = Math.min(choices.length - 1, Math.max(0, active + (e.key === "ArrowDown" ? 1 : -1)));
              if (choices[next]) setActiveKey(choices[next].key);
            }} />
          <div id={listId} role="listbox" aria-label="默认模型选项" className="min-h-0 overflow-y-auto">
            {choices.map((item, i) => (
              <div key={item.key} id={`${listId}-${i}`} role="option" aria-selected={item.key === value}
                onMouseDown={(e) => e.preventDefault()} onClick={() => choose(item.key)}
                className={cn("flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-bg",
                  i === active && "bg-acct-soft text-acct-text ring-1 ring-inset ring-acct-text", item.key === value && "font-semibold")}>
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.key === value && <Check aria-hidden className="size-3.5 shrink-0" />}
              </div>
            ))}
          </div>
          {!choices.length && <p role="status" className="px-2 py-3 text-center text-xs text-muted-foreground">没有匹配的模型</p>}
        </div>, document.body,
      )}
    </>
  );
}

/** 大类的一句话说明，写在标题下面。 */
const CATEGORY_HINTS: Record<ModelCategory, string> = {
  text: "写稿、审稿、视觉核字都用这一类。Agent 默认从这里选模型。",
  image: "生成封面与分镜配图。走 /images/generations。",
  video: "生成短视频。目前网关提供的是异步任务队列（/videos）。",
  speech: "把文字合成语音。走 /chat/completions 返回音频数据。",
  transcription: "把语音转成文字。网关已暴露端点，但当前没有可用模型。",
};

type Props = {
  catalog: ModelCatalog;
  loaded?: boolean;
  children?: ReactNode;
  onChange: (next: ModelCatalog) => void;
};

export function ModelCatalogPanel({ catalog, loaded = true, onChange, children }: Props) {
  const [activeCategory, setActiveCategory] = useState<ModelCategory>("text");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [searchByGw, setSearchByGw] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [gwDialog, setGwDialog] = useState<ModelGateway | "new" | null>(null);
  const [modelDialog, setModelDialog] = useState<{
    gatewayId: string;
    category: ModelCategory;
  } | null>(null);
  const [deleteModelTarget, setDeleteModelTarget] = useState<CatalogModel | null>(null);
  const seededOnceRef = useRef(false);

  const emitChange = useCallback(
    (next: ModelCatalog) => {
      onChange(next);
      window.dispatchEvent(new Event("ws:model-catalog-changed"));
    },
    [onChange],
  );

  const modelsByCategory = useMemo(() => {
    const map = {} as Record<ModelCategory, CatalogModel[]>;
    for (const cat of MODEL_CATEGORY_ORDER) {
      map[cat] = catalog.models
        .filter((m) => m.category === cat)
        .sort(
          (a, b) =>
            a.provider.localeCompare(b.provider) ||
            a.modelId.localeCompare(b.modelId),
        );
    }
    return map;
  }, [catalog.models]);

  const gatewaysById = useMemo(() => {
    const map: Record<string, ModelGateway> = {};
    for (const g of catalog.gateways) map[g.id] = g;
    return map;
  }, [catalog.gateways]);

  const refresh = useCallback(async () => {
    try {
      emitChange(await api.modelCatalog());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, [emitChange]);

  // 首次进入且目录为空时：把旧的单网关配置灌进目录，老用户不用重配
  useEffect(() => {
    if (!loaded || catalog.gateways.length > 0 || seededOnceRef.current) return;
    seededOnceRef.current = true;
    let cancelled = false;
    void api
      .seedModelCatalog()
      .then((c) => {
        if (!cancelled) emitChange(c);
      })
      .catch(() => {
        /* 灌入失败不阻塞，界面会显示空态引导用户手动添加 */
      });
    return () => {
      cancelled = true;
    };
  }, [loaded, catalog.gateways.length, emitChange]);

  const onSync = async (gw: ModelGateway) => {
    setBusy(`sync:${gw.id}`);
    try {
      const r = await api.syncGatewayModels(gw.id);
      if (r.error) {
        toast.error(r.error);
      } else {
        toast.success(`已拉取 ${r.added} 个模型`);
      }
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onDeleteGateway = async (gw: ModelGateway) => {
    const gwTotal = catalog.models.filter((m) => m.gatewayId === gw.id).length;
    if (
      !confirm(
        `删除网关「${gw.name}」会连带删掉它下面的 ${gwTotal} 个模型条目和默认设置，确定吗？`,
      )
    )
      return;
    setBusy(`del:${gw.id}`);
    try {
      await api.deleteGateway(gw.id);
      toast.success("网关已删除");
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const performDeleteModel = async (m: CatalogModel) => {
    setBusy(`del:${m.key}`);
    try {
      await api.deleteCatalogModel(m.key);
      toast.success("模型已删除");
      await refresh();
    } catch {
      toast.error("删除模型失败，请重试");
    } finally {
      setBusy(null);
    }
  };

  const onDeleteModel = (m: CatalogModel) => {
    setDeleteModelTarget(m);
  };

  const setDefaults = async (
    category: ModelCategory,
    patch: { gatewayId?: string | null; modelKey?: string | null },
  ) => {
    try {
      emitChange(await api.setModelDefaults({ category, ...patch }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const def = catalog.defaults[activeCategory];
  const models = modelsByCategory[activeCategory];
  const defaultModelOptions = useMemo(
    () =>
      def.gatewayId
        ? models.filter((m) => m.gatewayId === def.gatewayId)
        : models,
    [models, def.gatewayId],
  );

  return (
    <div className="space-y-4">
      {/* 大类切换：用标准 tab 语义（role=tablist / tab + aria-selected + 底部下划线），
          避免「文字+数字」连排被误认为统计数字而不是可点切换 */}
      <div
        role="tablist"
        aria-label="模型能力分类"
        className="flex gap-1 overflow-x-auto border-b border-border"
      >
        {MODEL_CATEGORY_ORDER.map((cat) => {
          const count = modelsByCategory[cat].length;
          const isActive = cat === activeCategory;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveCategory(cat)}
              className={cn(
                "inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap border-b-2 px-2 py-1.5 text-xs transition-colors",
                isActive
                  ? "border-acct-text bg-accent-soft/50 font-semibold text-acct-text"
                  : "border-transparent text-muted-foreground hover:border-border hover:bg-bg hover:text-fg",
              )}
            >
              {MODEL_CATEGORY_LABELS[cat]}
              <span
                className={cn(
                  "rounded px-1 text-[11px] tabular-nums",
                  isActive ? "bg-accent/15 text-acct-text" : "text-muted-foreground",
                )}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* 该大类的默认来源与默认模型 */}
      <Card className="space-y-3">
        <h2 className="text-sm font-semibold">{MODEL_CATEGORY_LABELS[activeCategory]}默认配置</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
          <label htmlFor="catalog-default-gateway" className="block text-xs font-medium">默认网关</label>
          <Select id="catalog-default-gateway" className="w-full min-w-0"
            value={def.gatewayId ?? ""}
            onChange={(e) =>
              void setDefaults(activeCategory, {
                gatewayId: e.target.value || null,
                modelKey: null,
              })
            }
            aria-label="默认网关"
          >
            <option value="">（自动：第一个网关）</option>
            {catalog.gateways.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
          </div>
          <div className="min-w-0 space-y-1">
          <div className="text-xs font-medium">默认模型</div>
          <ModelPicker
            value={def.modelKey ?? ""}
            placeholder="（自动：该网关第一个模型）"
            options={defaultModelOptions.map((m) => ({
              key: m.key,
              label:
                !def.gatewayId && catalog.gateways.length > 1
                  ? `${m.modelId} (${gatewaysById[m.gatewayId]?.name ?? m.gatewayId})`
                  : m.modelId,
            }))}
            onChange={(nextKey) => {
              const hit = nextKey ? models.find((m) => m.key === nextKey) : undefined;
              void setDefaults(activeCategory, {
                modelKey: nextKey || null,
                ...(hit && !def.gatewayId ? { gatewayId: hit.gatewayId } : {}),
              });
            }}
          />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{CATEGORY_HINTS[activeCategory]}</p>
      </Card>

      {children}

      {/* 网关列表 */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="font-medium">
            模型网关（{catalog.gateways.length}）
          </div>
          <Button size="sm" variant="primary" onClick={() => setGwDialog("new")}>
            <Plus className="h-3.5 w-3.5" />
            添加网关
          </Button>
        </div>

        {!loaded ? (
          <Card className="space-y-3 p-4" aria-label="网关目录加载中">
            <div className="h-5 w-40 animate-pulse rounded bg-muted" aria-hidden="true" />
            <div className="h-16 animate-pulse rounded bg-muted/60" aria-hidden="true" />
            <p className="text-center text-xs text-muted-foreground">正在加载网关目录…</p>
          </Card>
        ) : catalog.gateways.length === 0 ? (
          <Card className="py-6 text-center text-sm text-muted-foreground">
            还没有配置网关。先添加一个 OpenAI 兼容端点，再从它拉取模型。
          </Card>
        ) : (
          catalog.gateways.map((gw) => {
            const gwAllCount = catalog.models.filter((m) => m.gatewayId === gw.id).length;
            const gwModels = models.filter((m) => m.gatewayId === gw.id);
            // 默认全部收起：避免上百条模型行首屏直接撑爆设置页；点开后再按需搜索与滚动查看
            const isOpen = expanded[gw.id] ?? false;
            const isDefaultHere = def.gatewayId === gw.id;
            const gwQuery = (searchByGw[gw.id] ?? "").trim().toLowerCase();
            const filteredGwModels = gwQuery
              ? gwModels.filter(
                  (m) =>
                    m.modelId.toLowerCase().includes(gwQuery) ||
                    (PROVIDER_LABELS[m.provider] ?? m.provider).toLowerCase().includes(gwQuery),
                )
              : gwModels;
            return (
              <Card key={gw.id} className="space-y-3">
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    className="mt-0.5 rounded p-0.5 text-muted-foreground hover:bg-bg hover:text-fg"
                    onClick={() =>
                      setExpanded((s) => ({ ...s, [gw.id]: !isOpen }))
                    }
                    aria-label={isOpen ? "收起" : "展开"}
                    aria-expanded={isOpen}
                  >
                    {isOpen ? (
                      <ChevronDown className="h-4 w-4" />
                    ) : (
                      <ChevronRight className="h-4 w-4" />
                    )}
                  </button>
                  <div
                    className="min-w-0 flex-1 cursor-pointer select-none"
                    onClick={() =>
                      setExpanded((s) => ({ ...s, [gw.id]: !isOpen }))
                    }
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{gw.name}</span>
                      {isDefaultHere ? (
                        <Badge className="bg-accent-soft text-acct-text">默认来源</Badge>
                      ) : null}
                      <Badge>{gw.protocol === "anthropic" ? "Anthropic 格式" : "OpenAI 格式"}</Badge>
                      <Badge>
                        {MODEL_CATEGORY_LABELS[activeCategory]} {gwModels.length} / 共 {gwAllCount}
                      </Badge>
                      {gw.hasApiKey ? null : (
                        <Badge>未配密钥</Badge>
                      )}
                      <span className="font-mono text-xs text-muted-foreground">
                        {gw.baseUrl}
                      </span>
                    </div>
                    {gw.note ? (
                      <div className="mt-0.5 text-xs text-muted-foreground">{gw.note}</div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === `sync:${gw.id}`}
                      onClick={() => void onSync(gw)}
                      aria-label={`从网关 ${gw.name} 拉取模型`}
                      title="从这个网关拉取模型列表"
                    >
                      {busy === `sync:${gw.id}` ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      拉取模型
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setGwDialog(gw)}>
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void onDeleteGateway(gw)}
                      aria-label={`删除网关 ${gw.name}`}
                      title="删除网关"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {isOpen ? (
                  <div className="space-y-2 border-t border-border/60 pt-3 pl-6">
                    {gwModels.length > 6 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="relative w-full max-w-xs">
                          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            value={searchByGw[gw.id] ?? ""}
                            onChange={(e) =>
                              setSearchByGw((prev) => ({ ...prev, [gw.id]: e.target.value }))
                            }
                            aria-label={`搜索 ${gw.name} 下的${MODEL_CATEGORY_LABELS[activeCategory]}模型`}
                            placeholder={`搜索 ${gw.name} 下的${MODEL_CATEGORY_LABELS[activeCategory]}模型…`}
                            className="h-8 pl-8 text-xs"
                          />
                        </div>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          显示 {filteredGwModels.length} / {gwModels.length}
                        </span>
                      </div>
                    ) : null}

                    {gwModels.length === 0 ? (
                      <div className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                        这个网关下还没有{MODEL_CATEGORY_LABELS[activeCategory]}模型。点「拉取模型」自动获取，或手动添加。
                      </div>
                    ) : filteredGwModels.length === 0 ? (
                      <div className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                        没有匹配「{searchByGw[gw.id]}」的模型。
                        <button
                          type="button"
                          onClick={() =>
                            setSearchByGw((prev) => ({ ...prev, [gw.id]: "" }))
                          }
                          className="ml-1.5 text-primary hover:underline"
                        >
                          清空搜索
                        </button>
                      </div>
                    ) : (
                      <div className="max-h-[420px] space-y-1.5 overflow-y-auto pr-1">
                        {filteredGwModels.map((m) => (
                          <ModelRow
                            key={m.key}
                            model={m}
                            gateway={gw}
                            isDefault={
                              def.modelKey === m.key &&
                              def.gatewayId === gw.id
                            }
                            busy={busy === `del:${m.key}`}
                            onMakeDefault={() =>
                              void setDefaults(activeCategory, {
                                gatewayId: gw.id,
                                modelKey: m.key,
                              })
                            }
                            onDelete={() => onDeleteModel(m)}
                          />
                        ))}
                      </div>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setModelDialog({ gatewayId: gw.id, category: activeCategory })
                      }
                    >
                      <CirclePlus className="h-3.5 w-3.5" />
                      手动添加模型
                    </Button>
                  </div>
                ) : null}
              </Card>
            );
          })
        )}
      </div>

      {gwDialog ? (
        <GatewayDialog
          gateway={gwDialog === "new" ? null : gwDialog}
          onClose={() => setGwDialog(null)}
          onSaved={async () => {
            setGwDialog(null);
            await refresh();
          }}
        />
      ) : null}

      {modelDialog ? (
        <AddModelDialog
          gatewayId={modelDialog.gatewayId}
          category={modelDialog.category}
          onClose={() => setModelDialog(null)}
          onSaved={async () => {
            setModelDialog(null);
            await refresh();
          }}
        />
      ) : null}

      <ConfirmDialog
        open={deleteModelTarget !== null}
        title="删除模型？"
        description={
          deleteModelTarget
            ? `将从模型目录移除「${deleteModelTarget.modelId}」，同时清除它作为默认模型的设置。已生成的内容不受影响，可稍后重新拉取或手动添加。此操作不可恢复。`
            : undefined
        }
        confirmText="删除"
        destructive
        onConfirm={() => {
          const target = deleteModelTarget;
          setDeleteModelTarget(null);
          if (target) void performDeleteModel(target);
        }}
        onCancel={() => setDeleteModelTarget(null)}
      />
    </div>
  );
}

/** 网关下的一行模型。 */
function ModelRow({
  model,
  gateway,
  isDefault,
  busy,
  onMakeDefault,
  onDelete,
}: {
  model: CatalogModel;
  gateway: ModelGateway;
  isDefault: boolean;
  busy: boolean;
  onMakeDefault: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-border bg-bg px-3 py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-xs">{model.modelId}</span>
            <Badge>
              {PROVIDER_LABELS[model.provider] ?? model.provider}
            </Badge>
            {model.discovered ? null : (
              <Badge>手动添加</Badge>
            )}
            {isDefault ? (
              <Badge className="bg-accent-soft text-acct-text">默认模型</Badge>
            ) : null}
            {model.supportsImageInput ? (
              <Badge>支持图片输入</Badge>
            ) : null}
            {model.supportsTools ? (
              <Badge>支持工具调用</Badge>
            ) : null}
            {model.reasoningLevels.length ? (
              <Badge>
                思考 {model.reasoningLevels.join("/")}
              </Badge>
            ) : null}
          </div>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={onMakeDefault}
          disabled={isDefault}
          aria-label={`将 ${model.modelId} 设为默认模型`}
          title="设为这一类的默认模型"
        >
          设为默认
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setOpen((v) => !v)}
          aria-label={`查看 ${model.modelId} 的详情`}
          aria-expanded={open}
          title="查看详情"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onDelete}
          disabled={busy}
          aria-label={`从目录移除模型 ${model.modelId}`}
          title="从目录里移除"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
      {open ? (
        <div className="mt-2 space-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
          <div>所属网关：{gateway.name}</div>
          <div>输出模态：{model.modalities.join(" / ") || "未标注"}</div>
          <div>思考档位：{model.reasoningLevels.join(" / ") || "不支持"}</div>
          <div className="font-mono">key：{model.key}</div>
        </div>
      ) : null}
    </div>
  );
}

/** 手动添加一个模型（网关 /models 列表里没有的）。 */
function AddModelDialog({
  gatewayId,
  category,
  onClose,
  onSaved,
}: {
  gatewayId: string;
  category: ModelCategory;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [modelId, setModelId] = useState("");
  const [cat, setCat] = useState<ModelCategory>(category);
  const [visionCapable, setVisionCapable] = useState(false);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!modelId.trim()) {
      toast.error("请填模型 ID");
      return;
    }
    setSaving(true);
    try {
      await api.addCatalogModel({
        gatewayId,
        modelId: modelId.trim(),
        category: cat,
        supportsImageInput: visionCapable,
      });
      toast.success("模型已添加");
      await onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>手动添加模型</DialogTitle>
          <DialogDescription>
            用于网关 /models 列表里没有、但实际能调用的模型（例如语音生成的 TTS 模型）。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="m-id">
              模型 ID
            </label>
            <Input
              id="m-id"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              placeholder="ai-studio/gemini-3.8-flash-tts"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="m-cat">
              类别
            </label>
            <Select
              id="m-cat"
              value={cat}
              onChange={(e) => setCat(e.target.value as ModelCategory)}
            >
              {MODEL_CATEGORY_ORDER.map((c) => (
                <option key={c} value={c}>
                  {MODEL_CATEGORY_LABELS[c]}
                </option>
              ))}
            </Select>
          </div>
          {cat === "text" ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={visionCapable}
                onChange={(e) => setVisionCapable(e.target.checked)}
              />
              支持图片输入（视觉核字要用）
            </label>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? "添加中…" : "添加"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type { GatewayModelInfo };
