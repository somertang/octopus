import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRight,
  FileText,
  FolderOpen,
  Moon,
  Search,
  Settings,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, type ProjectDto } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";

type Cmd = { id: string; label: string; run: () => void; icon?: LucideIcon };

const MAX_PROJECT_CMDS = 30;

export function CommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const nav = useNavigate();
  const {
    accounts,
    spaces,
    currentSpace,
    switchSpace,
    switchAccount,
    toggleTheme,
    setAgentOpen,
  } = useWorkspace();
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const projectSpaceId = currentSpace?.id;

  useEffect(() => {
    if (!open || !projectSpaceId) return;
    let current = true;
    void api
      .projects(projectSpaceId)
      .then((r) => { if (current) setProjects(r.projects); })
      .catch(() => { if (current) setProjects([]); });
    return () => { current = false; };
  }, [open, projectSpaceId]);

  const staticCmds = useMemo<Cmd[]>(
    () => [
      { id: "projects", label: "打开 内容项目", icon: ArrowRight, run: () => void nav({ to: "/projects" }) },
      { id: "topics", label: "打开 选题池与排期", icon: ArrowRight, run: () => void nav({ to: "/topics" }) },
      {
        id: "radar",
        label: "打开 热点与灵感 · 全网热榜",
        icon: ArrowRight,
        run: () => void nav({ to: "/topics/radar" }),
      },
      {
        id: "insp-library",
        label: "打开 热点与灵感 · AI 灵感钩子",
        icon: ArrowRight,
        run: () => void nav({ to: "/inspiration/library" }),
      },
      {
        id: "references",
        label: "打开 参考与素材库 · 采集参考库",
        icon: ArrowRight,
        run: () => void nav({ to: "/references" }),
      },
      {
        id: "wechat-articles",
        label: "打开 参考与素材库 · 公众号本地抓取库",
        icon: ArrowRight,
        run: () => void nav({ to: "/resources/wechat-articles" }),
      },
      { id: "monitor", label: "打开 多平台数据监控大屏", icon: ArrowRight, run: () => void nav({ to: "/monitor" }) },
      { id: "settings", label: "打开 设置 · 模型与网关", icon: Settings, run: () => void nav({ to: "/settings" }) },
      { id: "settings-cost", label: "打开 设置 · 费用与风控", icon: Settings, run: () => void nav({ to: "/settings/cost" }) },
      { id: "sources", label: "打开 设置 · 外部数据源", icon: Settings, run: () => void nav({ to: "/settings/sources" }) },
      { id: "settings-automation", label: "打开 设置 · 通知与自动化", icon: Settings, run: () => void nav({ to: "/settings/automation" }) },
      { id: "settings-system", label: "打开 设置 · 系统与高级", icon: Settings, run: () => void nav({ to: "/settings/system" }) },
      {
        id: "accounts",
        label: "打开 平台账号 · 账号管理",
        icon: ArrowRight,
        run: () => void nav({ to: "/accounts" }),
      },
      // 空间 ⊃ 多账号：先给「切换创作空间」，再给「切换账号」
      ...spaces.map((s) => ({
        id: `sw-space-${s.id}`,
        label: `切换到空间 ${s.name}${s.pendingCount ? `（${s.pendingCount} 项待确认）` : ""}`,
        icon: FolderOpen,
        run: () => switchSpace(s.id),
      })),
      ...accounts.map((a) => ({
        id: `sw-account-${a.id}`,
        label: `切换到账号 ${a.name}（${a.platformLabel}）`,
        icon: FolderOpen,
        run: () => switchAccount(a.slug),
      })),
      { id: "theme", label: "切换深色 / 浅色", icon: Moon, run: () => toggleTheme() },
      {
        id: "agent",
        label: "打开章鱼小助手",
        icon: Sparkles,
        run: () => setAgentOpen(true),
      },
    ],
    [nav, spaces, accounts, switchSpace, switchAccount, toggleTheme, setAgentOpen],
  );

  const projectCmds = useMemo<Cmd[]>(() => projects.map((project) => ({
    id: `project-${project.id}`,
    label: `打开项目 ${project.title}`,
    icon: FileText,
    run: () => void nav({ to: "/projects/$projectId", params: { projectId: project.id } }),
  })), [projects, nav]);

  useEffect(() => {
    if (!open) {
      setQ("");
    }
  }, [open]);

  const runCmd = (cmd: Cmd | undefined) => {
    if (!cmd) return;
    cmd.run();
    onClose();
  };

  if (!open) return null;

  /*
   * 迁到 shadcn Command（底层 cmdk）后：
   *   - 键盘导航（↑↓ / Enter / Esc）由 cmdk 自带，不再手写；
   *   - 筛选也交给 cmdk，这里只决定「哪些命令可见、按什么顺序」；
   *   - 保留了原先的分组习惯：没输入时展示几条项目，输入后放开到 30 条。
   */
  const term = q.trim().toLowerCase();
  const staticVisible = staticCmds.filter(
    (c) => term === "" || c.label.toLowerCase().includes(term),
  );
  const projectLimit = term === "" ? 5 : MAX_PROJECT_CMDS;
  const projectVisible = projectCmds
    .filter((c) => term === "" || c.label.toLowerCase().includes(term))
    .slice(0, projectLimit);

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="搜索与命令"
      description="搜索内容、跳转或执行命令"
      className="w-[560px]! max-w-[calc(100vw-2rem)]! sm:max-w-[560px]!"
    >
      <Command
        label="搜索与命令"
        // 自己接管筛选：cmdk 默认按 item 的 value 做模糊匹配，
        // 这里沿用迁移前「标签包含关键词」的语义
        filter={(value, search) =>
          value.toLowerCase().includes(search.toLowerCase()) ? 1 : 0
        }
      >
        <CommandInput
          value={q}
          onValueChange={setQ}
          placeholder="搜索内容、跳转或执行命令..."
        />
        {/* 高度随结果自适应，上限 70vh：既不在结果少时留大片空白，也不在结果多时遮住整屏 */}
        <CommandList className="max-h-[70vh]">
          <CommandEmpty className="text-muted-foreground">没有匹配命令</CommandEmpty>
          {projectVisible.length > 0 ? (
            <CommandGroup heading="内容项目">
              {projectVisible.map((c) => {
                const Icon = c.icon ?? Search;
                return (
                  <CommandItem key={c.id} value={c.label} onSelect={() => runCmd(c)}>
                    <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                    {c.label}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ) : null}
          {staticVisible.length > 0 ? (
            <CommandGroup heading="命令">
              {staticVisible.map((c) => {
                const Icon = c.icon ?? Search;
                return (
                  <CommandItem key={c.id} value={c.label} onSelect={() => runCmd(c)}>
                    <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                    {c.label}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ) : null}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
