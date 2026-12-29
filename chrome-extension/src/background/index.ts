/// <reference types="chrome" />

chrome.runtime.onInstalled.addListener(() => {
  console.log("V-Base Prospecting Companion installed");
});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id });
    } catch {
      // ignore
    }
  }
});

function injectContent(tabId: number) {
  chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }).catch(() => {});
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.url && /^https?:\/\//.test(tab.url)) {
    injectContent(tabId);
  }
});

chrome.permissions.onAdded.addListener((perms) => {
  if (!perms.origins || perms.origins.length === 0) return;
  chrome.tabs.query({}, (tabs) => {
    for (const tab of tabs) {
      if (tab.id && tab.url && /^https?:\/\//.test(tab.url)) {
        injectContent(tab.id);
      }
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "VBASE_OPEN_SIDE_PANEL") {
    if (sender.tab?.id) chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => {});
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "VBASE_CAPTURE_ACTIVE_TAB") {
    (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("No active tab");
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
        const res = await chrome.tabs.sendMessage(tab.id, { type: "VBASE_CAPTURE" });
        sendResponse(res);
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }
  return false;
});
