// 插件内部共享类型与消息协议。
// 与 apps/server 的 CaptureItemPayloadSchema / BloggerPayloadSchema 对齐，
// 但独立声明（不 import @ws/shared），保证插件可脱离 monorepo 独立构建装入 Chrome。

export type Platform = "xhs" | "zhihu" | "wechat_mp" | "web";
export type Kind =
  | "xhs_note"
  | "zhihu_answer"
  | "zhihu_article"
  | "wechat_article"
  | "web_article"
  | "selection";

export interface MediaItem {
  url: string;
  type?: "image" | "video";
}

export interface Stats {
  views?: number | null;
  likes?: number | null;
  favorites?: number | null;
  comments?: number | null;
  shares?: number | null;
}

export interface CommentItem {
  id?: string;
  author?: string;
  content: string;
  likes?: number | null;
  createdAt?: string | null;
  subComments?: Array<{ author?: string; content: string; likes?: number | null }>;
}

export interface CapturePayload {
  kind?: Kind;
  platform?: Platform;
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
  media?: MediaItem[];
  stats?: Stats;
  comments?: CommentItem[];
  tags?: string[];
  analysis?: {
    userNotes?: string;
    hook?: string;
    structure?: string;
    borrowAngle?: string;
  };
  starred?: boolean;
  publishedAt?: string | null;
}

export interface ArticleOverviewNode {
  title: string;
  points: string[];
}

export interface ArticleOverviewSection {
  title: string;
  children: ArticleOverviewNode[];
}

export interface ArticleOverviewResponse {
  ok: boolean;
  summary?: string;
  sections?: ArticleOverviewSection[];
  modelId?: string;
  cached?: boolean;
  fallbackStructure?: boolean;
  error?: string;
}

export interface ArticleChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface BloggerPayload {
  platform?: Platform;
  externalUserId: string;
  nickname: string;
  handle?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  homepageUrl: string;
  followersCount?: number | null;
  likesCount?: number | null;
  notesCount?: number | null;
  tags?: string[];
  note?: string | null;
}

export interface CaptureOverrides {
  title?: string;
  tags?: string[];
  userNotes?: string;
  starred?: boolean;
  selectionOnly?: boolean;
}

export interface PagePreview {
  pageKind: "xhs_note" | "xhs_blogger" | "zhihu" | "wechat_mp" | "web";
  supported: boolean;
  title: string;
  sourceUrl: string;
  authorName?: string | null;
  wordCount: number;
  imageCount: number;
  commentCount: number;
  tags: string[];
  selectedText?: string;
  blogger?: BloggerPayload | null;
}

// background <-> content / popup 的消息协议
export type RuntimeMessage =
  | { type: "capture:item"; payload: CapturePayload }
  | { type: "capture:blogger"; blogger: BloggerPayload; notes?: CapturePayload[] }
  | { type: "capture:page"; overrides?: CaptureOverrides; showToast?: boolean }
  | {
      type: "capture:selection";
      text?: string;
      userNotes?: string;
      tags?: string[];
      starred?: boolean;
      showToast?: boolean;
    }
  | { type: "preview:page" }
  | { type: "quick:capture" }
  | { type: "get:status"; url?: string }
  | { type: "set:account"; account?: string }
  | {
      type: "generate:overview";
      title: string;
      contentMd: string;
      authorName?: string | null;
      sourceUrl?: string;
      forceRefresh?: boolean;
    }
  | {
      type: "chat:article";
      title: string;
      contentMd: string;
      sourceUrl?: string;
      messages: ArticleChatMessage[];
    };
