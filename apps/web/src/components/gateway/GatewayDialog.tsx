import {
  type ModelGateway,
  type UpsertGatewayInput,
} from "@ws/shared";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Globe,
  LoaderCircle,
  Radio,
  Sparkles,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Input } from "@/components/ui";
import { CompactSelect } from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { GATEWAY_PRESETS, type GatewayPreset } from "./gateway-presets";

export interface GatewayDialogProps {
  gateway: ModelGateway | null;
  onClose: () => void;
  onSaved: (savedGatewayId?: string) => Promise<void> | void;
}

export function GatewayDialog({
  gateway,
  onClose,
  onSaved,
}: GatewayDialogProps) {
  const isEditing = Boolean(gateway);

  const [name, setName] = useState(gateway?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(gateway?.baseUrl ?? "http://127.0.0.1:3425/v1");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [protocol, setProtocol] = useState<"openai" | "anthropic">(
    gateway?.protocol ?? "openai",
  );
  const [requestProtocol, setRequestProtocol] = useState<
    "chat_completions" | "responses"
  >(gateway?.requestProtocol ?? "chat_completions");
  const [note, setNote] = useState(gateway?.note ?? "");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; baseUrl?: string }>({});

  // 测试状态与结果
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs?: number;
    count?: number;
    models?: string[];
    message?: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);

  // 格式化 URL，自动补齐 http/https
  const normalizeUrl = (raw: string): string => {
    let u = raw.trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) {
      u = `http://${u}`;
    }
    return u;
  };

  const handleApplyPreset = (preset: GatewayPreset) => {
    setName(preset.name);
    setBaseUrl(preset.baseUrl);
    setProtocol(preset.protocol);
    setRequestProtocol(preset.requestProtocol);
    setNote(preset.note);
    setTestResult(null);
    setFieldErrors({});
    toast.info(`已套用「${preset.label}」预设`);
  };

  const handleTestConnection = async () => {
    const cleanUrl = normalizeUrl(baseUrl);
    if (!cleanUrl) {
      setFieldErrors((s) => ({ ...s, baseUrl: "请填写网关地址" }));
      return;
    }
    setFieldErrors((s) => ({ ...s, baseUrl: undefined }));
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testGateway({
        id: gateway?.id,
        baseUrl: cleanUrl,
        apiKey: apiKey.trim() || undefined,
      });
      setTestResult(res);
      if (res.ok) {
        toast.success(`网关连通成功 (${res.latencyMs}ms)`);
      } else {
        toast.error(`连接失败：${res.message ?? "未知错误"}`);
      }
    } catch {
      const msg = "连接失败，请检查网关地址、协议与密钥后重试";
      setTestResult({ ok: false, latencyMs: 0, message: msg });
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanUrl = normalizeUrl(baseUrl);

    const nextErrors: { name?: string; baseUrl?: string } = {};
    if (!cleanName) nextErrors.name = "请填写网关名称";
    if (!cleanUrl) nextErrors.baseUrl = "请填写网关地址";
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      const body: UpsertGatewayInput = {
        id: gateway?.id,
        name: cleanName,
        baseUrl: cleanUrl,
        protocol: protocol as "openai" | "anthropic",
        requestProtocol: requestProtocol as "chat_completions" | "responses",
        note: note.trim() || null,
      };
      if (apiKey.trim()) {
        body.apiKey = apiKey.trim();
      }
      const res = await api.saveGateway(body);
      toast.success(isEditing ? "网关已更新" : "网关添加成功");
      await onSaved(res.gateway?.id);
    } catch {
      toast.error("保存网关失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Globe className="h-4 w-4" />
            </div>
            <div>
              <DialogTitle>{isEditing && gateway ? `编辑网关 · ${gateway.name}` : "添加新网关"}</DialogTitle>
              <DialogDescription className="text-xs">
                配置兼容 OpenAI 的模型服务接入点，支持本地端点或第三方聚合中转。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* 预设推荐（仅在新建网关时显示） */}
        {!isEditing ? (
          <div className="rounded-lg border border-border/80 bg-bg/50 p-2.5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              <span>快速套用常用服务商预设</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {GATEWAY_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleApplyPreset(preset)}
                  className="rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-fg shadow-2xs transition hover:border-primary/50 hover:bg-accent hover:text-accent-foreground active:scale-[0.98]"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="space-y-3.5 text-sm">
          {/* 网关名称 */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-fg" htmlFor="gw-dialog-name">
              网关名称 <span className="text-destructive">*</span>
            </label>
            <Input
              id="gw-dialog-name"
              value={name}
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? "gw-name-error" : undefined}
              onChange={(e) => {
                setName(e.target.value);
                if (e.target.value.trim()) setFieldErrors((s) => ({ ...s, name: undefined }));
              }}
              placeholder="例如：magpie 或 siliconflow"
            />
            {fieldErrors.name ? (
              <p id="gw-name-error" role="alert" className="text-xs text-danger">{fieldErrors.name}</p>
            ) : null}
          </div>

          {/* 网关地址 */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-fg" htmlFor="gw-dialog-url">
              网关地址 (Base URL) <span className="text-destructive">*</span>
            </label>
            <Input
              id="gw-dialog-url"
              value={baseUrl}
              aria-invalid={Boolean(fieldErrors.baseUrl)}
              aria-describedby={fieldErrors.baseUrl ? "gw-url-error" : undefined}
              onChange={(e) => {
                setBaseUrl(e.target.value);
                setTestResult(null);
                if (e.target.value.trim()) setFieldErrors((s) => ({ ...s, baseUrl: undefined }));
              }}
              onBlur={() => setBaseUrl((v) => normalizeUrl(v))}
              placeholder="http://127.0.0.1:3425/v1"
              className="font-mono text-xs"
            />
            {fieldErrors.baseUrl ? (
              <p id="gw-url-error" role="alert" className="text-xs text-danger">{fieldErrors.baseUrl}</p>
            ) : null}
            <p className="text-[11px] text-muted-foreground">
              末尾需包含版本路径（如 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">/v1</code>）。
            </p>
          </div>

          {/* API 密钥 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-medium text-fg" htmlFor="gw-dialog-key">
                API 密钥 (API Key)
              </label>
              {isEditing && gateway?.hasApiKey ? (
                <span className="text-[11px] font-medium text-success-foreground">
                  ✓ 本地已保存密钥
                </span>
              ) : null}
            </div>
            <div className="relative">
              <Input
                id="gw-dialog-key"
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setTestResult(null);
                }}
                placeholder={
                  isEditing && gateway?.hasApiKey
                    ? "留空保持原密钥不变，输入新值将覆盖"
                    : "sk-…"
                }
                className="pr-10 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? "隐藏密钥" : "显示密钥"}
                aria-pressed={showKey}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground transition hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
                title={showKey ? "隐藏密钥" : "显示明文"}
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              密钥仅安全保存在服务端本地持久化配置中，不会在前端暴露。
            </p>
          </div>

          {/* 连通性测试区（就地只读检测） */}
          <div className="rounded-lg border border-border/80 bg-card p-3 shadow-2xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-fg">连通性与模型探测</span>
                {testResult?.ok ? (
                  <Badge className="bg-success-subtle text-success-strong">
                    连通正常 · {testResult.latencyMs}ms
                  </Badge>
                ) : testResult && !testResult.ok ? (
                  <Badge className="bg-destructive/15 text-destructive">连接失败</Badge>
                ) : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={testing || !baseUrl.trim()}
                onClick={() => void handleTestConnection()}
                className="h-7 text-xs font-medium"
              >
                {testing ? (
                  <>
                    <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    探测中…
                  </>
                ) : (
                  <>
                    <Radio className="mr-1.5 h-3.5 w-3.5" />
                    测试连接
                  </>
                )}
              </Button>
            </div>

            {testResult ? (
              <div
                className={cn(
                  "mt-2.5 rounded-md p-2.5 text-xs transition-colors",
                  testResult.ok
                    ? "border border-success/30 bg-success-subtle/50 text-fg"
                    : "border border-destructive/30 bg-destructive/10 text-destructive",
                )}
              >
                {testResult.ok ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 font-medium text-success-strong">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>{testResult.message}</span>
                    </div>
                    {testResult.models && testResult.models.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1 pt-1">
                        <span className="text-[11px] text-muted-foreground">发现模型示例：</span>
                        {testResult.models.map((m) => (
                          <span
                            key={m}
                            className="rounded border border-border/60 bg-bg/80 px-1.5 py-0.5 font-mono text-[10px] text-fg"
                          >
                            {m}
                          </span>
                        ))}
                        {testResult.count && testResult.count > testResult.models.length ? (
                          <span className="text-[10px] text-muted-foreground">
                            等共 {testResult.count} 个
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex items-start gap-1.5">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>
                      <div className="font-medium">未能连接到网关</div>
                      <div className="mt-0.5 opacity-90">{testResult.message}</div>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          {/* 高级选项折叠 */}
          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded px-0.5 py-0.5 text-xs font-medium text-muted-foreground transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>高级协议与备注设置</span>
              {showAdvanced ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {showAdvanced ? (
              <div className="mt-2 space-y-3 rounded-lg border border-border bg-bg/40 p-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-fg">
                      <span className="block">API 协议格式</span>
                      <CompactSelect
                        ariaLabel="API 协议格式"
                        size="full"
                        value={protocol}
                        onValueChange={(v) => setProtocol(v as "openai" | "anthropic")}
                        className="mt-0 h-9 rounded-md bg-card"
                        items={[
                          { value: "openai", label: "OpenAI 格式 (标准)" },
                          { value: "anthropic", label: "Anthropic 格式" },
                        ]}
                      />
                    </label>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-fg">
                      <span className="block">端点协议</span>
                      <CompactSelect
                        ariaLabel="端点协议"
                        size="full"
                        value={requestProtocol}
                        onValueChange={(v) =>
                          setRequestProtocol(v as "chat_completions" | "responses")
                        }
                        disabled={protocol === "anthropic"}
                        className="mt-0 h-9 rounded-md bg-card"
                        items={[
                          { value: "chat_completions", label: "Chat Completions" },
                          { value: "responses", label: "Responses" },
                        ]}
                      />
                    </label>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-fg" htmlFor="gw-dialog-note">
                    网关备注说明
                  </label>
                  <Input
                    id="gw-dialog-note"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="例如：团队私有聚合网关，供出图出文使用"
                  />
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button onClick={() => void handleSave()} disabled={saving}>
            {saving ? (
              <>
                <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                保存中…
              </>
            ) : (
              "保存网关"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
