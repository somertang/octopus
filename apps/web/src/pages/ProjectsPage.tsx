import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card, CardGridSkeleton, Input, PageHeader, PageScroll } from "@/components/ui";
import { api, type ProjectDto } from "@/lib/api";
import { describeRequestFailure } from "@/lib/request-error";
import { useWorkspace } from "@/state/workspace";

/**
 * 后端偶发返回原始 JSON / \u 转义 / 英文栈，不能原样展示给用户。
 * 先走统一的错误分类，再对可疑技术串做中文兜底。
 */
function formatUserError(error: unknown, fallback: string): string {
  const raw = describeRequestFailure(error).trim();
  if (!raw) return fallback;
  // 结构化错误体、unicode 转义或英文栈都属于技术细节，统一替换成中文提示。
  if (/^[[{]|[\\]u[0-9a-fA-F]{4}|\bat\s+\S+\s*\(|\n\s*at\s|^(TypeError|Error|HTTP\s*\d+)/i.test(raw)) {
    return fallback;
  }
  return raw;
}

const FORM_LABELS: Record<string, string> = {
  image_text: "图文",
  longform: "长文",
  shortform: "短文",
  video: "视频",
  podcast: "播客",
};

type ListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; projects: ProjectDto[] };

export function ProjectsPage() {
  const { currentSpace, currentAccountId } = useWorkspace();
  const workspaceId = currentSpace?.id;
  const [state, setState] = useState<ListState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [intent, setIntent] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [entryEnabled, setEntryEnabled] = useState(true);
  const busy = useRef(false);

  const load = useCallback((showLoading: boolean) => {
    if (!workspaceId) return;
    let current = true;
    if (showLoading) setState({ status: "loading" });
    void Promise.all([
      api.projects(workspaceId),
      api.spaceEntry(workspaceId).catch(() => ({ workspaceId, enabled: true })),
    ])
      .then(([{ projects }, entry]) => {
        if (current) {
          setEntryEnabled(entry.enabled);
          setState({ status: "ready", projects });
        }
      })
      .catch((err) => {
        if (current) {
          setState((prev) =>
            showLoading || prev.status !== "ready"
              ? {
                  status: "error",
                  message: formatUserError(err, "读取失败，请点重试"),
                }
              : prev,
          );
        }
      });
    return () => {
      current = false;
    };
  }, [workspaceId]);

  useEffect(() => load(true), [load, attempt]);

  useEffect(() => {
    const refresh = () => load(false);
    window.addEventListener("ws:content-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("ws:content-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  useEffect(() => {
    if (open) document.getElementById("project-title")?.focus();
  }, [open]);

  function closeForm() {
    if (busy.current) return;
    setOpen(false);
    setError("");
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !workspaceId) return;
    if (!title.trim()) {
      setError("请输入项目标题。");
      document.getElementById("project-title")?.focus();
      return;
    }
    busy.current = true;
    setCreating(true);
    setError("");
    try {
      const { project } = await api.createProject({
        title: title.trim(),
        intent: intent.trim(),
        accountId: currentAccountId,
        workspace: workspaceId,
      });
      setTitle("");
      setIntent("");
      setOpen(false);
      setState((prev) =>
        prev.status === "ready" ? { status: "ready", projects: [project, ...prev.projects] } : prev,
      );
      toast.success("已创建内容项目");
    } catch (err) {
      setError(formatUserError(err, "创建失败，请重试"));
    } finally {
      busy.current = false;
      setCreating(false);
    }
  }

  return (
    <PageScroll className="px-4 py-4 sm:px-6 sm:py-6">
      <PageHeader
        title="内容项目"
        sub={currentSpace ? `工作空间：${currentSpace.name} · 一个项目可交付多件作品` : "正在读取工作空间…"}
        right={
          <Button
            id="project-toggle"
            type="button"
            variant={open ? "outline" : "primary"}
            aria-expanded={open}
            aria-controls="project-create"
            disabled={creating || !workspaceId || !entryEnabled}
            onClick={() => (open ? closeForm() : setOpen(true))}
          >
            <Plus className="mr-1 size-4" aria-hidden />
            {open ? "收起新建表单" : "新建项目"}
          </Button>
        }
      />

      {!entryEnabled && (
        <Card className="mb-4 rounded-lg border border-attention/40 bg-attention-subtle p-3 text-xs leading-5 text-attention-strong">
          当前空间已关闭新创作入口；已创建项目与作品仍可查看，暂不可新建。前往{" "}
          <Link to="/workspace/settings" className="underline underline-offset-4">
            工作空间设置
          </Link>{" "}
          重新启用。
        </Card>
      )}

      <form
        id="project-create"
        hidden={!open}
        onSubmit={create}
        aria-label="新建内容项目"
        className="mb-4 space-y-3 rounded-lg border border-border bg-card p-4"
      >
        <div>
          <label htmlFor="project-title" className="block text-sm font-medium">
            项目标题
          </label>
          <Input
            id="project-title"
            className="mt-2 max-w-xl"
            value={title}
            disabled={creating}
            aria-invalid={!!error && !title.trim()}
            aria-describedby={error ? "project-error" : undefined}
            placeholder="例如：超市包装变小后，怎样比较价格"
            onChange={(e) => {
              setTitle(e.target.value);
              setError("");
            }}
          />
        </div>
        <div>
          <label htmlFor="project-intent" className="block text-sm font-medium">
            创作意图（可选）
          </label>
          <textarea
            id="project-intent"
            className="mt-2 min-h-20 w-full max-w-2xl rounded-md border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
            value={intent}
            disabled={creating}
            placeholder="这个项目想解决读者什么问题？"
            onChange={(e) => setIntent(e.target.value)}
          />
        </div>
        {error && (
          <p id="project-error" role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button id="project-submit" variant="primary" type="submit" disabled={creating}>
            {creating ? "创建中…" : "创建"}
          </Button>
          <Button variant="outline" type="button" onClick={closeForm} disabled={creating}>
            取消
          </Button>
        </div>
      </form>

      {state.status === "loading" && (
        <>
          <p role="status" className="mb-2 text-sm text-muted-foreground">
            正在读取项目…
          </p>
          <CardGridSkeleton count={3} />
        </>
      )}

      {state.status === "error" && (
        <Card className="space-y-3 rounded-lg p-4">
          <p role="alert" className="text-sm font-medium">
            项目列表读取失败。
          </p>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{state.message}</p>
          <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            重试读取
          </Button>
        </Card>
      )}

      {state.status === "ready" && state.projects.length === 0 && (
        <Card className="space-y-3 rounded-lg p-4">
          <p role="status" className="text-sm font-medium">
            还没有内容项目
          </p>
          <p className="text-sm text-muted-foreground">
            新建项目后可在一个主题下分别交付短文、长文、图文、视频制作包与播客台本，不需要绑定账号。
          </p>
          <Button
            id="project-create-first"
            className="self-start"
            variant="primary"
            disabled={creating || !workspaceId || !entryEnabled}
            onClick={() => setOpen(true)}
          >
            新建第一个项目
          </Button>
        </Card>
      )}

      {state.status === "ready" && state.projects.length > 0 && (
        <>
          <p role="status" className="mb-2 text-sm text-muted-foreground">
            共 {state.projects.length} 个项目
          </p>
          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {state.projects.map((project) => (
              <Link
                key={project.id}
                to="/projects/$projectId"
                params={{ projectId: project.id }}
                className="group flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
              >
                <h2 className="text-sm font-semibold leading-[22px] text-fg [overflow-wrap:anywhere] group-hover:text-primary">
                  {project.title}
                </h2>
                {project.intent && (
                  <p className="line-clamp-2 text-sm leading-[22px] text-muted-foreground [overflow-wrap:anywhere]">
                    {project.intent}
                  </p>
                )}
                <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-2 text-xs leading-5 text-muted-foreground">
                  <span>{(project.works ?? []).length} 件作品</span>
                  {Array.from(new Set((project.works ?? []).map((w) => w.form))).map((form) => (
                    <Badge key={form} tone="acct">
                      {FORM_LABELS[form] ?? form}
                    </Badge>
                  ))}
                </div>
              </Link>
            ))}
          </div>
        </>
      )}
    </PageScroll>
  );
}
