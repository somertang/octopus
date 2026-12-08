import { useCallback, useEffect, useState } from "react";
import { Download, GitCompareArrows, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card, Input, Select } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  api,
  type AdaptationDto,
  type AdaptationReadinessDto,
  type PlatformRuleDto,
  type WorkRevisionDto,
} from "@/lib/api";
import { describeRequestFailure } from "@/lib/request-error";
import { useWorkspace } from "@/state/workspace";

/** 不把原始 JSON / \u 转义 / 英文栈直接展示给用户。 */
function formatUserError(error: unknown, fallback: string): string {
  const raw = describeRequestFailure(error).trim();
  if (!raw) return fallback;
  if (/^[[{]|[\\]u[0-9a-fA-F]{4}|\bat\s+\S+\s*\(|\n\s*at\s|^(TypeError|Error|HTTP\s*\d+)/i.test(raw)) {
    return fallback;
  }
  return raw;
}

const PLATFORM_LABELS: Record<string, string> = {
  xhs: "小红书",
  wechat_mp: "微信公众号",
  douyin: "抖音",
  toutiao: "今日头条",
};

const RULE_TONE: Record<string, "success" | "attention" | "muted" | "danger"> = {
  verified: "success",
  unverified: "attention",
  unsupported: "danger",
};

const RULE_LABEL: Record<string, string> = {
  verified: "规则已核实",
  unverified: "规则未核实",
  unsupported: "明确不支持",
};

export function AdaptationPanel({
  workId,
  workspaceId,
  revisions,
  disabled = false,
}: {
  workId: string;
  workspaceId?: string;
  revisions: WorkRevisionDto[];
  /** 回退（只读保全）态下不可新建或改写适配稿（A12） */
  disabled?: boolean;
}) {
  const { currentSpace } = useWorkspace();
  const spaceAccounts = currentSpace?.accounts ?? [];
  const [rules, setRules] = useState<PlatformRuleDto[]>([]);
  const [list, setList] = useState<AdaptationDto[]>([]);
  const [current, setCurrent] = useState<AdaptationDto | null>(null);
  const [currentRule, setCurrentRule] = useState<PlatformRuleDto | null>(null);
  const [readiness, setReadiness] = useState<AdaptationReadinessDto | null>(null);
  const [revisionId, setRevisionId] = useState("");
  const [ruleId, setRuleId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [mediaRefsText, setMediaRefsText] = useState("");
  const [diff, setDiff] = useState<{
    master: { title: string; markdown: string };
    target: { title: string; summary: string; markdown: string };
    changed: { title: boolean; body: boolean; summary: boolean };
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);

  function parseListInput(raw: string) {
    return raw
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function applyDetail(detail: {
    adaptation: AdaptationDto;
    rule: PlatformRuleDto;
    readiness?: AdaptationReadinessDto;
  }) {
    setCurrent(detail.adaptation);
    setCurrentRule(detail.rule);
    setReadiness(detail.readiness ?? null);
    setAccountId(detail.adaptation.accountId ?? "");
    setTitle(detail.adaptation.title);
    setSummary(detail.adaptation.summary);
    setBody(detail.adaptation.body);
    try {
      const parsedTags = JSON.parse(detail.adaptation.tags || "[]") as string[];
      setTagsText(Array.isArray(parsedTags) ? parsedTags.join(", ") : "");
    } catch {
      setTagsText("");
    }
    try {
      const parsedRefs = JSON.parse(detail.adaptation.mediaRefs || "[]") as string[];
      setMediaRefsText(Array.isArray(parsedRefs) ? parsedRefs.join(", ") : "");
    } catch {
      setMediaRefsText("");
    }
  }

  const load = useCallback(async () => {
    if (!workspaceId) return;
    const [{ rules }, { adaptations }] = await Promise.all([
      api.platformRules(),
      api.workAdaptations(workId, workspaceId),
    ]);
    setRules(rules);
    setList(adaptations);
    setRuleId((prev) => prev || rules[0]?.id || "");
    setRevisionId((prev) => prev || revisions[0]?.id || "");
  }, [workId, workspaceId, revisions]);

  useEffect(() => {
    setLoading(true);
    void load()
      .catch((err) => setError(formatUserError(err, "适配信息读取失败，请重试")))
      .finally(() => setLoading(false));
  }, [load]);

  // 已有适配稿时自动展开第一条：否则就绪警示（规则未核实 / 账号条件 / 缺成片成音）
  // 藏在折叠条目里，用户看不到「当前不可宣称可投」的结论。
  useEffect(() => {
    if (!workspaceId || current || list.length === 0) return;
    void select(list[0]!.id).catch(() => {
      /* 读取失败已在 select 内提示 */
    });
    // 仅在首次拿到列表时触发一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, current, workspaceId]);

  async function select(id: string) {
    if (!workspaceId) return;
    setBusy("select");
    setError("");
    setDiff(null);
    try {
      const detail = await api.adaptation(id, workspaceId);
      applyDetail(detail);
      setMissing(detail.readiness?.missing ?? []);
    } catch (err) {
      setError(formatUserError(err, "读取适配稿失败，请重试"));
    } finally {
      setBusy(null);
    }
  }

  async function create() {
    if (!workspaceId) return;
    if (!revisionId || !ruleId) {
      setError("先选择母稿版本与适配目标。");
      return;
    }
    setBusy("create");
    setError("");
    try {
      const detail = await api.createAdaptation(workId, {
        revisionId,
        ruleId,
        accountId: accountId || null,
        workspace: workspaceId,
      });
      await load();
      applyDetail(detail);
      setMissing(detail.readiness?.missing ?? []);
      setDiff(null);
      toast.success("已创建适配稿，母稿未被修改");
    } catch (err) {
      setError(formatUserError(err, "创建适配稿失败，请重试"));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!current || !workspaceId) return;
    setBusy("save");
    setError("");
    try {
      const detail = await api.patchAdaptation(current.id, {
        title,
        summary,
        body,
        tags: parseListInput(tagsText),
        mediaRefs: parseListInput(mediaRefsText),
        accountId: accountId || null,
        workspace: workspaceId,
      });
      applyDetail(detail);
      await load();
      toast.success("适配稿已保存");
    } catch (err) {
      setError(formatUserError(err, "保存失败，请重试"));
    } finally {
      setBusy(null);
    }
  }

  /**
   * 切换目标账号：立即写回并重算就绪状态（A04）。
   * 后端 updateAdaptation 支持 accountId，返回体自带新的 readiness，
   * 因此跨平台 / 条件未知等结论不会停留在上一次的取值。
   */
  async function changeAccount(nextAccountId: string) {
    const previousAccountId = accountId;
    setAccountId(nextAccountId);
    if (!current || !workspaceId) return;
    setBusy("account");
    setError("");
    try {
      const detail = await api.patchAdaptation(current.id, {
        accountId: nextAccountId || null,
        workspace: workspaceId,
      });
      applyDetail(detail);
      setMissing(detail.readiness?.missing ?? []);
    } catch (err) {
      // 下拉已显示新值，但服务端仍是旧值；必须回滚，避免后续结论错乱。
      setAccountId(previousAccountId);
      setError(formatUserError(err, "切换目标账号失败，请重试"));
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!current || !workspaceId) return;
    setBusy("confirm");
    setError("");
    try {
      const detail = await api.confirmAdaptation(current.id, workspaceId);
      applyDetail(detail);
      await load();
      toast.success("适配稿已确认");
    } catch (err) {
      setError(formatUserError(err, "确认失败，请重试"));
    } finally {
      setBusy(null);
    }
  }

  async function toggleDiff() {
    if (!current || !workspaceId) return;
    if (diff) {
      setDiff(null);
      return;
    }
    setBusy("diff");
    setError("");
    try {
      const res = await api.adaptationDiff(current.id, workspaceId);
      setDiff(res);
    } catch (err) {
      setError(formatUserError(err, "差异对比读取失败，请重试"));
    } finally {
      setBusy(null);
    }
  }

  async function exportPkg() {
    if (!current || !workspaceId) return;
    setBusy("export");
    setError("");
    try {
      const result = await api.exportAdaptation(current.id, workspaceId);
      setMissing(result.missing);
      await select(current.id);
      const imageHint = result.packagedImages?.length
        ? `，含 ${result.packagedImages.length} 张图片`
        : "，未包含图片";
      toast.success(
        `${result.reused ? "已有相同适配包，已复用" : "已导出"} ${result.fileName}${imageHint}`,
      );
    } catch (err) {
      setError(formatUserError(err, "导出失败，请重试"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="mt-4 space-y-3 rounded-lg p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">平台适配</h2>
        <span className="text-xs text-muted-foreground">适配稿只改目标副本，不动母稿</span>
      </div>

      {loading && (
        <p role="status" className="text-xs text-muted-foreground">
          正在读取平台规则与适配稿…
        </p>
      )}

      {error && (
        <p role="alert" className="rounded-md border border-danger/40 bg-danger/5 p-2 text-sm text-danger [overflow-wrap:anywhere]">
          {error}
        </p>
      )}

      {list.length > 0 && (
        <ul className="divide-y divide-border">
          {list.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <button
                type="button"
                className="flex min-w-0 flex-wrap items-center gap-2 text-left"
                onClick={() => void select(item.id)}
              >
                <span className="text-sm font-medium">
                  {PLATFORM_LABELS[item.platform] ?? item.platform} · {item.contentType}
                </span>
                <Badge tone={item.status === "confirmed" ? "success" : "acct"}>
                  {item.status === "confirmed" ? "已确认" : "草稿"}
                </Badge>
                {item.packageId && <Badge tone="muted">已导出适配包</Badge>}
              </button>
              <span className="text-xs text-muted-foreground">{item.title || "未命名"}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
        <div>
          <label htmlFor="adapt-revision" className="block text-xs font-medium text-muted-foreground">
            母稿版本
          </label>
          <Select
            id="adapt-revision"
            className="mt-1 w-full"
            value={revisionId}
            onChange={(e) => setRevisionId(e.target.value)}
          >
            {revisions.map((rev) => (
              <option key={rev.id} value={rev.id}>
                v{rev.revisionNo} · {rev.title || "未命名"}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="adapt-rule" className="block text-xs font-medium text-muted-foreground">
            适配目标
          </label>
          <Select
            id="adapt-rule"
            className="mt-1 w-full"
            value={ruleId}
            onChange={(e) => setRuleId(e.target.value)}
          >
            {rules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {PLATFORM_LABELS[rule.platform] ?? rule.platform} · {rule.contentType}（
                {RULE_LABEL[rule.status] ?? rule.status}）
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="adapt-account" className="block text-xs font-medium text-muted-foreground">
            目标账号（可选）
          </label>
          <Select
            id="adapt-account"
            className="mt-1 w-full"
            value={accountId}
            disabled={busy === "account" || busy === "select"}
            onChange={(e) => void changeAccount(e.target.value)}
          >
            <option value="">不指定账号（条件未知）</option>
            {spaceAccounts.map((acct) => (
              <option key={acct.id} value={acct.id}>
                {acct.name}（{PLATFORM_LABELS[acct.platform] ?? acct.platform} ·{" "}
                {acct.status === "active" ? "可用" : "已停用"}）
              </option>
            ))}
          </Select>
        </div>
        <div className="flex items-end">
          <Button
            id="adapt-create"
            variant="outline"
            type="button"
            disabled={disabled || !!busy || revisions.length === 0 || rules.length === 0}
            onClick={() => void create()}
          >
            {busy === "create" ? "创建中…" : "新建适配稿"}
          </Button>
        </div>
      </div>
      {revisions.length === 0 || rules.length === 0 ? (
        <p role="status" className="text-xs leading-5 text-muted-foreground">
          新建适配稿前需：{revisions.length === 0 ? "先定稿母稿" : "母稿已定稿"}、
          {rules.length === 0 ? "配置平台规则" : "平台规则已就绪"}。
        </p>
      ) : null}

      {current && (
        <div className="space-y-2 rounded-md border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={RULE_TONE[currentRule?.status ?? "unverified"] ?? "muted"}>
              {RULE_LABEL[currentRule?.status ?? "unverified"] ?? currentRule?.status}
            </Badge>
            {readiness && (
              <Badge
                tone={
                  readiness.accountStatus === "satisfied"
                    ? "success"
                    : readiness.accountStatus === "unsatisfied"
                      ? "danger"
                      : "attention"
                }
              >
                {readiness.accountStatus === "satisfied"
                  ? "账号条件满足"
                  : readiness.accountStatus === "unsatisfied"
                    ? "账号条件不满足"
                    : "账号条件未知"}
              </Badge>
            )}
            <span className="text-xs text-muted-foreground">
              来源：{currentRule?.source || "待核验"} · 版本 {currentRule?.version}
            </span>
          </div>

          {readiness && readiness.reasons.length > 0 && (
            <div className="rounded-md border border-attention/40 bg-attention-subtle p-2 text-xs leading-5 text-attention-strong">
              <p className="font-medium">当前不可宣称可投（不发起平台提交，仍可导出通用/适配包）：</p>
              <ul className="mt-1 space-y-0.5">
                {readiness.reasons.map((reason) => (
                  <li key={reason}>· {reason}</li>
                ))}
              </ul>
            </div>
          )}

          {readiness && (readiness.warnings?.length ?? 0) > 0 && (
            <div className="rounded-md border border-border bg-surface-muted/40 p-2 text-xs leading-5 text-muted-foreground">
              <p className="font-medium text-fg">合规与表达提示（不阻断导出，建议自检）：</p>
              <ul className="mt-1 space-y-0.5">
                {readiness.warnings?.map((warn) => (
                  <li key={warn}>· {warn}</li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <label htmlFor="adapt-title" className="block text-xs font-medium text-muted-foreground">
              适配标题
            </label>
            <Input
              id="adapt-title"
              className="mt-1"
              value={title}
              disabled={disabled || current.status === "confirmed" || busy === "save"}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="adapt-summary" className="block text-xs font-medium text-muted-foreground">
              摘要（可选）
            </label>
            <Input
              id="adapt-summary"
              className="mt-1"
              value={summary}
              disabled={disabled || current.status === "confirmed" || busy === "save"}
              onChange={(e) => setSummary(e.target.value)}
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="adapt-tags" className="block text-xs font-medium text-muted-foreground">
                平台标签（逗号分隔，可选）
              </label>
              <Input
                id="adapt-tags"
                className="mt-1"
                value={tagsText}
                placeholder="如：科普, 省钱技巧"
                disabled={disabled || current.status === "confirmed" || busy === "save"}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="adapt-media-refs" className="block text-xs font-medium text-muted-foreground">
                媒体顺序引用（逗号分隔，可选）
              </label>
              <Input
                id="adapt-media-refs"
                className="mt-1"
                value={mediaRefsText}
                placeholder="如：page-1, page-2"
                disabled={disabled || current.status === "confirmed" || busy === "save"}
                onChange={(e) => setMediaRefsText(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label htmlFor="adapt-body" className="block text-xs font-medium text-muted-foreground">
              目标正文（Markdown）
            </label>
            <textarea
              id="adapt-body"
              className="mt-1 min-h-56 w-full rounded-md border border-border bg-card px-3 py-2 font-mono text-sm leading-6 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
              value={body}
              disabled={disabled || current.status === "confirmed" || busy === "save"}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              id="adapt-save"
              variant="outline"
              type="button"
              disabled={disabled || !!busy || current.status === "confirmed"}
              onClick={() => void save()}
            >
              {busy === "save" ? "保存中…" : "保存适配稿"}
            </Button>
            <Button
              id="adapt-diff"
              variant="outline"
              type="button"
              disabled={!!busy}
              onClick={() => void toggleDiff()}
            >
              <GitCompareArrows className="mr-1 size-4" aria-hidden />
              {diff ? "收起母稿差异" : "查看与母稿差异"}
            </Button>
            <Button
              id="adapt-confirm"
              variant="outline"
              type="button"
              disabled={disabled || !!busy || current.status === "confirmed"}
              onClick={() => setConfirmOpen(true)}
            >
              {busy === "confirm" ? "确认中…" : "确认适配稿"}
            </Button>
            <Button
              id="adapt-export"
              variant="primary"
              type="button"
              disabled={!!busy || current.status !== "confirmed"}
              onClick={() => void exportPkg()}
            >
              {busy === "export" ? (
                <>
                  <Loader2 className="mr-1 size-4 animate-spin" aria-hidden />
                  导出中…
                </>
              ) : (
                <>
                  <Send className="mr-1 size-4" aria-hidden />
                  导出适配包
                </>
              )}
            </Button>
            {current.packageId && (
              <a
                href={api.adaptationDownloadUrl(current.id, workspaceId)}
                className="inline-flex items-center gap-1 self-center text-sm text-primary underline underline-offset-4"
              >
                <Download className="size-4" aria-hidden />
                下载适配包
              </a>
            )}
          </div>

          {diff && (
            <div className="grid gap-3 rounded-md border border-border bg-surface-muted/40 p-3 text-xs sm:grid-cols-2">
              <div className="min-w-0">
                <p className="font-medium text-muted-foreground">母稿快照（{diff.master.title || "未命名"}）</p>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-border bg-card p-2 font-mono">
                  {diff.master.markdown}
                </pre>
              </div>
              <div className="min-w-0">
                <p className="font-medium text-muted-foreground">
                  适配目标稿（{diff.target.title || "未命名"}
                  {diff.changed.title || diff.changed.body || diff.changed.summary ? " · 已修改" : " · 与母稿一致"}）
                </p>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-border bg-card p-2 font-mono">
                  {diff.target.markdown}
                </pre>
              </div>
            </div>
          )}

          {missing.length > 0 && !readiness && (
            <ul className="rounded-md border border-attention/40 bg-attention-subtle p-2 text-xs leading-5 text-attention-strong">
              {missing.map((item) => (
                <li key={item}>· {item}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title="确认适配稿"
        description="确认后该适配稿将锁定，不能再修改标题、正文与标签；如需调整，只能新建一份适配稿。确认不可逆，是否继续？"
        confirmText="确认锁定"
        onConfirm={() => {
          setConfirmOpen(false);
          void confirm();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </Card>
  );
}
