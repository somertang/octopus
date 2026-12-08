import {
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import { AppLayout } from "@/layouts/AppLayout";
import { TopicsPage } from "@/pages/TopicsPage";
import { HotspotInspirationPage } from "@/pages/HotspotInspirationPage";
import { ProjectsPage } from "@/pages/ProjectsPage";
import { ProjectDetailPage } from "@/pages/ProjectDetailPage";
import { WorkEditorPage } from "@/pages/WorkEditorPage";
import { AccountsPage } from "@/pages/AccountsPage";
import { WorkspaceSettingsPage } from "@/pages/WorkspaceSettingsPage";
import { SkillsPage } from "@/pages/SkillsPage";
import { MpFormatPage } from "@/pages/MpFormatPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { InsightPlaceholderPage } from "@/pages/InsightPlaceholderPage";
import { ReferenceHubPage } from "@/pages/ReferenceHubPage";
import { DashboardPage } from "@/pages/DashboardPage";
import { MonitorPage } from "@/pages/MonitorPage";

const rootRoute = createRootRoute({
  component: AppLayout,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/projects" });
  },
});

const todayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/today",
  beforeLoad: () => {
    throw redirect({ to: "/projects" });
  },
});

const topicsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/topics",
  component: TopicsPage,
});

const radarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/topics/radar",
  component: () => <HotspotInspirationPage view="radar" />,
});


/** 内容项目（docs/36 S1）：项目 → 作品 → 编辑/定稿/导出。 */
const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects",
  component: ProjectsPage,
});

const projectDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId",
  component: function ProjectDetailRouteComp() {
    const { projectId } = projectDetailRoute.useParams();
    return <ProjectDetailPage projectId={projectId} />;
  },
});

const workEditorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId/works/$workId",
  component: function WorkEditorRouteComp() {
    const { projectId, workId } = workEditorRoute.useParams();
    return <WorkEditorPage projectId={projectId} workId={workId} />;
  },
});

const accountsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/accounts",
  component: AccountsPage,
});

const workspaceSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workspace/settings",
  component: WorkspaceSettingsPage,
});

const skillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/skills",
  component: SkillsPage,
});

const mpFormatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tools/mp-format",
  component: MpFormatPage,
});

const monitorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/monitor",
  component: MonitorPage,
});

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dashboard/$platform/$type",
  component: function DashboardRouteComp() {
    const { platform, type } = dashboardRoute.useParams();
    return <DashboardPage platform={platform} type={type} />;
  },
});

/** 旧书签 / 命令面板兼容：/dashboard/account 等旧单段路径重定向到小红书看板 */
const dashboardLegacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dashboard/$type",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/dashboard/$platform/$type", params: { platform: "xhs", type: params.type } });
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: () => <SettingsPage section="gateway" />,
});

const settingsCostRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/cost",
  component: () => <SettingsPage section="cost" />,
});

const sourcesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/sources",
  component: () => <SettingsPage section="sources" />,
});

const settingsAutomationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/automation",
  component: () => <SettingsPage section="automation" />,
});

const settingsSystemRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/system",
  component: () => <SettingsPage section="system" />,
});

const inspLibraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inspiration/library",
  component: () => <HotspotInspirationPage view="inspiration" />,
});

const referencesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/references",
  component: () => <ReferenceHubPage view="captured" />,
});

const inspBenchmarkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inspiration/benchmark",
  component: () => <InsightPlaceholderPage kind="benchmark" />,
});

const inspLowfansPostRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inspiration/lowfans-post",
  component: () => <InsightPlaceholderPage kind="lowfans-post" />,
});

const inspLowfansImageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inspiration/lowfans-image",
  component: () => <InsightPlaceholderPage kind="lowfans-image" />,
});

const wechatArticlesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/resources/wechat-articles",
  component: () => <ReferenceHubPage view="wechat" />,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  todayRoute,
  topicsRoute,
  radarRoute,
  projectsRoute,
  projectDetailRoute,
  workEditorRoute,
  accountsRoute,
  workspaceSettingsRoute,
  skillsRoute,
  mpFormatRoute,
  monitorRoute,
  dashboardRoute,
  dashboardLegacyRoute,
  settingsRoute,
  settingsCostRoute,
  sourcesRoute,
  settingsAutomationRoute,
  settingsSystemRoute,
  inspLibraryRoute,
  referencesRoute,
  inspBenchmarkRoute,
  inspLowfansPostRoute,
  inspLowfansImageRoute,
  wechatArticlesRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
