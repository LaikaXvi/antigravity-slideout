(function () {
  "use strict";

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

  (async () => {
    const sidebar = new window.AntigravitySlideOut.SlideOutSidebar({
      cssUrl: chrome.runtime.getURL("framework/sidebar.css"),
      fontUrl: chrome.runtime.getURL("framework/fonts/FiraCode-VF.woff2"),
      storage: chromeStorageBridge,
      fullPage: true,
    });
    await sidebar.mount(document.body);
    sidebar.open({ silent: true });
  })();
})();
