import {
  DefaultChatTransport,
} from "ai";
import { useChat } from "@ai-sdk/react";
import { useRouterState } from "@tanstack/react-router";
import {
  Expand,
  LoaderCircle,
  MessageCircleDashed,
  Paperclip,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { ModelCatalog } from "@ws/shared";
import { useWorkspace } from "@/state/workspace";
import { api } from "@/lib/api";
import { Button } from "@/components/ui";
import { useImageViewer } from "@/components/ui/image-viewer";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Message,
  MessageContent,
  MessageFooter,
} from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Markdown } from "@/components/ai-elements/markdown";
import {
  ToolCallTrace,
  isToolPart,
  summarizeToolInput,
  toolNameOf,
  type ToolPartLike,
} from "@/components/ai-elements/tool-call";
import { Confirmation } from "./Confirmation";
import { SuggestionRow } from "./SuggestionRow";
import { contextSuggestions } from "./suggestions";
import { extractLatestAngleSuggestion } from "@/lib/radarAngles";
import { Trace, type TraceStep } from "./Trace";
import {
  AttachmentButton,
  AttachmentStrip,
  ModelAndReasoningPicker,
  SendStopButton,
  WebSearchToggle,
  fileToAttachment,
  effortsOfModel,
  type PendingAttachment,
  type ReasoningEffort,
} from "./AgentControls";
import { cn } from "@/lib/cn";

function textFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .map((p) => {
      if (p && typeof p === "object" && "type" in p && (p as { type: string }).type === "text") {
        return String((p as { text?: string }).text ?? "");
      }
      return "";
    })
    .join("");
}

const TOOL_LABELS: Record<string, string> = {
  propose_brief: "提交立项",
  propose_fact_pack: "提交素材",
  propose_storyboard: "提交分镜",
  propose_draft: "提交成稿",
  save_image_prompt: "保存生图提示词",
  get_radar_context: "读取立项与热点上下文",
  web_search: "联网搜索",
  web_fetch: "读取网页正文",
  search_wechat_articles: "检索公众号文章库",
  read_wechat_article: "读取公众号文章",
  draft_note: "记备忘",
};

function stageQuickPrompts(
  code: string,
  stage: string | null,
  isWechat = false,
): Array<{ label: string; prompt: string }> {
  switch (stage) {
    case "brief":
      return [{ label: "生成立项方案", prompt: `请结合当前选题与热点线索，为 ${code} 生成立项方案并提交。` }];
    case "research":
      return [
        {
          label: "整理素材",
          prompt: `请先读取 ${code} 的立项与热点上下文，再结合联网搜索和本地公众号文章库收集真实论据与出处，最后提交素材。`,
        },
        {
          label: "联网查最新案例",
          prompt: `请用联网搜索查找与 ${code} 相关的最新真实案例、平台规则与数据出处，整理后提交素材。`,
        },
        {
          label: "查本地公众号文章",
          prompt: `请检索本地公众号文章库中与 ${code} 相关的深度案例与观点，补充进素材。`,
        },
      ];
    case "storyboard":
      return [
        {
          label: isWechat ? "生成长文提纲" : "生成逐页分镜",
          prompt: isWechat
            ? `请基于 ${code} 的立项与素材，设计公众号长文结构提纲（每节对应一个小节标题与核心论点）并提交。`
            : `请基于 ${code} 的立项与素材，设计逐页分镜并提交。`,
        },
      ];
    case "draft":
      return [
        {
          label: isWechat ? "撰写长文初稿" : "撰写初稿",
          prompt: isWechat
            ? `请基于 ${code} 的素材与提纲，按公众号账号规范撰写完整长文正文并提交。`
            : `请基于 ${code} 的素材与分镜，按账号规范撰写成稿并提交。`,
        },
      ];
    case "images":
      return [
        {
          label: isWechat ? "写封面/配图提示词" : "写生图提示词",
          prompt: `请为 ${code} 的${isWechat ? "封面或配图" : "分镜页"}编写生图提示词并保存。`,
        },
      ];
    default:
      return [];
  }
}

/** P7：把 data URL 还原成 File，用于把 Agent 对话里上传的参考图落成 ip_ref 资产。 */
function dataUrlToFile(dataUrl: string, filename?: string, mediaType?: string): File {
  const comma = dataUrl.indexOf(",");
  const meta = comma >= 0 ? dataUrl.slice(0, comma) : "";
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const isB64 = /;base64/i.test(meta);
  const mime = mediaType || (meta.match(/^data:([^;]+)/)?.[1] ?? "image/png");
  let bytes: Uint8Array;
  if (isB64) {
    const bin = atob(payload);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return new File([ab], filename || "reference.png", { type: mime });
}

/** P7：收集对话里用户上传的图片附件（data URL），按 URL 去重。 */
function collectUserImageParts(
  messages: unknown[],
): Array<{ url: string; filename?: string; mediaType?: string }> {
  const out: Array<{ url: string; filename?: string; mediaType?: string }> = [];
  const seen = new Set<string>();
  for (const m of messages) {
    const role = (m as { role?: string }).role;
    if (role && role !== "user") continue;
    const parts = (m as { parts?: unknown[] }).parts ?? [];
    for (const p of parts) {
      const part = p as { type?: string; url?: string; mediaType?: string; filename?: string };
      if (part.type !== "file" || !part.url) continue;
      const isImage =
        /^data:image\//i.test(part.url) || Boolean(part.mediaType?.startsWith("image/"));
      if (!isImage) continue;
      if (seen.has(part.url)) continue;
      seen.add(part.url);
      out.push({ url: part.url, filename: part.filename, mediaType: part.mediaType });
    }
  }
  return out;
}

/** 从真实消息里的工具调用生成步骤清单（不再用写死的演示步骤）。 */
function traceFromMessages(messages: unknown[]): TraceStep[] {
  const steps: TraceStep[] = [];
  for (const m of messages) {
    const parts = (m as { parts?: unknown[] }).parts ?? [];
    for (const part of parts) {
      if (!isToolPart(part)) continue;
      const name = toolNameOf(part.type);
      const status: TraceStep["status"] =
        part.state === "output-available"
          ? "done"
          : part.state === "output-error" || part.state === "output-denied"
            ? "warn"
            : "current";
      const suffix =
        part.state === "approval-requested" ? " · 等你确认" : part.state === "output-denied" ? " · 已拒绝" : "";
      steps.push({
        id: part.toolCallId ?? `${name}-${steps.length}`,
        label: `${TOOL_LABELS[name] ?? name}${suffix}`,
        status,
      });
    }
  }
  return steps;
}

type AttachmentPart = {
  type: "file";
  mediaType: string;
  filename?: string;
  url: string;
};

/** 用户消息附件：图片点击由 Viewer.js 放大，非图片文件仍显示为标签 */
function AttachmentPreview({ parts }: { parts: AttachmentPart[] }) {
  const { containerRef } = useImageViewer();
  return (
    <div ref={containerRef} className="mb-1 flex flex-wrap justify-end gap-1.5">
      {parts.map((f, fi) =>
        f.mediaType.startsWith("image/") ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={`${f.url.slice(0, 24)}-${fi}`}
            src={f.url}
            alt={f.filename ?? "附件"}
            className="max-h-32 cursor-zoom-in rounded-md border border-border object-cover"
          />
        ) : (
          <span
            key={`${f.filename ?? "附件"}-${fi}`}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px]"
          >
            <Paperclip className="h-3 w-3" />
            {f.filename ?? "附件"}
          </span>
        ),
      )}
    </div>
  );
}

export function AgentPanel({
  mode = "work",
  onHeaderPointerDown,
}: {
  mode?: "work" | "wechat" | "generic";
  /**
   * 浮窗形态下由 AgentDialog 传入：按住 header 拖动浮窗。
   * 全屏弹窗形态不传，header 就退化成普通标题栏（光标也不变）。
   */
  onHeaderPointerDown?: (e: React.PointerEvent) => void;
}) {
  const {
    account,
    currentAccount,
    agentWide,
    setAgentOpen,
    setAgentWide,
    liveChat,
    setLiveChat,
    activeContentCode,
    activeContentStage,
    activeRadarItemId,
    setRadarAngleSuggestions,
    pendingAgentPrompt,
    setPendingAgentPrompt,
    agentScene,
    setAgentScene,
  } = useWorkspace();
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [sessionReady, setSessionReady] = useState(false);
  /** 审批含多次异步写入：期间禁用确认/拒绝，避免连点重复落库 */
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [input, setInput] = useState("");
  const [pendingTool, setPendingTool] = useState<{
    toolCallId: string;
    toolName: string;
    title: string;
    fields: Array<{ key: string; value: string }>;
    /** 原始工具入参：确认后按类型落库时要用（如 IP 形象的 name/description） */
    input: Record<string, unknown> | null;
  } | null>(null);
  const [specLine, setSpecLine] = useState<string>("");

  /* --- 对话框能力：模型 / 思考模式 / 联网搜索 / 附件 --- */
  const [catalog, setCatalog] = useState<ModelCatalog>({
    gateways: [],
    models: [],
    defaults: {
      text: { gatewayId: null, modelKey: null },
      image: { gatewayId: null, modelKey: null },
      video: { gatewayId: null, modelKey: null },
      speech: { gatewayId: null, modelKey: null },
      transcription: { gatewayId: null, modelKey: null },
    },
  });
  /** 用户显式选的模型；null = 用目录里的默认模型 */
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<ReasoningEffort | null>(null);
  const [webSearchOn, setWebSearchOn] = useState(false);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  /**
   * 提纲阶段最常见的失败：模型直接输出正文、没调用 propose_storyboard，
   * 回复在输出上限处被截断（finishReason=length），页面既没有产物也没有任何提示。
   * 记录这条消息 id，在消息下方渲染「重新生成 / 换模型重试」的兜底提示。
   */
  const [truncatedMessageId, setTruncatedMessageId] = useState<string | null>(null);
  const activeContentStageRef = useRef(activeContentStage);
  useEffect(() => {
    activeContentStageRef.current = activeContentStage;
  }, [activeContentStage]);

  // 拉一次模型目录，并在设置页修改目录后实时同步
  useEffect(() => {
    const loadCatalog = () => {
      void api
        .modelCatalog()
        .then((c) => setCatalog(c))
        .catch(() => {
          /* 目录读不到时选择器显示空态，不影响对话 */
        });
    };
    loadCatalog();
    window.addEventListener("ws:model-catalog-changed", loadCatalog);
    return () => window.removeEventListener("ws:model-catalog-changed", loadCatalog);
  }, []);

  /** 文本生成类里当前默认的模型条目（用于提示与思考档位解析）。 */
  const defaultTextModelObj = useMemo(() => {
    const def = catalog.defaults.text;
    if (def.modelKey) {
      const m = catalog.models.find((x) => x.key === def.modelKey);
      if (m) return m;
    }
    if (def.gatewayId) {
      const m = catalog.models.find(
        (x) => x.category === "text" && x.gatewayId === def.gatewayId,
      );
      if (m) return m;
    }
    return catalog.models.find((x) => x.category === "text") ?? null;
  }, [catalog]);
  const defaultTextModel = defaultTextModelObj?.modelId ?? null;

  /** 当前生效的模型 key（用户选的优先）。思考档位按它的元数据给。 */
  const activeModelKeyOrId =
    pickedModel ?? defaultTextModelObj?.key ?? defaultTextModel;
  const textModels = useMemo(
    () => catalog.models.filter((m) => m.category === "text"),
    [catalog.models],
  );
  const availableEfforts = useMemo(
    () => effortsOfModel(textModels, activeModelKeyOrId),
    [textModels, activeModelKeyOrId],
  );

  // 切换模型后，如果新模型不支持之前选的思考档位，自动清掉
  useEffect(() => {
    if (effort && !availableEfforts.includes(effort)) {
      setEffort(null);
    }
  }, [effort, availableEfforts]);

  // 账号上下文行：显示真实的启用规范版本
  useEffect(() => {
    // 竞态保护：切账号时旧账号的请求可能后到，会显示别的账号的规范
    let cancelled = false;
    void api
      .specs(account)
      .then((r) => {
        if (cancelled) return;
        const active = r.specs.filter((s) => s.active).map((s) => `${s.kind} v${s.version}`);
        setSpecLine(active.length ? `规范 ${active.join(" · ")}` : "还没有启用的规范（可在设置里运行导入）");
      })
      .catch(() => {
        if (!cancelled) setSpecLine("");
      });
    return () => {
      cancelled = true;
    };
  }, [account]);

  // 下一次请求是否直接用备用模型（「换模型重试」时置为 true，用完复位）
  const preferFallbackRef = useRef(false);
  const chatKey = `${account}:${activeContentCode ?? "global"}`;

  // 对话框里选的模型 / 思考档位 / 联网搜索开关，通过 ref 传给 transport
  // （transport 只在 sessionId / account / contentCode 变化时重建）
  const pickedModelRef = useRef<string | null>(null);
  const effortRef = useRef<ReasoningEffort | null>(null);
  const webSearchRef = useRef(false);
  pickedModelRef.current = pickedModel;
  effortRef.current = effort;
  webSearchRef.current = webSearchOn;

  // 当前路由路径：用于判断是否在热点广场（要挂 list_radar_items 工具）。
  // 走 ref 是因为 transport 只在 sessionId / account / contentCode 变化时重建，
  // 直接闭包捕获 pathname 会拿到过期的值。
  const pathnameRef = useRef("");
  const currentPathname = useRouterState({ select: (st) => st.location.pathname });
  pathnameRef.current = currentPathname;

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        body: () => {
          const preferFallback = preferFallbackRef.current;
          preferFallbackRef.current = false;
          return {
            id: sessionId,
            accountKey: account,
            contentCode: activeContentCode ?? undefined,
            // 热点广场问角度时带上条目 id：服务端据此挂载 radar 只读工具
            radarItemId: activeContentCode ? undefined : (activeRadarItemId ?? undefined),
            // 账户页创建 IP 形象：无 content 时靠 scene 挂 propose_ip_character
            // 热点广场浏览态：无 content、无单条 item 时靠 scene=radar-browse 挂 list_radar_items
            scene:
              agentScene ??
              (!activeContentCode &&
              !activeRadarItemId &&
              pathnameRef.current.startsWith("/topics/radar")
                ? "radar-browse"
                : undefined),
            preferFallback: preferFallback || undefined,
            modelKey: pickedModelRef.current ?? undefined,
            reasoningEffort: effortRef.current ?? undefined,
            webSearch: webSearchRef.current || undefined,
          };
        },
        // 服务端自动切到备用模型时提示一下，并同步服务端分配的 sessionId
        fetch: async (input, init) => {
          const res = await fetch(input, init);
          const sid = res.headers.get("X-Chat-Session-Id");
          if (sid) setSessionId(sid);
          if (res.headers.get("X-Model-Fallback") === "1") {
            const used = decodeURIComponent(res.headers.get("X-Model-Used") ?? "");
            toast(`主模型没响应，已自动切到备用模型${used ? `：${used}` : ""}`);
          }
          return res;
        },
      }),
    [sessionId, account, activeContentCode, activeRadarItemId, agentScene],
  );

  const {
    messages,
    sendMessage,
    status,
    setMessages,
    addToolApprovalResponse,
    error,
    regenerate,
    clearError,
    stop,
  } = useChat({
    id: chatKey,
    transport,
    // 不要在审批回执后自动重发请求。
    // 审批的落库由服务端 POST /api/chat/tool-result 直接执行（applyProposalApproval），
    // 前端 addToolApprovalResponse 只用于让本地消息状态一致。
    // 若开启 sendAutomaticallyWhen，SDK 会在回执后立刻再发一次请求，
    // 产生一次完全多余的 Agent run（表现为点「通过当前版本」时冒出新的 run）。
    onFinish: ({ message, finishReason }) => {
      window.dispatchEvent(new Event("ws:content-changed"));
      const parts = ((message as { parts?: unknown[] }).parts ?? []) as ToolPartLike[];
      const hasStoryboardProposal = parts.some(
        (p) => isToolPart(p) && toolNameOf(p.type) === "propose_storyboard",
      );
      if (
        finishReason === "length" &&
        activeContentStageRef.current === "storyboard" &&
        !hasStoryboardProposal
      ) {
        setTruncatedMessageId(message.id);
      } else {
        setTruncatedMessageId(null);
      }
    },
  });

  const busy = status === "streaming" || status === "submitted";

  const retry = async (useFallback: boolean) => {
    preferFallbackRef.current = useFallback;
    clearError();
    setTruncatedMessageId(null);
    await regenerate();
  };

  // 内容页一键触发 Agent：自动展开并直接发送带上下文的指令
  useEffect(() => {
    const onPrompt = (e: Event) => {
      const detail = (e as CustomEvent<{ prompt?: string; autoSend?: boolean }>).detail;
      if (!detail?.prompt) return;
      setLiveChat(true);
      if (detail.autoSend !== false) {
        if (status === "streaming" || status === "submitted") {
          toast("Agent 正在生成中，请稍候再试");
          return;
        }
        void sendMessage({ text: detail.prompt });
      } else {
        setInput(detail.prompt);
      }
    };
    window.addEventListener("ws:agent-prompt", onPrompt);
    return () => window.removeEventListener("ws:agent-prompt", onPrompt);
  }, [sendMessage, setLiveChat, status]);

  // 内容页点了「修改意见 → 送进 Agent」：把修订说明填进输入框，等人补充后自己发
  useEffect(() => {
    const onNote = (e: Event) => {
      const detail = (e as CustomEvent<{ note?: string; stage?: string }>).detail;
      if (!detail?.note) return;
      setLiveChat(true);
      setInput(
        `这一阶段要改的地方：${detail.note}\n\n请按这条意见重新给一版，并说明改了哪几处。`,
      );
    };
    window.addEventListener("ws:revision-note", onNote);
    return () => window.removeEventListener("ws:revision-note", onNote);
  }, [setLiveChat]);

  useEffect(() => {
    let cancelled = false;
    setSessionReady(false);
    setSessionId(undefined);
    setPendingTool(null);
    setMessages([]);
    setLiveChat(false);
    void api
      .chatSession(account, activeContentCode)
      .then((s) => {
        if (cancelled) return;
        if (s.id) setSessionId(s.id);
        if (s.messages?.length) {
          setMessages(s.messages as never);
          setLiveChat(true);
        }
      })
      .finally(() => {
        if (!cancelled) setSessionReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [account, activeContentCode, setMessages, setLiveChat]);

  // 消费来自内容页的一键触发指令（等会话加载完再发，避免被历史消息覆盖）
  useEffect(() => {
    if (!sessionReady || !pendingAgentPrompt) return;
    if (status === "streaming" || status === "submitted") return;
    const prompt = pendingAgentPrompt;
    setPendingAgentPrompt(null);
    setLiveChat(true);
    void sendMessage({ text: prompt });
  }, [sessionReady, pendingAgentPrompt, setPendingAgentPrompt, setLiveChat, sendMessage, status]);

  /**
   * 接住 suggest_topic_angles 的输出，交给抽屉渲染「小助手建议」。
   *
   * 只认 output-available（真正拿到结果）的调用；只取最新一条，避免历史
   * 会话里的旧建议盖住这次的结果。条目 id 从工具输出里读，不依赖前端状态，
   * 这样即使用户中途切了条目也不会错配。
   */
  useEffect(() => {
    /**
     * 倒序扫描所有消息，取最近一次成功的 suggest_topic_angles。
     *
     * 不只看最后一条：同一轮里可能有「先失败再重试成功」的两条调用，
     * 而失败那条排在后面；只扫最后一条会漏掉真正成功的结果。
     */
    const latest = extractLatestAngleSuggestion(messages);
    if (latest) setRadarAngleSuggestions(latest);
  }, [messages, setRadarAngleSuggestions]);

  useEffect(() => {
    // 只检查最后一条消息中的待审批工具，避免历史消息残留的 approval-requested 劫持当前确认卡片
    let found: {
      toolCallId: string;
      toolName: string;
      title: string;
      fields: Array<{ key: string; value: string }>;
      input: Record<string, unknown> | null;
    } | null = null;
    const lastMsg = messages[messages.length - 1];
    if (lastMsg && (lastMsg as { role?: string }).role === "assistant") {
      const parts = (lastMsg as { parts?: unknown[] }).parts ?? [];
      for (const part of parts) {
        if (!isToolPart(part)) continue;
        const toolType = part.type;
        const isPipelineTool =
          toolType.includes("draft_note") ||
          toolType.includes("propose_") ||
          toolType.includes("save_image_prompt");
        if (
          isPipelineTool &&
          (part.state === "approval-requested" ||
            (part.state === "input-available" && part.approval?.id))
        ) {
          const toolName = toolNameOf(toolType);
          const summary = summarizeToolInput(part.input);
          found = {
            toolCallId: part.approval?.id ?? part.toolCallId ?? "unknown",
            toolName,
            title: summary.title,
            fields: summary.fields,
            input:
              part.input && typeof part.input === "object"
                ? (part.input as Record<string, unknown>)
                : null,
          };
        }
      }
    }
    setPendingTool(found);
  }, [messages]);

  const onResetSession = async () => {
    try {
      await api.resetChatSession(account, activeContentCode);
      setSessionId(undefined);
      setMessages([]);
      setPendingTool(null);
      setLiveChat(false);
      toast.success("已开启新对话");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const traceSteps = useMemo(() => traceFromMessages(messages), [messages]);
  const quickPrompts = useMemo(
    () =>
      activeContentCode
        ? stageQuickPrompts(activeContentCode, activeContentStage, mode === "wechat")
        : [],
    [activeContentCode, activeContentStage, mode],
  );

  /*
   * Suggestion 是纯派生值：由路由 + 期次阶段 + 账号决定，不落任何全局状态。
   * AgentPanel 卸载后重挂载会自然重算，不存在状态丢失问题。
   */
  const pathname = currentPathname;
  const suggestions = useMemo(
    () =>
      contextSuggestions({
        pathname,
        contentCode: activeContentCode,
        stage: activeContentStage,
        accountName: currentAccount.name,
        isWechat: mode === "wechat",
      }),
    [pathname, activeContentCode, activeContentStage, currentAccount.name, mode],
  );

  const onSend = async () => {
    const text = input.trim();
    if ((!text && attachments.length === 0) || busy) return;
    setLiveChat(true);
    setInput("");
    const pending = attachments;
    setAttachments([]);
    // 附件随消息一起发：AI SDK 的 FileUIPart 走 multipart，图片会变成模型的图片输入
    if (pending.length) {
      await sendMessage({
        text: text || "请看这些附件。",
        files: pending.map((a) => ({
          type: "file" as const,
          mediaType: a.mediaType,
          filename: a.name,
          url: a.url,
        })),
      });
      return;
    }
    await sendMessage({ text });
  };

  const onAddFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    try {
      const next = await Promise.all(Array.from(list).map(fileToAttachment));
      setAttachments((prev) => [...prev, ...next]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const onQuickPrompt = async (prompt: string) => {
    if (busy) {
      toast("Agent 正在生成中，请稍候");
      return;
    }
    setLiveChat(true);
    await sendMessage({ text: prompt });
  };

  return (
    /*
     * Agent 已从 grid 第三列迁到「浮窗 / 全屏弹窗」两档形态，
     * 根元素不再需要 agent-drawer / border-l / col-span，
     * 尺寸由外层 AgentDialog 决定，这里只负责撑满并纵向布局。
     */
    <div className="flex h-full min-h-0 w-full flex-col bg-agent">
      <header
        onPointerDown={(e) => {
          // 按住 header 才拖动浮窗；点在 header 里的按钮上不能触发拖动
          if ((e.target as HTMLElement).closest("button")) return;
          onHeaderPointerDown?.(e);
        }}
        className={cn(
          "flex items-center gap-1.5 border-b border-border px-3 py-2",
          // 浮窗形态下 header 是拖动把手；按钮自身要 select-none 且不吃拖动
          onHeaderPointerDown && "cursor-grab select-none touch-none active:cursor-grabbing",
        )}
      >
        <Sparkles className="h-4 w-4 shrink-0 text-acct" />
        <b className="grow truncate text-sm">
          Agent
          {activeContentCode ? ` · ${activeContentCode}` : ""}
        </b>
        {messages.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={() => void onResetSession()} title="清空当前会话并开启新对话" aria-label="清空当前会话并开启新对话">
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setAgentWide(!agentWide)}
          title={agentWide ? "还原为浮窗" : "全屏"}
          aria-label={agentWide ? "还原为浮窗" : "全屏"}
        >
          <Expand className="h-4 w-4" />
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setAgentOpen(false)} title="关闭 ⌘J" aria-label="关闭章鱼小助手">
          <X className="h-4 w-4" />
        </Button>
      </header>

      <div className="border-b border-border bg-acct-soft px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-acct" />
          正在用 <b>{currentAccount.name}</b> 的账号设定
        </div>
        {specLine ? <div className="mt-0.5 text-muted-foreground">{specLine}</div> : null}
      </div>

      {/*
        MessageScroller 负责流式跟随与「回到底部」按钮：
        人往上翻看历史时不会被流式输出拉回底部（这是迁移前的老毛病）。
      */}
      <MessageScrollerProvider autoScroll>
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport className="px-3 py-3">
            <MessageScrollerContent className="gap-3">
              {traceSteps.length ? <Trace steps={traceSteps} /> : null}

              {!liveChat || messages.length === 0 ? (
                <Empty className="border-dashed border-border py-6">
                  <EmptyHeader>
                    <EmptyMedia variant="icon" className="text-muted-foreground">
                      <MessageCircleDashed />
                    </EmptyMedia>
                    <EmptyTitle className="text-sm">还没有对话</EmptyTitle>
                    <EmptyDescription className="text-xs">
                      {activeContentCode
                        ? activeContentStage === "research"
                          ? `当前在「素材」阶段：可让小助手联网搜索并检索本地公众号文章库，为 ${activeContentCode} 整理素材。`
                          : `告诉小助手这一期要做什么，或点击下方快捷指令开始。`
                        : "可以问账号画像、规范或文风相关的问题。"}
                    </EmptyDescription>
                    <div className="mt-3 w-full">
                      <SuggestionRow
                        suggestions={suggestions}
                        onPick={(sg) => void onQuickPrompt(sg.prompt)}
                        disabled={busy}
                      />
                    </div>
                  </EmptyHeader>
                </Empty>
              ) : (
                <>
                  {messages.map((m, mi) => {
                    const text = textFromParts((m as { parts?: unknown }).parts);
                    const parts = ((m as { parts?: unknown[] }).parts ?? []) as ToolPartLike[];
                    const toolParts = parts.filter(isToolPart);
                    const isLast = mi === messages.length - 1;
                    const streaming = busy && isLast;

                    if (m.role === "user") {
                      // 用户消息里的附件（图片 / 文件）：气泡内显示缩略图
                      const fileParts = parts.filter(
                        (p) =>
                          (p as { type?: string }).type === "file" &&
                          typeof (p as { url?: unknown }).url === "string",
                      ) as unknown as Array<{
                        type: "file";
                        mediaType: string;
                        filename?: string;
                        url: string;
                      }>;
                      return (
                        <MessageScrollerItem key={m.id} messageId={m.id} scrollAnchor>
                          <Message align="end">
                            <MessageContent>
                              <Bubble align="end" variant="muted">
                                <BubbleContent>
                                  {fileParts.length ? (
                                    <AttachmentPreview parts={fileParts} />
                                  ) : null}
                                  {text}
                                </BubbleContent>
                              </Bubble>
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      );
                    }

                    const isIncompleteResearchStop =
                      !streaming &&
                      isLast &&
                      !error &&
                      !pendingTool &&
                      activeContentCode &&
                      toolParts.length > 0 &&
                      toolParts.every((tp) => {
                        const tn = toolNameOf(tp.type);
                        return (
                          !tn.startsWith("propose_") &&
                          tn !== "save_image_prompt" &&
                          tp.state === "output-available"
                        );
                      }) &&
                      (!text || text.trim().length < 60);

                    // 提纲被输出上限截断、且没提交 propose_storyboard：给出明确兜底提示
                    const isTruncatedStoryboardStop =
                      !streaming && isLast && !error && truncatedMessageId === m.id;

                    return (
                      <MessageScrollerItem key={m.id} messageId={m.id}>
                        <Message>
                          <MessageContent className="gap-2">
                            {toolParts.length > 0 ? (
                              <ToolCallTrace parts={toolParts} streaming={streaming} />
                            ) : null}
                            {text ? (
                              <Markdown>{text}</Markdown>
                            ) : !toolParts.length ? (
                              <div className="text-xs text-muted-foreground">（…）</div>
                            ) : null}
                            {isIncompleteResearchStop ? (
                              <div className="rounded-lg border border-attention/40 bg-attention-subtle px-3 py-2 text-xs">
                                <div className="font-medium text-attention-strong">
                                  已达到单轮检索步数上限，尚未生成阶段提交卡片
                                </div>
                                <div className="mt-0.5 text-muted-foreground">
                                  已收集的部分检索结果仍在当前会话中，可点下方按钮让 Agent 直接汇总并提交产物。
                                </div>
                                <div className="mt-2 flex flex-wrap gap-2">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                      void sendMessage({
                                        text: "请停止继续检索，立即根据目前收集到的全部真实素材与上下文，直接提交当前阶段的产物。",
                                      })
                                    }
                                  >
                                    直接汇总并提交
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void retry(false)}
                                  >
                                    重新生成
                                  </Button>
                                </div>
                              </div>
                            ) : null}
                            {isTruncatedStoryboardStop ? (
                              <div className="rounded-lg border border-attention/40 bg-attention-subtle px-3 py-2 text-xs">
                                <div className="font-medium text-attention-strong">
                                  本轮提纲没有提交成功：输出被长度上限截断
                                </div>
                                <div className="mt-0.5 text-muted-foreground">
                                  Agent 没有调用「提交提纲」工具，回复在输出上限处被截断，所以没有可确认的产物。可以重新生成一次，或换用支持更长输出的模型重试。
                                </div>
                                <div className="mt-2 flex flex-wrap gap-2">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void retry(false)}
                                  >
                                    重新生成
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void retry(true)}
                                  >
                                    换模型重试
                                  </Button>
                                </div>
                              </div>
                            ) : null}
                            {error ? (
                              <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs">
                                <div className="mb-1 text-danger">
                                  这次没生成完：{error.message.slice(0, 200)}
                                </div>
                                <div className="text-muted-foreground">
                                  输出到一半断开的回复没法接着写，需要重新生成。
                                </div>
                                <div className="mt-2 flex gap-2">
                                  <Button size="sm" variant="outline" onClick={() => void retry(false)}>
                                    重试
                                  </Button>
                                  <Button size="sm" variant="outline" onClick={() => void retry(true)}>
                                    换模型重试
                                  </Button>
                                </div>
                              </div>
                            ) : null}
                            {text && !streaming ? (
                              <MessageFooter className="px-0">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-1.5 text-[11px]"
                                  onClick={() => void (async () => {
                                    // 等待剪贴板写入结果：失败不能报「已复制」
                                    try {
                                      if (!navigator.clipboard) throw new Error("unavailable");
                                      await navigator.clipboard.writeText(text);
                                      toast.success("已复制");
                                    } catch {
                                      toast.error("复制失败，请检查浏览器剪贴板权限后手动选中复制");
                                    }
                                  })()}
                                >
                                  复制
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-1.5 text-[11px]"
                                  onClick={() => void regenerate({ messageId: m.id })}
                                >
                                  重试
                                </Button>
                              </MessageFooter>
                            ) : null}
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    );
                  })}
                  {busy ? (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      生成中…
                    </div>
                  ) : null}
                </>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>

      {pendingTool ? (
        <div className="border-t border-border p-3">
          <Confirmation
            title={
              pendingTool.toolName === "propose_ip_character"
                ? `确认创建 IP 形象：${pendingTool.title}`
                : pendingTool.toolName === "propose_fact_pack"
                  ? `批准提交素材：${pendingTool.title}`
                  : `批准存为待确认稿：${pendingTool.title}`
            }
            fields={pendingTool.fields}
            approveText={
              pendingTool.toolName === "propose_ip_character" ? "创建 IP 形象" : "批准存稿"
            }
            consequence={
              pendingTool.toolName === "propose_ip_character"
                ? "确认后立即在当前账号创建；参考图可稍后补充"
                : pendingTool.toolName === "propose_fact_pack"
                  ? "保存素材后将自动推进到分镜阶段"
                  : "只存为待确认稿：不推进阶段、不发布"
            }
            busy={approvalBusy || busy}
            onApprove={async () => {
              setApprovalBusy(true);
              // IP 形象：确认即创建（与流量线产物不同，不进入待确认稿流程）
              if (pendingTool.toolName === "propose_ip_character") {
                const raw = pendingTool.input ?? {};
                const name = String(raw.name ?? "").trim();
                const desc = String(raw.description ?? "").trim();
                const style = String(raw.styleNotes ?? "").trim();
                if (!name) {
                  toast.error("草案缺少 IP 形象名称，让助手补一下");
                  setApprovalBusy(false);
                  return;
                }
                try {
                  // P7：把对话里用户上传的参考图落为 ip_ref 资产并绑定到形象，
                  // 避免「参考图 0 张」导致生图形象一致性弱。单张失败不阻塞创建。
                  const refAssetIds: string[] = [];
                  for (const p of collectUserImageParts(messages)) {
                    try {
                      const file = dataUrlToFile(p.url, p.filename, p.mediaType);
                      const up = await api.uploadIpRefAsset(account, file);
                      if (up?.asset?.id) refAssetIds.push(up.asset.id);
                    } catch {
                      // 单张参考图上传失败不影响形象创建
                    }
                  }
                  await api.createIpCharacter({
                    account,
                    name,
                    description: desc || null,
                    styleNotes: style || null,
                    refAssetIds,
                    active: true,
                  });
                  try {
                    await addToolApprovalResponse?.({
                      id: pendingTool.toolCallId,
                      approved: true,
                    } as never);
                  } catch {
                    // 审批回执失败不影响已创建的记录
                  }
                  toast.success(`已创建 IP 形象「${name}」`);
                  window.dispatchEvent(new Event("ws:content-changed"));
                  setPendingTool(null);
                  setAgentScene(null);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
                setApprovalBusy(false);
                return;
              }

              const isFactPack = pendingTool.toolName === "propose_fact_pack";
              try {
                await addToolApprovalResponse?.({
                  id: pendingTool.toolCallId,
                  approved: true,
                } as never);
              } catch {
                // fallback persist
              }
              try {
                await api.toolResult({
                  toolName: pendingTool.toolName,
                  approved: true,
                  contentCode: activeContentCode ?? undefined,
                  input: pendingTool.input ?? { title: pendingTool.title },
                });
                // P2：后端已归档该期次会话，清空面板消息，避免被审批回执污染的
                // 历史在下一次 Agent run 中被复用导致 failed
                setMessages([]);
                toast.success(
                  isFactPack
                    ? "已批准提交素材，正在保存并自动推进到分镜…"
                    : "已批准存为待确认稿；到内容页点「通过」才算确认（约 $0，失败不计费）",
                );
                window.dispatchEvent(new Event("ws:content-changed"));
                setPendingTool(null);
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "审批提交失败，请重试");
              } finally {
                setApprovalBusy(false);
              }
            }}
            onReject={async () => {
              setApprovalBusy(true);
              try {
                try {
                  await addToolApprovalResponse?.({
                    id: pendingTool.toolCallId,
                    approved: false,
                  } as never);
                } catch {
                  // ignore
                }
                await api.toolResult({
                  toolName: pendingTool.toolName,
                  approved: false,
                  input: { title: pendingTool.title },
                });
                toast("已拒绝");
                setPendingTool(null);
              } catch {
                toast.error("拒绝提交失败，请重试");
              } finally {
                setApprovalBusy(false);
              }
            }}
          />
        </div>
      ) : null}

      <footer className="border-t border-border p-3 space-y-2">
        {quickPrompts.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {quickPrompts.map((q) => (
              <button
                key={q.label}
                type="button"
                disabled={busy}
                onClick={() => void onQuickPrompt(q.prompt)}
                className="rounded-full border border-primary/30 bg-primary/5 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/10 transition cursor-pointer disabled:opacity-50"
              >
                ✨ {q.label}
              </button>
            ))}
          </div>
        ) : null}
        {/* 对话已有内容时，在输入框上方提供延续性追问建议 */}
        {!busy && messages.length > 0 ? (
          <SuggestionRow
            suggestions={suggestions}
            onPick={(sg) => void onQuickPrompt(sg.prompt)}
            disabled={busy}
            ariaLabel="建议追问"
          />
        ) : null}
        <InputGroup className="flex-col items-stretch rounded-xl py-0">
          {/* 输入框内部上方的附件胶囊 */}
          <AttachmentStrip
            files={attachments}
            onRemove={(id) =>
              setAttachments((prev) => prev.filter((a) => a.id !== id))
            }
          />
          <InputGroupTextarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={sessionReady ? "告诉 Agent 怎么改…（Enter 发送，Shift+Enter 换行）" : "正在恢复会话，请稍候…"}
            aria-label="给 Agent 的消息"
            disabled={!sessionReady}
            className="min-h-14 resize-none rounded-xl border-0 bg-transparent px-3 pb-1 pt-2.5 text-sm"
            onKeyDown={(e) => {
              if (sessionReady && e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void onSend();
              }
            }}
          />
          <InputGroupAddon
            align="block-end"
            className="justify-between border-t border-border px-2 pb-1.5 pt-1.5"
          >
            {/* 左：上传附件 + 联网搜索开关 */}
            <div className="flex items-center gap-1">
              <AttachmentButton
                onAdd={(list) => void onAddFiles(list)}
                disabled={busy}
              />
              <WebSearchToggle enabled={webSearchOn} onChange={setWebSearchOn} />
            </div>
            {/* 右：模型 + 思考强度级联选择器 + 发送/停止 */}
            <div className="flex items-center gap-1.5">
              <ModelAndReasoningPicker
                catalog={catalog}
                models={textModels}
                value={pickedModel}
                onChange={setPickedModel}
                effort={effort}
                onEffortChange={setEffort}
                availableEfforts={availableEfforts}
                defaultModelId={defaultTextModel}
              />
              <SendStopButton
                busy={busy}
                canSend={sessionReady && Boolean(input.trim() || attachments.length)}
                onSend={() => void onSend()}
                onStop={() => {
                  try {
                    stop();
                  } catch {
                    /* 某些 transport 下 stop 可能不可用，忽略 */
                  }
                }}
              />
            </div>
          </InputGroupAddon>
        </InputGroup>
      </footer>
    </div>
  );
}
