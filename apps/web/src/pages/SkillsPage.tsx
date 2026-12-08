import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { XHS_STAGES, XHS_STAGE_LABELS } from "@ws/shared";
import { Badge, Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { api, type SkillRow } from "@/lib/api";

/** 不把原始 JSON / HTTP 状态码 / 英文栈暴露给用户 */
function formatError(e: unknown, fallback = "操作失败，请稍后重试"): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]" || text.startsWith("{") || text.startsWith("[")) {
    return fallback;
  }
  return text;
}

const KIND_LABELS: Record<string, string> = {
  skill: "技能",
  prompt: "提示词",
  template: "模板",
};

export function SkillsPage() {
  const navigate = useNavigate();
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadAttempt, setReloadAttempt] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [mountingId, setMountingId] = useState<string | null>(null);

  /** 切换某个技能的挂载阶段；返回后更新这一行的 stages。 */
  const toggleStage = async (skill: SkillRow, stage: string) => {
    const next = skill.stages.includes(stage)
      ? skill.stages.filter((s) => s !== stage)
      : [...skill.stages, stage];
    setMountingId(skill.id);
    try {
      const r = await api.setSkillStages(skill.id, next);
      setSkills((list) =>
        list.map((s) => (s.id === skill.id ? { ...s, stages: r.stages } : s)),
      );
      toast.success(
        r.stages.length
          ? `已挂到 ${r.stages.map((s) => XHS_STAGE_LABELS[s as keyof typeof XHS_STAGE_LABELS] ?? s).join("、")}`
          : "已取消挂载",
      );
    } catch (e) {
      toast.error(formatError(e, "挂载失败，请稍后重试"));
    } finally {
      setMountingId(null);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api
      .skills()
      .then((r) => {
        if (cancelled) return;
        setSkills(r.skills);
        setLoadError(null);
      })
      .catch((e) => {
        // 失败不清空：保留已有列表，由下方错误卡明确告知结果可能不是最新的。
        if (!cancelled) setLoadError(formatError(e, "技能列表加载失败，请稍后重试"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadAttempt]);

  const term = q.trim().toLowerCase();
  const filtered = term
    ? skills.filter(
        (s) =>
          s.name.toLowerCase().includes(term) ||
          s.body.toLowerCase().includes(term),
      )
    : skills;

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader
        title="技能库"
        sub={
          loadError
            ? "技能列表加载失败，显示的是上次成功加载的结果"
            : loading
              ? "加载中…"
              : `${skills.length} 个技能 / 提示词 / 模板${term ? `，匹配 ${filtered.length} 个` : ""}`
        }
        right={
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="按名称或内容搜索"
            aria-label="搜索技能"
            className="h-8 w-56 rounded-md border border-border bg-card px-3 text-sm outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        }
      />

      <p className="mb-3 text-xs text-muted-foreground">
        技能正文从源文件只读导入，要改内容请改源文件后到「设置 → 数据源」重新导入。
        <br />
        挂载 = 指定这个技能在哪个生产阶段生效；到了那个阶段，Agent 会自动按它的方法生成。
        含脚本的技能不注入正文，暂不支持挂载。
      </p>

      {loading ? (
        <Card className="text-sm text-muted-foreground">加载中…</Card>
      ) : loadError ? (
        <Card className="space-y-3 p-6">
          <p role="alert" className="text-sm font-medium text-danger">技能列表加载失败</p>
          <p className="break-words text-xs text-muted-foreground">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => setReloadAttempt((v) => v + 1)}>
            重试加载
          </Button>
        </Card>
      ) : filtered.length === 0 ? (
        <Card className="space-y-3 text-sm text-muted-foreground">
          <div>{term ? `没有匹配「${q}」的技能。` : "还没有技能。"}</div>
          {!term ? (
            <div className="text-xs">
              技能与提示词从源文件只读导入，去「设置 → 数据源」重新导入后就会出现在这里。
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {term ? (
              <Button size="sm" variant="outline" onClick={() => setQ("")}>
                清空搜索
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void navigate({ to: "/settings/sources" })}
                >
                  去设置·数据源
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void navigate({ to: "/topics" })}
                >
                  去选题池
                </Button>
              </>
            )}
          </div>
        </Card>
      ) : (
        <div className="space-y-2">
          {filtered.map((s) => {
            const open = openId === s.id;
            return (
              <Card key={s.id} className="space-y-2 p-0">
                <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
                  <span className="text-sm font-medium">{s.name}</span>
                  <Badge>{KIND_LABELS[s.kind] ?? s.kind}</Badge>
                  <Badge
                    tone={
                      s.license === "MIT" || s.license.startsWith("Apache")
                        ? "success"
                        : s.license.includes("AGPL") ||
                            s.license === "未知" ||
                            !s.redistributable
                          ? "attention"
                          : "muted"
                    }
                  >
                    {s.license}
                  </Badge>
                  {s.hasScripts ? <Badge tone="attention">含脚本</Badge> : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => setOpenId(open ? null : s.id)}
                  >
                    {open ? "收起" : "查看内容"}
                  </Button>
                </div>

                <div className="flex flex-wrap gap-3 px-4 text-xs text-muted-foreground">
                  <span>更新 {new Date(s.updatedAt).toLocaleDateString("zh-CN")}</span>
                  <span>正文 {s.body.length} 字</span>
                  {s.sourcePath ? (
                    <span className="max-w-full truncate" title={s.sourcePath}>
                      源文件 {s.sourcePath}
                    </span>
                  ) : null}
                </div>

                {/* 挂载：指定这个技能在哪个阶段被 Agent 使用 */}
                <div className="flex flex-wrap items-center gap-1.5 border-t border-border px-4 py-2">
                  <span className="mr-1 text-xs text-muted-foreground">
                    {s.stages.length ? "已挂到：" : "未挂载（不参与生成）："}
                  </span>
                  {XHS_STAGES.map((stage) => {
                    const on = s.stages.includes(stage);
                    return (
                      <button
                        key={stage}
                        disabled={mountingId === s.id || s.hasScripts}
                        onClick={() => void toggleStage(s, stage)}
                        title={
                          s.hasScripts
                            ? "含脚本的技能不注入正文，暂不支持挂载"
                            : on
                              ? `取消挂载（${XHS_STAGE_LABELS[stage]}）`
                              : `挂到「${XHS_STAGE_LABELS[stage]}」阶段`
                        }
                        className={
                          on
                            ? "rounded border border-acct bg-acct-soft px-1.5 py-0.5 text-xs text-acct-text"
                            : "rounded border border-border px-1.5 py-0.5 text-xs text-muted-foreground hover:border-acct-text hover:text-acct-text disabled:opacity-40"
                        }
                      >
                        {XHS_STAGE_LABELS[stage]}
                      </button>
                    );
                  })}
                </div>

                {/* 纯展示区：裁切即可，避免嵌套出第二个纵向滚动条 */}
                {open ? (
                  <pre className="max-h-72 overflow-hidden whitespace-pre-wrap border-t border-border bg-bg/60 p-3 text-xs leading-relaxed">
                    {s.body || "（正文为空）"}
                  </pre>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
    </PageScroll>
  );
}
