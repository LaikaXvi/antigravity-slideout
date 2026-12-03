async function toggleInTab(tabId) {
  if (!tabId) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: "AG_TOGGLE_SLIDEOUT" });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [
        "framework/local-config.js",
        "framework/tools.js",
        "framework/adapters.js",
        "framework/sidebar-ui.js",
        "content.js",
      ],
    });
    await chrome.tabs.sendMessage(tabId, { type: "AG_TOGGLE_SLIDEOUT" });
  }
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
