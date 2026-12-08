import { useState } from "react";
import { toast } from "sonner";
import { Clipboard, Eraser, FileText, ShieldCheck, Wand2 } from "lucide-react";
import { Badge, Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { api, type RenderLayoutResult } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";

/** 不把原始 JSON / HTTP 状态码 / 英文栈暴露给用户 */
function formatError(e: unknown, fallback = "排版失败，请稍后重试"): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]" || text.startsWith("{") || text.startsWith("[")) {
    return fallback;
  }
  return text;
}

/**
 * 公众号排版（临时排版，不落库）。
 *
 * 与「内容页 → 公众号排版」的区别：这里不绑定内容期次、不读草稿、不落库。
 * 只做「粘贴任意文章 → 按当前账号主题排成全内联 HTML → 复制走」。
 */
export function MpFormatPage() {
  const { account, currentPlatform, currentAccount, currentSpace } = useWorkspace();
  // 全空间常驻：当前不是公众号账号时，自动使用本空间的公众号账号渲染主题；
  // 空间内确实没有公众号账号时退回当前账号主题（排版本身不落库，可直接使用）。
  const spaceMpAccount = currentSpace?.accounts.find(
    (a) => a.platform === "wechat_mp" && a.status === "active",
  );
  const targetAccount =
    currentPlatform === "wechat_mp" ? account : (spaceMpAccount?.slug ?? account);
  const [markdown, setMarkdown] = useState("");
  const [result, setResult] = useState<RenderLayoutResult | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const render = async () => {
    const text = markdown.trim();
    if (!text) {
      toast.error("先粘贴要排版的正文");
      return;
    }
    setBusy(true);
    setRenderError(null);
    try {
      const r = await api.renderTempLayout({ markdown: text, account: targetAccount });
      setResult(r);
      toast.success("已生成排版预览");
    } catch (e) {
      // 失败时清掉旧预览：否则旧结果仍标着「可安全粘贴」，容易被误复制。
      setResult(null);
      setRenderError(formatError(e));
    } finally {
      setBusy(false);
    }
  };

  const copyRich = async () => {
    if (!result) return;
    try {
      if (navigator.clipboard && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([result.html], { type: "text/html" }),
            "text/plain": new Blob([result.html.replace(/<[^>]+>/g, "")], {
              type: "text/plain",
            }),
          }),
        ]);
        toast.success("已复制带样式的正文，去公众号后台粘贴");
        return;
      }
      await navigator.clipboard.writeText(result.html);
      toast.warning("当前浏览器不支持富文本复制，已复制 HTML 源码");
    } catch {
      toast.error("浏览器拒绝了剪贴板写入，请用「复制 HTML」再手动粘贴");
    }
  };

  const copyHtml = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.html);
      toast.success("已复制 HTML 源码");
    } catch {
      toast.error("浏览器不允许写剪贴板");
    }
  };

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="公众号排版"
        sub="粘贴任意文章 → 排成公众号格式 → 复制走 · 不保存、不进内容库"
      />

      {currentPlatform !== "wechat_mp" ? (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-attention/40 bg-attention-subtle/40 px-3 py-2 text-xs text-muted-foreground">
          <Badge tone="attention">当前账号不是公众号</Badge>
          <span>
            {spaceMpAccount
              ? `已自动使用本空间公众号账号「${spaceMpAccount.name}」的排版主题。`
              : `本空间尚未绑定公众号账号，暂用「${currentAccount.name}」的主题渲染；可到“平台账号”添加。`}
          </span>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-fg">原文</div>
            <span className="text-xs text-muted-foreground">{markdown.length} 字符</span>
          </div>
          <textarea
            aria-label="待排版正文"
            className="min-h-[420px] w-full rounded-xl border border-border bg-bg/50 px-3 py-2 text-sm leading-relaxed text-fg outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
            placeholder="把写好的文章粘贴到这里。支持 Markdown 标题、段落、列表与引用。"
            value={markdown}
            onChange={(e) => setMarkdown(e.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setMarkdown("");
                setResult(null);
                setRenderError(null);
              }}
            >
              <Eraser className="h-3.5 w-3.5" />
              清空
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void render()}
              aria-label="生成排版预览"
            >
              <Wand2 className="h-3.5 w-3.5" />
              {busy ? "排版中…" : "生成排版预览"}
            </Button>
          </div>
        </Card>

        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-fg">预览</div>
            {result ? (
              <Badge tone={result.audit.ok ? "success" : "attention"}>
                {result.audit.ok
                  ? "全内联 · 可安全粘贴"
                  : `含 ${result.audit.risky.length} 处风险写法`}
              </Badge>
            ) : null}
          </div>
          {result && !result.audit.ok && result.audit.risky.length ? (
            <details className="rounded-lg border border-attention/40 bg-attention-subtle/30 px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium text-attention">
                查看 {result.audit.risky.length} 处风险写法
              </summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                {result.audit.risky.map((risk, i) => (
                  <li key={i} className="break-words">{risk}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {renderError ? (
            <div className="flex h-[420px] flex-col items-center justify-center gap-3 rounded-lg border border-danger/40 bg-danger/5 px-6 text-center">
              <p role="alert" className="text-sm font-medium text-danger">排版失败，旧预览已清除</p>
              <p className="max-w-sm break-words text-xs text-muted-foreground">{renderError}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void render()}>
                  重试排版
                </Button>
                <Button size="sm" variant="outline" onClick={() => setRenderError(null)}>
                  知道了
                </Button>
              </div>
            </div>
          ) : result ? (
            <>
              <iframe
                title="临时排版预览"
                srcDoc={result.html}
                sandbox=""
                className="h-[420px] w-full rounded-lg border border-border bg-white"
              />
              <div className="text-xs text-muted-foreground">
                {result.theme.name} · 字号 {result.theme.fontSize}px · 行高{" "}
                {result.theme.lineHeight}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={() => void copyRich()}>
                  <Clipboard className="h-3.5 w-3.5" />
                  复制富文本
                </Button>
                <Button size="sm" variant="outline" onClick={() => void copyHtml()}>
                  复制 HTML
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                预览只在本页生成，不保存到内容库；离开页面即丢弃。
              </p>
            </>
          ) : (
            <div className="flex h-[420px] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border px-6 text-center text-sm text-muted-foreground">
              <FileText className="h-6 w-6" />
              <span>左侧粘贴正文后，点这里生成预览</span>
              <Button
                size="sm"
                variant="primary"
                disabled={busy || !markdown.trim()}
                onClick={() => void render()}
              >
                <Wand2 className="h-3.5 w-3.5" />
                生成排版预览
              </Button>
            </div>
          )}
        </Card>
      </div>

      <Card className="mt-4 flex items-start gap-2 text-xs text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" />
        <span>
          排版按当前公众号账号的主题生成；不调用模型、不计费。复制到公众号后台后，
          请在微信编辑器里再检查一遍间距与配色。
        </span>
      </Card>
    </PageScroll>
  );
}
