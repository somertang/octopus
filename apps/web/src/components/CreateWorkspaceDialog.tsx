import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { PlatformLogo } from "@/components/brand/PlatformLogo";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { WORKSPACE_COLOR_PRESETS, type Platform } from "@ws/shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useWorkspace } from "@/state/workspace";

const PLATFORM_OPTIONS = [
  { id: "xhs", label: "小红书", desc: "图文笔记" },
  { id: "wechat_mp", label: "微信公众号", desc: "深度长文" },
  { id: "undecided", label: "尚未确定平台", desc: "先建着" },
] as const;

const CODE_PREFIX_REGEX = /^[A-Za-z][A-Za-z0-9]{0,7}$/;

type ErrorField = "name" | "description" | "codePrefix" | "form";

function parseCreateAccountError(raw: string): { field: ErrorField; message: string } {
  // 服务端 ZodError 经 redact() 会序列化成 JSON issue 数组，优先提取可读 message 与字段
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = parsed[0] as { path?: unknown[]; message?: unknown };
      const msg = typeof first.message === "string" ? first.message : raw;
      const key = Array.isArray(first.path) ? String(first.path[0] ?? "") : "";
      if (key === "name") return { field: "name", message: msg };
      if (key === "description") return { field: "description", message: msg };
      if (key === "codePrefix") return { field: "codePrefix", message: msg };
      return { field: "form", message: msg };
    }
  } catch {
    // 非 JSON 则按普通中文错误文案归类
  }

  if (raw.includes("期号前缀") || raw.includes("codePrefix")) {
    return { field: "codePrefix", message: raw };
  }
  if (raw.includes("账号名称") || raw.includes("名称")) {
    return { field: "name", message: raw };
  }
  if (raw.includes("内容方向") || raw.includes("description")) {
    return { field: "description", message: raw };
  }
  return { field: "form", message: raw };
}

function focusById(id: string) {
  requestAnimationFrame(() => {
    document.getElementById(id)?.focus();
  });
}

/**
 * 新建平台账号。
 *
 * 旧的「新建视图工作区（custom tab）」分支已下线：在「空间 ⊃ 多平台账号」模型里，
 * 工作区只能是空间或账号，把某个路由存成页签既与左侧菜单重复，也造成「同一页面两个入口」。
 */
export function CreateWorkspaceDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { allAccounts, theme, refreshWorkspaces, spaces, currentSpace } = useWorkspace();
  const nav = useNavigate();

  const [platform, setPlatform] = useState<Platform>("xhs");
  const [name, setName] = useState("");
  const [ch, setCh] = useState("");
  const [description, setDescription] = useState("");
  const [codePrefix, setCodePrefix] = useState("");
  const [color, setColor] = useState<string>("indigo");
  const [copyFromId, setCopyFromId] = useState<string>("");
  const [workspaceId, setWorkspaceId] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  /** 字段级与表单级行内错误 */
  const [nameError, setNameError] = useState("");
  const [descriptionError, setDescriptionError] = useState("");
  const [codePrefixError, setCodePrefixError] = useState("");
  const [formError, setFormError] = useState("");

  /** 头像单字 / 期号前缀 / 强调色等对新手是噪音，默认收起 */
  const [showAdvanced, setShowAdvanced] = useState(false);
  /** 有未保存输入时拦截误关，弹窗顶部给一次确认机会 */
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const radioRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const samePlatformAccounts = useMemo(
    () => allAccounts.filter((a) => a.platform === platform),
    [allAccounts, platform],
  );

  const isDirty = Boolean(
    name.trim() || description.trim() || codePrefix.trim() || ch.trim() || copyFromId,
  );

  useEffect(() => {
    if (!open) return;
    setPlatform("xhs");
    setName("");
    setCh("");
    setDescription("");
    setCodePrefix("");
    setColor("indigo");
    setCopyFromId("");
    setWorkspaceId(currentSpace?.id ?? spaces[0]?.id ?? "");
    setShowAdvanced(false);
    setConfirmDiscard(false);
    setNameError("");
    setDescriptionError("");
    setCodePrefixError("");
    setFormError("");
  }, [open, currentSpace, spaces]);

  const clearErrors = () => {
    setNameError("");
    setDescriptionError("");
    setCodePrefixError("");
    setFormError("");
  };

  const onPlatformChange = (next: Platform) => {
    setPlatform(next);
    setColor("indigo");
    setCopyFromId("");
    setConfirmDiscard(false);
  };

  const handlePlatformKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx = -1;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      nextIdx = (idx + 1) % PLATFORM_OPTIONS.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + PLATFORM_OPTIONS.length) % PLATFORM_OPTIONS.length;
    }
    if (nextIdx < 0) return;
    e.preventDefault();
    const target = PLATFORM_OPTIONS[nextIdx];
    if (!target) return;
    onPlatformChange(target.id);
    radioRefs.current[target.id]?.focus();
  };

  const handleDialogOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true);
      return;
    }
    if (submitting) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onOpenChange(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearErrors();
    setConfirmDiscard(false);

    const trimmedName = name.trim();
    const trimmedDesc = description.trim();
    const trimmedPrefix = codePrefix.trim().toUpperCase();

    if (!trimmedName) {
      setNameError("请填写账号名称");
      focusById("account-name");
      return;
    }
    if (trimmedName.length > 40) {
      setNameError("账号名称最多 40 个字");
      focusById("account-name");
      return;
    }
    if (trimmedDesc.length > 200) {
      setDescriptionError("内容方向最多 200 个字");
      focusById("account-description");
      return;
    }
    if (trimmedPrefix && !CODE_PREFIX_REGEX.test(trimmedPrefix)) {
      setCodePrefixError("期号前缀需以字母开头，1-8 位字母或数字");
      setShowAdvanced(true);
      focusById("account-code-prefix");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.createAccount({
        name: trimmedName,
        platform,
        workspaceId: workspaceId || null,
        ch: ch.trim() || undefined,
        description: trimmedDesc || null,
        color: color || null,
        codePrefix: trimmedPrefix || undefined,
        copySpecsFromAccountId: copyFromId || null,
      });
      // 当前账号由 settings.lastAccount 驱动（旧工作区页签已下线），创建后直接切到新账号
      await api.patchSettings({ lastAccount: res.account.slug });
      await refreshWorkspaces();
      onOpenChange(false);
      void nav({ to: "/accounts" as never });
      toast.success(`已创建「${res.account.name}」，正在后台生成账号定位初稿…`);

      // 定位画像改为后台生成：不阻塞创建流程与弹窗关闭（模型慢时曾把用户卡住 30～45 秒）。
      // 生成完成后提示；失败也不影响账号本身，可稍后手动补。
      void api
        .bootstrapProfile(res.account.id)
        .then((boot) => {
          // 通知账号页自动刷新（若用户已经停在 /accounts，无需手动刷新即可看到画像）
          window.dispatchEvent(
            new CustomEvent("ws:account-profile-ready", {
              detail: { accountId: res.account.id, mode: boot.mode },
            }),
          );
          toast.success(
            boot.mode === "fallback"
              ? `「${res.account.name}」定位画像已生成通用骨架，建议到画像页改写`
              : `「${res.account.name}」账号定位初稿已生成，已自动同步到画像页`,
          );
        })
        .catch(() => {
          toast.error(`「${res.account.name}」定位画像未生成，可稍后在画像页手动新增`);
        });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const parsed = parseCreateAccountError(raw);
      if (parsed.field === "name") {
        setNameError(parsed.message);
        focusById("account-name");
      } else if (parsed.field === "description") {
        setDescriptionError(parsed.message);
        focusById("account-description");
      } else if (parsed.field === "codePrefix") {
        setCodePrefixError(parsed.message);
        setShowAdvanced(true);
        focusById("account-code-prefix");
      } else {
        setFormError(parsed.message);
      }
      toast.error(parsed.message);
    } finally {
      setSubmitting(false);
    }
  };

  const advancedSummary =
    samePlatformAccounts.length > 0
      ? "高级设置（复制已有配置、头像单字、前缀、强调色）"
      : "高级设置（头像单字、期号前缀、强调色）";

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[520px]">
        <DialogHeader className="shrink-0 border-b border-border/60 px-5 pt-5 pr-12 pb-4 sm:px-6 sm:pt-6">
          <DialogTitle>新建平台账号</DialogTitle>
          <DialogDescription>
            账号归属某个创作空间；同空间内的多平台账号共享热点、参考库、选题池与通用规范。
          </DialogDescription>
        </DialogHeader>

        {confirmDiscard ? (
          <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-attention/30 bg-attention-subtle px-5 py-2.5 text-xs text-attention-strong sm:px-6"
          >
            <span>已填写内容尚未保存，确定放弃并关闭吗？</span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDiscard(false)}
              >
                继续编辑
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => {
                  setConfirmDiscard(false);
                  onOpenChange(false);
                }}
              >
                放弃并关闭
              </Button>
            </div>
          </div>
        ) : null}

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          noValidate
        >
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
            {spaces.length > 1 ? (
              <div className="space-y-2">
                <label htmlFor="account-workspace" className="text-[13px] font-medium text-fg">
                  归属创作空间
                </label>
                <Select
                  id="account-workspace"
                  className="w-full"
                  value={workspaceId}
                  onChange={(e) => {
                    setWorkspaceId(e.target.value);
                    setConfirmDiscard(false);
                  }}
                >
                  {spaces.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}（{s.accounts.length} 个账号）
                    </option>
                  ))}
                </Select>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  默认落在当前空间；选错可在「平台账号」里改。
                </p>
              </div>
            ) : null}

            <div className="space-y-2">
              <span id="account-platform-label" className="block text-[13px] font-medium text-fg">
                想做什么内容
              </span>
              <div
                role="radiogroup"
                aria-labelledby="account-platform-label"
                className="grid gap-2"
              >
                {PLATFORM_OPTIONS.map((p, idx) => {
                  const selected = platform === p.id;
                  return (
                    <button
                      key={p.id}
                      ref={(el) => {
                        radioRefs.current[p.id] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => onPlatformChange(p.id)}
                      onKeyDown={(e) => handlePlatformKeyDown(e, idx)}
                      className={cn(
                        "flex min-h-12 items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-all outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                        selected
                          ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                          : "border-border bg-card hover:border-border/80",
                      )}
                    >
                      <PlatformLogo platform={p.id} />
                      <span className="text-sm font-medium text-fg">{p.label}</span>
                      <span className="ml-auto text-xs text-muted-foreground">{p.desc}</span>
                      <span
                        aria-hidden="true"
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
                          selected
                            ? "border-primary bg-primary"
                            : "border-muted-foreground/40 bg-transparent",
                        )}
                      >
                        {selected ? (
                          <span className="size-1.5 rounded-full bg-primary-foreground" />
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
              {platform === "undecided" ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  先按图文流程使用；确定平台后可在账号「编辑」里改。短视频暂不支持。
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <label htmlFor="account-name" className="text-[13px] font-medium text-fg">
                账号名称 <span className="text-danger">*</span>
              </label>
              <Input
                id="account-name"
                name="account-name"
                autoComplete="off"
                aria-required="true"
                aria-invalid={!!nameError}
                aria-describedby={nameError ? "account-name-error" : undefined}
                placeholder={
                  platform === "xhs"
                    ? "例如：美妆成分党"
                    : platform === "wechat_mp"
                      ? "例如：职场观察室"
                      : "例如：我的第一个账号"
                }
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setConfirmDiscard(false);
                  if (nameError) setNameError("");
                  if (formError) setFormError("");
                }}
              />
              {nameError ? (
                <p id="account-name-error" className="text-xs text-danger">
                  {nameError}
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <label htmlFor="account-description" className="text-[13px] font-medium text-fg">
                你主要做什么内容
              </label>
              <Input
                id="account-description"
                name="account-description"
                autoComplete="off"
                aria-invalid={!!descriptionError}
                aria-describedby={
                  descriptionError ? "account-description-error" : "account-description-help"
                }
                placeholder="例如：护肤成分拆解、超市避坑、职场情绪观察"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setConfirmDiscard(false);
                  if (descriptionError) setDescriptionError("");
                  if (formError) setFormError("");
                }}
              />
              {descriptionError ? (
                <p id="account-description-error" className="text-xs text-danger">
                  {descriptionError}
                </p>
              ) : (
                <p
                  id="account-description-help"
                  className="text-xs leading-relaxed text-muted-foreground"
                >
                  一句话就行，Agent 会据此判断选题和语气（不填也可创建，稍后可在画像页补充）。
                </p>
              )}
            </div>

            <div className="overflow-hidden rounded-lg border border-border/70">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                aria-expanded={showAdvanced}
                className="flex min-h-11 w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-[13px] text-muted-foreground transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>{advancedSummary}</span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 transition-transform",
                    showAdvanced && "rotate-180",
                  )}
                />
              </button>
              {showAdvanced ? (
                <div className="space-y-4 border-t border-border/70 p-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_104px]">
                    <div className="space-y-2">
                      <label htmlFor="account-code-prefix" className="text-[13px] font-medium text-fg">
                        期号前缀（可选）
                      </label>
                      <Input
                        id="account-code-prefix"
                        name="account-code-prefix"
                        autoComplete="off"
                        maxLength={8}
                        aria-invalid={!!codePrefixError}
                        aria-describedby={
                          codePrefixError ? "account-prefix-error" : "account-prefix-help"
                        }
                        placeholder={
                          platform === "wechat_mp" ? "自动分配（如 P2）" : "自动分配（如 EP2）"
                        }
                        value={codePrefix}
                        onChange={(e) => {
                          setCodePrefix(e.target.value.toUpperCase());
                          setConfirmDiscard(false);
                          if (codePrefixError) setCodePrefixError("");
                          if (formError) setFormError("");
                        }}
                      />
                      {codePrefixError ? (
                        <p id="account-prefix-error" className="text-xs text-danger">
                          {codePrefixError}
                        </p>
                      ) : (
                        <p id="account-prefix-help" className="text-xs text-muted-foreground">
                          仅字母和数字（字母开头，最多 8 位）
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <label htmlFor="account-ch" className="text-[13px] font-medium text-fg">
                        头像单字
                      </label>
                      <Input
                        id="account-ch"
                        name="account-ch"
                        autoComplete="off"
                        placeholder={name.trim().slice(0, 1) || "首字"}
                        maxLength={2}
                        value={ch}
                        onChange={(e) => {
                          setCh(e.target.value);
                          setConfirmDiscard(false);
                        }}
                      />
                    </div>
                  </div>

                  {samePlatformAccounts.length > 0 ? (
                    <div className="space-y-2">
                      <label htmlFor="account-copy-from" className="text-[13px] font-medium text-fg">
                        从其他账号复制配置
                      </label>
                      <Select
                        id="account-copy-from"
                        className="w-full"
                        value={copyFromId}
                        onChange={(e) => {
                          setCopyFromId(e.target.value);
                          setConfirmDiscard(false);
                        }}
                      >
                        <option value="">不复制，从空白开始</option>
                        {samePlatformAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            复制「{a.name}」的配置（{a.specsCount} 份）
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}

                  <div className="space-y-2">
                    <span id="account-color-label" className="block text-[13px] font-medium text-fg">
                      账号强调色
                    </span>
                    <div
                      role="radiogroup"
                      aria-labelledby="account-color-label"
                      className="flex flex-wrap gap-2"
                    >
                      {WORKSPACE_COLOR_PRESETS.map((preset) => {
                        const hex = theme === "dark" ? preset.dark : preset.light;
                        const selected = color === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setColor(preset.id)}
                            title={preset.label}
                            className={cn(
                              "flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              selected
                                ? "border-fg bg-card font-medium text-fg shadow-2xs"
                                : "border-border bg-bg/60 text-muted-foreground hover:text-fg",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: hex }}
                            />
                            <span>{preset.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            {formError ? (
              <div
                role="alert"
                className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {formError}
              </div>
            ) : null}
          </div>

          <DialogFooter className="mx-0 mb-0 shrink-0 px-5 py-4 sm:px-6">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleDialogOpenChange(false)}
              disabled={submitting}
            >
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "创建中…" : "创建账号"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
