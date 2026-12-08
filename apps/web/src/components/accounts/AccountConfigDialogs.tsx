import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Image as ImageIcon, Plus, Sparkles, User, X } from "lucide-react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  SPEC_KIND_LABELS,
  type AccountKey,
  type AccountSpecDto,
  type CreateAccountSpecInput,
  type CreateIpCharacterInput,
  type IpCharacterAssetRef,
  type IpCharacterDto,
  type SpecGroup,
  type UpdateAccountSpecInput,
  type UpdateIpCharacterInput,
} from "@ws/shared";
import { Badge, Button, Input } from "@/components/ui";
import { useImageViewer } from "@/components/ui/image-viewer";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

/** 统一错误文案：避免 String(err) 弹 [object Object] 或暴露原始 JSON */
function formatError(err: unknown, fallback = "保存失败，请稍后重试"): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const text = raw.trim();
  if (!text || text === "[object Object]") return fallback;
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      for (const key of ["error", "message", "detail"]) {
        const value = parsed[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    } catch {
      /* 解析失败走中文兜底 */
    }
    return fallback;
  }
  return text;
}

const PRESET_PROFILE_KINDS = [
  { kind: "creator_profile", label: "空间创作档案" },
  { kind: "profile", label: "账号定位画像" },
  { kind: "positioning", label: "内容定位" },
];

/** 空间创作档案的默认模板（对标 Beav CreatorProfile.md：空间级整体人设） */
const CREATOR_PROFILE_TEMPLATE = [
  "# 空间创作档案",
  "",
  "## 内容赛道",
  "- 主赛道：",
  "- 细分方向：",
  "",
  "## 结构偏好",
  "- 常用开头：",
  "- 叙事节奏：",
  "",
  "## 文案风格",
  "- 语气：",
  "- 金句习惯：",
  "",
  "## 运营策略",
  "- 发布节奏：",
  "- 互动策略：",
  "",
  "## 禁区边界",
  "- 不碰的话题：",
  "- 敏感词提醒：",
  "",
].join("\n");

const PRESET_RADAR_KINDS = [
  { kind: "radar_score", label: "热点打分画像" },
  { kind: "radar_enrich", label: "热点背景画像" },
];

const PRESET_RULE_KINDS = [
  { kind: "copywriting", label: "文案创作规范" },
  { kind: "design", label: "视觉设计规范" },
  { kind: "ops", label: "运营SOP规范" },
  { kind: "research", label: "调研抓取规范" },
  { kind: "terminology", label: "专有名词与禁用词" },
  { kind: "calendar", label: "发布排期规范" },
];

const PRESET_REFERENCE_KINDS = [{ kind: "reference", label: "参考素材" }];

export function SpecEditDialog({
  open,
  onOpenChange,
  account,
  group,
  spec,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: AccountKey;
  group: SpecGroup;
  spec: AccountSpecDto | null;
  onSaved: () => Promise<unknown> | void;
}) {
  const isEditing = Boolean(spec);
  const presets =
    group === "profile"
      ? PRESET_PROFILE_KINDS
      : group === "radar"
        ? PRESET_RADAR_KINDS
        : group === "reference"
          ? PRESET_REFERENCE_KINDS
          : PRESET_RULE_KINDS;

  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("profile");
  const [customKind, setCustomKind] = useState("");
  const [body, setBody] = useState("");
  const [active, setActive] = useState(true);
  /** 适用范围：account=仅当前账号；workspace=本空间所有账号共享 */
  const [scope, setScope] = useState<"account" | "workspace">("account");
  const [saving, setSaving] = useState(false);
  const [bodyError, setBodyError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBodyError(null);
    if (spec) {
      setTitle(spec.title || "");
      const isKnown = presets.some((p) => p.kind === spec.kind);
      if (isKnown) {
        setKind(spec.kind);
        setCustomKind("");
      } else {
        setKind("custom");
        setCustomKind(spec.kind);
      }
      setBody(spec.body || "");
      setActive(spec.active);
      setScope(spec.scope === "workspace" ? "workspace" : "account");
    } else {
      const defaultKind =
        group === "profile"
          ? "profile"
          : group === "radar"
            ? "radar_score"
            : group === "reference"
              ? "reference"
              : "copywriting";
      setTitle("");
      setKind(defaultKind);
      setCustomKind("");
      setBody("");
      setActive(true);
      setScope("account");
    }
  }, [open, spec, group]);

  const effectiveKind = (kind === "custom" ? customKind.trim() : kind) || "custom";

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveKind) {
      toast.error("请指定规范分类标识");
      return;
    }
    if (!body.trim()) {
      setBodyError("配置正文不能为空");
      return;
    }

    setSaving(true);
    try {
      if (spec) {
        const payload: UpdateAccountSpecInput = {
          title: title.trim() || undefined,
          kind: effectiveKind,
          body: body.trim(),
          active,
          scope,
          specGroup: group,
        };
        await api.updateSpec(spec.id, payload);
        toast.success(`已保存「${title.trim() || SPEC_KIND_LABELS[effectiveKind] || effectiveKind}」`);
      } else {
        const payload: CreateAccountSpecInput = {
          account,
          kind: effectiveKind,
          title: title.trim() || SPEC_KIND_LABELS[effectiveKind] || effectiveKind,
          body: body.trim(),
          active,
          scope,
          specGroup: group,
        };
        await api.createSpec(payload);
        toast.success(`已新建「${title.trim() || SPEC_KIND_LABELS[effectiveKind] || effectiveKind}」`);
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  const groupLabel =
    group === "profile"
      ? "画像"
      : group === "radar"
        ? "雷达画像"
        : group === "reference"
          ? "素材"
          : "创作规范";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[620px]">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>
              {isEditing ? `编辑${groupLabel}` : `新建${groupLabel}`}
            </DialogTitle>
            {spec ? (
              <Badge tone="muted">v{spec.version} · {spec.kind}</Badge>
            ) : null}
          </div>
          <DialogDescription>
            {group === "profile"
              ? "配置账号定位、受众画像与语言风格，供流水线与 Agent 理解账号调性。"
              : group === "radar"
                ? "配置热点打分与背景补充策略：重点关注、剔除规则、分数段与拆解提示词。"
                : group === "reference"
                  ? "存你手边的参考材料：对标文案、素材清单、品牌资料。只做存档查阅，不会自动进入 Agent 写作上下文。"
                  : "配置创作规则、排版设计规范及 SOP。修改后 Agent 撰写与视觉锚点即时生效。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-fg">
              {group === "reference" ? "素材类型 *" : "配置分类 / 预置类型 *"}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((p) => {
                const selected = kind === p.kind;
                return (
                  <button
                    key={p.kind}
                    type="button"
                    onClick={() => {
                      setKind(p.kind);
                      if (!title) setTitle(p.label);
                      // 空间创作档案：切到时填充结构化模板，并默认升为空间级共享
                      if (p.kind === "creator_profile") {
                        if (!body.trim()) setBody(CREATOR_PROFILE_TEMPLATE);
                        setScope("workspace");
                      }
                    }}
                    className={cn(
                      "rounded-lg border px-2.5 py-1 text-xs transition-colors",
                      selected
                        ? "border-primary bg-primary/10 font-medium text-primary shadow-2xs"
                        : "border-border bg-card/60 text-muted-foreground hover:bg-card hover:text-fg",
                    )}
                  >
                    {p.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setKind("custom")}
                className={cn(
                  "rounded-lg border px-2.5 py-1 text-xs transition-colors",
                  kind === "custom"
                    ? "border-primary bg-primary/10 font-medium text-primary shadow-2xs"
                    : "border-border bg-card/60 text-muted-foreground hover:bg-card hover:text-fg",
                )}
              >
                自定义标识
              </button>
            </div>
            {kind === "custom" ? (
              <div className="pt-1.5">
                <Input
                  aria-label="自定义配置标识"
                  placeholder="输入小写英文标识，例如 terminology 或 brand_assets"
                  value={customKind}
                  onChange={(e) => setCustomKind(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))}
                />
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-fg">适用范围</label>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "account", label: "仅当前账号" },
                  { id: "workspace", label: "本空间所有账号" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setScope(opt.id)}
                  aria-pressed={scope === opt.id}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-xs transition-colors",
                    scope === opt.id
                      ? "border-primary bg-primary/10 font-medium text-primary shadow-2xs"
                      : "border-border bg-card/60 text-muted-foreground hover:bg-card hover:text-fg",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              空间通用适合品牌价值观、禁用词、IP 形象；同一分类下「账号专属」会覆盖「空间通用」。
            </p>
          </div>

          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <div className="space-y-1">
              <label htmlFor="spec-title" className="text-xs font-medium text-fg">
                {group === "reference" ? "素材名称" : "配置显示名称"}
              </label>
              <Input
                id="spec-title"
                placeholder={
                  group === "reference"
                    ? "例如：竞品拆解文案合集"
                    : SPEC_KIND_LABELS[effectiveKind] || "例如：护肤成分分析画像"
                }
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs">
              <span className="text-muted-foreground">状态</span>
              <span className={cn("font-medium", active ? "text-success" : "text-muted-foreground")}>
                {active ? "已启用" : "已停用"}
              </span>
              <Switch aria-label="启用此配置" checked={active} onCheckedChange={setActive} />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="spec-body" className="font-medium text-fg">
                {group === "reference" ? "素材内容 *" : "配置正文（Markdown / 结构化文本） *"}
              </label>
              <span className="text-muted-foreground">字数：{body.length} 字</span>
            </div>
            <Textarea
              id="spec-body"
              className="font-mono text-xs leading-relaxed"
              aria-invalid={Boolean(bodyError)}
              aria-describedby={bodyError ? "spec-body-error" : undefined}
              rows={12}
              placeholder={
                group === "reference"
                  ? "把你手边的资料贴进来：对标账号文案、素材清单、参考链接等。"
                  : "输入完整规范内容，支持 Markdown。Agent 会在对应环节完整加载启用项。"
              }
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                setBodyError(null);
              }}
            />
            {bodyError ? (
              <p id="spec-body-error" role="alert" className="text-xs text-danger">
                {bodyError}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? "保存中…" : isEditing ? "保存修改" : "确认新建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 已选参考图的可拖拽排序卡片（顺序 = 生图优先级，首张为封面） */
function SortableSelectedAsset({
  asset,
  index,
  isFirst,
  onRemove,
}: {
  asset: IpCharacterAssetRef;
  index: number;
  isFirst: boolean;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: asset.id,
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "relative aspect-[3/4] w-16 shrink-0 cursor-grab touch-none overflow-hidden rounded-md border",
        isDragging
          ? "opacity-50 ring-2 ring-primary"
          : isFirst
            ? "border-primary ring-1 ring-primary/40"
            : "border-border/80 hover:border-fg/40",
      )}
      {...attributes}
      {...listeners}
    >
      <img src={`/api/media/${asset.path}`} alt="已选参考图" className="h-full w-full object-cover" />
      <span className="absolute top-0.5 left-0.5 rounded bg-black/60 px-1 py-0.5 text-[9px] leading-none text-white">
        {index + 1}
      </span>
      <button
        type="button"
        aria-label="移除该参考图"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
      >
        <X className="h-3 w-3" />
      </button>
      {isFirst ? (
        <span className="absolute inset-x-0 bottom-0 bg-primary/90 py-0.5 text-center text-[9px] leading-none text-primary-foreground">
          封面
        </span>
      ) : null}
    </div>
  );
}

export function IpCharacterEditDialog({
  open,
  onOpenChange,
  account,
  character,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: AccountKey;
  character: IpCharacterDto | null;
  onSaved: () => Promise<unknown> | void;
}) {
  const isEditing = Boolean(character);

  const [name, setName] = useState("");
  const [roleTag, setRoleTag] = useState("");
  const [description, setDescription] = useState("");
  const [styleNotes, setStyleNotes] = useState("");
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [availableAssets, setAvailableAssets] = useState<IpCharacterAssetRef[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);

  type UploadTask = { name: string; pct: number; status: "uploading" | "done" | "error" };
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
  const uploading = uploadTasks.filter((t) => t.status === "uploading").length;
  const doneCount = uploadTasks.filter((t) => t.status === "done").length;

  /** 已选参考图（按生图优先级排序） */
  const selectedAssets = useMemo(
    () =>
      selectedAssetIds
        .map((id) => availableAssets.find((a) => a.id === id))
        .filter((a): a is IpCharacterAssetRef => Boolean(a)),
    [selectedAssetIds, availableAssets],
  );

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    setSelectedAssetIds((prev) => {
      const oldIndex = prev.indexOf(String(active.id));
      const newIndex = prev.indexOf(String(over.id));
      if (oldIndex < 0 || newIndex < 0) return prev;
      return arrayMove(prev, oldIndex, newIndex);
    });
  };

  // 参考图整图点击放大；勾选移到图片右上角的圆形角标
  const { containerRef: assetGridRef } = useImageViewer(undefined, open);

  useEffect(() => {
    if (!open) return;
    setNameError(null);
    setLoadingAssets(true);
    void api
      .referenceAssets(account)
      .then((r) => setAvailableAssets(r.assets))
      .catch(() => setAvailableAssets([]))
      .finally(() => setLoadingAssets(false));

    if (character) {
      setName(character.name);
      setRoleTag(character.roleTag || "");
      setDescription(character.description || "");
      setStyleNotes(character.styleNotes || "");
      setSelectedAssetIds(character.refAssetIds || []);
      setActive(character.active);
    } else {
      setName("");
      setRoleTag("");
      setDescription("");
      setStyleNotes("");
      setSelectedAssetIds([]);
      setActive(true);
    }
  }, [open, character, account]);

  const toggleAsset = (assetId: string) => {
    setSelectedAssetIds((prev) => {
      if (prev.includes(assetId)) return prev.filter((id) => id !== assetId);
      if (prev.length >= 6) {
        toast.error("最多选择 6 张参考图");
        return prev;
      }
      return [...prev, assetId];
    });
  };

  /** 多张图片一次选择：每 3 张一组并发上传，单张失败不影响其它 */
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const room = 6 - selectedAssetIds.length;
    if (room <= 0) {
      toast.error("最多选择 6 张参考图");
      return;
    }

    // 大小校验前置：单张 ≤10MB，单次选择总计 ≤40MB（超出部分跳过，不打断已选中的）
    const MAX_FILE = 10 * 1024 * 1024;
    const MAX_TOTAL = 40 * 1024 * 1024;
    const list: File[] = [];
    let total = 0;
    let overTotal = false;
    for (const file of Array.from(files).slice(0, room)) {
      if (file.size > MAX_FILE) {
        toast.error(`「${file.name}」超过 10MB，已跳过`);
        continue;
      }
      if (total + file.size > MAX_TOTAL) {
        overTotal = true;
        continue;
      }
      total += file.size;
      list.push(file);
    }
    if (overTotal) toast.error("本次选择的图片总计超过 40MB，超出部分已跳过");
    if (list.length === 0) return;
    const initial: UploadTask[] = list.map((f) => ({ name: f.name, pct: 0, status: "uploading" }));
    setUploadTasks(initial);
    const added: IpCharacterAssetRef[] = [];

    const patchTask = (idx: number, patch: Partial<UploadTask>) =>
      setUploadTasks((prev) => prev.map((t, k) => (k === idx ? { ...t, ...patch } : t)));

    for (let i = 0; i < list.length; i += 3) {
      await Promise.all(
        list.slice(i, i + 3).map(async (file, j) => {
          const idx = i + j;
          try {
            const res = await api.uploadIpRefAsset(account, file, (pct) => patchTask(idx, { pct }));
            added.push({ id: res.asset.id, path: res.asset.path, page: null, contentCode: null });
            patchTask(idx, { pct: 100, status: "done" });
            if (res.reused) toast.info(`「${file.name}」已添加过，直接复用`);
          } catch (err) {
            patchTask(idx, { status: "error" });
            toast.error(
              `${file.name} 上传失败：${formatError(err, "请稍后重试")}`,
            );
          }
        }),
      );
    }

    // 全部结束后短暂保留结果供用户看到，再清空
    setTimeout(() => setUploadTasks([]), 1200);

    if (added.length > 0) {
      // 同内容图片 sha256 去重后会复用同一资产，added 内部先去重，避免重复 id 进入选中列表
      const uniqueAdded = added.filter((a, i) => added.findIndex((x) => x.id === a.id) === i);
      setAvailableAssets((prev) => [
        ...uniqueAdded,
        ...prev.filter((a) => !uniqueAdded.some((x) => x.id === a.id)),
      ]);
      setSelectedAssetIds((prev) =>
        [...prev, ...uniqueAdded.map((a) => a.id).filter((id) => !prev.includes(id))].slice(0, 6),
      );
    }
    if (uploadInputRef.current) uploadInputRef.current.value = "";
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setNameError("角色名称不能为空");
      return;
    }

    setSaving(true);
    try {
      if (character) {
        const payload: UpdateIpCharacterInput = {
          name: name.trim(),
          roleTag: roleTag.trim() || null,
          description: description.trim() || null,
          styleNotes: styleNotes.trim() || null,
          refAssetIds: selectedAssetIds,
          active,
        };
        await api.updateIpCharacter(character.id, payload);
        toast.success(`已保存 IP 形象「${name.trim()}」`);
      } else {
        const payload: CreateIpCharacterInput = {
          account,
          name: name.trim(),
          roleTag: roleTag.trim() || null,
          description: description.trim() || null,
          styleNotes: styleNotes.trim() || null,
          refAssetIds: selectedAssetIds,
          active,
        };
        await api.createIpCharacter(payload);
        toast.success(`已新建 IP 形象「${name.trim()}」`);
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[640px]">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>
              {isEditing ? "编辑 IP 形象" : "新建 IP 形象"}
            </DialogTitle>
            {character ? <Badge tone="muted">{character.name}</Badge> : null}
          </div>
          <DialogDescription>
            配置每期固定出场的 IP 形象（例如账号里的夫妻、吉祥物）并绑定参考图。生图时会自动带上，保证不同期形象一致。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_130px_auto]">
            <div className="space-y-1">
              <label htmlFor="ip-character-name" className="text-xs font-medium text-fg">
                角色名称 *
              </label>
              <Input
                id="ip-character-name"
                placeholder="例如：妻子（小柔）"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError(null);
                }}
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? "ip-character-name-error" : undefined}
              />
              {nameError ? (
                <p id="ip-character-name-error" role="alert" className="text-xs text-danger">
                  {nameError}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <label htmlFor="ip-character-role-tag" className="text-xs font-medium text-fg">
                角色代号（可选）
              </label>
              <Input
                id="ip-character-role-tag"
                placeholder="可留空，如 wife"
                value={roleTag}
                onChange={(e) => setRoleTag(e.target.value.trim().toLowerCase())}
              />
            </div>
            <div className="flex flex-col justify-end">
              <div className="flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs">
                <span className="text-muted-foreground">状态</span>
                <span className={cn("font-medium", active ? "text-success" : "text-muted-foreground")}>
                  {active ? "启用" : "停用"}
                </span>
                <Switch aria-label="启用此 IP 形象" checked={active} onCheckedChange={setActive} />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ip-character-description" className="text-xs font-medium text-fg">
              角色外貌与人设描述（建议写清楚）
            </label>
            <Textarea
              id="ip-character-description"
              rows={3}
              placeholder="例如：头身比严格约为 1:1.3，大头包子脸，及肩黑棕微卷发，必须戴细黑框圆角大眼镜，米白短袖衬衫配浅卡其背带裤..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ip-character-style-notes" className="text-xs font-medium text-fg">
              画风约束与禁止项备注（可选）
            </label>
            <Textarea
              id="ip-character-style-notes"
              rows={2}
              placeholder="例如：严禁写实照片感，严禁去掉眼镜，轮廓线必须是暖褐色蜡笔颗粒感..."
              value={styleNotes}
              onChange={(e) => setStyleNotes(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="font-medium text-fg">
                关联参考图（已选 {selectedAssetIds.length} 张）
              </label>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">最多 6 张；拖拽排序，首张为封面</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => uploadInputRef.current?.click()}
                  disabled={uploading > 0 || selectedAssetIds.length >= 6}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {uploading > 0 ? `上传中 ${doneCount}/${uploadTasks.length}…` : "上传图片"}
                </Button>
              </div>
            </div>
            <input
              ref={uploadInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="hidden"
              onChange={(e) => void handleUpload(e.target.files)}
            />

            {uploadTasks.length > 0 ? (
              <div className="space-y-1 rounded-lg border border-border/70 p-2">
                {uploadTasks.map((t, idx) => (
                  <div key={`${t.name}-${idx}`} className="flex items-center gap-2 text-[11px]">
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{t.name}</span>
                    {t.status === "error" ? (
                      <span className="shrink-0 font-medium text-danger">失败</span>
                    ) : (
                      <>
                        <div className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-border">
                          <div
                            className="h-full bg-primary transition-all"
                            style={{ width: `${t.pct}%` }}
                          />
                        </div>
                        <span className="w-9 shrink-0 text-right tabular-nums text-muted-foreground">
                          {t.status === "done" ? "完成" : `${t.pct}%`}
                        </span>
                      </>
                    )}
                  </div>
                ))}
              </div>
            ) : null}

            {selectedAssets.length > 0 ? (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={selectedAssetIds} strategy={rectSortingStrategy}>
                  <div className="flex gap-2 overflow-x-auto rounded-lg border border-dashed border-border/70 p-2">
                    {selectedAssets.map((asset, idx) => (
                      <SortableSelectedAsset
                        key={asset.id}
                        asset={asset}
                        index={idx}
                        isFirst={idx === 0}
                        onRemove={() => toggleAsset(asset.id)}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            ) : null}

            {loadingAssets ? (
              <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                正在加载账号图片资产...
              </div>
            ) : availableAssets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                还没有图片。点上方「上传图片」添加 IP 人物形象图片，或先在出图页生成成图后再来勾选。
              </div>
            ) : (
              <div
                ref={assetGridRef}
                className="grid max-h-48 grid-cols-4 gap-2 overflow-y-auto rounded-lg border border-border/70 p-2 sm:grid-cols-6"
              >
                {availableAssets.map((asset) => {
                  const isChecked = selectedAssetIds.includes(asset.id);
                  return (
                    <div
                      key={asset.id}
                      className={cn(
                        "group relative aspect-[3/4] cursor-zoom-in overflow-hidden rounded-md border transition-all",
                        isChecked
                          ? "border-primary ring-2 ring-primary/40 shadow-xs"
                          : "border-border/80 hover:border-fg/40 opacity-80 hover:opacity-100",
                      )}
                    >
                      <img
                        src={`/api/media/${asset.path}`}
                        alt={
                          asset.contentCode
                            ? `${asset.contentCode}${asset.page ? ` 第 ${asset.page} 页` : ""} 参考图`
                            : "参考图"
                        }
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                      <div className="absolute inset-x-0 bottom-0 bg-black/60 px-1 py-0.5 text-[10px] text-white backdrop-blur-xs truncate">
                        {asset.contentCode ? `${asset.contentCode} P${asset.page || ""}` : asset.id.slice(0, 8)}
                      </div>
                      <button
                        type="button"
                        aria-label={isChecked ? "取消选择该参考图" : "选择该参考图"}
                        aria-pressed={isChecked}
                        onClick={() => toggleAsset(asset.id)}
                        className={cn(
                          "absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full border shadow-xs transition",
                          isChecked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-white/80 bg-black/45 text-white hover:bg-black/65",
                        )}
                      >
                        {isChecked ? (
                          <span className="text-[10px] font-semibold leading-none">
                            {selectedAssetIds.indexOf(asset.id) + 1}
                          </span>
                        ) : (
                          <Plus className="h-3 w-3" />
                        )}
                      </button>
                      {isChecked && selectedAssetIds.indexOf(asset.id) > 0 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedAssetIds((prev) => [
                              asset.id,
                              ...prev.filter((id) => id !== asset.id),
                            ]);
                          }}
                          className="absolute top-1 left-1 rounded bg-black/60 px-1 py-0.5 text-[10px] leading-none text-white backdrop-blur-xs hover:bg-black/80"
                        >
                          设为封面
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? "保存中…" : isEditing ? "保存修改" : "确认新建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
