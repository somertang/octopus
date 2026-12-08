// 调用 Octopus 本地服务（默认 http://127.0.0.1:8787）的 /api/extension/* 接口。
// 基地址与目标账号可持久化在 chrome.storage.local，供 popup 切换。
import type {
  ArticleChatMessage,
  ArticleOverviewResponse,
  BloggerPayload,
  CapturePayload,
} from "../types";

const DEFAULT_BASE = "http://127.0.0.1:8787";

export async function getBase(): Promise<string> {
  const s = await chrome.storage.local.get("octopusBaseUrl");
  const v = s.octopusBaseUrl as string | undefined;
  return v && v.trim() ? v.trim().replace(/\/+$/, "") : DEFAULT_BASE;
}

export async function getAccount(): Promise<string | undefined> {
  const s = await chrome.storage.local.get("octopusAccount");
  const v = s.octopusAccount as string | undefined;
  return v || undefined;
}

export async function setAccount(account: string | undefined) {
  await chrome.storage.local.set({ octopusAccount: account ?? "" });
}

interface ApiResult {
  ok?: boolean;
  error?: string;
}

async function post<T extends ApiResult>(path: string, body: unknown): Promise<T> {
  const base = await getBase();
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let json: T & ApiResult;
  try {
    json = (await res.json()) as T & ApiResult;
  } catch {
    throw new Error(`Octopus 服务响应异常（HTTP ${res.status}）`);
  }
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || `HTTP ${res.status}`);
  }
  return json;
}

export async function captureItem(payload: CapturePayload) {
  const account = await getAccount();
  return post<{
    ok: boolean;
    entryId?: string;
    duplicate?: boolean;
    updated?: boolean;
  }>("/api/extension/capture/item", { account, item: payload });
}

export async function captureBlogger(blogger: BloggerPayload, notes?: CapturePayload[]) {
  const account = await getAccount();
  return post<{
    ok: boolean;
    bloggerId?: string;
    created?: boolean;
  }>("/api/extension/capture/blogger", { account, blogger, notes });
}

export interface ExtensionStatus {
  ok: boolean;
  version?: string;
  activeAccount?: string | null;
  activeAccountName?: string;
  extensionDistPath?: string;
  extensionBuilt?: boolean;
  accounts?: Array<{ id: string; slug: string; name: string; platform: string }>;
  existingEntry?: {
    id: string;
    title: string;
    capturedAt: string;
    starred: boolean;
    tags?: string[];
    userNotes?: string;
  } | null;
  error?: string;
}

export async function getStatus(url?: string): Promise<ExtensionStatus> {
  const base = await getBase();
  const q = new URLSearchParams();
  const account = await getAccount();
  if (account) q.set("account", account);
  if (url) q.set("url", url);
  const res = await fetch(`${base}/api/extension/status?${q.toString()}`);
  try {
    return (await res.json()) as ExtensionStatus;
  } catch {
    return { ok: false, error: `无法连接 Octopus 服务（${base}）` };
  }
}

export async function requestArticleOverview(body: {
  title: string;
  contentMd: string;
  authorName?: string | null;
  sourceUrl?: string;
  forceRefresh?: boolean;
}): Promise<ArticleOverviewResponse> {
  return post<ArticleOverviewResponse>("/api/extension/overview", body);
}

export async function requestArticleChat(body: {
  title: string;
  contentMd: string;
  sourceUrl?: string;
  messages: ArticleChatMessage[];
}): Promise<{ ok: boolean; reply?: string; modelId?: string; error?: string }> {
  return post<{ ok: boolean; reply?: string; modelId?: string; error?: string }>(
    "/api/extension/chat",
    body,
  );
}
