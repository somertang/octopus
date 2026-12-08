import type {
  AccountDto,
  AccountKey,
  AccountSpecDto,
  AppSettings,
  CatalogModel,
  CreateAccountInput,
  CreateAccountSpecInput,
  CreateIpCharacterInput,
  IpCharacterAssetRef,
  IpCharacterDto,
  ModelCatalog,
  ModelCategory,
  ModelGateway,
  TestConnectionResult,
  UpdateAccountInput,
  UpdateAccountSpecInput,
  UpdateIpCharacterInput,
  UpsertGatewayInput,
  WorkspaceDto,
  RuntimeEventDto,
} from "@ws/shared";

/** 公众号连接状态：AppSecret 永不回显，只回 hasSecret */
export type WechatConfigDto = {
  accountId: string;
  appId: string;
  hasSecret: boolean;
  status: "unconfigured" | "ok" | "error";
  statusMessage: string | null;
  verifiedName: string | null;
  lastEgressIp: string | null;
  checkedAt: string | null;
  connectedAt: string | null;
};

export type AgentRunAggDto = {
  runs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costKnownRuns: number;
};

export type AgentRunStatsDto = {
  today: AgentRunAggDto;
  last7d: AgentRunAggDto;
  all: AgentRunAggDto;
  byAgent: Array<AgentRunAggDto & { agent: string }>;
  recent: Array<{
    id: string;
    agent: string;
    stage: string | null;
    model: string | null;
    status: string;
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: number | null;
    createdAt: string;
  }>;
};

import { ApiRequestError, parseApiErrorBody } from "./request-error";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw parseApiErrorBody(res.status, await res.text());
  }
  return res.json() as Promise<T>;
}

/** 统一捕获 fetch 的浏览器网络异常，避免把所有失败都显示成模型错误。 */
async function request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    // fetch 抛异常说明请求未到达 Vite 代理（前端服务 5173 自身不可达或网络中断），
    // 与代理返回 503（后端 8787 不可达）是不同的故障，不能都归为「后端服务未启动」。
    throw new ApiRequestError({ code: "FRONTEND_UNAVAILABLE" });
  }
}

export type ContentRow = {
  id: string;
  code: string;
  title: string;
  accountId: string;
  platform: string;
  stage: string;
  status: string;
  legacyPath: string | null;
  sourceContentId: string | null;
  deriveMode: string | null;
  updatedAt: string;
};

export type SpecRow = AccountSpecDto & {
  bodyPreview: string;
};

export type SkillRow = {
  id: string;
  name: string;
  kind: string;
  license: string;
  hasScripts: boolean;
  redistributable: boolean;
  sourcePath: string | null;
  updatedAt: string;
  /** 正文，用于列表展开预览 */
  body: string;
  /** 挂载到哪些生产阶段（空 = 未挂载，不参与生成） */
  stages: string[];
};

export type SearchHit = {
  entityType: string;
  entityId: string;
  accountId: string;
  title: string;
  snippet: string;
};

export type TopicRow = {
  id: string;
  accountId: string | null;
  title: string;
  angle: string | null;
  /** JSON 字符串，可能含 total / 分项 */
  score: string;
  status: string;
  plannedDate: string | null;
  strategy: string | null;
  /** 进池理由：热点打分时给出的理由，没有关联热点时为 null */
  why?: string | null;
  /** 来源热点平台名，没有关联热点时为 null */
  sourceName?: string | null;
  /** 已立项内容的期次（如 EP01）；未立项为 null */
  contentCode?: string | null;
  /** 已立项内容的状态（draft/awaiting/running/ready/published/stale）；未立项为 null */
  contentStatus?: string | null;
  /** 立项分发目标（topic_targets 关联的账号），一题多号时非空 */
  targets?: { accountId: string; role: string; status: string }[];
};

export type RadarSource = {
  id: string;
  kind:
    | "weibo"
    | "zhihu"
    | "baidu"
    | "douyin"
    | "toutiao"
    | "bilibili"
    | "juejin"
    | "tieba"
    | "v2ex"
    | "hackernews"
    | "github"
    | "rss"
    | "tophub"
    | "twitter"
    | "reddit";
  name: string;
  url: string | null;
  accountId: string | null;
  isBuiltin: boolean;
  enabled: boolean;
  sortOrder: number;
  fetchLimit: number;
  category: string | null;
  lastRunAt: string | null;
  lastStatus: string;
  lastError: string | null;
};

export type ApifyConfigDto = {
  hasToken: boolean;
  tokenPreview: string;
};

export type RadarItem = {
  id: string;
  title: string;
  url: string | null;
  sourceKind: string;
  sourceName: string;
  rank: number | null;
  /** 排名变动：正=上升、负=下降、0/null=无变化 */
  rankDiff: number | null;
  heat: string | null;
  /** 源侧摘要（知乎 excerpt、GitHub 简介、澎湃栏目等） */
  excerpt: string | null;
  category: string | null;
  mergedSources: Array<{ kind: string; name: string; rank: number | null; url: string }>;
  score: number | null;
  scoreParts: { relevance?: number; freshness?: number; extendability?: number };
  scoreReason: string | null;
  summary: string | null;
  tags: string[];
  angles: string[];
  /** 补背景区块：{blockId: {title, content}}（03 §10.3） */
  enrichment: Record<string, { title: string; content: string }>;
  risk: string;
  /** 收藏：收藏项不受门槛与忽略影响 */
  starred: boolean;
  fetchedAt: string;
  status: string;
  topicId: string | null;
  contentId: string | null;
};

export type RadarBlockDef = { id: string; title: string; required: boolean };

/** 选题分析抽屉的数据（来源核验 + 重复检查 + 创作方向） */
export type RadarAnalysis = {
  source: {
    name: string;
    kind: string;
    rank: number | null;
    heat: string | null;
    url: string | null;
    fetchedAt: string;
    mergedSources: Array<{ name: string; rank: number | null; url: string }>;
  };
  duplicates: Array<{ id: string; title: string; status: string; code: string | null }>;
  angles: string[];
  score: number | null;
  scoreReason: string | null;
  risk: string;
  status: string;
  topicId: string | null;
  contentId: string | null;
  contentCode: string | null;
};

export type RadarRunInfo = {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  fetched: number;
  afterUrlDedup: number;
  afterTopicDedup: number;
  scored: number;
  passed: number;
  sources: Array<{
    id: string;
    name: string;
    kind: string;
    status: string;
    count: number;
    error: string | null;
  }>;
  error: string | null;
} | null;

export type QcItem = {
  id: string;
  severity: "error" | "warn" | "info";
  rule: string;
  message: string;
  passed: boolean;
};
export type QcPayload = { passed: boolean; rulesetVersion: string; results: QcItem[] };

export type ArtifactStatus = "draft" | "confirmed" | "stale";

export type ContentDetail = {
  content: ContentRow;
  artifacts: Array<{
    id: string;
    kind: string;
    version: number;
    body: string;
    status: ArtifactStatus;
    confirmedAt: string | null;
  }>;
  assets: Array<{
    id: string;
    path: string;
    selected: boolean;
    kind: string;
    page: string | null;
    /** 模型生成的图，用于 AI 标识与出图页标注 */
    aiGenerated: boolean;
    /** 视觉核字结果；没核过是 null */
    textCheck: {
      ok: boolean;
      summary: string;
      modelId: string;
      checkedAt: string;
      issues: Array<{ expected: string; actual: string; kind: string; detail: string }>;
      /** 不阻断发布的提示项（画面里多出的文字） */
      warnings?: Array<{ expected: string; actual: string; kind: string; detail: string }>;
    } | null;
  }>;
  selectedCount: number;
  latest: Record<string, string | null>;
  latestMeta: Record<
    string,
    {
      usable: { id: string; version: number; status: ArtifactStatus } | null;
      stale: { id: string; version: number } | null;
    }
  >;
  gate: { gate: boolean; canConfirm: boolean; reason: string | null };
  /** 最近一次 Agent 运行（用于阶段页显示失败原因与重试） */
  lastAgentRun?: {
    stage: string | null;
    status: string;
    finishReason: string | null;
    error: string | null;
    model: string | null;
    updatedAt: string;
  } | null;
  qc:
    | (QcPayload & {
        overriddenByUser: boolean;
        overrideReason: string | null;
        createdAt: string;
      })
    | null;
  exportGate: { ok: true } | { ok: false; reason: string };
  exportInfo?: {
    outDir: string;
    orderWarnings: string[];
    version?: number;
    zipFileName?: string;
    hasZip?: boolean;
  } | null;
  publishRecord?: { url: string | null; publishedAt: string | null } | null;
};

export type ImportSummary = {
  ok: boolean;
  counts?: {
    created: number;
    updated: number;
    skipped: number;
    needsConfirm: number;
    errors: number;
  };
  errors?: Array<{ legacyPath?: string; message: string }>;
  needsConfirm?: Array<{ path: string; note?: string }>;
  finishedAt?: string;
  error?: string;
};


// ---------- 公众号排版（M3） ----------

export type WechatThemeDto = {
  id: string;
  name: string;
  bestFor: string;
  primary: string;
  text: string;
  muted: string;
  background: string;
  surface: string;
  border: string;
  fontSize: number;
  lineHeight: number;
  paragraphGap: number;
  sidePadding: number;
  emphasis: "bold-color" | "underline-color" | "marker";
  headingStyle: "left-bar" | "centered-rule" | "numbered";
  quoteStyle: "left-border" | "card";
  indentFirstLine: boolean;
};

export type WechatHtmlAudit = {
  chars: number;
  inlineStyles: number;
  classAttrs: number;
  styleTags: number;
  scriptTags: number;
  risky: string[];
  ok: boolean;
};

export type LayoutThemeState = {
  theme: WechatThemeDto;
  custom: WechatThemeDto[];
  presets: WechatThemeDto[];
};

export type LayoutPageData = {
  code: string;
  title: string;
  accountId: string;
  platform: string;
  stage: string;
  hasDraft: boolean;
  draftChars: number;
  html: string | null;
  layoutVersion: number | null;
  layoutConfirmed: boolean;
  themeState: LayoutThemeState;
  themes: WechatThemeDto[];
};

export type RenderLayoutResult = {
  html: string;
  audit: WechatHtmlAudit;
  theme: WechatThemeDto;
  artifactId: string | null;
  version: number | null;
  stage?: string;
  notes?: string[];
};

export type SearchConfigDto = {
  provider: "auto" | "tavily" | "firecrawl" | "keenable";
  hasTavilyKey: boolean;
  tavilyPreview: string;
  hasFirecrawlKey: boolean;
  firecrawlPreview: string;
  activeMode: string;
};

export type SearchTestResult = {
  ok: boolean;
  provider: string;
  fallbackUsed: boolean;
  results: Array<{ title: string; url: string; snippet: string }>;
  error?: string;
};


// ---------- 外部数据源：wechat-mp-tools ----------

export type WechatArticleDto = {
  account: string;
  title: string;
  link: string;
  digest: string;
  author: string;
  cover: string;
  updateTime: number;
  localPath: string | null;
};

export type WechatAccountDto = { name: string; count: number; latest: number };

export type SourceDiagnostics = {
  fileFound: boolean;
  accountCount: number;
  articleCount: number;
  skipped: number;
  issues: string[];
};

export type WechatSourceStatus = {
  dataDir: string | null;
  dataDirExists: boolean;
  serviceUrl: string | null;
  /** 只告知是否已配置，不回显密码 */
  hasAdminPassword: boolean;
  service: { online: boolean; latencyMs?: number; reason?: string } | null;
  diagnostics: SourceDiagnostics | null;
  hint: string;
};

export type MpToolsStatus = {
  baseUrl: string;
  enabled: boolean;
  status: { online: boolean; latencyMs?: number; reason?: string };
};

export type MyWorkFolder = {
  id: string;
  workspaceId: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type MyWorkItem = {
  id: string;
  accountId: string;
  workspaceId: string | null;
  platform: string;
  platformWorkId: string;
  title: string | null;
  coverUrl: string | null;
  workUrl: string | null;
  publishedAt: string | null;
  likeCount: string | null;
  commentCount: string | null;
  collectCount: string | null;
  shareCount: string | null;
  playCount: string | null;
  folderId: string | null;
  linkedContentId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MyWorkMedia = {
  id: string;
  workId: string;
  platform: string;
  kind: string;
  url: string;
  idx: number;
};

export type MyWorkComment = {
  id: string;
  workId: string;
  platform: string;
  author: string | null;
  text: string;
  likeCount: number;
  parentId: string | null;
  createdAt: string;
};

export type MyWorksBindResult = {
  ok: boolean;
  accountId?: string;
  accountName?: string;
  worksCount?: number;
  warning?: string;
  error?: string;
};

/* ------------------------------------------------------------------ *
 * 内容项目 / 作品（docs/36 S1）
 * ------------------------------------------------------------------ */

export type WorkFormKey = "image_text" | "longform" | "shortform" | "video" | "podcast";

export type WorkSummaryDto = {
  id: string;
  form: WorkFormKey;
  title: string;
  status: "draft" | "finalized" | string;
  latestRevisionNo: number;
  updatedAt: string;
};

export type ProjectMaterialDto = {
  id: string;
  sourceType: "note" | "reference" | "asset" | string;
  sourceId: string | null;
  title: string;
  excerpt: string;
  sourceUrl: string | null;
  createdAt: string;
};

export type ProjectDto = {
  id: string;
  workspaceId: string;
  title: string;
  intent: string;
  topicId?: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  materials?: ProjectMaterialDto[];
  works?: WorkSummaryDto[];
};

/** 项目图片孤儿盘点结果（只读，不删除文件）。 */
export type ProjectAssetOrphanEntry = {
  projectId: string;
  fileName: string;
  bytes: number;
  /** 保留原因或删除失败原因；空数组表示确认无引用 */
  referencedBy: string[];
};

export type ProjectAssetOrphanReport = {
  totalFiles: number;
  referencedFiles: number;
  orphans: ProjectAssetOrphanEntry[];
  missing: Array<{ projectId: string; fileName: string; referencedBy: string[] }>;
};

export type PluginCandidateOrphanEntry = {
  runId: string;
  candidateId: string;
  workId: string;
  unitId: string;
  relativePath: string;
  bytes: number;
  reason: string;
};

export type PluginCandidateOrphanReport = {
  totalFiles: number;
  protectedFiles: number;
  orphans: PluginCandidateOrphanEntry[];
};

export type WorkRevisionDto = {
  id: string;
  revisionNo: number;
  title: string;
  contentHash: string;
  createdAt: string;
};

export type WorkPackageDto = {
  id: string;
  revisionId: string;
  purpose: "general" | "production" | string;
  status: "pending" | "success" | "failed" | string;
  fileName: string;
  createdAt: string;
};

export type WorkDetailDto = {
  id: string;
  projectId: string;
  workspaceId: string;
  form: WorkFormKey;
  title: string;
  draftBody: Record<string, unknown>;
  draftRevision: number;
  schemaVersion: number;
  latestRevisionNo: number;
  status: "draft" | "finalized" | string;
  updatedAt: string;
  project: { id: string; title: string } | null;
  revisions: WorkRevisionDto[];
  packages: WorkPackageDto[];
};

export type PlatformRuleDto = {
  id: string;
  platform: string;
  contentType: string;
  accountCondition: string;
  requiredOutputs: string;
  requiredFields: string;
  constraints: string;
  status: "verified" | "unverified" | "unsupported" | string;
  source: string;
  verifiedAt: string | null;
  version: string;
};

export type AdaptationReadinessDto = {
  ruleStatus: string;
  accountStatus: "satisfied" | "unsatisfied" | "unknown";
  accountMessage: string;
  missing: string[];
  warnings?: string[];
  reasons: string[];
  publishable: false;
  readyForManualSubmit: boolean;
};

export type WorkComplianceDto = {
  passed: boolean;
  errors: string[];
  warnings: string[];
};

export type AdaptationDto = {
  id: string;
  workId: string;
  revisionId: string;
  ruleId: string;
  platform: string;
  contentType: string;
  accountId: string | null;
  title: string;
  summary: string;
  body: string;
  tags: string;
  mediaRefs: string;
  status: "draft" | "confirmed" | string;
  packageId: string | null;
  packagePath: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PluginStatusDto = {
  id: string;
  name: string;
  version: string;
  form: string;
  unitCount: number;
  requiresCharacters: boolean;
  confirmNode: string;
  installed: boolean;
  enabled: boolean;
  provider: string;
  dependencyReady: boolean;
  dependencyNote: string;
  imageModels: Array<{ key: string; gatewayName: string; modelId: string; displayName: string | null }>;
  selectedImageModel: string;
  outlineProvider: "template" | "llm" | string;
  outlineReady: boolean;
  outlineNote: string;
  outlineModels: Array<{ key: string; gatewayName: string; modelId: string; displayName: string | null }>;
  selectedOutlineModel: string;
  outlineLimits: { heading: number; body: number };
};

/** `plugin_runs.outline` 里 JSON 的形状（只在前端读取时用）。 */
export type OutlineDocumentDto = {
  source?: "template" | "llm" | "manual";
  modelId?: string;
  generatedAt?: string;
  editedAt?: string;
  pages: Array<{ index: number; heading: string; body: string }>;
  /** 生成/保存时算出的合规问题，刷新后仍能就地标注 */
  issues?: string[];
  /** 软提示（站外链接等） */
  warnings?: string[];
  original?: {
    pages: Array<{ index: number; heading: string; body: string }>;
    modelId?: string;
    generatedAt?: string;
    issues?: string[];
    warnings?: string[];
  };
};

export type PluginUnitDto = {
  id: string;
  runId: string;
  unitId: string;
  attemptNo: number;
  status: string;
  error: string;
  providerTaskId?: string;
  createdAt: string;
};

export type PluginCandidateDto = {
  id: string;
  runId: string;
  unitId: string;
  kind: "image" | "caption" | string;
  seq: number;
  relativePath: string;
  sha256: string;
  bytes: number;
  mime: string;
  status: "pending" | "adopted" | "rejected" | string;
};

export type PluginRunDto = {
  id: string;
  workId: string;
  pluginId: string;
  pluginVersion: string;
  status: string;
  outlineState: string;
  outline: string;
  inputRevision: number;
  costLimit: number;
  error: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  pluginName?: string;
  unitCount?: number;
};

function projectQuery(workspaceId?: string) {
  return workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
}

function jsonPost(method: "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown) {
  return {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

function currentReferenceWorkspaceId() {
  const stored = localStorage.getItem("ws.currentSpace");
  if (stored) return stored;
  throw new Error("尚未选择工作空间，请刷新后重试。");
}

export const api = {
  health: () => request("/api/health").then((r) => json<{ ok: boolean }>(r)),

  projects: (workspaceId?: string) =>
    request(`/api/projects${projectQuery(workspaceId)}`).then((r) =>
      json<{ projects: ProjectDto[] }>(r),
    ),
  createProject: (body: { title: string; intent?: string; topicId?: string | null; accountId?: string | null; workspace?: string }) =>
    request("/api/projects", jsonPost("POST", body)).then((r) => json<{ project: ProjectDto }>(r)),
  project: (id: string, workspaceId?: string) =>
    request(`/api/projects/${encodeURIComponent(id)}${projectQuery(workspaceId)}`).then((r) =>
      json<{ project: ProjectDto }>(r),
    ),
  patchProject: (id: string, body: { title?: string; intent?: string; status?: string; workspace?: string }) =>
    request(`/api/projects/${encodeURIComponent(id)}`, jsonPost("PATCH", body)).then((r) =>
      json<{ project: ProjectDto }>(r),
    ),
  addProjectMaterial: (
    projectId: string,
    body: {
      sourceType: "note" | "reference" | "asset";
      sourceId?: string | null;
      title: string;
      excerpt?: string;
      sourceUrl?: string | null;
      provenance?: unknown;
      workspace?: string;
    },
  ) =>
    request(`/api/projects/${encodeURIComponent(projectId)}/materials`, jsonPost("POST", body)).then((r) =>
      json<{ material: ProjectMaterialDto }>(r),
    ),
  removeProjectMaterial: (projectId: string, materialId: string, workspaceId?: string) =>
    request(
      `/api/projects/${encodeURIComponent(projectId)}/materials/${encodeURIComponent(materialId)}${projectQuery(workspaceId)}`,
      jsonPost("DELETE"),
    ).then((r) => json<{ ok: boolean }>(r)),
  createWork: (
    projectId: string,
    body: { form: WorkFormKey; title?: string; workspace?: string },
  ) =>
    request(`/api/projects/${encodeURIComponent(projectId)}/works`, jsonPost("POST", body)).then((r) =>
      json<{ work: WorkDetailDto }>(r),
    ),
  work: (id: string, workspaceId?: string) =>
    request(`/api/works/${encodeURIComponent(id)}${projectQuery(workspaceId)}`).then((r) =>
      json<{ work: WorkDetailDto }>(r),
    ),
  saveWorkDraft: (
    id: string,
    body: { title: string; body: unknown; expectedRevision: number; workspace?: string },
  ) =>
    request(`/api/works/${encodeURIComponent(id)}/draft`, jsonPost("PUT", body)).then((r) =>
      json<{ work: WorkDetailDto }>(r),
    ),
  importWorkJson: (
    id: string,
    body: { json: unknown; expectedRevision: number; title?: string; workspace?: string },
  ) =>
    request(`/api/works/${encodeURIComponent(id)}/import-json`, jsonPost("POST", body)).then((r) =>
      json<{ work: WorkDetailDto }>(r),
    ),
  deleteProject: (projectId: string, workspaceId?: string) =>
    request(`/api/projects/${encodeURIComponent(projectId)}${projectQuery(workspaceId)}`, {
      method: "DELETE",
    }).then((r) => json<{ ok: boolean }>(r)),
  spaceEntry: (workspaceId: string) =>
    request(`/api/spaces/${encodeURIComponent(workspaceId)}/entry`).then((r) =>
      json<{ workspaceId: string; enabled: boolean }>(r),
    ),
  setSpaceEntry: (workspaceId: string, enabled: boolean) =>
    request(`/api/spaces/${encodeURIComponent(workspaceId)}/entry`, jsonPost("PUT", { enabled })).then((r) =>
      json<{ workspaceId: string; enabled: boolean }>(r),
    ),
  finalizeWork: (id: string, body: { expectedRevision: number; workspace?: string }) =>
    request(`/api/works/${encodeURIComponent(id)}/finalize`, jsonPost("POST", body)).then((r) =>
      json<{ result: { revisionId: string; revisionNo: number } }>(r),
    ),
  checkWorkCompliance: (
    id: string,
    body: { title?: string; body?: unknown; platform?: string; workspace?: string },
  ) =>
    request(`/api/works/${encodeURIComponent(id)}/compliance-check`, jsonPost("POST", body)).then((r) =>
      json<{ compliance: WorkComplianceDto }>(r),
    ),
  exportWork: (
    id: string,
    body: { revisionId: string; purpose?: "general" | "production"; workspace?: string },
  ) =>
    request(`/api/works/${encodeURIComponent(id)}/export`, jsonPost("POST", body)).then((r) =>
      json<{
        packageId: string;
        fileName: string;
        status: string;
        reused: boolean;
        /** 交付前需补齐或核对的事项；空数组表示无 */
        pending: string[];
        /** 本包引用但当前已不可用的素材；复用旧包时也会返回 */
        staleMaterials: string[];
      }>(r),
    ),
  workPackageDownloadUrl: (workId: string, packageId: string, workspaceId?: string) =>
    `/api/works/${encodeURIComponent(workId)}/packages/${encodeURIComponent(packageId)}/download${projectQuery(workspaceId)}`,
  /** 上传图文作品用图；返回的 ref 直接写入条目 imageRef。 */
  uploadProjectAsset: (projectId: string, file: File, workspaceId?: string) => {
    const form = new FormData();
    form.append("file", file);
    return request(
      `/api/projects/${encodeURIComponent(projectId)}/assets${projectQuery(workspaceId)}`,
      { method: "POST", body: form },
    ).then((r) =>
      json<{ ok: boolean; reused: boolean; asset: { ref: string; url: string; sha256: string; bytes: number } }>(r),
    );
  },
  projectAssetUrl: (projectId: string, ref: string, workspaceId?: string) => {
    const file = ref.startsWith("asset:") ? ref.slice(6) : ref;
    return `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(file)}${projectQuery(workspaceId)}`;
  },
  /** 只读盘点项目图片孤儿，不删除任何文件。 */
  projectAssetOrphans: (workspaceId?: string) =>
    request(`/api/projects/assets/orphans${projectQuery(workspaceId)}`).then((r) =>
      json<ProjectAssetOrphanReport>(r),
    ),
  /** 清理确认无任何引用的项目图片；默认只清理超过 1 小时的文件。 */
  pruneProjectAssets: (body: { olderThanMs?: number; workspace?: string } = {}) =>
    request("/api/projects/assets/prune", jsonPost("POST", body)).then((r) =>
      json<{
        deleted: ProjectAssetOrphanEntry[];
        skipped: ProjectAssetOrphanEntry[];
        totalFiles: number;
        referencedFiles: number;
        missing: ProjectAssetOrphanReport["missing"];
      }>(r),
    ),

  /* ---------------- 受控插件（docs/36 S3） ---------------- */
  plugins: () =>
    request("/api/plugins").then((r) => json<{ plugins: PluginStatusDto[] }>(r)),
  /** 只读盘点终态运行里未采用且未被引用的候选图片，绝不删除账本或已采用文件。 */
  pluginCandidateOrphans: (workspaceId?: string) =>
    request(`/api/plugins/candidates/orphans${projectQuery(workspaceId)}`).then((r) =>
      json<PluginCandidateOrphanReport>(r),
    ),
  prunePluginCandidates: (body: { olderThanMs?: number; workspace?: string } = {}) =>
    request("/api/plugins/candidates/prune", jsonPost("POST", body)).then((r) =>
      json<{
        deleted: PluginCandidateOrphanEntry[];
        skipped: PluginCandidateOrphanEntry[];
        totalFiles: number;
        protectedFiles: number;
      }>(r),
    ),
  setPluginEnabled: (pluginId: string, enabled: boolean) =>
    request(`/api/plugins/${encodeURIComponent(pluginId)}`, jsonPost("PATCH", { enabled })).then((r) =>
      json<{ status: PluginStatusDto }>(r),
    ),
  setPluginProvider: (pluginId: string, provider: "mock" | "real", imageModelKey?: string) =>
    request(
      `/api/plugins/${encodeURIComponent(pluginId)}`,
      jsonPost("PATCH", { provider, imageModelKey }),
    ).then((r) => json<{ status: PluginStatusDto }>(r)),
  setPluginOutlineProvider: (
    pluginId: string,
    outlineProvider: "template" | "llm",
    outlineModelKey?: string,
  ) =>
    request(
      `/api/plugins/${encodeURIComponent(pluginId)}`,
      jsonPost("PATCH", { outlineProvider, outlineModelKey }),
    ).then((r) => json<{ status: PluginStatusDto }>(r)),
  projectCharacterAssets: (projectId: string, workspaceId?: string) =>
    request(
      `/api/projects/${encodeURIComponent(projectId)}/character-assets${projectQuery(workspaceId)}`,
    ).then((r) => json<{ assets: Array<{ id: string; accountId: string | null; path: string }> }>(r)),
  workPluginRuns: (workId: string, workspaceId?: string) =>
    request(
      `/api/works/${encodeURIComponent(workId)}/plugin-runs${projectQuery(workspaceId)}`,
    ).then((r) => json<{ runs: PluginRunDto[] }>(r)),
  createPluginRun: (
    workId: string,
    body: { pluginId: string; materialIds: string[]; characterAssetIds: string[]; workspace?: string },
  ) =>
    request(`/api/works/${encodeURIComponent(workId)}/plugin-runs`, jsonPost("POST", body)).then((r) =>
      json<{ run: PluginRunDto }>(r),
    ),
  pluginRun: (runId: string, workspaceId?: string) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}${projectQuery(workspaceId)}`).then((r) =>
      json<{ run: PluginRunDto; units: PluginUnitDto[]; candidates: PluginCandidateDto[]; versionMismatch?: boolean }>(r),
    ),
  pluginRunOutline: (runId: string, workspaceId?: string) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/outline`, jsonPost("POST", { workspace: workspaceId })).then(
      (r) => json<{ run: PluginRunDto; units: PluginUnitDto[]; candidates: PluginCandidateDto[]; versionMismatch?: boolean }>(r),
    ),
  updatePluginRunOutline: (
    runId: string,
    body: {
      pages: Array<{ index: number; heading: string; body: string }>;
      workspace?: string;
    },
  ) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/outline`, jsonPost("PATCH", body)).then(
      (r) => json<{ run: PluginRunDto; issues: string[]; warnings: string[] }>(r),
    ),
  restorePluginRunOutline: (runId: string, workspaceId?: string) =>
    request(
      `/api/plugin-runs/${encodeURIComponent(runId)}/outline/restore`,
      jsonPost("POST", { workspace: workspaceId }),
    ).then((r) => json<{ run: PluginRunDto; issues: string[]; warnings: string[] }>(r)),
  pluginRunConfirm: (runId: string, workspaceId?: string) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/confirm`, jsonPost("POST", { workspace: workspaceId })).then(
      (r) => json<{ run: PluginRunDto; units: PluginUnitDto[]; candidates: PluginCandidateDto[]; versionMismatch?: boolean }>(r),
    ),
  pluginRunExecute: (runId: string, workspaceId?: string) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/execute`, jsonPost("POST", { workspace: workspaceId })).then(
      (r) => json<{ run: PluginRunDto; units: PluginUnitDto[]; candidates: PluginCandidateDto[]; versionMismatch?: boolean }>(r),
    ),
  pluginRunRetry: (runId: string, unitId: string, workspaceId?: string) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/retry`, jsonPost("POST", { unitId, workspace: workspaceId })).then(
      (r) => json<{ outcome: { unitId: string; status: string }; run: { run: PluginRunDto; units: PluginUnitDto[]; candidates: PluginCandidateDto[] } }>(r),
    ),
  /** 人工核对结果未知的单元：凭外部证据裁定，不产生新的外部请求。 */
  pluginRunReconcile: (
    runId: string,
    body: {
      unitId: string;
      verdict: "confirmed_succeeded" | "confirmed_failed";
      note?: string;
      providerTaskId?: string;
      workspace?: string;
    },
  ) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/reconcile`, jsonPost("POST", body)).then((r) =>
      json<{ run: PluginRunDto; units: PluginUnitDto[]; candidates: PluginCandidateDto[] }>(r),
    ),
  pluginRunCancel: (runId: string, workspaceId?: string) =>    request(`/api/plugin-runs/${encodeURIComponent(runId)}/cancel`, jsonPost("POST", { workspace: workspaceId })).then(
      (r) => json<{ run: PluginRunDto; units: PluginUnitDto[]; candidates: PluginCandidateDto[]; versionMismatch?: boolean }>(r),
    ),
  pluginRunAdopt: (
    runId: string,
    body: { expectedDraftRevision: number; mode?: "merge" | "branch"; unitIds?: string[]; workspace?: string },
  ) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/adopt`, jsonPost("POST", body)).then((r) =>
      json<{ workId: string; mode: string; adopted: number; revision: string }>(r),
    ),
  pluginRunReject: (runId: string, body: { unitIds?: string[]; workspace?: string }) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}/reject`, jsonPost("POST", body)).then((r) =>
      json<{ runId: string; rejected: number }>(r),
    ),
  deletePluginRun: (runId: string, workspaceId?: string) =>
    request(`/api/plugin-runs/${encodeURIComponent(runId)}${projectQuery(workspaceId)}`, {
      method: "DELETE",
    }).then((r) => json<{ deleted: string }>(r)),
  pluginCandidateUrl: (runId: string, candidateId: string, workspaceId?: string) =>
    `/api/plugin-runs/${encodeURIComponent(runId)}/candidates/${encodeURIComponent(candidateId)}/file${projectQuery(workspaceId)}`,

  /* ---------------- 平台适配（docs/36 S4） ---------------- */
  platformRules: () => request("/api/platform-rules").then((r) => json<{ rules: PlatformRuleDto[] }>(r)),
  upsertPlatformRule: (body: {
    platform: string;
    contentType: string;
    version?: string;
    requiredOutputs?: string[];
    requiredFields?: string[];
    status?: string;
    source?: string;
    verifiedAt?: string | null;
  }) =>
    request("/api/platform-rules", jsonPost("POST", body)).then((r) => json<{ rule: PlatformRuleDto }>(r)),
  workAdaptations: (workId: string, workspaceId?: string) =>
    request(`/api/works/${encodeURIComponent(workId)}/adaptations${projectQuery(workspaceId)}`).then((r) =>
      json<{ adaptations: AdaptationDto[] }>(r),
    ),
  createAdaptation: (
    workId: string,
    body: { revisionId: string; ruleId: string; accountId?: string | null; workspace?: string },
  ) =>
    request(`/api/works/${encodeURIComponent(workId)}/adaptations`, jsonPost("POST", body)).then((r) =>
      json<{ adaptation: AdaptationDto; rule: PlatformRuleDto; readiness?: AdaptationReadinessDto }>(r),
    ),
  adaptation: (id: string, workspaceId?: string) =>
    request(`/api/adaptations/${encodeURIComponent(id)}${projectQuery(workspaceId)}`).then((r) =>
      json<{ adaptation: AdaptationDto; rule: PlatformRuleDto; readiness?: AdaptationReadinessDto }>(r),
    ),
  patchAdaptation: (
    id: string,
    body: {
      title?: string;
      summary?: string;
      body?: string;
      tags?: string[];
      mediaRefs?: string[];
      accountId?: string | null;
      workspace?: string;
    },
  ) =>
    request(`/api/adaptations/${encodeURIComponent(id)}`, jsonPost("PATCH", body)).then((r) =>
      json<{ adaptation: AdaptationDto; rule: PlatformRuleDto; readiness?: AdaptationReadinessDto }>(r),
    ),
  confirmAdaptation: (id: string, workspaceId?: string) =>
    request(`/api/adaptations/${encodeURIComponent(id)}/confirm`, jsonPost("POST", { workspace: workspaceId })).then(
      (r) => json<{ adaptation: AdaptationDto; rule: PlatformRuleDto; readiness?: AdaptationReadinessDto }>(r),
    ),
  adaptationDiff: (id: string, workspaceId?: string) =>
    request(`/api/adaptations/${encodeURIComponent(id)}/diff${projectQuery(workspaceId)}`).then((r) =>
      json<{
        master: { title: string; markdown: string };
        target: { title: string; summary: string; markdown: string };
        changed: { title: boolean; body: boolean; summary: boolean };
        ruleStatus: string;
      }>(r),
    ),
  exportAdaptation: (id: string, workspaceId?: string) =>
    request(`/api/adaptations/${encodeURIComponent(id)}/export`, jsonPost("POST", { workspace: workspaceId })).then(
      (r) =>
        json<{
          packageId: string;
          fileName: string;
          reused: boolean;
          ruleStatus: string;
          accountStatus?: "satisfied" | "unsatisfied" | "unknown";
          accountMessage?: string;
          missing: string[];
          reasons?: string[];
          publishable?: boolean;
          readyForManualSubmit?: boolean;
          packagedImages?: string[];
        }>(r),
    ),
  /** 旧期次 → 内容项目（只读旧表，不改期次）。 */
  importContentToProject: (contentId: string, workspaceId?: string) =>
    request(
      `/api/contents/${encodeURIComponent(contentId)}/import-to-project`,
      jsonPost("POST", { workspace: workspaceId }),
    ).then((r) =>
      json<{ projectId: string; workId: string; form: string; hadDraft: boolean; sourceCode: string }>(r),
    ),
  adaptationDownloadUrl: (id: string, workspaceId?: string) =>
    `/api/adaptations/${encodeURIComponent(id)}/download${projectQuery(workspaceId)}`,

  settings: () => request("/api/settings").then((r) => json<AppSettings>(r)),
  patchSettings: (body: unknown) =>
    request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<AppSettings>(r)),
  models: () =>
    request("/api/models").then((r) => json<{ models: string[]; error?: string }>(r)),
  /* 模型目录：大类 → 网关 → 模型 的二维配置 */
  modelCatalog: () =>
    request("/api/model-catalog").then((r) => json<ModelCatalog>(r)),
  seedModelCatalog: () =>
    request("/api/model-catalog/seed", { method: "POST" }).then((r) =>
      json<ModelCatalog>(r),
    ),
  saveGateway: (body: UpsertGatewayInput) =>
    request("/api/model-catalog/gateways", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ gateway: ModelGateway }>(r)),
  testGateway: (body: { id?: string; baseUrl?: string; apiKey?: string }) =>
    request("/api/model-catalog/gateways/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        latencyMs: number;
        count?: number;
        models?: string[];
        message?: string;
      }>(r),
    ),
  deleteGateway: (id: string) =>
    request(`/api/model-catalog/gateways/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }).then((r) => json<{ ok: boolean }>(r)),
  syncGatewayModels: (id: string) =>
    request(`/api/model-catalog/gateways/${encodeURIComponent(id)}/sync`, {
      method: "POST",
    }).then((r) => json<{ ok: boolean; added: number; total: number; error?: string }>(r)),
  addCatalogModel: (body: {
    gatewayId: string;
    modelId: string;
    category: ModelCategory;
    displayName?: string;
    supportsImageInput?: boolean;
    supportsTools?: boolean;
  }) =>
    request("/api/model-catalog/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ model: CatalogModel }>(r)),
  deleteCatalogModel: (key: string) =>
    request(`/api/model-catalog/models/${encodeURIComponent(key)}`, {
      method: "DELETE",
    }).then((r) => json<{ ok: boolean }>(r)),
  setModelDefaults: (body: {
    category: ModelCategory;
    gatewayId?: string | null;
    modelKey?: string | null;
  }) =>
    request("/api/model-catalog/defaults", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<ModelCatalog>(r)),
  testConnection: (model?: string) =>
    request("/api/settings/test-connection", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    }).then((r) => json<TestConnectionResult>(r)),
  chatSession: (account?: AccountKey, contentCode?: string | null) => {
    const q = new URLSearchParams();
    if (account) q.set("account", account);
    if (contentCode) q.set("contentCode", contentCode);
    const qs = q.toString();
    return request(`/api/chat/session${qs ? `?${qs}` : ""}`).then((r) =>
      json<{ id: string | null; messages: unknown[] }>(r),
    );
  },
  resetChatSession: (account?: AccountKey, contentCode?: string | null) =>
    request("/api/chat/session/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, contentCode: contentCode ?? null }),
    }).then((r) => json<{ ok: boolean }>(r)),
  toolResult: (body: unknown) =>
    request("/api/chat/tool-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; note: string }>(r)),
  contents: (account?: AccountKey, workspaceId?: string) => {
    const q = new URLSearchParams();
    if (account) q.set("account", account);
    if (workspaceId) q.set("workspace", workspaceId);
    return request(`/api/contents?${q}`).then((r) => json<{ contents: ContentRow[] }>(r));
  },
  topics: (account?: AccountKey, scope?: "account" | "space", workspaceId?: string) => {
    const q = new URLSearchParams();
    if (account) q.set("account", account);
    if (scope === "space") q.set("scope", "space");
    if (workspaceId) q.set("workspace", workspaceId);
    return request(`/api/topics?${q}`).then((r) => json<{ topics: TopicRow[] }>(r));
  },
  specs: (
    account?: AccountKey,
    includeArchived = false,
    includeWorkspace = false,
    workspaceId?: string,
  ) =>
    request(
      `/api/specs?${new URLSearchParams({
        ...(account ? { account } : {}),
        ...(workspaceId ? { workspace: workspaceId } : {}),
        ...(includeArchived ? { includeArchived: "true" } : {}),
        ...(includeWorkspace ? { includeWorkspace: "true" } : {}),
      }).toString()}`,
    ).then((r) => json<{ specs: SpecRow[] }>(r)),
  createSpec: (body: CreateAccountSpecInput) =>
    request("/api/specs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; spec: AccountSpecDto }>(r)),
  updateSpec: (id: string, body: UpdateAccountSpecInput, workspaceId?: string) =>
    request(`/api/specs/${encodeURIComponent(id)}${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ""}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; spec: AccountSpecDto }>(r)),
  setSpecActive: (id: string, active: boolean, workspaceId?: string) =>
    request(`/api/specs/${encodeURIComponent(id)}/active${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ""}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    }).then((r) => json<{ ok: boolean; spec: AccountSpecDto }>(r)),
  deleteSpec: (id: string, workspaceId?: string) =>
    request(`/api/specs/${encodeURIComponent(id)}${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ""}`, {
      method: "DELETE",
    }).then((r) => json<{ ok: boolean }>(r)),
  decomposeReference: (id: string, account?: AccountKey) =>
    request(`/api/specs/${encodeURIComponent(id)}/decompose`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account }),
    }).then((r) =>
      json<{
        ok: boolean;
        candidates: Array<{ topic_name: string; angle?: string; score?: number }>;
        createdTopicIds: string[];
        sourceTitle: string;
      }>(r),
    ),
  reorderSpecs: (account: AccountKey, specIds: string[]) =>
    request("/api/specs/reorder", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, specIds }),
    }).then((r) => json<{ ok: boolean; specs: AccountSpecDto[] }>(r)),

  ipCharacters: (account?: AccountKey, workspaceId?: string) =>
    request(
      `/api/ip-characters?${new URLSearchParams({
        ...(account ? { account } : {}),
        ...(workspaceId ? { workspace: workspaceId } : {}),
      }).toString()}`,
    ).then((r) => json<{ characters: IpCharacterDto[] }>(r)),
  createIpCharacter: (body: CreateIpCharacterInput) =>
    request("/api/ip-characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; character: IpCharacterDto }>(r)),
  updateIpCharacter: (id: string, body: UpdateIpCharacterInput, workspaceId?: string) =>
    request(`/api/ip-characters/${encodeURIComponent(id)}${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ""}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; character: IpCharacterDto }>(r)),
  setIpCharacterActive: (id: string, active: boolean, workspaceId?: string) =>
    request(`/api/ip-characters/${encodeURIComponent(id)}/active${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ""}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    }).then((r) => json<{ ok: boolean; character: IpCharacterDto }>(r)),
  deleteIpCharacter: (id: string, workspaceId?: string) =>
    request(`/api/ip-characters/${encodeURIComponent(id)}${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ""}`, {
      method: "DELETE",
    }).then((r) => json<{ ok: boolean }>(r)),
  reorderIpCharacters: (account: AccountKey, characterIds: string[]) =>
    request("/api/ip-characters/reorder", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, characterIds }),
    }).then((r) => json<{ ok: boolean; characters: IpCharacterDto[] }>(r)),

  referenceAssets: (account: AccountKey) =>
    request(`/api/accounts/reference-assets?account=${encodeURIComponent(account)}`).then(
      (r) => json<{ assets: IpCharacterAssetRef[] }>(r),
    ),
  /** 小助手是否可用（文本模型 + 密钥已配置）；用于 IP 形象引导降级 */
  agentAvailability: () =>
    request("/api/agent/availability").then(
      (r) => json<{ ok: boolean; available: boolean; modelId: string | null }>(r),
    ),
  /** 后台任务消耗统计（今日/近 7 天/全部，按能力分组 + 最近明细） */
  agentRunStats: () =>
    request("/api/agent-runs/stats").then((r) => json<{ stats: AgentRunStatsDto }>(r)),
  /** 上传一张 IP 形象参考图；同账号内重复图片会命中复用（reused=true）。可选 onProgress 上报 0–100 进度。 */
  uploadIpRefAsset: (
    account: AccountKey,
    file: File,
    onProgress?: (pct: number) => void,
  ) => {
    return new Promise<{ ok: boolean; reused: boolean; asset: { id: string; path: string; sha256: string } }>(
      (resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `/api/assets/upload?account=${encodeURIComponent(account)}`);
        if (onProgress) {
          xhr.upload.onprogress = (e) => {
            // 100% 交给 onload 统一标记，避免进度先满但响应未回
            if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
          };
        }
        xhr.onload = () => {
          const text = xhr.responseText;
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              resolve(JSON.parse(text));
            } catch {
              reject(new Error("上传响应解析失败"));
            }
            return;
          }
          let msg = text || xhr.statusText;
          try {
            const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
            if (typeof parsed.error === "string" && parsed.error.trim()) msg = parsed.error;
            else if (typeof parsed.message === "string" && parsed.message.trim()) msg = parsed.message;
          } catch {
            /* 非 JSON 用原文 */
          }
          reject(new Error(msg));
        };
        xhr.onerror = () => reject(new Error("网络错误，上传失败"));
        xhr.onabort = () => reject(new Error("上传已取消"));
        const form = new FormData();
        form.append("file", file);
        xhr.send(form);
      },
    );
  },
  skills: () =>
    request("/api/skills").then((r) => json<{ skills: SkillRow[] }>(r)),
  setSkillStages: (id: string, stages: string[]) =>
    request(`/api/skills/${encodeURIComponent(id)}/stages`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stages }),
    }).then((r) => json<{ ok: boolean; id: string; stages: string[] }>(r)),
  /* 创作空间（Space）：空间 ⊃ 多平台账号 */
  spaces: () =>
    request("/api/spaces").then((r) => json<{ spaces: WorkspaceDto[] }>(r)),
  createSpace: (body: {
    name: string;
    description?: string | null;
    color?: string | null;
  }) =>
    request("/api/spaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; space: WorkspaceDto }>(r)),
  updateSpace: (
    id: string,
    body: Partial<{
      name: string;
      description: string | null;
      color: string | null;
      lastPath: string;
    }>,
  ) =>
    request(`/api/spaces/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; space: WorkspaceDto }>(r)),
  deleteSpace: (id: string) =>
    request(`/api/spaces/${id}`, { method: "DELETE" }).then((r) =>
      json<{ ok: boolean; movedAccounts: number }>(r),
    ),
  accounts: (includeInactive = false) =>
    request(`/api/accounts${includeInactive ? "?includeInactive=1" : ""}`).then((r) =>
      json<{
        accounts: AccountDto[];
        relations: Array<{
          id: string;
          relation: string;
          score: number;
          answers: string;
          defaultStrategy: string;
          crossCapPct: number;
        }>;
      }>(r),
    ),
  /** 账号配置体检：只查配置完整性 */
  accountConfigHealth: () =>
    request("/api/accounts/config-health").then((r) =>
      json<{
        accounts: Array<{
          accountId: string;
          slug: string;
          name: string;
          platform: string;
          status: "ok" | "warn";
          missing: number;
          checks: Array<{
            key: string;
            label: string;
            status: "ok" | "warn";
            detail: string;
          }>;
        }>;
      }>(r),
    ),
  createAccount: (body: CreateAccountInput) =>
    request("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; account: AccountDto }>(r)),
  /** 为新账号生成「账号定位画像」初稿（失败不影响账号本身） */
  bootstrapProfile: (id: string) =>
    request(`/api/accounts/${encodeURIComponent(id)}/bootstrap-profile`, {
      method: "POST",
    }).then((r) => json<{ ok: boolean; mode?: "ai" | "fallback" }>(r)),
  updateAccount: (id: string, body: UpdateAccountInput) =>
    request(`/api/accounts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; account: AccountDto }>(r)),
  setAccountStatus: (id: string, status: "active" | "inactive") =>
    request(`/api/accounts/${encodeURIComponent(id)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    }).then((r) => json<{ ok: boolean; account: AccountDto }>(r)),
  deleteAccount: (id: string) =>
    request(`/api/accounts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }).then((r) =>
      json<{ ok: boolean; deletedId: string; fallbackAccountSlug: string | null; deletedCounts: Record<string, number> }>(r),
    ),
  // --- 公众号连接与草稿箱 ---
  wechatConfig: (accountId: string) =>
    request(`/api/accounts/${encodeURIComponent(accountId)}/wechat`).then((r) =>
      json<{ ok: boolean; config: WechatConfigDto | null; error?: string }>(r),
    ),
  saveWechatConfig: (
    accountId: string,
    body: { appId: string; appSecret?: string | null },
  ) =>
    request(`/api/accounts/${encodeURIComponent(accountId)}/wechat`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; config?: WechatConfigDto; error?: string }>(r)),
  clearWechatConfig: (accountId: string) =>
    request(`/api/accounts/${encodeURIComponent(accountId)}/wechat`, {
      method: "DELETE",
    }).then((r) => json<{ ok: boolean; error?: string }>(r)),
  testWechatConnection: (accountId: string) =>
    request(`/api/accounts/${encodeURIComponent(accountId)}/wechat/test`, {
      method: "POST",
    }).then((r) =>
      json<{
        ok: boolean;
        config?: WechatConfigDto;
        draftTotal?: number;
        error?: { code: string; message: string; egressIp?: string } | string;
      }>(r),
    ),
  pushWechatDraft: (code: string) =>
    request(`/api/contents/${encodeURIComponent(code)}/publish/wechat-draft`, {
      method: "POST",
    }).then((r) =>
      json<{
        ok: boolean;
        mediaId?: string;
        action?: "created" | "updated";
        title?: string;
        uploadedImages?: number;
        warnings?: string[];
        error?: { code: string; message: string; egressIp?: string } | string;
      }>(r),
    ),
  egressIp: () =>
    request("/api/system/egress-ip").then((r) =>
      json<{ ok: boolean; ip: string | null }>(r),
    ),
  search: (q: string, account?: AccountKey) => {
    const params = new URLSearchParams({ q });
    if (account) params.set("account", account);
    return request(`/api/search?${params}`).then((r) =>
      json<{ hits: SearchHit[]; error?: string }>(r),
    );
  },
  createTopic: (body: {
    account: AccountKey | null;
    workspace?: string | null;
    title: string;
    angle?: string;
    plannedDate?: string | null;
  }) =>
    request("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ topic: TopicRow; error?: string }>(r)),
  updateTopic: (id: string, body: { plannedDate?: string | null; title?: string; angle?: string | null }) =>
    request(`/api/topics/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ topic: TopicRow; error?: string }>(r)),
  launchTopic: (id: string, body: { account?: AccountKey | null; title?: string; angle?: string }) =>
    request(`/api/topics/${encodeURIComponent(id)}/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{ ok: boolean; created: boolean; projectId: string; workId: string | null; notes: string[]; error?: string }>(r),
    ),
  launchTopicMulti: (id: string, accounts: AccountKey[]) =>
    request(`/api/topics/${encodeURIComponent(id)}/launch-multi`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accounts }),
    }).then((r) =>
      json<{
        ok: boolean;
        results: { account: string; code: string | null; projectId: string; workId: string | null; error: string | null }[];
        codes: string[];
        projectId: string | null;
        workId: string | null;
        error?: string;
      }>(r),
    ),
  runQc: (code: string) =>
    request(`/api/contents/${encodeURIComponent(code)}/qc`, { method: "POST" }).then((r) =>
      json<{ content: ContentRow; notes: string[]; qc: QcPayload | null }>(r),
    ),
  exportPackage: (code: string) =>
    request(`/api/contents/${encodeURIComponent(code)}/export`, {
      method: "POST",
    }).then((r) =>
      json<{
        ok: boolean;
        outDir: string;
        versionDir?: string;
        version?: number;
        zipPath?: string;
        zipFileName?: string;
        latestZipPath?: string;
        images: string[];
        qc: { passed: boolean };
        orderWarnings?: string[];
        error?: string;
      }>(r),
    ),
  getExportZipUrl: (code: string, version?: number) =>
    `/api/contents/${encodeURIComponent(code)}/export/zip${version ? `?v=${version}` : ""}`,
  listExportVersions: (code: string) =>
    request(`/api/contents/${encodeURIComponent(code)}/exports`).then((r) =>
      json<{
        ok: boolean;
        code: string;
        versions: {
          version: number;
          createdAt: string;
          imageCount: number;
          /** 公众号首图（images/cover.*），没有封面时为 null */
          coverImage: string | null;
          zipFileName: string;
          zipAvailable: boolean;
          qcPassed: boolean;
          orderWarnings: string[];
          platform: string | null;
          downloadUrl: string;
        }[];
      }>(r),
    ),
  diffExportVersions: (code: string, from: number, to: number) =>
    request(
      `/api/contents/${encodeURIComponent(code)}/exports/diff?from=${from}&to=${to}`,
    ).then((r) =>
      json<{
        ok: boolean;
        diff: {
          code: string;
          from: number;
          to: number;
          caption: { added: string[]; removed: string[]; unchanged: number };
          images: { added: string[]; removed: string[]; unchanged: number };
          qc: {
            fromPassed: boolean;
            toPassed: boolean;
            fromRuleset: string | null;
            toRuleset: string | null;
          };
        };
      }>(r),
    ),

  radarSources: () =>
    request("/api/radar/sources").then((r) => json<{ sources: RadarSource[] }>(r)),
  saveRadarSource: (body: {
    id?: string;
    kind: RadarSource["kind"];
    name: string;
    url?: string | null;
    category?: string | null;
    fetchLimit?: number;
    enabled?: boolean;
  }) =>
    request("/api/radar/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ source: RadarSource }>(r)),
  testRadarSource: (body: {
    kind: RadarSource["kind"];
    name?: string;
    url?: string | null;
    fetchLimit?: number;
  }) =>
    request("/api/radar/sources/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        status: string;
        count: number;
        error: string | null;
        sample: Array<{ title: string; url: string; heat?: string | null; rank?: number | null }>;
      }>(r),
    ),
  deleteRadarSource: (id: string) =>
    request(`/api/radar/sources/${encodeURIComponent(id)}`, { method: "DELETE" }).then(
      (r) => json<{ ok: boolean }>(r),
    ),
  reorderRadarSources: (ids: string[]) =>
    request("/api/radar/sources/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }).then((r) => json<{ ok: boolean; sources: RadarSource[] }>(r)),
  apifyConfig: () => request("/api/radar/apify").then((r) => json<ApifyConfigDto>(r)),
  saveApifyConfig: (body: { token?: string }) =>
    request("/api/radar/apify", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean }>(r)),
  testApify: (token?: string) =>
    request("/api/radar/apify/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }).then((r) => json<{ ok: boolean; username?: string; error?: string }>(r)),
  radarSettings: (account: AccountKey) =>
    request(`/api/radar/settings?account=${account}`).then((r) =>
      json<{ account: AccountKey; threshold: number; enabled: boolean }>(r),
    ),
  saveRadarSettings: (body: {
    account: AccountKey;
    threshold?: number;
    enabled?: boolean;
  }) =>
    request("/api/radar/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; threshold: number; enabled: boolean }>(r)),
  radarItems: (
    account: AccountKey,
    opts?: { includeBelow?: boolean; limit?: number; workspaceId?: string },
  ) => {
    const q = new URLSearchParams({ account });
    if (opts?.workspaceId) q.set("workspace", opts.workspaceId);
    if (opts?.includeBelow) q.set("includeBelow", "1");
    if (opts?.limit) q.set("limit", String(opts.limit));
    return request(`/api/radar/items?${q}`).then((r) =>
      json<{ items: RadarItem[]; threshold: number; total: number; passed: number }>(r),
    );
  },
  radarRun: (account: AccountKey) =>
    request(`/api/radar/run?account=${account}`).then((r) => json<{ run: RadarRunInfo }>(r)),
  runRadar: (body: {
    account: AccountKey;
    score?: boolean;
    onlySourceIds?: string[];
    maxItemsPerSource?: number;
    /** false = 忽略源级冷却强制拉新（单源刷新默认已是 false） */
    respectInterval?: boolean;
  }) =>
    request("/api/radar/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        runId: string;
        status: string;
        fetched: number;
        afterUrlDedup: number;
        afterTopicDedup: number;
        scored: number;
        passed: number;
        totalPassed: number;
        threshold: number;
        scoreFailures: number;
        sources: Array<{ id: string; name: string; status: string; count: number; error: string | null }>;
      }>(r),
    ),
  radarAnalysis: (id: string) =>
    request(`/api/radar/items/${encodeURIComponent(id)}/analysis`).then((r) =>
      json<RadarAnalysis>(r),
    ),
  radarBlocks: (account: AccountKey) =>
    request(`/api/radar/blocks?account=${account}`).then((r) =>
      json<{ blocks: RadarBlockDef[] }>(r),
    ),
  enrichRadarItem: (id: string, account: AccountKey) =>
    request(`/api/radar/items/${encodeURIComponent(id)}/enrich`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account }),
    }).then((r) =>
      json<{ ok: boolean; blocks: Record<string, { title: string; content: string }> }>(r),
    ),
  scoreRadarItem: (id: string, account: AccountKey, enrich?: boolean) =>
    request(`/api/radar/items/${encodeURIComponent(id)}/score`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, enrich }),
    }).then((r) => json<{ ok: boolean; item: RadarItem }>(r)),
  scorePendingRadar: (account: AccountKey, limit?: number) =>
    request("/api/radar/score-pending", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, limit }),
    }).then((r) =>
      json<{
        ok: boolean;
        totalPending: number;
        attempted: number;
        scored: number;
        failed: number;
        passed: number;
      }>(r),
    ),
  sendRadarItem: (id: string, body?: { angle?: string }) =>
    request(`/api/radar/items/${encodeURIComponent(id)}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).then((r) => json<{ ok: boolean; topicId: string; created: boolean }>(r)),
  launchRadarItem: (
    id: string,
    account: AccountKey,
    body?: { angle?: string; direction?: string },
  ) =>
    request(`/api/radar/items/${encodeURIComponent(id)}/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, ...body }),
    }).then((r) => json<{ ok: boolean; code: null; projectId: string; workId: string | null; created: boolean; notes: string[] }>(r)),
  starRadarItem: (id: string, starred: boolean) =>
    request(`/api/radar/items/${encodeURIComponent(id)}/star`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ starred }),
    }).then((r) => json<{ ok: boolean; id: string; starred: boolean }>(r)),
  ignoreRadarItem: (id: string) =>
    request(`/api/radar/items/${encodeURIComponent(id)}/ignore`, { method: "POST" }).then(
      (r) => json<{ ok: boolean }>(r),
    ),
  layoutTheme: (account: AccountKey) =>
    request(`/api/layout/theme?account=${account}`).then((r) => json<LayoutThemeState>(r)),
  patchLayoutTheme: (account: AccountKey, theme: Partial<WechatThemeDto>) =>
    request("/api/layout/theme", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, theme }),
    }).then((r) => json<LayoutThemeState>(r)),
  applyLayoutTheme: (account: AccountKey, themeId: string) =>
    request("/api/layout/theme/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, themeId }),
    }).then((r) => json<LayoutThemeState>(r)),
  saveLayoutThemeAs: (account: AccountKey, name: string) =>
    request("/api/layout/theme/save-as", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, name }),
    }).then((r) => json<LayoutThemeState>(r)),
  deleteLayoutTheme: (account: AccountKey, id: string) =>
    request(`/api/layout/theme/${encodeURIComponent(id)}?account=${account}`, {
      method: "DELETE",
    }).then((r) => json<LayoutThemeState>(r)),
  renderTempLayout: (body: {
    markdown: string;
    account?: AccountKey;
    theme?: Partial<WechatThemeDto>;
  }) =>
    request("/api/layout/temp/render", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<RenderLayoutResult>(r)),
  wechatSource: () =>
    request("/api/source/wechat").then((r) => json<WechatSourceStatus>(r)),
  saveWechatSource: (body: {
    dataDir?: string;
    serviceUrl?: string;
    adminPassword?: string;
  }) =>
    request("/api/source/wechat", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; dataDir: string; serviceUrl: string }>(r)),
  mpToolsStatus: () =>
    request("/api/mp-tools/status").then((r) => json<MpToolsStatus>(r)),
  saveMpToolsConfig: (body: { baseUrl?: string; enabled?: boolean }) =>
    request("/api/mp-tools/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<MpToolsStatus>(r)),
  bindMyWorksProfile: (body: { workspaceId: string; url: string }) =>
    request("/api/my-works/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<MyWorksBindResult>(r)),
  syncMyWorksMore: (body: { accountId: string; cursor?: number }) =>
    request("/api/my-works/profiles/more", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{ ok: boolean; worksCount?: number; hasMore?: boolean; cursor?: number | string | null; error?: string }>(r),
    ),
  myWorksWorks: (opts: {
    workspaceId: string;
    accountId?: string;
    folderId?: string | null;
    limit?: number;
    offset?: number;
  }) => {
    const q = new URLSearchParams();
    q.set("workspaceId", opts.workspaceId);
    if (opts.accountId) q.set("accountId", opts.accountId);
    if (opts.folderId !== undefined) q.set("folderId", opts.folderId ?? "");
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.offset) q.set("offset", String(opts.offset));
    return request(`/api/my-works/works?${q}`).then((r) =>
      json<{ items: MyWorkItem[]; total: number }>(r),
    );
  },
  myWorksFolders: (workspaceId: string) =>
    request(`/api/my-works/folders?workspaceId=${encodeURIComponent(workspaceId)}`).then((r) =>
      json<{ items: MyWorkFolder[] }>(r),
    ),
  createMyWorksFolder: (body: { workspaceId: string; name: string }) =>
    request("/api/my-works/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ folder: MyWorkFolder }>(r)),
  renameMyWorksFolder: (id: string, name: string, workspaceId: string) =>
    request(`/api/my-works/folders/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }).then((r) => json<{ folder: MyWorkFolder }>(r)),
  deleteMyWorksFolder: (id: string, workspaceId: string) =>
    request(`/api/my-works/folders/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "DELETE" }).then((r) =>
      json<{ ok: boolean }>(r),
    ),
  myWorkMedia: (workId: string) =>
    request(`/api/my-works/works/${encodeURIComponent(workId)}/media`).then((r) =>
      json<{ items: MyWorkMedia[] }>(r),
    ),
  myWorkComments: (workId: string) =>
    request(`/api/my-works/works/${encodeURIComponent(workId)}/comments`).then((r) =>
      json<{ items: MyWorkComment[] }>(r),
    ),
  syncMyWorkComments: (workId: string) =>
    request(`/api/my-works/works/${encodeURIComponent(workId)}/comments/sync`, {
      method: "POST",
    }).then((r) => json<{ ok: boolean; added: number; error?: string }>(r)),
  wechatArticles: (opts?: { account?: string; limit?: number; offset?: number }) => {
    const q = new URLSearchParams();
    if (opts?.account) q.set("account", opts.account);
    if (opts?.limit) q.set("limit", String(opts.limit));
    if (opts?.offset) q.set("offset", String(opts.offset));
    return request(`/api/source/wechat/articles?${q}`).then((r) =>
      json<{
        items: WechatArticleDto[];
        total: number;
        accounts: WechatAccountDto[];
        diagnostics?: SourceDiagnostics;
        error?: string;
      }>(r),
    );
  },
  wechatArticleFile: (absPath: string) =>
    `/api/source/wechat/file?path=${encodeURIComponent(absPath)}`,
  collectWechat: (body: { fakeid: string; accountName?: string; limit?: number }) =>
    request("/api/source/wechat/collect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; taskId: string }>(r)),
  searchSource: () =>
    request("/api/source/search").then((r) => json<SearchConfigDto>(r)),
  saveSearchSource: (body: {
    provider?: SearchConfigDto["provider"];
    tavilyKey?: string;
    firecrawlKey?: string;
  }) =>
    request("/api/source/search", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean } & SearchConfigDto>(r)),
  testSearchSource: (body?: {
    provider?: SearchConfigDto["provider"];
    tavilyKey?: string;
    firecrawlKey?: string;
    query?: string;
  }) =>
    request("/api/source/search/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).then((r) => json<SearchTestResult>(r)),


  // --- M2: 企微 + 飞书 Webhook 通知中心 ---
  notificationConfig: () =>
    request("/api/notifications/config").then((r) =>
      json<{
        ok: boolean;
        config: {
          enabled: boolean;
          wecomWebhook: string;
          feishuWebhook: string;
          events: {
            awaitingConfirm: boolean;
            published: boolean;
            error: boolean;
            digest: boolean;
          };
          lastTest?: {
            channel: "wecom" | "feishu";
            ok: boolean;
            message: string;
            ts: string;
          } | null;
        };
      }>(r),
    ),
  saveNotificationConfig: (body: {
    enabled?: boolean;
    wecomWebhook?: string;
    feishuWebhook?: string;
    events?: {
      awaitingConfirm?: boolean;
      published?: boolean;
      error?: boolean;
      digest?: boolean;
    };
  }) =>
    request("/api/notifications/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        config: {
          enabled: boolean;
          wecomWebhook: string;
          feishuWebhook: string;
          events: {
            awaitingConfirm: boolean;
            published: boolean;
            error: boolean;
            digest: boolean;
          };
          lastTest?: {
            channel: "wecom" | "feishu";
            ok: boolean;
            message: string;
            ts: string;
          } | null;
        };
      }>(r),
    ),
  testNotification: (channel: "wecom" | "feishu", webhook?: string) =>
    request("/api/notifications/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel, webhook }),
    }).then((r) =>
      json<{
        ok: boolean;
        result: { channel: string; ok: boolean; fallbackText?: boolean; error?: string };
      }>(r),
    ),

  // --- M3: 多平台发布记录 + 防重锁 + 链接回填 ---
  publications: (code: string) =>
    request(`/api/contents/${encodeURIComponent(code)}/publications`).then((r) =>
      json<{
        ok: boolean;
        publications: Array<{
          id: string;
          contentId: string;
          platform: string;
          platformLabel: string;
          state: string;
          stateLabel: string;
          locked: boolean;
          plannedAt: string | null;
          publishedAt: string | null;
          publishedTitle: string | null;
          url: string | null;
          detail: string | null;
          screenshotPath: string | null;
          drift: { drifted: boolean; diffMinutes: number; message: string | null };
          /** F5：发布时的文案快照 */
          snapshot: {
            title: string;
            caption: string;
            tags: string[];
            capturedAt: string;
            artifactId: string | null;
            artifactVersion: number | null;
          } | null;
          snapshotDrift: {
            changed: boolean;
            fields: Array<"title" | "caption" | "tags">;
            message: string | null;
          };
          updatedAt: string;
        }>;
      }>(r),
    ),
  /** F5：用当前最新草稿覆盖该平台的发布文案快照 */
  capturePublicationSnapshot: (code: string, platform: string) =>
    request(
      `/api/contents/${encodeURIComponent(code)}/publications/${encodeURIComponent(platform)}/snapshot`,
      { method: "POST" },
    ).then((r) => json<{ ok: boolean; error?: string }>(r)),
  upsertPublication: (
    code: string,
    platform: string,
    body: {
      state: string;
      plannedAt?: string | null;
      publishedAt?: string | null;
      publishedTitle?: string | null;
      url?: string | null;
      detail?: string | null;
      force?: boolean;
    },
  ) =>
    request(
      `/api/contents/${encodeURIComponent(code)}/publications/${encodeURIComponent(platform)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    ).then((r) => json<{ ok: boolean; error?: string }>(r)),

  // --- P8: 清空重置工作台（保留模型/数据源配置） ---
  resetWorkspace: (confirm: string) =>
    request("/api/system/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm }),
    }).then((r) =>
      json<{ ok: boolean; totalRows: number; clearedDirs: string[] }>(r),
    ),
  // --- M4: 系统体检（Doctor）+ 调度热配置 ---
  systemDoctor: () =>
    request("/api/system/doctor").then((r) =>
      json<{
        ok: boolean;
        report: {
          checkedAt: string;
          overall: "ok" | "warn" | "error";
          items: Array<{
            id: string;
            name: string;
            status: "ok" | "warn" | "error";
            detail: string;
            suggestion?: string;
          }>;
        };
      }>(r),
    ),
  systemSchedules: () =>
    request("/api/system/schedules").then((r) =>
      json<{
        ok: boolean;
        running: boolean;
        schedules: {
          enabled: boolean;
          radar: { mode: "interval"; minutes: number } | { mode: "daily"; times: string[] };
          metricsCollect:
            | { mode: "interval"; minutes: number }
            | { mode: "daily"; times: string[] };
          weeklyDigest: { enabled: boolean; weekday: number; time: string };
          updatedAt?: string;
        };
      }>(r),
    ),
  saveSystemSchedules: (body: {
    enabled: boolean;
    radar: { mode: "interval"; minutes: number } | { mode: "daily"; times: string[] };
    metricsCollect: { mode: "interval"; minutes: number } | { mode: "daily"; times: string[] };
    weeklyDigest: { enabled: boolean; weekday: number; time: string };
    expectedUpdatedAt?: string | null;
  }) =>
    request("/api/system/schedules", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        running: boolean;
        schedules: {
          enabled: boolean;
          radar: { mode: "interval"; minutes: number } | { mode: "daily"; times: string[] };
          metricsCollect:
            | { mode: "interval"; minutes: number }
            | { mode: "daily"; times: string[] };
          weeklyDigest: { enabled: boolean; weekday: number; time: string };
          updatedAt?: string;
        };
      }>(r),
    ),

  /** 最近任务执行（F3：「已处理到」）。按任务类型各取一条最近记录。 */
  systemJobs: () =>
    request("/api/system/jobs").then((r) =>
      json<{
        ok: boolean;
        running: boolean;
        jobs: Array<{
          id: string;
          type: string;
          status: string;
          mode: string;
          lastRunAt: string | null;
          nextRunAt: string | null;
          error: string | null;
          attempts: number;
        }>;
      }>(r),
    ),

  // --- M5: 小红书 / 公众号只读自动采数（独立 Chrome Profile + CDP） ---
  chromeCollectStatus: (account?: AccountKey) =>
    request(
      `/api/collect/chrome/status${account ? `?account=${encodeURIComponent(account)}` : ""}`,
    ).then((r) =>
      json<{
        ok: boolean;
        chromeAvailable: boolean;
        chromeBin: string | null;
        platform: string;
        loginUrl: string;
        config: {
          enabled: boolean;
          port: number;
          profileDir: string;
          expectedIdentity: string;
          lastRun?: {
            ts: string;
            ok: boolean;
            identity?: string | null;
            matchedCount: number;
            unmatchedCount: number;
            followers?: number | null;
            error?: string;
          } | null;
        };
      }>(r),
    ),
  saveChromeCollectConfig: (body: {
    account?: AccountKey;
    enabled?: boolean;
    port?: number;
    expectedIdentity?: string;
  }) =>
    request("/api/collect/chrome/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean }>(r)),
  openChromeCollectLogin: (account?: AccountKey) =>
    request("/api/collect/chrome/open-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account }),
    }).then((r) => json<{ ok: boolean; port: number; loginUrl: string; error?: string }>(r)),
  runChromeCollect: (account?: AccountKey) =>
    request("/api/collect/chrome/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account }),
    }).then((r) =>
      json<{
        ok: boolean;
        result: {
          matched: Array<{ code: string; title: string; views: number | null }>;
          unmatched: Array<{ title: string }>;
          followers: number | null;
        };
        error?: string;
      }>(r),
    ),

  // --- M11: 小红书后台数据看板（账号概览 / 内容分析 / 粉丝数据） ---
  collectDashboard: (account?: AccountKey) =>
    request(`/api/dashboard/collect${account ? `?account=${encodeURIComponent(account)}` : ""}`, {
      method: "POST",
    }).then((r) =>
      json<{
        ok: boolean;
        accountSlug?: string;
        results?: Record<
          string,
          { ok: boolean; error?: string; identity?: string | null }
        >;
        error?: string;
      }>(r),
    ),
  dashboardSnapshots: (account?: AccountKey) =>
    request(`/api/dashboard/snapshots${account ? `?account=${encodeURIComponent(account)}` : ""}`).then(
      (r) =>
        json<{
          ok: boolean;
          accountSlug?: string;
          snapshots?: Record<
            string,
            { day: string; collectedAt: string; payload: Record<string, unknown> }
          >;
          readErrors?: Record<string, string>;
          error?: string;
        }>(r),
    ),
  dashboardLoginStatus: (account?: AccountKey) =>
    request(
      `/api/dashboard/login-status${account ? `?account=${encodeURIComponent(account)}` : ""}`,
    ).then((r) =>
      json<{
        ok: boolean;
        accountSlug?: string;
        platform?: string;
        loggedIn?: boolean;
        identity?: string | null;
        error?: string;
      }>(r),
    ),
  dashboardOpenLogin: (account?: AccountKey) =>
    request(`/api/dashboard/open-login${account ? `?account=${encodeURIComponent(account)}` : ""}`, {
      method: "POST",
    }).then((r) =>
      json<{
        ok: boolean;
        accountSlug?: string;
        platform?: string;
        opened?: boolean;
        alreadyRunning?: boolean;
        error?: string;
      }>(r),
    ),

  // --- M6: 远程安全访问（口令 / 企微飞书 6 位验证码 / 隧道状态） ---
  remoteAuthStatus: () =>
    request("/api/auth/remote/status").then((r) =>
      json<{
        ok: boolean;
        authenticated: boolean;
        status: {
          enabled: boolean;
          hasPasscode: boolean;
          allowWebhookOtp: boolean;
          webhookConfigured: boolean;
          sessionTtlDays: number;
          tunnelEnabled: boolean;
          tunnelTargetUrl: string;
          cloudflaredAvailable: boolean;
          cloudflaredBin: string | null;
          activeSessionsCount: number;
          updatedAt: string;
        };
      }>(r),
    ),
  saveRemoteAuthConfig: (body: {
    enabled?: boolean;
    passcode?: string;
    clearPasscode?: boolean;
    allowWebhookOtp?: boolean;
    sessionTtlDays?: number;
    tunnelEnabled?: boolean;
    tunnelTargetUrl?: string;
  }) =>
    request("/api/auth/remote/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        token?: string;
        expiresAt?: string;
        status: {
          enabled: boolean;
          hasPasscode: boolean;
          allowWebhookOtp: boolean;
          webhookConfigured: boolean;
          sessionTtlDays: number;
          tunnelEnabled: boolean;
          tunnelTargetUrl: string;
          cloudflaredAvailable: boolean;
          cloudflaredBin: string | null;
          activeSessionsCount: number;
          updatedAt: string;
        };
      }>(r),
    ),
  requestRemoteOtp: () =>
    request("/api/auth/remote/request-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).then((r) => json<{ ok: boolean; expiresInSec: number; deliveredChannels: number }>(r)),
  remoteLogin: (body: { mode: "passcode" | "otp"; secret: string }) =>
    request("/api/auth/remote/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; token: string; expiresAt: string }>(r)),
  remoteLogout: () =>
    request("/api/auth/remote/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).then((r) => json<{ ok: boolean }>(r)),

  // --- M7: iOS Scriptable 只读数据小组件 ---
  widgetConfig: (account?: AccountKey) =>
    request(`/api/widget/config${account ? `?account=${encodeURIComponent(account)}` : ""}`).then(
      (r) =>
        json<{
          ok: boolean;
          config: { enabled: boolean; token: string; baseUrl: string; updatedAt: string };
          loaderCode: string;
          preview: {
            account: { name: string; slug: string };
            followers: { total: number | null; gain7d: number | null };
            totals: { views: number; interactions: number };
            tasks: { awaitingConfirm: number; readyToPublish: number };
            latestEpisode: { displayCode: string; title: string; views: number } | null;
          };
        }>(r),
    ),
  saveWidgetConfig: (body: {
    enabled?: boolean;
    baseUrl?: string;
    rotateToken?: boolean;
    account?: AccountKey;
  }) =>
    request("/api/widget/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        config: { enabled: boolean; token: string; baseUrl: string; updatedAt: string };
        loaderCode: string;
      }>(r),
    ),

  // --- M9: 商业转化归因（UTM Campaign / 店铺防串库 / ROI 看板） ---
  conversionOverview: (account?: AccountKey) =>
    request(
      `/api/conversions/overview${account ? `?account=${encodeURIComponent(account)}` : ""}`,
    ).then((r) =>
      json<{
        ok: boolean;
        account: { id: string; slug: string; name: string; platform: string };
        shopConfig: {
          accountSlug: string;
          expectedShopName: string;
          defaultLandingUrl: string;
          updatedAt: string;
        };
        summary: {
          totalClicks: number;
          totalLeads: number;
          totalOrders: number;
          grossYuan: number;
          refundYuan: number;
          netYuan: number;
          rpmYuan: number | null;
          viewToOrderRate: number | null;
        };
        campaigns: Array<{
          id: string;
          contentId: string;
          code: string;
          displayCode: string;
          title: string;
          campaignKey: string;
          targetUrl: string;
          trackedUrl: string;
          shopName: string | null;
          views: number;
          clicks: number;
          leads: number;
          orders: number;
          grossYuan: number;
          refundYuan: number;
          netYuan: number;
          rpmYuan: number | null;
          conversionRate: number | null;
          updatedAt: string;
        }>;
        daily: Array<{
          day: string;
          shopName: string;
          visitors: number;
          leads: number;
          orders: number;
          grossYuan: number;
          refundYuan: number;
          netYuan: number;
        }>;
      }>(r),
    ),
  saveConversionShopConfig: (body: {
    account?: AccountKey;
    expectedShopName?: string;
    defaultLandingUrl?: string;
  }) =>
    request("/api/conversions/shop-config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean }>(r)),
  upsertConversionCampaign: (body: {
    contentCode: string;
    targetUrl?: string;
    shopName?: string | null;
    clicks?: number | string | null;
    leads?: number | string | null;
    orders?: number | string | null;
    grossYuan?: number | string | null;
    refundYuan?: number | string | null;
  }) =>
    request("/api/conversions/campaign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean }>(r)),
  importConversionsCsv: (body: { csv: string; shopName?: string }) =>
    request("/api/conversions/import-csv", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{ ok: boolean; imported: number; failed: Array<{ line: number; reason: string }> }>(r),
    ),

  // --- M10: Chrome 插件与参考库（画廊 / 时间轴 / 博主） ---
  extensionStatus: (opts?: { account?: AccountKey; url?: string }) => {
    const q = new URLSearchParams();
    if (opts?.account) q.set("account", opts.account);
    if (opts?.url) q.set("url", opts.url);
    return request(`/api/extension/status?${q}`).then((r) =>
      json<{
        ok: boolean;
        version: string;
        activeAccount: string | null;
        activeAccountName?: string;
        extensionDistPath: string;
        extensionBuilt: boolean;
        accounts: Array<{ id: string; slug: string; name: string; platform: string }>;
        existingEntry?: {
          id: string;
          title: string;
          capturedAt: string;
          starred: boolean;
          tags?: string[];
          userNotes?: string;
        } | null;
      }>(r),
    );
  },
  references: (opts?: {
    account?: AccountKey;
    workspaceId?: string;
    platform?: string;
    kind?: string;
    bloggerId?: string;
    tag?: string;
    starred?: boolean;
    q?: string;
    sort?: "captured_desc" | "likes_desc" | "favorites_desc" | "published_desc";
  }) => {
    const q = new URLSearchParams();
    if (opts?.account) q.set("account", opts.account);
    if (opts?.workspaceId) q.set("workspace", opts.workspaceId);
    if (opts?.platform && opts.platform !== "all") q.set("platform", opts.platform);
    if (opts?.kind) q.set("kind", opts.kind);
    if (opts?.bloggerId) q.set("bloggerId", opts.bloggerId);
    if (opts?.tag) q.set("tag", opts.tag);
    if (opts?.starred) q.set("starred", "1");
    if (opts?.q) q.set("q", opts.q);
    if (opts?.sort) q.set("sort", opts.sort);
    return request(`/api/references?${q}`).then((r) =>
      json<{
        ok: boolean;
        items: ReferenceItemDto[];
        counts: {
          total: number;
          xhs: number;
          zhihu: number;
          wechat_mp: number;
          web: number;
          starred: number;
          bloggers: number;
        };
        allTags: Array<{ tag: string; count: number }>;
      }>(r),
    );
  },
  referenceBloggers: (account?: AccountKey, workspaceId?: string) => {
    const q = new URLSearchParams();
    if (account) q.set("account", account);
    if (workspaceId) q.set("workspace", workspaceId);
    return request(`/api/references/bloggers?${q}`).then((r) =>
      json<{ ok: boolean; bloggers: ReferenceBloggerDto[] }>(r),
    );
  },
  captureReferenceItem: (body: {
    account?: AccountKey;
    downloadCover?: boolean;
    item: {
      kind?: ReferenceItemDto["kind"];
      platform?: ReferenceItemDto["platform"];
      externalId?: string | null;
      sourceUrl: string;
      title: string;
      authorName?: string | null;
      authorHandle?: string | null;
      authorAvatarUrl?: string | null;
      authorHomepageUrl?: string | null;
      excerpt?: string | null;
      contentMd?: string | null;
      coverUrl?: string | null;
      media?: Array<{ url: string; type?: "image" | "video" }>;
      stats?: {
        views?: number | string | null;
        likes?: number | string | null;
        favorites?: number | string | null;
        comments?: number | string | null;
        shares?: number | string | null;
      };
      comments?: Array<{
        id?: string;
        author?: string;
        content: string;
        likes?: number | null;
      }>;
      tags?: string[];
      analysis?: {
        userNotes?: string;
        hook?: string;
        structure?: string;
        borrowAngle?: string;
      };
      publishedAt?: string | null;
    };
  }) =>
    request("/api/extension/capture/item", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      json<{
        ok: boolean;
        entryId: string;
        entry: ReferenceItemDto;
        duplicate: boolean;
        updated: boolean;
        bloggerId: string | null;
      }>(r),
    ),
  updateReferenceItem: (
    id: string,
    patch: {
      title?: string;
      contentMd?: string;
      tags?: string[];
      starred?: boolean;
      analysis?: {
        userNotes?: string;
        hook?: string;
        structure?: string;
        borrowAngle?: string;
      };
    },
  ) => {
    const q = new URLSearchParams({ workspace: currentReferenceWorkspaceId() });
    return request(`/api/references/${encodeURIComponent(id)}?${q}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<{ ok: boolean; item: ReferenceItemDto }>(r));
  },
  deleteReferenceItem: (id: string) => {
    const q = new URLSearchParams({ workspace: currentReferenceWorkspaceId() });
    return request(`/api/references/${encodeURIComponent(id)}?${q}`, { method: "DELETE" }).then((r) =>
      json<{ ok: boolean }>(r),
    );
  },
  deleteReferenceBlogger: (id: string, deleteNotes?: boolean) => {
    const q = new URLSearchParams({ workspace: currentReferenceWorkspaceId() });
    if (deleteNotes) q.set("deleteNotes", "1");
    return request(`/api/references/bloggers/${encodeURIComponent(id)}?${q}`, { method: "DELETE" })
      .then((r) => json<{ ok: boolean }>(r));
  },
  convertReferenceToTopic: (
    id: string,
    body?: { title?: string; angle?: string; plannedDate?: string | null; forceNew?: boolean },
  ) =>
    request(`/api/references/${encodeURIComponent(id)}/to-topic`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).then((r) => json<{ ok: boolean; topic: TopicRow; created: boolean }>(r)),
  launchFromReference: (id: string, body?: { title?: string; angle?: string }) =>
    request(`/api/references/${encodeURIComponent(id)}/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).then((r) =>
      json<{
        ok: boolean;
        created: boolean;
        code: null;
        projectId: string;
        workId: string | null;
        content: ContentRow | null;
        notes: string[];
      }>(r),
    ),
};

export interface ReferenceItemDto {
  id: string;
  accountId: string;
  bloggerId: string | null;
  bloggerName: string | null;
  kind:
    | "xhs_note"
    | "zhihu_answer"
    | "zhihu_article"
    | "wechat_article"
    | "web_article"
    | "selection";
  platform: "xhs" | "zhihu" | "wechat_mp" | "web";
  externalId: string | null;
  sourceUrl: string;
  dedupKey: string;
  title: string;
  authorName: string | null;
  authorHandle: string | null;
  authorAvatarUrl: string | null;
  authorHomepageUrl: string | null;
  excerpt: string | null;
  contentMd: string;
  coverUrl: string | null;
  localCoverPath: string | null;
  media: Array<{
    url: string;
    localPath?: string | null;
    width?: number | null;
    height?: number | null;
    type?: "image" | "video";
  }>;
  stats: {
    views?: number | null;
    likes?: number | null;
    favorites?: number | null;
    comments?: number | null;
    shares?: number | null;
  };
  comments: Array<{
    id?: string;
    author?: string;
    content: string;
    likes?: number | null;
    createdAt?: string | null;
    subComments?: Array<{ author?: string; content: string; likes?: number | null }>;
  }>;
  tags: string[];
  analysis: {
    userNotes?: string;
    hook?: string;
    structure?: string;
    borrowAngle?: string;
  };
  starred: boolean;
  publishedAt: string | null;
  capturedAt: string;
  launchedTopicId: string | null;
  launchedContentId: string | null;
  launchedContentCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReferenceBloggerDto {
  id: string;
  accountId: string;
  platform: string;
  externalUserId: string;
  nickname: string;
  handle: string | null;
  avatarUrl: string | null;
  localAvatarPath: string | null;
  bio: string | null;
  homepageUrl: string;
  followersCount: number | null;
  likesCount: number | null;
  notesCount: number | null;
  tags: string[];
  note: string | null;
  lastCollectedAt: string | null;
  capturedNotesCount: number;
  avgLikes: number;
  topNoteTitle: string | null;
  createdAt: string;
  updatedAt: string;
}
