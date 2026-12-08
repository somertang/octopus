import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  countXhsBody,
  countXhsTitle,
  detectSensitive,
  normalizeForCopy,
  XHS_SENSITIVE_WORDS,
  type SensitiveCategory,
  type SensitiveReport,
} from "@ws/shared";

/**
 * 编辑器文档状态。
 *
 * - 标题 / 正文 / 话题三段
 * - localStorage 实时自动保存（对标 Reditor 的即时保存）
 * - 敏感词同步检测（本地词库，零延迟）
 */
export type EditorDoc = {
  title: string;
  body: string;
  tags: string[];
  /** 关联的工作台内容编号；为空表示草稿态 */
  code?: string;
};

/** 旧的全局草稿键：升级到按账号分区时迁移一次，随后删除 */
const LEGACY_STORAGE_KEY = "ws.editor.draft";

/** 按账号分区的草稿键：不同账号的草稿互不可见 */
function storageKeyFor(accountId: string): string {
  return `ws.editor.draft.${accountId}`;
}

/**
 * 读当前账号的草稿。
 *
 * 旧版本用的是全局单键，所有账号共用一份草稿——这正是 /editor 会载入别的账号
 * 成稿的原因。现在按账号分区存。
 *
 * 迁移策略（旧全局键 → 分区键）：旧草稿里记着 `code`（它关联的内容编号），
 * 查出该内容属于哪个账号，就迁到那个账号下；查不到（code 为空、内容已删、
 * 或当前账号不是它的归属账号）则**不迁移**——宁可丢掉一份旧草稿，
 * 也不能把它塞给不相干的账号。
 */
function readStored(accountId: string): EditorDoc | null {
  try {
    const raw = localStorage.getItem(storageKeyFor(accountId));
    if (raw) return parseStored(raw);
    return null;
  } catch {
    return null;
  }
}

/** 旧全局键里的草稿，以及它关联的内容编号 */
function readLegacy(): { raw: string; doc: EditorDoc; code?: string } | null {
  try {
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!legacy) return null;
    const doc = parseStored(legacy);
    if (!doc) return null;
    return { raw: legacy, doc, code: doc.code };
  } catch {
    return null;
  }
}

function parseStored(raw: string): EditorDoc | null {
  try {
    const parsed = JSON.parse(raw) as Partial<EditorDoc>;
    if (typeof parsed?.body !== "string") return null;
    return {
      title: typeof parsed.title === "string" ? parsed.title : "",
      body: parsed.body,
      tags: Array.isArray(parsed.tags) ? parsed.tags.filter((t) => typeof t === "string") : [],
      code: typeof parsed.code === "string" ? parsed.code : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * @param accountId 当前工作区账号 id——草稿按它分区，避免跨账号串内容
 */
export function useEditorDoc(accountId: string, initial?: Partial<EditorDoc>) {
  const [doc, setDoc] = useState<EditorDoc>(() => {
    const stored = readStored(accountId);
    return {
      title: initial?.title ?? stored?.title ?? "",
      body: initial?.body ?? stored?.body ?? "",
      tags: initial?.tags ?? stored?.tags ?? [],
      code: initial?.code ?? stored?.code,
    };
  });
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const first = useRef(true);
  /** 当前 doc 的最新值（供切账号时落盘，避免闭包拿到旧值） */
  const docRef = useRef(doc);
  docRef.current = doc;

  /**
   * 旧全局草稿的迁移：查它关联的内容属于哪个账号，只迁给那个账号。
   *
   * 不能盲目迁移——旧草稿可能属于任意账号，迁错就是「切到 A 账号却看到 B 的内容」。
   * 查不到归属就丢弃（宁可少一份草稿，不给用户看错的东西）。
   */
  useEffect(() => {
    const legacy = readLegacy();
    if (!legacy) return;
    let cancelled = false;

    const claim = async () => {
      // 七步期次入口已退役：旧草稿无法再安全判定归属，直接丢弃旧键。
      try { localStorage.removeItem(LEGACY_STORAGE_KEY); } catch { /* 忽略 */ }
    };
    void claim();
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  /**
   * 草稿的保存与切账号重载。
   *
   * 两件事必须**在同一个 effect 里**做，否则会互相踩：
   *  - 切账号时要先把当前草稿落到「旧账号」的分区键（否则切走时正在编辑的内容会丢）；
   *  - 切账号后要把「新账号」的草稿载进来（组件不会因切账号而重新挂载，
   *    useState 的初值只在首次生效）。
   *
   * 如果拆成两个 effect，自动保存的 600ms 去抖会把**新账号**的 doc 写进
   * 新账号键之前，先把**旧账号**的 doc 写进新账号键——切一次账号就串一份草稿。
   * 所以这里用 ref 记住「本次渲染属于哪个账号」，只有归属没变时才允许自动保存。
   */
  const prevAccountRef = useRef(accountId);
  /** 本次渲染的 doc 归属哪个账号；切账号的那一次渲染为 null（不保存） */
  const docAccountRef = useRef<string | null>(accountId);
  // 切账号后，下一次渲染恢复正常归属
  if (docAccountRef.current === null && prevAccountRef.current === accountId) {
    docAccountRef.current = accountId;
  }

  useEffect(() => {
    const prevAccount = prevAccountRef.current;
    if (prevAccount !== accountId) {
      // —— 切账号 ——
      prevAccountRef.current = accountId;
      // 旧账号的草稿立即落盘（同步，不能延后，否则会被下面的自动保存覆盖）
      try {
        localStorage.setItem(storageKeyFor(prevAccount), JSON.stringify(docRef.current));
      } catch {
        // 忽略
      }
      // 载入新账号的草稿
      const stored = readStored(accountId);
      docAccountRef.current = null; // 本次渲染不触发自动保存
      setDoc({
        title: initial?.title ?? stored?.title ?? "",
        body: initial?.body ?? stored?.body ?? "",
        tags: initial?.tags ?? stored?.tags ?? [],
        code: initial?.code ?? stored?.code,
      });
      setSavedAt(null);
      return;
    }

    // —— 常规自动保存（600ms 去抖）——
    if (docAccountRef.current !== accountId) return; // 刚切完账号的那一次渲染，跳过
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      if (docAccountRef.current !== accountId) return;
      try {
        localStorage.setItem(storageKeyFor(accountId), JSON.stringify(doc));
        setSavedAt(Date.now());
      } catch {
        // 隐私模式 / 配额满：静默失败，不影响编辑
      }
    }, 600);
    return () => clearTimeout(t);
  }, [doc, accountId]);

  const setTitle = useCallback((title: string) => setDoc((d) => ({ ...d, title })), []);
  const setBody = useCallback((body: string) => setDoc((d) => ({ ...d, body })), []);
  const setTags = useCallback((tags: string[]) => setDoc((d) => ({ ...d, tags })), []);

  const reset = useCallback(() => {
    setDoc({ title: "", body: "", tags: [] });
    try {
      localStorage.removeItem(storageKeyFor(accountId));
    } catch {
      // 忽略
    }
    setSavedAt(null);
  }, [accountId]);

  return { doc, setDoc, setTitle, setBody, setTags, reset, savedAt };
}

/** 敏感词分类勾选状态（默认只开「通用」）。 */
export function useSensitiveCategories() {
  const [categories, setCategories] = useState<SensitiveCategory[]>(["general"]);
  const toggle = useCallback((cat: SensitiveCategory) => {
    setCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  }, []);
  return { categories, toggle };
}

/** 对标题与正文做敏感词检测（同步、零延迟）。 */
export function useSensitiveReport(
  title: string,
  body: string,
  categories: SensitiveCategory[],
) {
  return useMemo(() => {
    const t = detectSensitive(title, categories, XHS_SENSITIVE_WORDS);
    const b = detectSensitive(body, categories, XHS_SENSITIVE_WORDS);
    const report: SensitiveReport & { title: SensitiveReport; body: SensitiveReport } = {
      hits: [...t.hits, ...b.hits],
      hitChars: t.hitChars + b.hitChars,
      totalChars: t.totalChars + b.totalChars,
      ratio:
        t.totalChars + b.totalChars > 0
          ? (t.hitChars + b.hitChars) / (t.totalChars + b.totalChars)
          : 0,
      title: t,
      body: b,
    };
    return report;
  }, [title, body, categories]);
}

export function useCharCount(title: string, body: string) {
  return useMemo(
    () => ({ title: countXhsTitle(title), body: countXhsBody(body) }),
    [title, body],
  );
}

/**
 * 复制到剪贴板，失败时回退到 execCommand。
 *
 * 归一化逻辑（保空行）在 `@ws/shared` 的 `normalizeForCopy`，
 * 与后端质检共用同一份实现，避免前后端口径漂移。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  const payload = normalizeForCopy(text);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload);
      return true;
    }
  } catch {
    // 降级
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = payload;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
