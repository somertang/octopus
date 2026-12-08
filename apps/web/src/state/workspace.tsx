import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ACCOUNTS,
  getPlatformSpec,
  resolveWorkspaceColor,
  type AccountDto,
  type AccountKey,
  type AppSettings,
  type Platform,
  type WorkspaceDto,
} from "@ws/shared";
import { toast } from "sonner";
import { api } from "@/lib/api";

type SwitchOpts = {
  toast?: boolean;
  currentPath?: string;
  onNavigate?: (path: string) => void;
};

type WorkspaceState = {
  account: AccountKey;
  accounts: AccountDto[];
  allAccounts: AccountDto[];
  /** 账号列表是否已完成首次加载（区分「加载中」与「确实没有账号」）。 */
  accountsLoaded: boolean;
  /** 是否存在真实账号。为 false 时不要在界面上展示任何账号身份。 */
  hasAccounts: boolean;
  /**
   * 当前真实账号的 ID；零账号空间为 null。
   * 写入 accountId 外键时必须用这个值，绝不能用 currentAccount.id——
   * 后者在零账号时会回退到硬编码占位 acct_xhs，写进外键会触发 FK 失败。
   */
  currentAccountId: string | null;
  currentAccount: AccountDto;
  currentPlatform: Platform;
  /** 创作空间列表：空间 ⊃ 多平台账号（第一层容器） */
  spaces: WorkspaceDto[];
  /** 当前聚焦的创作空间；未指定时跟随当前账号所属空间 */
  currentSpace: WorkspaceDto | null;
  /**
   * 当前空间内一个平台账号都没有。
   *
   * 此时 `currentAccount` 仍会回退到上一个账号（大量页面依赖它做类型安全兜底），
   * 但继续渲染那个账号的数据会让人误以为「空空间里长着别人的内容」。
   * 布局层据此拦成空空间引导，避免跨空间串数据。
   */
  spaceEmpty: boolean;
  switchSpace: (spaceId: string) => void;
  theme: "light" | "dark";
  /** 左侧菜单栏是否折叠为窄条（只留图标）。纯显示偏好，存本机。 */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  agentOpen: boolean;
  agentWide: boolean;
  settings: AppSettings | null;
  liveChat: boolean;
  setLiveChat: (v: boolean) => void;
  /** When on a content pipeline page, Agent uses stage tools. */
  activeContentCode: string | null;
  setActiveContentCode: (code: string | null) => void;
  /** 当前单期内容的平台（xhs / wechat_mp …），由内容页从数据库读到后写入。 */
  activeContentPlatform: string | null;
  setActiveContentPlatform: (platform: string | null) => void;
  /** 当前单期内容所处阶段（brief / research / storyboard / draft / images / layout / qc / publish）。 */
  activeContentStage: string | null;
  setActiveContentStage: (stage: string | null) => void;
  /**
   * 热点广场正在「问小助手」的条目 id。
   *
   * 只在热点广场点「让小助手帮我想角度」时写入，离开该条目或关闭抽屉即清空。
   * 带上它时 /api/chat 会挂载 radar 只读工具，让 agent 能读到可核验事实。
   */
  activeRadarItemId: string | null;
  setActiveRadarItemId: (id: string | null) => void;
  /**
   * 小助手为某条热点产出的角度建议（来自 suggest_topic_angles 工具输出）。
   * 抽屉据此渲染「小助手建议」，用户点一条即套用到对应方向。
   */
  radarAngleSuggestions: {
    itemId: string;
    angles: Array<{ direction: string; angle: string; why: string }>;
  } | null;
  setRadarAngleSuggestions: (
    v: {
      itemId: string;
      angles: Array<{ direction: string; angle: string; why: string }>;
    } | null,
  ) => void;
  /** 待发送给 Agent 栏的指令（用于从关闭状态一键打开并自动发送，避免事件竞态）。 */
  pendingAgentPrompt: string | null;
  setPendingAgentPrompt: (prompt: string | null) => void;
  /** Agent 场景：ip-character = 账户页创建 IP 形象引导；null = 普通对话 */
  agentScene: string | null;
  setAgentScene: (scene: string | null) => void;
  triggerAgentPrompt: (prompt: string) => void;
  switchAccount: (next: AccountKey, opts?: SwitchOpts) => void;
  toggleTheme: () => void;
  setAgentOpen: (v: boolean) => void;
  setAgentWide: (v: boolean) => void;
  refreshSettings: () => Promise<void>;
  refreshWorkspaces: () => Promise<void>;
};

const Ctx = createContext<WorkspaceState | null>(null);

const THEME_KEY = "ws.theme";
const SIDEBAR_KEY = "ws.sidebarCollapsed";
/** 小助手为某条热点产出的角度建议（含条目 id），关浮窗后仍要能取回 */
const RADAR_ANGLES_KEY = "ws.radarAngleSuggestions";

const FALLBACK_ACCOUNTS: AccountDto[] = [
  {
    id: ACCOUNTS.xhs.id,
    slug: "xhs",
    name: ACCOUNTS.xhs.name,
    platform: "xhs",
    platformLabel: getPlatformSpec("xhs").label,
    status: "active",
    workspaceId: null,
    ch: ACCOUNTS.xhs.ch,
    description: null,
    color: null,
    codePrefix: "EP",
    nextNo: 1,
    specsCount: 0,
    contentsCount: 0,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: ACCOUNTS.gzh.id,
    slug: "gzh",
    name: ACCOUNTS.gzh.name,
    platform: "wechat_mp",
    platformLabel: getPlatformSpec("wechat_mp").label,
    status: "active",
    workspaceId: null,
    ch: ACCOUNTS.gzh.ch,
    description: null,
    color: null,
    codePrefix: "P",
    nextNo: 1,
    specsCount: 0,
    contentsCount: 0,
    createdAt: "",
    updatedAt: "",
  },
];

/** 读上次的主题；读不到或用户在系统里要求减少动效之类的情况都退回浅色。 */
function readStoredTheme(): "light" | "dark" {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "dark" || v === "light") return v;
  } catch {
    /* 隐私模式下 localStorage 可能抛错 */
  }
  return "light";
}

/**
 * 读上次的菜单栏折叠状态。
 *
 * 默认**展开**——折叠是用户主动选的动作，不能反过来让新用户先看到窄条。
 * 这里只存用户意图（默认展开）。移动端（<768px）会由下方 effect 在
 * 「初次进入命中窄屏断点」与「跨越断点的 change 事件」时自动折叠一次，
 * 之后用户手动展开不会被再次折回。
 */
function readStoredSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === "1";
  } catch {
    return false;
  }
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<AccountKey>("xhs");
  // 初始为空：真实账号只来自后端。
  // FALLBACK_ACCOUNTS 仅作为「空库时 currentAccount 的类型安全占位」在内部使用，
  // 绝不进入 allAccounts/accounts，避免空库时界面出现幽灵账号。
  const [allAccounts, setAllAccounts] = useState<AccountDto[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [spaces, setSpaces] = useState<WorkspaceDto[]>([]);
  const [currentSpaceId, setCurrentSpaceId] = useState<string | null>(() => {
    try {
      return localStorage.getItem("ws.currentSpace");
    } catch {
      return null;
    }
  });
  const [theme, setTheme] = useState<"light" | "dark">(readStoredTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readStoredSidebarCollapsed);
  const [agentOpen, setAgentOpen] = useState(false);

  // 移动端（<768px）默认折叠侧栏：窄屏下侧栏占满 220px，主区只剩约 170px，基本不可用。
  // 只在「初次进入命中窄屏断点」与「跨越断点的 change 事件」时折叠一次，
  // 之后用户手动展开（setSidebarCollapsed(false)）不会被再次折回（change 只在跨断点时触发）。
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const apply = (e: MediaQueryList | MediaQueryListEvent) => {
      if (e.matches) setSidebarCollapsed(true);
    };
    apply(mq);
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  const [agentWide, setAgentWide] = useState(false);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [liveChat, setLiveChat] = useState(false);
  const [activeContentCode, setActiveContentCode] = useState<string | null>(null);
  const [activeContentPlatform, setActiveContentPlatform] = useState<string | null>(null);
  const [activeContentStage, setActiveContentStage] = useState<string | null>(null);
  const [activeRadarItemId, setActiveRadarItemId] = useState<string | null>(null);
  /**
   * 角度建议要能扛住组件重挂载：AgentPanel 关闭即卸载，若只放内存，
   * 用户「关浮窗 → 回抽屉采纳」这条最自然的路径就会丢结果。
   * 所以按条目 id 落到 sessionStorage，抽屉打开时按 id 取回。
   */
  const [radarAngleSuggestions, setRadarAngleSuggestionsState] = useState<{
    itemId: string;
    angles: Array<{ direction: string; angle: string; why: string }>;
  } | null>(null);
  const setRadarAngleSuggestions = useCallback(
    (
      v: {
        itemId: string;
        angles: Array<{ direction: string; angle: string; why: string }>;
      } | null,
    ) => {
      setRadarAngleSuggestionsState(v);
      try {
        if (v) sessionStorage.setItem(RADAR_ANGLES_KEY, JSON.stringify(v));
        else sessionStorage.removeItem(RADAR_ANGLES_KEY);
      } catch {
        // 隐私模式/配额满时忽略，内存态仍可用
      }
    },
    [],
  );
  // 首次挂载时恢复（刷新页面后仍能看到上次的建议）
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(RADAR_ANGLES_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        itemId?: string;
        angles?: Array<{ direction: string; angle: string; why: string }>;
      };
      if (parsed?.itemId && Array.isArray(parsed.angles) && parsed.angles.length > 0) {
        setRadarAngleSuggestionsState({ itemId: parsed.itemId, angles: parsed.angles });
      }
    } catch {
      // 解析失败就当没有，不影响主流程
    }
  }, []);
  const [pendingAgentPrompt, setPendingAgentPrompt] = useState<string | null>(null);
  const [agentScene, setAgentScene] = useState<string | null>(null);

  const activeAccounts = useMemo(
    () => allAccounts.filter((a) => a.status === "active"),
    [allAccounts],
  );

  const currentAccount = useMemo(() => {
    const found =
      activeAccounts.find((a) => a.slug === account || a.id === account) ??
      allAccounts.find((a) => a.slug === account || a.id === account) ??
      activeAccounts[0] ??
      FALLBACK_ACCOUNTS[0]!;
    return found;
  }, [account, activeAccounts, allAccounts]);

  /**
   * 当前空间：优先用用户上次选择；否则跟随当前账号所属空间；再否则取第一个空间。
   * 这样从内容页/深链进入时，空间会自动对齐到该账号，不会出现「账号属 A、空间显示 B」。
   */
  const currentSpace = useMemo(() => {
    if (spaces.length === 0) return null;
    const stored = currentSpaceId
      ? spaces.find((s) => s.id === currentSpaceId || s.slug === currentSpaceId)
      : undefined;
    if (stored) return stored;
    const byAccount = currentAccount.workspaceId
      ? spaces.find((s) => s.id === currentAccount.workspaceId)
      : undefined;
    return byAccount ?? spaces[0] ?? null;
  }, [spaces, currentSpaceId, currentAccount]);

  /**
   * 当前空间无账号。三个前置条件缺一不可：
   * - 账号列表已加载完（否则加载中会被误判成空）；
   * - 空间列表非空（老库/接口失败时 currentSpace 为 null，不能当空空间处理）；
   * - 当前空间确实 0 个账号（停用账号也算「有」，它仍属于这个空间）。
   */
  const spaceEmpty = useMemo(
    () =>
      accountsLoaded &&
      spaces.length > 0 &&
      !!currentSpace &&
      currentSpace.accounts.length === 0,
    [accountsLoaded, spaces, currentSpace],
  );

  const triggerAgentPrompt = useCallback((prompt: string) => {
    setAgentOpen(true);
    setLiveChat(true);
    setPendingAgentPrompt(prompt);
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    try {
      // 旧「工作区页签」接口不再参与前端状态：当前账号由 settings.lastAccount 决定，
      // 空间与账号列表来自 /api/spaces 与 /api/accounts。
      const [acctRes, spaceRes, setRes] = await Promise.all([
        api.accounts(true),
        api.spaces().catch(() => null),
        api.settings().catch(() => null),
      ]);
      // 无条件覆盖：空数组代表「确实没有账号」，不能再回退到兜底常量。
      setAllAccounts(acctRes.accounts);
      setAccountsLoaded(true);
      if (spaceRes) setSpaces(spaceRes.spaces);
      const activeAcctList = acctRes.accounts.filter((a) => a.status === "active");
      const preferred = setRes?.lastAccount;
      const next =
        (preferred ? activeAcctList.find((a) => a.slug === preferred) : undefined) ??
        activeAcctList[0];
      if (next) setAccount(next.slug);
    } catch {
      // server may not be up yet during first paint
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const s = await api.settings();
      setSettings(s);
      setAccount(s.lastAccount);
    } catch {
      // server may not be up yet during first paint
    }
  }, []);

  useEffect(() => {
    void refreshSettings();
    void refreshWorkspaces();
  }, [refreshSettings, refreshWorkspaces]);

  // 动态同步当前工作区账号色到 CSS 变量（支持默认平台色与自选强调色）
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.acct = currentAccount.platform === "wechat_mp" ? "gzh" : "xhs";
    const resolved = resolveWorkspaceColor(currentAccount.color, currentAccount.platform);
    const hex = theme === "dark" ? resolved.dark : resolved.light;
    root.style.setProperty("--acct", hex);
    root.style.setProperty(
      "--acct-soft",
      theme === "dark"
        ? `color-mix(in srgb, ${hex} 16%, var(--card))`
        : `color-mix(in srgb, ${hex} 14%, white)`,
    );
    root.style.setProperty(
      "--acct-text",
      theme === "dark" ? hex : `color-mix(in srgb, ${hex} 82%, #18181b)`,
    );
  }, [currentAccount, theme]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    // 主题只存在本机：账号与页签偏好走服务端，主题属于个人显示偏好，不写库
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* 存不了就算了，不影响当前会话 */
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? "1" : "0");
    } catch {
      /* 存不了就算了，不影响当前会话 */
    }
  }, [sidebarCollapsed]);

  const toggleSidebar = useCallback(() => setSidebarCollapsed((v) => !v), []);

  const switchAccount = useCallback(
    (next: AccountKey, opts?: SwitchOpts) => {
      const matchedAcct =
        activeAccounts.find((a) => a.slug === next || a.id === next) ??
        allAccounts.find((a) => a.slug === next || a.id === next);
      // 跨空间切账号时同步空间，避免「账号属 A 空间、侧栏却显示 B 空间」。
      if (matchedAcct?.workspaceId) {
        setCurrentSpaceId(matchedAcct.workspaceId);
        try {
          localStorage.setItem("ws.currentSpace", matchedAcct.workspaceId);
        } catch {
          /* 存不了不影响本次会话 */
        }
      }
      const slug = matchedAcct?.slug ?? next;
      setAccount(slug);
      void api.patchSettings({ lastAccount: slug }).then(setSettings).catch(() => {});
      if (opts?.toast !== false) {
        toast(`已切换到 ${matchedAcct?.name ?? slug}`);
      }
    },
    [activeAccounts, allAccounts],
  );

  /**
   * 切换创作空间：空间内若已有活跃账号，同步聚焦到该空间第一个账号，
   * 使侧栏菜单与页面数据源保持一致。
   */
  const switchSpace = useCallback(
    (spaceId: string) => {
      const space = spaces.find((s) => s.id === spaceId || s.slug === spaceId);
      if (!space) return;
      setCurrentSpaceId(space.id);
      try {
        localStorage.setItem("ws.currentSpace", space.id);
      } catch {
        /* 存不了不影响本次会话 */
      }
      const first =
        space.accounts.find((a) => a.status === "active") ?? space.accounts[0];
      if (first) {
        setAccount(first.slug);
        void api.patchSettings({ lastAccount: first.slug }).catch(() => {});
      }
      void api
        .updateSpace(space.id, { lastPath: window.location.pathname })
        .catch(() => {});
      toast(`已切换到「${space.name}」`);
    },
    [spaces],
  );

  // 真实账号 ID：只有 currentAccount 来自后端账号表时才非空。
  // 零账号时 currentAccount 是 FALLBACK_ACCOUNTS[0]（硬编码 acct_xhs），绝不能进外键写入。
  const currentAccountId = allAccounts.some((a) => a.id === currentAccount.id)
    ? currentAccount.id
    : null;

  const value = useMemo<WorkspaceState>(
    () => ({
      account,
      accounts: activeAccounts,
      allAccounts,
      accountsLoaded,
      hasAccounts: allAccounts.length > 0,
      currentAccountId,
      currentAccount,
      currentPlatform: currentAccount.platform,
      spaces,
      currentSpace,
      spaceEmpty,
      switchSpace,
      theme,
      sidebarCollapsed,
      toggleSidebar,
      agentOpen,
      agentWide,
      settings,
      liveChat,
      setLiveChat,
      activeContentCode,
      setActiveContentCode,
      activeContentPlatform,
      setActiveContentPlatform,
      activeContentStage,
      setActiveContentStage,
      activeRadarItemId,
      setActiveRadarItemId,
      radarAngleSuggestions,
      setRadarAngleSuggestions,
      pendingAgentPrompt,
      setPendingAgentPrompt,
      agentScene,
      setAgentScene,
      triggerAgentPrompt,
      switchAccount,
      toggleTheme: () => setTheme((t) => (t === "light" ? "dark" : "light")),
      setAgentOpen,
      setAgentWide,
      refreshSettings,
      refreshWorkspaces,
    }),
    [
      account,
      activeAccounts,
      allAccounts,
      accountsLoaded,
      currentAccountId,
      currentAccount,
      spaces,
      currentSpace,
      spaceEmpty,
      switchSpace,
      theme,
      sidebarCollapsed,
      toggleSidebar,
      agentOpen,
      agentWide,
      settings,
      liveChat,
      activeContentCode,
      activeContentPlatform,
      activeContentStage,
      activeRadarItemId,
      radarAngleSuggestions,
      pendingAgentPrompt,
      agentScene,
      triggerAgentPrompt,
      switchAccount,
      refreshSettings,
      refreshWorkspaces,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWorkspace() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useWorkspace outside provider");
  return ctx;
}
