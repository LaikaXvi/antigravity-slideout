const VERSION_URL =
  "https://github.com/LaikaXvi/antigravity-slideout/releases/download/latest/version.json";
const UPDATE_ALARM = "ag-check-updates";
const MENU_SEARCH_SELECTION = "ag-search-selection";
const MENU_INSPECT_DOM = "ag-inspect-dom";

const CONTENT_SCRIPT_FILES = [
  "framework/local-config.js",
  "framework/jsqr.js",
  "framework/qrcode.js",
  "framework/dom-inspector.js",
  "framework/tools.js",
  "framework/adapters.js",
  "framework/sidebar-ui.js",
  "content.js",
];

function compareVersions(a, b) {
  const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function checkForUpdates() {
  try {
    const res = await fetch(`${VERSION_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    const current = chrome.runtime.getManifest().version;
    const hasUpdate = Boolean(data.version && compareVersions(data.version, current) > 0);
    await chrome.storage.local.set({
      agLatestRelease: {
        version: data.version || current,
        downloadUrl: data.downloadUrl || "",
        hasUpdate,
        checkedAt: Date.now(),
      },
    });
    if (hasUpdate) {
      await chrome.action.setBadgeText({ text: "NEW" });
      await chrome.action.setBadgeBackgroundColor({ color: "#1a73e8" });
      await chrome.action.setTitle({
        title: `Antigravity Slide-Out (Update v${data.version} available)`,
      });
    } else {
      await chrome.action.setBadgeText({ text: "" });
      await chrome.action.setTitle({
        title: "Toggle Antigravity Slide-Out (Alt+Shift+A)",
      });
    }
    return { current, latest: data.version, hasUpdate, downloadUrl: data.downloadUrl };
  } catch {
    return null;
  }
}

function registerContextMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SEARCH_SELECTION,
      title: 'Search with Antigravity: "%s"',
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: MENU_INSPECT_DOM,
      title: "Inspect / Edit DOM with Antigravity",
      contexts: ["all"],
    });
  });
}

function scheduleUpdateChecks() {
  chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 30 });
  checkForUpdates();
  registerContextMenus();
}

chrome.runtime.onInstalled.addListener(scheduleUpdateChecks);
chrome.runtime.onStartup.addListener(scheduleUpdateChecks);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM) checkForUpdates();
});

async function sendToTabWithInject(tabId, message) {
  if (!tabId) return;
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: CONTENT_SCRIPT_FILES,
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

async function toggleInTab(tabId) {
  return sendToTabWithInject(tabId, { type: "AG_TOGGLE_SLIDEOUT" });
}

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.id) return;
    if (info.menuItemId === MENU_SEARCH_SELECTION) {
      const selected = String(info.selectionText || "").trim();
      if (!selected) return;
      sendToTabWithInject(tab.id, {
        type: "AG_SELECTION_QUERY",
        text: selected,
        pageUrl: info.pageUrl || tab.url || "",
        pageTitle: tab.title || "",
      }).catch((err) =>
        console.warn("Cannot send selection query on this page:", err.message)
      );
    } else if (info.menuItemId === MENU_INSPECT_DOM) {
      sendToTabWithInject(tab.id, { type: "AG_START_INSPECTOR" }).catch((err) =>
        console.warn("Cannot start DOM inspector on this page:", err.message)
      );
    }
  });
}

chrome.action.onClicked.addListener((tab) => {
  if (!tab?.id) return;
  toggleInTab(tab.id).catch((err) =>
    console.warn("Cannot open slide-out on this page:", err.message)
  );
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-slideout") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    toggleInTab(tab.id).catch((err) =>
      console.warn("Cannot open slide-out on this page:", err.message)
    );
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "AG_OPEN_TAB" && msg.url) {
    chrome.tabs.create({ url: msg.url });
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "AG_CHECK_UPDATES") {
    checkForUpdates().then((info) => sendResponse(info || { error: "Could not reach GitHub." }));
    return true;
  }

  if (msg?.type === "AG_PROXY_FETCH") {
    (async () => {
      try {
        const response = await fetch(msg.url, {
          method: msg.method || "POST",
          headers: msg.headers || {},
          body: msg.body || undefined,
        });
        const text = await response.text();
        sendResponse({
          ok: response.ok,
          status: response.status,
          contentType: response.headers.get("content-type") || "",
          text,
          error: response.ok ? null : `HTTP ${response.status}: ${text.slice(0, 240)}`,
        });
      } catch (err) {
        sendResponse({ ok: false, status: 0, error: err.message || String(err) });
      }
    })();
    return true;
  }

  return false;
});
