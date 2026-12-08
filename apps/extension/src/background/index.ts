// Service Worker 入口：右键菜单、全局快捷键、消息路由、调用本地 Octopus 服务。
// （创作者后台运营数据已交由 Octopus 服务端 CDP 方案采集，本插件仅负责网页文章与金句剪藏）
import type { RuntimeMessage } from "../types";
import {
  captureBlogger,
  captureItem,
  getStatus,
  requestArticleChat,
  requestArticleOverview,
  setAccount,
} from "./api-client";

// ---------- 右键菜单 ----------

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "save-page",
      title: "剪藏当前页到 Octopus 参考库",
      contexts: ["page"],
    });
    chrome.contextMenus.create({
      id: "save-selection",
      title: "保存选中金句到 Octopus 参考库",
      contexts: ["selection"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === "save-page") {
    void chrome.tabs
      .sendMessage(tab.id, { type: "capture:page", showToast: true } satisfies RuntimeMessage)
      .catch(() => {});
  } else if (info.menuItemId === "save-selection") {
    void chrome.tabs
      .sendMessage(tab.id, {
        type: "capture:selection",
        text: info.selectionText,
        showToast: true,
      } satisfies RuntimeMessage)
      .catch(() => {});
  }
});

// ---------- 全局快捷键（Alt+S / Option+S） ----------

chrome.commands?.onCommand.addListener((command) => {
  if (command !== "quick-capture") return;
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    void chrome.tabs
      .sendMessage(tab.id, { type: "quick:capture" } satisfies RuntimeMessage)
      .catch(() => {});
  })();
});

// ---------- 消息路由 ----------

chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
  void (async () => {
    try {
      switch (msg.type) {
        case "capture:item": {
          const res = await captureItem(msg.payload);
          sendResponse({ ...res, ok: true });
          break;
        }
        case "capture:blogger": {
          const res = await captureBlogger(msg.blogger, msg.notes);
          sendResponse({ ...res, ok: true });
          break;
        }
        case "get:status": {
          const res = await getStatus(msg.url);
          sendResponse(res);
          break;
        }
        case "set:account": {
          await setAccount(msg.account);
          sendResponse({ ok: true });
          break;
        }
        case "generate:overview": {
          const res = await requestArticleOverview({
            title: msg.title,
            contentMd: msg.contentMd,
            authorName: msg.authorName,
            sourceUrl: msg.sourceUrl,
            forceRefresh: msg.forceRefresh,
          });
          sendResponse(res);
          break;
        }
        case "chat:article": {
          const res = await requestArticleChat({
            title: msg.title,
            contentMd: msg.contentMd,
            sourceUrl: msg.sourceUrl,
            messages: msg.messages,
          });
          sendResponse(res);
          break;
        }
        default: {
          sendResponse({ ok: false, error: "未知消息类型" });
        }
      }
    } catch (e) {
      sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  })();
  return true; // 保持消息通道，异步 sendResponse
});
