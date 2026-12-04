(function () {
  "use strict";

  const IGNORED_HOSTS = [
    "engage.ringcentral.com",
    "agent-os.prod.portal.charter.com",
  ];
  const currentHost = (location.hostname || "").toLowerCase();
  if (IGNORED_HOSTS.some((h) => currentHost === h || currentHost.endsWith(`.${h}`))) {
    return;
  }

  if (window.__agSlideOutInitialized) return;
  window.__agSlideOutInitialized = true;

  // Store config in chrome.storage.sync (persists across reloads/profile) and
  // messages/models in chrome.storage.local (no 8KB item size limit).
  const chromeStorageBridge = {
    async get(keys) {
      const wantSync = keys.filter((k) => k === "agConfig");
      const wantLocal = keys.filter((k) => k !== "agConfig");
      const out = {};
      if (wantSync.length) {
        const synced = await chrome.storage.sync.get(wantSync);
        if (synced.agConfig) {
          out.agConfig = synced.agConfig;
        } else {
          const legacy = await chrome.storage.local.get("agConfig");
          if (legacy.agConfig) {
            out.agConfig = legacy.agConfig;
            await chrome.storage.sync.set({ agConfig: legacy.agConfig });
          }
        }
      }
      if (wantLocal.length) {
        Object.assign(out, await chrome.storage.local.get(wantLocal));
      }
      return out;
    },
    async set(obj) {
      const syncObj = {};
      const localObj = {};
      for (const [k, v] of Object.entries(obj)) {
        if (k === "agConfig") syncObj[k] = v;
        else localObj[k] = v;
      }
      if (Object.keys(syncObj).length) await chrome.storage.sync.set(syncObj);
      if (Object.keys(localObj).length) await chrome.storage.local.set(localObj);
    },
  };

  let sidebarInstance = null;

  async function ensureSidebar() {
    if (sidebarInstance) return sidebarInstance;
    sidebarInstance = new window.AntigravitySlideOut.SlideOutSidebar({
      cssUrl: chrome.runtime.getURL("framework/sidebar.css"),
      fontUrl: chrome.runtime.getURL("framework/fonts/FiraCode-VF.woff2"),
      storage: chromeStorageBridge,
    });
    await sidebarInstance.mount(document.documentElement);
    return sidebarInstance;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "AG_TOGGLE_SLIDEOUT") {
      ensureSidebar()
        .then((sb) => {
          sb.toggle();
          sendResponse({ open: sb.isOpen });
        })
        .catch((err) => {
          console.error("Slide-out init failed:", err);
          sendResponse({ error: err.message });
        });
      return true;
    }

    if (msg?.type === "AG_OPEN_SLIDEOUT") {
      ensureSidebar()
        .then((sb) => {
          sb.open({ silent: true });
          sendResponse({ open: sb.isOpen });
        })
        .catch((err) => {
          console.error("Slide-out open failed:", err);
          sendResponse({ error: err.message });
        });
      return true;
    }

    if (msg?.type === "AG_CLOSE_SLIDEOUT_SILENT") {
      if (sidebarInstance?.isOpen) {
        sidebarInstance.close({ silent: true });
      }
      sendResponse({ open: false });
      return false;
    }

    if (msg?.type === "AG_SELECTION_QUERY") {
      ensureSidebar()
        .then((sb) => sb.sendSelectionQuery(msg.text || ""))
        .then(() => sendResponse({ ok: true }))
        .catch((err) => {
          console.error("Selection query failed:", err);
          sendResponse({ error: err.message });
        });
      return true;
    }

    if (msg?.type === "AG_EXEC_BROWSER_TOOL") {
      const api = window.AntigravityTools;
      if (!api?.executeBrowserTool) {
        sendResponse({ ok: false, error: "AntigravityTools not loaded in tab." });
        return false;
      }
      Promise.resolve(api.executeBrowserTool(msg.name, msg.args || {}))
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    return false;
  });
})();
