// Popup 剪藏面板（对标 YouMind Web Clipper）：
// 1. 实时预检当前页（标题、作者、正文字数、图片数、评论数、原帖标签、当前选中文本）；
// 2. 真实传入当前 Tab URL 检测是否已在参考库，若已收录则自动回填既有标签、批注与星标；
// 3. 支持在剪藏当下直接修改标题、打标签、写拆解批注、标星收藏，或一键仅剪藏当前选中的金句片段。
import {
  getAccount,
  getStatus,
  setAccount,
  type ExtensionStatus,
} from "../background/api-client";
import type { PagePreview, RuntimeMessage } from "../types";

const statusDot = document.getElementById("status-dot")!;
const statusText = document.getElementById("status-text")!;
const accountSel = document.getElementById("account")! as HTMLSelectElement;
const pageKindEl = document.getElementById("page-kind")!;
const pageStatsEl = document.getElementById("page-stats")!;
const existingBadge = document.getElementById("existing-badge")!;
const titleInput = document.getElementById("title-input")! as HTMLInputElement;
const starBtn = document.getElementById("star-btn")! as HTMLButtonElement;
const selectionSwitch = document.getElementById("selection-switch")!;
const selectionOnlyCb = document.getElementById("selection-only")! as HTMLInputElement;
const selectionSummary = document.getElementById("selection-summary")!;
const clipFields = document.getElementById("clip-fields")!;
const tagsInput = document.getElementById("tags-input")! as HTMLInputElement;
const notesInput = document.getElementById("notes-input")! as HTMLTextAreaElement;
const captureBtn = document.getElementById("capture")! as HTMLButtonElement;
const message = document.getElementById("message")!;

let status: ExtensionStatus | null = null;
let preview: PagePreview | null = null;
let isStarred = false;

function detectKindLabel(url: string, pageKind?: PagePreview["pageKind"]): string {
  if (url.includes("creator.xiaohongshu.com")) return "后台数据（请用主站只读采数）";
  if (pageKind === "xhs_blogger" || url.includes("/user/profile/")) return "小红书博主主页";
  if (pageKind === "xhs_note" || /\/(explore|discovery\/item)\//.test(url)) return "小红书笔记";
  if (pageKind === "zhihu" || url.includes("zhihu.com")) return "知乎文章/回答";
  if (pageKind === "wechat_mp" || url.includes("mp.weixin.qq.com")) return "微信公众号文章";
  if (url.includes("xiaohongshu.com") || url.includes("rednote.com")) return "小红书";
  return "网页文章";
}

function updateStarUi() {
  if (isStarred) {
    starBtn.classList.add("starred");
    starBtn.title = "已标星（点击取消）";
  } else {
    starBtn.classList.remove("starred");
    starBtn.title = "标星收藏";
  }
}

starBtn.addEventListener("click", () => {
  isStarred = !isStarred;
  updateStarUi();
});

async function queryPreview(tabId: number): Promise<PagePreview | null> {
  try {
    return await new Promise<PagePreview | null>((resolve) => {
      chrome.tabs.sendMessage(tabId, { type: "preview:page" } satisfies RuntimeMessage, (res) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve((res as PagePreview | undefined) ?? null);
      });
    });
  } catch {
    return null;
  }
}

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentUrl = tab?.url || "";

  // 1. 预提取当前页内容摘要
  if (tab?.id && /^https?:\/\//i.test(currentUrl)) {
    preview = await queryPreview(tab.id);
  } else {
    preview = null;
  }

  // 2. 查询服务端状态并传入当前 URL 以检测 existingEntry
  try {
    status = await getStatus(currentUrl || undefined);
    if (status.ok) {
      statusText.textContent = "已连接";
      statusDot.className = "dot ok";
    } else {
      statusText.textContent = "未连接";
      statusDot.className = "dot err";
    }
  } catch {
    statusText.textContent = "未连接";
    statusDot.className = "dot err";
  }

  renderAccounts();
  renderCurrentPage(tab?.title || "", currentUrl);
}

function renderAccounts() {
  const accounts = status?.accounts ?? [];
  accountSel.innerHTML = "";
  const none = document.createElement("option");
  none.value = "";
  none.textContent = status?.activeAccountName
    ? `跟随主站当前账号（${status.activeAccountName}）`
    : accounts.length
      ? "跟随主站当前活跃账号"
      : "暂无工作区账号";
  accountSel.appendChild(none);
  for (const a of accounts) {
    const opt = document.createElement("option");
    opt.value = a.slug;
    opt.textContent = `${a.name}（${a.platform === "wechat_mp" ? "公众号" : "小红书"}）`;
    accountSel.appendChild(opt);
  }
  void getAccount().then((cur) => {
    accountSel.value = cur ?? "";
  });
}

accountSel.addEventListener("change", () => {
  void setAccount(accountSel.value || undefined).then(() => refresh());
});

function renderCurrentPage(fallbackTitle: string, url: string) {
  const isCreatorBackend = url.includes("creator.xiaohongshu.com");
  pageKindEl.textContent = detectKindLabel(url, preview?.pageKind);

  if (isCreatorBackend) {
    titleInput.value = fallbackTitle || "小红书创作服务平台";
    titleInput.disabled = true;
    clipFields.classList.add("hidden");
    selectionSwitch.classList.add("hidden");
    existingBadge.classList.add("hidden");
    pageStatsEl.textContent = "运营数据已统一由主站 CDP 只读采数负责";
    captureBtn.disabled = true;
    captureBtn.textContent = "后台运营数据请用主站「只读自动采数」";
    return;
  }

  titleInput.disabled = false;
  captureBtn.disabled = false;

  const isBlogger = preview?.pageKind === "xhs_blogger";
  if (isBlogger) {
    clipFields.classList.add("hidden");
    selectionSwitch.classList.add("hidden");
    existingBadge.classList.add("hidden");
    titleInput.value = preview?.title || fallbackTitle || "—";
    const b = preview?.blogger;
    pageStatsEl.textContent = b
      ? `粉丝 ${b.followersCount ?? "—"} · 获赞 ${b.likesCount ?? "—"}`
      : "对标博主主页";
    captureBtn.textContent = "订阅对标博主到参考库";
    return;
  }

  clipFields.classList.remove("hidden");

  // 组装提取统计摘要（作者 / 字数 / 图数 / 评论数）
  if (preview) {
    const parts: string[] = [];
    if (preview.authorName) parts.push(`@${preview.authorName}`);
    if (preview.wordCount > 0) parts.push(`${preview.wordCount} 字`);
    if (preview.imageCount > 0) parts.push(`${preview.imageCount} 图`);
    if (preview.commentCount > 0) parts.push(`${preview.commentCount} 评`);
    pageStatsEl.textContent = parts.join(" · ");
  } else {
    pageStatsEl.textContent = "";
  }

  // 划词片段快捷切换
  if (preview?.selectedText && preview.selectedText.length >= 10) {
    selectionSwitch.classList.remove("hidden");
    selectionSummary.textContent = `仅保存当前选中的金句片段（${preview.selectedText.length} 字）`;
  } else {
    selectionSwitch.classList.add("hidden");
    selectionOnlyCb.checked = false;
  }

  // 已收录状态与回填
  const existing = status?.existingEntry;
  if (existing) {
    existingBadge.classList.remove("hidden");
    titleInput.value = existing.title || preview?.title || fallbackTitle || "";
    isStarred = Boolean(existing.starred);
    updateStarUi();
    const mergedTags = Array.from(new Set([...(existing.tags ?? []), ...(preview?.tags ?? [])]));
    if (!tagsInput.value) tagsInput.value = mergedTags.join(", ");
    if (!notesInput.value && existing.userNotes) notesInput.value = existing.userNotes;
    captureBtn.textContent = selectionOnlyCb.checked
      ? "保存选中金句到参考库"
      : "已在参考库（点击更新内容与批注）";
  } else {
    existingBadge.classList.add("hidden");
    titleInput.value = preview?.title || fallbackTitle || "";
    isStarred = false;
    updateStarUi();
    if (!tagsInput.value && preview?.tags?.length) {
      tagsInput.value = preview.tags.slice(0, 6).join(", ");
    }
    captureBtn.textContent = selectionOnlyCb.checked
      ? "保存选中金句到参考库"
      : "收入 Octopus 参考库";
  }
}

selectionOnlyCb.addEventListener("change", () => {
  if (selectionOnlyCb.checked) {
    captureBtn.textContent = "保存选中金句到参考库";
  } else {
    captureBtn.textContent = status?.existingEntry
      ? "已在参考库（点击更新内容与批注）"
      : "收入 Octopus 参考库";
  }
});

// ---------- 提交剪藏 ----------

captureBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    showMessage("找不到当前标签页", true);
    return;
  }
  const tags = tagsInput.value
    .split(/[,，]/)
    .map((s) => s.trim().replace(/^#/, ""))
    .filter(Boolean);
  const userNotes = notesInput.value.trim() || undefined;
  const customTitle = titleInput.value.trim() || undefined;

  captureBtn.disabled = true;
  message.textContent = "正在剪藏…";

  try {
    if (selectionOnlyCb.checked && preview?.selectedText) {
      const res = await new Promise<{ ok?: boolean; duplicate?: boolean; error?: string }>(
        (resolve) => {
          chrome.tabs.sendMessage(
            tab.id!,
            {
              type: "capture:selection",
              text: preview!.selectedText,
              userNotes,
              tags: tags.length ? tags : undefined,
              starred: isStarred,
              showToast: true,
            } satisfies RuntimeMessage,
            (r) => resolve(r ?? { ok: false, error: "页面无响应，请刷新网页后重试" }),
          );
        },
      );
      if (res?.ok) {
        showMessage("✓ 已保存金句片段到参考库", false);
      } else {
        showMessage(res?.error || "保存失败", true);
      }
      return;
    }

    const res = await new Promise<{ ok?: boolean; duplicate?: boolean; error?: string }>(
      (resolve) => {
        chrome.tabs.sendMessage(
          tab.id!,
          {
            type: "capture:page",
            overrides: {
              title: customTitle,
              tags: tags.length ? tags : undefined,
              userNotes,
              starred: isStarred,
            },
            showToast: true,
          } satisfies RuntimeMessage,
          (r) => resolve(r ?? { ok: false, error: "页面无响应，请刷新网页后重试" }),
        );
      },
    );
    if (res?.ok) {
      showMessage(res.duplicate ? "✓ 已更新参考库条目与批注" : "✓ 已收入 Octopus 参考库", false);
      await refresh();
    } else {
      showMessage(res?.error || "采集失败", true);
    }
  } catch (e) {
    showMessage(e instanceof Error ? e.message : "采集失败（当前页不支持）", true);
  } finally {
    captureBtn.disabled = false;
  }
});

function showMessage(text: string, isErr: boolean, duration = 2600) {
  message.textContent = text;
  message.className = `message${isErr ? " err" : ""}`;
  setTimeout(() => {
    message.textContent = "";
  }, duration);
}

document.getElementById("open-app")!.addEventListener("click", () => {
  void chrome.tabs.create({ url: "http://127.0.0.1:5173/references" });
});

document.getElementById("ver")!.textContent = `v${chrome.runtime.getManifest().version}`;

void refresh();
