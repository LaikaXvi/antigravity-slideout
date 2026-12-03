(function () {
  "use strict";

  if (window.__agSlideOutInitialized) return;
  window.__agSlideOutInitialized = true;

  const chromeStorageBridge = {
    get(keys) {
      return chrome.storage.local.get(keys);
    },
    set(obj) {
      return chrome.storage.local.set(obj);
    },
  };

  let sidebarInstance = null;

  async function ensureSidebar() {
    if (sidebarInstance) return sidebarInstance;
    sidebarInstance = new window.AntigravitySlideOut.SlideOutSidebar({
      cssUrl: chrome.runtime.getURL("framework/sidebar.css"),
      storage: chromeStorageBridge,
    });
    await sidebarInstance.mount(document.documentElement);
    return sidebarInstance;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== "AG_TOGGLE_SLIDEOUT") return false;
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
  });
})();
