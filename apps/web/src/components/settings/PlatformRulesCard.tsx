import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card, Input } from "@/components/ui";
import { api, type PlatformRuleDto } from "@/lib/api";

/**
 * 平台适配规则管理（堵点 3）。
 *
 * 背景：重置工作台会清空 platform_rules，而默认规则只在**服务启动时**补种，
 * 重置后不重启就会出现「适配目标下拉为空、按钮永久灰显」且无任何提示。
 * 这里给用户自助入口：查看现有规则、一键恢复默认、按平台+投稿类型新增/覆盖规则。
 * 后端 GET/POST /api/platform-rules 已存在，本组件只做界面与状态。
 */
export function PlatformRulesCard() {
  const [rules, setRules] = useState<PlatformRuleDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [platform, setPlatform] = useState("xhs");
  const [contentType, setContentType] = useState("图文笔记");
  const [requiredFields, setRequiredFields] = useState("title, content");
  const [requiredOutputs, setRequiredOutputs] = useState("images");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await api.platformRules();
      setRules(r.rules);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const restoreDefaults = async () => {
    setBusy(true);
    try {
      // 三条默认规则来自 core 的 DEFAULT_RULES：公众号 news / newspic + 小红书图文笔记
      const seeds = [
        {
          platform: "wechat_mp",
          contentType: "图文（news）",
          version: "v2026-12-04",
          requiredOutputs: ["content", "thumb_media_id"],
          requiredFields: ["title", "content"],
          status: "verified" as const,
          source: "微信开放文档「新增草稿」",
          verifiedAt: "2026-12-04",
        },
        {
          platform: "wechat_mp",
          contentType: "图片消息（newspic）",
          version: "v2026-12-04",
          requiredOutputs: ["image_list"],
          requiredFields: ["title", "image_list"],
          status: "verified" as const,
          source: "微信开放文档「新增草稿」newspic 分支",
          verifiedAt: "2026-12-04",
        },
        {
          platform: "xhs",
          contentType: "图文笔记",
          version: "v2026-12-04",
          requiredOutputs: ["images"],
          requiredFields: ["title", "content"],
          status: "unverified" as const,
          source: "第三方 xiaohongshu-mcp README（非官方，待核验）",
          verifiedAt: null,
        },
      ];
      for (const seed of seeds) await api.upsertPlatformRule(seed);
      toast.success("已恢复 3 条默认适配规则");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "恢复默认规则失败");
    } finally {
      setBusy(false);
    }
  };

  const addRule = async () => {
    if (!platform.trim() || !contentType.trim()) {
      toast.error("请填写平台与投稿类型");
      return;
    }
    setBusy(true);
    try {
      await api.upsertPlatformRule({
        platform: platform.trim(),
        contentType: contentType.trim(),
        version: "v0",
        requiredOutputs: requiredOutputs.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        requiredFields: requiredFields.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        status: "unverified",
        source: "手动添加（待核验）",
        verifiedAt: null,
      });
      toast.success("规则已保存");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存规则失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 font-medium text-fg">
            <ShieldCheck className="size-4" />
            平台适配规则
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            适配目标是按这里的规则生成的。重置工作台会清空规则——若「新建适配稿」的下拉为空，点「恢复默认」即可，无需重启服务。
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading || busy}>
          <RefreshCw className="size-3.5" />
          刷新
        </Button>
      </div>

      {error ? (
        <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 p-2 text-xs text-danger">
          读取失败：{error} <button type="button" className="underline" onClick={() => void load()}>重试</button>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {loading ? (
          <span className="text-xs text-muted-foreground">加载中…</span>
        ) : rules.length === 0 ? (
          <span className="text-xs text-attention-strong">
            当前没有规则，适配功能不可用。点「恢复默认规则」或手动添加。
          </span>
        ) : (
          rules.map((r) => (
            <Badge key={r.id} tone={r.status === "verified" ? "success" : "muted"}>
              {r.platform} · {r.contentType} · {r.version}
            </Badge>
          ))
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          平台
          <Input value={platform} onChange={(e) => setPlatform(e.target.value)} className="w-28" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          投稿类型
          <Input value={contentType} onChange={(e) => setContentType(e.target.value)} className="w-32" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          必填字段（逗号分隔）
          <Input value={requiredFields} onChange={(e) => setRequiredFields(e.target.value)} className="w-40" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          所需产物（逗号分隔）
          <Input value={requiredOutputs} onChange={(e) => setRequiredOutputs(e.target.value)} className="w-32" />
        </label>
        <Button size="sm" onClick={() => void addRule()} disabled={busy}>添加 / 覆盖</Button>
        <Button variant="outline" size="sm" onClick={() => void restoreDefaults()} disabled={busy}>
          恢复默认规则
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        新增规则默认为「未核验」，仅用于约束适配产物，不会自动宣称可发布。
      </p>
    </Card>
  );
}
