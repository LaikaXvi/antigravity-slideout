const VERSION_URL =
  "https://github.com/LaikaXvi/antigravity-slideout/releases/download/latest/version.json";
const UPDATE_ALARM = "ag-check-updates";
const MENU_SEARCH_SELECTION = "ag-search-selection";
const PROHIBITED_DOM_EDIT_HOSTS = [
  "engage.ringcentral.com",
  "agent-os.prod.portal.charter.com",
];
const DOM_EDIT_TOOLS = new Set(["edit_dom", "undo_dom", "inject_css"]);

function isSupportedUrl(rawUrl) {
  return Boolean(rawUrl && /^https?:\/\//i.test(rawUrl));
}

function isDomEditProhibitedUrl(rawUrl) {
  if (!isSupportedUrl(rawUrl)) return true;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return PROHIBITED_DOM_EDIT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return true;
  }
}

let slideoutWindows = {};

async function loadSlideoutWindowState() {
  try {
    const data = await chrome.storage.local.get("agSlideoutWindows");
    if (data?.agSlideoutWindows && typeof data.agSlideoutWindows === "object") {
      slideoutWindows = { ...data.agSlideoutWindows };
    }
  } catch {
    // ignore
  }
}

async function saveSlideoutWindowState() {
  try {
    await chrome.storage.local.set({ agSlideoutWindows: slideoutWindows });
  } catch {
    // ignore
  }
}

async function setSlideoutWindowState(isOpen, tabId = null, windowId = null) {
  await loadSlideoutWindowState();
  let winId = windowId;
  if (winId == null && tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      winId = tab?.windowId ?? null;
    } catch {
      winId = null;
    }
  }
  if (winId == null) return;
  const key = String(winId);
  if (isOpen) {
    slideoutWindows[key] = { open: true, tabId: tabId || slideoutWindows[key]?.tabId || null };
  } else {
    delete slideoutWindows[key];
    // Close any other tabs in this window that still had the slideout sitting open
    try {
      const winTabs = await chrome.tabs.query({ windowId: Number(winId) });
      for (const t of winTabs) {
        if (t?.id && t.id !== tabId && isSupportedUrl(t.url)) {
          chrome.tabs.sendMessage(t.id, { type: "AG_CLOSE_SLIDEOUT_SILENT" }).catch(() => {});
        }
      }
    } catch {
      // ignore
    }
  }
  await saveSlideoutWindowState();
}

loadSlideoutWindowState();

const CONTENT_SCRIPT_FILES = [
  "framework/local-config.js",
  "framework/jsqr.js",
  "framework/qrcode.js",
  "framework/emoji-map.js",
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
        crxUrl: data.crxUrl || "",
        hasCrx: Boolean(data.hasCrx && data.crxUrl),
        hasUpdate,
        checkedAt: Date.now(),
      },
    });
    if (hasUpdate) {
      await chrome.action.setBadgeText({ text: "NEW" });
      await chrome.action.setBadgeBackgroundColor({ color: "#1a73e8" });
      await chrome.action.setTitle({
        title: `Atmosphere (Update v${data.version} available)`,
      });
    } else {
      await chrome.action.setBadgeText({ text: "" });
      await chrome.action.setTitle({
        title: "Toggle Atmosphere (Alt+Shift+A)",
      });
    }
    return {
      current,
      latest: data.version,
      hasUpdate,
      downloadUrl: data.downloadUrl || "",
      crxUrl: data.crxUrl || "",
      hasCrx: Boolean(data.hasCrx && data.crxUrl),
    };
  } catch {
    return null;
  }
}

function registerContextMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SEARCH_SELECTION,
      title: 'Search with Atmosphere: "%s"',
      contexts: ["selection"],
    });
  });
}

function scheduleUpdateChecks() {
  chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 30 });
  checkForUpdates();
  registerContextMenus();
}

chrome.runtime.onInstalled.addListener(() => {
  scheduleUpdateChecks();
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  scheduleUpdateChecks();
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM) checkForUpdates();
});

async function sendToTabWithInject(tabId, message) {
  if (!tabId) return null;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab || !isSupportedUrl(tab.url)) {
      return { ok: false, unsupported: true, error: "Tab is on an unsupported URL." };
    }
  } catch {
    return { ok: false, error: "Tab not found." };
  }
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
    if (!tab?.id || info.menuItemId !== MENU_SEARCH_SELECTION) return;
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
  });
}

chrome.action.onClicked.addListener((tab) => {
  if (!tab?.id) return;
  if (chrome.sidePanel?.open && tab.windowId != null) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {
      toggleInTab(tab.id).catch((err) =>
        console.warn("Cannot open slide-out on this page:", err.message)
      );
    });
    return;
  }
  toggleInTab(tab.id).catch((err) =>
    console.warn("Cannot open slide-out on this page:", err.message)
  );
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-slideout") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    if (chrome.sidePanel?.open && tab.windowId != null) {
      chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {
        toggleInTab(tab.id).catch((err) =>
          console.warn("Cannot open slide-out on this page:", err.message)
        );
      });
      return;
    }
    toggleInTab(tab.id).catch((err) =>
      console.warn("Cannot open slide-out on this page:", err.message)
    );
  }
});

const NTFY_BASE = "https://ntfy.sh";
const RELAY_CHUNK_SIZE = 2800;

const relayState = {
  token: "",
  tabId: null,
  abort: null,
  running: false,
  reconnectTimer: null,
};

async function sha256Bytes(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return new Uint8Array(buf);
}

async function sha256Hex(str) {
  const bytes = await sha256Bytes(str);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function probeEndpointHealthJson(endpointUrl, token = "", timeoutMs = 6000) {
  const base = String(endpointUrl || "").trim().replace(/\/chat\/?$/, "").replace(/\/+$/, "");
  if (!base.startsWith("https://") && !base.startsWith("http://")) return { ok: false, data: null };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${base}/health`, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, data: null };
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function probeEndpointHealth(endpointUrl, timeoutMs = 6000, token = "") {
  const res = await probeEndpointHealthJson(endpointUrl, token, timeoutMs);
  return res.ok;
}

function normalizeNodeChatUrl(raw) {
  const clean = String(raw || "").trim().replace(/\/+$/, "");
  if (!clean || (!clean.startsWith("https://") && !clean.startsWith("http://"))) return "";
  return clean.endsWith("/chat") ? clean : `${clean}/chat`;
}

function isNonLoopbackLanUrl(raw) {
  return /^http:\/\/(?!127\.0\.0\.1(?::|\/|$)|localhost(?::|\/|$))/i.test(String(raw || "").trim());
}

async function persistRecoveredEndpoint(token, nextUrl, nextLanUrl = "") {
  const cleanTok = String(token || "").trim();
  const normUrl = normalizeNodeChatUrl(nextUrl);
  const normLan = isNonLoopbackLanUrl(nextLanUrl) ? normalizeNodeChatUrl(nextLanUrl) : "";
  if (!cleanTok || !normUrl) return;
  try {
    const data = await chrome.storage.sync.get("agConfig");
    const cfg = data?.agConfig;
    if (!cfg || cfg.adapter !== "http" || String(cfg.apiKey || "").trim() !== cleanTok) return;
    let dirty = false;
    if (cfg.endpointUrl !== normUrl) {
      cfg.endpointUrl = normUrl;
      dirty = true;
    }
    if (normLan && cfg.lanEndpointUrl !== normLan) {
      cfg.lanEndpointUrl = normLan;
      dirty = true;
    }
    if (dirty) {
      await chrome.storage.sync.set({ agConfig: cfg });
    }
  } catch {
    // ignore storage sync errors
  }
}

const verifiedQuickTunnelHosts = new Set();

async function queryDohHasAnswer(dohUrl) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3000);
  try {
    const r = await fetch(dohUrl, {
      method: "GET",
      headers: { Accept: "application/dns-json" },
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (!r.ok) return null;
    const j = await r.json();
    return Boolean(j && j.Status === 0 && Array.isArray(j.Answer) && j.Answer.length > 0);
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function waitQuickTunnelDnsReady(endpointUrl, maxWaitMs = 20000) {
  let host = "";
  try {
    host = new URL(endpointUrl).hostname || "";
  } catch {
    return true;
  }
  if (!host.endsWith(".trycloudflare.com")) return true;
  if (verifiedQuickTunnelHosts.has(host)) return true;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const [gRes, cfRes] = await Promise.all([
      queryDohHasAnswer(`https://dns.google/resolve?name=${encodeURIComponent(host)}&type=A`),
      queryDohHasAnswer(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`),
    ]);
    // If both DoH endpoints are unreachable/blocked offline, don't stall
    if (gRes === null && cfRes === null) return true;
    if ((gRes === true && cfRes === true) || (gRes === true && cfRes === null) || (cfRes === true && gRes === null)) {
      await new Promise((res) => setTimeout(res, 2000));
      verifiedQuickTunnelHosts.add(host);
      return true;
    }
    await new Promise((res) => setTimeout(res, 1500));
  }
  return false;
}

async function discoverTunnelBeacon(token, currentEndpoint, waitRetry = false, lanEndpoint = "") {
  const cleanTok = String(token || "").trim();
  if (!cleanTok) return { ok: false, url: null, lanUrl: null, changed: false };
  const curNorm = normalizeNodeChatUrl(currentEndpoint) || String(currentEndpoint || "").trim().replace(/\/+$/, "");
  let knownLan = isNonLoopbackLanUrl(lanEndpoint)
    ? normalizeNodeChatUrl(lanEndpoint)
    : isNonLoopbackLanUrl(curNorm)
    ? curNorm
    : "";
  if (!knownLan) {
    try {
      const saved = await chrome.storage.sync.get("agConfig");
      const savedLan = saved?.agConfig?.lanEndpointUrl;
      if (isNonLoopbackLanUrl(savedLan)) knownLan = normalizeNodeChatUrl(savedLan);
    } catch {}
  }

  const topicDigest = await sha256Hex(`atmosphere-tunnel-beacon-v1:${cleanTok}`);
  const topic = `atmsync-${topicDigest.slice(0, 24)}`;
  let liveLanFallback = "";

  const tryLanProbe = async (lanCandidate) => {
    const normLan = isNonLoopbackLanUrl(lanCandidate) ? normalizeNodeChatUrl(lanCandidate) : "";
    if (!normLan) return null;
    const lanRes = await probeEndpointHealthJson(normLan, cleanTok, 2200);
    if (!lanRes.ok) return null;
    const reportedLan = isNonLoopbackLanUrl(lanRes.data?.lanEndpointUrl)
      ? normalizeNodeChatUrl(lanRes.data.lanEndpointUrl)
      : normLan;
    knownLan = reportedLan || normLan;
    liveLanFallback = knownLan;
    const reportedPub = normalizeNodeChatUrl(lanRes.data?.publicEndpointUrl || "");
    if (
      reportedPub.startsWith("https://") &&
      (reportedPub !== curNorm || lanRes.data?.tunnelStatus === "live") &&
      (await probeEndpointHealth(reportedPub, 4500, cleanTok))
    ) {
      await persistRecoveredEndpoint(cleanTok, reportedPub, knownLan);
      return { ok: true, url: reportedPub, lanUrl: knownLan, changed: reportedPub !== curNorm };
    }
    return null;
  };

  if (knownLan) {
    const instantViaLan = await tryLanProbe(knownLan);
    if (instantViaLan) return instantViaLan;
  }

  const pollOnce = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    let raw = "";
    try {
      const res = await fetch(`${NTFY_BASE}/${topic}/json?poll=1&since=all`, {
        method: "GET",
        headers: { Accept: "application/x-ndjson" },
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      raw = await res.text();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }

    const now = Date.now();
    const valid = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const env = JSON.parse(trimmed);
        if (env?.event !== "message" || !env.message) continue;
        const payload = JSON.parse(String(env.message));
        const u = normalizeNodeChatUrl(payload?.url || "");
        const ts = Number(payload?.ts || 0);
        const sig = String(payload?.sig || "").trim().toLowerCase();
        if (!u.startsWith("https://") || !ts || !sig) continue;
        // Ignore stale beacons older than 24h
        if (Math.abs(now - ts) > 24 * 60 * 60 * 1000) continue;
        const expected = await hmacSha256Hex(cleanTok, `${u}|${ts}`);
        if (expected !== sig) continue;
        let verifiedLan = "";
        const rawLan = normalizeNodeChatUrl(payload?.lanUrl || "");
        const rawLanSig = String(payload?.lanSig || "").trim().toLowerCase();
        if (isNonLoopbackLanUrl(rawLan) && rawLanSig) {
          const expectedLan = await hmacSha256Hex(cleanTok, `${rawLan}|${ts}`);
          if (expectedLan === rawLanSig) verifiedLan = rawLan;
        }
        valid.push({ url: u, lanUrl: verifiedLan, ts });
      } catch {
        // ignore malformed lines
      }
    }
    if (!valid.length) return null;
    valid.sort((a, b) => b.ts - a.ts);

    const newestLan = valid.find((v) => v.lanUrl)?.lanUrl || "";
    if (newestLan && newestLan !== knownLan) {
      const viaBeaconLan = await tryLanProbe(newestLan);
      if (viaBeaconLan) return viaBeaconLan;
    }

    // Deduplicate newest-first, trying candidates different from dead URL first
    const seen = new Set();
    const freshDiff = [];
    const sameList = [];
    for (const item of valid) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      if (item.url !== curNorm) freshDiff.push(item);
      else sameList.push(item);
      if (seen.size >= 3) break;
    }
    const candidates = [...freshDiff, ...sameList];
    for (const item of candidates) {
      const cand = item.url;
      if (cand !== curNorm && Math.abs(now - item.ts) < 120000) {
        // Wait for global DNS via dual DoH BEFORE calling fetch(cand) so the OS/router
        // never receives NXDOMAIN and caches it for 5-15 minutes!
        await waitQuickTunnelDnsReady(cand, 20000);
      }
      let healthy = await probeEndpointHealth(cand, 5500, cleanTok);
      if (!healthy && cand !== curNorm && Math.abs(now - item.ts) < 120000) {
        await new Promise((r) => setTimeout(r, 1500));
        healthy = await probeEndpointHealth(cand, 5500, cleanTok);
      }
      if (healthy) {
        const bestLan = item.lanUrl || knownLan || "";
        await persistRecoveredEndpoint(cleanTok, cand, bestLan);
        return { ok: true, url: cand, lanUrl: bestLan || null, changed: cand !== curNorm };
      }
    }
    return null;
  };

  const first = await pollOnce();
  if (first) return first;
  if (liveLanFallback) {
    await persistRecoveredEndpoint(cleanTok, liveLanFallback, knownLan);
    return {
      ok: true,
      url: liveLanFallback,
      lanUrl: knownLan || liveLanFallback,
      changed: liveLanFallback !== curNorm,
    };
  }
  if (waitRetry) {
    const retryDelays = [2200, 3200, 4500];
    for (const delayMs of retryDelays) {
      await new Promise((r) => setTimeout(r, delayMs));
      if (knownLan) {
        const viaLanRetry = await tryLanProbe(knownLan);
        if (viaLanRetry) return viaLanRetry;
      }
      const next = await pollOnce();
      if (next) return next;
      if (liveLanFallback) {
        await persistRecoveredEndpoint(cleanTok, liveLanFallback, knownLan);
        return {
          ok: true,
          url: liveLanFallback,
          lanUrl: knownLan || liveLanFallback,
          changed: liveLanFallback !== curNorm,
        };
      }
    }
  }
  return { ok: false, url: null, lanUrl: knownLan || null, changed: false };
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveRelayChannel(token) {
  const keyRaw = await sha256Bytes(`ag-browser-dom-key:${token}`);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyRaw,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
  const cmdTopic = "agb-" + (await sha256Hex(`ag-browser-dom-cmd:${token}`)).slice(0, 24);
  const resTopic = "agb-" + (await sha256Hex(`ag-browser-dom-res:${token}`)).slice(0, 24);
  return { cryptoKey, cmdTopic, resTopic };
}

async function relayEncrypt(cryptoKey, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(obj));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, plain)
  );
  const blob = new Uint8Array(12 + cipher.length);
  blob.set(iv, 0);
  blob.set(cipher, 12);
  return bytesToBase64(blob);
}

async function relayDecrypt(cryptoKey, b64) {
  const blob = base64ToBytes(b64);
  if (blob.length < 28) throw new Error("Ciphertext too short");
  const iv = blob.subarray(0, 12);
  const cipher = blob.subarray(12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cryptoKey, cipher);
  return JSON.parse(new TextDecoder().decode(plain));
}

async function ntfyPublish(topic, body) {
  await fetch(`${NTFY_BASE}/${topic}`, {
    method: "POST",
    headers: { "Content-Type": "text/plain; charset=utf-8" },
    body,
  });
}

async function listSupportedTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    return tabs
      .filter((t) => t?.id && isSupportedUrl(t.url))
      .map((t) => ({
        tabId: t.id,
        windowId: t.windowId,
        active: Boolean(t.active),
        title: t.title || "",
        url: t.url || "",
        domEditProhibited: isDomEditProhibitedUrl(t.url),
      }));
  } catch {
    return [];
  }
}

async function getTargetTabId(explicitTabId = null) {
  if (explicitTabId) {
    try {
      const t = await chrome.tabs.get(Number(explicitTabId));
      if (!t || !isSupportedUrl(t.url)) {
        return { domEditProhibited: false, tabId: null };
      }
      return { domEditProhibited: isDomEditProhibitedUrl(t.url), tabId: t.id };
    } catch {
      return { domEditProhibited: false, tabId: null };
    }
  }
  // Prefer the currently active supported tab, otherwise fall back to the pinned tabId.
  try {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id && isSupportedUrl(active.url)) {
      relayState.tabId = active.id;
      return { domEditProhibited: isDomEditProhibitedUrl(active.url), tabId: active.id };
    }
  } catch {
    // fallback to pinned relayState.tabId
  }
  if (relayState.tabId) {
    try {
      const t = await chrome.tabs.get(relayState.tabId);
      if (t && isSupportedUrl(t.url)) {
        return { domEditProhibited: isDomEditProhibitedUrl(t.url), tabId: t.id };
      }
    } catch {
      relayState.tabId = null;
    }
  }
  return { domEditProhibited: false, tabId: null };
}

async function executeRelayCommand(cryptoKey, resTopic, cmd) {
  const reqId = cmd.id;
  let result;
  try {
    if (cmd.name === "list_tabs") {
      const tabs = await listSupportedTabs();
      result = { ok: true, pinnedTabId: relayState.tabId, tabs };
    } else {
      const explicitTabId = cmd.args?.tab_id ?? cmd.args?.tabId ?? null;
      const target = await getTargetTabId(explicitTabId);
      if (!target.tabId) {
        result = { ok: false, error: "No supported http(s) browser tab found." };
      } else if (DOM_EDIT_TOOLS.has(cmd.name) && target.domEditProhibited) {
        result = {
          ok: false,
          prohibited: true,
          error: `Blocked: page editing (${cmd.name}) is prohibited on this domain.`,
        };
      } else {
        result = await sendToTabWithInject(target.tabId, {
          type: "AG_EXEC_BROWSER_TOOL",
          name: cmd.name,
          args: cmd.args || {},
        });
        if (result && typeof result === "object" && !("tabId" in result)) {
          result.tabId = target.tabId;
        }
      }
    }
  } catch (err) {
    result = { ok: false, error: err?.message || String(err) };
  }
  const enc = await relayEncrypt(cryptoKey, result ?? { ok: false, error: "Empty tool result" });
  const total = Math.max(1, Math.ceil(enc.length / RELAY_CHUNK_SIZE));
  for (let i = 0; i < total; i++) {
    const slice = enc.slice(i * RELAY_CHUNK_SIZE, (i + 1) * RELAY_CHUNK_SIZE);
    await ntfyPublish(resTopic, `${reqId}:${i}:${total}:${slice}`);
  }
}

async function handleLiveBeaconPush(token, rawMessage) {
  const cleanTok = String(token || "").trim();
  if (!cleanTok || !rawMessage) return;
  try {
    const payload = JSON.parse(String(rawMessage));
    const u = normalizeNodeChatUrl(payload?.url || "");
    const ts = Number(payload?.ts || 0);
    const sig = String(payload?.sig || "").trim().toLowerCase();
    if (!u.startsWith("https://") || !ts || !sig) return;
    if (Math.abs(Date.now() - ts) > 24 * 60 * 60 * 1000) return;
    const expected = await hmacSha256Hex(cleanTok, `${u}|${ts}`);
    if (expected !== sig) return;
    let verifiedLan = "";
    const rawLan = normalizeNodeChatUrl(payload?.lanUrl || "");
    const rawLanSig = String(payload?.lanSig || "").trim().toLowerCase();
    if (isNonLoopbackLanUrl(rawLan) && rawLanSig) {
      const expectedLan = await hmacSha256Hex(cleanTok, `${rawLan}|${ts}`);
      if (expectedLan === rawLanSig) verifiedLan = rawLan;
    }
    let healthy = await probeEndpointHealth(u, 5500, cleanTok);
    if (!healthy) {
      await new Promise((r) => setTimeout(r, 1800));
      healthy = await probeEndpointHealth(u, 5500, cleanTok);
    }
    if (healthy) {
      await persistRecoveredEndpoint(cleanTok, u, verifiedLan);
    }
  } catch {
    // ignore malformed beacon push
  }
}

async function runRelayLoop(token) {
  if (relayState.running) return;
  relayState.running = true;
  const cleanTok = String(token || "").trim();
  const { cryptoKey, cmdTopic, resTopic } = await deriveRelayChannel(cleanTok);
  const beaconDigest = await sha256Hex(`atmosphere-tunnel-beacon-v1:${cleanTok}`);
  const beaconTopic = `atmsync-${beaconDigest.slice(0, 24)}`;
  const pendingChunks = new Map();

  while (relayState.running && relayState.token === token) {
    const ctrl = new AbortController();
    relayState.abort = ctrl;
    try {
      const resp = await fetch(`${NTFY_BASE}/${cmdTopic},${beaconTopic}/json`, {
        signal: ctrl.signal,
        cache: "no-store",
      });
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev;
          try {
            ev = JSON.parse(line);
          } catch {
            continue;
          }
          if (ev.event !== "message" || !ev.message) continue;
          if (ev.topic === beaconTopic) {
            handleLiveBeaconPush(cleanTok, ev.message);
            continue;
          }
          const m = ev.message;
          const c1 = m.indexOf(":");
          const c2 = c1 >= 0 ? m.indexOf(":", c1 + 1) : -1;
          const c3 = c2 >= 0 ? m.indexOf(":", c2 + 1) : -1;
          if (c1 < 0 || c2 < 0 || c3 < 0) continue;
          const reqId = m.slice(0, c1);
          const idx = parseInt(m.slice(c1 + 1, c2), 10);
          const total = parseInt(m.slice(c2 + 1, c3), 10);
          const chunk = m.slice(c3 + 1);
          if (!pendingChunks.has(reqId)) {
            pendingChunks.set(reqId, { total, parts: new Map() });
          }
          const entry = pendingChunks.get(reqId);
          entry.parts.set(idx, chunk);
          if (entry.parts.size >= entry.total) {
            pendingChunks.delete(reqId);
            let fullB64 = "";
            for (let i = 0; i < entry.total; i++) fullB64 += entry.parts.get(i) || "";
            relayDecrypt(cryptoKey, fullB64)
              .then((cmd) => executeRelayCommand(cryptoKey, resTopic, cmd))
              .catch((err) => console.warn("Browser DOM relay decrypt/exec error:", err));
          }
        }
      }
    } catch (err) {
      if (ctrl.signal.aborted) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  relayState.running = false;
}

function startRelay(token, tabId) {
  const cleaned = String(token || "").trim();
  if (tabId) relayState.tabId = tabId;
  if (!cleaned) return;
  if (relayState.token === cleaned && relayState.running) return;
  stopRelay();
  relayState.token = cleaned;
  if (tabId) relayState.tabId = tabId;
  runRelayLoop(cleaned).catch((err) => console.warn("Relay loop stopped:", err));
}

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  const tabId = activeInfo?.tabId;
  const windowId = activeInfo?.windowId;
  if (!tabId || windowId == null) return;
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return;
  }
  if (!tab || !isSupportedUrl(tab.url)) {
    return;
  }
  relayState.tabId = tabId;
});

if (chrome.windows?.onRemoved) {
  chrome.windows.onRemoved.addListener(async (windowId) => {
    await loadSlideoutWindowState();
    const winKey = String(windowId);
    if (winKey in slideoutWindows) {
      delete slideoutWindows[winKey];
      await saveSlideoutWindowState();
    }
  });
}

function stopRelay() {
  relayState.running = false;
  if (relayState.abort) {
    try {
      relayState.abort.abort();
    } catch {
      // ignore
    }
    relayState.abort = null;
  }
}

async function autoStartRelayFromStorage() {
  try {
    const data = await chrome.storage.sync.get("agConfig");
    const cfg = data?.agConfig;
    if (cfg?.adapter === "http" && cfg?.apiKey) {
      startRelay(cfg.apiKey, null);
      if (
        cfg.endpointUrl &&
        !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(String(cfg.endpointUrl))
      ) {
        probeEndpointHealth(cfg.endpointUrl, 4500, cfg.apiKey).then((alive) => {
          if (!alive) {
            discoverTunnelBeacon(cfg.apiKey, cfg.endpointUrl, false, cfg.lanEndpointUrl || "").catch(() => {});
          }
        });
      }
    }
  } catch {
    // ignore
  }
}

autoStartRelayFromStorage();

let lastOpenUpdateCheckAt = 0;

async function checkUpdateOnOpen(force = false) {
  const now = Date.now();
  if (!force && now - lastOpenUpdateCheckAt < 60000) {
    return { skipped: true };
  }
  lastOpenUpdateCheckAt = now;
  const info = await checkForUpdates();
  return info || { hasUpdate: false };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "AG_AUTO_UPDATE_ON_OPEN") {
    checkUpdateOnOpen(Boolean(msg.force))
      .then((res) => sendResponse(res || { hasUpdate: false }))
      .catch((err) => sendResponse({ hasUpdate: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === "AG_SLIDEOUT_STATE") {
    setSlideoutWindowState(
      Boolean(msg.open),
      sender?.tab?.id || null,
      sender?.tab?.windowId ?? null
    );
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "AG_RELAY_START") {
    startRelay(msg.token, sender?.tab?.id || null);
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "AG_RELAY_STOP") {
    stopRelay();
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "AG_OPEN_FULLPAGE") {
    const appUrl = chrome.runtime.getURL("app.html");
    chrome.tabs.query({ url: appUrl }, (tabs) => {
      if (tabs && tabs.length) {
        const existing = tabs[0];
        chrome.tabs.update(existing.id, { active: true });
        if (existing.windowId) chrome.windows.update(existing.windowId, { focused: true });
      } else {
        chrome.tabs.create({ url: appUrl });
      }
    });
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "AG_OPEN_TAB" && msg.url) {
    chrome.tabs.create({ url: msg.url });
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "AG_CHECK_UPDATES") {
    checkForUpdates().then((info) => sendResponse(info || { error: "Could not reach GitHub." }));
    return true;
  }

  if (msg?.type === "AG_WAIT_TUNNEL_DNS") {
    waitQuickTunnelDnsReady(msg.url || "", Number(msg.maxWaitMs) || 20000)
      .then((ready) => sendResponse({ ok: true, ready: Boolean(ready) }))
      .catch(() => sendResponse({ ok: true, ready: false }));
    return true;
  }

  if (msg?.type === "AG_DISCOVER_TUNNEL_BEACON") {
    discoverTunnelBeacon(
      msg.token,
      msg.currentEndpoint,
      Boolean(msg.waitRetry),
      msg.lanEndpoint || ""
    )
      .then((res) => sendResponse(res || { ok: false, url: null, lanUrl: null, changed: false }))
      .catch(() => sendResponse({ ok: false, url: null, lanUrl: null, changed: false }));
    return true;
  }

  if (msg?.type === "AG_DOWNLOAD_FILE") {
    (async () => {
      try {
        if (!chrome.downloads?.download) {
          sendResponse({ ok: false, error: "chrome.downloads unavailable" });
          return;
        }
        const rawName = String(msg.filename || "download").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "download";
        const downloadId = await chrome.downloads.download({
          url: msg.url,
          filename: rawName,
          conflictAction: "uniquify",
          saveAs: Boolean(msg.saveAs),
        });
        sendResponse({ ok: true, downloadId });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (msg?.type === "AG_PROXY_FETCH") {
    (async () => {
      try {
        let fetchBody = msg.body || undefined;
        if (msg.bodyBase64) {
          const bin = atob(msg.bodyBase64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          fetchBody = arr;
        }
        const response = await fetch(msg.url, {
          method: msg.method || "POST",
          headers: msg.headers || {},
          body: fetchBody,
          redirect: msg.redirect || "follow",
          cache: "no-store",
        });
        const contentType = response.headers.get("content-type") || "";
        const location = response.headers.get("location") || "";
        const finalUrl = response.url || "";
        if (msg.responseType === "dataUrl") {
          if (!response.ok) {
            const errText = await response.text().catch(() => "");
            sendResponse({
              ok: false,
              status: response.status,
              contentType,
              location,
              finalUrl,
              error: `HTTP ${response.status}: ${errText.slice(0, 240)}`,
            });
            return;
          }
          const buf = await response.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = "";
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
          }
          const mime = (contentType.split(";")[0] || "application/octet-stream").trim();
          sendResponse({
            ok: true,
            status: response.status,
            contentType,
            location,
            finalUrl,
            dataUrl: `data:${mime};base64,${btoa(binary)}`,
            error: null,
          });
          return;
        }
        const text = await response.text();
        sendResponse({
          ok: response.ok,
          status: response.status,
          contentType,
          location,
          finalUrl,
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

chrome.runtime.onConnect.addListener((port) => {
  if (port?.name !== "ag-sse-stream") return;
  let ctrl = null;
  let disconnected = false;
  const safePost = (msg) => {
    if (disconnected) return;
    try {
      port.postMessage(msg);
    } catch {
      disconnected = true;
    }
  };
  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
      ctrl = null;
    }
  });
  port.onMessage.addListener(async (msg) => {
    if (msg?.type === "abort") {
      if (ctrl) {
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
      }
      return;
    }
    if (msg?.type !== "start" || !msg.url) return;
    ctrl = new AbortController();
    try {
      let response = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          safePost({ type: "retry" });
          await new Promise((r) => setTimeout(r, 1500));
          if (disconnected || ctrl.signal.aborted) {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            throw abortErr;
          }
        }
        const res = await fetch(msg.url, {
          method: msg.method || "POST",
          headers: msg.headers || {},
          body: msg.body || undefined,
          signal: ctrl.signal,
        });
        if (!res.ok) {
          const transient = res.status === 502 || res.status === 503 || res.status === 504;
          if (transient && attempt === 0) continue;
          const errText = await res.text().catch(() => "");
          safePost({
            type: "error",
            status: res.status,
            error: `HTTP ${res.status}: ${errText.slice(0, 240)}`,
          });
          return;
        }
        response = res;
        break;
      }
      if (!response) return;
      const contentType = response.headers.get("content-type") || "";
      safePost({ type: "meta", status: response.status, contentType });
      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        while (!disconnected) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.length) {
            safePost({ type: "chunk", chunk: decoder.decode(value, { stream: true }) });
          }
        }
        const tail = decoder.decode();
        if (tail) safePost({ type: "chunk", chunk: tail });
      } else {
        const text = await response.text();
        if (text) safePost({ type: "chunk", chunk: text });
      }
      safePost({ type: "end" });
    } catch (err) {
      if (err?.name === "AbortError") {
        safePost({ type: "aborted" });
      } else {
        safePost({ type: "error", status: 0, error: err?.message || String(err) });
      }
    } finally {
      ctrl = null;
    }
  });
});
