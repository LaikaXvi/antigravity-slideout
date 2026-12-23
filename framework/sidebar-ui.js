/**
 * Atmosphere Sidebar UI Framework (Vanilla HTML/JS/CSS + Shadow DOM)
 * Mirrors the Atmosphere side-panel chat layout with bottom model selector,
 * collapsible tool steps, inline approval prompts, and full keyboard isolation.
 */
(function (global) {
  "use strict";

  const UPDATE_REPO = "LaikaXvi/antigravity-slideout";
  const FB_PROJECT_ID = "bm-01-bde63";
  const FB_API_KEY = "AIzaSyAH88jLmfYbD57DxpRr2y24NmsdHz8mZsI";
  const FB_AUTH_BASE = "https://identitytoolkit.googleapis.com/v1";
  const FB_TOKEN_URL = `https://securetoken.googleapis.com/v1/token?key=${FB_API_KEY}`;
  const FB_FS_BASE = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT_ID}/databases/(default)/documents`;
  const DEFAULT_BRIDGE_MODEL_LABEL = "Gemini Neon (medium)";
  const MODEL_PRESETS = [
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
    { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash" },
  ];

  function findNeonMediumId(models) {
    if (!Array.isArray(models) || !models.length) return null;
    const exact = models.find((m) => {
      const s = `${m.id || ""} ${m.label || ""}`.toLowerCase();
      return s.includes("neon") && s.includes("medium");
    });
    if (exact) return exact.id;
    const fallback = models.find((m) => `${m.id || ""} ${m.label || ""}`.toLowerCase().includes("neon"));
    return fallback ? fallback.id : null;
  }

  function toPastAction(label) {
    const s = String(label || "").trim().replace(/(?:\.\.\.|…)+$/, "").trim();
    if (!s) return "Completed action";
    return s
      .replace(/^Reading\b/i, "Read")
      .replace(/^Writing\b/i, "Wrote")
      .replace(/^Editing\b/i, "Edited")
      .replace(/^Running\b/i, "Ran")
      .replace(/^Searching\b/i, "Searched")
      .replace(/^Listing\b/i, "Listed")
      .replace(/^Checking\b/i, "Checked")
      .replace(/^Exploring\b/i, "Explored")
      .replace(/^Planning\b/i, "Planned")
      .replace(/^Re-planning\b/i, "Re-planned")
      .replace(/^Researching\b/i, "Researched")
      .replace(/^Fetching\b/i, "Fetched")
      .replace(/^Installing\b/i, "Installed")
      .replace(/^Inspecting\b/i, "Inspected")
      .replace(/^Querying\b/i, "Queried")
      .replace(/^Applying\b/i, "Applied")
      .replace(/^Undoing\b/i, "Undid")
      .replace(/^Creating\b/i, "Created")
      .replace(/^Updating\b/i, "Updated")
      .replace(/^Analyzing\b/i, "Analyzed")
      .replace(/^Verifying\b/i, "Verified")
      .replace(/^Clicking\b/i, "Clicked")
      .replace(/^Typing\b/i, "Typed")
      .replace(/^Scrolling\b/i, "Scrolled")
      .replace(/^Navigating\b/i, "Navigated")
      .replace(/^Operating\b/i, "Operated")
      .replace(/^Working on\b/i, "Completed");
  }

  function formatPlaintextStep(t) {
    const fallback = t?.name
      ? global.AtmosphereAdapters?.formatActionLabel?.(t.name, t.args || {}) || t.name
      : "Working";
    const raw = String(t?.label || fallback).trim();
    if (t?.status === "running") {
      return raw.endsWith("…") || raw.endsWith("...") ? raw : `${raw}…`;
    }
    return toPastAction(raw);
  }

  function summarizeWorkGroup(tools, phases = []) {
    const list = Array.isArray(tools) ? tools : [];
    const phaseList = Array.isArray(phases) ? phases : [];
    const running = [...list].reverse().find((t) => t.status === "running");
    if (running) {
      return { title: formatPlaintextStep(running), isRunning: true };
    }
    const runningPhase = [...phaseList].reverse().find((p) => p.status === "running");
    if (runningPhase) {
      const pLbl = String(runningPhase.label || "Working…").trim();
      return { title: pLbl.endsWith("…") || pLbl.endsWith("...") ? pLbl : `${pLbl}…`, isRunning: true };
    }
    if (!list.length && phaseList.length) {
      const lastP = phaseList[phaseList.length - 1];
      const cleaned = String(lastP.label || "Completed").trim().replace(/(?:\.\.\.|…)+$/, "").trim();
      if (lastP.status === "error") {
        return { title: `Failed: ${cleaned || "phase"}`, isRunning: false };
      }
      return { title: toPastAction(cleaned || "Completed"), isRunning: false };
    }
    if (list.length === 1) {
      const t0 = list[0];
      if (t0.status === "error" || t0.status === "denied") {
        const cleaned = String(
          t0.label || global.AtmosphereAdapters?.formatActionLabel?.(t0.name, t0.args || {}) || t0.name || "action"
        )
          .trim()
          .replace(/(?:\.\.\.|…)+$/, "")
          .trim();
        return { title: `Failed: ${cleaned || "action"}`, isRunning: false };
      }
      return { title: formatPlaintextStep(t0), isRunning: false };
    }
    let cmds = 0,
      reads = 0,
      edits = 0,
      searches = 0,
      webSearches = 0,
      webReads = 0,
      pageOps = 0,
      other = 0,
      failed = 0;
    for (const t of list) {
      if (t.status === "error" || t.status === "denied") {
        failed++;
        continue;
      }
      const n = String(t.name || "").toLowerCase();
      const lbl = String(t.label || n).toLowerCase();
      if (n === "web_search" || n === "search_web" || lbl.startsWith("searching the web")) {
        webSearches++;
      } else if (n === "fetch_url" || n === "read_url_content" || lbl.startsWith("reading web page")) {
        webReads++;
      } else if (
        [
          "read_page",
          "query_dom",
          "inspect_dom",
          "edit_dom",
          "undo_dom",
          "inject_css",
          "click_element",
          "type_text",
          "scroll_page",
          "navigate",
        ].includes(n)
      ) {
        pageOps++;
      } else if (n === "run_command" || n === "run_python" || n.includes("command") || n.includes("python")) {
        cmds++;
      } else if (
        n.includes("edit") ||
        n.includes("write") ||
        n.includes("replace") ||
        n === "create_file" ||
        n === "patch_file" ||
        n === "sed_file"
      ) {
        edits++;
      } else if (n.includes("read") || n.includes("view") || lbl.startsWith("reading ")) {
        reads++;
      } else if (n.includes("search") || n.includes("find") || n.includes("list") || n.includes("grep")) {
        searches++;
      } else {
        other++;
      }
    }
    const parts = [];
    if (webSearches) parts.push(webSearches === 1 ? "searched the web" : `searched the web (${webSearches}x)`);
    if (webReads) parts.push(`read ${webReads} web ${webReads === 1 ? "page" : "pages"}`);
    if (reads) parts.push(`read ${reads} ${reads === 1 ? "file" : "files"}`);
    if (edits) parts.push(`edited ${edits} ${edits === 1 ? "file" : "files"}`);
    if (cmds) parts.push(`ran ${cmds} ${cmds === 1 ? "command" : "commands"}`);
    if (searches) parts.push(`${searches} ${searches === 1 ? "search" : "searches"}`);
    if (pageOps) parts.push(`${pageOps} page ${pageOps === 1 ? "action" : "actions"}`);
    if (other) parts.push(`${other} ${other === 1 ? "action" : "actions"}`);
    if (failed) parts.push(`failed ${failed} ${failed === 1 ? "step" : "steps"}`);
    const joined = parts.length ? parts.join(", ") : `completed ${list.length} steps`;
    return {
      title: joined.charAt(0).toUpperCase() + joined.slice(1),
      isRunning: false,
    };
  }

  function replaceEmojiShortcodes(str) {
    const map = global.AG_EMOJI_MAP;
    if (!map) return String(str || "");
    return String(str || "").replace(/:([a-z0-9_+-]+):/gi, (match, code) => {
      const hit = map[code.toLowerCase()];
      return hit || match;
    });
  }

  function parseCssColor(str) {
    if (!str || typeof str !== "string") return null;
    const s = str.trim().toLowerCase();
    if (!s || s === "transparent" || s === "none") return null;
    const m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
    if (m) {
      let a = 1;
      if (m[4] !== undefined) {
        a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      }
      if (!Number.isFinite(a) || a <= 0.02) return null;
      return {
        r: Math.round(Number(m[1])),
        g: Math.round(Number(m[2])),
        b: Math.round(Number(m[3])),
        a: Math.min(1, Math.max(0, a)),
      };
    }
    const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
    if (hex) {
      const h = hex[1];
      const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
      return {
        r: parseInt(full.slice(0, 2), 16),
        g: parseInt(full.slice(2, 4), 16),
        b: parseInt(full.slice(4, 6), 16),
        a: 1,
      };
    }
    return null;
  }

  function rgbToHsl({ r, g, b }) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h /= 6;
    }
    return { h: h * 360, s, l };
  }

  function hslToRgb(h, s, l) {
    const hn = (((h % 360) + 360) % 360) / 360;
    if (s === 0) {
      const v = Math.round(l * 255);
      return { r: v, g: v, b: v, a: 1 };
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    return {
      r: Math.round(hue2rgb(hn + 1 / 3) * 255),
      g: Math.round(hue2rgb(hn) * 255),
      b: Math.round(hue2rgb(hn - 1 / 3) * 255),
      a: 1,
    };
  }

  function mixRgb(c1, c2, weight2) {
    const w = Math.min(1, Math.max(0, weight2));
    return {
      r: Math.round(c1.r * (1 - w) + c2.r * w),
      g: Math.round(c1.g * (1 - w) + c2.g * w),
      b: Math.round(c1.b * (1 - w) + c2.b * w),
      a: 1,
    };
  }

  function relLuminance({ r, g, b }) {
    const ch = [r, g, b].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }

  function rgbCss({ r, g, b }) {
    return `rgb(${r}, ${g}, ${b})`;
  }

  const THEME_PRESETS = [
    {
      id: "system",
      name: "Page Adaptive",
      sub: "Inherits page colors",
      swatch: "linear-gradient(135deg, #1a73e8 0%, #8ab4f8 50%, #0f1115 100%)",
      isSystem: true,
    },
    {
      id: "Atmosphere",
      name: "Atmosphere",
      sub: "Classic dark blue",
      swatch: "linear-gradient(135deg, #3b6fd8, #8ab4f8)",
      isLight: false,
      colors: { bg: "#0f1115", surface: "#161920", surface2: "#1f242e", border: "#252a35", text: "#e6e8ec", muted: "#8e96a4", accent: "#8ab4f8", accent2: "#c58af9", accentFg: "#0f1115", userBg: "#2855a8", userBg2: "#5a46b8", userFg: "#ffffff" },
    },
    {
      id: "ig-love",
      name: "Love",
      sub: "Instagram rose",
      swatch: "linear-gradient(135deg, #ff2e93, #ff6b6b)",
      isLight: false,
      colors: { bg: "#140b12", surface: "#1f121c", surface2: "#2c1a27", border: "#3d2336", text: "#fceef5", muted: "#b890a8", accent: "#ff4d9e", accent2: "#ff7a6b", accentFg: "#ffffff", userBg: "#e11d74", userBg2: "#ff5c77", userFg: "#ffffff" },
    },
    {
      id: "sunset",
      name: "Sunset",
      sub: "Warm coral glow",
      swatch: "linear-gradient(135deg, #ff512f, #dd2476)",
      isLight: false,
      colors: { bg: "#140e0c", surface: "#1f1613", surface2: "#2d1f1b", border: "#402c25", text: "#fbf0ea", muted: "#bda094", accent: "#ff7849", accent2: "#e83e8c", accentFg: "#ffffff", userBg: "#f9532c", userBg2: "#d62976", userFg: "#ffffff" },
    },
    {
      id: "ocean",
      name: "Ocean",
      sub: "Cyan to royal",
      swatch: "linear-gradient(135deg, #00c6ff, #0072ff)",
      isLight: false,
      colors: { bg: "#08121c", surface: "#0f1d2b", surface2: "#172b3e", border: "#223d56", text: "#eaf4fc", muted: "#8aa8c2", accent: "#2cc6ff", accent2: "#3b82f6", accentFg: "#061522", userBg: "#0284c7", userBg2: "#2563eb", userFg: "#ffffff" },
    },
    {
      id: "aurora",
      name: "Aurora",
      sub: "Emerald & violet",
      swatch: "linear-gradient(135deg, #10b981, #7c3aed)",
      isLight: false,
      colors: { bg: "#091311", surface: "#101e1c", surface2: "#182c29", border: "#24403c", text: "#e9f7f3", muted: "#88aba2", accent: "#34d399", accent2: "#a78bfa", accentFg: "#062018", userBg: "#059669", userBg2: "#6d28d9", userFg: "#ffffff" },
    },
    {
      id: "berry",
      name: "Berry",
      sub: "Deep IG gradient",
      swatch: "linear-gradient(135deg, #833ab4, #fd1d1d, #fcb045)",
      isLight: false,
      colors: { bg: "#110c18", surface: "#1a1324", surface2: "#261c34", border: "#37294a", text: "#f3ecfc", muted: "#a593bd", accent: "#c084fc", accent2: "#f43f5e", accentFg: "#14091f", userBg: "#7c3aed", userBg2: "#db2777", userFg: "#ffffff" },
    },
    {
      id: "solarized",
      name: "Solarized",
      sub: "Solarized Dark",
      swatch: "linear-gradient(135deg, #268bd2, #2aa198)",
      isLight: false,
      colors: { bg: "#002b36", surface: "#073642", surface2: "#0d4352", border: "#165261", text: "#93a1a1", muted: "#657b83", accent: "#268bd2", accent2: "#2aa198", accentFg: "#fdf6e3", userBg: "#268bd2", userBg2: "#2aa198", userFg: "#fdf6e3" },
    },
    {
      id: "monochrome",
      name: "Monochrome",
      sub: "Pure OLED contrast",
      swatch: "linear-gradient(135deg, #f5f5f5, #737373)",
      isLight: false,
      colors: { bg: "#000000", surface: "#111111", surface2: "#1c1c1c", border: "#2a2a2a", text: "#f5f5f5", muted: "#8e8e8e", accent: "#ffffff", accent2: "#a3a3a3", accentFg: "#000000", userBg: "#e5e5e5", userBg2: "#ffffff", userFg: "#000000" },
    },
    {
      id: "cotton-candy",
      name: "Cotton Candy",
      sub: "Soft pastel light",
      swatch: "linear-gradient(135deg, #ec4899, #60a5fa)",
      isLight: true,
      colors: { bg: "#faf7fc", surface: "#ffffff", surface2: "#f2ecf7", border: "#e2d8eb", text: "#1e1626", muted: "#6f637a", accent: "#db2777", accent2: "#3b82f6", accentFg: "#ffffff", userBg: "#ec4899", userBg2: "#6366f1", userFg: "#ffffff" },
    },
  ];

  const DEFAULT_THEME = {
    preset: "system",
    bubbleStyle: "minimal",
    shape: "rounded",
    backdrop: "clean",
    transparency: 24,
    density: "cozy",
  };

  const USER_COLOR_PALETTE = [
    "#60a5fa",
    "#f472b6",
    "#34d399",
    "#fbbf24",
    "#a78bfa",
    "#fb7185",
    "#2dd4bf",
    "#fb923c",
    "#818cf8",
    "#4ade80",
  ];

  function makeUserId() {
    return `cli_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 8)}`;
  }

  function tagForUserId(id) {
    const key = String(id || "client");
    let h = 0;
    for (let i = 0; i < key.length; i++) {
      h = (h * 31 + key.charCodeAt(i)) | 0;
    }
    return String(Math.abs(h) % 10000).padStart(4, "0");
  }

  function cleanBaseUsername(raw) {
    return String(raw || "").trim().replace(/#\d{4}$/, "").trim().slice(0, 27);
  }

  function formatTaggedUsername(raw, tag, fallbackId) {
    const base = cleanBaseUsername(raw);
    if (!base) return "";
    const code = /^\d{4}$/.test(String(tag || "")) ? String(tag) : tagForUserId(fallbackId);
    return `${base}#${code}`;
  }

  function colorForUserId(id, preferred) {
    if (preferred && /^#[0-9a-f]{3,8}$/i.test(String(preferred).trim())) {
      return String(preferred).trim();
    }
    const key = String(id || "user");
    let h = 0;
    for (let i = 0; i < key.length; i++) {
      h = (h * 31 + key.charCodeAt(i)) | 0;
    }
    return USER_COLOR_PALETTE[Math.abs(h) % USER_COLOR_PALETTE.length];
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function makeChatId() {
    return `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function deriveChatTitle(messages) {
    const firstUser = (messages || []).find((m) => m.role === "user" && (m.content || m.attachments?.length));
    if (!firstUser) return "New Conversation";
    const raw = firstUser.content || firstUser.attachments?.[0]?.name || "New Conversation";
    const clean = raw.replace(/\s+/g, " ").trim();
    return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean || "New Conversation";
  }

  function formatFileSize(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function attachKindLabel(mime, name) {
    const m = String(mime || "").toLowerCase();
    if (m.startsWith("image/")) return "IMG";
    if (m.startsWith("audio/")) return "AUD";
    if (m.startsWith("video/")) return "VID";
    if (m === "application/pdf" || /\.pdf$/i.test(name || "")) return "PDF";
    const ext = String(name || "").split(".").pop().toUpperCase().slice(0, 4);
    return ext && ext.length <= 4 ? ext : "FILE";
  }

  function isTextLikeFile(mime, name) {
    const m = String(mime || "").toLowerCase();
    if (m.startsWith("text/") || m.includes("json") || m.includes("xml") || m.includes("javascript") || m.includes("yaml")) {
      return true;
    }
    return /\.(txt|md|json|csv|py|js|ts|tsx|jsx|kt|java|c|cpp|h|go|rs|sh|bat|ps1|html|htm|css|xml|yaml|yml|toml|ini|cfg|log|sql|gradle|kts)$/i.test(
      name || ""
    );
  }

  function formatRelativeTime(ts) {
    if (!ts) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay}d ago`;
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  }

  function formatMessageAge(ts) {
    if (!ts) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 10) return "Just now";
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay}d ago`;
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  }

  function formatAbsoluteTime(ts) {
    if (!ts) return "";
    try {
      return new Date(ts).toLocaleString();
    } catch {
      return "";
    }
  }

  function formatElapsed(ms) {
    const safe = Math.max(0, Number(ms) || 0);
    const totalSec = Math.floor(safe / 1000);
    if (totalSec < 60) return `${totalSec}s`;
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}m ${sec}s`;
  }

  function formatStepElapsed(ms) {
    const safe = Math.max(0, Number(ms) || 0);
    if (safe < 100) return "<0.1s";
    if (safe < 10000) return `${(safe / 1000).toFixed(1)}s`;
    return formatElapsed(safe);
  }

  function highlightCode(rawCode, lang) {
    const escaped = escapeHtml(rawCode);
    const l = String(lang || "").toLowerCase();
    if (!l || l === "text" || l === "txt" || l === "output" || l === "code") {
      return escaped;
    }
    // Single-pass safe token highlighter (comments, strings, keywords, numbers)
    const tokenRe =
      /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|async|await|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|class|extends|import|export|from|default|true|false|null|undefined|def|elif|pass|with|as|yield|lambda|None|True|False|in|not|and|or|struct|impl|pub|fn|match|type|interface)\b|\b\d+(?:\.\d+)?\b)/g;
    return escaped.replace(tokenRe, (m) => {
      if (m.startsWith("//") || m.startsWith("#") || m.startsWith("/*")) {
        return `<span class="ag-tok-com">${m}</span>`;
      }
      if (m.startsWith('"') || m.startsWith("'") || m.startsWith("`")) {
        return `<span class="ag-tok-str">${m}</span>`;
      }
      if (/^\d/.test(m)) {
        return `<span class="ag-tok-num">${m}</span>`;
      }
      return `<span class="ag-tok-kw">${m}</span>`;
    });
  }

  function resolveImageCandidates(rawSrc, opts = {}) {
    const src = String(rawSrc || "").trim();
    if (!src) return [];
    if (/^(https?:\/\/|data:image\/|blob:)/i.test(src)) return [src];
    const base = String(opts.nodeBase || "").replace(/\/+$/, "");
    if (!base) return [];
    const tokQ = opts.nodeToken ? `?token=${encodeURIComponent(opts.nodeToken)}` : "";
    const tokAmp = opts.nodeToken ? `&token=${encodeURIComponent(opts.nodeToken)}` : "";
    const out = [];
    const push = (u) => {
      if (u && !out.includes(u)) out.push(u);
    };
    if (src.startsWith("/files/")) {
      push(`${base}${src}${src.includes("?") ? "" : tokQ}`);
      return out;
    }
    if (src.startsWith("/file?")) {
      push(`${base}${src}${src.includes("token=") ? "" : tokAmp}`);
      return out;
    }
    let clean = src.replace(/^file:\/\//i, "");
    try {
      clean = decodeURIComponent(clean);
    } catch {}
    if (/^\/[A-Za-z]:[\\/]/.test(clean)) clean = clean.slice(1);
    const norm = clean.replace(/\\/g, "/");
    const wsMatch = norm.match(/\/workspace\/(.+)$/i);
    if (wsMatch) {
      const rel = wsMatch[1].split("/").map(encodeURIComponent).join("/");
      push(`${base}/files/${rel}${tokQ}`);
    }
    if (/^(?:\/|[A-Za-z]:\/)/.test(norm)) {
      push(`${base}/file?path=${encodeURIComponent(clean)}${tokAmp}`);
    }
    const baseName = norm.split("/").pop();
    if (!/^(?:\/|[A-Za-z]:\/|https?:\/\/|data:|blob:)/i.test(norm) && norm.includes("/")) {
      const relSub = norm.replace(/^\.\//, "").split("/").map(encodeURIComponent).join("/");
      push(`${base}/files/${relSub}${tokQ}`);
    }
    if (baseName && /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|heic|heif|tiff?|mp3|wav|m4a|aac|ogg|opus|flac|weba|amr|aiff?|wma|midi?|mka|mp4|m4v|webm|mov|mkv|avi|3gp|ogv)$/i.test(baseName)) {
      push(`${base}/files/${encodeURIComponent(baseName)}${tokQ}`);
    }
    return out;
  }

  function isImagePath(str) {
    return /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|heic|heif|tiff?)(\?[^\s)]*)?$/i.test(String(str || "").trim());
  }

  function isAudioPath(str) {
    return /\.(mp3|wav|m4a|aac|ogg|opus|flac|weba|amr|aiff?|wma|midi?|mka)(\?[^\s)]*)?$/i.test(String(str || "").trim());
  }

  function isVideoPath(str) {
    return /\.(mp4|m4v|webm|mov|mkv|avi|3gp|ogv)(\?[^\s)]*)?$/i.test(String(str || "").trim());
  }

  function renderVideoPlayerTag(rawSrc, labelText, opts = {}) {
    const candidates = resolveImageCandidates(rawSrc, opts);
    if (!candidates.length) return "";
    const primary = candidates[0];
    const fallbacks = candidates.slice(1);
    const baseName = labelText || String(rawSrc || "").split(/[\\/]/).pop().split("?")[0] || "Video";
    const safeName = escapeHtml(baseName);
    const safePrimary = escapeHtml(primary);
    const fbAttr = fallbacks.length ? ` data-video-fallbacks="${escapeHtml(JSON.stringify(fallbacks))}"` : "";
    return (
      `<div class="ag-video-card" data-video-src="${safePrimary}"${fbAttr}>` +
      `<div class="ag-video-head"><span>${safeName}</span></div>` +
      `<video class="ag-video-el" controls playsinline preload="metadata"></video>` +
      `</div>`
    );
  }

  function buildWaveformBarsHtml(seedStr, count = 32) {
    let h = 2166136261;
    const s = String(seedStr || "audio");
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    let bars = "";
    for (let i = 0; i < count; i++) {
      h ^= h << 13;
      h ^= h >>> 17;
      h ^= h << 5;
      const pct = 24 + (Math.abs(h) % 74);
      bars += `<span class="ag-audio-bar" style="height:${pct}%"></span>`;
    }
    return bars;
  }

  function renderAudioPillTag(rawSrc, labelText, opts = {}) {
    const candidates = resolveImageCandidates(rawSrc, opts);
    if (!candidates.length) return "";
    const primary = candidates[0];
    const fallbacks = candidates.slice(1);
    const baseName = labelText || String(rawSrc || "").split(/[\\/]/).pop().split("?")[0] || "Audio";
    const safeName = escapeHtml(baseName);
    const safePrimary = escapeHtml(primary);
    const fbAttr = fallbacks.length ? ` data-audio-fallbacks="${escapeHtml(JSON.stringify(fallbacks))}"` : "";
    return (
      `<span class="ag-audio-pill" data-audio-src="${safePrimary}"${fbAttr}>` +
      `<button type="button" class="ag-audio-play" aria-label="Play audio" title="Play / Pause">` +
      `<svg class="ag-audio-icon-play" viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="6,4 20,12 6,20"></polygon></svg>` +
      `<svg class="ag-audio-icon-pause" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" style="display:none"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>` +
      `</button>` +
      `<span class="ag-audio-main">` +
      `<span class="ag-audio-meta"><span class="ag-audio-name">${safeName}</span><span class="ag-audio-time">0:00 / 0:00</span></span>` +
      `<span class="ag-audio-track" role="slider" aria-label="Seek audio" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">` +
      `<span class="ag-audio-bars">${buildWaveformBarsHtml(baseName)}</span>` +
      `<span class="ag-audio-bulb"></span>` +
      `</span>` +
      `</span>` +
      `</span>`
    );
  }

  function resolveImageSrc(rawSrc, opts = {}) {
    return resolveImageCandidates(rawSrc, opts)[0] || "";
  }

  function renderInlineImageTag(rawSrc, altText, opts = {}) {
    const candidates = resolveImageCandidates(rawSrc, opts);
    if (!candidates.length) return "";
    const primary = candidates[0];
    const fallbacks = candidates.slice(1);
    const safeAlt = escapeHtml(altText || "Image");
    const safePrimary = escapeHtml(primary);
    const isInlineData = /^(data:image\/|blob:)/i.test(primary);
    const base = String(opts.nodeBase || "").replace(/\/+$/, "");
    const needsProxy = !isInlineData && (primary.startsWith("http://") || (base && primary.startsWith(base)));
    const fbAttr = fallbacks.length ? ` data-img-fallbacks="${escapeHtml(JSON.stringify(fallbacks))}"` : "";
    if (isInlineData) {
      return (
        `<figure class="ag-md-img-wrap">` +
        `<img class="ag-md-img" src="${safePrimary}" data-img-href="${safePrimary}" alt="${safeAlt}" loading="lazy" />` +
        `</figure>`
      );
    }
    if (needsProxy) {
      return (
        `<figure class="ag-md-img-wrap">` +
        `<img class="ag-md-img ag-img-loading" data-proxy-src="${safePrimary}" data-img-href="${safePrimary}"${fbAttr} alt="${safeAlt}" loading="lazy" />` +
        `</figure>`
      );
    }
    return (
      `<figure class="ag-md-img-wrap">` +
      `<img class="ag-md-img" src="${safePrimary}" data-img-href="${safePrimary}" data-proxy-fallback="${safePrimary}"${fbAttr} alt="${safeAlt}" loading="lazy" />` +
      `</figure>`
    );
  }

  const FILE_TYPE_MAP = {
    py:   { glyph: "PY",  color: "#4da3ff" },
    js:   { glyph: "JS",  color: "#f7df1e" },
    mjs:  { glyph: "JS",  color: "#f7df1e" },
    cjs:  { glyph: "JS",  color: "#f7df1e" },
    ts:   { glyph: "TS",  color: "#3b9eff" },
    tsx:  { glyph: "TSX", color: "#38bdf8" },
    jsx:  { glyph: "JSX", color: "#61dafb" },
    kt:   { glyph: "KT",  color: "#b48eff" },
    kts:  { glyph: "KT",  color: "#b48eff" },
    java: { glyph: "JV",  color: "#f59e0b" },
    html: { glyph: "<>",  color: "#fb7185" },
    htm:  { glyph: "<>",  color: "#fb7185" },
    css:  { glyph: "#",   color: "#38bdf8" },
    scss: { glyph: "#",   color: "#f472b6" },
    json: { glyph: "{}",  color: "#fbbf24" },
    md:   { glyph: "MD",  color: "#60a5fa" },
    sh:   { glyph: "SH",  color: "#4ade80" },
    bash: { glyph: "SH",  color: "#4ade80" },
    ps1:  { glyph: "PS",  color: "#60a5fa" },
    xml:  { glyph: "</>", color: "#fb923c" },
    yml:  { glyph: "YML", color: "#e879f9" },
    yaml: { glyph: "YML", color: "#e879f9" },
    toml: { glyph: "TML", color: "#c084fc" },
    c:    { glyph: "C",   color: "#60a5fa" },
    cpp:  { glyph: "C++", color: "#60a5fa" },
    h:    { glyph: "H",   color: "#a78bfa" },
    go:   { glyph: "GO",  color: "#22d3ee" },
    rs:   { glyph: "RS",  color: "#fb923c" },
    sql:  { glyph: "SQL", color: "#34d399" },
    png:  { glyph: "IMG", color: "#f472b6" },
    jpg:  { glyph: "IMG", color: "#f472b6" },
    jpeg: { glyph: "IMG", color: "#f472b6" },
    webp: { glyph: "IMG", color: "#f472b6" },
    svg:  { glyph: "SVG", color: "#fbbf24" },
    txt:  { glyph: "TXT", color: "#94a3b8" },
    log:  { glyph: "LOG", color: "#94a3b8" },
    mp3:  { glyph: "AUD", color: "#38bdf8" },
    wav:  { glyph: "AUD", color: "#38bdf8" },
    m4a:  { glyph: "AUD", color: "#38bdf8" },
    aac:  { glyph: "AUD", color: "#38bdf8" },
    ogg:  { glyph: "AUD", color: "#38bdf8" },
    opus: { glyph: "AUD", color: "#38bdf8" },
    flac: { glyph: "AUD", color: "#38bdf8" },
    weba: { glyph: "AUD", color: "#38bdf8" },
  };

  function fileTypeMeta(name) {
    const base = String(name || "").split(/[\\/]/).pop() || "";
    const ext = base.includes(".") ? base.split(".").pop().toLowerCase() : "";
    return FILE_TYPE_MAP[ext] || { glyph: "FILE", color: "#93c5fd" };
  }

  function looksLikeFile(str) {
    const s = String(str || "").trim();
    if (!s || s.length > 140 || /\s/.test(s) || /^https?:\/\//i.test(s)) return false;
    const base = s.split(/[\\/]/).pop() || "";
    if (!base.includes(".")) return false;
    const ext = base.split(".").pop().toLowerCase();
    return Boolean(FILE_TYPE_MAP[ext]);
  }

  function renderFilePill(pathOrName, labelOverride) {
    const base = labelOverride || String(pathOrName || "").split(/[\\/]/).pop() || pathOrName;
    const meta = fileTypeMeta(base);
    return `<span class="ag-ft-pill" style="--ft-color:${meta.color}" data-open-file="${escapeHtml(pathOrName)}"><span class="ag-ft-glyph">${escapeHtml(meta.glyph)}</span><span>${escapeHtml(base)}</span></span>`;
  }

  function pickArgKey(obj, keys) {
    if (!obj || typeof obj !== "object") return "";
    for (const k of keys) {
      if (typeof obj[k] === "string" && obj[k].length) return obj[k];
    }
    const entries = Object.entries(obj);
    for (const k of keys) {
      const kl = k.toLowerCase();
      const hit = entries.find(([ek, ev]) => ek.toLowerCase() === kl && typeof ev === "string" && ev.length);
      if (hit) return hit[1];
    }
    return "";
  }

  function computeClientDiff(oldText, newText) {
    const o = oldText ? String(oldText).replace(/\r\n/g, "\n").split("\n") : [];
    const n = newText ? String(newText).replace(/\r\n/g, "\n").split("\n") : [];
    let pre = 0;
    while (pre < o.length && pre < n.length && o[pre] === n[pre]) pre++;
    let suf = 0;
    while (suf < o.length - pre && suf < n.length - pre && o[o.length - 1 - suf] === n[n.length - 1 - suf]) suf++;
    const rem = o.slice(pre, o.length - suf);
    const add = n.slice(pre, n.length - suf);
    const lines = [];
    if (pre > 0) lines.push("  " + o[pre - 1]);
    rem.forEach((l) => lines.push("- " + l));
    add.forEach((l) => lines.push("+ " + l));
    if (suf > 0) lines.push("  " + o[o.length - suf]);
    return { added: add.length, removed: rem.length, diff: lines.join("\n") };
  }

  function renderDiffBar(added, removed) {
    const a = Math.max(0, Number(added) || 0);
    const r = Math.max(0, Number(removed) || 0);
    const total = a + r;
    if (!total) return "";
    const pips = 5;
    let addPips = Math.round((a / total) * pips);
    let delPips = Math.round((r / total) * pips);
    if (a > 0 && addPips === 0) addPips = 1;
    if (r > 0 && delPips === 0) delPips = 1;
    while (addPips + delPips > pips) {
      if (addPips >= delPips && addPips > 1) addPips--;
      else if (delPips > 1) delPips--;
      else break;
    }
    const neutral = Math.max(0, pips - addPips - delPips);
    let html = `<span class="ag-diff-bar">`;
    for (let i = 0; i < addPips; i++) html += `<span class="ag-diff-pip add"></span>`;
    for (let i = 0; i < delPips; i++) html += `<span class="ag-diff-pip del"></span>`;
    for (let i = 0; i < neutral; i++) html += `<span class="ag-diff-pip"></span>`;
    return html + `</span>`;
  }

  function normalizeToolEdit(t) {
    if (!t || t.status === "error" || t.status === "denied" || t.status === "running") return null;
    const n = String(t.name || "").toLowerCase();
    const args = t.args || {};
    const rawPath = t.filePath || pickArgKey(args, ["AbsolutePath", "Path", "TargetFile", "path", "file_path", "filePath", "target_file", "file"]);
    const relPath = t.relPath || rawPath.split(/[\\/]/).pop() || "";
    const isEditTool = t.isEdit || ["write_file", "write_to_file", "create_file", "edit_file", "replace_file_content", "multi_replace_file_content", "sed_file", "patch_file"].includes(n);
    if (!isEditTool || !rawPath) return null;

    let added = typeof t.added === "number" ? t.added : 0;
    let removed = typeof t.removed === "number" ? t.removed : 0;
    let diff = typeof t.diff === "string" ? t.diff : "";

    if (added === 0 && removed === 0) {
      if (n === "write_file" || n === "write_to_file" || n === "create_file") {
        const content = pickArgKey(args, ["Content", "CodeContent", "content", "code_content", "file_text", "text"]);
        if (content) {
          const d = computeClientDiff("", content);
          added = d.added; removed = d.removed; diff = diff || d.diff;
        }
      } else if (n === "multi_replace_file_content") {
        const chunks = args.ReplacementChunks || args.replacement_chunks || args.chunks || args.edits;
        if (Array.isArray(chunks)) {
          const diffs = [];
          for (const c of chunks) {
            const o = pickArgKey(c, ["TargetContent", "Target", "old_str", "old_string", "target"]);
            const nw = pickArgKey(c, ["ReplacementContent", "Replacement", "new_str", "new_string", "replacement"]);
            const d = computeClientDiff(o, nw);
            added += d.added; removed += d.removed;
            if (d.diff) diffs.push(d.diff);
          }
          if (diffs.length) diff = diff || diffs.join("\n@@\n");
        }
      } else {
        const o = pickArgKey(args, ["Target", "TargetContent", "old_str", "old_string", "old_text", "target", "search"]);
        const nw = pickArgKey(args, ["Replacement", "ReplacementContent", "new_str", "new_string", "new_text", "replacement", "replace"]);
        if (o || nw) {
          const d = computeClientDiff(o, nw);
          added = d.added; removed = d.removed; diff = diff || d.diff;
        }
      }
    }

    const outStr = typeof t.output === "string" ? t.output : (typeof t.result === "string" ? t.result : "");
    if (added === 0 && removed === 0 && outStr) {
      const pm = outStr.match(/\(\+(\d+)\/-(\d+)\s*lines?\)/i);
      if (pm) {
        added = Number(pm[1]) || 0;
        removed = Number(pm[2]) || 0;
      } else {
        const id = outStr.match(/(\d+)\s+insertions?\(\+\).*?(\d+)\s+deletions?\(-\)/i);
        if (id) {
          added = Number(id[1]) || 0;
          removed = Number(id[2]) || 0;
        } else {
          let a = 0, r = 0;
          for (const ln of outStr.split("\n")) {
            if (ln.startsWith("+") && !ln.startsWith("+++")) a++;
            else if (ln.startsWith("-") && !ln.startsWith("---")) r++;
          }
          if (a || r) { added = a; removed = r; diff = diff || outStr; }
        }
      }
    }
    return { filePath: rawPath, relPath, added, removed, diff };
  }

  function collectEditedFiles(tools) {
    const map = new Map();
    for (const t of tools || []) {
      const ed = normalizeToolEdit(t);
      if (!ed) continue;
      const prev = map.get(ed.filePath);
      if (prev) {
        prev.added += ed.added;
        prev.removed += ed.removed;
        if (ed.diff) prev.diff = prev.diff ? prev.diff + "\n@@\n" + ed.diff : ed.diff;
      } else {
        map.set(ed.filePath, { ...ed });
      }
    }
    return Array.from(map.values());
  }

  function formatInline(line, opts = {}) {
    // Protect inline code spans first so markdown inside backticks isn't transformed
    const codeSpans = [];
    let out = escapeHtml(line).replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeSpans.length;
      if (isAudioPath(code) && opts.nodeBase) {
        const audioHtml = renderAudioPillTag(code, "", opts);
        codeSpans.push(audioHtml || renderFilePill(code));
      } else if (isVideoPath(code) && opts.nodeBase) {
        const videoHtml = renderVideoPlayerTag(code, "", opts);
        codeSpans.push(videoHtml || renderFilePill(code));
      } else if (isImagePath(code) && opts.nodeBase) {
        const imgHtml = renderInlineImageTag(code, code, opts);
        codeSpans.push(imgHtml || renderFilePill(code));
      } else if (looksLikeFile(code)) {
        codeSpans.push(renderFilePill(code));
      } else {
        codeSpans.push(`<code>${code}</code>`);
      }
      return `\u0000CODE${idx}\u0000`;
    });

    // Protect rendered HTML img/link tags from bare-URL auto-linking
    const htmlSpans = [];
    const stashHtml = (html) => {
      const idx = htmlSpans.length;
      htmlSpans.push(html);
      return `\u0000HTML${idx}\u0000`;
    };

    // 1. Markdown images: ![alt](src)
    out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt, rawUrl) => {
      const unesc = rawUrl.replace(/&amp;/g, "&");
      const imgHtml = renderInlineImageTag(unesc, alt || "Image", opts);
      if (!imgHtml) return match;
      return stashHtml(imgHtml);
    });

    // 2. Markdown links: [label](url) — render filetype pills, audio/video players, & inline previews for images
    out = out.replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, (match, label, rawUrl) => {
      const unesc = rawUrl.replace(/&amp;/g, "&");
      if (isAudioPath(unesc)) {
        const audioHtml = renderAudioPillTag(unesc, label, opts);
        if (audioHtml) return stashHtml(audioHtml);
      }
      if (isVideoPath(unesc)) {
        const videoHtml = renderVideoPlayerTag(unesc, label, opts);
        if (videoHtml) return stashHtml(videoHtml);
      }
      if (!/^(?:https?:\/\/|file:\/\/)/i.test(unesc)) return match;
      const isImg = isImagePath(unesc);
      if (isImg) {
        const imgHtml = renderInlineImageTag(unesc, label, opts);
        if (imgHtml) {
          const linkHtml = /^file:\/\//i.test(unesc)
            ? renderFilePill(decodeURIComponent(unesc.replace(/^file:\/\/\/?/i, "")).replace(/#L\d+(?:-L?\d+)?$/, ""), label)
            : `<a href="${rawUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`;
          return stashHtml(`${linkHtml}${imgHtml}`);
        }
      }
      if (/^file:\/\//i.test(unesc)) {
        const cleanFp = decodeURIComponent(unesc.replace(/^file:\/\/\/?/i, "")).replace(/#L\d+(?:-L?\d+)?$/, "");
        return stashHtml(renderFilePill(cleanFp, label));
      }
      if (/^https?:\/\//i.test(unesc)) {
        return stashHtml(`<a href="${rawUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`);
      }
      return match;
    });

    // 3. Bare audio URLs / workspace audio paths
    out = out.replace(
      /(^|[\s(])((?:https?:\/\/|file:\/\/\/|\/workspace\/|[A-Za-z0-9_.\-/]*\/)?[A-Za-z0-9_.\-]+\.(?:mp3|wav|m4a|aac|ogg|opus|flac|weba|amr|aiff?|wma|midi?|mka)(?:\?[^\s<)]*)?)/gi,
      (match, lead, url) => {
        const audioHtml = renderAudioPillTag(url.replace(/&amp;/g, "&"), "", opts);
        return audioHtml ? lead + stashHtml(audioHtml) : match;
      }
    );

    // 3b. Bare video URLs / workspace video paths
    out = out.replace(
      /(^|[\s(])((?:https?:\/\/|file:\/\/\/|\/workspace\/|[A-Za-z0-9_.\-/]*\/)?[A-Za-z0-9_.\-]+\.(?:mp4|m4v|webm|mov|mkv|avi|3gp|ogv)(?:\?[^\s<)]*)?)/gi,
      (match, lead, url) => {
        const videoHtml = renderVideoPlayerTag(url.replace(/&amp;/g, "&"), "", opts);
        return videoHtml ? lead + stashHtml(videoHtml) : match;
      }
    );

    // 4. Bare image URLs (https://.../*.png|jpg|jpeg|gif|webp|avif|svg)
    out = out.replace(
      /(^|[\s(])(https?:\/\/[^\s<)]+\.(?:png|jpe?g|gif|webp|avif|svg|bmp)(?:\?[^\s<)]*)?)/gi,
      (_, lead, url) => {
        const imgHtml = renderInlineImageTag(url.replace(/&amp;/g, "&"), "Image", opts);
        return imgHtml ? lead + stashHtml(imgHtml) : lead + url;
      }
    );

    // 4. Bare non-image URLs
    out = out.replace(
      /(^|[\s(])(https?:\/\/[^\s<)]+)/g,
      '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>'
    );
    out = out.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    out = replaceEmojiShortcodes(out);

    out = out.replace(/\u0000HTML(\d+)\u0000/g, (_, i) => htmlSpans[Number(i)] || "");
    out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)] || "");
    return out;
  }

  function splitTableRow(line) {
    return line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  }

  function isTableSep(line) {
    return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(line.trim());
  }

  function renderMarkdown(text, opts = {}) {
    const fmt = (s) => formatInline(s, opts);
    const src = String(text || "").replace(/\r\n/g, "\n");
    const parts = src.split(/(```[\s\S]*?```)/g);
    let html = "";

    for (const part of parts) {
      if (part.startsWith("```") && part.endsWith("```")) {
        const inner = part.slice(3, -3);
        const nl = inner.indexOf("\n");
        const lang = nl === -1 ? "" : inner.slice(0, nl).trim();
        const code = nl === -1 ? inner : inner.slice(nl + 1);
        html +=
          `<div class="ag-code-wrap">` +
          `<div class="ag-code-bar"><span>${escapeHtml(lang || "code")}</span>` +
          `<button type="button" class="ag-copy-btn">Copy</button></div>` +
          `<pre><code>${highlightCode(code, lang)}</code></pre></div>`;
        continue;
      }

      const lines = part.split("\n");
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) {
          i++;
          continue;
        }

        // Horizontal rule
        if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
          html += "<hr>";
          i++;
          continue;
        }

        // Headings (# .. ####)
        const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (hMatch) {
          const level = hMatch[1].length;
          html += `<h${level}>${fmt(hMatch[2])}</h${level}>`;
          i++;
          continue;
        }

        // GFM Table
        if (trimmed.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
          const headers = splitTableRow(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
            rows.push(splitTableRow(lines[i]));
            i++;
          }
          const thead = `<thead><tr>${headers.map((h) => `<th>${fmt(h)}</th>`).join("")}</tr></thead>`;
          const tbody = `<tbody>${rows
            .map((r) => `<tr>${headers.map((_, ci) => `<td>${fmt(r[ci] || "")}</td>`).join("")}</tr>`)
            .join("")}</tbody>`;
          html += `<div class="ag-table-wrap"><table>${thead}${tbody}</table></div>`;
          continue;
        }

        // Blockquotes & GitHub Alerts ([!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION])
        if (trimmed.startsWith(">")) {
          const quoteLines = [];
          while (i < lines.length && lines[i].trim().startsWith(">")) {
            quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
            i++;
          }
          const alertMatch = quoteLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
          if (alertMatch) {
            const kind = alertMatch[1].toLowerCase();
            const body = quoteLines.slice(1).map(formatInline).join("<br>");
            html += `<div class="ag-alert ag-alert-${kind}"><div class="ag-alert-title">${escapeHtml(
              alertMatch[1]
            )}</div><div>${body}</div></div>`;
          } else {
            html += `<blockquote>${quoteLines.map(formatInline).join("<br>")}</blockquote>`;
          }
          continue;
        }

        // Unordered / task list
        if (/^\s*[-*+]\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
            const itemText = lines[i].replace(/^\s*[-*+]\s+/, "");
            const taskMatch = itemText.match(/^\[( |x|X)\]\s+([\s\S]+)$/);
            if (taskMatch) {
              const checked = taskMatch[1].toLowerCase() === "x";
              items.push(
                `<li class="ag-task"><span class="ag-task-box${checked ? " ag-checked" : ""}">${
                  checked ? "✓" : ""
                }</span><span>${fmt(taskMatch[2])}</span></li>`
              );
            } else {
              items.push(`<li>${fmt(itemText)}</li>`);
            }
            i++;
          }
          html += `<ul>${items.join("")}</ul>`;
          continue;
        }

        // Ordered list
        if (/^\s*\d+\.\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
            items.push(`<li>${fmt(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
            i++;
          }
          html += `<ol>${items.join("")}</ol>`;
          continue;
        }

        // Paragraph
        const paraLines = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          !/^(#{1,4}\s+|[-*+]\s+|\d+\.\s+|>|---+|\*\*\*+|___+)/.test(lines[i].trim()) &&
          !(lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))
        ) {
          paraLines.push(lines[i]);
          i++;
        }
        html += `<p>${paraLines.map(fmt).join("<br>")}</p>`;
      }
    }
    return html || "<p></p>";
  }

  /**
   * Manually performs Backspace / Delete if an aggressive host-page capture listener
   * called preventDefault() on a keyboard event targeting our input/textarea.
   */
  function applyManualDeleteIfPrevented(e) {
    const el = e.target;
    if (!el || (el.tagName !== "TEXTAREA" && el.tagName !== "INPUT")) return;
    if (!e.defaultPrevented) return;
    if (e.key !== "Backspace" && e.key !== "Delete") return;

    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    let nextVal = el.value;
    let nextPos = start;

    if (start !== end) {
      nextVal = el.value.slice(0, start) + el.value.slice(end);
      nextPos = start;
    } else if (e.key === "Backspace" && start > 0) {
      nextVal = el.value.slice(0, start - 1) + el.value.slice(start);
      nextPos = start - 1;
    } else if (e.key === "Delete" && start < el.value.length) {
      nextVal = el.value.slice(0, start) + el.value.slice(start + 1);
      nextPos = start;
    } else {
      return;
    }

    el.value = nextVal;
    el.setSelectionRange(nextPos, nextPos);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  class SlideOutSidebar {
    constructor(options = {}) {
      this.options = options;
      this.storage = options.storage || createLocalStorageBridge();
      this.adapters = options.adapters || global.AtmosphereAdapters;
      this.cssText = options.cssText || "";
      this.cssUrl = options.cssUrl || "";
      this.fontUrl = options.fontUrl || "";
      this.fullPage = Boolean(options.fullPage);
      this.messages = [];
      this.conversationId = null;
      this.conversations = [];
      this.customTitles = {};
      this.activeChatId = null;
      this.drawerOpen = false;
      this.settingsOpen = false;
      this.settingsCat = null;
      const localDefaults = global.__AG_LOCAL_DEFAULTS || {};
      this.availableModels = [...MODEL_PRESETS];
      this.config = {
        adapter: "gemini",
        endpointUrl: "http://127.0.0.1:8766/chat",
        apiKey: localDefaults.apiKey || "",
        model: localDefaults.model || "gemini-2.5-flash",
        width: 440,
        enableBrowserTools: true,
        enableLocalTools: false,
        enableCodeExecution: false,
        autoApproveTools: false,
        closeOnOutsideClick: true,
        mediaVolume: 100,
        mediaMuted: false,
        toolServerUrl: "http://127.0.0.1:8765",
        toolServerToken: "",
        theme: { ...DEFAULT_THEME },
      };
      const initialUid = makeUserId();
      this.anonProfile = {
        id: initialUid,
        tag: tagForUserId(initialUid),
        name: "",
        color: colorForUserId(initialUid),
        avatar: "",
        groupMode: true,
        mentionOnly: false,
      };
      this.userProfile = { ...this.anonProfile };
      this.accountProfiles = {};
      this._firestoreUnavailable = false;
      this.nodeUsers = [];
      this.authSession = { sessionToken: "", refreshToken: "", expiresAt: 0, account: null };
      this.includeContext = false;
      this._oneShotSelectionContext = null;
      this.pendingAttachments = [];
      this._imageCache = new Map();
      this._imageInflight = new Map();
      this._mediaBlobCache = new Map();
      this._mediaBlobInflight = new Map();
      this._audioOnlyPaths = new Set();
      this._filesReqSeq = 0;
      this.filesLoadError = "";
      this.volOpen = false;
      this.filesOpen = false;
      this.workspaceFiles = [];
      this.filesFilter = "all";
      this.filesView = "grid";
      this.filesDir = "";
      this.filesQuery = "";
      this.filesIncludeHidden = false;
      this.selectedWorkspaceFile = null;
      this._fileClipboard = null;
      this._ctxMenuEl = null;
      this._fileModalEl = null;
      this.playlists = [];
      this.activePlaylistId = null;
      this.playlistCreateOpen = false;
      this.playlistPickerTrackPath = null;
      this._player = {
        audio: new Audio(),
        track: null,
        queue: [],
        index: -1,
        playing: false,
        loading: false,
        loopMode: "off",
        shuffle: false,
        scrubbing: false,
        loadSeq: 0,
        errorMsg: "",
      };
      this._tunnelRecoverPromise = null;
      this._lastTunnelRecoverFailAt = 0;
      this.abortController = null;
      this.pendingConfirm = null;
      this.isOpen = false;
      this.hostEl = null;
      this.shadow = null;
      this.rootEl = null;
    }

    async mount(parent = document.documentElement) {
      if (this.hostEl) return;
      if (this.fontUrl && !document.getElementById("ag-slideout-font-face")) {
        const fontStyle = document.createElement("style");
        fontStyle.id = "ag-slideout-font-face";
        fontStyle.textContent = `@font-face { font-family: "AGFiraCode"; src: url("${this.fontUrl}") format("woff2"); font-weight: 300 700; font-style: normal; font-display: swap; }`;
        (document.head || document.documentElement).appendChild(fontStyle);
      }

      const saved = await this.storage.get([
        "agConfig",
        "agUserProfile",
        "agAnonProfile",
        "agAccountProfiles",
        "agAuthSession",
        "agMessages",
        "agModels",
        "agConversationId",
        "agConversations",
        "agCustomTitles",
        "agActiveChatId",
        "agComposerDraft",
        "agPlaylists",
      ]);
      if (Array.isArray(saved.agPlaylists)) {
        this.playlists = saved.agPlaylists.filter((p) => p && p.id && p.name && Array.isArray(p.tracks));
      }
      if (saved.agConfig) {
        const merged = { ...this.config, ...saved.agConfig };
        if (!merged.apiKey && this.config.apiKey) merged.apiKey = this.config.apiKey;
        this.config = merged;
        if (this.config.adapter === "atmosphere-tab") {
          this.config.adapter = "gemini";
        }
      }
      if (saved.agAnonProfile && typeof saved.agAnonProfile === "object") {
        const anonId = /^cli_[a-z0-9]+$/i.test(String(saved.agAnonProfile.id || ""))
          ? String(saved.agAnonProfile.id)
          : this.anonProfile.id;
        this.anonProfile = {
          ...this.anonProfile,
          id: anonId,
          tag: /^\d{4}$/.test(String(saved.agAnonProfile.tag || ""))
            ? String(saved.agAnonProfile.tag)
            : tagForUserId(anonId),
          name: "",
          color: colorForUserId(anonId, saved.agAnonProfile.color),
          avatar: typeof saved.agAnonProfile.avatar === "string" ? saved.agAnonProfile.avatar : "",
          groupMode: true,
          mentionOnly: Boolean(saved.agAnonProfile.mentionOnly),
        };
      } else {
        this.storage.set({ agAnonProfile: this.anonProfile }).catch(() => {});
      }
      if (saved.agAccountProfiles && typeof saved.agAccountProfiles === "object") {
        this.accountProfiles = this._sanitizeAccountProfilesMap(saved.agAccountProfiles);
      }
      if (saved.agAuthSession && typeof saved.agAuthSession === "object") {
        this.authSession = {
          sessionToken: saved.agAuthSession.sessionToken || "",
          refreshToken: saved.agAuthSession.refreshToken || "",
          expiresAt: Number(saved.agAuthSession.expiresAt || 0),
          account: saved.agAuthSession.account || null,
        };
      }
      const signedInAcc = this.authSession?.sessionToken && this.authSession?.account?.id
        ? this.authSession.account
        : null;
      if (signedInAcc) {
        const uid = signedInAcc.id;
        const vault = this.accountProfiles[uid] || {};
        const tag = /^\d{4}$/.test(String(signedInAcc.tag || vault.tag || ""))
          ? String(signedInAcc.tag || vault.tag)
          : this._allocateUniqueTagForUid(uid);
        const cleanName = cleanBaseUsername(signedInAcc.username || vault.name || "");
        const nonCollidingName =
          cleanName && !this._isUsernameTakenByOtherAccount(cleanName, uid)
            ? cleanName
            : this._deriveUniqueFallbackUsername(signedInAcc.email || "", uid, tag);
        this.userProfile = {
          id: uid,
          tag,
          name: nonCollidingName,
          color: colorForUserId(uid, signedInAcc.color || vault.color || ""),
          avatar: typeof (signedInAcc.avatar ?? vault.avatar) === "string" ? (signedInAcc.avatar || vault.avatar || "") : "",
          groupMode: true,
          mentionOnly: Boolean(
            typeof signedInAcc.settings?.mentionOnly === "boolean"
              ? signedInAcc.settings.mentionOnly
              : vault.mentionOnly
          ),
        };
        this.authSession.account = {
          ...signedInAcc,
          tag,
          username: nonCollidingName,
          displayName: `${nonCollidingName}#${tag}`,
        };
      } else {
        // Signed out: strictly use isolated anonymous client identity (never leak a previous account's username or UID)
        this.userProfile = { ...this.anonProfile, name: "" };
        this.storage.set({ agUserProfile: this.userProfile }).catch(() => {});
      }
      if (Array.isArray(saved.agModels) && saved.agModels.length) {
        this.availableModels = saved.agModels;
      }
      if (Array.isArray(saved.agConversations)) {
        this.conversations = saved.agConversations;
      }
      if (saved.agCustomTitles && typeof saved.agCustomTitles === "object") {
        this.customTitles = { ...saved.agCustomTitles };
      }
      if (typeof saved.agActiveChatId === "string" && saved.agActiveChatId) {
        this.activeChatId = saved.agActiveChatId;
      }
      if (Array.isArray(saved.agMessages)) {
        this.messages = saved.agMessages;
      }
      if (typeof saved.agConversationId === "string" && saved.agConversationId) {
        this.conversationId = saved.agConversationId;
      }
      // Migrate legacy single-chat storage into the conversations list
      if (!this.conversations.length && this.messages.length) {
        this._saveCurrentChatToHistory();
        await this._persistChatState();
      } else if (this.activeChatId && !this.messages.length) {
        const active = this.conversations.find((c) => c.id === this.activeChatId);
        if (active && Array.isArray(active.messages) && active.messages.length) {
          this.messages = active.messages.map((m) => ({ ...m }));
          this.conversationId = active.conversationId || null;
        }
      }

      this.hostEl = document.createElement("div");
      this.hostEl.id = "atmosphere-slideout-host";
      this.hostEl.setAttribute("data-darkreader-ignore", "true");
      this.shadow = this.hostEl.attachShadow({ mode: "closed" });

      if (this.cssUrl) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = this.cssUrl;
        link.addEventListener("load", () => this._scrollToBottom());
        this.shadow.appendChild(link);
      } else if (this.cssText) {
        const style = document.createElement("style");
        style.textContent = this.cssText;
        this.shadow.appendChild(style);
      }

      const wrapper = document.createElement("aside");
      wrapper.className = this.fullPage ? "ag-root ag-fullpage ag-open" : "ag-root";
      wrapper.style.setProperty("--ag-width", `${this.config.width}px`);
      wrapper.innerHTML = this._template();
      this.shadow.appendChild(wrapper);
      this.rootEl = wrapper;

      this._bindElements();
      this._lastSavedDraft = typeof saved.agComposerDraft === "string" ? saved.agComposerDraft : "";
      if (this._lastSavedDraft) {
        this._setComposerDraftLocal(this._lastSavedDraft);
      }
      this._bindEvents();
      this._syncSettingsUI();
      this._renderAuthUI();

      parent.appendChild(this.hostEl);
      this._renderMessages();
      this._renderChatList();
      this._startLiveClock();

      if (
        (this.config.adapter === "gemini" && this.config.apiKey) ||
        (this.config.adapter === "http" && this.config.endpointUrl)
      ) {
        this._refreshModels().catch(() => {});
      }
      if (this.authSession?.sessionToken) {
        this._verifyAuthSession().catch(() => {});
      }
    }

    _template() {
      const version =
        typeof chrome !== "undefined" && chrome.runtime?.getManifest
          ? chrome.runtime.getManifest().version
          : "dev";

      return `
        <div class="ag-resize-handle" title="Drag to resize"></div>
        <header class="ag-header">
          <div class="ag-brand">
            <button type="button" class="ag-logo-btn" id="agMenuBtn" title="Conversations" aria-label="Toggle conversations menu" aria-expanded="false">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="5 17 12 5 19 17"></polyline>
                <circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none"></circle>
              </svg>
            </button>
            <div class="ag-brand-col">
              <span class="ag-title ag-title-editable" id="agConvTitle" title="Click to rename conversation">New Conversation</span>
              <span class="ag-world-status" id="agWorldStatus">Ready</span>
            </div>
          </div>
          <div class="ag-header-actions">
            <div class="ag-vol-wrap" id="agVolWrap">
              <button type="button" class="ag-icon-btn" id="agVolBtn" title="Media output level (scroll to adjust)" aria-label="Media output level" aria-expanded="false" aria-haspopup="true">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                  <path class="ag-vol-wave-1" d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                  <path class="ag-vol-wave-2" d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
                </svg>
              </button>
              <span class="ag-vol-wheel-hud" id="agVolWheelHud" aria-hidden="true">100%</span>
              <div class="ag-vol-popover" id="agVolPopover" role="dialog" aria-label="Audio output level">
                <span class="ag-vol-popover-val" id="agHeaderVolVal">100%</span>
                <div class="ag-vol-vtrack-wrap">
                  <input
                    type="range"
                    class="ag-media-slider ag-vol-vslider"
                    id="agHeaderVolSlider"
                    min="0"
                    max="100"
                    step="1"
                    value="100"
                    aria-label="Audio output level"
                  />
                </div>
                <button type="button" class="ag-media-mute-btn ag-vol-popover-mute" id="agHeaderMuteBtn" title="Mute / Unmute" aria-label="Mute or unmute">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                    <path class="ag-vol-wave-1" d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                    <path class="ag-vol-wave-2" d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
                  </svg>
                </button>
              </div>
            </div>
            <button type="button" class="ag-world-pill" id="agWorldPill" title="Settings &amp; Connected World">
              <span class="ag-world-dot" id="agWorldDot"></span>
              <span class="ag-world-pill-label" id="agWorldPillLabel">Offline</span>
            </button>
          </div>
        </header>

        <div class="ag-auth-gate" id="agAuthGate" role="dialog" aria-modal="true" aria-label="Sign in to Atmosphere">
          <div class="ag-auth-gate-card">
            <button type="button" class="ag-icon-btn ag-auth-gate-close" id="agGateCloseBtn" title="Close sidebar" aria-label="Close">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
            <div class="ag-auth-gate-brand">
              <div class="ag-auth-gate-logo" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="5 17 12 5 19 17"></polyline>
                  <circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none"></circle>
                </svg>
              </div>
              <div>
                <div class="ag-auth-gate-title">Atmosphere</div>
                <div class="ag-auth-gate-sub">Sign in or create an account to continue</div>
              </div>
            </div>
            <div class="ag-auth-mode-tabs">
              <button type="button" class="ag-btn ag-btn-primary" id="agGateModeLoginBtn">Sign In</button>
              <button type="button" class="ag-btn" id="agGateModeRegisterBtn">Create Account</button>
            </div>
            <div class="ag-field">
              <label for="agGateUserInput">Email</label>
              <input id="agGateUserInput" type="email" maxlength="120" placeholder="you@example.com" autocomplete="email" />
            </div>
            <div class="ag-field">
              <label for="agGatePassInput">Password</label>
              <input id="agGatePassInput" type="password" placeholder="At least 6 characters" autocomplete="current-password" />
            </div>
            <div class="ag-field" id="agGateUsernameField" hidden>
              <label for="agGateUsernameInput">Username (static — cannot be changed later)</label>
              <input id="agGateUsernameInput" type="text" maxlength="27" placeholder="Choose a permanent username" autocomplete="username" />
            </div>
            <div class="ag-share-row">
              <button type="button" class="ag-btn ag-btn-primary" id="agGateLoginBtn">Sign In</button>
              <button type="button" class="ag-btn ag-btn-primary" id="agGateRegisterBtn" hidden>Create Account</button>
            </div>
            <div class="ag-auth-status" id="agGateStatus"></div>
            <div class="ag-share-qr-hint" style="text-align:left">
              Your static username, 4-digit tag, avatar, accent color, and settings sync across devices.
            </div>
          </div>
        </div>

        <div class="ag-drawer-layer" id="agDrawerLayer" aria-hidden="true">
          <div class="ag-drawer-backdrop" id="agDrawerBackdrop"></div>
          <nav class="ag-drawer" id="agDrawer" aria-label="Conversations">
            <div class="ag-drawer-top">
              <button type="button" class="ag-drawer-new-btn" id="agDrawerNewBtn">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="12" y1="5" x2="12" y2="19"></line>
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                </svg>
                <span>New chat</span>
              </button>
            </div>
            <div class="ag-drawer-section-label">Conversations</div>
            <div class="ag-chat-list" id="agChatList"></div>
          </nav>
          <div class="ag-col-resizer ag-col-resizer-rail" id="agRailResizer" title="Drag to resize Conversations column"></div>
        </div>

        <div class="ag-settings-layer" id="agSettingsLayer" aria-hidden="true">
          <div class="ag-settings-backdrop" id="agSettingsBackdrop"></div>
          <div class="ag-col-resizer ag-col-resizer-settings" id="agSettingsResizer" title="Drag to resize Settings column"></div>
          <section class="ag-settings-drawer" id="agSettingsPanel" aria-label="Settings">
            <div class="ag-settings-head">
              <button type="button" class="ag-icon-btn" id="agSettingsBackBtn" title="Back to categories" aria-label="Back" hidden>
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="15 18 9 12 15 6"></polyline>
                </svg>
              </button>
              <span class="ag-settings-head-title" id="agSettingsHeadTitle">Settings</span>
              <button type="button" class="ag-icon-btn" id="agSettingsCloseBtn" title="Close settings" aria-label="Close settings">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>

            <div class="ag-settings-body">
              <div class="ag-settings-home" id="agSettingsHome">
                <button type="button" class="ag-settings-row" data-settings-cat="profile" data-settings-title="Profile &amp; Group Chat">
                  <span class="ag-settings-row-icon">👥</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Profile &amp; Group Chat</span>
                    <span class="ag-settings-row-sub" id="agSubProfile">Username, color &amp; node users</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
                <button type="button" class="ag-settings-row" data-settings-cat="node" data-settings-title="Node &amp; Pairing">
                  <span class="ag-settings-row-icon">📡</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Node &amp; Pairing</span>
                    <span class="ag-settings-row-sub" id="agSubNode">Quick Pair, QR &amp; Share Node</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
                <button type="button" class="ag-settings-row" data-settings-cat="backend" data-settings-title="Backend &amp; API">
                  <span class="ag-settings-row-icon">🔌</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Backend &amp; API</span>
                    <span class="ag-settings-row-sub" id="agSubBackend">Endpoint, model &amp; API key</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
                <button type="button" class="ag-settings-row" data-settings-cat="theme" data-settings-title="Appearance &amp; Theme">
                  <span class="ag-settings-row-icon">🎨</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Appearance &amp; Theme</span>
                    <span class="ag-settings-row-sub" id="agSubTheme">System · minimal · clean</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
                <button type="button" class="ag-settings-row" data-settings-cat="media" data-settings-title="Media">
                  <span class="ag-settings-row-icon">🔊</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Media</span>
                    <span class="ag-settings-row-sub" id="agSubMedia">Output level · 100%</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
                <button type="button" class="ag-settings-row" data-settings-cat="tools" data-settings-title="Tools &amp; Permissions">
                  <span class="ag-settings-row-icon">🛠️</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Tools &amp; Permissions</span>
                    <span class="ag-settings-row-sub" id="agSubTools">Browser, local server &amp; approvals</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
                <button type="button" class="ag-settings-row" id="agSettingsFilesRow">
                  <span class="ag-settings-row-icon">📁</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Workspace Files &amp; Media</span>
                    <span class="ag-settings-row-sub">Browse files, images &amp; music player</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
                <button type="button" class="ag-settings-row" data-settings-cat="about" data-settings-title="Updates &amp; About">
                  <span class="ag-settings-row-icon">📦</span>
                  <span class="ag-settings-row-main">
                    <span class="ag-settings-row-title">Updates &amp; About</span>
                    <span class="ag-settings-row-sub" id="agSubAbout">v${escapeHtml(version)}</span>
                  </span>
                  <span class="ag-settings-row-chev">&#8250;</span>
                </button>
              </div>

              <div class="ag-settings-cat" data-cat-pane="profile" hidden>
                <div class="ag-auth-box">
                  <div class="ag-auth-head">
                    <span>Account &amp; Sync</span>
                    <span class="ag-role-pill" id="agAuthRoleBadge" hidden>MEMBER</span>
                  </div>
                  <div id="agAuthSignedOut">
                    <div class="ag-auth-mode-tabs">
                      <button type="button" class="ag-btn ag-btn-primary" id="agAuthModeLoginBtn">Sign In</button>
                      <button type="button" class="ag-btn" id="agAuthModeRegisterBtn">Create Account</button>
                    </div>
                    <div class="ag-field">
                      <label for="agAuthUserInput">Email</label>
                      <input id="agAuthUserInput" type="email" maxlength="120" placeholder="you@example.com" autocomplete="email" />
                    </div>
                    <div class="ag-field" style="margin-top:6px">
                      <label for="agAuthPassInput">Password</label>
                      <input id="agAuthPassInput" type="password" placeholder="At least 6 characters" autocomplete="current-password" />
                    </div>
                    <div class="ag-field" id="agAuthUsernameField" style="margin-top:6px" hidden>
                      <label for="agAuthUsernameInput">Username (static — cannot be changed later)</label>
                      <input id="agAuthUsernameInput" type="text" maxlength="27" placeholder="Choose a permanent username" autocomplete="username" />
                    </div>
                    <div class="ag-share-row" style="margin-top:8px">
                      <button type="button" class="ag-btn ag-btn-primary" id="agAuthLoginBtn">Sign In</button>
                      <button type="button" class="ag-btn ag-btn-primary" id="agAuthRegisterBtn" hidden>Create Account</button>
                    </div>
                    <div class="ag-share-qr-hint" style="text-align:left;margin-top:6px">
                      Sign in with Firebase to sync your static username, #XXXX tag, avatar, accent color &amp; theme across devices.
                    </div>
                  </div>
                  <div id="agAuthSignedIn" hidden>
                    <div class="ag-share-qr-hint" id="agAuthSignedInLine" style="text-align:left;color:var(--ag-text);font-weight:600">Signed in</div>
                    <div class="ag-share-qr-hint" id="agAuthPermsLine" style="text-align:left;margin-top:2px">Permissions: chat</div>
                    <div class="ag-share-row" style="margin-top:8px">
                      <button type="button" class="ag-btn ag-btn-primary" id="agAuthSyncBtn">Sync Settings</button>
                      <button type="button" class="ag-btn" id="agAuthLogoutBtn">Sign Out</button>
                    </div>
                  </div>
                  <div class="ag-auth-status" id="agAuthStatus"></div>
                </div>
                <div class="ag-auth-box" id="agAuthRolesBox" hidden>
                  <div class="ag-auth-head">
                    <span>Account Roles (Developer)</span>
                    <button type="button" class="ag-btn" id="agRefreshAccountsBtn" style="padding:2px 8px;font-size:11px">Refresh</button>
                  </div>
                  <div class="ag-user-roster" id="agAccountRolesList"></div>
                </div>
                <div class="ag-field">
                  <label>Username (static)</label>
                  <div class="ag-static-username-box">
                    <div class="ag-static-username-val" id="agProfileStaticName">Client#0000</div>
                    <div class="ag-share-qr-hint" id="agProfileIdMeta" style="text-align:left">Placeholder tag until you create an account</div>
                    <div id="agClaimUsernameWrap" style="margin-top:8px" hidden>
                      <div class="ag-share-row">
                        <input id="agClaimUsernameInput" type="text" maxlength="27" placeholder="Set permanent unique username" style="flex:1;min-width:0" />
                        <button type="button" class="ag-btn ag-btn-primary" id="agClaimUsernameBtn">Lock Username</button>
                      </div>
                      <div class="ag-share-qr-hint" style="text-align:left;margin-top:4px">
                        One-time claim: locks this unique username permanently to this email account.
                      </div>
                    </div>
                  </div>
                </div>
                <div class="ag-field">
                  <label>Profile Picture</label>
                  <div class="ag-profile-pic-row">
                    <div id="agProfileAvatarPreview"></div>
                    <div class="ag-profile-pic-actions">
                      <div class="ag-share-row">
                        <button type="button" class="ag-btn" id="agAvatarPickBtn">Choose Photo</button>
                        <button type="button" class="ag-btn" id="agAvatarRemoveBtn" hidden>Remove</button>
                        <input id="agAvatarFileInput" type="file" accept="image/*" hidden />
                      </div>
                      <div class="ag-share-qr-hint" style="text-align:left">Displayed with your accent color ring in group chats.</div>
                    </div>
                  </div>
                </div>
                <div class="ag-field">
                  <label for="agProfileColorHexInput">Profile Accent Color (avatar ring &amp; typing indicator)</label>
                  <div class="ag-user-swatches" id="agUserColorSwatches"></div>
                  <input id="agProfileColorHexInput" type="text" maxlength="7" placeholder="#8AB4F8" style="margin-top:6px" />
                </div>
                <div class="ag-toggles">
                  <label class="ag-check">
                    <input type="checkbox" id="agMentionOnlyCheck" />
                    <span>Require <code>@agy</code> or <code>@ai</code> to summon AI in group chats</span>
                  </label>
                </div>
                <div class="ag-share-row">
                  <button type="button" class="ag-btn ag-btn-primary" id="agSaveProfileBtn">Save Profile</button>
                  <button type="button" class="ag-btn" id="agRefreshUsersBtn">Refresh Users</button>
                </div>
                <div class="ag-field">
                  <label>Users on Connected Node</label>
                  <div class="ag-user-roster" id="agUserRosterList">
                    <div class="ag-share-qr-hint">Connect to an Android Node to manage users.</div>
                  </div>
                </div>
              </div>

              <div class="ag-settings-cat" data-cat-pane="node" hidden>
                <div class="ag-quick-pair" id="agQuickPairBox">
                  <div class="ag-field">
                    <label for="agQuickPairInput">Quick Pair (6-char code, short link, atmpair://, or QR)</label>
                    <div class="ag-quick-pair-row">
                      <input id="agQuickPairInput" type="text" placeholder="6-char code (k7m4p9), spoo.me/…, or atmpair://" />
                      <button type="button" class="ag-btn ag-btn-primary" id="agQuickPairBtn">Pair</button>
                    </div>
                    <div class="ag-quick-pair-row">
                      <button type="button" class="ag-btn" id="agUploadQrBtn" title="Upload a downloaded Node QR image">Upload QR</button>
                      <button type="button" class="ag-btn" id="agScanQrBtn" title="Scan Node QR code with webcam">Scan Webcam</button>
                      <input id="agQrFileInput" type="file" accept="image/*" hidden />
                    </div>
                  </div>
                  <video id="agQrVideo" class="ag-qr-video" autoplay playsinline muted hidden></video>
                </div>
                <div class="ag-share-node" id="agShareNodeBox" hidden>
                  <div class="ag-field">
                    <label>Share Active World (to Android / Sidebar)</label>
                    <div class="ag-share-row">
                      <button type="button" class="ag-btn ag-btn-primary" id="agShareShortBtn">6-Char Code</button>
                      <button type="button" class="ag-btn" id="agShareCodeBtn">Copy atmpair://</button>
                      <button type="button" class="ag-btn" id="agShareUrlBtn">Copy /pair#</button>
                      <button type="button" class="ag-btn" id="agShareQrBtn">Show QR</button>
                    </div>
                  </div>
                  <div class="ag-short-box" id="agShareShortBox" hidden>
                    <span class="ag-short-code" id="agShareShortCode" title="Click to copy 6-char code"></span>
                    <span class="ag-short-url" id="agShareShortUrl" title="Click to copy short link"></span>
                    <span class="ag-share-qr-hint">Click code or link to copy · valid 15 min</span>
                  </div>
                  <div class="ag-share-qr-wrap" id="agShareQrWrap" hidden>
                    <canvas id="agShareQrCanvas" class="ag-share-qr"></canvas>
                    <button type="button" class="ag-btn" id="agShareQrDownloadBtn">Download QR PNG</button>
                    <span class="ag-share-qr-hint">Scan with another Android Node or upload in another Slide-Out</span>
                  </div>
                </div>
              </div>

              <div class="ag-settings-cat" data-cat-pane="backend" hidden>
                <div class="ag-field">
                  <label for="agAdapterSelect">Backend</label>
                  <select id="agAdapterSelect">
                    <option value="http">Atmosphere World / Custom HTTP</option>
                    <option value="gemini">Google Gemini API</option>
                    <option value="demo">Demo</option>
                  </select>
                </div>
                <div class="ag-field" id="agEndpointField">
                  <label for="agEndpointInput">Bridge / Endpoint URL</label>
                  <input id="agEndpointInput" type="url" placeholder="http://127.0.0.1:8766/chat" />
                </div>
                <div class="ag-field" id="agModelField">
                  <label for="agModelInput">Custom Model ID</label>
                  <input id="agModelInput" type="text" placeholder="gemini-2.5-flash" />
                </div>
                <div class="ag-field" id="agApiKeyField">
                  <label for="agApiKeyInput">API Key</label>
                  <input id="agApiKeyInput" type="password" placeholder="Paste your Gemini API key" />
                </div>
              </div>

              <div class="ag-settings-cat" data-cat-pane="theme" hidden>
                <div class="ag-field">
                  <label>Color Theme</label>
                  <div class="ag-theme-grid" id="agThemeGrid"></div>
                </div>
                <div class="ag-field">
                  <label>Bubble Style</label>
                  <div class="ag-seg-row" data-theme-group="bubbleStyle">
                    <button type="button" class="ag-seg-btn" data-theme-val="gradient">Gradient</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="solid">Solid</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="minimal">Minimal</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="glass">Glass</button>
                  </div>
                </div>
                <div class="ag-field">
                  <label>Bubble Shape</label>
                  <div class="ag-seg-row" data-theme-group="shape">
                    <button type="button" class="ag-seg-btn" data-theme-val="pill">Pill</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="rounded">Rounded</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="sharp">Sharp</button>
                  </div>
                </div>
                <div class="ag-field">
                  <label>Chat Backdrop</label>
                  <div class="ag-seg-row" data-theme-group="backdrop">
                    <button type="button" class="ag-seg-btn" data-theme-val="clean">Clean</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="ambient">Ambient</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="oled">OLED</button>
                  </div>
                </div>
                <div class="ag-field">
                  <div class="ag-slider-head">
                    <label for="agTransparencySlider">Sidebar Transparency</label>
                    <span class="ag-slider-val" id="agTransparencyVal">24%</span>
                  </div>
                  <input
                    type="range"
                    id="agTransparencySlider"
                    class="ag-range"
                    min="0"
                    max="100"
                    step="1"
                    value="24"
                  />
                </div>
                <div class="ag-field">
                  <label>Message Density</label>
                  <div class="ag-seg-row" data-theme-group="density">
                    <button type="button" class="ag-seg-btn" data-theme-val="cozy">Cozy</button>
                    <button type="button" class="ag-seg-btn" data-theme-val="compact">Compact</button>
                  </div>
                </div>
                <div class="ag-toggles">
                  <label class="ag-check">
                    <input type="checkbox" id="agCloseOnOutsideClickCheck" />
                    <span>Close sidebar when clicking page content</span>
                  </label>
                </div>
              </div>

              <div class="ag-settings-cat" data-cat-pane="media" hidden>
                <div class="ag-media-card">
                  <div class="ag-media-vol-head">
                    <span class="ag-media-vol-title">
                      <button type="button" class="ag-media-mute-btn" id="agMediaMuteBtn" title="Mute / Unmute" aria-label="Toggle mute">
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                          <path class="ag-vol-wave-1" d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                          <path class="ag-vol-wave-2" d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
                        </svg>
                      </button>
                      <span>Media Output Level</span>
                    </span>
                    <span class="ag-media-vol-val" id="agMediaVolumeVal">100%</span>
                  </div>
                  <div class="ag-media-slider-wrap">
                    <input
                      type="range"
                      class="ag-media-slider"
                      id="agMediaVolumeSlider"
                      min="0"
                      max="100"
                      step="1"
                      value="100"
                      aria-label="Slide-out media output level"
                    />
                  </div>
                  <div class="ag-media-presets" id="agMediaPresets">
                    <button type="button" class="ag-media-preset" data-media-vol="0">Mute</button>
                    <button type="button" class="ag-media-preset" data-media-vol="25">25%</button>
                    <button type="button" class="ag-media-preset" data-media-vol="50">50%</button>
                    <button type="button" class="ag-media-preset" data-media-vol="75">75%</button>
                    <button type="button" class="ag-media-preset" data-media-vol="100">100%</button>
                  </div>
                  <div class="ag-media-test-row">
                    <span class="ag-media-hint">Controls audio &amp; video playback volume across the slide-out.</span>
                    <button type="button" class="ag-btn" id="agMediaTestBtn">Test</button>
                  </div>
                </div>
                <div class="ag-media-card">
                  <div class="ag-media-vol-head">
                    <span class="ag-media-vol-title">Workspace Media &amp; Files</span>
                    <button type="button" class="ag-btn ag-btn-primary" id="agMediaOpenBrowserBtn">Browse</button>
                  </div>
                  <div class="ag-media-hint">
                    Explore workspace folders, preview generated images, play audio &amp; video clips, or attach files directly to chat.
                  </div>
                </div>
              </div>

              <div class="ag-settings-cat" data-cat-pane="tools" hidden>
                <div class="ag-toggles" id="agToolsSection">
                  <label class="ag-check">
                    <input type="checkbox" id="agBrowserToolsCheck" />
                    <span>Browser tools (read, DOM inspect/edit, CSS, click, type)</span>
                  </label>
                  <label class="ag-check">
                    <input type="checkbox" id="agLocalToolsCheck" />
                    <span>Local file editing &amp; code execution (companion server)</span>
                  </label>
                  <label class="ag-check">
                    <input type="checkbox" id="agCodeExecCheck" />
                    <span>Gemini cloud Python execution (when function tools off)</span>
                  </label>
                  <label class="ag-check">
                    <input type="checkbox" id="agAutoApproveCheck" />
                    <span>Auto-approve tool actions without confirmation</span>
                  </label>
                </div>
                <div class="ag-field" id="agToolServerUrlField">
                  <label for="agToolServerUrlInput">Local Tool Server URL</label>
                  <input id="agToolServerUrlInput" type="url" placeholder="http://127.0.0.1:8765" />
                </div>
                <div class="ag-field" id="agToolServerTokenField">
                  <label for="agToolServerTokenInput">Local Tool Server Token</label>
                  <input id="agToolServerTokenInput" type="password" placeholder="Token printed by server/tool_server.py" />
                </div>
              </div>

              <div class="ag-settings-cat" data-cat-pane="about" hidden>
                <div class="ag-update-row">
                  <span id="agVersionLabel">v${escapeHtml(version)}</span>
                  <button type="button" class="ag-btn" id="agCheckUpdateBtn">Check for updates</button>
                </div>
              </div>
            </div>

            <div class="ag-settings-footer">
              <span class="ag-status-text" id="agSettingsStatus"></span>
              <button type="button" class="ag-btn ag-btn-primary" id="agSaveSettingsBtn">Save</button>
            </div>
          </section>
        </div>

        <div class="ag-files-layer" id="agFilesLayer" aria-hidden="true">
          <div class="ag-files-backdrop" id="agFilesBackdrop"></div>
          <section class="ag-files-drawer" id="agFilesPanel" aria-label="Workspace files and media">
            <div class="ag-files-head">
              <div class="ag-files-head-left">
                <span class="ag-files-title">Workspace</span>
                <span class="ag-files-count" id="agFilesCount">0</span>
              </div>
              <div class="ag-files-head-actions">
                <input type="file" id="agFilesUploadInput" multiple hidden />
                <button type="button" class="ag-icon-btn" id="agFilesUploadBtn" title="Upload files to workspace (up to 250 MB)" aria-label="Upload files">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                    <polyline points="17 8 12 3 7 8"></polyline>
                    <line x1="12" y1="3" x2="12" y2="15"></line>
                  </svg>
                </button>
                <button type="button" class="ag-icon-btn" id="agFilesMkdirBtn" title="New folder" aria-label="New folder">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                    <line x1="12" y1="11" x2="12" y2="17"></line>
                    <line x1="9" y1="14" x2="15" y2="14"></line>
                  </svg>
                </button>
                <button type="button" class="ag-icon-btn" id="agFilesHiddenBtn" title="Show hidden files (.agents)" aria-label="Show hidden files" aria-pressed="false">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                    <circle cx="12" cy="12" r="3"></circle>
                  </svg>
                </button>
                <button type="button" class="ag-icon-btn" id="agFilesRefreshBtn" title="Refresh workspace" aria-label="Refresh workspace">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="23 4 23 10 17 10"></polyline>
                    <polyline points="1 20 1 14 7 14"></polyline>
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
                  </svg>
                </button>
                <button type="button" class="ag-icon-btn" id="agFilesCloseBtn" title="Close workspace browser" aria-label="Close workspace browser">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>
              </div>
            </div>

            <div class="ag-files-toolbar">
              <div class="ag-files-search-row">
                <input type="search" class="ag-files-search" id="agFilesSearchInput" placeholder="Filter files &amp; media…" autocomplete="off" />
                <div class="ag-files-view-toggle" role="group" aria-label="View layout">
                  <button type="button" class="ag-files-view-btn ag-active" id="agFilesViewGridBtn" title="Grid view" aria-label="Grid view">
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="3" y="3" width="7" height="7"></rect>
                      <rect x="14" y="3" width="7" height="7"></rect>
                      <rect x="14" y="14" width="7" height="7"></rect>
                      <rect x="3" y="14" width="7" height="7"></rect>
                    </svg>
                  </button>
                  <button type="button" class="ag-files-view-btn" id="agFilesViewListBtn" title="List view" aria-label="List view">
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <line x1="8" y1="6" x2="21" y2="6"></line>
                      <line x1="8" y1="12" x2="21" y2="12"></line>
                      <line x1="8" y1="18" x2="21" y2="18"></line>
                      <line x1="3" y1="6" x2="3.01" y2="6"></line>
                      <line x1="3" y1="12" x2="3.01" y2="12"></line>
                      <line x1="3" y1="18" x2="3.01" y2="18"></line>
                    </svg>
                  </button>
                </div>
              </div>
              <div class="ag-files-tabs" id="agFilesTabs" role="tablist">
                <button type="button" class="ag-files-tab ag-active" data-files-tab="all">All</button>
                <button type="button" class="ag-files-tab" data-files-tab="media">Media</button>
                <button type="button" class="ag-files-tab" data-files-tab="image">Images</button>
                <button type="button" class="ag-files-tab" data-files-tab="audio">Audio</button>
                <button type="button" class="ag-files-tab" data-files-tab="video">Video</button>
                <button type="button" class="ag-files-tab" data-files-tab="code">Files</button>
              </div>
            </div>

            <div class="ag-files-breadcrumbs" id="agFilesBreadcrumbs" hidden></div>

            <div class="ag-files-content">
              <div class="ag-files-preview" id="agFilesPreview" hidden>
                <div class="ag-files-preview-head">
                  <span class="ag-files-preview-name" id="agFilesPreviewName"></span>
                  <div class="ag-files-preview-nav">
                    <button type="button" class="ag-icon-btn" id="agFilesPrevBtn" title="Previous file" aria-label="Previous file">
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
                    </button>
                    <button type="button" class="ag-icon-btn" id="agFilesNextBtn" title="Next file" aria-label="Next file">
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
                    </button>
                    <button type="button" class="ag-icon-btn" id="agFilesPreviewCloseBtn" title="Close preview" aria-label="Close preview">
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                    </button>
                  </div>
                </div>
                <div class="ag-files-preview-stage" id="agFilesPreviewStage"></div>
                <div class="ag-files-preview-actions">
                  <button type="button" class="ag-btn ag-btn-primary" id="agFilesAttachBtn">Attach</button>
                  <button type="button" class="ag-btn" id="agFilesDownloadBtn">Download</button>
                  <button type="button" class="ag-btn" id="agFilesRenameBtn">Rename</button>
                  <button type="button" class="ag-btn" id="agFilesCopyPathBtn">Copy path</button>
                  <button type="button" class="ag-btn ag-btn-danger" id="agFilesDeleteBtn">Delete</button>
                  <span class="ag-files-preview-meta" id="agFilesPreviewMeta"></span>
                </div>
              </div>
              <div class="ag-files-body" id="agFilesBody"></div>
            </div>

            <div class="ag-files-footer">
              <span id="agFilesFooterStatus">Workspace</span>
              <button type="button" class="ag-btn" id="agFilesMediaSettingsBtn" style="padding:3px 8px;font-size:10.5px" title="Adjust slide-out media output level">🔊 100%</button>
            </div>
          </section>
        </div>

        <div class="ag-update-banner" id="agUpdateBanner" hidden>
          <span id="agUpdateBannerText"></span>
          <button type="button" class="ag-pill-x" id="agUpdateBannerClose" aria-label="Dismiss">&times;</button>
        </div>

        <div class="ag-mini-player-wrap" id="agMiniPlayerWrap" hidden>
          <div class="ag-mini-player" id="agMiniPlayer" role="region" aria-label="Now playing">
            <button type="button" class="ag-mini-player-info" id="agMiniPlayerOpenBtn" title="Open audio player">
              <span class="ag-mini-player-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
              </span>
              <span class="ag-mini-player-title" id="agMiniPlayerTitle">No track</span>
              <span class="ag-mini-player-time" id="agMiniPlayerTime">0:00</span>
            </button>
            <div class="ag-mini-controls">
              <button type="button" class="ag-mini-btn" id="agMiniPrevBtn" title="Previous track" aria-label="Previous track">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><polygon points="19,5 9,12 19,19"></polygon><rect x="5" y="5" width="2.5" height="14" rx="1"></rect></svg>
              </button>
              <button type="button" class="ag-mini-btn" id="agMiniSeekBackBtn" title="Seek back 10s" aria-label="Seek back 10 seconds">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>
              </button>
              <button type="button" class="ag-mini-btn ag-mini-play" id="agMiniPlayBtn" title="Play / Pause" aria-label="Play or pause">
                <svg class="ag-mini-icon-play" viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><polygon points="6,4 20,12 6,20"></polygon></svg>
                <svg class="ag-mini-icon-pause" viewBox="0 0 24 24" width="12" height="12" fill="currentColor" style="display:none"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>
              </button>
              <button type="button" class="ag-mini-btn" id="agMiniSeekFwdBtn" title="Seek forward 10s" aria-label="Seek forward 10 seconds">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
              </button>
              <button type="button" class="ag-mini-btn" id="agMiniNextBtn" title="Next track" aria-label="Next track">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><polygon points="5,5 15,12 5,19"></polygon><rect x="16.5" y="5" width="2.5" height="14" rx="1"></rect></svg>
              </button>
              <button type="button" class="ag-mini-btn" id="agMiniCloseBtn" title="Stop &amp; close player" aria-label="Stop and close player">&times;</button>
            </div>
            <div class="ag-mini-progress" id="agMiniProgress" title="Click to seek">
              <div class="ag-mini-progress-fill" id="agMiniProgressFill"></div>
            </div>
          </div>
        </div>

        <div class="ag-messages" id="agMessages"></div>

        <div class="ag-confirm-bar" id="agConfirmBar" hidden>
          <div class="ag-confirm-title" id="agConfirmTitle">Allow tool call?</div>
          <div class="ag-tool-args" id="agConfirmArgs"></div>
          <div class="ag-confirm-actions">
            <button type="button" class="ag-btn" id="agDenyBtn">Deny</button>
            <button type="button" class="ag-btn ag-btn-primary" id="agAllowBtn">Allow</button>
          </div>
        </div>

        <footer class="ag-composer-wrap">
          <div class="ag-slash-menu" id="agSlashMenu" hidden></div>
          <div class="ag-typing-bar" id="agTypingBar" aria-live="polite"></div>
          <div class="ag-composer-card" id="agComposerCard">
            <div class="ag-attach-row" id="agAttachPillRow" hidden></div>

            <div class="ag-input-row">
              <input
                id="agChatFileInput"
                type="file"
                multiple
                accept="image/*,audio/*,video/*,.pdf,.txt,.md,.json,.csv,.js,.ts,.py,.kt,.java,.html,.css,.xml,.yaml,.yml,.sh,.log,*/*"
                hidden
              />
              <textarea
                id="agInput"
                class="ag-textarea"
                rows="1"
                placeholder="Ask anything…"
              ></textarea>
            </div>

            <div class="ag-composer-bar">
              <div class="ag-composer-left">
                <button
                  type="button"
                  class="ag-attach-circle-btn"
                  id="agFileAttachBtn"
                  title="Attach images, audio, PDFs, or other files"
                  aria-label="Attach files"
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                  </svg>
                </button>

                <select id="agBottomModelSelect" class="ag-model-select" title="Select model" aria-label="Select model"></select>
              </div>

              <button type="button" id="agSendBtn" class="ag-send-btn" title="Send (Enter)" aria-label="Send">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="12" y1="19" x2="12" y2="5"></line>
                  <polyline points="5 12 12 5 19 12"></polyline>
                </svg>
              </button>
            </div>
          </div>
        </footer>
      `;
    }

    _bindElements() {
      const $ = (sel) => this.rootEl.querySelector(sel);
      this.els = {
        resizeHandle: $(".ag-resize-handle"),
        menuBtn: $("#agMenuBtn"),
        drawerLayer: $("#agDrawerLayer"),
        drawerBackdrop: $("#agDrawerBackdrop"),
        drawer: $("#agDrawer"),
        drawerNewBtn: $("#agDrawerNewBtn"),
        chatList: $("#agChatList"),
        convTitle: $("#agConvTitle"),
        worldStatus: $("#agWorldStatus"),
        worldPill: $("#agWorldPill"),
        worldDot: $("#agWorldDot"),
        worldPillLabel: $("#agWorldPillLabel"),
        volWrap: $("#agVolWrap"),
        volBtn: $("#agVolBtn"),
        volWheelHud: $("#agVolWheelHud"),
        volPopover: $("#agVolPopover"),
        headerVolVal: $("#agHeaderVolVal"),
        headerVolSlider: $("#agHeaderVolSlider"),
        headerMuteBtn: $("#agHeaderMuteBtn"),
        filesBtn: $("#agFilesBtn"),
        newBtn: $("#agNewBtn"),
        expandBtn: $("#agExpandBtn"),
        settingsBtn: $("#agSettingsBtn"),
        closeBtn: $("#agCloseBtn"),
        settingsLayer: $("#agSettingsLayer"),
        settingsBackdrop: $("#agSettingsBackdrop"),
        settingsPanel: $("#agSettingsPanel"),
        settingsBackBtn: $("#agSettingsBackBtn"),
        settingsHeadTitle: $("#agSettingsHeadTitle"),
        settingsCloseBtn: $("#agSettingsCloseBtn"),
        settingsHome: $("#agSettingsHome"),
        settingsFilesRow: $("#agSettingsFilesRow"),
        railResizer: $("#agRailResizer"),
        settingsResizer: $("#agSettingsResizer"),
        themeGrid: $("#agThemeGrid"),
        transparencySlider: $("#agTransparencySlider"),
        transparencyVal: $("#agTransparencyVal"),
        closeOnOutsideClickCheck: $("#agCloseOnOutsideClickCheck"),
        subProfile: $("#agSubProfile"),
        subBackend: $("#agSubBackend"),
        subTheme: $("#agSubTheme"),
        subMedia: $("#agSubMedia"),
        mediaMuteBtn: $("#agMediaMuteBtn"),
        mediaVolumeVal: $("#agMediaVolumeVal"),
        mediaVolumeSlider: $("#agMediaVolumeSlider"),
        mediaPresets: $("#agMediaPresets"),
        mediaTestBtn: $("#agMediaTestBtn"),
        mediaOpenBrowserBtn: $("#agMediaOpenBrowserBtn"),
        filesLayer: $("#agFilesLayer"),
        filesBackdrop: $("#agFilesBackdrop"),
        filesPanel: $("#agFilesPanel"),
        filesCount: $("#agFilesCount"),
        filesHiddenBtn: $("#agFilesHiddenBtn"),
        filesUploadInput: $("#agFilesUploadInput"),
        filesUploadBtn: $("#agFilesUploadBtn"),
        filesMkdirBtn: $("#agFilesMkdirBtn"),
        filesRefreshBtn: $("#agFilesRefreshBtn"),
        filesCloseBtn: $("#agFilesCloseBtn"),
        filesSearchInput: $("#agFilesSearchInput"),
        filesViewGridBtn: $("#agFilesViewGridBtn"),
        filesViewListBtn: $("#agFilesViewListBtn"),
        filesTabs: $("#agFilesTabs"),
        filesBreadcrumbs: $("#agFilesBreadcrumbs"),
        filesPreview: $("#agFilesPreview"),
        filesPreviewName: $("#agFilesPreviewName"),
        filesPrevBtn: $("#agFilesPrevBtn"),
        filesNextBtn: $("#agFilesNextBtn"),
        filesPreviewCloseBtn: $("#agFilesPreviewCloseBtn"),
        filesPreviewStage: $("#agFilesPreviewStage"),
        filesAttachBtn: $("#agFilesAttachBtn"),
        filesDownloadBtn: $("#agFilesDownloadBtn"),
        filesRenameBtn: $("#agFilesRenameBtn"),
        filesCopyPathBtn: $("#agFilesCopyPathBtn"),
        filesDeleteBtn: $("#agFilesDeleteBtn"),
        filesPreviewMeta: $("#agFilesPreviewMeta"),
        filesBody: $("#agFilesBody"),
        filesFooterStatus: $("#agFilesFooterStatus"),
        filesMediaSettingsBtn: $("#agFilesMediaSettingsBtn"),
        profileStaticName: $("#agProfileStaticName"),
        profileIdMeta: $("#agProfileIdMeta"),
        profileAvatarPreview: $("#agProfileAvatarPreview"),
        avatarPickBtn: $("#agAvatarPickBtn"),
        avatarRemoveBtn: $("#agAvatarRemoveBtn"),
        avatarFileInput: $("#agAvatarFileInput"),
        profileColorHexInput: $("#agProfileColorHexInput"),
        claimUsernameWrap: $("#agClaimUsernameWrap"),
        claimUsernameInput: $("#agClaimUsernameInput"),
        claimUsernameBtn: $("#agClaimUsernameBtn"),
        authRoleBadge: $("#agAuthRoleBadge"),
        authSignedOut: $("#agAuthSignedOut"),
        authSignedIn: $("#agAuthSignedIn"),
        authModeLoginBtn: $("#agAuthModeLoginBtn"),
        authModeRegisterBtn: $("#agAuthModeRegisterBtn"),
        authUserInput: $("#agAuthUserInput"),
        authPassInput: $("#agAuthPassInput"),
        authUsernameField: $("#agAuthUsernameField"),
        authUsernameInput: $("#agAuthUsernameInput"),
        authLoginBtn: $("#agAuthLoginBtn"),
        authRegisterBtn: $("#agAuthRegisterBtn"),
        authSignedInLine: $("#agAuthSignedInLine"),
        authPermsLine: $("#agAuthPermsLine"),
        authSyncBtn: $("#agAuthSyncBtn"),
        authLogoutBtn: $("#agAuthLogoutBtn"),
        authStatus: $("#agAuthStatus"),
        authRolesBox: $("#agAuthRolesBox"),
        refreshAccountsBtn: $("#agRefreshAccountsBtn"),
        accountRolesList: $("#agAccountRolesList"),
        authGate: $("#agAuthGate"),
        gateCloseBtn: $("#agGateCloseBtn"),
        gateNodeStatus: $("#agGateNodeStatus"),
        gateModeLoginBtn: $("#agGateModeLoginBtn"),
        gateModeRegisterBtn: $("#agGateModeRegisterBtn"),
        gateUserInput: $("#agGateUserInput"),
        gatePassInput: $("#agGatePassInput"),
        gateUsernameField: $("#agGateUsernameField"),
        gateUsernameInput: $("#agGateUsernameInput"),
        gateLoginBtn: $("#agGateLoginBtn"),
        gateRegisterBtn: $("#agGateRegisterBtn"),
        gateStatus: $("#agGateStatus"),
        gatePairInput: $("#agGatePairInput"),
        gatePairBtn: $("#agGatePairBtn"),
        userColorSwatches: $("#agUserColorSwatches"),
        mentionOnlyCheck: $("#agMentionOnlyCheck"),
        saveProfileBtn: $("#agSaveProfileBtn"),
        refreshUsersBtn: $("#agRefreshUsersBtn"),
        userRosterList: $("#agUserRosterList"),
        quickPairBox: $("#agQuickPairBox"),
        quickPairInput: $("#agQuickPairInput"),
        quickPairBtn: $("#agQuickPairBtn"),
        uploadQrBtn: $("#agUploadQrBtn"),
        qrFileInput: $("#agQrFileInput"),
        scanQrBtn: $("#agScanQrBtn"),
        qrVideo: $("#agQrVideo"),
        shareNodeBox: $("#agShareNodeBox"),
        shareShortBtn: $("#agShareShortBtn"),
        shareShortBox: $("#agShareShortBox"),
        shareShortCode: $("#agShareShortCode"),
        shareShortUrl: $("#agShareShortUrl"),
        shareCodeBtn: $("#agShareCodeBtn"),
        shareUrlBtn: $("#agShareUrlBtn"),
        shareQrBtn: $("#agShareQrBtn"),
        shareQrWrap: $("#agShareQrWrap"),
        shareQrCanvas: $("#agShareQrCanvas"),
        shareQrDownloadBtn: $("#agShareQrDownloadBtn"),
        adapterSelect: $("#agAdapterSelect"),
        endpointField: $("#agEndpointField"),
        endpointInput: $("#agEndpointInput"),
        modelField: $("#agModelField"),
        modelInput: $("#agModelInput"),
        apiKeyField: $("#agApiKeyField"),
        apiKeyInput: $("#agApiKeyInput"),
        toolsSection: $("#agToolsSection"),
        browserToolsCheck: $("#agBrowserToolsCheck"),
        localToolsCheck: $("#agLocalToolsCheck"),
        codeExecCheck: $("#agCodeExecCheck"),
        autoApproveCheck: $("#agAutoApproveCheck"),
        toolServerUrlField: $("#agToolServerUrlField"),
        toolServerUrlInput: $("#agToolServerUrlInput"),
        toolServerTokenField: $("#agToolServerTokenField"),
        toolServerTokenInput: $("#agToolServerTokenInput"),
        settingsStatus: $("#agSettingsStatus"),
        saveSettingsBtn: $("#agSaveSettingsBtn"),
        versionLabel: $("#agVersionLabel"),
        checkUpdateBtn: $("#agCheckUpdateBtn"),
        updateBanner: $("#agUpdateBanner"),
        updateBannerText: $("#agUpdateBannerText"),
        updateBannerClose: $("#agUpdateBannerClose"),
        miniPlayerWrap: $("#agMiniPlayerWrap"),
        miniPlayer: $("#agMiniPlayer"),
        miniPlayerOpenBtn: $("#agMiniPlayerOpenBtn"),
        miniPlayerTitle: $("#agMiniPlayerTitle"),
        miniPlayerTime: $("#agMiniPlayerTime"),
        miniPrevBtn: $("#agMiniPrevBtn"),
        miniSeekBackBtn: $("#agMiniSeekBackBtn"),
        miniPlayBtn: $("#agMiniPlayBtn"),
        miniSeekFwdBtn: $("#agMiniSeekFwdBtn"),
        miniNextBtn: $("#agMiniNextBtn"),
        miniCloseBtn: $("#agMiniCloseBtn"),
        miniProgress: $("#agMiniProgress"),
        miniProgressFill: $("#agMiniProgressFill"),
        messages: $("#agMessages"),
        confirmBar: $("#agConfirmBar"),
        confirmTitle: $("#agConfirmTitle"),
        confirmArgs: $("#agConfirmArgs"),
        denyBtn: $("#agDenyBtn"),
        allowBtn: $("#agAllowBtn"),
        composerCard: $("#agComposerCard"),
        typingBar: $("#agTypingBar"),
        slashMenu: $("#agSlashMenu"),
        attachPillRow: $("#agAttachPillRow"),
        fileAttachBtn: $("#agFileAttachBtn"),
        chatFileInput: $("#agChatFileInput"),
        bottomModelSelect: $("#agBottomModelSelect"),
        input: $("#agInput"),
        sendBtn: $("#agSendBtn"),
      };
    }

    _bindEvents() {
      const { els } = this;

      // Full keyboard isolation: prevent host page listeners from hijacking Backspace/Space/shortcuts
      const isolateKey = (e) => {
        e.stopPropagation();
        if (e.type === "keydown") {
          applyManualDeleteIfPrevented(e);
        }
      };
      for (const evt of ["keydown", "keyup", "keypress"]) {
        this.rootEl.addEventListener(evt, isolateKey);
        this.hostEl.addEventListener(evt, (e) => e.stopPropagation());
      }

      els.closeBtn?.addEventListener("click", () => this.close());
      els.filesBtn?.addEventListener("click", () => this.toggleFilesBrowser());
      els.settingsFilesRow?.addEventListener("click", () => {
        this.closeSettings();
        this.toggleFilesBrowser();
      });
      els.newBtn?.addEventListener("click", () => this.promptNewConversation());
      els.expandBtn?.addEventListener("click", () => {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          this._persistChatState().catch(() => {});
          this.close();
          chrome.runtime.sendMessage({ type: "AG_OPEN_FULLPAGE" }).catch?.(() => {});
        }
      });

      // Click into page/window background outside the slide-out closes it (slide-out mode only)
      if (!this.fullPage) {
        document.addEventListener(
          "pointerdown",
          (e) => {
            if (!this.isOpen) return;
            if (this.config.closeOnOutsideClick === false) return;
            if (typeof e.button === "number" && e.button !== 0) return;
            const path = typeof e.composedPath === "function" ? e.composedPath() : [];
            if (path.includes(this.hostEl)) return;
            const opHost = document.getElementById("atmosphere-operating-host");
            if (opHost && path.includes(opHost)) return;
            if (e.target && this.hostEl && this.hostEl.contains(e.target)) return;
            this.close();
          },
          true
        );
      }

      // Live-sync sidebar state across tabs (composer draft, titles, messages, width/theme)
      if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName === "sync" && changes.agConfig?.newValue) {
            const nextCfg = changes.agConfig.newValue;
            if (nextCfg && typeof nextCfg === "object") {
              const connChanged =
                (this.config.endpointUrl || "") !== (nextCfg.endpointUrl || "") ||
                (this.config.apiKey || "") !== (nextCfg.apiKey || "") ||
                (this.config.adapter || "") !== (nextCfg.adapter || "");
              this.config = { ...this.config, ...nextCfg };
              if (this.rootEl && !this.fullPage && this.config.width) {
                this.rootEl.style.setProperty("--ag-width", `${this.config.width}px`);
                if (this.isOpen) {
                  this._syncPagePush(true);
                  requestAnimationFrame(() => {
                    if (this.isOpen) document.documentElement?.classList.remove("ag-slideout-resizing");
                  });
                }
              }
              this._syncSettingsUI();
              if (connChanged) {
                this._onNodeConnectionChanged();
      this._refreshTopWorldStatus?.();
      if (!this._worldStatusTimer) {
        this._worldStatusTimer = setInterval(() => {
          if (this.isOpen) this._refreshTopWorldStatus?.();
        }, 6000);
      }
              }
            }
            return;
          }
          if (areaName !== "local") return;
          if (changes.agAccountProfiles?.newValue && typeof changes.agAccountProfiles.newValue === "object") {
            this.accountProfiles = this._sanitizeAccountProfilesMap(changes.agAccountProfiles.newValue);
          }
          if (changes.agAuthSession?.newValue && typeof changes.agAuthSession.newValue === "object") {
            const nextSess = changes.agAuthSession.newValue;
            const prevTok = this.authSession?.sessionToken || "";
            const nextTok = nextSess.sessionToken || "";
            const prevUid = this.authSession?.account?.id || "";
            const nextUid = nextSess.account?.id || "";
            this.authSession = {
              sessionToken: nextTok,
              refreshToken: nextSess.refreshToken || "",
              expiresAt: Number(nextSess.expiresAt || 0),
              account: nextSess.account || null,
            };
            if (!nextTok || !nextSess.account) {
              this.userProfile = { ...this.anonProfile, name: "" };
              this._renderAuthUI();
              this._syncProfileUI();
              this._renderMessages();
            } else if (prevTok !== nextTok || prevUid !== nextUid) {
              this._applyAccountToLocal(nextSess.account, false);
              this._renderAuthUI();
            }
          }
          if (changes.agComposerDraft) {
            const nextDraft =
              typeof changes.agComposerDraft.newValue === "string"
                ? changes.agComposerDraft.newValue
                : "";
            this._lastSavedDraft = nextDraft;
            if (
              this.els?.input &&
              this.els.input.value !== nextDraft &&
              (document.hidden || this.shadow?.activeElement !== this.els.input)
            ) {
              this._setComposerDraftLocal(nextDraft);
            }
          }
          if (changes.agCustomTitles?.newValue && typeof changes.agCustomTitles.newValue === "object") {
            this.customTitles = { ...changes.agCustomTitles.newValue };
            this._updateHeaderTitle();
            this._renderChatList();
          }
          if (!this.abortController) {
            let chatChanged = false;
            if (Array.isArray(changes.agConversations?.newValue)) {
              this.conversations = changes.agConversations.newValue;
              chatChanged = true;
            }
            if (changes.agActiveChatId) {
              this.activeChatId = changes.agActiveChatId.newValue || null;
              chatChanged = true;
            }
            if (changes.agConversationId) {
              this.conversationId = changes.agConversationId.newValue || null;
              chatChanged = true;
            }
            if (Array.isArray(changes.agMessages?.newValue)) {
              const prevJson = JSON.stringify(this.messages);
              const nextJson = JSON.stringify(changes.agMessages.newValue);
              if (prevJson !== nextJson) {
                const prevOpen = new Map();
                this.messages.forEach((m, i) => {
                  if (m && m._workOpen) prevOpen.set(i, true);
                });
                this.messages = changes.agMessages.newValue.map((m, i) =>
                  prevOpen.get(i) ? { ...m, _workOpen: true } : m
                );
                this._renderMessages();
                chatChanged = true;
              }
            }
            if (chatChanged) {
              this._updateHeaderTitle();
              this._renderChatList();
            }
          }
        });
      }

      // Flush composer draft immediately when switching away from or leaving this tab
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this._persistComposerDraft(true);
      });
      window.addEventListener("pagehide", () => {
        this._persistComposerDraft(true);
      });

      // Immediate stop from the bottom-center operating indicator pill
      window.addEventListener("ag-stop-operating", () => {
        if (this.abortController) {
          this._resolveConfirm(false);
          this.abortController.abort();
        }
      });
      if (this.fullPage) {
        const savedRail = Number(this.config.railWidth) || 272;
        const savedSettings = Number(this.config.settingsWidth) || 340;
        this.rootEl.style.setProperty("--ag-rail-w", `${Math.max(180, Math.min(520, savedRail))}px`);
        this.rootEl.style.setProperty("--ag-settings-w", `${Math.max(260, Math.min(580, savedSettings))}px`);
        this._bindFullpageResizers();
      }
      els.menuBtn.addEventListener("click", () => {
        if (this.fullPage) {
          const opening = !this.rootEl.classList.contains("ag-rail-open");
          if (opening && window.innerWidth <= 560 && this.settingsOpen) {
            this.closeSettings();
          }
          this.rootEl.classList.toggle("ag-rail-open", opening);
          this.drawerOpen = opening;
          els.menuBtn.classList.toggle("ag-active", opening);
        } else {
          this.toggleDrawer();
        }
      });
      els.drawerBackdrop.addEventListener("click", () => this.closeDrawer());
      els.drawerNewBtn.addEventListener("click", () => this.promptNewConversation());

      els.convTitle.addEventListener("click", () => this._startInlineHeaderRename());

      els.chatList.addEventListener("click", (e) => {
        if (e.target.closest(".ag-rename-input")) {
          e.stopPropagation();
          return;
        }
        const renameNode = e.target.closest("[data-rename-node-cid]");
        if (renameNode) {
          e.stopPropagation();
          this._startInlineListRename(renameNode.closest(".ag-chat-item"), renameNode.dataset.renameNodeCid, true);
          return;
        }
        const renameLocal = e.target.closest("[data-rename-chat-id]");
        if (renameLocal) {
          e.stopPropagation();
          this._startInlineListRename(renameLocal.closest(".ag-chat-item"), renameLocal.dataset.renameChatId, false);
          return;
        }
        const delNode = e.target.closest("[data-del-node-cid]");
        if (delNode) {
          e.stopPropagation();
          this.deleteNodeChat(delNode.dataset.delNodeCid);
          return;
        }
        const delBtn = e.target.closest(".ag-chat-item-del");
        if (delBtn) {
          e.stopPropagation();
          this.deleteChat(delBtn.dataset.chatId);
          return;
        }
        const nodeItem = e.target.closest("[data-node-cid]");
        if (nodeItem) {
          this.selectNodeChat(nodeItem.dataset.nodeCid);
          return;
        }
        const item = e.target.closest(".ag-chat-item");
        if (item && item.dataset.chatId) {
          this.selectChat(item.dataset.chatId);
        }
      });

      els.chatList.addEventListener("keydown", (e) => {
        if (e.target.closest(".ag-rename-input")) return;
        if (e.key !== "Enter" && e.key !== " ") return;
        if (e.target.closest(".ag-chat-item-del") || e.target.closest(".ag-chat-item-rename")) return;
        const nodeItem = e.target.closest("[data-node-cid]");
        if (nodeItem) {
          e.preventDefault();
          this.selectNodeChat(nodeItem.dataset.nodeCid);
          return;
        }
        const item = e.target.closest(".ag-chat-item");
        if (item && item.dataset.chatId) {
          e.preventDefault();
          this.selectChat(item.dataset.chatId);
        }
      });

      this.rootEl.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          if (this.volOpen) {
            this.closeVolumePopover();
            return;
          }
          if (this.filesOpen) {
            if (this.selectedWorkspaceFile) {
              this._clearWorkspacePreview();
            } else {
              this.closeFilesBrowser();
            }
            return;
          }
          if (this.settingsOpen) {
            if (this.settingsCat) this._openSettingsCategory(null);
            else this.closeSettings();
            return;
          }
          if (this.drawerOpen) {
            this.closeDrawer();
          }
        }
      });

      els.worldPill?.addEventListener("click", () => this.toggleSettings());
      els.settingsBtn?.addEventListener("click", () => this.toggleSettings());
      els.settingsBackdrop?.addEventListener("click", () => this.closeSettings());
      els.settingsCloseBtn?.addEventListener("click", () => this.closeSettings());
      els.settingsBackBtn?.addEventListener("click", () => this._openSettingsCategory(null));

      els.settingsHome?.addEventListener("click", (e) => {
        const row = e.target.closest("[data-settings-cat]");
        if (!row) return;
        this._openSettingsCategory(row.dataset.settingsCat, row.dataset.settingsTitle);
      });

      this._bindThemeEvents();
      this._bindMediaEvents();
      this._bindFilesBrowserEvents();
      this._bindProfileEvents();

      els.adapterSelect.addEventListener("change", () => this._updateFieldVisibility());
      els.localToolsCheck.addEventListener("change", () => this._updateFieldVisibility());

      els.quickPairBtn.addEventListener("click", () => this._applyQuickPair(els.quickPairInput.value));
      els.quickPairInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          this._applyQuickPair(els.quickPairInput.value);
        }
      });
      els.quickPairInput.addEventListener("paste", (e) => {
        const items = e.clipboardData?.items;
        if (items) {
          for (const item of items) {
            if (item.type && item.type.startsWith("image/")) {
              const file = item.getAsFile();
              if (file) {
                e.preventDefault();
                this._pairFromQrImage(file);
                return;
              }
            }
          }
        }
        setTimeout(() => {
          if (els.quickPairInput.value.trim()) this._applyQuickPair(els.quickPairInput.value);
        }, 20);
      });
      els.uploadQrBtn.addEventListener("click", () => els.qrFileInput.click());
      els.qrFileInput.addEventListener("change", () => {
        const file = els.qrFileInput.files && els.qrFileInput.files[0];
        els.qrFileInput.value = "";
        if (file) this._pairFromQrImage(file);
      });
      if (els.quickPairBox) {
        els.quickPairBox.addEventListener("dragover", (e) => {
          e.preventDefault();
          els.quickPairBox.classList.add("ag-drag-over");
        });
        els.quickPairBox.addEventListener("dragleave", () => {
          els.quickPairBox.classList.remove("ag-drag-over");
        });
        els.quickPairBox.addEventListener("drop", (e) => {
          e.preventDefault();
          els.quickPairBox.classList.remove("ag-drag-over");
          const file = e.dataTransfer?.files && e.dataTransfer.files[0];
          if (file && file.type.startsWith("image/")) {
            this._pairFromQrImage(file);
          }
        });
      }
      els.scanQrBtn.addEventListener("click", () => this._toggleQrScanner());
      els.shareShortBtn.addEventListener("click", () => this._generateActiveShortCode());
      els.shareShortCode.addEventListener("click", () => this._copyActiveShortText("code"));
      els.shareShortUrl.addEventListener("click", () => this._copyActiveShortText("url"));
      els.shareCodeBtn.addEventListener("click", () => this._copyActiveNodeShare("code"));
      els.shareUrlBtn.addEventListener("click", () => this._copyActiveNodeShare("url"));
      els.shareQrBtn.addEventListener("click", () => this._toggleShareQr());
      els.shareQrDownloadBtn.addEventListener("click", () => this._downloadActiveNodeQr());

      els.saveSettingsBtn.addEventListener("click", async () => {
        const prevAdapter = this.config.adapter || "";
        const prevEndpoint = this.config.endpointUrl || "";
        const prevKey = this.config.apiKey || "";
        this.config.adapter = els.adapterSelect.value;
        this.config.endpointUrl = els.endpointInput.value.trim();
        this.config.model = els.modelInput.value.trim() || "gemini-2.5-flash";
        this.config.apiKey = els.apiKeyInput.value.trim();
        this.config.enableBrowserTools = els.browserToolsCheck.checked;
        this.config.enableLocalTools = els.localToolsCheck.checked;
        this.config.enableCodeExecution = els.codeExecCheck.checked;
        this.config.autoApproveTools = els.autoApproveCheck.checked;
        if (els.closeOnOutsideClickCheck) {
          this.config.closeOnOutsideClick = els.closeOnOutsideClickCheck.checked;
        }
        this.config.toolServerUrl = els.toolServerUrlInput.value.trim() || "http://127.0.0.1:8765";
        this.config.toolServerToken = els.toolServerTokenInput.value.trim();
        await this.storage.set({ agConfig: this.config });
        this._syncSettingsUI();
        if (
          prevAdapter !== this.config.adapter ||
          prevEndpoint !== this.config.endpointUrl ||
          prevKey !== this.config.apiKey
        ) {
          this._onNodeConnectionChanged();
      this._refreshTopWorldStatus?.();
      if (!this._worldStatusTimer) {
        this._worldStatusTimer = setInterval(() => {
          if (this.isOpen) this._refreshTopWorldStatus?.();
        }, 6000);
      }
        }
        els.settingsStatus.textContent = "Saved";
        els.settingsStatus.classList.remove("ag-error");
        if (
          (this.config.adapter === "gemini" && this.config.apiKey) ||
          (this.config.adapter === "http" && this.config.endpointUrl)
        ) {
          this._refreshModels().catch(() => {});
        }
      });

      els.bottomModelSelect.addEventListener("change", async () => {
        this.config.model = els.bottomModelSelect.value;
        this._syncModelSelectWidth();
        els.modelInput.value = this.config.model;
        await this.storage.set({ agConfig: this.config });
      });

      els.checkUpdateBtn.addEventListener("click", () => this._checkForUpdates());
      els.updateBannerClose?.addEventListener("click", () => {
        if (this.els?.updateBanner) this.els.updateBanner.hidden = true;
      });
      els.allowBtn.addEventListener("click", () => this._resolveConfirm(true));
      els.denyBtn.addEventListener("click", () => this._resolveConfirm(false));

      els.fileAttachBtn.addEventListener("click", () => els.chatFileInput.click());
      els.chatFileInput.addEventListener("change", () => {
        const files = els.chatFileInput.files ? Array.from(els.chatFileInput.files) : [];
        els.chatFileInput.value = "";
        if (files.length) this._addChatFiles(files);
      });
      els.attachPillRow.addEventListener("click", (e) => {
        const rm = e.target.closest(".ag-attach-rm");
        if (!rm) return;
        const idx = Number(rm.dataset.attachIdx);
        if (!Number.isNaN(idx)) {
          this.pendingAttachments.splice(idx, 1);
          this._renderPendingAttachments();
        }
      });
      if (els.composerCard) {
        els.composerCard.addEventListener("dragover", (e) => {
          e.preventDefault();
          els.composerCard.classList.add("ag-drag-over");
        });
        els.composerCard.addEventListener("dragleave", () => {
          els.composerCard.classList.remove("ag-drag-over");
        });
        els.composerCard.addEventListener("drop", (e) => {
          e.preventDefault();
          els.composerCard.classList.remove("ag-drag-over");
          const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
          if (files.length) this._addChatFiles(files);
        });
      }
      els.input.addEventListener("paste", (e) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        const pastedFiles = [];
        for (const item of items) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f) pastedFiles.push(f);
          }
        }
        if (pastedFiles.length) {
          e.preventDefault();
          this._addChatFiles(pastedFiles);
        }
      });

      els.input.addEventListener("input", () => {
        const val = els.input.value;
        if (val.includes(":")) {
          const pos = els.input.selectionStart ?? val.length;
          const before = val.slice(0, pos);
          const replacedBefore = replaceEmojiShortcodes(before);
          if (replacedBefore !== before) {
            const after = val.slice(pos);
            els.input.value = replacedBefore + after;
            const nextPos = replacedBefore.length;
            try {
              els.input.setSelectionRange(nextPos, nextPos);
            } catch {
              // ignore
            }
          }
        }
        this._syncComposerHeight();
        this._updateSlashMenu(els.input.value);
        this._persistComposerDraft(false);
        if (this._typingClearTimer) {
          clearTimeout(this._typingClearTimer);
          this._typingClearTimer = null;
        }
        const trimmed = (els.input.value || "").trim();
        if (trimmed && !trimmed.startsWith("/")) {
          this._reportLocalTyping(true);
          this._typingClearTimer = setTimeout(() => {
            this._typingClearTimer = null;
            this._reportLocalTyping(false);
          }, 4000);
        } else {
          this._reportLocalTyping(false);
        }
      });

      els.input.addEventListener("blur", () => {
        this._persistComposerDraft(true);
        if (this._typingClearTimer) {
          clearTimeout(this._typingClearTimer);
          this._typingClearTimer = null;
        }
        this._reportLocalTyping(false);
      });

      els.input.addEventListener("keydown", (e) => {
        if (!els.slashMenu.hidden && Array.isArray(this._slashMatches) && this._slashMatches.length) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            this._moveSlashSelection(1);
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            this._moveSlashSelection(-1);
            return;
          }
          if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
            e.preventDefault();
            this._commitSlashSelection();
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            this._updateSlashMenu("");
            return;
          }
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          this.send();
        }
      });

      els.sendBtn.addEventListener("click", () => {
        if (this.abortController) {
          this._resolveConfirm(false);
          this.abortController.abort();
        } else {
          this.send();
        }
      });

      els.messages.addEventListener("click", (e) => {
        const copyBtn = e.target.closest(".ag-copy-btn");
        if (copyBtn) {
          const code = copyBtn.closest(".ag-code-wrap")?.querySelector("code")?.textContent || "";
          navigator.clipboard?.writeText(code).then(() => {
            copyBtn.textContent = "Copied";
            setTimeout(() => (copyBtn.textContent = "Copy"), 1200);
          });
          return;
        }
        const copyMsgBtn = e.target.closest(".ag-msg-copy-btn");
        if (copyMsgBtn) {
          const idx = Number(copyMsgBtn.dataset.msgIndex);
          const raw = this.messages[idx]?.content || "";
          navigator.clipboard?.writeText(raw).then(() => {
            copyMsgBtn.textContent = "Copied";
            setTimeout(() => (copyMsgBtn.textContent = "Copy"), 1200);
          });
          return;
        }
        const revBtn = e.target.closest("[data-review-msg]");
        if (revBtn && this._messageEdits) {
          const edits = this._messageEdits.get(revBtn.dataset.reviewMsg);
          if (edits?.length) {
            this._openReviewOverlay(edits, Number(revBtn.dataset.reviewIdx) || 0, "diff");
          }
          return;
        }
        const imgEl = e.target.closest(".ag-md-img, .ag-attach-thumb");
        if (imgEl && imgEl.src) {
          e.preventDefault();
          this._openImageLightbox(imgEl.src, imgEl.alt || "Image", imgEl.dataset.imgHref || imgEl.src);
          return;
        }
        const filePill = e.target.closest("[data-open-file]");
        if (filePill) {
          const fp = filePill.dataset.openFile || "";
          if (fp) {
            this._openReviewOverlay([{ filePath: fp, relPath: fp.split(/[\\/]/).pop(), added: 0, removed: 0, diff: "" }], 0, "full");
          }
          return;
        }
        const sug = e.target.closest(".ag-suggestion");
        if (sug) {
          els.input.value = sug.dataset.prompt || sug.textContent || "";
          this.send();
        }
      });

      els.messages.addEventListener(
        "toggle",
        (e) => {
          const det = e.target;
          if (det && det.classList && det.classList.contains("ag-work")) {
            const idx = Number(det.dataset.workIdx);
            if (!Number.isNaN(idx) && this.messages[idx]) {
              this.messages[idx]._workOpen = Boolean(det.open);
            }
          }
        },
        true
      );

      els.resizeHandle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.rootEl.classList.add("ag-resizing");
        this._syncPagePush(true);
        const onMove = (ev) => {
          const nextWidth = Math.max(320, Math.min(780, window.innerWidth - ev.clientX));
          this.config.width = nextWidth;
          this.rootEl.style.setProperty("--ag-width", `${nextWidth}px`);
          this._syncPagePush(true);
        };
        const onUp = () => {
          this.rootEl.classList.remove("ag-resizing");
          this._syncPagePush(false);
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this.storage.set({ agConfig: this.config });
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      window.addEventListener("resize", () => {
        if (this.isOpen && !this.fullPage) this._syncPagePush(false);
      });
    }

    _parsePairPayload(raw) {
      const s = String(raw || "").trim();
      if (!s) return null;
      const agMatch = s.match(/(?:atm|ag)pair:\/\/([A-Za-z0-9_\-+/=]+)/i);
      const urlMatchFrag = s.match(/\/pair#([A-Za-z0-9_\-+/=]+)/);
      const b64 = (agMatch && agMatch[1]) || (urlMatchFrag && urlMatchFrag[1]) || null;
      if (b64) {
        try {
          const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
          const pad = norm + "=".repeat((4 - (norm.length % 4)) % 4);
          const obj = JSON.parse(atob(pad));
          const url = obj.url || obj.endpointUrl;
          const token = obj.token || obj.apiKey || "";
          const lanUrl = obj.lanUrl || obj.lanEndpointUrl || "";
          if (url && /^https?:\/\//i.test(url)) return { url, token, lanUrl };
        } catch {}
      }
      if (s.startsWith("{")) {
        try {
          const obj = JSON.parse(s);
          const url = obj.url || obj.endpointUrl;
          const token = obj.token || obj.apiKey || "";
          const lanUrl = obj.lanUrl || obj.lanEndpointUrl || "";
          if (url && /^https?:\/\//i.test(url)) return { url, token, lanUrl };
        } catch {}
      }
      const uMatch = s.match(/https?:\/\/\S+/);
      const tMatch = s.match(/Token:\s*(\S+)/i);
      if (uMatch && tMatch) return { url: uMatch[0], token: tMatch[1] };
      return null;
    }

    _buildActivePairPayload() {
      const url = (this.els?.endpointInput?.value || this.config.endpointUrl || "").trim();
      const token = (this.els?.apiKeyInput?.value || this.config.apiKey || "").trim();
      if (!url || !/^https?:\/\//i.test(url)) return null;
      const json = JSON.stringify({ url, token, name: "Atmosphere World" });
      const b64 = btoa(unescape(encodeURIComponent(json)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      const base = url.replace(/\/chat\/?$/, "").replace(/\/+$/, "");
      return {
        code: `atmpair://${b64}`,
        url: `${base}/pair#${b64}`,
        endpoint: url,
        token,
        base,
      };
    }

    _isTunnelDropResult(res) {
      if (!res) return false;
      if (res.status === 530 || res.status === 0) return true;
      const combined = `${res.error || ""} ${String(res.text || "").slice(0, 260)}`;
      return /HTTP\s*530\b|Error\s*1033|error-1033|Cloudflare Tunnel error/i.test(combined);
    }

    async _discoverTunnelBeaconDirect(token, currentEndpoint, waitRetry = false, lanEndpoint = "") {
      const cleanTok = String(token || "").trim();
      if (!cleanTok || !globalThis.crypto?.subtle) return { ok: false, url: null, lanUrl: null, changed: false };
      const enc = new TextEncoder();
      const shaHex = async (s) => {
        const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
        return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
      };
      const hmacHex = async (secret, msg) => {
        const key = await crypto.subtle.importKey(
          "raw",
          enc.encode(secret),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"]
        );
        const buf = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
        return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
      };
      const normChat = (raw) => {
        const c = String(raw || "").trim().replace(/\/+$/, "");
        if (!c || (!c.startsWith("https://") && !c.startsWith("http://"))) return "";
        return c.endsWith("/chat") ? c : `${c}/chat`;
      };
      const isLan = (raw) => /^http:\/\/(?!127\.0\.0\.1(?::|\/|$)|localhost(?::|\/|$))/i.test(String(raw || "").trim());
      const curNorm = normChat(currentEndpoint) || String(currentEndpoint || "").trim().replace(/\/+$/, "");
      let knownLan = isLan(lanEndpoint) ? normChat(lanEndpoint) : isLan(curNorm) ? curNorm : "";
      let liveLanFallback = "";
      const authHeaders = cleanTok ? { Authorization: `Bearer ${cleanTok}` } : {};

      const tryLanProbe = async (candLan) => {
        const nl = isLan(candLan) ? normChat(candLan) : "";
        if (!nl) return null;
        const base = nl.replace(/\/chat\/?$/, "").replace(/\/+$/, "");
        const probe = await this._proxyFetchOnce(`${base}/health`, { method: "GET", headers: authHeaders });
        if (!probe?.ok) return null;
        let data = null;
        try { data = JSON.parse(probe.text || "{}"); } catch {}
        if (isLan(data?.lanEndpointUrl)) knownLan = normChat(data.lanEndpointUrl);
        else knownLan = nl;
        liveLanFallback = knownLan;
        const pub = normChat(data?.publicEndpointUrl || "");
        if (pub.startsWith("https://") && (pub !== curNorm || data?.tunnelStatus === "live")) {
          const pubBase = pub.replace(/\/chat\/?$/, "").replace(/\/+$/, "");
          const pubProbe = await this._proxyFetchOnce(`${pubBase}/health`, { method: "GET", headers: authHeaders });
          if (pubProbe?.ok) return { ok: true, url: pub, lanUrl: knownLan, changed: pub !== curNorm };
        }
        return null;
      };

      if (knownLan) {
        const viaLan = await tryLanProbe(knownLan);
        if (viaLan) return viaLan;
      }

      const topic = `atmsync-${(await shaHex(`atmosphere-tunnel-beacon-v1:${cleanTok}`)).slice(0, 24)}`;

      const pollOnce = async () => {
        const res = await this._proxyFetchOnce(`https://ntfy.sh/${topic}/json?poll=1&since=all`, {
          method: "GET",
          headers: { Accept: "application/x-ndjson" },
        });
        if (!res?.ok || !res.text) return null;
        const now = Date.now();
        const valid = [];
        for (const line of res.text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const env = JSON.parse(trimmed);
            if (env?.event !== "message" || !env.message) continue;
            const payload = JSON.parse(String(env.message));
            const u = normChat(payload?.url || "");
            const ts = Number(payload?.ts || 0);
            const sig = String(payload?.sig || "").trim().toLowerCase();
            if (!u.startsWith("https://") || !ts || !sig) continue;
            if (Math.abs(now - ts) > 24 * 60 * 60 * 1000) continue;
            if ((await hmacHex(cleanTok, `${u}|${ts}`)) !== sig) continue;
            let verifiedLan = "";
            const rawLan = normChat(payload?.lanUrl || "");
            const rawLanSig = String(payload?.lanSig || "").trim().toLowerCase();
            if (isLan(rawLan) && rawLanSig && (await hmacHex(cleanTok, `${rawLan}|${ts}`)) === rawLanSig) {
              verifiedLan = rawLan;
            }
            valid.push({ url: u, lanUrl: verifiedLan, ts });
          } catch {}
        }
        if (!valid.length) return null;
        valid.sort((a, b) => b.ts - a.ts);
        const newestLan = valid.find((v) => v.lanUrl)?.lanUrl || "";
        if (newestLan && newestLan !== knownLan) {
          const viaBeaconLan = await tryLanProbe(newestLan);
          if (viaBeaconLan) return viaBeaconLan;
        }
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
        for (const item of [...freshDiff, ...sameList]) {
          const cand = item.url;
          const base = cand.replace(/\/chat\/?$/, "").replace(/\/+$/, "");
          let probe = await this._proxyFetchOnce(`${base}/health`, { method: "GET", headers: authHeaders });
          if (!probe?.ok && cand !== curNorm && Math.abs(now - item.ts) < 120000) {
            await new Promise((r) => setTimeout(r, 1500));
            probe = await this._proxyFetchOnce(`${base}/health`, { method: "GET", headers: authHeaders });
          }
          if (probe?.ok) {
            return { ok: true, url: cand, lanUrl: item.lanUrl || knownLan || null, changed: cand !== curNorm };
          }
        }
        return null;
      };

      const first = await pollOnce();
      if (first) return first;
      if (liveLanFallback) {
        return { ok: true, url: liveLanFallback, lanUrl: knownLan || liveLanFallback, changed: liveLanFallback !== curNorm };
      }
      if (waitRetry) {
        for (const delayMs of [2200, 3200, 4500]) {
          await new Promise((r) => setTimeout(r, delayMs));
          if (knownLan) {
            const viaLanRetry = await tryLanProbe(knownLan);
            if (viaLanRetry) return viaLanRetry;
          }
          const next = await pollOnce();
          if (next) return next;
          if (liveLanFallback) {
            return { ok: true, url: liveLanFallback, lanUrl: knownLan || liveLanFallback, changed: liveLanFallback !== curNorm };
          }
        }
      }
      return { ok: false, url: null, lanUrl: knownLan || null, changed: false };
    }

    async _discoverLiveTunnelEndpoint(waitRetry = false) {
      if (this.config?.adapter !== "http") return { ok: false, url: null, changed: false };
      const token = String(this.config?.apiKey || "").trim();
      const curEp = String(this.config?.endpointUrl || "").trim();
      const lanEp = String(this.config?.lanEndpointUrl || "").trim();
      if (!token || !curEp || /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(curEp)) {
        return { ok: false, url: null, changed: false };
      }
      if (!waitRetry && Date.now() - (this._lastTunnelRecoverFailAt || 0) < 8000) {
        return { ok: false, url: null, changed: false };
      }
      if (this._tunnelRecoverPromise) return this._tunnelRecoverPromise;

      const task = (async () => {
        let res = null;
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          try {
            res = await chrome.runtime.sendMessage({
              type: "AG_DISCOVER_TUNNEL_BEACON",
              token,
              currentEndpoint: curEp,
              lanEndpoint: lanEp,
              waitRetry: Boolean(waitRetry),
            });
          } catch {
            res = null;
          }
        }
        if (!res || typeof res.ok !== "boolean") {
          res = await this._discoverTunnelBeaconDirect(token, curEp, waitRetry, lanEp);
        }
        if (res?.lanUrl && res.lanUrl !== this.config.lanEndpointUrl) {
          this.config.lanEndpointUrl = res.lanUrl;
          this.storage.set({ agConfig: this.config }).catch(() => {});
        }
        if (res?.ok && res.url) {
          this._lastTunnelRecoverFailAt = 0;
          const prevBase = this._nodeBaseUrl();
          if (res.url !== this.config.endpointUrl) {
            this.config.endpointUrl = res.url;
            if (res.lanUrl) this.config.lanEndpointUrl = res.lanUrl;
            if (this.els?.endpointInput) this.els.endpointInput.value = res.url;
            this.storage.set({ agConfig: this.config }).catch(() => {});
            const nextBase = this._nodeBaseUrl();
            if (prevBase && nextBase && prevBase !== nextBase) {
              for (const k of Array.from(this._imageCache.keys())) {
                if (k.startsWith(prevBase)) this._imageCache.delete(k);
              }
            }
            this._onNodeConnectionChanged();
            this._refreshModels().catch(() => {});
            this._showToast?.("Reconnected to updated node tunnel");
          }
          return { ok: true, url: res.url, lanUrl: res.lanUrl || null, changed: Boolean(res.changed) };
        }
        this._lastTunnelRecoverFailAt = Date.now();
        return { ok: false, url: null, changed: false };
      })().finally(() => {
        if (this._tunnelRecoverPromise === task) this._tunnelRecoverPromise = null;
      });
      this._tunnelRecoverPromise = task;
      return task;
    }

    async _proxyFetchOnce(url, options = {}) {
      const method = options.method || "GET";
      const headers = { ...(options.headers || {}) };
      if (this.authSession?.sessionToken && !headers["X-Atmosphere-Session"] && (headers["Authorization"] || headers["authorization"])) {
        headers["X-Atmosphere-Session"] = this.authSession.sessionToken;
      }
      const body = options.body;
      const redirect = options.redirect || "follow";
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await chrome.runtime.sendMessage({
              type: "AG_PROXY_FETCH",
              url,
              method,
              headers,
              body,
              redirect,
            });
            if (res && typeof res.status === "number") return res;
          } catch (err) {
            const msg = String(err?.message || err || "");
            if (/Extension context invalidated/i.test(msg)) {
              return {
                ok: false,
                status: 0,
                text: "",
                location: "",
                finalUrl: "",
                error: "Extension updated — refresh this tab to reconnect.",
              };
            }
          }
          if (attempt === 0) await new Promise((r) => setTimeout(r, 120));
        }
      }
      try {
        const res = await fetch(url, { method, headers, body, redirect });
        const text = await res.text();
        return {
          ok: res.ok,
          status: res.status,
          contentType: res.headers.get("content-type") || "",
          location: res.headers.get("location") || "",
          finalUrl: res.url || "",
          text,
          error: res.ok ? null : `HTTP ${res.status}: ${text.slice(0, 200)}`,
        };
      } catch (err) {
        return { ok: false, status: 0, text: "", location: "", finalUrl: "", error: err.message || String(err) };
      }
    }

    async _proxyFetch(url, options = {}) {
      const res = await this._proxyFetchOnce(url, options);
      if (res?.ok || options._noTunnelRecover) return res;
      const base = this._nodeBaseUrl();
      if (base && typeof url === "string" && url.startsWith(base) && this._isTunnelDropResult(res)) {
        const is1033 = res.status === 530 || /Error\s*1033|error-1033/i.test(`${res.error || ""} ${res.text || ""}`);
        const isQuickTunnelUrl = /\.trycloudflare\.com\b/i.test(base);
        const rec = await this._discoverLiveTunnelEndpoint(is1033 || (isQuickTunnelUrl && res.status === 0));
        if (rec?.ok && rec.url) {
          const newBase = this._nodeBaseUrl();
          if (newBase) {
            const rewritten = `${newBase}${url.slice(base.length)}`;
            return this._proxyFetchOnce(rewritten, options);
          }
        }
        if (is1033) {
          return {
            ...res,
            error: "Cloudflare Tunnel offline (Error 1033) — make sure Atmosphere is running on your phone and retry.",
          };
        }
        if (isQuickTunnelUrl && res.status === 0) {
          return {
            ...res,
            error: "Could not reach Atmosphere node (tunnel rotated after update or phone offline) — open Atmosphere on your phone and retry.",
          };
        }
      }
      return res;
    }

    async _proxyFetchMedia(url) {
      if (!url) return null;
      if (this._imageCache.has(url)) return this._imageCache.get(url);
      if (this._imageInflight.has(url)) return this._imageInflight.get(url);
      const task = (async () => {
        const headers = {};
        if (this.config?.apiKey && this._nodeBaseUrl() && url.startsWith(this._nodeBaseUrl())) {
          headers.Authorization = `Bearer ${this.config.apiKey}`;
        }
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          try {
            const res = await chrome.runtime.sendMessage({
              type: "AG_PROXY_FETCH",
              url,
              method: "GET",
              headers,
              responseType: "dataUrl",
            });
            if (res?.ok && res.dataUrl && res.dataUrl.startsWith("data:")) {
              this._imageCache.set(url, res.dataUrl);
              return res.dataUrl;
            }
          } catch {}
        }
        try {
          const res = await fetch(url, { method: "GET", headers });
          if (!res.ok) return null;
          const blob = await res.blob();
          const dataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
          });
          if (dataUrl) this._imageCache.set(url, dataUrl);
          return dataUrl;
        } catch {
          return null;
        }
      })().finally(() => {
        this._imageInflight.delete(url);
      });
      this._imageInflight.set(url, task);
      return task;
    }

    async _fetchMediaBlobUrl(url) {
      if (!url) return null;
      if (url.startsWith("blob:") || url.startsWith("data:")) return url;
      if (this._mediaBlobCache.has(url)) return this._mediaBlobCache.get(url);
      if (this._mediaBlobInflight.has(url)) return this._mediaBlobInflight.get(url);
      const task = (async () => {
        const headers = {};
        if (this.config?.apiKey && this._nodeBaseUrl() && url.startsWith(this._nodeBaseUrl())) {
          headers.Authorization = `Bearer ${this.config.apiKey}`;
        }
        // Direct fetch -> Blob URL works in extension side-panel/full-page with host_permissions
        // (zero base64 overhead, no message size cap, instant seeking for audio & video)
        try {
          const res = await fetch(url, { method: "GET", headers, cache: "no-store" });
          if (res.ok) {
            const blob = await res.blob();
            if (blob && blob.size > 0) {
              const objUrl = URL.createObjectURL(blob);
              this._mediaBlobCache.set(url, objUrl);
              return objUrl;
            }
          }
        } catch {}
        // Fallback for content-script contexts (mixed content / CORS): fetch via background worker
        try {
          const dataUrl = await this._proxyFetchMedia(url);
          if (dataUrl) {
            try {
              const r2 = await fetch(dataUrl);
              const blob = await r2.blob();
              if (blob && blob.size > 0) {
                const objUrl = URL.createObjectURL(blob);
                this._mediaBlobCache.set(url, objUrl);
                return objUrl;
              }
            } catch {
              return dataUrl;
            }
          }
        } catch {}
        return null;
      })().finally(() => {
        this._mediaBlobInflight.delete(url);
      });
      this._mediaBlobInflight.set(url, task);
      return task;
    }

    _hydrateInlineImages() {
      const box = this.els?.messages;
      if (!box) return;
      const imgs = box.querySelectorAll("img.ag-md-img");
      for (const img of imgs) {
        if (img.dataset.agImgBound === "1") continue;
        img.dataset.agImgBound = "1";
        const showErr = () => {
          img.classList.remove("ag-img-loading");
          img.classList.add("ag-img-failed");
          const wrap = img.closest(".ag-md-img-wrap");
          if (wrap && !wrap.querySelector(".ag-md-img-error")) {
            const chip = document.createElement("div");
            chip.className = "ag-md-img-error";
            chip.innerHTML = `<span class="ag-ft-glyph" style="--ft-color:#f472b6">IMG</span><span>${escapeHtml(img.alt || "Image unavailable")}</span>`;
            wrap.appendChild(chip);
          }
        };
        const tryCandidates = async (urls) => {
          for (const u of urls) {
            const dataUrl = await this._proxyFetchMedia(u);
            if (dataUrl) {
              img.src = dataUrl;
              img.classList.remove("ag-img-loading", "ag-img-failed");
              return true;
            }
          }
          showErr();
          return false;
        };

        const proxySrc = img.dataset.proxySrc;
        let fallbacks = [];
        try {
          if (img.dataset.imgFallbacks) fallbacks = JSON.parse(img.dataset.imgFallbacks);
        } catch {}

        if (proxySrc) {
          const allUrls = [proxySrc, ...fallbacks];
          const cached = allUrls.find((u) => this._imageCache.has(u));
          if (cached) {
            img.src = this._imageCache.get(cached);
            img.classList.remove("ag-img-loading");
          } else {
            tryCandidates(allUrls);
          }
        } else {
          img.addEventListener("error", () => {
            const pf = img.dataset.proxyFallback;
            if (pf && !img.dataset.agProxyRetried) {
              img.dataset.agProxyRetried = "1";
              tryCandidates([pf, ...fallbacks]);
            } else {
              showErr();
            }
          });
        }
      }

      this._bindAudioPillsIn(box);
    }

    _bindAudioPillsIn(container) {
      if (!container) return;
      const audioPills = container.querySelectorAll(".ag-audio-pill");
      for (const pill of audioPills) {
        if (pill.dataset.agAudioBound === "1") continue;
        pill.dataset.agAudioBound = "1";
        const playBtn = pill.querySelector(".ag-audio-play");
        const playIcon = pill.querySelector(".ag-audio-icon-play");
        const pauseIcon = pill.querySelector(".ag-audio-icon-pause");
        const timeEl = pill.querySelector(".ag-audio-time");
        const track = pill.querySelector(".ag-audio-track");
        const bulb = pill.querySelector(".ag-audio-bulb");
        const bars = Array.from(pill.querySelectorAll(".ag-audio-bar"));
        const primarySrc = pill.dataset.audioSrc || "";
        let fallbacks = [];
        try {
          if (pill.dataset.audioFallbacks) fallbacks = JSON.parse(pill.dataset.audioFallbacks);
        } catch {}
        const allUrls = [primarySrc, ...fallbacks].filter(Boolean);

        const audio = new Audio();
        audio.preload = "metadata";
        audio.volume = this._effectiveMediaVolume();
        audio.muted = Boolean(this.config?.mediaMuted);
        let resolvedSrc = "";
        let loadingPromise = null;
        let scrubbing = false;

        const fmtSec = (sec) => {
          if (!Number.isFinite(sec) || sec < 0) return "0:00";
          const m = Math.floor(sec / 60);
          const s = Math.floor(sec % 60);
          return `${m}:${String(s).padStart(2, "0")}`;
        };

        const syncProgress = (forceFrac = null) => {
          const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
          const frac = forceFrac !== null
            ? Math.max(0, Math.min(1, forceFrac))
            : (dur > 0 ? Math.max(0, Math.min(1, audio.currentTime / dur)) : 0);
          const pct = (frac * 100).toFixed(2);
          if (bulb) bulb.style.left = `${pct}%`;
          if (track) track.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
          const activeCount = Math.round(frac * bars.length);
          bars.forEach((b, i) => b.classList.toggle("is-played", i < activeCount));
          if (timeEl) {
            const cur = dur > 0 ? frac * dur : audio.currentTime;
            timeEl.textContent = `${fmtSec(cur)} / ${fmtSec(dur)}`;
          }
        };

        const setPlayingUi = (playing) => {
          if (playIcon) playIcon.style.display = playing ? "none" : "";
          if (pauseIcon) pauseIcon.style.display = playing ? "" : "none";
          pill.classList.toggle("is-playing", playing);
        };

        const loadAudioSrc = async (forceReload = false) => {
          if (resolvedSrc && !forceReload && !audio.error) return resolvedSrc;
          if (loadingPromise && !forceReload) return loadingPromise;
          if (forceReload) {
            resolvedSrc = "";
            loadingPromise = null;
          }
          loadingPromise = (async () => {
            for (const u of allUrls) {
              const canStreamDirect = this.fullPage || (/^https?:\/\//i.test(u) && !u.includes("localhost") && !u.includes("127.0.0.1"));
              if (canStreamDirect) {
                resolvedSrc = u;
                audio.src = u;
                audio.load();
                return u;
              }
              const blobUrl = await this._fetchMediaBlobUrl(u);
              if (blobUrl) {
                resolvedSrc = blobUrl;
                audio.src = blobUrl;
                audio.load();
                return blobUrl;
              }
              const dataUrl = await this._proxyFetchMedia(u);
              if (dataUrl) {
                resolvedSrc = dataUrl;
                audio.src = dataUrl;
                audio.load();
                return dataUrl;
              }
            }
            // Final direct URL attempt (e.g. public HTTPS stream)
            const direct = allUrls.find((u) => /^https?:\/\//i.test(u));
            if (direct) {
              resolvedSrc = direct;
              audio.src = direct;
              audio.load();
              return direct;
            }
            return "";
          })().finally(() => {
            loadingPromise = null;
          });
          return loadingPromise;
        };

        const tryPlayWithFallback = async () => {
          if (timeEl && !resolvedSrc) timeEl.textContent = "Loading…";
          let src = await loadAudioSrc(Boolean(audio.error));
          if (!src) {
            if (timeEl) timeEl.textContent = "Audio unavailable";
            return false;
          }
          audio.volume = this._effectiveMediaVolume();
          audio.muted = Boolean(this.config?.mediaMuted);
          try {
            await audio.play();
            return true;
          } catch {
            // Try fallback formats (dataUrl / direct URL) if blob or first source failed to play
            for (const u of allUrls) {
              const altSources = [];
              const dataUrl = await this._proxyFetchMedia(u);
              if (dataUrl && dataUrl !== src) altSources.push(dataUrl);
              if (/^https?:\/\//i.test(u) && u !== src) altSources.push(u);
              for (const alt of altSources) {
                try {
                  resolvedSrc = alt;
                  audio.src = alt;
                  audio.load();
                  audio.volume = this._effectiveMediaVolume();
                  audio.muted = Boolean(this.config?.mediaMuted);
                  await audio.play();
                  return true;
                } catch {}
              }
            }
            resolvedSrc = "";
            if (timeEl) timeEl.textContent = "Playback failed";
            return false;
          }
        };

        // Preload metadata via Blob cache so duration displays and play is instant
        if (allUrls.length) {
          loadAudioSrc(false).catch(() => {});
        }

        audio.addEventListener("error", () => {
          resolvedSrc = "";
          setPlayingUi(false);
        });
        audio.addEventListener("loadedmetadata", () => syncProgress());
        audio.addEventListener("timeupdate", () => { if (!scrubbing) syncProgress(); });
        audio.addEventListener("ended", () => {
          setPlayingUi(false);
          syncProgress(0);
          audio.currentTime = 0;
        });
        audio.addEventListener("pause", () => setPlayingUi(false));
        audio.addEventListener("play", () => {
          audio.volume = this._effectiveMediaVolume();
          audio.muted = Boolean(this.config?.mediaMuted);
          // Pause other playing audio pills and videos inside slide-out
          for (const other of this.rootEl?.querySelectorAll(".ag-audio-pill.is-playing") || []) {
            if (other !== pill && other._agAudio && !other._agAudio.paused) {
              other._agAudio.pause();
            }
          }
          for (const vid of this.rootEl?.querySelectorAll("video") || []) {
            if (vid.id !== "agQrVideo" && !vid.paused) vid.pause();
          }
          if (this._player?.audio && !this._player.audio.paused) {
            try { this._player.audio.pause(); } catch {}
          }
          setPlayingUi(true);
        });
        pill._agAudio = audio;

        playBtn?.addEventListener("click", async (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (audio.paused) {
            await tryPlayWithFallback();
          } else {
            audio.pause();
          }
        });

        const fracFromClientX = (clientX) => {
          const rect = track.getBoundingClientRect();
          if (!rect.width) return 0;
          return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        };

        track?.addEventListener("pointerdown", async (e) => {
          e.preventDefault();
          e.stopPropagation();
          scrubbing = true;
          track.classList.add("is-scrubbing");
          try { track.setPointerCapture(e.pointerId); } catch {}
          await loadAudioSrc(false);
          const frac = fracFromClientX(e.clientX);
          syncProgress(frac);
        });

        track?.addEventListener("pointermove", (e) => {
          if (!scrubbing) return;
          const frac = fracFromClientX(e.clientX);
          syncProgress(frac);
        });

        const endScrub = (e) => {
          if (!scrubbing) return;
          scrubbing = false;
          track.classList.remove("is-scrubbing");
          try { track.releasePointerCapture(e.pointerId); } catch {}
          const frac = fracFromClientX(e.clientX);
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            audio.currentTime = frac * audio.duration;
          }
          syncProgress(frac);
        };
        track?.addEventListener("pointerup", endScrub);
        track?.addEventListener("pointercancel", endScrub);
      }

      const videoCards = container.querySelectorAll(".ag-video-card");
      for (const card of videoCards) {
        if (card.dataset.agVideoBound === "1") continue;
        card.dataset.agVideoBound = "1";
        const video = card.querySelector("video.ag-video-el");
        const primarySrc = card.dataset.videoSrc || "";
        let fallbacks = [];
        try {
          if (card.dataset.videoFallbacks) fallbacks = JSON.parse(card.dataset.videoFallbacks);
        } catch {}
        const allUrls = [primarySrc, ...fallbacks].filter(Boolean);
        if (video && allUrls.length) {
          video.volume = this._effectiveMediaVolume();
          video.muted = Boolean(this.config?.mediaMuted);
          video.addEventListener("play", () => {
            video.volume = this._effectiveMediaVolume();
            video.muted = Boolean(this.config?.mediaMuted);
            if (this._player?.audio && !this._player.audio.paused) {
              try { this._player.audio.pause(); } catch {}
            }
          });
          const direct = allUrls.find((u) => this.fullPage || (/^https?:\/\//i.test(u) && !u.includes("localhost") && !u.includes("127.0.0.1")));
          if (direct) {
            video.src = direct;
          } else {
            (async () => {
              for (const u of allUrls) {
                const dataUrl = await this._proxyFetchMedia(u);
                if (dataUrl) {
                  video.src = dataUrl;
                  break;
                }
              }
            })();
          }
        }
      }
    }

    _openImageLightbox(src, alt = "Image", originalHref = "") {
      if (!this.rootEl || !src) return;
      const existing = this.rootEl.querySelector(".ag-lightbox");
      if (existing) existing.remove();
      const overlay = document.createElement("div");
      overlay.className = "ag-lightbox";
      const safeName = String(alt || "image").replace(/[^a-zA-Z0-9._-]+/g, "_") || "image";
      const canOpenTab = /^https?:\/\//i.test(originalHref);
      overlay.innerHTML =
        `<div class="ag-lightbox-bar">` +
        `<span class="ag-lightbox-title">${escapeHtml(alt || "Image")}</span>` +
        `<div class="ag-lightbox-actions">` +
        `<span class="ag-lightbox-zoom">100%</span>` +
        `<button type="button" class="ag-lightbox-btn ag-lightbox-reset" title="Reset zoom">1:1</button>` +
        `<a class="ag-lightbox-btn" href="${escapeHtml(src)}" download="${escapeHtml(safeName)}">Save</a>` +
        (canOpenTab
          ? `<a class="ag-lightbox-btn" href="${escapeHtml(originalHref)}" target="_blank" rel="noopener noreferrer">Open</a>`
          : "") +
        `<button type="button" class="ag-lightbox-btn ag-lightbox-close" aria-label="Close">&times;</button>` +
        `</div></div>` +
        `<div class="ag-lightbox-stage"><img class="ag-lightbox-img" src="${escapeHtml(src)}" alt="${escapeHtml(alt || "Image")}" draggable="false" /></div>`;

      const stage = overlay.querySelector(".ag-lightbox-stage");
      const img = overlay.querySelector(".ag-lightbox-img");
      const zoomBadge = overlay.querySelector(".ag-lightbox-zoom");
      const resetBtn = overlay.querySelector(".ag-lightbox-reset");

      let scale = 1;
      let tx = 0;
      let ty = 0;
      let dragging = false;
      let dragStartX = 0;
      let dragStartY = 0;
      let dragOrigX = 0;
      let dragOrigY = 0;

      const applyTransform = () => {
        if (scale <= 1) {
          tx = 0;
          ty = 0;
        }
        img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
        img.style.cursor = scale > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in";
        if (zoomBadge) zoomBadge.textContent = `${Math.round(scale * 100)}%`;
      };

      const resetZoom = () => {
        scale = 1;
        tx = 0;
        ty = 0;
        applyTransform();
      };

      stage.addEventListener("wheel", (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
        const nextScale = Math.max(0.25, Math.min(8, scale * factor));
        scale = nextScale;
        applyTransform();
      }, { passive: false });

      img.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        if (scale !== 1) {
          resetZoom();
        } else {
          scale = 2;
          applyTransform();
        }
      });

      img.addEventListener("pointerdown", (e) => {
        if (scale <= 1) return;
        e.preventDefault();
        dragging = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragOrigX = tx;
        dragOrigY = ty;
        try { img.setPointerCapture(e.pointerId); } catch {}
        applyTransform();
      });

      img.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        tx = dragOrigX + (e.clientX - dragStartX);
        ty = dragOrigY + (e.clientY - dragStartY);
        applyTransform();
      });

      const stopDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        try { img.releasePointerCapture(e.pointerId); } catch {}
        applyTransform();
      };
      img.addEventListener("pointerup", stopDrag);
      img.addEventListener("pointercancel", stopDrag);

      resetBtn?.addEventListener("click", resetZoom);
      const close = () => {
        overlay.remove();
        document.removeEventListener("keydown", onKey, true);
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          close();
        }
      };
      overlay.addEventListener("click", (ev) => {
        if (ev.target === overlay || ev.target.classList.contains("ag-lightbox-stage") || ev.target.closest(".ag-lightbox-close")) {
          close();
        }
      });
      document.addEventListener("keydown", onKey, true);
      this.rootEl.appendChild(overlay);
    }

    _generateCleanCode6() {
      const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
      const bytes = new Uint8Array(6);
      if (typeof crypto !== "undefined" && crypto.getRandomValues) {
        crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      let out = "";
      for (let i = 0; i < 6; i++) out += alphabet[bytes[i] % alphabet.length];
      return out;
    }

    _extractShortSlug(shortUrl) {
      const s = String(shortUrl || "").trim();
      const m = s.match(/^https?:\/\/(?:www\.)?(spoo\.me|dpaste\.org|is\.gd|da\.gd)\/([A-Za-z0-9_-]{1,12})\/?$/i);
      if (!m) return null;
      const provider = m[1].toLowerCase();
      const code = m[2];
      return { provider, code, shortUrl: `${provider}/${code}`, fullUrl: `https://${provider}/${code}` };
    }

    async _redeemPairTicketUrl(ticketUrl) {
      const clean = String(ticketUrl || "").trim().replace(/[).,;]+$/, "");
      const sep = clean.includes("?") ? "&" : "?";
      const target = `${clean}${sep}format=json`;
      let res = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, 1600));
        }
        res = await this._proxyFetch(target, {
          method: "GET",
          headers: { Accept: "application/json" },
          _noTunnelRecover: true,
        });
        if (res?.ok || res?.status === 410) break;
        const transient = !res || res.status === 0 || res.status === 530 || res.status === 502 || res.status === 503 || res.status === 504;
        if (!transient) break;
      }
      if (res?.status === 410) {
        throw new Error("Pairing code expired or already used");
      }
      if (!res?.ok) {
        throw new Error(res?.error || `Could not redeem ticket (HTTP ${res?.status || 0})`);
      }
      const data = JSON.parse(res.text || "{}");
      const url = data.url || data.endpointUrl;
      const token = data.token || data.apiKey || "";
      const lanUrl = data.lanUrl || data.lanEndpointUrl || "";
      if (url && /^https?:\/\//i.test(url)) return { url, token, lanUrl };
      throw new Error("Invalid pairing ticket response");
    }

    async _expandShortCode(provider, slug) {
      const lower = String(slug || "").toLowerCase();
      const targetRe = /^(https?:\/\/|(?:atm|ag)pair:\/\/)/i;

      if (!provider || provider === "spoo.me") {
        const candidates = slug !== lower ? [slug, lower] : [slug];
        for (const cand of candidates) {
          const res = await this._proxyFetch(`https://spoo.me/stats/${encodeURIComponent(cand)}`, {
            method: "POST",
            headers: { Accept: "application/json" },
          });
          if (res.ok && res.text) {
            try {
              const data = JSON.parse(res.text);
              if (data.url && targetRe.test(data.url)) return data.url;
            } catch {}
          }
          // Fallback: resolve HTTP 302 redirect directly via follow + Accept: application/json
          const redirRes = await this._proxyFetch(`https://spoo.me/${encodeURIComponent(cand)}`, {
            method: "GET",
            headers: { Accept: "application/json" },
            redirect: "follow",
            _noTunnelRecover: true,
          });
          if (redirRes.ok && redirRes.text && redirRes.text.trim().startsWith("{")) {
            try {
              const pData = JSON.parse(redirRes.text);
              const pUrl = pData.url || pData.endpointUrl;
              const pTok = pData.token || pData.apiKey || "";
              if (pUrl && /^https?:\/\//i.test(pUrl)) {
                return `atmpair://${btoa(JSON.stringify({ url: pUrl, token: pTok }))}`;
              }
            } catch {}
          }
          if (redirRes.location && targetRe.test(redirRes.location)) return redirRes.location;
          if (redirRes.finalUrl && !/spoo\.me/i.test(redirRes.finalUrl) && targetRe.test(redirRes.finalUrl)) {
            return redirRes.finalUrl;
          }
        }
      }

      if (!provider || provider === "ntfy.sh" || provider === "spoo.me") {
        const topics = [`atmpair-${encodeURIComponent(lower)}`, `agpair-${encodeURIComponent(lower)}`];
        const pollTopics = async () => {
          for (const topic of topics) {
            const res = await this._proxyFetch(
              `https://ntfy.sh/${topic}/json?poll=1&since=all`,
              { method: "GET", headers: { Accept: "application/x-ndjson" } }
            );
            if (res.ok && res.text) {
              let latest = null;
              for (const line of res.text.split("\n")) {
                const t = line.trim();
                if (!t.startsWith("{")) continue;
                try {
                  const obj = JSON.parse(t);
                  if (obj.event === "message") {
                    const msg = String(obj.message || "").trim();
                    if (targetRe.test(msg)) latest = msg;
                  }
                } catch {}
              }
              if (latest) return latest;
            }
          }
          return null;
        };
        const firstHit = await pollTopics();
        if (firstHit) return firstHit;
        // ntfy.sh flushes its message cache asynchronously (~1s after POST); retry once for brand-new codes
        await new Promise((r) => setTimeout(r, 1300));
        const retryHit = await pollTopics();
        if (retryHit) return retryHit;
      }

      if (!provider || provider === "dpaste.org") {
        const res = await this._proxyFetch(`https://dpaste.org/${encodeURIComponent(slug)}/raw`, {
          method: "GET",
        });
        const expanded = String(res.text || "").trim().split("\n")[0]?.trim() || "";
        if (res.ok && targetRe.test(expanded)) return expanded;
      }

      if (!provider || provider === "is.gd") {
        const res = await this._proxyFetch(
          `https://is.gd/forward.php?format=json&shorturl=${encodeURIComponent(slug)}`,
          { method: "GET", headers: { Accept: "application/json" } }
        );
        if (res.ok && res.text) {
          try {
            const data = JSON.parse(res.text);
            if (data.url && targetRe.test(data.url)) return data.url;
          } catch {}
        }
      }

      if (!provider || provider === "da.gd") {
        const res = await this._proxyFetch(`https://da.gd/coshorten/${encodeURIComponent(slug)}`, {
          method: "GET",
        });
        const expanded = String(res.text || "").trim();
        if (res.ok && targetRe.test(expanded)) return expanded;
      }

      return null;
    }

    async _resolveShortPair(raw) {
      const s = String(raw || "").trim();
      if (!s) return null;

      // 1. Direct /p/<ticketId> URL
      const ticketMatch = s.match(/https?:\/\/[^\s"'<>]+\/p\/[A-Za-z0-9_-]{6,32}/i);
      if (ticketMatch) {
        return await this._redeemPairTicketUrl(ticketMatch[0]);
      }

      // 2. Short URL (spoo.me/<code>, dpaste.org/<code>, is.gd/<code>, da.gd/<code>), hint text, or bare 4-6 char code
      let provider = null;
      let slug = null;
      const spooMatch = s.match(/(?:https?:\/\/)?(?:www\.)?spoo\.me\/([A-Za-z0-9_-]{1,12})/i);
      const dpasteMatch = s.match(/(?:https?:\/\/)?(?:www\.)?dpaste\.org\/([A-Za-z0-9_-]{1,12})/i);
      const isGdMatch = s.match(/(?:https?:\/\/)?(?:www\.)?is\.gd\/([A-Za-z0-9_-]{1,12})/i);
      const daGdMatch = s.match(/(?:https?:\/\/)?(?:www\.)?da\.gd\/([A-Za-z0-9_-]{1,12})/i);
      const hintCodeMatch = s.match(/(?:pair\s*code\s*:|wi-fi\s*code\s*[·:-]\s*(?:type\s+)?|type(?:\s+code)?\s+)\s*([A-Za-z0-9]{4,6})\b/i);
      const bareMatch = s.match(/^([A-Za-z0-9]{4,6})$/);
      if (spooMatch) {
        provider = "spoo.me";
        slug = spooMatch[1];
      } else if (dpasteMatch) {
        provider = "dpaste.org";
        slug = dpasteMatch[1];
      } else if (isGdMatch) {
        provider = "is.gd";
        slug = isGdMatch[1];
      } else if (daGdMatch) {
        provider = "da.gd";
        slug = daGdMatch[1];
      } else if (bareMatch) {
        slug = bareMatch[1];
      } else if (hintCodeMatch) {
        slug = hintCodeMatch[1];
      } else {
        return null;
      }

      const expanded = await this._expandShortCode(provider, slug);
      if (!expanded) {
        throw new Error(`Short code "${slug}" not found or expired`);
      }
      const offline = this._parsePairPayload(expanded);
      if (offline) return offline;
      if (/\/p\/[A-Za-z0-9_-]{6,32}/i.test(expanded)) {
        return await this._redeemPairTicketUrl(expanded);
      }
      throw new Error("Short link does not point to an Atmosphere World");
    }

    async _copyActiveShortText(kind) {
      const info = this._activeShortPair;
      if (!info) return;
      const text = kind === "url" && info.fullUrl ? info.fullUrl : info.code;
      try {
        await navigator.clipboard.writeText(text);
        this.els.settingsStatus.textContent =
          kind === "url" && info.fullUrl ? `Copied ${info.shortUrl}` : `Copied code ${info.code}`;
        this.els.settingsStatus.classList.remove("ag-error");
      } catch {
        this.els.settingsStatus.textContent = "Select code above to copy";
        this.els.settingsStatus.classList.add("ag-error");
      }
    }

    async _generateActiveShortCode() {
      const payload = this._buildActivePairPayload();
      if (!payload) {
        this.els.settingsStatus.textContent = "Set an active HTTP World Endpoint first";
        this.els.settingsStatus.classList.add("ag-error");
        return;
      }

      const cacheKey = `${payload.endpoint}|${payload.token}`;
      const now = Date.now();
      const cached = this._shortPairCache?.[cacheKey];
      const boxVisible = this.els.shareShortBox && !this.els.shareShortBox.hidden;
      if (cached && now - cached.createdAt < 10 * 60 * 1000 && (!boxVisible || now - cached.createdAt < 15000)) {
        this._activeShortPair = cached;
        this.els.shareShortCode.textContent = cached.code;
        this.els.shareShortUrl.textContent = cached.shortUrl;
        this.els.shareShortBox.hidden = false;
        await this._copyActiveShortText("code");
        return;
      }

      this.els.shareShortBtn.disabled = true;
      this.els.settingsStatus.textContent = "Creating 6-char code…";
      this.els.settingsStatus.classList.remove("ag-error");

      try {
        // 1. Mint a 15-min single-purpose ticket on the node (keeps permanent token out of relay)
        let targetUrl = payload.url;
        const headers = { "Content-Type": "application/json", Accept: "application/json" };
        if (payload.token) headers.Authorization = `Bearer ${payload.token}`;
        const ticketRes = await this._proxyFetch(`${payload.base}/pair-ticket`, {
          method: "POST",
          headers,
          body: "{}",
        });
        if (ticketRes.ok && ticketRes.text) {
          try {
            const tData = JSON.parse(ticketRes.text);
            if (tData.ticketUrl && /^https?:\/\//i.test(tData.ticketUrl)) {
              targetUrl = tData.ticketUrl;
            }
          } catch {}
        }

        const preferredCode = this._generateCleanCode6();
        const isPrivate = /^https?:\/\/(127\.0\.0\.1|localhost|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
          targetUrl
        );
        let result = null;

        // 2. Primary: spoo.me (works with *.trycloudflare.com & custom domains, <=6-char clickable link)
        if (!isPrivate) {
          for (const alias of [preferredCode, ""]) {
            const form = alias
              ? `url=${encodeURIComponent(targetUrl)}&alias=${encodeURIComponent(alias)}`
              : `url=${encodeURIComponent(targetUrl)}`;
            const spooRes = await this._proxyFetch("https://spoo.me/", {
              method: "POST",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/x-www-form-urlencoded",
              },
              body: form,
            });
            if (spooRes.ok && spooRes.text) {
              try {
                const data = JSON.parse(spooRes.text);
                const parsed = this._extractShortSlug(data.short_url);
                if (parsed && parsed.code.length <= 6) {
                  result = parsed;
                  // Best-effort mirror to ntfy.sh so receivers still resolve even if spoo.me rate-limits
                  this._proxyFetch(`https://ntfy.sh/atmpair-${parsed.code.toLowerCase()}`, {
                    method: "POST",
                    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Cache": "yes" },
                    body: targetUrl,
                  }).catch(() => {});
                  break;
                }
              } catch {}
            }
          }
        }

        // 3. Universal fallback: ntfy.sh (works for Quick Tunnels, Named Tunnels, AND LAN Wi-Fi IPs)
        if (!result) {
          const ntfyRes = await this._proxyFetch(`https://ntfy.sh/atmpair-${preferredCode}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain; charset=utf-8", "X-Cache": "yes" },
            body: targetUrl,
          });
          if (ntfyRes.ok) {
            result = {
              provider: "ntfy.sh",
              code: preferredCode,
              shortUrl: isPrivate ? `Same Wi-Fi code · ${preferredCode}` : `Type code ${preferredCode} (15 min)`,
              fullUrl: "",
            };
          }
        }

        // 4. Secondary fallback: dpaste.org (valid expire value is 3600s)
        if (!result) {
          const dpasteRes = await this._proxyFetch("https://dpaste.org/api/", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: `content=${encodeURIComponent(targetUrl)}&expires=3600&format=url`,
          });
          if (dpasteRes.ok && dpasteRes.text) {
            const parsed = this._extractShortSlug(dpasteRes.text.trim().split("\n")[0]);
            if (parsed && parsed.code.length <= 6) result = parsed;
          }
        }

        if (!result) {
          throw new Error("Pairing relay unreachable — check internet or use QR");
        }

        const entry = { ...result, endpoint: payload.endpoint, createdAt: Date.now() };
        this._shortPairCache = this._shortPairCache || {};
        this._shortPairCache[cacheKey] = entry;
        this._activeShortPair = entry;

        this.els.shareShortCode.textContent = entry.code;
        this.els.shareShortUrl.textContent = entry.shortUrl;
        this.els.shareShortBox.hidden = false;

        try {
          await navigator.clipboard.writeText(entry.code);
          this.els.settingsStatus.textContent = `Code ${entry.code} copied (${entry.shortUrl})`;
        } catch {
          this.els.settingsStatus.textContent = `Code ready: ${entry.code} (${entry.shortUrl})`;
        }
        this.els.settingsStatus.classList.remove("ag-error");
      } catch (err) {
        this.els.settingsStatus.textContent = err.message || "Could not create short code";
        this.els.settingsStatus.classList.add("ag-error");
      } finally {
        this.els.shareShortBtn.disabled = false;
      }
    }

    async _copyActiveNodeShare(kind) {
      const payload = this._buildActivePairPayload();
      if (!payload) {
        this.els.settingsStatus.textContent = "Set an active HTTP World Endpoint first";
        this.els.settingsStatus.classList.add("ag-error");
        return;
      }
      const text = kind === "url" ? payload.url : payload.code;
      try {
        await navigator.clipboard.writeText(text);
        this.els.settingsStatus.textContent =
          kind === "url" ? "Copied /pair# link" : "Copied atmpair:// code";
        this.els.settingsStatus.classList.remove("ag-error");
      } catch {
        this.els.settingsStatus.textContent = "Clipboard blocked — use Show QR";
        this.els.settingsStatus.classList.add("ag-error");
      }
    }

    _toggleShareQr(forceHide = false) {
      const wrap = this.els?.shareQrWrap;
      const btn = this.els?.shareQrBtn;
      const canvas = this.els?.shareQrCanvas;
      if (!wrap || !btn || !canvas) return;

      if (forceHide || !wrap.hidden) {
        wrap.hidden = true;
        btn.textContent = "Show QR";
        return;
      }
      const payload = this._buildActivePairPayload();
      if (!payload) {
        this.els.settingsStatus.textContent = "Set an active HTTP World Endpoint first";
        this.els.settingsStatus.classList.add("ag-error");
        return;
      }
      if (!global.AtmosphereQR || typeof global.AtmosphereQR.renderToCanvas !== "function") {
        this.els.settingsStatus.textContent = "QR generator unavailable — copy atmpair:// instead";
        this.els.settingsStatus.classList.add("ag-error");
        return;
      }
      try {
        global.AtmosphereQR.renderToCanvas(canvas, payload.url, 220, 3);
        wrap.hidden = false;
        btn.textContent = "Hide QR";
        this.els.settingsStatus.textContent = "Active World QR ready to scan";
        this.els.settingsStatus.classList.remove("ag-error");
      } catch (err) {
        this.els.settingsStatus.textContent = `QR error: ${err.message}`;
        this.els.settingsStatus.classList.add("ag-error");
      }
    }

    _downloadActiveNodeQr() {
      const payload = this._buildActivePairPayload();
      if (!payload) {
        this.els.settingsStatus.textContent = "Set an active HTTP World Endpoint first";
        this.els.settingsStatus.classList.add("ag-error");
        return;
      }
      if (!global.AtmosphereQR || typeof global.AtmosphereQR.renderToCanvas !== "function") {
        this.els.settingsStatus.textContent = "QR generator unavailable";
        this.els.settingsStatus.classList.add("ag-error");
        return;
      }
      try {
        const exportCanvas = document.createElement("canvas");
        global.AtmosphereQR.renderToCanvas(exportCanvas, payload.url, 640, 4);
        const link = document.createElement("a");
        link.download = "atmosphere-world-qr.png";
        link.href = exportCanvas.toDataURL("image/png");
        link.click();
        this.els.settingsStatus.textContent = "Downloaded atmosphere-world-qr.png";
        this.els.settingsStatus.classList.remove("ag-error");
      } catch (err) {
        this.els.settingsStatus.textContent = `QR download failed: ${err.message}`;
        this.els.settingsStatus.classList.add("ag-error");
      }
    }

    async _decodeQrImageBlob(file) {
      const loadImg = () =>
        new Promise((resolve, reject) => {
          if (typeof createImageBitmap === "function") {
            createImageBitmap(file)
              .then((bmp) => resolve({ source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close?.() }))
              .catch(() => fallbackImg());
          } else {
            fallbackImg();
          }
          function fallbackImg() {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
              URL.revokeObjectURL(url);
              resolve({ source: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height });
            };
            img.onerror = () => {
              URL.revokeObjectURL(url);
              reject(new Error("Could not read image file"));
            };
            img.src = url;
          }
        });

      const loaded = await loadImg();
      try {
        // 1. Native BarcodeDetector (when available)
        if (typeof window.BarcodeDetector !== "undefined") {
          try {
            const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
            const codes = await detector.detect(loaded.source);
            for (const c of codes) {
              if (c.rawValue) return c.rawValue;
            }
          } catch {}
        }

        // 2. Pure-JS jsQR fallback (works everywhere, including Windows Chrome/Edge)
        // Try multiple scales with white quiet-zone padding so both crisp 640px PNGs and 4K screenshots decode cleanly.
        if (typeof window.jsQR === "function") {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          const maxDim = Math.max(loaded.width, loaded.height);
          const scales = maxDim > 1100 ? [1000 / maxDim, 1, 640 / maxDim] : [1, Math.min(2, 640 / Math.max(1, maxDim))];

          for (const sc of scales) {
            const drawW = Math.max(1, Math.round(loaded.width * sc));
            const drawH = Math.max(1, Math.round(loaded.height * sc));
            const pad = 24;
            canvas.width = drawW + pad * 2;
            canvas.height = drawH + pad * 2;
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(loaded.source, pad, pad, drawW, drawH);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const hit = window.jsQR(imgData.data, imgData.width, imgData.height, {
              inversionAttempts: "attemptBoth",
            });
            if (hit && hit.data) return hit.data;
          }
        }
        return null;
      } finally {
        loaded.close?.();
      }
    }

    async _pairFromQrImage(file) {
      if (!file) return false;
      this.els.settingsStatus.textContent = "Reading QR image…";
      this.els.settingsStatus.classList.remove("ag-error");
      try {
        const decoded = await this._decodeQrImageBlob(file);
        if (!decoded) {
          this.els.settingsStatus.textContent = "No QR code found in image";
          this.els.settingsStatus.classList.add("ag-error");
          return false;
        }
        return await this._applyQuickPair(decoded);
      } catch (err) {
        this.els.settingsStatus.textContent = `QR read error: ${err.message}`;
        this.els.settingsStatus.classList.add("ag-error");
        return false;
      }
    }

    async _refreshTopWorldStatus() {
      const el = this.els?.worldStatus;
      const dot = this.els?.worldDot;
      const pillLabel = this.els?.worldPillLabel;
      const setPill = (name, online) => {
        if (pillLabel) pillLabel.textContent = name;
        if (dot) {
          dot.classList.toggle("is-online", online === true);
          dot.classList.toggle("is-offline", online === false);
        }
      };
      const adapter = this.config?.adapter || "http";
      if (adapter !== "http") {
        const label = adapter === "gemini" ? "Gemini API" : adapter === "openai" ? "OpenAI API" : adapter;
        const busy = Boolean(this.abortController);
        if (el) {
          el.textContent = busy ? "Thinking…" : "Ready";
          el.classList.toggle("is-busy", busy);
        }
        setPill(label, true);
        return;
      }
      const base = this._nodeBaseUrl ? this._nodeBaseUrl() : "";
      if (!base) {
        if (el) {
          el.textContent = "Idle";
          el.classList.remove("is-busy");
        }
        setPill("No World", null);
        return;
      }
      const fallbackHost = base.replace(/^https?:\/\//i, "").split("/")[0].slice(0, 20);
      const localBusy = Boolean(this.abortController);
      try {
        const headers = {};
        if (this.config?.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        let activeBase = base;
        let res = await this._proxyFetchOnce(`${activeBase}/health`, { method: "GET", headers });
        if (!res?.ok && this._isTunnelDropResult(res)) {
          const rec = await this._discoverLiveTunnelEndpoint(false);
          if (rec?.ok && rec.url) {
            activeBase = this._nodeBaseUrl() || activeBase;
            res = await this._proxyFetchOnce(`${activeBase}/health`, { method: "GET", headers });
          }
        }
        if (res?.ok && res.text) {
          const data = JSON.parse(res.text);
          if (
            typeof data.lanEndpointUrl === "string" &&
            /^http:\/\/(?!127\.0\.0\.1(?::|\/|$)|localhost(?::|\/|$))/i.test(data.lanEndpointUrl) &&
            data.lanEndpointUrl !== this.config.lanEndpointUrl
          ) {
            this.config.lanEndpointUrl = data.lanEndpointUrl;
            this.storage.set({ agConfig: this.config }).catch(() => {});
          }
          if (
            typeof data.publicEndpointUrl === "string" &&
            data.publicEndpointUrl.startsWith("https://") &&
            data.tunnelStatus === "live" &&
            /^http:\/\/(?!127\.0\.0\.1(?::|\/|$)|localhost(?::|\/|$))/i.test(this.config.endpointUrl || "") &&
            data.publicEndpointUrl !== this.config.endpointUrl
          ) {
            const pubBase = data.publicEndpointUrl.replace(/\/chat\/?$/, "").replace(/\/+$/, "");
            this._proxyFetchOnce(`${pubBase}/health`, { method: "GET", headers }).then((pubRes) => {
              if (pubRes?.ok && this.config.endpointUrl !== data.publicEndpointUrl) {
                this.config.endpointUrl = data.publicEndpointUrl;
                if (this.els?.endpointInput) this.els.endpointInput.value = data.publicEndpointUrl;
                this.storage.set({ agConfig: this.config }).catch(() => {});
              }
            }).catch(() => {});
          }
          const liveHost = activeBase.replace(/^https?:\/\//i, "").split("/")[0].slice(0, 20);
          const worldName = data.nodeName || data.name || data.deviceName || liveHost;
          const st = localBusy
            ? (data.currentFocus ? `Working: ${data.currentFocus}` : "Thinking…")
            : (data.agentStatus || (data.busy ? "Working…" : "Ready"));
          if (el) {
            el.textContent = st;
            el.classList.toggle("is-busy", Boolean(localBusy || data.busy || (data.activeTaskCount || 0) > 0));
          }
          setPill(worldName, true);
          return;
        }
      } catch {}
      if (el) {
        el.textContent = localBusy ? "Thinking…" : "Offline";
        el.classList.toggle("is-busy", localBusy);
      }
      setPill(fallbackHost, false);
    }

    async _applyQuickPair(raw) {
      let parsed = this._parsePairPayload(raw);
      if (!parsed) {
        const trimmed = String(raw || "").trim();
        if (trimmed) {
          this.els.settingsStatus.textContent = "Resolving short code…";
          this.els.settingsStatus.classList.remove("ag-error");
          try {
            parsed = await this._resolveShortPair(trimmed);
          } catch (err) {
            this.els.settingsStatus.textContent = err.message || "Could not resolve short code";
            this.els.settingsStatus.classList.add("ag-error");
            return false;
          }
        }
      }
      if (!parsed) {
        this.els.settingsStatus.textContent = "Invalid pairing code";
        this.els.settingsStatus.classList.add("ag-error");
        return false;
      }
      const prevEndpoint = this.config.endpointUrl || "";
      const wasGeminiPreset = MODEL_PRESETS.some((m) => m.id === this.config.model);
      this._lastTunnelRecoverFailAt = 0;
      this._tunnelRecoverPromise = null;
      this._imageCache?.clear?.();
      const sameNode = Boolean(this.config.apiKey && parsed.token && this.config.apiKey === parsed.token);
      this.config.adapter = "http";
      this.config.endpointUrl = parsed.url;
      this.config.apiKey = parsed.token;
      this.config.lanEndpointUrl = parsed.lanUrl || (sameNode ? this.config.lanEndpointUrl || "" : "");
      if (prevEndpoint && prevEndpoint !== parsed.url) {
        this.conversationId = null;
        this.authSession = null;
      }
      if (!this.config.model || wasGeminiPreset) {
        this.config.model = "default";
      }
      this.availableModels = [{ id: "default", label: DEFAULT_BRIDGE_MODEL_LABEL }];
      this._activeShortPair = null;
      if (this.els?.shareShortBox) this.els.shareShortBox.hidden = true;
      await this.storage.set({
        agConfig: this.config,
        agModels: this.availableModels,
        agConversationId: this.conversationId,
      });
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage && this.config.apiKey) {
        chrome.runtime.sendMessage({ type: "AG_RELAY_START", token: this.config.apiKey }).catch(() => {});
      }
      this.els.quickPairInput.value = "";
      this._syncSettingsUI();
      this._onNodeConnectionChanged();
      this.els.settingsStatus.textContent = "Paired! Connecting to World…";
      this.els.settingsStatus.classList.remove("ag-error");

      // Verify reachability immediately; if the paired Quick Tunnel is mid-DNS propagation on the
      // local ISP resolver, use saved LAN if reachable, otherwise wait for dual-DoH confirmation
      // BEFORE Chrome sends its first DNS query (prevents 5-15m OS/router NXDOMAIN negative cache).
      const dnsGate = (async () => {
        const curBase = this._nodeBaseUrl();
        const headers = this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {};
        const isQuick = /\.trycloudflare\.com\b/i.test(curBase);
        if (isQuick && this.config.lanEndpointUrl) {
          const lanBase = String(this.config.lanEndpointUrl).replace(/\/chat\/?$/i, "").replace(/\/+$/, "");
          const lanProbe = await this._proxyFetchOnce(`${lanBase}/health`, { method: "GET", headers });
          if (lanProbe?.ok) {
            this.config.endpointUrl = `${lanBase}/chat`;
            if (this.els?.endpointInput) this.els.endpointInput.value = this.config.endpointUrl;
            this.storage.set({ agConfig: this.config }).catch(() => {});
            this._onNodeConnectionChanged();
          }
        }
        const activeBase = this._nodeBaseUrl();
        if (activeBase && /\.trycloudflare\.com\b/i.test(activeBase) && typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          this.els.settingsStatus.textContent = "Paired! Verifying Quick Tunnel DNS…";
          await chrome.runtime.sendMessage({ type: "AG_WAIT_TUNNEL_DNS", url: activeBase, maxWaitMs: 20000 }).catch(() => {});
        }
      })();
      this._dnsGatePromise = dnsGate;

      (async () => {
        await dnsGate;
        const headers = this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {};
        const activeBase = this._nodeBaseUrl();
        if (activeBase) {
          const probe = await this._proxyFetchOnce(`${activeBase}/health`, { method: "GET", headers });
          if (!probe?.ok && this._isTunnelDropResult(probe)) {
            this.els.settingsStatus.textContent = "Paired! Locating live World tunnel…";
            await this._discoverLiveTunnelEndpoint(true);
          }
        }
        this._refreshTopWorldStatus?.();
        try {
          await this._refreshModels();
          this.els.settingsStatus.textContent = "Paired & ready";
          this.els.settingsStatus.classList.remove("ag-error");
        } catch {
          this.els.settingsStatus.textContent = `Paired (${DEFAULT_BRIDGE_MODEL_LABEL})`;
        }
      })();

      if (!this._worldStatusTimer) {
        this._worldStatusTimer = setInterval(() => {
          if (this.isOpen) this._refreshTopWorldStatus?.();
        }, 6000);
      }
      return true;
    }

    _stopQrScanner() {
      if (this._qrTimer) {
        clearInterval(this._qrTimer);
        this._qrTimer = null;
      }
      if (this._qrStream) {
        this._qrStream.getTracks().forEach((t) => t.stop());
        this._qrStream = null;
      }
      if (this.els?.qrVideo) {
        this.els.qrVideo.srcObject = null;
        this.els.qrVideo.hidden = true;
      }
      if (this.els?.scanQrBtn) this.els.scanQrBtn.textContent = "Scan Webcam";
    }

    async _toggleQrScanner() {
      if (this._qrStream) {
        this._stopQrScanner();
        return;
      }
      const hasNative = typeof window.BarcodeDetector !== "undefined";
      const hasJsQr = typeof window.jsQR === "function";
      if (!hasNative && !hasJsQr) {
        this.els.settingsStatus.textContent = "QR decoder unavailable — paste atmpair:// code.";
        this.els.settingsStatus.classList.add("ag-error");
        return;
      }
      try {
        const detector = hasNative ? new window.BarcodeDetector({ formats: ["qr_code"] }) : null;
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        this._qrStream = stream;
        this.els.qrVideo.srcObject = stream;
        this.els.qrVideo.hidden = false;
        this.els.scanQrBtn.textContent = "Stop";
        this.els.settingsStatus.textContent = "Point camera at Node QR…";
        this.els.settingsStatus.classList.remove("ag-error");

        this._qrTimer = setInterval(async () => {
          try {
            const vid = this.els.qrVideo;
            if (!vid || vid.readyState < 2 || !vid.videoWidth) return;

            if (detector) {
              const codes = await detector.detect(vid);
              for (const c of codes) {
                if (c.rawValue && (await this._applyQuickPair(c.rawValue))) {
                  this._stopQrScanner();
                  return;
                }
              }
            }
            if (hasJsQr && ctx) {
              canvas.width = vid.videoWidth;
              canvas.height = vid.videoHeight;
              ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const hit = window.jsQR(img.data, img.width, img.height, {
                inversionAttempts: "dontInvert",
              });
              if (hit?.data && (await this._applyQuickPair(hit.data))) {
                this._stopQrScanner();
              }
            }
          } catch {}
        }, 250);
      } catch (err) {
        this.els.settingsStatus.textContent = `Camera error: ${err.message}`;
        this.els.settingsStatus.classList.add("ag-error");
        this._stopQrScanner();
      }
    }

    async _refreshModels() {
      let live = [];
      if (this.config.adapter === "http" && this.adapters?.listBridgeModels && this.config.endpointUrl) {
        try {
          live = await this.adapters.listBridgeModels(
            this.config.endpointUrl,
            this.config.apiKey,
            this.authSession?.sessionToken || ""
          );
        } catch (err) {
          if (/HTTP\s*(?:530|502|503|504)\b|1033|Failed to fetch|NetworkError/i.test(String(err?.message || err || ""))) {
            const rec = await this._discoverLiveTunnelEndpoint(false);
            if (rec?.ok && rec.url) {
              live = await this.adapters.listBridgeModels(
                rec.url,
                this.config.apiKey,
                this.authSession?.sessionToken || ""
              );
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }
      } else if (this.config.adapter === "gemini" && this.adapters?.listGeminiModels && this.config.apiKey) {
        live = await this.adapters.listGeminiModels(this.config.apiKey);
      }
      if (!live.length) return;
      if (this.config.adapter === "http") {
        const neonId = findNeonMediumId(live);
        const hasDefault = Boolean(neonId) || live.some((m) => m.id === "default");
        const nextList = hasDefault ? live : [{ id: "default", label: DEFAULT_BRIDGE_MODEL_LABEL }, ...live];
        this.availableModels = nextList;
        const cur = this.config.model || "default";
        const curValid = cur !== "default" && nextList.some((m) => m.id === cur);
        const preferred = curValid ? cur : (neonId || "default");
        if (preferred !== this.config.model) {
          this.config.model = preferred;
          if (this.els?.modelInput) this.els.modelInput.value = preferred;
          await this.storage.set({ agConfig: this.config, agModels: nextList });
        } else {
          await this.storage.set({ agModels: nextList });
        }
      } else {
        this.availableModels = live;
        await this.storage.set({ agModels: live });
      }
      this._populateModelSelect();
    }

    _populateModelSelect() {
      const sel = this.els.bottomModelSelect;
      const isHttp = this.config.adapter === "http";
      const current = this.config.model || (isHttp ? "default" : "gemini-2.5-flash");
      const fallbackList = isHttp ? [{ id: "default", label: DEFAULT_BRIDGE_MODEL_LABEL }] : MODEL_PRESETS;
      const list = [...(this.availableModels?.length ? this.availableModels : fallbackList)];
      if (!list.some((m) => m.id === current)) {
        list.unshift({ id: current, label: current === "default" ? DEFAULT_BRIDGE_MODEL_LABEL : current });
      }
      sel.innerHTML = list
        .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`)
        .join("");
      sel.value = current;
      this._syncModelSelectWidth();
      if (document.fonts?.ready) {
        document.fonts.ready.then(() => this._syncModelSelectWidth()).catch(() => {});
      }
    }

    _syncModelSelectWidth() {
      const sel = this.els?.bottomModelSelect;
      if (!sel || !this.shadow) return;
      const opt = sel.options[sel.selectedIndex];
      const label = opt ? opt.textContent || "" : "";
      if (!label) return;
      if (!this._measureSpan) {
        const sp = document.createElement("span");
        sp.style.cssText =
          "position:fixed;top:-9999px;left:-9999px;visibility:hidden;white-space:pre;pointer-events:none;";
        this.shadow.appendChild(sp);
        this._measureSpan = sp;
      }
      const cs = getComputedStyle(sel);
      this._measureSpan.style.font = cs.font || `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      this._measureSpan.style.letterSpacing = cs.letterSpacing || "0";
      this._measureSpan.textContent = label;
      const textWidth = Math.ceil(this._measureSpan.getBoundingClientRect().width);
      // 6px left pad + text + 20px right pad for the chevron + 4px breathing room
      sel.style.width = `${Math.max(48, textWidth + 30)}px`;
    }

    async _checkForUpdates() {
      const { versionLabel } = this.els;
      const current =
        typeof chrome !== "undefined" && chrome.runtime?.getManifest
          ? chrome.runtime.getManifest().version
          : "0.0.0";
      versionLabel.textContent = "Checking…";
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          const info = await chrome.runtime.sendMessage({ type: "AG_CHECK_UPDATES" });
          if (info && info.latest) {
            if (info.hasUpdate) {
              const dl = info.downloadUrl || `https://github.com/${UPDATE_REPO}/releases/latest`;
              versionLabel.innerHTML = `Update <a href="${escapeHtml(dl)}" target="_blank" rel="noopener noreferrer">v${escapeHtml(info.latest)}</a> ready`;
            } else {
              versionLabel.textContent = `v${current} (up to date)`;
            }
            return;
          }
        }
        const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
          headers: { Accept: "application/vnd.github+json" },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const latest = String(data.tag_name || "").replace(/^v/, "");
        if (latest && latest !== current) {
          versionLabel.innerHTML = `Update <a href="${escapeHtml(data.html_url)}" target="_blank" rel="noopener noreferrer">v${escapeHtml(latest)}</a> available`;
        } else {
          versionLabel.textContent = `v${current} (up to date)`;
        }
      } catch {
        versionLabel.textContent = `v${current} (no release yet)`;
      }
    }

    _confirmTool({ name, args }) {
      return new Promise((resolve) => {
        this.pendingConfirm = resolve;
        this.els.confirmTitle.textContent = `Allow tool: ${name}?`;
        this.els.confirmArgs.textContent = JSON.stringify(args, null, 2);
        this.els.confirmBar.hidden = false;
      });
    }

    _resolveConfirm(approved) {
      if (!this.pendingConfirm) return;
      const fn = this.pendingConfirm;
      this.pendingConfirm = null;
      this.els.confirmBar.hidden = true;
      fn(approved);
    }

    _syncSettingsUI() {
      const { els, config } = this;
      els.adapterSelect.value = config.adapter;
      els.endpointInput.value = config.endpointUrl;
      els.modelInput.value = config.model;
      els.apiKeyInput.value = config.apiKey;
      els.browserToolsCheck.checked = Boolean(config.enableBrowserTools);
      els.localToolsCheck.checked = Boolean(config.enableLocalTools);
      els.codeExecCheck.checked = Boolean(config.enableCodeExecution);
      els.autoApproveCheck.checked = Boolean(config.autoApproveTools);
      if (els.closeOnOutsideClickCheck) {
        els.closeOnOutsideClickCheck.checked = config.closeOnOutsideClick !== false;
      }
      els.toolServerUrlInput.value = config.toolServerUrl;
      els.toolServerTokenInput.value = config.toolServerToken;

      this._populateModelSelect();
      this._updateFieldVisibility();
      this._applyTheme();
      this._syncProfileUI();
      this._syncMediaUI();
      this._applyMediaVolumeToAll();
      if (this.els?.subBackend) {
        this.els.subBackend.textContent = `${config.adapter.toUpperCase()} · ${config.model || "default"}`;
      }
    }

    _bindFullpageResizers() {
      const bindDrag = (handleEl, cssVar, configKey, minW, maxW, computeWidth) => {
        if (!handleEl) return;
        let dragging = false;
        const onMove = (e) => {
          if (!dragging) return;
          const next = Math.max(minW, Math.min(maxW, Math.round(computeWidth(e))));
          this.rootEl.style.setProperty(cssVar, `${next}px`);
          this.config[configKey] = next;
        };
        const onUp = () => {
          if (!dragging) return;
          dragging = false;
          handleEl.classList.remove("ag-dragging");
          document.body.style.userSelect = "";
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          this.storage.set({ agConfig: this.config }).catch(() => {});
        };
        handleEl.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          dragging = true;
          handleEl.classList.add("ag-dragging");
          document.body.style.userSelect = "none";
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });
      };

      bindDrag(this.els?.railResizer, "--ag-rail-w", "railWidth", 180, 520, (e) => e.clientX);
      bindDrag(
        this.els?.settingsResizer,
        "--ag-settings-w",
        "settingsWidth",
        260,
        580,
        (e) => window.innerWidth - e.clientX
      );
    }

    openSettings(cat = null, title = "Settings") {
      if (!this.els?.settingsLayer) return;
      this.closeVolumePopover();
      this.closeFilesBrowser();
      if (!this.fullPage || window.innerWidth <= 560) {
        this.closeDrawer();
      }
      if (this.fullPage) {
        this.rootEl?.classList.add("ag-settings-docked");
      }
      this.settingsOpen = true;
      this.els.settingsLayer.classList.add("ag-settings-open");
      this.els.settingsLayer.setAttribute("aria-hidden", "false");
      this.els.settingsBtn?.classList.add("ag-active");
      this.els.settingsStatus.textContent = "";
      this._openSettingsCategory(cat, title);
    }

    closeSettings() {
      if (!this.els?.settingsLayer) return;
      this.settingsOpen = false;
      this.settingsCat = null;
      this.rootEl?.classList.remove("ag-settings-docked");
      this.els.settingsLayer.classList.remove("ag-settings-open");
      this.els.settingsLayer.setAttribute("aria-hidden", "true");
      this.els.settingsBtn?.classList.remove("ag-active");
      this._stopQrScanner?.();
    }

    toggleSettings() {
      if (this.settingsOpen) this.closeSettings();
      else this.openSettings();
    }

    _openSettingsCategory(cat, title = "Settings") {
      const { els } = this;
      if (!els?.settingsHome) return;
      this.settingsCat = cat || null;
      els.settingsHome.hidden = Boolean(cat);
      els.settingsBackBtn.hidden = !cat;
      els.settingsHeadTitle.textContent = cat ? (title || "Settings") : "Settings";
      els.settingsPanel.querySelectorAll("[data-cat-pane]").forEach((pane) => {
        pane.hidden = pane.dataset.catPane !== cat;
      });
      if (cat === "profile") {
        this._syncProfileUI();
        this._renderAuthUI();
        this._refreshNodeUsers().catch(() => {});
      } else if (cat === "media") {
        this._syncMediaUI();
      }
    }

    /* ---------------- Slide-Out Media Output Level ---------------- */

    _getMediaVolumePct() {
      const raw = Number(this.config?.mediaVolume);
      return Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : 100;
    }

    _effectiveMediaVolume() {
      if (this.config?.mediaMuted) return 0;
      return this._getMediaVolumePct() / 100;
    }

    _setMediaOutputLevel(pct, muted = null, persist = false) {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
      this.config.mediaVolume = clamped;
      if (typeof muted === "boolean") {
        this.config.mediaMuted = muted;
      } else {
        this.config.mediaMuted = clamped === 0;
      }
      this._syncMediaUI();
      this._applyMediaVolumeToAll();
      if (persist) {
        this.storage.set({ agConfig: this.config }).catch(() => {});
      }
    }

    _syncMediaUI() {
      const { els } = this;
      const pct = this._getMediaVolumePct();
      const muted = Boolean(this.config?.mediaMuted) || pct === 0;
      const shownPct = muted ? 0 : pct;

      const syncSpeakerBtn = (btn) => {
        if (!btn) return;
        btn.classList.toggle("is-muted", muted);
        const w1 = btn.querySelector(".ag-vol-wave-1");
        const w2 = btn.querySelector(".ag-vol-wave-2");
        if (w1) w1.style.opacity = muted ? "0.18" : "1";
        if (w2) w2.style.opacity = muted || shownPct < 50 ? "0.18" : "1";
      };

      if (els?.mediaVolumeSlider) {
        els.mediaVolumeSlider.value = String(shownPct);
        els.mediaVolumeSlider.style.setProperty("--vol-pct", `${shownPct}%`);
      }
      if (els?.mediaVolumeVal) {
        els.mediaVolumeVal.textContent = muted ? "Muted" : `${shownPct}%`;
      }
      if (els?.mediaMuteBtn) {
        syncSpeakerBtn(els.mediaMuteBtn);
        els.mediaMuteBtn.title = muted ? "Unmute media" : "Mute media";
      }
      if (els?.headerVolSlider) {
        els.headerVolSlider.value = String(shownPct);
        els.headerVolSlider.style.setProperty("--vol-pct", `${shownPct}%`);
      }
      if (els?.headerVolVal) {
        els.headerVolVal.textContent = muted ? "0%" : `${shownPct}%`;
      }
      if (els?.volBtn) {
        syncSpeakerBtn(els.volBtn);
        els.volBtn.title = muted ? "Media output level: Muted" : `Media output level: ${shownPct}%`;
      }
      if (els?.headerMuteBtn) {
        syncSpeakerBtn(els.headerMuteBtn);
        els.headerMuteBtn.title = muted ? "Unmute" : "Mute";
      }
      if (els?.mediaPresets) {
        els.mediaPresets.querySelectorAll("[data-media-vol]").forEach((btn) => {
          const v = Number(btn.dataset.mediaVol);
          btn.classList.toggle("ag-active", (muted && v === 0) || (!muted && v === shownPct));
        });
      }
      if (els?.subMedia) {
        els.subMedia.textContent = muted ? "Output level · Muted" : `Output level · ${shownPct}%`;
      }
      if (els?.filesMediaSettingsBtn) {
        els.filesMediaSettingsBtn.textContent = muted ? "🔇 Muted" : `🔊 ${shownPct}%`;
      }
    }

    openVolumePopover() {
      const { els } = this;
      if (!els?.volPopover) return;
      this.volOpen = true;
      this._syncMediaUI();
      els.volPopover.classList.add("ag-open");
      els.volBtn?.classList.add("ag-active");
      els.volBtn?.setAttribute("aria-expanded", "true");
    }

    closeVolumePopover() {
      const { els } = this;
      if (!els?.volPopover) return;
      this.volOpen = false;
      els.volPopover.classList.remove("ag-open");
      els.volBtn?.classList.remove("ag-active");
      els.volBtn?.setAttribute("aria-expanded", "false");
    }

    toggleVolumePopover() {
      if (this.volOpen) this.closeVolumePopover();
      else this.openVolumePopover();
    }

    _toggleMediaMute() {
      const curPct = this._getMediaVolumePct();
      const isCurrentlyMuted = Boolean(this.config?.mediaMuted) || curPct === 0;
      if (isCurrentlyMuted) {
        const restored = curPct > 0 ? curPct : 80;
        this._setMediaOutputLevel(restored, false, true);
      } else {
        this._setMediaOutputLevel(curPct, true, true);
      }
    }

    _applyMediaVolumeToAll() {
      const vol = this._effectiveMediaVolume();
      const muted = Boolean(this.config?.mediaMuted) || vol === 0;
      if (this._player?.audio) {
        this._player.audio.volume = vol;
        this._player.audio.muted = muted;
      }
      if (!this.rootEl) return;
      for (const pill of this.rootEl.querySelectorAll(".ag-audio-pill")) {
        if (pill._agAudio) {
          pill._agAudio.volume = vol;
          pill._agAudio.muted = muted;
        }
      }
      for (const el of this.rootEl.querySelectorAll("audio, video")) {
        if (el.id === "agQrVideo") continue;
        el.volume = vol;
        el.muted = muted;
      }
      // Keep inline music deck volume slider in sync without re-rendering DOM
      const shownPct = muted ? 0 : this._getMediaVolumePct();
      const deckSlider = this.rootEl.querySelector("#agMusicVolSlider");
      if (deckSlider) {
        deckSlider.value = String(shownPct);
        deckSlider.style.setProperty("--vol-pct", `${shownPct}%`);
      }
      const deckPct = this.rootEl.querySelector("#agMusicVolPct");
      if (deckPct) deckPct.textContent = muted ? "0%" : `${shownPct}%`;
      const deckMute = this.rootEl.querySelector("#agMusicVolMuteBtn");
      if (deckMute) deckMute.classList.toggle("is-muted", muted);
    }

    _playMediaTestChime() {
      const vol = this._effectiveMediaVolume();
      if (vol <= 0) {
        if (this.els?.settingsStatus) this.els.settingsStatus.textContent = "Media output is muted";
        return;
      }
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        const notes = [523.25, 659.25];
        notes.forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + idx * 0.11);
          const peak = Math.max(0.01, vol * 0.24);
          gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
          gain.gain.exponentialRampToValueAtTime(peak, now + idx * 0.11 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.11);
          osc.stop(now + idx * 0.11 + 0.26);
        });
        setTimeout(() => { try { ctx.close(); } catch {} }, 600);
      } catch {}
    }

    _bindMediaEvents() {
      const { els } = this;
      if (els?.mediaVolumeSlider) {
        els.mediaVolumeSlider.addEventListener("input", () => {
          const val = Number(els.mediaVolumeSlider.value);
          this._setMediaOutputLevel(val, val === 0, false);
        });
        els.mediaVolumeSlider.addEventListener("change", () => {
          const val = Number(els.mediaVolumeSlider.value);
          this._setMediaOutputLevel(val, val === 0, true);
        });
      }
      els?.mediaMuteBtn?.addEventListener("click", () => this._toggleMediaMute());
      els?.mediaPresets?.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-media-vol]");
        if (!btn) return;
        const val = Number(btn.dataset.mediaVol);
        this._setMediaOutputLevel(val, val === 0, true);
      });
      els?.mediaTestBtn?.addEventListener("click", () => this._playMediaTestChime());
      els?.mediaOpenBrowserBtn?.addEventListener("click", () => {
        this.closeSettings();
        this.openFilesBrowser("audio");
      });

      // Header bar quick audio level vertical dropdown
      els?.volBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleVolumePopover();
      });
      if (els?.headerVolSlider) {
        els.headerVolSlider.addEventListener("input", () => {
          const val = Number(els.headerVolSlider.value);
          this._setMediaOutputLevel(val, val === 0, false);
        });
        els.headerVolSlider.addEventListener("change", () => {
          const val = Number(els.headerVolSlider.value);
          this._setMediaOutputLevel(val, val === 0, true);
        });
      }
      els?.headerMuteBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._toggleMediaMute();
      });
      let volHudTimer = null;
      els?.volWrap?.addEventListener("wheel", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const delta = e.deltaY < 0 ? 5 : -5;
        const cur = Boolean(this.config?.mediaMuted) ? 0 : this._getMediaVolumePct();
        const next = Math.max(0, Math.min(100, cur + delta));
        this._setMediaOutputLevel(next, next === 0, true);
        if (!this.volOpen && els.volWheelHud) {
          els.volWheelHud.textContent = next === 0 ? "Muted" : `${next}%`;
          els.volWheelHud.classList.add("is-visible");
          if (volHudTimer) clearTimeout(volHudTimer);
          volHudTimer = setTimeout(() => {
            els.volWheelHud?.classList.remove("is-visible");
          }, 800);
        }
      }, { passive: false });
      this.rootEl?.addEventListener("pointerdown", (e) => {
        if (!this.volOpen) return;
        if (els?.volWrap && els.volWrap.contains(e.target)) return;
        this.closeVolumePopover();
      });

      this._initMusicPlayer();
      this._bindMiniPlayerEvents();
    }

    /* ---------------- Persistent Music Player & Playlists ---------------- */

    _fmtTimeSec(sec) {
      if (!Number.isFinite(sec) || sec < 0) return "0:00";
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${m}:${String(s).padStart(2, "0")}`;
    }

    _initMusicPlayer() {
      const p = this._player;
      if (!p || p._bound) return;
      p._bound = true;
      const audio = p.audio;
      audio.preload = "metadata";
      audio.volume = this._effectiveMediaVolume();
      audio.muted = Boolean(this.config?.mediaMuted);

      audio.addEventListener("loadedmetadata", () => this._syncMusicPlayerProgress());
      audio.addEventListener("timeupdate", () => {
        if (!p.scrubbing) this._syncMusicPlayerProgress();
      });
      audio.addEventListener("play", () => {
        p.playing = true;
        p.loading = false;
        p.errorMsg = "";
        audio.volume = this._effectiveMediaVolume();
        audio.muted = Boolean(this.config?.mediaMuted);
        for (const pill of this.rootEl?.querySelectorAll(".ag-audio-pill.is-playing") || []) {
          if (pill._agAudio && !pill._agAudio.paused) pill._agAudio.pause();
        }
        for (const vid of this.rootEl?.querySelectorAll("video") || []) {
          if (vid.id !== "agQrVideo" && !vid.paused) vid.pause();
        }
        this._syncMusicPlayerUI();
      });
      audio.addEventListener("pause", () => {
        p.playing = false;
        this._syncMusicPlayerUI();
      });
      audio.addEventListener("ended", () => {
        p.playing = false;
        if (p.loopMode === "one" && p.track) {
          audio.currentTime = 0;
          audio.play().catch(() => {});
          return;
        }
        // Auto-play next available track in queue
        const advanced = this._stepMusicTrack(1, true);
        if (!advanced) {
          this._syncMusicPlayerUI();
        }
      });
      audio.addEventListener("error", () => {
        p.playing = false;
        p.loading = false;
        if (p.track) {
          p.errorMsg = "Playback error";
          this._syncMusicPlayerUI();
        }
      });
    }

    _bindMiniPlayerEvents() {
      const { els } = this;
      els?.miniPlayerOpenBtn?.addEventListener("click", () => {
        this.openFilesBrowser("audio");
      });
      els?.miniPlayBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._toggleMusicPlayPause();
      });
      els?.miniPrevBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._stepMusicTrack(-1, false);
      });
      els?.miniNextBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._stepMusicTrack(1, false);
      });
      els?.miniSeekBackBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._seekMusicBy(-10);
      });
      els?.miniSeekFwdBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._seekMusicBy(10);
      });
      els?.miniCloseBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._stopMusicPlayer();
      });
      els?.miniProgress?.addEventListener("click", (e) => {
        e.stopPropagation();
        const rect = els.miniProgress.getBoundingClientRect();
        if (!rect.width) return;
        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        this._seekMusicToFrac(frac);
      });
    }

    _getAudioTracks() {
      return (this.workspaceFiles || []).filter((f) => f && f.isAudio);
    }

    _getActiveAudioQueue() {
      const allAudio = this._getAudioTracks();
      if (!this.activePlaylistId) return allAudio;
      const pl = (this.playlists || []).find((x) => x.id === this.activePlaylistId);
      if (!pl) return allAudio;
      const byPath = new Map(allAudio.map((f) => [f.path, f]));
      return pl.tracks.map((tp) => byPath.get(tp)).filter(Boolean);
    }

    async _playAudioTrack(file, queueOverride = null) {
      if (!file) return false;
      const p = this._player;
      const audio = p.audio;
      const queue = Array.isArray(queueOverride) && queueOverride.length
        ? queueOverride.slice()
        : this._getActiveAudioQueue();
      const idx = queue.findIndex((f) => f.path === file.path);
      if (idx >= 0) {
        p.queue = queue;
        p.index = idx;
      } else {
        p.queue = [file, ...queue.filter((f) => f.path !== file.path)];
        p.index = 0;
      }
      p.track = file;
      p.loading = true;
      p.errorMsg = "";
      const seq = ++p.loadSeq;
      this._syncMusicPlayerUI();
      if (this.filesOpen && this.filesFilter === "audio") {
        this._renderFilesBrowser();
      }

      const url = this._workspaceFileUrl(file.path);
      const trySources = [];
      const blobUrl = await this._fetchMediaBlobUrl(url);
      if (seq !== p.loadSeq) return false;
      if (blobUrl) trySources.push(blobUrl);
      if (url && !trySources.includes(url)) trySources.push(url);

      audio.volume = this._effectiveMediaVolume();
      audio.muted = Boolean(this.config?.mediaMuted);

      for (const src of trySources) {
        try {
          audio.src = src;
          audio.load();
          audio.volume = this._effectiveMediaVolume();
          audio.muted = Boolean(this.config?.mediaMuted);
          await audio.play();
          if (seq !== p.loadSeq) return false;
          p.loading = false;
          p.playing = true;
          p.errorMsg = "";
          this._syncMusicPlayerUI();
          return true;
        } catch {}
      }
      // Last-resort dataUrl fallback via background worker
      const dataUrl = await this._proxyFetchMedia(url);
      if (seq !== p.loadSeq) return false;
      if (dataUrl) {
        try {
          audio.src = dataUrl;
          audio.load();
          audio.volume = this._effectiveMediaVolume();
          audio.muted = Boolean(this.config?.mediaMuted);
          await audio.play();
          p.loading = false;
          p.playing = true;
          p.errorMsg = "";
          this._syncMusicPlayerUI();
          return true;
        } catch {}
      }

      p.loading = false;
      p.playing = false;
      p.errorMsg = "Could not play track";
      this._syncMusicPlayerUI();
      return false;
    }

    async _toggleMusicPlayPause() {
      const p = this._player;
      if (!p.track) {
        const list = this._getActiveAudioQueue();
        if (list.length) {
          await this._playAudioTrack(list[0], list);
        }
        return;
      }
      if (p.audio.paused) {
        if (!p.audio.src || p.audio.error) {
          await this._playAudioTrack(p.track, p.queue);
        } else {
          p.audio.volume = this._effectiveMediaVolume();
          p.audio.muted = Boolean(this.config?.mediaMuted);
          try {
            await p.audio.play();
          } catch {
            await this._playAudioTrack(p.track, p.queue);
          }
        }
      } else {
        p.audio.pause();
      }
    }

    _stepMusicTrack(delta, fromAutoEnd = false) {
      const p = this._player;
      const queue = p.queue.length ? p.queue : this._getActiveAudioQueue();
      if (!queue.length) return false;

      if (!fromAutoEnd && delta < 0 && Number.isFinite(p.audio.currentTime) && p.audio.currentTime > 3) {
        p.audio.currentTime = 0;
        this._syncMusicPlayerProgress();
        return true;
      }

      let curIdx = p.track ? queue.findIndex((f) => f.path === p.track.path) : p.index;
      if (curIdx < 0) curIdx = 0;

      let nextIdx = -1;
      if (p.shuffle && queue.length > 1) {
        const pool = queue.map((_, i) => i).filter((i) => i !== curIdx);
        nextIdx = pool[Math.floor(Math.random() * pool.length)];
      } else {
        nextIdx = curIdx + delta;
        if (nextIdx >= queue.length) {
          nextIdx = p.loopMode === "all" || !fromAutoEnd ? 0 : -1;
        } else if (nextIdx < 0) {
          nextIdx = queue.length - 1;
        }
      }
      if (nextIdx < 0 || !queue[nextIdx]) return false;
      this._playAudioTrack(queue[nextIdx], queue);
      return true;
    }

    _seekMusicBy(deltaSec) {
      const p = this._player;
      if (!p.track || !p.audio) return;
      const dur = Number.isFinite(p.audio.duration) && p.audio.duration > 0 ? p.audio.duration : 0;
      const next = Math.max(0, dur > 0 ? Math.min(dur, p.audio.currentTime + deltaSec) : Math.max(0, p.audio.currentTime + deltaSec));
      try { p.audio.currentTime = next; } catch {}
      this._syncMusicPlayerProgress();
    }

    _seekMusicToFrac(frac) {
      const p = this._player;
      if (!p.track || !p.audio) return;
      const dur = Number.isFinite(p.audio.duration) && p.audio.duration > 0 ? p.audio.duration : 0;
      if (dur <= 0) return;
      const clamped = Math.max(0, Math.min(1, frac));
      try { p.audio.currentTime = clamped * dur; } catch {}
      this._syncMusicPlayerProgress(clamped);
    }

    _stopMusicPlayer() {
      const p = this._player;
      p.loadSeq++;
      try { p.audio.pause(); } catch {}
      p.audio.removeAttribute("src");
      try { p.audio.load(); } catch {}
      p.track = null;
      p.index = -1;
      p.playing = false;
      p.loading = false;
      p.errorMsg = "";
      this._syncMusicPlayerUI();
      if (this.filesOpen && this.filesFilter === "audio") {
        this._renderFilesBrowser();
      }
    }

    _syncMiniPlayerVisibility() {
      const wrap = this.els?.miniPlayerWrap;
      if (!wrap) return;
      const hasTrack = Boolean(this._player?.track);
      wrap.hidden = !hasTrack || Boolean(this.filesOpen);
    }

    _syncMusicPlayerProgress(forceFrac = null) {
      const p = this._player;
      const audio = p.audio;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      const frac = forceFrac !== null
        ? Math.max(0, Math.min(1, forceFrac))
        : (dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0);
      const pct = (frac * 100).toFixed(2);
      const curStr = this._fmtTimeSec(dur > 0 ? frac * dur : cur);
      const durStr = this._fmtTimeSec(dur);

      if (this.els?.miniProgressFill) {
        this.els.miniProgressFill.style.width = `${pct}%`;
      }
      if (this.els?.miniPlayerTime) {
        this.els.miniPlayerTime.textContent = p.loading
          ? "…"
          : (p.errorMsg ? "Err" : (dur > 0 ? `${curStr}/${durStr}` : curStr));
      }

      const seekSlider = this.rootEl?.querySelector("#agMusicSeekSlider");
      if (seekSlider) {
        seekSlider.value = String(Math.round(frac * 1000));
        seekSlider.style.setProperty("--seek-pct", `${pct}%`);
      }
      const curEl = this.rootEl?.querySelector("#agMusicCurTime");
      const durEl = this.rootEl?.querySelector("#agMusicDurTime");
      if (curEl) curEl.textContent = curStr;
      if (durEl) durEl.textContent = p.loading ? "Loading…" : (p.errorMsg || durStr);
    }

    _syncMusicPlayerUI() {
      const p = this._player;
      const { els } = this;
      this._syncMiniPlayerVisibility();

      if (els?.miniPlayerTitle) {
        els.miniPlayerTitle.textContent = p.track ? p.track.name : "No track";
      }
      if (els?.miniPlayBtn) {
        const playSvg = els.miniPlayBtn.querySelector(".ag-mini-icon-play");
        const pauseSvg = els.miniPlayBtn.querySelector(".ag-mini-icon-pause");
        if (playSvg) playSvg.style.display = p.playing ? "none" : "";
        if (pauseSvg) pauseSvg.style.display = p.playing ? "" : "none";
      }

      const deck = this.rootEl?.querySelector(".ag-music-deck");
      if (deck) {
        deck.classList.toggle("is-playing", Boolean(p.playing));
        const titleEl = deck.querySelector("#agMusicNowTitle");
        if (titleEl) titleEl.textContent = p.track ? p.track.name : "Select a track to play";
        const subEl = deck.querySelector("#agMusicNowSub");
        if (subEl) {
          if (p.errorMsg) {
            subEl.textContent = p.errorMsg;
          } else if (p.loading) {
            subEl.textContent = "Loading track…";
          } else if (p.track) {
            const qLen = p.queue.length || 1;
            const pos = p.index >= 0 ? p.index + 1 : 1;
            const plName = this.activePlaylistId
              ? (this.playlists.find((x) => x.id === this.activePlaylistId)?.name || "Playlist")
              : "All Audio";
            subEl.textContent = p.track.artist
              ? `${p.track.artist} · Track ${pos} of ${qLen}`
              : `Track ${pos} of ${qLen} · ${plName}`;
          } else {
            subEl.textContent = "Auto-plays next track in queue";
          }
        }
        const playBtn = deck.querySelector('[data-music-act="play"]');
        if (playBtn) {
          const playSvg = playBtn.querySelector(".ag-music-icon-play");
          const pauseSvg = playBtn.querySelector(".ag-music-icon-pause");
          if (playSvg) playSvg.style.display = p.playing ? "none" : "";
          if (pauseSvg) pauseSvg.style.display = p.playing ? "" : "none";
        }
        const loopBtn = deck.querySelector('[data-music-act="loop"]');
        if (loopBtn) {
          loopBtn.classList.toggle("ag-active", p.loopMode !== "off");
          loopBtn.title = p.loopMode === "one" ? "Loop: One track" : p.loopMode === "all" ? "Loop: Queue" : "Loop: Off";
          loopBtn.textContent = p.loopMode === "one" ? "1↻" : "↻";
        }
        const shufBtn = deck.querySelector('[data-music-act="shuffle"]');
        if (shufBtn) shufBtn.classList.toggle("ag-active", Boolean(p.shuffle));
      }
      this._syncMusicPlayerProgress();
    }

    _savePlaylists() {
      this.storage.set({ agPlaylists: this.playlists }).catch(() => {});
    }

    _createPlaylist(rawName, initialTrackPath = null) {
      const name = String(rawName || "").replace(/\s+/g, " ").trim().slice(0, 48);
      if (!name) return null;
      const pl = {
        id: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        tracks: initialTrackPath ? [initialTrackPath] : [],
        createdAt: Date.now(),
      };
      this.playlists = [pl, ...this.playlists];
      this._savePlaylists();
      return pl;
    }

    _deletePlaylist(id) {
      this.playlists = this.playlists.filter((p) => p.id !== id);
      if (this.activePlaylistId === id) this.activePlaylistId = null;
      this._savePlaylists();
      this._renderFilesBrowser();
    }

    _toggleTrackInPlaylist(playlistId, trackPath) {
      const pl = this.playlists.find((p) => p.id === playlistId);
      if (!pl || !trackPath) return;
      const exists = pl.tracks.includes(trackPath);
      if (exists) {
        pl.tracks = pl.tracks.filter((t) => t !== trackPath);
      } else {
        pl.tracks = [...pl.tracks, trackPath];
      }
      this._savePlaylists();
      this._renderFilesBrowser();
    }

    _renderAudioMusicPlayerView() {
      const { els } = this;
      const p = this._player;
      const allAudio = this._getAudioTracks();
      const q = (this.filesQuery || "").trim().toLowerCase();
      const activePl = this.activePlaylistId ? this.playlists.find((x) => x.id === this.activePlaylistId) : null;
      if (this.activePlaylistId && !activePl) this.activePlaylistId = null;

      const byPath = new Map(allAudio.map((f) => [f.path, f]));
      const baseList = activePl
        ? activePl.tracks.map((tp) => byPath.get(tp)).filter(Boolean)
        : allAudio;
      const visibleTracks = q
        ? baseList.filter(
            (f) =>
              f.name.toLowerCase().includes(q) ||
              f.path.toLowerCase().includes(q) ||
              (f.artist && f.artist.toLowerCase().includes(q)) ||
              (f.title && f.title.toLowerCase().includes(q))
          )
        : baseList;

      const pct = this._getMediaVolumePct();
      const muted = Boolean(this.config?.mediaMuted) || pct === 0;
      const shownPct = muted ? 0 : pct;
      const dur = Number.isFinite(p.audio.duration) && p.audio.duration > 0 ? p.audio.duration : 0;
      const cur = Number.isFinite(p.audio.currentTime) ? p.audio.currentTime : 0;
      const frac = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
      const seekPct = (frac * 100).toFixed(2);
      const qLen = p.queue.length || visibleTracks.length || 0;
      const pos = p.track && p.index >= 0 ? p.index + 1 : 0;
      const subText = p.errorMsg
        ? p.errorMsg
        : p.loading
        ? "Loading track…"
        : p.track
        ? `Track ${pos || 1} of ${qLen || 1} · ${activePl ? activePl.name : "All Audio"}`
        : `${allAudio.length} audio track${allAudio.length === 1 ? "" : "s"} · Auto-plays next`;

      let pickerHtml = "";
      if (this.playlistPickerTrackPath) {
        const targetTrack = byPath.get(this.playlistPickerTrackPath) || p.track;
        const targetName = targetTrack ? targetTrack.name : this.playlistPickerTrackPath.split("/").pop();
        const plButtons = this.playlists.length
          ? this.playlists.map((pl) => {
              const has = pl.tracks.includes(this.playlistPickerTrackPath);
              return `<button type="button" class="ag-playlist-chip${has ? " ag-active" : ""}" data-pl-toggle="${escapeHtml(pl.id)}">${has ? "✓ " : "+ "}${escapeHtml(pl.name)}</button>`;
            }).join("")
          : `<span class="ag-media-hint">No playlists yet — create one below:</span>`;
        pickerHtml =
          `<div class="ag-pl-picker">` +
          `<div class="ag-pl-picker-head"><span>Add "${escapeHtml(targetName)}" to playlist</span><button type="button" class="ag-track-act-btn" data-pl-picker-close="1" title="Close">&times;</button></div>` +
          `<div class="ag-pl-picker-list">${plButtons}</div>` +
          `<div class="ag-playlist-create-row">` +
          `<input type="text" id="agPlPickerNewInput" placeholder="New playlist name…" maxlength="48" />` +
          `<button type="button" class="ag-btn ag-btn-primary" data-pl-picker-create="1" style="padding:4px 9px;font-size:11px">Create &amp; Add</button>` +
          `</div></div>`;
      }

      const playlistChipsHtml =
        `<button type="button" class="ag-playlist-chip${!activePl ? " ag-active" : ""}" data-pl-select="">All Audio (${allAudio.length})</button>` +
        this.playlists.map((pl) => {
          const validCount = pl.tracks.filter((tp) => byPath.has(tp)).length;
          const isAct = activePl && activePl.id === pl.id;
          return (
            `<button type="button" class="ag-playlist-chip${isAct ? " ag-active" : ""}" data-pl-select="${escapeHtml(pl.id)}">` +
            `<span>${escapeHtml(pl.name)} (${validCount})</span>` +
            `<span class="ag-playlist-chip-del" data-pl-delete="${escapeHtml(pl.id)}" title="Delete playlist">&times;</span>` +
            `</button>`
          );
        }).join("");

      const createRowHtml = this.playlistCreateOpen
        ? `<div class="ag-playlist-create-row">` +
          `<input type="text" id="agNewPlaylistInput" placeholder="Playlist name…" maxlength="48" />` +
          `<button type="button" class="ag-btn ag-btn-primary" data-pl-create-submit="1" style="padding:4px 9px;font-size:11px">Save</button>` +
          `<button type="button" class="ag-btn" data-pl-create-cancel="1" style="padding:4px 8px;font-size:11px">Cancel</button>` +
          `</div>`
        : "";

      let tracksHtml = "";
      if (!visibleTracks.length) {
        const base = this._nodeBaseUrl();
        if (!base || this.config.adapter !== "http") {
          tracksHtml = `<div class="ag-files-empty">Connect to an Android Node or HTTP bridge to play workspace audio.</div>`;
        } else if (this.filesLoadError) {
          tracksHtml =
            `<div class="ag-files-error">` +
            `<div class="ag-files-error-msg">${escapeHtml(this.filesLoadError)}</div>` +
            `<button type="button" class="ag-btn ag-btn-primary" data-files-retry="1">Retry</button>` +
            `</div>`;
        } else {
          tracksHtml = `<div class="ag-files-empty">${activePl ? "This playlist has no tracks yet. Click + on any track in All Audio to add it." : "No audio tracks found in workspace."}</div>`;
        }
      } else {
        tracksHtml = `<div class="ag-track-list">` + visibleTracks.map((f, i) => {
          const isCur = p.track && p.track.path === f.path;
          const isCut = this._fileClipboard?.mode === "cut" && this._fileClipboard.path === f.path;
          const idxLabel = isCur ? (p.playing ? "▶" : "❚❚") : String(i + 1);
          const removeBtn = activePl
            ? `<button type="button" class="ag-track-act-btn" data-track-pl-remove="${escapeHtml(f.path)}" title="Remove from playlist">&minus;</button>`
            : "";
          return (
            `<div class="ag-track-row${isCur ? " is-current" : ""}${isCut ? " is-cut" : ""}" data-track-play="${escapeHtml(f.path)}">` +
            `<div class="ag-track-thumb">${isCur ? (p.playing ? "▶" : "❚❚") : "♪"}</div>` +
            `<div class="ag-track-main">` +
            `<span class="ag-track-name" title="${escapeHtml(f.path)}">${escapeHtml(f.title || f.name)}</span>` +
            `<span class="ag-track-sub">${escapeHtml(f.artist || (f.dir ? f.dir : "Unknown artist"))}</span>` +
            `</div>` +
            `<span class="ag-track-dur">${escapeHtml(Number.isFinite(f.duration) && f.duration > 0 ? this._fmtTimeSec(f.duration) : formatFileSize(f.size))}</span>` +
            `<div class="ag-track-actions">` +
            `<button type="button" class="ag-track-act-btn" data-track-pl-add="${escapeHtml(f.path)}" title="Add to playlist">+</button>` +
            removeBtn +
            `<button type="button" class="ag-track-act-btn" data-track-attach="${escapeHtml(f.path)}" title="Attach to chat">&#128206;</button>` +
            `</div></div>`
          );
        }).join("") + `</div>`;
      }

      const deckHtml =
        `<div class="ag-music-deck${p.playing ? " is-playing" : ""}">` +
        `<div class="ag-music-now">` +
        `<div class="ag-music-now-main">` +
        `<div class="ag-music-disc" aria-hidden="true">` +
        `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>` +
        `</div>` +
        `<div class="ag-music-now-text">` +
        `<div class="ag-music-now-title" id="agMusicNowTitle">${escapeHtml(p.track ? (p.track.title || p.track.name) : "Select a track to play")}</div>` +
        `<div class="ag-music-now-sub" id="agMusicNowSub">${escapeHtml(p.track?.artist || subText)}</div>` +
        `</div></div>` +
        (p.track
          ? `<button type="button" class="ag-btn ag-music-pl-btn" data-music-act="add-current-pl" title="Add current track to playlist">+ Playlist</button>`
          : "") +
        `</div>` +
        `<div class="ag-music-seek-wrap">` +
        `<input type="range" class="ag-music-seek-slider" id="agMusicSeekSlider" min="0" max="1000" step="1" value="${Math.round(frac * 1000)}" style="--seek-pct:${seekPct}%" aria-label="Seek within track" />` +
        `<div class="ag-music-seek-times"><span id="agMusicCurTime">${this._fmtTimeSec(cur)}</span><span id="agMusicDurTime">${p.loading ? "Loading…" : (p.errorMsg || this._fmtTimeSec(dur))}</span></div>` +
        `</div>` +
        `<div class="ag-music-controls">` +
        `<button type="button" class="ag-music-ctrl-btn${p.shuffle ? " ag-active" : ""}" data-music-act="shuffle" title="Shuffle">⇄</button>` +
        `<button type="button" class="ag-music-ctrl-btn" data-music-act="prev" title="Previous track" aria-label="Previous track">` +
        `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="19,5 9,12 19,19"></polygon><rect x="5" y="5" width="2.5" height="14" rx="1"></rect></svg>` +
        `</button>` +
        `<button type="button" class="ag-music-ctrl-btn" data-music-act="back10" title="Seek back 10s">-10s</button>` +
        `<button type="button" class="ag-music-play-btn" data-music-act="play" title="Play / Pause" aria-label="Play or pause">` +
        `<svg class="ag-music-icon-play" viewBox="0 0 24 24" width="15" height="15" fill="currentColor" style="${p.playing ? "display:none" : ""}"><polygon points="6,4 20,12 6,20"></polygon></svg>` +
        `<svg class="ag-music-icon-pause" viewBox="0 0 24 24" width="15" height="15" fill="currentColor" style="${p.playing ? "" : "display:none"}"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>` +
        `</button>` +
        `<button type="button" class="ag-music-ctrl-btn" data-music-act="fwd10" title="Seek forward 10s">+10s</button>` +
        `<button type="button" class="ag-music-ctrl-btn" data-music-act="next" title="Next track" aria-label="Next track">` +
        `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="5,5 15,12 5,19"></polygon><rect x="16.5" y="5" width="2.5" height="14" rx="1"></rect></svg>` +
        `</button>` +
        `<button type="button" class="ag-music-ctrl-btn${p.loopMode !== "off" ? " ag-active" : ""}" data-music-act="loop" title="${p.loopMode === "one" ? "Loop: One track" : p.loopMode === "all" ? "Loop: Queue" : "Loop: Off"}">${p.loopMode === "one" ? "1↻" : "↻"}</button>` +
        `</div>` +
        `<div class="ag-music-deck-bottom">` +
        `<div class="ag-music-vol-box">` +
        `<button type="button" class="ag-media-mute-btn${muted ? " is-muted" : ""}" id="agMusicVolMuteBtn" data-music-act="vol-mute" style="width:24px;height:24px" title="${muted ? "Unmute" : "Mute"}">` +
        `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>` +
        `</button>` +
        `<input type="range" class="ag-media-slider" id="agMusicVolSlider" min="0" max="100" step="1" value="${shownPct}" style="--vol-pct:${shownPct}%" aria-label="Music player volume" />` +
        `<span class="ag-music-vol-pct" id="agMusicVolPct">${muted ? "0%" : `${shownPct}%`}</span>` +
        `</div>` +
        `</div>` +
        `</div>`;

      els.filesBody.innerHTML =
        `<div class="ag-music-view">` +
        `<div class="ag-music-main">` +
        pickerHtml +
        `<div class="ag-playlists-section">` +
        `<div class="ag-playlists-head">` +
        `<span class="ag-playlists-label">Playlists</span>` +
        `<button type="button" class="ag-btn" data-pl-create-open="1" style="padding:2px 8px;font-size:10.5px">+ New Playlist</button>` +
        `</div>` +
        createRowHtml +
        `<div class="ag-playlist-chips">${playlistChipsHtml}</div>` +
        `</div>` +
        tracksHtml +
        `</div>` +
        deckHtml +
        `</div>`;
    }

    _onNodeConnectionChanged() {
      // Stop active track bound to old node and revoke cached blobs
      this._stopMusicPlayer();
      for (const blobUrl of this._mediaBlobCache?.values() || []) {
        try { URL.revokeObjectURL(blobUrl); } catch {}
      }
      this._mediaBlobCache?.clear();
      this._mediaBlobInflight?.clear();
      this._imageCache?.clear();
      this._imageInflight?.clear();
      this._audioOnlyPaths?.clear();

      // Invalidate any in-flight workspace browser requests and clear stale preview/state
      this._filesReqSeq = (this._filesReqSeq || 0) + 1;
      this.filesLoadError = "";
      this.filesDir = "";
      this.workspaceFiles = [];
      this._clearWorkspacePreview();

      // Re-render chat so existing audio pills and images re-bind to the new World URL/token
      this._renderMessages();
      this._syncProfileToNode(true).catch(() => {});
      this._syncNodeConversations().catch(() => {});
      if (this.filesOpen) {
        this.refreshWorkspaceFiles();
      }
    }

    /* ---------------- Workspace File & Media Browser ---------------- */

    openFilesBrowser(initialFilter = null) {
      if (!this.els?.filesLayer) return;
      this.closeVolumePopover();
      this.closeSettings();
      if (!this.fullPage || window.innerWidth <= 560) {
        this.closeDrawer();
      }
      if (initialFilter) {
        this.filesFilter = initialFilter;
        this.filesDir = "";
        if (initialFilter === "media" || initialFilter === "image" || initialFilter === "video") {
          this.filesView = "grid";
        }
      }
      this.filesOpen = true;
      this.els.filesLayer.classList.add("ag-files-open");
      this.els.filesLayer.setAttribute("aria-hidden", "false");
      this.els.filesBtn?.classList.add("ag-active");
      this._syncMiniPlayerVisibility();
      this._syncMediaUI();
      this._renderFilesBrowser();
      this.refreshWorkspaceFiles();
    }

    closeFilesBrowser() {
      if (!this.els?.filesLayer) return;
      // Pause inline non-music preview media (e.g. video), but keep background music player running so it collapses into the mini pill
      this._stopWorkspacePreviewMedia();
      this.filesOpen = false;
      this.els.filesLayer.classList.remove("ag-files-open");
      this.els.filesLayer.setAttribute("aria-hidden", "true");
      this.els.filesBtn?.classList.remove("ag-active");
      this._syncMiniPlayerVisibility();
      this._syncMusicPlayerUI();
    }

    toggleFilesBrowser() {
      if (this.filesOpen) this.closeFilesBrowser();
      else this.openFilesBrowser();
    }

    _stopWorkspacePreviewMedia() {
      const stage = this.els?.filesPreviewStage;
      if (!stage) return;
      for (const pill of stage.querySelectorAll(".ag-audio-pill")) {
        if (pill._agAudio && !pill._agAudio.paused) {
          try { pill._agAudio.pause(); } catch {}
        }
      }
      for (const el of stage.querySelectorAll("audio, video")) {
        if (!el.paused) {
          try { el.pause(); } catch {}
        }
      }
    }

    _clearWorkspacePreview() {
      this._stopWorkspacePreviewMedia();
      this.selectedWorkspaceFile = null;
      if (this.els?.filesPreview) this.els.filesPreview.hidden = true;
      if (this.els?.filesPreviewStage) this.els.filesPreviewStage.innerHTML = "";
      this._renderFilesBrowser();
    }

    _workspaceFileUrl(relPath) {
      const base = this._nodeBaseUrl();
      if (!base || !relPath) return "";
      const encoded = String(relPath)
        .replace(/^\/+/, "")
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const tokQ = this.config?.apiKey ? `?token=${encodeURIComponent(this.config.apiKey)}` : "";
      return `${base}/files/${encoded}${tokQ}`;
    }

    _normalizeWorkspaceFile(raw) {
      const path = String(raw?.path || "").replace(/\\/g, "/").replace(/^\/+/, "");
      const name = String(raw?.name || path.split("/").pop() || path);
      const dir = typeof raw?.dir === "string" ? raw.dir : (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
      const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
      const mime = String(raw?.mime || "");
      const size = Number(raw?.size || 0);
      const isImage = Boolean(raw?.isImage) || mime.startsWith("image/") || /^(png|jpe?g|webp|avif|gif|svg|bmp|ico)$/.test(ext);
      let isAudio = Boolean(raw?.isAudio) || mime.startsWith("audio/") || /^(mp3|wav|m4a|aac|ogg|opus|flac|weba)$/.test(ext);
      let isVideo = Boolean(raw?.isVideo) || mime.startsWith("video/") || /^(mp4|m4v|mov|webm|ogv|mkv)$/.test(ext);
      // Represent video files with no video data (0-byte or detected audio-only containers) as audio files
      if (isVideo && (size === 0 || this._audioOnlyPaths?.has(path) || raw?.category === "audio")) {
        isVideo = false;
        isAudio = true;
      }
      const category = isImage ? "image" : isAudio ? "audio" : isVideo ? "video" : (raw?.category || "code");
      return {
        path,
        name,
        dir,
        size,
        modified: Number(raw?.modified || 0),
        mime: mime || (isImage ? `image/${ext === "jpg" ? "jpeg" : ext}` : isAudio ? (ext === "webm" ? "audio/webm" : ext === "mp4" || ext === "m4a" ? "audio/mp4" : "audio/mpeg") : isVideo ? "video/mp4" : "application/octet-stream"),
        isImage,
        isAudio,
        isVideo,
        isMedia: isImage || isAudio || isVideo,
        category,
        artist: String(raw?.artist || "").trim(),
        title: String(raw?.title || "").trim(),
      };
    }

    async refreshWorkspaceFiles() {
      const { els } = this;
      const seq = ++this._filesReqSeq;
      const base = this._nodeBaseUrl();
      if (!base || this.config.adapter !== "http") {
        this.workspaceFiles = [];
        this.filesLoadError = "";
        if (els?.filesFooterStatus) {
          els.filesFooterStatus.textContent = "Connect to an Android Node or HTTP bridge to browse workspace files.";
        }
        this._renderFilesBrowser();
        return;
      }
      this.filesLoadError = "";
      if (els?.filesFooterStatus) els.filesFooterStatus.textContent = "Loading workspace…";
      try {
        const headers = {};
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const params = new URLSearchParams();
        if (this.filesIncludeHidden) params.set("includeHidden", "1");
        if (this.config.apiKey) params.set("token", this.config.apiKey);
        const qs = params.toString() ? `?${params.toString()}` : "";
        let res = await this._proxyFetch(`${base}/files${qs}`, { method: "GET", headers });
        if (seq !== this._filesReqSeq) return;

        let rawList = null;
        let rawDirs = [];
        let wsLabel = "";
        if (res?.ok && res.text) {
          const data = JSON.parse(res.text);
          rawList = Array.isArray(data?.files) ? data.files : [];
          rawDirs = Array.isArray(data?.dirs) ? data.dirs : [];
          wsLabel = data?.workspace || "";
        } else if (res?.status === 404) {
          // Fallback for older bridge instances without GET /files: use POST /tools list_dir
          const toolRes = await this._proxyFetch(`${base}/tools`, {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ name: "list_dir", args: { path: ".", recursive: true } }),
          });
          if (seq !== this._filesReqSeq) return;
          if (toolRes?.ok && toolRes.text) {
            const td = JSON.parse(toolRes.text);
            const entries = Array.isArray(td?.entries) ? td.entries : (Array.isArray(td?.result?.entries) ? td.result.entries : null);
            if (entries) {
              rawList = entries
                .filter((e) => e && e.type !== "dir" && e.type !== "directory")
                .map((e) => ({ path: e.path || e.name, name: e.name, size: e.size || 0, modified: e.modified || 0 }));
            }
          }
        }
        if (rawList === null) {
          throw new Error(res?.error || `HTTP ${res?.status || 0}`);
        }
        this.workspaceFiles = rawList.map((f) => this._normalizeWorkspaceFile(f)).filter((f) => f.path);
        this.workspaceDirs = rawDirs.map((d) => String(d || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter(Boolean);
        this.filesLoadError = "";
        if (els?.filesFooterStatus) {
          els.filesFooterStatus.textContent = wsLabel
            ? `${this.workspaceFiles.length} item${this.workspaceFiles.length === 1 ? "" : "s"} · /workspace`
            : `${this.workspaceFiles.length} file${this.workspaceFiles.length === 1 ? "" : "s"}`;
        }
        if (this.selectedWorkspaceFile) {
          const stillThere = this.workspaceFiles.find((f) => f.path === this.selectedWorkspaceFile.path);
          if (!stillThere) this._clearWorkspacePreview();
        }
      } catch (err) {
        if (seq !== this._filesReqSeq) return;
        this.filesLoadError = err.message || String(err);
        if (els?.filesFooterStatus) {
          els.filesFooterStatus.textContent = `Could not load files: ${this.filesLoadError}`;
        }
      }
      if (seq === this._filesReqSeq) {
        this._renderFilesBrowser();
      }
    }

    _getFilteredWorkspaceFiles() {
      const q = (this.filesQuery || "").trim().toLowerCase();
      return this.workspaceFiles.filter((f) => {
        if (this.filesFilter === "media" && !f.isMedia) return false;
        if (this.filesFilter === "image" && !f.isImage) return false;
        if (this.filesFilter === "audio" && !f.isAudio) return false;
        if (this.filesFilter === "video" && !f.isVideo) return false;
        if (this.filesFilter === "code" && f.isMedia) return false;
        if (q && !f.name.toLowerCase().includes(q) && !f.path.toLowerCase().includes(q)) return false;
        return true;
      });
    }

    _renderFilesBrowser() {
      const { els } = this;
      if (!els?.filesBody) return;

      const all = this.workspaceFiles || [];
      const counts = {
        all: all.length,
        media: all.filter((f) => f.isMedia).length,
        image: all.filter((f) => f.isImage).length,
        audio: all.filter((f) => f.isAudio).length,
        video: all.filter((f) => f.isVideo).length,
        code: all.filter((f) => !f.isMedia).length,
      };
      if (els.filesTabs) {
        const labels = { all: "All", media: "Media", image: "Images", audio: "Audio", video: "Video", code: "Files" };
        els.filesTabs.querySelectorAll("[data-files-tab]").forEach((btn) => {
          const key = btn.dataset.filesTab;
          btn.classList.toggle("ag-active", key === this.filesFilter);
          btn.textContent = counts[key] ? `${labels[key]} (${counts[key]})` : labels[key];
        });
      }
      els.filesViewGridBtn?.classList.toggle("ag-active", this.filesView === "grid");
      els.filesViewListBtn?.classList.toggle("ag-active", this.filesView === "list");
      els.filesHiddenBtn?.classList.toggle("ag-active", Boolean(this.filesIncludeHidden));
      els.filesHiddenBtn?.setAttribute("aria-pressed", String(Boolean(this.filesIncludeHidden)));

      const filtered = this._getFilteredWorkspaceFiles();
      if (els.filesCount) els.filesCount.textContent = String(filtered.length);

      if (this.filesFilter === "audio") {
        if (els.filesBreadcrumbs) {
          els.filesBreadcrumbs.hidden = true;
          els.filesBreadcrumbs.innerHTML = "";
        }
        if (els.filesPreview) els.filesPreview.hidden = true;
        this._renderAudioMusicPlayerView();
        return;
      }

      const useFolderNav = this.filesFilter === "all" && !(this.filesQuery || "").trim();
      const curDir = useFolderNav ? (this.filesDir || "") : "";
      let displayFiles = filtered;
      let subDirs = [];

      if (useFolderNav) {
        const dirMap = new Map();
        const prefix = curDir ? `${curDir}/` : "";
        const directFiles = [];
        for (const f of filtered) {
          if (curDir && f.dir !== curDir && !f.path.startsWith(prefix)) continue;
          const rest = curDir ? f.path.slice(prefix.length) : f.path;
          const slashIdx = rest.indexOf("/");
          if (slashIdx >= 0) {
            const childName = rest.slice(0, slashIdx);
            const childPath = curDir ? `${curDir}/${childName}` : childName;
            dirMap.set(childPath, (dirMap.get(childPath) || 0) + 1);
          } else {
            directFiles.push(f);
          }
        }
        for (const d of this.workspaceDirs || []) {
          if (curDir && !d.startsWith(prefix)) continue;
          const rest = curDir ? d.slice(prefix.length) : d;
          if (!rest) continue;
          const childName = rest.split("/")[0];
          const childPath = curDir ? `${curDir}/${childName}` : childName;
          if (!dirMap.has(childPath)) dirMap.set(childPath, 0);
        }
        subDirs = Array.from(dirMap.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([path, count]) => ({ path, name: path.split("/").pop(), count }));
        displayFiles = directFiles;
      }

      if (els.filesBreadcrumbs) {
        if (useFolderNav && (curDir || subDirs.length)) {
          els.filesBreadcrumbs.hidden = false;
          const parts = curDir ? curDir.split("/") : [];
          let crumbHtml = `<button type="button" class="ag-files-crumb${!curDir ? " is-current" : ""}" data-files-dir="">workspace</button>`;
          let acc = "";
          parts.forEach((seg, idx) => {
            acc = acc ? `${acc}/${seg}` : seg;
            const isLast = idx === parts.length - 1;
            crumbHtml += `<span>/</span><button type="button" class="ag-files-crumb${isLast ? " is-current" : ""}" data-files-dir="${escapeHtml(acc)}">${escapeHtml(seg)}</button>`;
          });
          els.filesBreadcrumbs.innerHTML = crumbHtml;
        } else {
          els.filesBreadcrumbs.hidden = true;
          els.filesBreadcrumbs.innerHTML = "";
        }
      }

      if (!subDirs.length && !displayFiles.length) {
        const base = this._nodeBaseUrl();
        if (!base || this.config.adapter !== "http") {
          els.filesBody.innerHTML = `<div class="ag-files-empty">Connect to an Android Node or HTTP bridge to browse workspace files &amp; media.</div>`;
        } else if (this.filesLoadError) {
          els.filesBody.innerHTML =
            `<div class="ag-files-error">` +
            `<div class="ag-files-error-msg">${escapeHtml(this.filesLoadError)}</div>` +
            `<button type="button" class="ag-btn ag-btn-primary" data-files-retry="1">Retry</button>` +
            `</div>`;
        } else {
          els.filesBody.innerHTML = `<div class="ag-files-empty">No matching files or media in this view.</div>`;
        }
        return;
      }

      const selectedPath = this.selectedWorkspaceFile?.path || "";
      const cutPath = this._fileClipboard?.mode === "cut" ? this._fileClipboard.path : "";
      if (this.filesView === "grid") {
        let html = `<div class="ag-files-grid">`;
        for (const d of subDirs) {
          const isCut = cutPath && cutPath === d.path;
          html +=
            `<button type="button" class="ag-file-card${isCut ? " is-cut" : ""}" data-open-dir="${escapeHtml(d.path)}">` +
            `<div class="ag-file-thumb"><div class="ag-file-thumb-icon">` +
            `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>` +
            `<span>FOLDER</span></div></div>` +
            `<div class="ag-file-card-meta">` +
            `<span class="ag-file-card-name">${escapeHtml(d.name)}</span>` +
            `<span class="ag-file-card-sub">${d.count} item${d.count === 1 ? "" : "s"}</span>` +
            `</div></button>`;
        }
        for (const f of displayFiles) {
          const isSel = f.path === selectedPath;
          const isCut = cutPath && cutPath === f.path;
          const fileUrl = this._workspaceFileUrl(f.path);
          const meta = fileTypeMeta(f.name);
          let thumbHtml = "";
          if (f.isImage) {
            const cached = this._imageCache.get(fileUrl);
            thumbHtml =
              `<img class="ag-ws-thumb-img" data-ws-thumb="${escapeHtml(fileUrl)}" alt="${escapeHtml(f.name)}"${cached ? ` src="${escapeHtml(cached)}"` : ""} />` +
              `<span class="ag-file-badge">IMG</span>`;
          } else if (f.isAudio) {
            thumbHtml =
              `<div class="ag-file-thumb-icon" style="color:#a78bfa">` +
              `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>` +
              `<span>AUDIO</span></div><span class="ag-file-badge">AUD</span>`;
          } else if (f.isVideo) {
            thumbHtml =
              `<div class="ag-file-thumb-icon" style="color:#fb7185">` +
              `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg>` +
              `<span>VIDEO</span></div><span class="ag-file-badge">VID</span>`;
          } else {
            thumbHtml =
              `<div class="ag-file-thumb-icon" style="color:${meta.color}">` +
              `<span style="font-size:15px">${escapeHtml(meta.glyph)}</span>` +
              `</div>`;
          }
          html +=
            `<button type="button" class="ag-file-card${isSel ? " is-selected" : ""}${isCut ? " is-cut" : ""}" data-open-file="${escapeHtml(f.path)}">` +
            `<div class="ag-file-thumb">${thumbHtml}</div>` +
            `<div class="ag-file-card-meta">` +
            `<span class="ag-file-card-name" title="${escapeHtml(f.path)}">${escapeHtml(f.name)}</span>` +
            `<span class="ag-file-card-sub">${escapeHtml(formatFileSize(f.size))}${f.modified ? ` · ${escapeHtml(formatRelativeTime(f.modified))}` : ""}</span>` +
            `</div></button>`;
        }
        html += `</div>`;
        els.filesBody.innerHTML = html;
      } else {
        let html = `<div class="ag-files-list">`;
        for (const d of subDirs) {
          const isCut = cutPath && cutPath === d.path;
          html +=
            `<button type="button" class="ag-file-row${isCut ? " is-cut" : ""}" data-open-dir="${escapeHtml(d.path)}">` +
            `<span class="ag-file-row-thumb" style="color:var(--ag-accent)">DIR</span>` +
            `<span class="ag-file-row-main">` +
            `<span class="ag-file-row-name">${escapeHtml(d.name)}</span>` +
            `<span class="ag-file-row-path">${d.count} item${d.count === 1 ? "" : "s"}</span>` +
            `</span><span class="ag-file-row-size">&#8250;</span></button>`;
        }
        for (const f of displayFiles) {
          const isSel = f.path === selectedPath;
          const isCut = cutPath && cutPath === f.path;
          const fileUrl = this._workspaceFileUrl(f.path);
          const meta = fileTypeMeta(f.name);
          let thumbHtml = "";
          if (f.isImage) {
            const cached = this._imageCache.get(fileUrl);
            thumbHtml = `<img class="ag-ws-thumb-img" data-ws-thumb="${escapeHtml(fileUrl)}" alt="${escapeHtml(f.name)}"${cached ? ` src="${escapeHtml(cached)}"` : ""} />`;
          } else if (f.isAudio) {
            thumbHtml = `<span style="color:#a78bfa">AUD</span>`;
          } else if (f.isVideo) {
            thumbHtml = `<span style="color:#fb7185">VID</span>`;
          } else {
            thumbHtml = `<span style="color:${meta.color}">${escapeHtml(meta.glyph)}</span>`;
          }
          html +=
            `<button type="button" class="ag-file-row${isSel ? " is-selected" : ""}${isCut ? " is-cut" : ""}" data-open-file="${escapeHtml(f.path)}">` +
            `<span class="ag-file-row-thumb">${thumbHtml}</span>` +
            `<span class="ag-file-row-main">` +
            `<span class="ag-file-row-name">${escapeHtml(f.name)}</span>` +
            `<span class="ag-file-row-path">${escapeHtml(f.dir ? `${f.dir}/` : "/workspace")}</span>` +
            `</span>` +
            `<span class="ag-file-row-size">${escapeHtml(formatFileSize(f.size))}</span>` +
            `</button>`;
        }
        html += `</div>`;
        els.filesBody.innerHTML = html;
      }

      // Lazily hydrate workspace image thumbnails through the CORS-safe proxy cache
      els.filesBody.querySelectorAll("img.ag-ws-thumb-img").forEach((img) => {
        const url = img.dataset.wsThumb;
        if (!url || img.getAttribute("src")) return;
        this._proxyFetchMedia(url).then((dataUrl) => {
          if (dataUrl && img.isConnected) img.src = dataUrl;
        }).catch(() => {});
      });
    }

    async _selectWorkspaceFile(file) {
      if (!file) return;
      const { els } = this;
      this._stopWorkspacePreviewMedia();
      this.selectedWorkspaceFile = file;
      this._renderFilesBrowser();

      if (!els?.filesPreview || !els?.filesPreviewStage) return;
      els.filesPreview.hidden = false;
      els.filesPreviewName.textContent = file.path;
      els.filesPreviewMeta.textContent = [
        formatFileSize(file.size),
        file.modified ? formatRelativeTime(file.modified) : "",
      ].filter(Boolean).join(" · ");

      const list = this._getFilteredWorkspaceFiles();
      const idx = list.findIndex((f) => f.path === file.path);
      if (els.filesPrevBtn) els.filesPrevBtn.disabled = idx <= 0;
      if (els.filesNextBtn) els.filesNextBtn.disabled = idx < 0 || idx >= list.length - 1;

      const stage = els.filesPreviewStage;
      const url = this._workspaceFileUrl(file.path);

      if (file.isAudio) {
        this._stopWorkspacePreviewMedia();
        this.selectedWorkspaceFile = null;
        if (els?.filesPreview) els.filesPreview.hidden = true;
        this.filesFilter = "audio";
        this.filesDir = "";
        this._playAudioTrack(file, this._getAudioTracks());
        this._renderFilesBrowser();
        return;
      }

      if (file.isImage) {
        stage.innerHTML = `<div class="ag-files-empty" style="padding:14px">Loading image…</div>`;
        const dataUrl = await this._proxyFetchMedia(url);
        if (this.selectedWorkspaceFile?.path !== file.path) return;
        if (!dataUrl) {
          stage.innerHTML = `<div class="ag-files-empty" style="padding:14px">Could not load image preview.</div>`;
          return;
        }
        stage.innerHTML = `<img class="ag-files-preview-img" src="${escapeHtml(dataUrl)}" alt="${escapeHtml(file.name)}" title="Click to zoom" />`;
        stage.querySelector("img")?.addEventListener("click", () => {
          this._openImageLightbox(dataUrl, file.name, url);
        });
      } else if (file.isVideo) {
        stage.innerHTML = `<video class="ag-files-preview-video" controls playsinline preload="metadata"></video>`;
        const video = stage.querySelector("video");
        if (video) {
          video.volume = this._effectiveMediaVolume();
          video.muted = Boolean(this.config?.mediaMuted);
          video.addEventListener("loadedmetadata", () => {
            if (!video.isConnected) return;
            // Reclassify video files with no visual video track/data as audio files
            if (video.videoWidth === 0 || video.videoHeight === 0) {
              this._audioOnlyPaths.add(file.path);
              file.isVideo = false;
              file.isAudio = true;
              file.category = "audio";
              try { video.pause(); } catch {}
              this.selectedWorkspaceFile = null;
              if (els?.filesPreview) els.filesPreview.hidden = true;
              stage.innerHTML = "";
              this.filesFilter = "audio";
              this._playAudioTrack(file, this._getAudioTracks());
              this._renderFilesBrowser();
            }
          });
          video.addEventListener("play", () => {
            video.volume = this._effectiveMediaVolume();
            video.muted = Boolean(this.config?.mediaMuted);
            for (const pill of this.rootEl?.querySelectorAll(".ag-audio-pill.is-playing") || []) {
              if (pill._agAudio && !pill._agAudio.paused) pill._agAudio.pause();
            }
            if (this._player?.audio && !this._player.audio.paused) {
              try { this._player.audio.pause(); } catch {}
            }
          });
          video.addEventListener("volumechange", () => {
            if (!video.isConnected) return;
            const nextPct = Math.round(video.volume * 100);
            if (nextPct !== this._getMediaVolumePct() || Boolean(video.muted) !== Boolean(this.config?.mediaMuted)) {
              this._setMediaOutputLevel(nextPct, Boolean(video.muted), true);
            }
          });
          const blobUrl = await this._fetchMediaBlobUrl(url);
          if (this.selectedWorkspaceFile?.path !== file.path) return;
          video.src = blobUrl || url;
        }
      } else if (
        file.size <= 250 * 1024 &&
        (file.category === "code" ||
          /\.(txt|md|json|csv|xml|ya?ml|py|js|ts|jsx|tsx|kt|java|c|cpp|h|rs|go|sh|html|css|log|ini|cfg|toml|sql)$/i.test(file.name))
      ) {
        stage.innerHTML = `<div class="ag-files-empty" style="padding:14px">Loading file…</div>`;
        try {
          const headers = {};
          if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
          const res = await this._proxyFetch(url, { method: "GET", headers });
          if (this.selectedWorkspaceFile?.path !== file.path) return;
          if (!res?.ok) throw new Error(res?.error || `HTTP ${res?.status || 0}`);
          const text = String(res.text || "");
          const shown = text.length > 40000 ? `${text.slice(0, 40000)}\n\n… [truncated for preview]` : text;
          stage.innerHTML = `<pre class="ag-files-preview-code">${escapeHtml(shown || "(empty file)")}</pre>`;
        } catch (err) {
          stage.innerHTML = `<div class="ag-files-empty" style="padding:14px">Preview unavailable: ${escapeHtml(err.message || String(err))}</div>`;
        }
      } else {
        const meta = fileTypeMeta(file.name);
        stage.innerHTML =
          `<div class="ag-files-empty" style="padding:16px">` +
          `<div style="font-size:20px;font-weight:700;color:${meta.color};margin-bottom:6px">${escapeHtml(meta.glyph)}</div>` +
          `<div>${escapeHtml(file.name)} (${escapeHtml(formatFileSize(file.size))})</div>` +
          `<div style="margin-top:4px;opacity:0.8">Use Download or Attach to work with this file.</div>` +
          `</div>`;
      }
    }

    async _attachWorkspaceFileToChat(file) {
      if (!file) return;
      const base = this._nodeBaseUrl();
      // Fast path: when connected to an Android Node / HTTP bridge, reference the file already on disk
      // instead of downloading + base64-reuploading it (works for 250 MB files instantly!)
      if (base && this.config.adapter === "http" && file.path) {
        this.pendingAttachments.push({
          name: file.name || file.path.split("/").pop() || "file",
          mimeType: file.mime || "application/octet-stream",
          size: file.size || 0,
          workspacePath: file.path,
          dataBase64: "",
          textContent: "",
          previewUrl: "",
        });
        this._renderPendingAttachments();
        this.closeFilesBrowser();
        this.els?.input?.focus();
        return;
      }
      const url = this._workspaceFileUrl(file.path);
      if (!url) return;
      const btn = this.els?.filesAttachBtn;
      if (btn) btn.disabled = true;
      try {
        const mediaSrc = (await this._fetchMediaBlobUrl(url)) || (await this._proxyFetchMedia(url));
        if (!mediaSrc) throw new Error("Could not fetch file");
        const fetched = await fetch(mediaSrc);
        const blob = await fetched.blob();
        const fileObj = new File([blob], file.name, { type: file.mime || blob.type || "application/octet-stream" });
        await this._addChatFiles([fileObj]);
        this.closeFilesBrowser();
        this.els?.input?.focus();
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Attach failed: ${err.message || err}`;
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async _downloadWorkspaceFile(file) {
      if (!file) return;
      const url = this._workspaceFileUrl(file.path);
      if (!url) return;
      const dlUrl = `${url}${url.includes("?") ? "&" : "?"}download=1`;
      if (this.els?.filesFooterStatus) {
        this.els.filesFooterStatus.textContent = `Downloading ${file.name}…`;
      }
      try {
        // 1. Prefer Chrome's native downloads API via background worker (streams any size, no CORS/base64 cap)
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          const res = await chrome.runtime.sendMessage({
            type: "AG_DOWNLOAD_FILE",
            url: dlUrl,
            filename: file.name,
            saveAs: false,
          }).catch(() => null);
          if (res?.ok) {
            if (this.els?.filesFooterStatus) {
              this.els.filesFooterStatus.textContent = `Started download: ${file.name}`;
            }
            return;
          }
        }
        // 2. Fallback: fetch Blob and trigger same-origin ObjectURL download (no target="_blank"!)
        const headers = {};
        if (this.config?.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        let blob = null;
        try {
          const resp = await fetch(dlUrl, { method: "GET", headers });
          if (resp.ok) blob = await resp.blob();
        } catch {}
        if (!blob) {
          const mediaSrc = (await this._fetchMediaBlobUrl(url)) || (await this._proxyFetchMedia(url));
          if (mediaSrc) {
            const r2 = await fetch(mediaSrc);
            if (r2.ok) blob = await r2.blob();
          }
        }
        if (!blob) throw new Error("Could not fetch file for download");
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download = file.name;
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          a.remove();
          try { URL.revokeObjectURL(objUrl); } catch {}
        }, 2000);
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Downloaded ${file.name}`;
        }
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Download failed: ${err?.message || err}`;
        }
      }
    }

    async _uploadFileToWorkspace(file, targetRelPath) {
      const base = this._nodeBaseUrl();
      if (!base || this.config.adapter !== "http") {
        throw new Error("Connect to an Android Node or HTTP bridge first");
      }
      const cleanRel = String(targetRelPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
      const encoded = cleanRel.split("/").map(encodeURIComponent).join("/");
      const tokQ = this.config?.apiKey ? `?token=${encodeURIComponent(this.config.apiKey)}` : "";
      const putUrl = `${base}/files/${encoded}${tokQ}`;
      const headers = {
        "Content-Type": file.type || "application/octet-stream",
      };
      if (this.config?.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;

      // 1. Direct streaming binary PUT (zero base64 overhead, works up to 250 MB in sidePanel & HTTPS tunnels)
      try {
        const resp = await fetch(putUrl, { method: "PUT", headers, body: file });
        const txt = await resp.text().catch(() => "");
        if (resp.ok) {
          const data = txt ? JSON.parse(txt) : {};
          return data?.path || cleanRel;
        }
        if (resp.status !== 0 && resp.status !== 405) {
          let errMsg = `HTTP ${resp.status}`;
          try { const j = JSON.parse(txt); if (j?.error) errMsg = j.error; } catch {}
          throw new Error(errMsg);
        }
      } catch (directErr) {
        // 2. Fallback via background worker when mixed-content blocks direct HTTP fetch in content scripts
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage && file.size <= 45 * 1024 * 1024) {
          const dataUrl = await this._readFileAsDataUrl(file);
          const comma = dataUrl.indexOf(",");
          const bodyBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
          const res = await chrome.runtime.sendMessage({
            type: "AG_PROXY_FETCH",
            url: putUrl,
            method: "PUT",
            headers,
            bodyBase64,
          });
          if (res?.ok) {
            const data = res.text ? JSON.parse(res.text) : {};
            return data?.path || cleanRel;
          }
          throw new Error(res?.error || directErr?.message || "Upload failed");
        }
        throw directErr;
      }
      return cleanRel;
    }

    async _uploadWorkspaceFiles(fileList) {
      const files = Array.from(fileList || []).filter(Boolean);
      if (!files.length) return;
      const base = this._nodeBaseUrl();
      if (!base || this.config.adapter !== "http") {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = "Connect to an Android Node or HTTP bridge to upload files.";
        }
        return;
      }
      const maxBytes = 250 * 1024 * 1024;
      const targetDir = this.filesFilter === "all" ? (this.filesDir || "") : "";
      let uploaded = 0;
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (f.size > maxBytes) {
          if (this.els?.filesFooterStatus) {
            this.els.filesFooterStatus.textContent = `Skipped "${f.name}" — exceeds 250 MB limit.`;
          }
          continue;
        }
        const safeName = (f.name || `upload_${Date.now()}`).replace(/[\\/]+/g, "_");
        const relPath = targetDir ? `${targetDir}/${safeName}` : safeName;
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Uploading ${i + 1}/${files.length}: ${safeName} (${formatFileSize(f.size)})…`;
        }
        try {
          await this._uploadFileToWorkspace(f, relPath);
          uploaded++;
        } catch (err) {
          if (this.els?.filesFooterStatus) {
            this.els.filesFooterStatus.textContent = `Upload failed for ${safeName}: ${err?.message || err}`;
          }
        }
      }
      if (uploaded > 0) {
        await this.refreshWorkspaceFiles();
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Uploaded ${uploaded} file${uploaded === 1 ? "" : "s"} to ${targetDir ? `/workspace/${targetDir}` : "/workspace"}`;
        }
      }
    }

    async _createWorkspaceFolder() {
      const base = this._nodeBaseUrl();
      if (!base || this.config.adapter !== "http") return;
      const curDir = this.filesFilter === "all" ? (this.filesDir || "") : "";
      const folderName = await this._openFilePromptModal({
        title: "New Folder",
        subtitle: curDir ? `/workspace/${curDir}` : "/workspace",
        placeholder: "folder-name",
        confirmText: "Create",
      });
      if (!folderName) return;
      const clean = folderName.trim().replace(/^\/+|\/+$/g, "");
      if (!clean) return;
      const rel = curDir ? `${curDir}/${clean}` : clean;
      try {
        const headers = { "Content-Type": "application/json" };
        if (this.config?.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const tokQ = this.config?.apiKey ? `?token=${encodeURIComponent(this.config.apiKey)}` : "";
        const res = await this._proxyFetch(`${base}/files/mkdir${tokQ}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ path: rel }),
        });
        if (!res?.ok) throw new Error(res?.error || `HTTP ${res?.status || 0}`);
        await this.refreshWorkspaceFiles();
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Created /workspace/${rel}/`;
        }
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Create folder failed: ${err?.message || err}`;
        }
      }
    }

    async _trainVoiceOnWorkspaceFile(file) {
      if (!file?.path) return;
      const base = this._nodeBaseUrl();
      if (!base || this.config.adapter !== "http") return;
      if (this.els?.filesFooterStatus) {
        this.els.filesFooterStatus.textContent = `Training voice on ${file.name}…`;
      }
      try {
        const headers = { "Content-Type": "application/json" };
        if (this.config?.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const tokQ = this.config?.apiKey ? `?token=${encodeURIComponent(this.config.apiKey)}` : "";
        const res = await this._proxyFetch(`${base}/voice/train${tokQ}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ path: file.path }),
        });
        const data = res?.text ? JSON.parse(res.text) : {};
        if (!res?.ok || data?.ok === false) {
          throw new Error(data?.output || res?.error || `HTTP ${res?.status || 0}`);
        }
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Voice trained on ${file.name}`;
        }
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Voice train failed: ${err?.message || err}`;
        }
      }
    }

    async _deleteWorkspaceFile(file, isDir = false) {
      if (!file) return;
      const targetPath = typeof file === "string" ? file : file.path;
      if (!targetPath) return;
      const base = this._nodeBaseUrl();
      if (!base) return;
      if (!confirm(`Delete ${isDir ? "folder " : ""}/workspace/${targetPath}?`)) return;
      try {
        const encoded = targetPath.split("/").map(encodeURIComponent).join("/");
        const headers = {};
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const tokQ = this.config?.apiKey ? `?token=${encodeURIComponent(this.config.apiKey)}` : "";
        const res = await this._proxyFetch(`${base}/files/${encoded}${tokQ}`, { method: "DELETE", headers });
        if (!res?.ok) throw new Error(res?.error || `HTTP ${res?.status || 0}`);
        if (this._fileClipboard?.path === targetPath) this._fileClipboard = null;
        this._clearWorkspacePreview();
        await this.refreshWorkspaceFiles();
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Delete failed: ${err.message || err}`;
        }
      }
    }

    _closeFileContextMenu() {
      if (this._ctxMenuEl) {
        this._ctxMenuEl.remove();
        this._ctxMenuEl = null;
      }
      if (this._ctxCleanup) {
        try { this._ctxCleanup(); } catch {}
        this._ctxCleanup = null;
      }
    }

    _closeFilePromptModal() {
      if (this._fileModalEl) {
        this._fileModalEl.remove();
        this._fileModalEl = null;
      }
    }

    _openFilePromptModal({ title, subtitle = "", value = "", placeholder = "", confirmText = "Save", selectStem = false }) {
      this._closeFilePromptModal();
      return new Promise((resolve) => {
        const backdrop = document.createElement("div");
        backdrop.className = "ag-file-modal-backdrop";
        backdrop.innerHTML =
          `<div class="ag-file-modal" role="dialog" aria-modal="true">` +
          `<div class="ag-file-modal-title">${escapeHtml(title)}</div>` +
          (subtitle ? `<div class="ag-file-modal-sub" title="${escapeHtml(subtitle)}">${escapeHtml(subtitle)}</div>` : "") +
          `<input type="text" class="ag-file-modal-input" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" />` +
          `<div class="ag-file-modal-actions">` +
          `<button type="button" class="ag-btn" data-modal-cancel="1">Cancel</button>` +
          `<button type="button" class="ag-btn ag-btn-primary" data-modal-ok="1">${escapeHtml(confirmText)}</button>` +
          `</div></div>`;
        const input = backdrop.querySelector(".ag-file-modal-input");
        const finish = (val) => {
          document.removeEventListener("keydown", onKey, true);
          backdrop.remove();
          if (this._fileModalEl === backdrop) this._fileModalEl = null;
          resolve(val);
        };
        const onKey = (ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            finish(null);
          } else if (ev.key === "Enter" && ev.target === input) {
            ev.preventDefault();
            ev.stopPropagation();
            finish(input.value);
          }
        };
        backdrop.addEventListener("click", (ev) => {
          if (ev.target === backdrop || ev.target.closest("[data-modal-cancel]")) {
            finish(null);
          } else if (ev.target.closest("[data-modal-ok]")) {
            finish(input.value);
          }
        });
        document.addEventListener("keydown", onKey, true);
        this.rootEl.appendChild(backdrop);
        this._fileModalEl = backdrop;
        setTimeout(() => {
          input?.focus();
          if (input) {
            if (selectStem && value.includes(".") && !value.startsWith(".")) {
              input.setSelectionRange(0, value.lastIndexOf("."));
            } else {
              input.select();
            }
          }
        }, 15);
      });
    }

    _rewriteLocalPathReferences(fromPath, toPath) {
      const prefix = `${fromPath}/`;
      const remap = (p) => {
        if (!p) return p;
        if (p === fromPath) return toPath;
        if (p.startsWith(prefix)) return `${toPath}/${p.slice(prefix.length)}`;
        return p;
      };
      // Update playlists so renamed/moved tracks never become orphaned
      let plChanged = false;
      for (const pl of this.playlists || []) {
        if (!Array.isArray(pl.tracks)) continue;
        pl.tracks = pl.tracks.map((tp) => {
          const next = remap(tp);
          if (next !== tp) plChanged = true;
          return next;
        });
      }
      if (plChanged) this._savePlaylists?.();

      // Update active player track & queue references
      const p = this._player;
      if (p?.track) {
        const nextP = remap(p.track.path);
        if (nextP !== p.track.path) {
          p.track = {
            ...p.track,
            path: nextP,
            name: nextP.split("/").pop() || p.track.name,
            dir: nextP.includes("/") ? nextP.slice(0, nextP.lastIndexOf("/")) : "",
          };
        }
      }
      if (Array.isArray(p?.queue)) {
        p.queue = p.queue.map((tr) => {
          if (!tr) return tr;
          const nextP = remap(tr.path);
          if (nextP === tr.path) return tr;
          return {
            ...tr,
            path: nextP,
            name: nextP.split("/").pop() || tr.name,
            dir: nextP.includes("/") ? nextP.slice(0, nextP.lastIndexOf("/")) : "",
          };
        });
      }
      if (this.selectedWorkspaceFile) {
        const nextSel = remap(this.selectedWorkspaceFile.path);
        if (nextSel !== this.selectedWorkspaceFile.path) {
          this.selectedWorkspaceFile = {
            ...this.selectedWorkspaceFile,
            path: nextSel,
            name: nextSel.split("/").pop() || this.selectedWorkspaceFile.name,
            dir: nextSel.includes("/") ? nextSel.slice(0, nextSel.lastIndexOf("/")) : "",
          };
        }
      }
      if (this.filesDir) {
        this.filesDir = remap(this.filesDir);
      }
    }

    async _moveWorkspacePath(fromPath, toPath) {
      const base = this._nodeBaseUrl();
      if (!base) throw new Error("Not connected to a World");
      const headers = { "Content-Type": "application/json", Accept: "application/json" };
      if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
      const tokQ = this.config?.apiKey ? `?token=${encodeURIComponent(this.config.apiKey)}` : "";
      let res = await this._proxyFetch(`${base}/files/move${tokQ}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ from: fromPath, to: toPath }),
      });
      if (res?.status === 404) {
        // Fallback for older desktop bridges exposing move_file via POST /tools
        res = await this._proxyFetch(`${base}/tools`, {
          method: "POST",
          headers,
          body: JSON.stringify({ name: "move_file", args: { src: fromPath, dst: toPath } }),
        });
      }
      if (!res?.ok) {
        let msg = res?.error || `HTTP ${res?.status || 0}`;
        try {
          const j = JSON.parse(res?.text || "{}");
          if (j?.error) msg = j.error;
        } catch {}
        throw new Error(msg);
      }
      let finalTo = toPath;
      try {
        const j = JSON.parse(res.text || "{}");
        if (j?.to) finalTo = String(j.to);
      } catch {}
      this._rewriteLocalPathReferences(fromPath, finalTo);
      return finalTo;
    }

    _cutWorkspaceItem(path, name, isDir = false) {
      if (!path) return;
      this._fileClipboard = {
        mode: "cut",
        path,
        name: name || path.split("/").pop() || path,
        isDir: Boolean(isDir),
      };
      if (this.els?.filesFooterStatus) {
        this.els.filesFooterStatus.textContent = `Cut "${this._fileClipboard.name}" — right-click a folder to Paste`;
      }
      this._renderFilesBrowser();
    }

    async _pasteWorkspaceItem(destDir = "") {
      const clip = this._fileClipboard;
      if (!clip || clip.mode !== "cut") return;
      const cleanDestDir = String(destDir || "").replace(/^\/+|\/+$/g, "");
      const targetPath = cleanDestDir ? `${cleanDestDir}/${clip.name}` : clip.name;
      if (targetPath === clip.path) {
        this._fileClipboard = null;
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `"${clip.name}" is already in this folder`;
        }
        this._renderFilesBrowser();
        return;
      }
      if (clip.isDir && targetPath.startsWith(`${clip.path}/`)) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = "Cannot paste a folder inside itself";
        }
        return;
      }
      if (this.els?.filesFooterStatus) {
        this.els.filesFooterStatus.textContent = `Moving "${clip.name}"…`;
      }
      try {
        const finalTo = await this._moveWorkspacePath(clip.path, targetPath);
        this._fileClipboard = null;
        await this.refreshWorkspaceFiles();
        this._syncMusicPlayerUI();
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Moved to /workspace/${finalTo}`;
        }
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Paste failed: ${err.message || err}`;
        }
      }
    }

    async _renameWorkspaceItem(path, currentName, isDir = false) {
      if (!path) return;
      const name = currentName || path.split("/").pop() || path;
      const nextRaw = await this._openFilePromptModal({
        title: isDir ? "Rename Folder" : "Rename File",
        subtitle: `/workspace/${path}`,
        value: name,
        placeholder: isDir ? "Folder name" : "File name",
        confirmText: "Rename",
        selectStem: !isDir,
      });
      if (nextRaw === null) return;
      const nextName = String(nextRaw).trim();
      if (!nextName || nextName === name) return;
      if (nextName.includes("/") || nextName.includes("\\") || nextName === "." || nextName === "..") {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = "Name cannot contain slashes or relative segments";
        }
        return;
      }
      const parentDir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      const toPath = parentDir ? `${parentDir}/${nextName}` : nextName;
      if (this.els?.filesFooterStatus) {
        this.els.filesFooterStatus.textContent = `Renaming to "${nextName}"…`;
      }
      try {
        const finalTo = await this._moveWorkspacePath(path, toPath);
        if (this._fileClipboard?.path === path) {
          this._fileClipboard = { ...this._fileClipboard, path: finalTo, name: nextName };
        }
        await this.refreshWorkspaceFiles();
        this._syncMusicPlayerUI();
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Renamed to ${nextName}`;
        }
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Rename failed: ${err.message || err}`;
        }
      }
    }

    async _editAudioArtist(file) {
      if (!file || !file.path) return;
      const nextRaw = await this._openFilePromptModal({
        title: "Change Artist Metadata",
        subtitle: file.title || file.name,
        value: file.artist || "",
        placeholder: "Artist name (leave blank to clear)",
        confirmText: "Save Artist",
        selectStem: false,
      });
      if (nextRaw === null) return;
      const nextArtist = String(nextRaw).trim();
      const base = this._nodeBaseUrl();
      if (!base) return;
      if (this.els?.filesFooterStatus) {
        this.els.filesFooterStatus.textContent = `Updating artist metadata…`;
      }
      try {
        const headers = { "Content-Type": "application/json", Accept: "application/json" };
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const tokQ = this.config?.apiKey ? `?token=${encodeURIComponent(this.config.apiKey)}` : "";
        const res = await this._proxyFetch(`${base}/files/metadata${tokQ}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ path: file.path, artist: nextArtist }),
        });
        if (!res?.ok) {
          let msg = res?.error || `HTTP ${res?.status || 0}`;
          try {
            const j = JSON.parse(res?.text || "{}");
            if (j?.error) msg = j.error;
          } catch {}
          throw new Error(msg);
        }
        file.artist = nextArtist;
        const found = this.workspaceFiles.find((x) => x.path === file.path);
        if (found) found.artist = nextArtist;
        if (this._player?.track?.path === file.path) {
          this._player.track = { ...this._player.track, artist: nextArtist };
        }
        if (Array.isArray(this._player?.queue)) {
          this._player.queue = this._player.queue.map((tr) =>
            tr && tr.path === file.path ? { ...tr, artist: nextArtist } : tr
          );
        }
        this._renderFilesBrowser();
        this._syncMusicPlayerUI();
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = nextArtist
            ? `Artist set to "${nextArtist}"`
            : "Cleared artist metadata";
        }
      } catch (err) {
        if (this.els?.filesFooterStatus) {
          this.els.filesFooterStatus.textContent = `Metadata update failed: ${err.message || err}`;
        }
      }
    }

    _showFileContextMenu(clientX, clientY, headerText, items) {
      this._closeFileContextMenu();
      const menu = document.createElement("div");
      menu.className = "ag-ctx-menu";
      menu.setAttribute("role", "menu");
      if (headerText) {
        const hdr = document.createElement("div");
        hdr.className = "ag-ctx-header";
        hdr.textContent = headerText;
        hdr.title = headerText;
        menu.appendChild(hdr);
      }
      for (const item of items) {
        if (item.sep) {
          const sep = document.createElement("div");
          sep.className = "ag-ctx-sep";
          menu.appendChild(sep);
          continue;
        }
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          "ag-ctx-item" +
          (item.danger ? " is-danger" : item.accent ? " is-accent" : "");
        btn.disabled = Boolean(item.disabled);
        const left = document.createElement("span");
        left.className = "ag-ctx-item-left";
        left.textContent = item.label;
        btn.appendChild(left);
        if (item.hint) {
          const hint = document.createElement("span");
          hint.className = "ag-ctx-item-hint";
          hint.textContent = item.hint;
          btn.appendChild(hint);
        }
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this._closeFileContextMenu();
          if (!item.disabled && typeof item.onClick === "function") {
            item.onClick();
          }
        });
        menu.appendChild(btn);
      }

      menu.style.left = `${clientX}px`;
      menu.style.top = `${clientY}px`;
      this.rootEl.appendChild(menu);
      this._ctxMenuEl = menu;

      // Clamp inside viewport so menu never clips off the edge of the slide-out
      const rect = menu.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth || 400;
      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const clampedX = Math.max(8, Math.min(clientX, vw - rect.width - 8));
      const clampedY = Math.max(8, Math.min(clientY, vh - rect.height - 8));
      menu.style.left = `${clampedX}px`;
      menu.style.top = `${clampedY}px`;

      const onOutside = (ev) => {
        if (!menu.contains(ev.target)) this._closeFileContextMenu();
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          this._closeFileContextMenu();
        }
      };
      const onScroll = () => this._closeFileContextMenu();
      setTimeout(() => {
        document.addEventListener("pointerdown", onOutside, true);
        document.addEventListener("keydown", onKey, true);
        this.els?.filesBody?.addEventListener("scroll", onScroll, { passive: true });
      }, 0);
      this._ctxCleanup = () => {
        document.removeEventListener("pointerdown", onOutside, true);
        document.removeEventListener("keydown", onKey, true);
        this.els?.filesBody?.removeEventListener("scroll", onScroll);
      };
    }

    _handleFilesContextMenu(e) {
      if (!this.filesOpen) return;
      if (e.target.closest("input, textarea")) return;
      e.preventDefault();
      e.stopPropagation();

      const clip = this._fileClipboard;
      const hasClip = Boolean(clip && clip.mode === "cut");
      const clipHint = hasClip ? clip.name : "";

      // 1. Audio Music Player track row
      const trackEl = e.target.closest("[data-track-play]");
      if (trackEl) {
        const trackPath = trackEl.dataset.trackPlay || "";
        const file = this.workspaceFiles.find((f) => f.path === trackPath);
        if (!file) return;
        const isPlayingThis = this._player.track?.path === file.path && this._player.playing;
        const targetDir = file.dir || "";
        const items = [
          {
            label: isPlayingThis ? "Pause" : "Play",
            onClick: () => {
              if (this._player.track?.path === file.path) this._toggleMusicPlayPause();
              else this._playAudioTrack(file, this._getActiveAudioQueue());
            },
          },
          {
            label: "Change Artist…",
            hint: file.artist || "None",
            accent: true,
            onClick: () => this._editAudioArtist(file),
          },
          { sep: true },
          {
            label: "Cut",
            onClick: () => this._cutWorkspaceItem(file.path, file.name, false),
          },
          {
            label: "Paste",
            hint: clipHint,
            disabled: !hasClip,
            onClick: () => this._pasteWorkspaceItem(targetDir),
          },
          {
            label: "Rename…",
            onClick: () => this._renameWorkspaceItem(file.path, file.name, false),
          },
          { sep: true },
          {
            label: "Add to Playlist…",
            onClick: () => {
              this.playlistPickerTrackPath = file.path;
              this._renderFilesBrowser();
            },
          },
          {
            label: "Train Voice on Clip",
            accent: true,
            onClick: () => this._trainVoiceOnWorkspaceFile(file),
          },
          {
            label: "Attach to Chat",
            onClick: () => this._attachWorkspaceFileToChat(file),
          },
          {
            label: "Download",
            onClick: () => this._downloadWorkspaceFile(file),
          },
          {
            label: "Delete",
            danger: true,
            onClick: () => this._deleteWorkspaceFile(file, false),
          },
        ];
        this._showFileContextMenu(e.clientX, e.clientY, file.title || file.name, items);
        return;
      }

      // 2. Regular workspace file card / row
      const fileEl = e.target.closest("[data-open-file]");
      if (fileEl) {
        const filePath = fileEl.dataset.openFile || "";
        const file = this.workspaceFiles.find((f) => f.path === filePath);
        if (!file) return;
        const targetDir = file.dir || this.filesDir || "";
        const items = [
          {
            label: "Cut",
            onClick: () => this._cutWorkspaceItem(file.path, file.name, false),
          },
          {
            label: "Paste",
            hint: clipHint,
            disabled: !hasClip,
            onClick: () => this._pasteWorkspaceItem(targetDir),
          },
          {
            label: "Rename…",
            onClick: () => this._renameWorkspaceItem(file.path, file.name, false),
          },
        ];
        if (file.isAudio) {
          items.push({
            label: "Train Voice on Clip",
            accent: true,
            onClick: () => this._trainVoiceOnWorkspaceFile(file),
          });
          items.push({
            label: "Change Artist…",
            hint: file.artist || "None",
            accent: true,
            onClick: () => this._editAudioArtist(file),
          });
        }
        items.push(
          { sep: true },
          {
            label: "Attach to Chat",
            onClick: () => this._attachWorkspaceFileToChat(file),
          },
          {
            label: "Download",
            onClick: () => this._downloadWorkspaceFile(file),
          },
          {
            label: "Copy Path",
            onClick: async () => {
              const p = `/workspace/${file.path}`;
              try {
                await navigator.clipboard.writeText(p);
                if (this.els?.filesFooterStatus) this.els.filesFooterStatus.textContent = `Copied ${p}`;
              } catch {}
            },
          },
          {
            label: "Delete",
            danger: true,
            onClick: () => this._deleteWorkspaceFile(file, false),
          }
        );
        this._showFileContextMenu(e.clientX, e.clientY, file.name, items);
        return;
      }

      // 3. Folder card / row
      const dirEl = e.target.closest("[data-open-dir]");
      if (dirEl) {
        const dirPath = dirEl.dataset.openDir || "";
        if (!dirPath) return;
        const dirName = dirPath.split("/").pop() || dirPath;
        const items = [
          {
            label: "Open Folder",
            onClick: () => {
              this.filesDir = dirPath;
              this._renderFilesBrowser();
            },
          },
          { sep: true },
          {
            label: "Cut",
            onClick: () => this._cutWorkspaceItem(dirPath, dirName, true),
          },
          {
            label: "Paste into Folder",
            hint: clipHint,
            disabled: !hasClip,
            accent: hasClip,
            onClick: () => this._pasteWorkspaceItem(dirPath),
          },
          {
            label: "Rename…",
            onClick: () => this._renameWorkspaceItem(dirPath, dirName, true),
          },
          { sep: true },
          {
            label: "Delete Folder",
            danger: true,
            onClick: () => this._deleteWorkspaceFile(dirPath, true),
          },
        ];
        this._showFileContextMenu(e.clientX, e.clientY, `${dirName}/`, items);
        return;
      }

      // 4. Empty area inside filesBody
      const curDir = this.filesFilter === "all" ? (this.filesDir || "") : "";
      const items = [
        {
          label: "Upload Files…",
          accent: true,
          onClick: () => this.els?.filesUploadInput?.click(),
        },
        {
          label: "New Folder…",
          onClick: () => this._createWorkspaceFolder(),
        },
        { sep: true },
        {
          label: curDir ? `Paste into ${curDir.split("/").pop()}/` : "Paste here",
          hint: clipHint,
          disabled: !hasClip,
          accent: hasClip,
          onClick: () => this._pasteWorkspaceItem(curDir),
        },
      ];
      if (hasClip) {
        items.push({
          label: "Cancel Cut",
          onClick: () => {
            this._fileClipboard = null;
            if (this.els?.filesFooterStatus) this.els.filesFooterStatus.textContent = "Cut cancelled";
            this._renderFilesBrowser();
          },
        });
      }
      items.push(
        { sep: true },
        {
          label: "Refresh",
          onClick: () => this.refreshWorkspaceFiles(),
        }
      );
      this._showFileContextMenu(e.clientX, e.clientY, curDir ? `/workspace/${curDir}` : "/workspace", items);
    }

    _bindFilesBrowserEvents() {
      const { els } = this;
      els?.filesBody?.addEventListener("contextmenu", (e) => this._handleFilesContextMenu(e));
      els?.filesBackdrop?.addEventListener("click", () => this.closeFilesBrowser());
      els?.filesCloseBtn?.addEventListener("click", () => this.closeFilesBrowser());
      els?.filesUploadBtn?.addEventListener("click", () => els?.filesUploadInput?.click());
      els?.filesUploadInput?.addEventListener("change", () => {
        const list = els.filesUploadInput.files;
        if (list && list.length) this._uploadWorkspaceFiles(list);
        els.filesUploadInput.value = "";
      });
      els?.filesMkdirBtn?.addEventListener("click", () => this._createWorkspaceFolder());
      if (els?.filesPanel) {
        els.filesPanel.addEventListener("dragover", (e) => {
          if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes("Files")) {
            e.preventDefault();
            els.filesPanel.classList.add("ag-drag-over");
          }
        });
        els.filesPanel.addEventListener("dragleave", (e) => {
          if (!els.filesPanel.contains(e.relatedTarget)) {
            els.filesPanel.classList.remove("ag-drag-over");
          }
        });
        els.filesPanel.addEventListener("drop", (e) => {
          els.filesPanel.classList.remove("ag-drag-over");
          const files = e.dataTransfer?.files;
          if (files && files.length) {
            e.preventDefault();
            this._uploadWorkspaceFiles(files);
          }
        });
      }
      els?.filesRefreshBtn?.addEventListener("click", () => this.refreshWorkspaceFiles());
      els?.filesHiddenBtn?.addEventListener("click", () => {
        this.filesIncludeHidden = !this.filesIncludeHidden;
        this.refreshWorkspaceFiles();
      });
      els?.filesSearchInput?.addEventListener("input", () => {
        this.filesQuery = els.filesSearchInput.value || "";
        this._renderFilesBrowser();
      });
      els?.filesViewGridBtn?.addEventListener("click", () => {
        this.filesView = "grid";
        this._renderFilesBrowser();
      });
      els?.filesViewListBtn?.addEventListener("click", () => {
        this.filesView = "list";
        this._renderFilesBrowser();
      });
      els?.filesTabs?.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-files-tab]");
        if (!btn) return;
        this.filesFilter = btn.dataset.filesTab || "all";
        this.filesDir = "";
        this.playlistPickerTrackPath = null;
        if (this.filesFilter === "media" || this.filesFilter === "image" || this.filesFilter === "video") {
          this.filesView = "grid";
        } else if (this.filesFilter === "code") {
          this.filesView = "list";
        }
        this._renderFilesBrowser();
      });
      els?.filesBreadcrumbs?.addEventListener("click", (e) => {
        const crumb = e.target.closest("[data-files-dir]");
        if (!crumb || crumb.classList.contains("is-current")) return;
        this.filesDir = crumb.dataset.filesDir || "";
        this._renderFilesBrowser();
      });
      els?.filesBody?.addEventListener("click", (e) => {
        if (e.target.closest("[data-files-retry]")) {
          this.refreshWorkspaceFiles();
          return;
        }
        // Music Player Deck controls
        const mAct = e.target.closest("[data-music-act]");
        if (mAct) {
          e.stopPropagation();
          const act = mAct.dataset.musicAct;
          if (act === "play") this._toggleMusicPlayPause();
          else if (act === "prev") this._stepMusicTrack(-1, false);
          else if (act === "next") this._stepMusicTrack(1, false);
          else if (act === "back10") this._seekMusicBy(-10);
          else if (act === "fwd10") this._seekMusicBy(10);
          else if (act === "vol-mute") this._toggleMediaMute();
          else if (act === "shuffle") {
            this._player.shuffle = !this._player.shuffle;
            this._syncMusicPlayerUI();
          } else if (act === "loop") {
            const order = ["off", "all", "one"];
            const next = order[(order.indexOf(this._player.loopMode) + 1) % order.length];
            this._player.loopMode = next;
            this._syncMusicPlayerUI();
          } else if (act === "add-current-pl" && this._player.track) {
            this.playlistPickerTrackPath =
              this.playlistPickerTrackPath === this._player.track.path ? null : this._player.track.path;
            this._renderFilesBrowser();
          }
          return;
        }
        // Playlist picker actions
        if (e.target.closest("[data-pl-picker-close]")) {
          this.playlistPickerTrackPath = null;
          this._renderFilesBrowser();
          return;
        }
        const plToggle = e.target.closest("[data-pl-toggle]");
        if (plToggle && this.playlistPickerTrackPath) {
          this._toggleTrackInPlaylist(plToggle.dataset.plToggle, this.playlistPickerTrackPath);
          return;
        }
        if (e.target.closest("[data-pl-picker-create]")) {
          const inp = els.filesBody.querySelector("#agPlPickerNewInput");
          const created = this._createPlaylist(inp?.value || "", this.playlistPickerTrackPath);
          if (created) {
            this.playlistPickerTrackPath = null;
            this._renderFilesBrowser();
          }
          return;
        }
        // Playlists section controls
        if (e.target.closest("[data-pl-create-open]")) {
          this.playlistCreateOpen = !this.playlistCreateOpen;
          this._renderFilesBrowser();
          if (this.playlistCreateOpen) {
            setTimeout(() => els.filesBody.querySelector("#agNewPlaylistInput")?.focus(), 20);
          }
          return;
        }
        if (e.target.closest("[data-pl-create-cancel]")) {
          this.playlistCreateOpen = false;
          this._renderFilesBrowser();
          return;
        }
        if (e.target.closest("[data-pl-create-submit]")) {
          const inp = els.filesBody.querySelector("#agNewPlaylistInput");
          const created = this._createPlaylist(inp?.value || "");
          if (created) {
            this.activePlaylistId = created.id;
            this.playlistCreateOpen = false;
            this._renderFilesBrowser();
          }
          return;
        }
        const plDel = e.target.closest("[data-pl-delete]");
        if (plDel) {
          e.stopPropagation();
          this._deletePlaylist(plDel.dataset.plDelete);
          return;
        }
        const plSel = e.target.closest("[data-pl-select]");
        if (plSel) {
          this.activePlaylistId = plSel.dataset.plSelect || null;
          this._renderFilesBrowser();
          return;
        }
        // Track row actions
        const trPlAdd = e.target.closest("[data-track-pl-add]");
        if (trPlAdd) {
          e.stopPropagation();
          const tp = trPlAdd.dataset.trackPlAdd;
          this.playlistPickerTrackPath = this.playlistPickerTrackPath === tp ? null : tp;
          this._renderFilesBrowser();
          return;
        }
        const trPlRem = e.target.closest("[data-track-pl-remove]");
        if (trPlRem && this.activePlaylistId) {
          e.stopPropagation();
          this._toggleTrackInPlaylist(this.activePlaylistId, trPlRem.dataset.trackPlRemove);
          return;
        }
        const trAttach = e.target.closest("[data-track-attach]");
        if (trAttach) {
          e.stopPropagation();
          const f = this.workspaceFiles.find((x) => x.path === trAttach.dataset.trackAttach);
          if (f) this._attachWorkspaceFileToChat(f);
          return;
        }
        const trPlay = e.target.closest("[data-track-play]");
        if (trPlay) {
          const f = this.workspaceFiles.find((x) => x.path === trPlay.dataset.trackPlay);
          if (f) {
            if (this._player.track && this._player.track.path === f.path) {
              this._toggleMusicPlayPause();
            } else {
              this._playAudioTrack(f, this._getActiveAudioQueue());
            }
          }
          return;
        }
        const dirEl = e.target.closest("[data-open-dir]");
        if (dirEl) {
          this.filesDir = dirEl.dataset.openDir || "";
          this._renderFilesBrowser();
          return;
        }
        const fileEl = e.target.closest("[data-open-file]");
        if (fileEl) {
          const target = this.workspaceFiles.find((f) => f.path === fileEl.dataset.openFile);
          if (target) this._selectWorkspaceFile(target);
        }
      });
      els?.filesBody?.addEventListener("input", (e) => {
        if (e.target?.id === "agMusicSeekSlider") {
          this._player.scrubbing = true;
          const frac = Math.max(0, Math.min(1, Number(e.target.value) / 1000));
          this._syncMusicPlayerProgress(frac);
        } else if (e.target?.id === "agMusicVolSlider") {
          const val = Number(e.target.value);
          this._setMediaOutputLevel(val, val === 0, false);
        }
      });
      els?.filesBody?.addEventListener("change", (e) => {
        if (e.target?.id === "agMusicSeekSlider") {
          this._player.scrubbing = false;
          const frac = Math.max(0, Math.min(1, Number(e.target.value) / 1000));
          this._seekMusicToFrac(frac);
        } else if (e.target?.id === "agMusicVolSlider") {
          const val = Number(e.target.value);
          this._setMediaOutputLevel(val, val === 0, true);
        }
      });
      els?.filesBody?.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        if (e.target?.id === "agNewPlaylistInput") {
          e.preventDefault();
          const created = this._createPlaylist(e.target.value);
          if (created) {
            this.activePlaylistId = created.id;
            this.playlistCreateOpen = false;
            this._renderFilesBrowser();
          }
        } else if (e.target?.id === "agPlPickerNewInput") {
          e.preventDefault();
          const created = this._createPlaylist(e.target.value, this.playlistPickerTrackPath);
          if (created) {
            this.playlistPickerTrackPath = null;
            this._renderFilesBrowser();
          }
        }
      });
      els?.filesPreviewCloseBtn?.addEventListener("click", () => this._clearWorkspacePreview());
      const stepPreview = (delta) => {
        if (!this.selectedWorkspaceFile) return;
        const list = this._getFilteredWorkspaceFiles();
        const idx = list.findIndex((f) => f.path === this.selectedWorkspaceFile.path);
        const next = list[idx + delta];
        if (next) this._selectWorkspaceFile(next);
      };
      els?.filesPrevBtn?.addEventListener("click", () => stepPreview(-1));
      els?.filesNextBtn?.addEventListener("click", () => stepPreview(1));
      els?.filesAttachBtn?.addEventListener("click", () => this._attachWorkspaceFileToChat(this.selectedWorkspaceFile));
      els?.filesDownloadBtn?.addEventListener("click", () => this._downloadWorkspaceFile(this.selectedWorkspaceFile));
      els?.filesRenameBtn?.addEventListener("click", () => {
        if (!this.selectedWorkspaceFile) return;
        this._renameWorkspaceItem(this.selectedWorkspaceFile.path, this.selectedWorkspaceFile.name, false);
      });
      els?.filesCopyPathBtn?.addEventListener("click", async () => {
        if (!this.selectedWorkspaceFile) return;
        const p = `/workspace/${this.selectedWorkspaceFile.path}`;
        try {
          await navigator.clipboard.writeText(p);
          if (els.filesFooterStatus) els.filesFooterStatus.textContent = `Copied ${p}`;
        } catch {}
      });
      els?.filesDeleteBtn?.addEventListener("click", () => this._deleteWorkspaceFile(this.selectedWorkspaceFile));
      els?.filesMediaSettingsBtn?.addEventListener("click", () => {
        this.closeFilesBrowser();
        this.openSettings("media", "Media");
      });
    }

    _getTaggedUsername() {
      const p = this.userProfile || {};
      return formatTaggedUsername(p.name, p.tag, p.id);
    }

    _renderAvatarRingHtml(displayName, colorHex, avatarUrl, sizeClass = "ag-avatar-sm") {
      const col = /^#[0-9a-fA-F]{6}$/.test(String(colorHex || "").trim())
        ? String(colorHex).trim()
        : colorForUserId(displayName || "Client");
      const base = String(displayName || "Client").split("#")[0].trim();
      const initial = (base[0] || "C").toUpperCase();
      const av = String(avatarUrl || "").trim();
      const validAv =
        av &&
        av.length <= 140000 &&
        (/^(?:data:image\/|https?:\/\/)/i.test(av));
      const inner = validAv
        ? `<img src="${escapeHtml(av)}" alt="" />`
        : escapeHtml(initial);
      return `<span class="ag-avatar-ring ${sizeClass}" style="--avatar-accent:${escapeHtml(col)}"><span class="ag-avatar-inner">${inner}</span></span>`;
    }

    _encodeAvatarFile(file) {
      return new Promise((resolve, reject) => {
        if (!file || !file.type?.startsWith("image/")) {
          reject(new Error("Please choose an image file."));
          return;
        }
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("Could not read image."));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error("Could not decode image."));
          img.onload = () => {
            const side = Math.min(img.width, img.height);
            const sx = Math.floor((img.width - side) / 2);
            const sy = Math.floor((img.height - side) / 2);
            const canvas = document.createElement("canvas");
            canvas.width = 160;
            canvas.height = 160;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, sx, sy, side, side, 0, 0, 160, 160);
            resolve(canvas.toDataURL("image/jpeg", 0.82));
          };
          img.src = String(reader.result || "");
        };
        reader.readAsDataURL(file);
      });
    }

    _setAuthFormMode(isRegister, fromGate = false) {
      const { els } = this;
      if (fromGate) {
        this._gateRegisterMode = Boolean(isRegister);
        if (els?.gateModeLoginBtn) els.gateModeLoginBtn.classList.toggle("ag-btn-primary", !isRegister);
        if (els?.gateModeRegisterBtn) els.gateModeRegisterBtn.classList.toggle("ag-btn-primary", Boolean(isRegister));
        if (els?.gateUsernameField) els.gateUsernameField.hidden = !isRegister;
        if (els?.gateLoginBtn) els.gateLoginBtn.hidden = Boolean(isRegister);
        if (els?.gateRegisterBtn) els.gateRegisterBtn.hidden = !isRegister;
      } else {
        this._authRegisterMode = Boolean(isRegister);
        if (els?.authModeLoginBtn) els.authModeLoginBtn.classList.toggle("ag-btn-primary", !isRegister);
        if (els?.authModeRegisterBtn) els.authModeRegisterBtn.classList.toggle("ag-btn-primary", Boolean(isRegister));
        if (els?.authUsernameField) els.authUsernameField.hidden = !isRegister;
        if (els?.authLoginBtn) els.authLoginBtn.hidden = Boolean(isRegister);
        if (els?.authRegisterBtn) els.authRegisterBtn.hidden = !isRegister;
      }
    }

    _reportLocalTyping(isTyping) {
      if (this.config.adapter !== "http" || !this.conversationId) return;
      const base = this._nodeBaseUrl();
      if (!base) return;
      const now = Date.now();
      if (isTyping && this._lastTypingSentState && now - (this._lastTypingSentMs || 0) < 1800) return;
      if (!isTyping && !this._lastTypingSentState) return;
      this._lastTypingSentState = Boolean(isTyping);
      this._lastTypingSentMs = now;

      const uid = this.userProfile?.id || makeUserId();
      const tag = /^\d{4}$/.test(String(this.userProfile?.tag || "")) ? String(this.userProfile.tag) : tagForUserId(uid);
      const taggedName = this._getTaggedUsername() || `Client#${tag}`;
      const headers = { "Content-Type": "application/json" };
      if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
      this._proxyFetch(`${base}/typing`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          conversationId: this.conversationId,
          isTyping: Boolean(isTyping),
          sender: {
            id: uid,
            tag,
            name: taggedName,
            color: colorForUserId(uid, this.userProfile?.color),
            avatar: this.userProfile?.avatar || "",
          },
        }),
      }).catch(() => {});
    }

    _updateTypingIndicator(peers) {
      const bar = this.els?.typingBar;
      if (!bar) return;
      const myId = this.userProfile?.id || "";
      const active = (Array.isArray(peers) ? peers : []).filter(
        (p) => p && p.id && p.id !== myId
      );
      if (!active.length) {
        bar.classList.remove("ag-visible");
        return;
      }
      const lead = active[0];
      const leadCol = colorForUserId(lead.id, lead.color);
      const leadName = lead.name || `Client#${tagForUserId(lead.id)}`;
      bar.style.setProperty("--typing-accent", leadCol);
      let labelHtml = "";
      if (active.length === 1) {
        labelHtml = `<strong style="color:${escapeHtml(leadCol)}">${escapeHtml(leadName)}</strong> is typing`;
      } else if (active.length === 2) {
        const second = active[1];
        const secCol = colorForUserId(second.id, second.color);
        const secName = second.name || `Client#${tagForUserId(second.id)}`;
        labelHtml =
          `<strong style="color:${escapeHtml(leadCol)}">${escapeHtml(leadName)}</strong> and ` +
          `<strong style="color:${escapeHtml(secCol)}">${escapeHtml(secName)}</strong> are typing`;
      } else {
        labelHtml =
          `<strong style="color:${escapeHtml(leadCol)}">${escapeHtml(leadName)}</strong> and ` +
          `${active.length - 1} others are typing`;
      }
      bar.innerHTML =
        this._renderAvatarRingHtml(leadName, leadCol, lead.avatar || "", "ag-avatar-xs") +
        `<span class="ag-typing-text">${labelHtml}</span>` +
        `<span class="ag-typing-dots" aria-hidden="true"><span class="ag-typing-dot"></span><span class="ag-typing-dot"></span><span class="ag-typing-dot"></span></span>`;
      bar.classList.add("ag-visible");
    }

    _syncProfileUI() {
      const { els } = this;
      const p = this.userProfile || {};
      const col = colorForUserId(p.id, p.color);
      const tag = /^\d{4}$/.test(String(p.tag || "")) ? String(p.tag) : tagForUserId(p.id);
      const label = this._getTaggedUsername() || `Client#${tag}`;
      const signedIn = Boolean(this.authSession?.sessionToken && this.authSession?.account);
      const usernameLocked = Boolean(this.authSession?.account?.usernameLocked);
      if (els?.profileStaticName) {
        els.profileStaticName.textContent = label;
        els.profileStaticName.style.color = col;
      }
      if (els?.profileIdMeta) {
        els.profileIdMeta.textContent = signedIn
          ? (usernameLocked
            ? `Static account username · ID: ${p.id || "—"}`
            : `Legacy account — lock your permanent unique username below · ID: ${p.id || "—"}`)
          : `Placeholder tag until you create an account · ID: ${p.id || "—"}`;
      }
      if (els?.claimUsernameWrap) {
        const showClaim = signedIn && !usernameLocked;
        els.claimUsernameWrap.hidden = !showClaim;
        if (showClaim && els.claimUsernameInput && document.activeElement !== els.claimUsernameInput && !els.claimUsernameInput.value) {
          els.claimUsernameInput.value = cleanBaseUsername(p.name || "");
        }
      }
      if (els?.profileAvatarPreview) {
        els.profileAvatarPreview.innerHTML = this._renderAvatarRingHtml(label, col, p.avatar || "", "ag-avatar-lg");
      }
      if (els?.avatarRemoveBtn) {
        els.avatarRemoveBtn.hidden = !p.avatar;
      }
      if (els?.profileColorHexInput && document.activeElement !== els.profileColorHexInput) {
        els.profileColorHexInput.value = col;
      }
      if (els?.mentionOnlyCheck) els.mentionOnlyCheck.checked = Boolean(p.mentionOnly);
      if (els?.userColorSwatches) {
        els.userColorSwatches.querySelectorAll(".ag-user-swatch").forEach((b) => {
          b.classList.toggle("ag-active", (b.dataset.color || "").toLowerCase() === col.toLowerCase());
        });
      }
      if (els?.subProfile) {
        els.subProfile.textContent = label;
      }
    }

    _bindProfileEvents() {
      const { els } = this;
      if (els?.userColorSwatches) {
        els.userColorSwatches.innerHTML = USER_COLOR_PALETTE.map(
          (c) => `<button type="button" class="ag-user-swatch" data-color="${c}" style="background:${c}" title="${c}" aria-label="Color ${c}"></button>`
        ).join("");
        els.userColorSwatches.addEventListener("click", (e) => {
          const btn = e.target.closest(".ag-user-swatch");
          if (!btn) return;
          this.userProfile.color = btn.dataset.color;
          this._syncProfileUI();
        });
      }
      els?.profileColorHexInput?.addEventListener("input", () => {
        const val = (els.profileColorHexInput.value || "").trim();
        if (/^#[0-9a-fA-F]{6}$/.test(val)) {
          this.userProfile.color = val;
          this._syncProfileUI();
        }
      });
      els?.avatarPickBtn?.addEventListener("click", () => {
        els.avatarFileInput?.click();
      });
      els?.avatarFileInput?.addEventListener("change", async () => {
        const f = els.avatarFileInput?.files?.[0];
        if (els.avatarFileInput) els.avatarFileInput.value = "";
        if (!f) return;
        try {
          const dataUrl = await this._encodeAvatarFile(f);
          this.userProfile.avatar = dataUrl;
          await this._saveUserProfile();
        } catch (err) {
          this._setAuthStatus(err?.message || "Failed to load profile picture.", "err");
        }
      });
      els?.avatarRemoveBtn?.addEventListener("click", async () => {
        this.userProfile.avatar = "";
        await this._saveUserProfile();
      });

      els?.authModeLoginBtn?.addEventListener("click", () => this._setAuthFormMode(false, false));
      els?.authModeRegisterBtn?.addEventListener("click", () => this._setAuthFormMode(true, false));
      els?.gateModeLoginBtn?.addEventListener("click", () => this._setAuthFormMode(false, true));
      els?.gateModeRegisterBtn?.addEventListener("click", () => this._setAuthFormMode(true, true));

      els?.saveProfileBtn?.addEventListener("click", () => this._saveUserProfile());
      els?.claimUsernameBtn?.addEventListener("click", () => this._claimStaticUsername());
      els?.claimUsernameInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          this._claimStaticUsername();
        }
      });
      els?.refreshUsersBtn?.addEventListener("click", () => this._refreshNodeUsers());
      els?.authLoginBtn?.addEventListener("click", () => this._doAuth("login", false));
      els?.authRegisterBtn?.addEventListener("click", () => this._doAuth("register", false));
      els?.gateLoginBtn?.addEventListener("click", () => this._doAuth("login", true));
      els?.gateRegisterBtn?.addEventListener("click", () => this._doAuth("register", true));
      els?.gatePassInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          this._doAuth(this._gateRegisterMode ? "register" : "login", true);
        }
      });
      els?.gateUsernameInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          this._doAuth("register", true);
        }
      });
      els?.gateCloseBtn?.addEventListener("click", () => this.close());
      els?.gatePairBtn?.addEventListener("click", async () => {
        const val = (els.gatePairInput?.value || "").trim();
        if (!val) return;
        this._setAuthStatus("Pairing to node…");
        await this._applyQuickPair(val);
        if (els.gatePairInput) els.gatePairInput.value = "";
        this._renderAuthUI();
        this._setAuthStatus("Node paired. Sign in or create an account.", "ok");
      });
      els?.authSyncBtn?.addEventListener("click", () => this._pushSettingsToAccount(true));
      els?.authLogoutBtn?.addEventListener("click", () => this._logoutAccount());
      els?.refreshAccountsBtn?.addEventListener("click", () => this._refreshNodeAccounts());
      els?.accountRolesList?.addEventListener("change", (e) => {
        const sel = e.target.closest("[data-role-account]");
        if (sel) this._setAccountRole(sel.dataset.roleAccount, sel.value);
      });
      els?.mentionOnlyCheck?.addEventListener("change", () => {
        this.userProfile.mentionOnly = els.mentionOnlyCheck.checked;
        this.storage.set({ agUserProfile: this.userProfile }).catch(() => {});
      });
      els?.userRosterList?.addEventListener("click", (e) => {
        const del = e.target.closest("[data-del-user-id]");
        if (!del) return;
        this._deleteNodeUser(del.dataset.delUserId);
      });
    }

    _sanitizeAccountProfilesMap(rawMap) {
      const out = {};
      if (!rawMap || typeof rawMap !== "object") return out;
      const usedNames = new Set();
      const usedTags = new Set();
      const entries = Object.entries(rawMap).filter(([uid, rec]) => uid && rec && typeof rec === "object");
      // Process locked accounts first so locked static usernames always keep priority over un-locked fallbacks
      entries.sort((a, b) => Number(Boolean(b[1]?.usernameLocked)) - Number(Boolean(a[1]?.usernameLocked)));
      for (const [uid, rec] of entries) {
        let tag = /^\d{4}$/.test(String(rec.tag || "")) ? String(rec.tag) : tagForUserId(uid);
        if (usedTags.has(tag)) {
          const baseNum = parseInt(tagForUserId(uid), 10) || 0;
          for (let off = 1; off < 10000; off++) {
            const cand = String((baseNum + off) % 10000).padStart(4, "0");
            if (!usedTags.has(cand)) {
              tag = cand;
              break;
            }
          }
        }
        usedTags.add(tag);

        let name = cleanBaseUsername(rec.name || rec.username || "");
        let locked = Boolean(rec.usernameLocked && name.length >= 2);
        if (!name || usedNames.has(name.toLowerCase())) {
          const emailPrefix = cleanBaseUsername(String(rec.email || "").split("@")[0] || "");
          if (emailPrefix.length >= 2 && !usedNames.has(emailPrefix.toLowerCase())) {
            name = emailPrefix;
          } else {
            const base = (emailPrefix || name || "User").slice(0, 21);
            name = cleanBaseUsername(`${base}_${tag}`);
          }
          locked = false;
        }
        usedNames.add(name.toLowerCase());

        out[uid] = {
          id: uid,
          tag,
          name,
          email: String(rec.email || ""),
          color: colorForUserId(uid, rec.color || ""),
          avatar: typeof rec.avatar === "string" ? rec.avatar : "",
          mentionOnly: Boolean(rec.mentionOnly),
          usernameLocked: locked,
          updatedAt: Number(rec.updatedAt || 0),
        };
      }
      return out;
    }

    _isUsernameTakenByOtherAccount(rawUsername, excludeUid = "") {
      const cleaned = cleanBaseUsername(rawUsername).toLowerCase();
      if (!cleaned) return false;
      for (const [uid, rec] of Object.entries(this.accountProfiles || {})) {
        if (uid !== excludeUid && cleanBaseUsername(rec?.name || "").toLowerCase() === cleaned) {
          return true;
        }
      }
      for (const u of this.nodeUsers || []) {
        if (u?.id && u.id !== excludeUid) {
          const uBase = cleanBaseUsername(String(u.name || "").split("#")[0]);
          if (uBase && uBase.toLowerCase() === cleaned && uBase.toLowerCase() !== "client") {
            return true;
          }
        }
      }
      return false;
    }

    _allocateUniqueTagForUid(uid, preferredTag = "") {
      const taken = new Set();
      for (const [otherUid, rec] of Object.entries(this.accountProfiles || {})) {
        if (otherUid !== uid && /^\d{4}$/.test(String(rec?.tag || ""))) {
          taken.add(String(rec.tag));
        }
      }
      for (const u of this.nodeUsers || []) {
        if (u?.id && u.id !== uid && /^\d{4}$/.test(String(u?.tag || ""))) {
          taken.add(String(u.tag));
        }
      }
      if (/^\d{4}$/.test(String(preferredTag || "")) && !taken.has(String(preferredTag))) {
        return String(preferredTag);
      }
      const base = parseInt(tagForUserId(uid), 10) || 0;
      for (let off = 0; off < 10000; off++) {
        const cand = String((base + off) % 10000).padStart(4, "0");
        if (!taken.has(cand)) return cand;
      }
      return tagForUserId(uid);
    }

    _deriveUniqueFallbackUsername(email, uid, tag) {
      const prefix = cleanBaseUsername(String(email || "").split("@")[0] || "");
      if (prefix.length >= 2 && prefix.toLowerCase() !== "client" && !this._isUsernameTakenByOtherAccount(prefix, uid)) {
        return prefix;
      }
      const base = (prefix.length >= 2 ? prefix : "User").slice(0, 21);
      const tagged = cleanBaseUsername(`${base}_${tag}`);
      if (!this._isUsernameTakenByOtherAccount(tagged, uid)) return tagged;
      for (let n = 2; n < 9999; n++) {
        const cand = cleanBaseUsername(`${base}_${n}`);
        if (!this._isUsernameTakenByOtherAccount(cand, uid)) return cand;
      }
      return cleanBaseUsername(`User_${String(uid || "").slice(-6)}`);
    }

    async _checkUsernameAvailableEverywhere(rawUsername, excludeUid = "") {
      const cleaned = cleanBaseUsername(rawUsername);
      if (cleaned.length < 2) {
        return { ok: false, error: "Username must be at least 2 characters." };
      }
      if (cleaned.toLowerCase() === "client") {
        return { ok: false, error: "\"Client\" is reserved for anonymous guests — choose a unique username." };
      }
      if (this._isUsernameTakenByOtherAccount(cleaned, excludeUid)) {
        return { ok: false, error: `Username "${cleaned}" is already registered to another account.` };
      }
      const base = this._nodeBaseUrl();
      if (this.config.adapter === "http" && base) {
        try {
          const headers = {};
          if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
          const qs = `username=${encodeURIComponent(cleaned)}&excludeId=${encodeURIComponent(excludeUid || "")}`;
          const res = await this._proxyFetch(`${base}/auth/check-username?${qs}`, { method: "GET", headers });
          if (res?.ok && res.text) {
            const d = JSON.parse(res.text);
            if (d && d.available === false) {
              return { ok: false, error: `Username "${cleaned}" is already registered on this World.` };
            }
          }
        } catch {}
      }
      return { ok: true, username: cleaned };
    }

    async _fbUpdateAuthDisplayName(idToken, displayName) {
      if (!idToken || !displayName) return false;
      try {
        const res = await this._proxyFetch(`${FB_AUTH_BASE}/accounts:update?key=${FB_API_KEY}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            idToken,
            displayName,
            returnSecureToken: false,
          }),
        });
        return Boolean(res?.ok);
      } catch {
        return false;
      }
    }

    async _syncAccountWithNode(idToken, opts = {}) {
      const base = this._nodeBaseUrl();
      if (this.config.adapter !== "http" || !base || !idToken) return null;
      try {
        const headers = {
          "Content-Type": "application/json",
          "X-Atmosphere-Session": idToken,
        };
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const payload = { idToken };
        if (typeof opts.username === "string" && opts.username) payload.username = opts.username;
        if (typeof opts.strictClaim === "boolean") payload.strictClaim = opts.strictClaim;
        if (typeof opts.color === "string" && opts.color) payload.color = opts.color;
        if (typeof opts.avatar === "string") payload.avatar = opts.avatar;
        if (opts.settings && typeof opts.settings === "object") payload.settings = opts.settings;
        const res = await this._proxyFetch(`${base}/auth/firebase-sync`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        if (res?.status === 409 && res.text) {
          const errObj = JSON.parse(res.text);
          const conflictErr = new Error(errObj?.error || "Username is already claimed by another account.");
          conflictErr.isConflict = true;
          throw conflictErr;
        }
        if (res?.ok && res.text) {
          const d = JSON.parse(res.text);
          if (d?.ok && d.account) return d.account;
        }
      } catch (err) {
        if (err?.isConflict) throw err;
      }
      return null;
    }

    async _claimStaticUsername() {
      if (!this.authSession?.sessionToken || !this.authSession?.account?.id) {
        this._setAuthStatus("Sign in first to lock a static username.", "err");
        return;
      }
      if (this.authSession.account.usernameLocked) {
        this._setAuthStatus("Your static username is already permanently locked.", "err");
        return;
      }
      const raw = this.els?.claimUsernameInput?.value || "";
      const uid = this.authSession.account.id;
      const check = await this._checkUsernameAvailableEverywhere(raw, uid);
      if (!check.ok) {
        this._setAuthStatus(check.error, "err");
        this.els?.claimUsernameInput?.focus();
        return;
      }
      await this._fbEnsureFreshToken();
      const idToken = this.authSession.sessionToken;
      const tag = this._allocateUniqueTagForUid(uid, this.authSession.account.tag);
      const chosen = check.username;
      const displayName = `${chosen}#${tag}`;

      try {
        const nodeAcc = await this._syncAccountWithNode(idToken, {
          username: chosen,
          strictClaim: true,
          color: this.userProfile?.color || colorForUserId(uid),
          avatar: this.userProfile?.avatar || "",
        });
        const finalTag = nodeAcc?.tag && /^\d{4}$/.test(String(nodeAcc.tag)) ? String(nodeAcc.tag) : tag;
        const finalDisplay = `${chosen}#${finalTag}`;
        await this._fbUpdateAuthDisplayName(idToken, finalDisplay);
        const updatedAcc = {
          ...this.authSession.account,
          ...(nodeAcc || {}),
          id: uid,
          tag: finalTag,
          username: chosen,
          displayName: finalDisplay,
          usernameLocked: true,
        };
        this.authSession.account = updatedAcc;
        await this.storage.set({ agAuthSession: this.authSession });
        this._applyAccountToLocal(updatedAcc);
        this._renderAuthUI();
        await this._refreshNodeUsers().catch(() => {});
        this._setAuthStatus(`Locked permanent username ${finalDisplay}`, "ok");
      } catch (err) {
        this._setAuthStatus(err?.message || "Could not claim username.", "err");
      }
    }

    async _saveUserProfile() {
      const { els } = this;
      const signedInAcc = this.authSession?.sessionToken && this.authSession?.account?.id
        ? this.authSession.account
        : null;
      const uid = signedInAcc ? signedInAcc.id : (this.anonProfile?.id || makeUserId());
      const tag = signedInAcc
        ? this._allocateUniqueTagForUid(uid, signedInAcc.tag || this.userProfile.tag)
        : (/^\d{4}$/.test(String(this.anonProfile?.tag || "")) ? String(this.anonProfile.tag) : tagForUserId(uid));
      const typedHex = (els?.profileColorHexInput?.value || "").trim();
      const finalColor = /^#[0-9a-fA-F]{6}$/.test(typedHex)
        ? typedHex
        : colorForUserId(uid, this.userProfile.color);
      // Signed-in accounts strictly use their own account username; signed-out guests stay anonymous ("")
      const staticName = signedInAcc ? cleanBaseUsername(signedInAcc.username || "") : "";
      this.userProfile = {
        ...this.userProfile,
        id: uid,
        tag,
        name: staticName,
        color: finalColor,
        avatar: this.userProfile.avatar || "",
        groupMode: true,
        mentionOnly: Boolean(els?.mentionOnlyCheck?.checked),
      };
      if (signedInAcc) {
        this.accountProfiles[uid] = {
          ...(this.accountProfiles[uid] || {}),
          id: uid,
          tag,
          name: staticName,
          email: signedInAcc.email || "",
          color: finalColor,
          avatar: this.userProfile.avatar || "",
          mentionOnly: this.userProfile.mentionOnly,
          usernameLocked: Boolean(signedInAcc.usernameLocked),
          updatedAt: Date.now(),
        };
        await this.storage.set({
          agUserProfile: this.userProfile,
          agAccountProfiles: this.accountProfiles,
        });
      } else {
        this.anonProfile = { ...this.userProfile, name: "" };
        await this.storage.set({
          agUserProfile: this.userProfile,
          agAnonProfile: this.anonProfile,
        });
      }
      this._syncProfileUI();
      this._renderMessages();

      const synced = await this._syncProfileToNode(true);
      if (synced) {
        await this._refreshNodeUsers().catch(() => {});
      }
      if (this.authSession?.sessionToken) {
        await this._pushSettingsToAccount(false);
      }
      if (els?.settingsStatus) {
        els.settingsStatus.textContent = "Profile saved";
        els.settingsStatus.classList.remove("ag-error");
      }
    }

    async _syncProfileToNode(force = false) {
      const base = this._nodeBaseUrl();
      if (this.config.adapter !== "http" || !base) return false;
      const now = Date.now();
      if (!force && now - (this._lastProfileSyncMs || 0) < 25000) return false;
      this._lastProfileSyncMs = now;
      try {
        const uid = this.userProfile?.id || makeUserId();
        const tag = /^\d{4}$/.test(String(this.userProfile?.tag || "")) ? String(this.userProfile.tag) : tagForUserId(uid);
        const headers = { "Content-Type": "application/json" };
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        await this._proxyFetch(`${base}/users/profile`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            id: uid,
            tag,
            name: this._getTaggedUsername() || `Client#${tag}`,
            color: colorForUserId(uid, this.userProfile?.color),
            avatar: this.userProfile?.avatar || "",
          }),
        });
        return true;
      } catch {
        return false;
      }
    }

    _authHeaders(extra = {}) {
      const h = { ...extra };
      if (this.config.apiKey) h["Authorization"] = `Bearer ${this.config.apiKey}`;
      if (this.authSession?.sessionToken) h["X-Atmosphere-Session"] = this.authSession.sessionToken;
      return h;
    }

    _setAuthStatus(msg, kind = "") {
      for (const el of [this.els?.authStatus, this.els?.gateStatus]) {
        if (!el) continue;
        el.textContent = msg || "";
        el.className = "ag-auth-status" + (kind ? ` ag-${kind}` : "");
      }
    }

    _applyAccountToLocal(acc, syncRemote = true) {
      if (!acc || typeof acc !== "object" || !acc.id) return;
      const uid = acc.id;
      const vault = this.accountProfiles[uid] || {};
      const tag = this._allocateUniqueTagForUid(uid, acc.tag || vault.tag || "");
      const candidateName = cleanBaseUsername(acc.username || acc.displayName || vault.name || "");
      const safeName =
        candidateName && !this._isUsernameTakenByOtherAccount(candidateName, uid)
          ? candidateName
          : this._deriveUniqueFallbackUsername(acc.email || vault.email || "", uid, tag);
      const s = acc.settings && typeof acc.settings === "object" ? acc.settings : {};
      // Never inherit name, color, or avatar from a previously active `this.userProfile` belonging to another UID
      const safeColor = colorForUserId(uid, acc.color || vault.color || "");
      const safeAvatar =
        typeof acc.avatar === "string" && acc.avatar
          ? acc.avatar
          : (typeof vault.avatar === "string" ? vault.avatar : "");
      const safeMentionOnly =
        typeof s.mentionOnly === "boolean"
          ? s.mentionOnly
          : Boolean(vault.mentionOnly);

      this.userProfile = {
        id: uid,
        tag,
        name: safeName,
        color: safeColor,
        avatar: safeAvatar,
        groupMode: true,
        mentionOnly: safeMentionOnly,
      };
      this.accountProfiles[uid] = {
        id: uid,
        tag,
        name: safeName,
        email: acc.email || vault.email || "",
        color: safeColor,
        avatar: safeAvatar,
        mentionOnly: safeMentionOnly,
        usernameLocked: Boolean(acc.usernameLocked ?? vault.usernameLocked),
        updatedAt: Date.now(),
      };
      if (this.authSession?.account?.id === uid) {
        this.authSession.account = {
          ...this.authSession.account,
          ...acc,
          tag,
          username: safeName,
          displayName: `${safeName}#${tag}`,
          color: safeColor,
          avatar: safeAvatar,
        };
      }
      let cfgDirty = false;
      if (s.theme && typeof s.theme === "object") {
        this.config.theme = { ...this._getThemeConfig(), ...s.theme };
        this._applyTheme();
        cfgDirty = true;
      }
      if (typeof s.mediaVolume === "number" && Number.isFinite(s.mediaVolume)) {
        this.config.mediaVolume = Math.max(0, Math.min(100, Math.round(s.mediaVolume)));
        cfgDirty = true;
      }
      if (typeof s.mediaMuted === "boolean") {
        this.config.mediaMuted = s.mediaMuted;
        cfgDirty = true;
      }
      if (cfgDirty) {
        this._syncMediaUI();
        this._applyMediaVolumeToAll();
        this.storage.set({ agConfig: this.config }).catch(() => {});
      }
      this.storage
        .set({
          agUserProfile: this.userProfile,
          agAccountProfiles: this.accountProfiles,
        })
        .catch(() => {});
      if (this.els?.claimUsernameInput) this.els.claimUsernameInput.value = "";
      this._syncProfileUI();
      this._renderMessages();
      if (syncRemote) {
        this._syncProfileToNode(true).catch(() => {});
      }
    }

    _renderAuthUI() {
      const { els } = this;
      const acc = this.authSession?.account;
      const signedIn = Boolean(this.authSession?.sessionToken && acc);
      const isPairedNode = this.config?.adapter === "http" && Boolean(this._nodeBaseUrl()) && Boolean(this.config?.token);
      if (els?.authGate) els.authGate.classList.toggle("ag-unlocked", signedIn || isPairedNode);
      if (els?.gateNodeStatus) {
        const base = this._nodeBaseUrl();
        els.gateNodeStatus.textContent =
          this.config.adapter === "http" && base
            ? `Node: ${base}`
            : "Node: Pair a node below to sign in";
      }
      if (els?.authSignedOut) els.authSignedOut.hidden = signedIn;
      if (els?.authSignedIn) els.authSignedIn.hidden = !signedIn;
      if (els?.authRoleBadge) {
        els.authRoleBadge.hidden = !signedIn;
        const r = String(acc?.role || "member").toLowerCase();
        els.authRoleBadge.textContent = r.toUpperCase();
        els.authRoleBadge.className = "ag-role-pill " + ((r === "developer" || r === "owner") ? "ag-role-pill-dev" : "ag-role-pill-member");
      }
      if (signedIn) {
        if (els?.authSignedInLine) {
          els.authSignedInLine.textContent = `${acc.displayName || acc.username} · ${acc.id}`;
        }
        if (els?.authPermsLine) {
          const perms = Array.isArray(acc.permissions) ? acc.permissions.join(", ") : "chat";
          els.authPermsLine.textContent = `Permissions: ${perms}`;
        }
        const isDev = acc.role === "developer" || acc.role === "owner";
        if (els?.authRolesBox) els.authRolesBox.hidden = !isDev;
        if (isDev) this._refreshNodeAccounts().catch(() => {});
      } else if (els?.authRolesBox) {
        els.authRolesBox.hidden = true;
      }
    }

    _fbDocToAccount(doc, fallbackUid = "", fallbackEmail = "") {
      const f = doc?.fields || {};
      const str = (k, fb = "") => (f[k] && typeof f[k].stringValue === "string" ? f[k].stringValue : fb);
      const uid = str("uid", fallbackUid);
      const tag = str("tag", tagForUserId(uid));
      const email = str("email", fallbackEmail);
      const username = cleanBaseUsername(str("username", email.split("@")[0] || "Client")) || "Client";
      const displayName = str("displayName", `${username}#${tag}`);
      const color = str("color", colorForUserId(uid));
      const avatar = str("avatar", "");
      const role = str("role", "member").toLowerCase();
      const rawGroups = f?.groups?.arrayValue?.values;
      const groups = Array.isArray(rawGroups) ? rawGroups.map((v) => v?.stringValue).filter(Boolean) : ["members"];
      let settings = {};
      try {
        settings = JSON.parse(str("settingsJson", "{}")) || {};
      } catch {}
      const perms =
        role === "developer" || role === "owner"
          ? ["chat", "execute_tools", "manage_users", "manage_roles", "host_controls"]
          : ["chat"];
      return { id: uid, tag, username, displayName, email, color, avatar, role, groups, permissions: perms, settings };
    }

    async _fbRefreshIdToken() {
      if (!this.authSession?.refreshToken) return false;
      try {
        const res = await this._proxyFetch(FB_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(this.authSession.refreshToken)}`,
        });
        if (!res?.ok || !res.text) return false;
        const d = JSON.parse(res.text);
        if (!d?.id_token) return false;
        this.authSession.sessionToken = d.id_token;
        this.authSession.refreshToken = d.refresh_token || this.authSession.refreshToken;
        this.authSession.expiresAt = Date.now() + Number(d.expires_in || 3600) * 1000;
        await this.storage.set({ agAuthSession: this.authSession });
        return true;
      } catch {
        return false;
      }
    }

    async _fbEnsureFreshToken() {
      if (!this.authSession?.sessionToken) return false;
      if (this.authSession.expiresAt && Date.now() > this.authSession.expiresAt - 180_000) {
        return await this._fbRefreshIdToken();
      }
      return true;
    }

    async _fbLoadOrCreateUserDoc(uid, email, idToken, isSignUp = false, chosenUsername = "", authDisplayName = "") {
      const vault = this.accountProfiles[uid] || {};
      const parsedAuthTag = /#(\d{4})$/.exec(String(authDisplayName || "").trim())?.[1] || "";
      const parsedAuthName = cleanBaseUsername(authDisplayName || "");
      let fsAcc = null;

      if (!this._firestoreUnavailable) {
        const docUrl = `${FB_FS_BASE}/users/${encodeURIComponent(uid)}`;
        const headers = { Authorization: `Bearer ${idToken}` };
        try {
          const getRes = await this._proxyFetch(docUrl, { method: "GET", headers });
          if (getRes?.status === 403 && /ACCESS_DENIED|SERVICE_DISABLED|firestore\.googleapis\.com/i.test(getRes.text || getRes.error || "")) {
            this._firestoreUnavailable = true;
          } else if (getRes?.ok && getRes.text) {
            fsAcc = this._fbDocToAccount(JSON.parse(getRes.text), uid, email);
            fsAcc.usernameLocked = true;
          } else if ((getRes?.status === 404 || isSignUp) && !this._firestoreUnavailable) {
            const initTag = this._allocateUniqueTagForUid(uid, parsedAuthTag || vault.tag || "");
            const initName =
              (isSignUp && chosenUsername) ||
              (parsedAuthName.length >= 2 && !this._isUsernameTakenByOtherAccount(parsedAuthName, uid) ? parsedAuthName : "") ||
              (vault.name && !this._isUsernameTakenByOtherAccount(vault.name, uid) ? cleanBaseUsername(vault.name) : "") ||
              this._deriveUniqueFallbackUsername(email, uid, initTag);
            const initColor = colorForUserId(uid, vault.color || "");
            const initAvatar = typeof vault.avatar === "string" ? vault.avatar : "";
            const settingsObj = {
              groupMode: true,
              mentionOnly: Boolean(vault.mentionOnly),
              theme: this._getThemeConfig(),
            };
            const body = {
              fields: {
                uid: { stringValue: uid },
                tag: { stringValue: initTag },
                username: { stringValue: initName },
                displayName: { stringValue: `${initName}#${initTag}` },
                email: { stringValue: email || "" },
                color: { stringValue: initColor },
                avatar: { stringValue: initAvatar },
                role: { stringValue: "member" },
                groups: { arrayValue: { values: [{ stringValue: "members" }] } },
                settingsJson: { stringValue: JSON.stringify(settingsObj) },
                updatedAt: { integerValue: String(Date.now()) },
              },
            };
            const putRes = await this._proxyFetch(docUrl, {
              method: "PATCH",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
            if (putRes?.ok && putRes.text) {
              fsAcc = this._fbDocToAccount(JSON.parse(putRes.text), uid, email);
              fsAcc.usernameLocked = Boolean(isSignUp || parsedAuthName.length >= 2);
            }
          }
        } catch {}
      }

      const desiredTag = this._allocateUniqueTagForUid(
        uid,
        fsAcc?.tag || parsedAuthTag || vault.tag || ""
      );
      let desiredName = "";
      let usernameLocked = false;

      if (isSignUp && chosenUsername.length >= 2) {
        desiredName = chosenUsername;
        usernameLocked = true;
      } else if (parsedAuthName.length >= 2 && !this._isUsernameTakenByOtherAccount(parsedAuthName, uid)) {
        desiredName = parsedAuthName;
        usernameLocked = true;
      } else if (fsAcc?.username && !this._isUsernameTakenByOtherAccount(fsAcc.username, uid)) {
        desiredName = cleanBaseUsername(fsAcc.username);
        usernameLocked = Boolean(fsAcc.usernameLocked);
      } else if (vault.name && !this._isUsernameTakenByOtherAccount(vault.name, uid)) {
        desiredName = cleanBaseUsername(vault.name);
        usernameLocked = Boolean(vault.usernameLocked);
      } else {
        desiredName = this._deriveUniqueFallbackUsername(email, uid, desiredTag);
        usernameLocked = false;
      }

      const desiredColor = colorForUserId(uid, fsAcc?.color || vault.color || "");
      const desiredAvatar =
        (typeof fsAcc?.avatar === "string" && fsAcc.avatar) ||
        (typeof vault.avatar === "string" ? vault.avatar : "");
      const desiredSettings =
        fsAcc?.settings && Object.keys(fsAcc.settings).length
          ? fsAcc.settings
          : {
              groupMode: true,
              mentionOnly: Boolean(vault.mentionOnly),
              theme: this._getThemeConfig(),
            };

      // Sync & enforce 1-to-1 uniqueness on the paired Android World Node
      const nodeAcc = await this._syncAccountWithNode(idToken, {
        username: desiredName,
        strictClaim: Boolean(isSignUp && chosenUsername.length >= 2),
        color: desiredColor,
        avatar: desiredAvatar,
        settings: desiredSettings,
      });

      const finalTag =
        nodeAcc?.tag && /^\d{4}$/.test(String(nodeAcc.tag))
          ? String(nodeAcc.tag)
          : desiredTag;
      const finalUsername =
        nodeAcc?.username && cleanBaseUsername(nodeAcc.username).length >= 2
          ? cleanBaseUsername(nodeAcc.username)
          : desiredName;
      const finalLocked = Boolean(
        usernameLocked || nodeAcc?.usernameLocked || (isSignUp && chosenUsername.length >= 2)
      );
      const finalDisplayName = `${finalUsername}#${finalTag}`;

      // Persist canonical `Username#XXXX` into Firebase Auth displayName whenever locked so future
      // sign-ins across any tab/device recover the exact static username even without Firestore.
      if (finalLocked && String(authDisplayName || "").trim() !== finalDisplayName) {
        await this._fbUpdateAuthDisplayName(idToken, finalDisplayName);
      }

      return {
        id: uid,
        tag: finalTag,
        username: finalUsername,
        displayName: finalDisplayName,
        usernameLocked: finalLocked,
        email: email || nodeAcc?.email || fsAcc?.email || "",
        color: colorForUserId(uid, nodeAcc?.color || desiredColor),
        avatar:
          (typeof nodeAcc?.avatar === "string" && nodeAcc.avatar) ||
          desiredAvatar ||
          "",
        role: nodeAcc?.role || fsAcc?.role || "member",
        groups: Array.isArray(nodeAcc?.groups)
          ? nodeAcc.groups
          : (fsAcc?.groups || ["members"]),
        permissions: Array.isArray(nodeAcc?.permissions)
          ? nodeAcc.permissions
          : (fsAcc?.permissions || ["chat"]),
        settings:
          (nodeAcc?.settings && typeof nodeAcc.settings === "object" && Object.keys(nodeAcc.settings).length
            ? nodeAcc.settings
            : desiredSettings) || {},
      };
    }

    async _verifyAuthSession() {
      if (!this.authSession?.sessionToken) return;
      const ok = await this._fbEnsureFreshToken();
      if (!ok) {
        await this._logoutAccount(true);
        return;
      }
      try {
        let res = await this._proxyFetch(`${FB_AUTH_BASE}/accounts:lookup?key=${FB_API_KEY}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken: this.authSession.sessionToken }),
        });
        if (!res?.ok) {
          const refreshed = await this._fbRefreshIdToken();
          if (!refreshed) {
            await this._logoutAccount(true);
            return;
          }
          res = await this._proxyFetch(`${FB_AUTH_BASE}/accounts:lookup?key=${FB_API_KEY}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idToken: this.authSession.sessionToken }),
          });
        }
        const lookupData = res?.ok && res.text ? JSON.parse(res.text) : null;
        const fbUser = Array.isArray(lookupData?.users) ? lookupData.users[0] : null;
        const uid = fbUser?.localId || this.authSession.account?.id;
        const email = fbUser?.email || this.authSession.account?.email || "";
        const authDisplayName = fbUser?.displayName || "";
        if (uid) {
          const acc = await this._fbLoadOrCreateUserDoc(
            uid,
            email,
            this.authSession.sessionToken,
            false,
            "",
            authDisplayName
          );
          this.authSession.account = acc;
          await this.storage.set({ agAuthSession: this.authSession });
          this._applyAccountToLocal(acc);
          this._renderAuthUI();
        }
      } catch {}
    }

    async _doAuth(mode, fromGate = false) {
      const uEl = fromGate ? this.els?.gateUserInput : this.els?.authUserInput;
      const pEl = fromGate ? this.els?.gatePassInput : this.els?.authPassInput;
      const nameEl = fromGate ? this.els?.gateUsernameInput : this.els?.authUsernameInput;
      const email = (uEl?.value || "").trim();
      const password = pEl?.value || "";
      const chosenUsername = mode === "register" ? cleanBaseUsername(nameEl?.value || "") : "";
      if (!email || !email.includes("@")) {
        this._setAuthStatus("Enter a valid email address.", "err");
        return;
      }
      if (password.length < 6) {
        this._setAuthStatus("Password must be at least 6 characters.", "err");
        return;
      }
      if (mode === "register") {
        if (chosenUsername.length < 2) {
          this._setAuthStatus("Enter a static username (at least 2 characters).", "err");
          nameEl?.focus();
          return;
        }
        const avail = await this._checkUsernameAvailableEverywhere(chosenUsername, "");
        if (!avail.ok) {
          this._setAuthStatus(avail.error, "err");
          nameEl?.focus();
          return;
        }
      }
      this._setAuthStatus(mode === "register" ? "Creating Firebase account…" : "Signing in…");
      try {
        const endpoint =
          mode === "register"
            ? `${FB_AUTH_BASE}/accounts:signUp?key=${FB_API_KEY}`
            : `${FB_AUTH_BASE}/accounts:signInWithPassword?key=${FB_API_KEY}`;
        const res = await this._proxyFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        });
        const data = res?.text ? JSON.parse(res.text) : null;
        if (!res?.ok || !data?.idToken) {
          const code = data?.error?.message || `HTTP ${res?.status || "error"}`;
          this._setAuthStatus(String(code).replace(/_/g, " "), "err");
          return;
        }
        const uid = data.localId;
        const idToken = data.idToken;
        let authDisplayName = data.displayName || "";
        if (!authDisplayName && mode !== "register") {
          try {
            const lk = await this._proxyFetch(`${FB_AUTH_BASE}/accounts:lookup?key=${FB_API_KEY}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ idToken }),
            });
            const lkObj = lk?.ok && lk.text ? JSON.parse(lk.text) : null;
            authDisplayName = lkObj?.users?.[0]?.displayName || "";
          } catch {}
        }
        const acc = await this._fbLoadOrCreateUserDoc(
          uid,
          data.email || email,
          idToken,
          mode === "register",
          chosenUsername,
          authDisplayName
        );
        this.authSession = {
          sessionToken: idToken,
          refreshToken: data.refreshToken || "",
          expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000,
          account: acc,
        };
        await this.storage.set({ agAuthSession: this.authSession });
        if (pEl) pEl.value = "";
        if (nameEl) nameEl.value = "";
        this._applyAccountToLocal(acc, true);
        this._renderAuthUI();
        this._refreshModels().catch(() => {});
        this._syncNodeConversations().catch(() => {});
        await this._refreshNodeUsers();
        this._setAuthStatus(
          mode === "register" ? `Account created (${acc.displayName})` : `Signed in as ${acc.displayName}`,
          "ok"
        );
      } catch (err) {
        this._setAuthStatus(`Error: ${err.message || err}`, "err");
      }
    }

    async _pushSettingsToAccount(showStatus = false) {
      if (!this.authSession?.sessionToken || !this.authSession?.account?.id) return;
      await this._fbEnsureFreshToken();
      const uid = this.authSession.account.id;
      const settingsObj = {
        groupMode: true,
        mentionOnly: Boolean(this.userProfile.mentionOnly),
        theme: this._getThemeConfig(),
        mediaVolume: this._getMediaVolumePct(),
        mediaMuted: Boolean(this.config?.mediaMuted),
      };
      let syncedAny = false;

      // 1. Sync per-account settings to paired Android World Node
      try {
        const nodeAcc = await this._syncAccountWithNode(this.authSession.sessionToken, {
          color: this.userProfile.color || colorForUserId(uid),
          avatar: this.userProfile.avatar || "",
          settings: settingsObj,
        });
        if (nodeAcc) {
          this.authSession.account = {
            ...this.authSession.account,
            ...nodeAcc,
          };
          await this.storage.set({ agAuthSession: this.authSession });
          this._renderAuthUI();
          syncedAny = true;
        }
      } catch {}

      // 2. Also sync to Firestore when enabled on the Firebase project
      if (!this._firestoreUnavailable) {
        const mask = ["color", "avatar", "settingsJson", "updatedAt"]
          .map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`)
          .join("&");
        try {
          const res = await this._proxyFetch(`${FB_FS_BASE}/users/${encodeURIComponent(uid)}?${mask}`, {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${this.authSession.sessionToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              fields: {
                color: { stringValue: this.userProfile.color || colorForUserId(uid) },
                avatar: { stringValue: this.userProfile.avatar || "" },
                settingsJson: { stringValue: JSON.stringify(settingsObj) },
                updatedAt: { integerValue: String(Date.now()) },
              },
            }),
          });
          if (res?.status === 403 && /ACCESS_DENIED|SERVICE_DISABLED|firestore\.googleapis\.com/i.test(res.text || res.error || "")) {
            this._firestoreUnavailable = true;
          } else if (res?.ok && res.text) {
            const fsAcc = this._fbDocToAccount(JSON.parse(res.text), uid, this.authSession.account.email);
            this.authSession.account = {
              ...this.authSession.account,
              color: fsAcc.color,
              avatar: fsAcc.avatar,
              settings: fsAcc.settings,
            };
            await this.storage.set({ agAuthSession: this.authSession });
            this._renderAuthUI();
            syncedAny = true;
          }
        } catch {}
      }

      this.accountProfiles[uid] = {
        ...(this.accountProfiles[uid] || {}),
        id: uid,
        tag: this.authSession.account.tag || tagForUserId(uid),
        name: this.authSession.account.username,
        email: this.authSession.account.email || "",
        color: this.userProfile.color || colorForUserId(uid),
        avatar: this.userProfile.avatar || "",
        mentionOnly: Boolean(this.userProfile.mentionOnly),
        usernameLocked: Boolean(this.authSession.account.usernameLocked),
        updatedAt: Date.now(),
      };
      await this.storage.set({ agAccountProfiles: this.accountProfiles }).catch(() => {});
      if (showStatus) {
        this._setAuthStatus(syncedAny ? "Account settings synced." : "Account settings saved locally.", "ok");
      }
    }

    async _logoutAccount(silent = false) {
      const oldToken = this.authSession?.sessionToken || "";
      const base = this._nodeBaseUrl();
      if (oldToken && this.config.adapter === "http" && base) {
        this._proxyFetch(`${base}/auth/logout`, {
          method: "POST",
          headers: this._authHeaders(),
        }).catch(() => {});
      }
      this.authSession = { sessionToken: "", refreshToken: "", expiresAt: 0, account: null };
      // Reset active profile strictly to the anonymous guest placeholder so signing into another
      // account can never inherit the previous account's username, UID, tag, color, or avatar.
      this.userProfile = { ...this.anonProfile, name: "" };
      if (this.els?.claimUsernameInput) this.els.claimUsernameInput.value = "";
      await this.storage.set({
        agAuthSession: this.authSession,
        agUserProfile: this.userProfile,
      });
      this._renderAuthUI();
      this._syncProfileUI();
      this._renderMessages();
      if (!silent) this._setAuthStatus("Signed out.");
    }

    async _refreshNodeAccounts() {
      const listEl = this.els?.accountRolesList;
      if (!listEl || !this.authSession?.sessionToken) return;
      await this._fbEnsureFreshToken();
      try {
        const base = this._nodeBaseUrl();
        if (this.config.adapter === "http" && base) {
          const nodeRes = await this._proxyFetch(`${base}/auth/accounts`, {
            method: "GET",
            headers: this._authHeaders(),
          });
          if (nodeRes?.ok && nodeRes.text) {
            const nodeData = JSON.parse(nodeRes.text);
            const accounts = Array.isArray(nodeData.accounts) ? nodeData.accounts : [];
            if (!accounts.length) {
              listEl.innerHTML = `<div class="ag-share-qr-hint">No accounts yet.</div>`;
              return;
            }
            listEl.innerHTML = accounts
              .map((a) => {
                const col = colorForUserId(a.id, a.color);
                const r = String(a.role || "member").toLowerCase();
                return (
                  `<div class="ag-user-roster-row" title="UserID: ${escapeHtml(a.id || "")}">` +
                  `<span class="ag-user-roster-info">` +
                  this._renderAvatarRingHtml(a.displayName || a.username, col, a.avatar || "", "ag-avatar-md") +
                  `<span class="ag-user-roster-name" style="color:${escapeHtml(col)}">${escapeHtml(a.displayName || a.username)}</span>` +
                  `</span>` +
                  `<select class="ag-role-select" data-role-account="${escapeHtml(a.id)}">` +
                  `<option value="developer"${r === "developer" || r === "owner" ? " selected" : ""}>Developer</option>` +
                  `<option value="member"${r === "member" ? " selected" : ""}>Member</option>` +
                  `<option value="guest"${r === "guest" ? " selected" : ""}>Guest</option>` +
                  `</select>` +
                  `</div>`
                );
              })
              .join("");
            return;
          }
        }
        if (this._firestoreUnavailable) return;
        const res = await this._proxyFetch(`${FB_FS_BASE}/users?pageSize=100`, {
          method: "GET",
          headers: { Authorization: `Bearer ${this.authSession.sessionToken}` },
        });
        if (!res?.ok || !res.text) return;
        const data = JSON.parse(res.text);
        const docs = Array.isArray(data.documents) ? data.documents : [];
        if (!docs.length) {
          listEl.innerHTML = `<div class="ag-share-qr-hint">No accounts yet.</div>`;
          return;
        }
        listEl.innerHTML = docs
          .map((doc) => {
            const a = this._fbDocToAccount(doc);
            const col = colorForUserId(a.id, a.color);
            const r = String(a.role || "member").toLowerCase();
            return (
              `<div class="ag-user-roster-row" title="UserID: ${escapeHtml(a.id || "")}">` +
              `<span class="ag-user-roster-info">` +
              this._renderAvatarRingHtml(a.displayName || a.username, col, a.avatar || "", "ag-avatar-md") +
              `<span class="ag-user-roster-name" style="color:${escapeHtml(col)}">${escapeHtml(a.displayName || a.username)}</span>` +
              `</span>` +
              `<select class="ag-role-select" data-role-account="${escapeHtml(a.id)}">` +
              `<option value="developer"${r === "developer" || r === "owner" ? " selected" : ""}>Developer</option>` +
              `<option value="member"${r === "member" ? " selected" : ""}>Member</option>` +
              `<option value="guest"${r === "guest" ? " selected" : ""}>Guest</option>` +
              `</select>` +
              `</div>`
            );
          })
          .join("");
      } catch {}
    }

    async _setAccountRole(accountId, role) {
      if (!this.authSession?.sessionToken || !accountId) return;
      await this._fbEnsureFreshToken();
      const base = this._nodeBaseUrl();
      if (this.config.adapter === "http" && base) {
        try {
          const nodeRes = await this._proxyFetch(`${base}/auth/role`, {
            method: "POST",
            headers: this._authHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ accountId, role }),
          });
          if (nodeRes?.ok && nodeRes.text) {
            const d = JSON.parse(nodeRes.text);
            const acc = d?.account;
            if (acc) {
              this._setAuthStatus(`Updated ${acc.displayName} → ${role.toUpperCase()}`, "ok");
              if (this.authSession?.account?.id === accountId) {
                this.authSession.account = { ...this.authSession.account, ...acc };
                await this.storage.set({ agAuthSession: this.authSession });
                this._renderAuthUI();
              }
              return;
            }
          } else if (nodeRes?.status === 403) {
            this._setAuthStatus("Role update denied (Developer role required).", "err");
            return;
          }
        } catch {}
      }
      if (this._firestoreUnavailable) return;
      const grp = role === "developer" ? "developers" : `${role}s`;
      const mask = "updateMask.fieldPaths=role&updateMask.fieldPaths=groups&updateMask.fieldPaths=updatedAt";
      try {
        const res = await this._proxyFetch(`${FB_FS_BASE}/users/${encodeURIComponent(accountId)}?${mask}`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${this.authSession.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            fields: {
              role: { stringValue: role },
              groups: { arrayValue: { values: [{ stringValue: grp }] } },
              updatedAt: { integerValue: String(Date.now()) },
            },
          }),
        });
        if (!res?.ok || !res.text) {
          this._setAuthStatus(`Role update denied (HTTP ${res?.status || "error"})`, "err");
        } else {
          const acc = this._fbDocToAccount(JSON.parse(res.text), accountId);
          this._setAuthStatus(`Updated ${acc.displayName} → ${role.toUpperCase()}`, "ok");
          if (this.authSession?.account?.id === accountId) {
            this.authSession.account = acc;
            await this.storage.set({ agAuthSession: this.authSession });
            this._renderAuthUI();
          }
        }
      } catch (err) {
        this._setAuthStatus(`Role update failed: ${err.message || err}`, "err");
      }
    }

    async _refreshNodeUsers() {
      const listEl = this.els?.userRosterList;
      if (!listEl) return;
      const base = this._nodeBaseUrl();
      if (this.config.adapter !== "http" || !base) {
        listEl.innerHTML = `<div class="ag-share-qr-hint">Connect to an Android Node to manage users.</div>`;
        return;
      }
      try {
        const headers = {};
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const res = await this._proxyFetch(`${base}/users`, { method: "GET", headers });
        if (!res?.ok || !res.text) return;
        const data = JSON.parse(res.text);
        this.nodeUsers = Array.isArray(data.users) ? data.users : [];
        if (!this.nodeUsers.length) {
          listEl.innerHTML = `<div class="ag-share-qr-hint">No users registered on this world yet. Save your profile to join.</div>`;
          return;
        }
        listEl.innerHTML = this.nodeUsers
          .map((u) => {
            const col = colorForUserId(u.id, u.color);
            const isMe = u.id === this.userProfile?.id;
            return (
              `<div class="ag-user-roster-row" title="Client ID: ${escapeHtml(u.id || "")}">` +
              `<span class="ag-user-roster-info">` +
              this._renderAvatarRingHtml(u.name || u.id, col, u.avatar || "", "ag-avatar-md") +
              `<span class="ag-user-roster-name" style="color:${escapeHtml(col)}">${escapeHtml(u.name || u.id)}</span>` +
              (isMe ? `<span class="ag-user-roster-you">(you)</span>` : "") +
              `</span>` +
              `<button type="button" class="ag-user-roster-del" data-del-user-id="${escapeHtml(u.id)}" title="Remove user">&times;</button>` +
              `</div>`
            );
          })
          .join("");
      } catch {
        listEl.innerHTML = `<div class="ag-share-qr-hint">Could not load users from node.</div>`;
      }
    }

    async _deleteNodeUser(uid) {
      if (!uid) return;
      const base = this._nodeBaseUrl();
      if (!base) return;
      try {
        const res = await this._proxyFetch(`${base}/users/${encodeURIComponent(uid)}`, {
          method: "DELETE",
          headers: this._authHeaders(),
        });
        if (res?.status === 403) {
          const d = res.text ? JSON.parse(res.text) : {};
          this._setAuthStatus(d?.error || "Developer account required to remove users.", "err");
          return;
        }
        await this._refreshNodeUsers();
      } catch {}
    }

    _getThemeConfig() {
      return { ...DEFAULT_THEME, ...(this.config.theme || {}) };
    }

    _bindThemeEvents() {
      const { els } = this;
      if (!els?.themeGrid) return;
      els.themeGrid.innerHTML = THEME_PRESETS.map(
        (p) =>
          `<button type="button" class="ag-theme-card" data-theme-preset="${escapeHtml(p.id)}">` +
          `<span class="ag-theme-swatch" style="background:${p.swatch}"></span>` +
          `<span class="ag-theme-meta"><span class="ag-theme-name">${escapeHtml(p.name)}</span>` +
          `<span class="ag-theme-sub">${escapeHtml(p.sub)}</span></span></button>`
      ).join("");

      els.themeGrid.addEventListener("click", async (e) => {
        const card = e.target.closest("[data-theme-preset]");
        if (!card) return;
        this.config.theme = { ...this._getThemeConfig(), preset: card.dataset.themePreset };
        this._applyTheme();
        await this.storage.set({ agConfig: this.config });
      });

      els.settingsPanel.querySelectorAll("[data-theme-group]").forEach((group) => {
        group.addEventListener("click", async (e) => {
          const btn = e.target.closest("[data-theme-val]");
          if (!btn) return;
          const key = group.dataset.themeGroup;
          this.config.theme = { ...this._getThemeConfig(), [key]: btn.dataset.themeVal };
          this._applyTheme();
          await this.storage.set({ agConfig: this.config });
        });
      });

      if (els.transparencySlider) {
        els.transparencySlider.addEventListener("input", () => {
          const val = Math.min(100, Math.max(0, Number(els.transparencySlider.value) || 0));
          this.config.theme = { ...this._getThemeConfig(), transparency: val };
          this._applyTheme();
        });
        els.transparencySlider.addEventListener("change", async () => {
          const val = Math.min(100, Math.max(0, Number(els.transparencySlider.value) || 0));
          this.config.theme = { ...this._getThemeConfig(), transparency: val };
          this._applyTheme();
          await this.storage.set({ agConfig: this.config });
        });
      }

      if (els.closeOnOutsideClickCheck) {
        els.closeOnOutsideClickCheck.addEventListener("change", async () => {
          this.config.closeOnOutsideClick = els.closeOnOutsideClickCheck.checked;
          await this.storage.set({ agConfig: this.config });
        });
      }
    }

    _ensurePagePushStyle() {
      if (this.fullPage) return;
      const STYLE_ID = "ag-slideout-push-style";
      let style = document.getElementById(STYLE_ID);
      if (!style) {
        style = document.createElement("style");
        style.id = STYLE_ID;
        style.setAttribute("data-darkreader-ignore", "true");
        (document.head || document.documentElement).appendChild(style);
      }
      style.textContent = `
        html.ag-slideout-pushed {
          width: calc(100vw - var(--ag-pushed-w, 440px)) !important;
          max-width: calc(100vw - var(--ag-pushed-w, 440px)) !important;
          min-width: 0 !important;
          height: 100vh !important;
          overflow: hidden !important;
          margin: 0 !important;
          padding: 0 !important;
          box-sizing: border-box !important;
          transition: width 0.2s cubic-bezier(0.22, 1, 0.36, 1), max-width 0.2s cubic-bezier(0.22, 1, 0.36, 1);
        }
        html.ag-slideout-pushed.ag-slideout-resizing {
          transition: none !important;
        }
        html.ag-slideout-pushed > body {
          width: 100% !important;
          max-width: 100% !important;
          min-width: 0 !important;
          height: 100vh !important;
          margin-right: 0 !important;
          overflow-y: auto !important;
          overflow-x: auto !important;
          box-sizing: border-box !important;
          transform: translate3d(0, 0, 0) !important;
        }
      `;
    }

    _syncPagePush(resizing = false) {
      if (this.fullPage) return;
      const html = document.documentElement;
      const body = document.body;
      if (!html) return;
      this._ensurePagePushStyle();
      const wasPushed = html.classList.contains("ag-slideout-pushed");
      if (this.isOpen) {
        const prevScrollY = !wasPushed ? window.scrollY || html.scrollTop || 0 : null;
        const maxW = Math.max(240, Math.round(window.innerWidth * 0.94));
        const effW = Math.min(Number(this.config?.width) || 440, maxW);
        html.style.setProperty("--ag-pushed-w", `${effW}px`);
        html.classList.add("ag-slideout-pushed");
        html.classList.toggle("ag-slideout-resizing", Boolean(resizing));
        if (prevScrollY !== null && body && prevScrollY > 0) {
          body.scrollTop = prevScrollY;
        }
      } else {
        const prevBodyScroll = wasPushed && body ? body.scrollTop || 0 : null;
        html.classList.remove("ag-slideout-pushed", "ag-slideout-resizing");
        html.style.removeProperty("--ag-pushed-w");
        if (prevBodyScroll !== null && prevBodyScroll > 0) {
          window.scrollTo(0, prevBodyScroll);
        }
      }
    }

    _samplePageColors() {
      try {
        const isDarkSystem =
          typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
        let pageBg = null;
        const bgCandidates = [
          document.body,
          document.documentElement,
          document.querySelector("main, #app, #root, [role='main']"),
        ].filter(Boolean);
        for (const el of bgCandidates) {
          const parsed = parseCssColor(getComputedStyle(el).backgroundColor);
          if (parsed && parsed.a > 0.35) {
            pageBg = parsed;
            break;
          }
        }
        if (!pageBg) {
          pageBg = isDarkSystem ? { r: 15, g: 17, b: 21, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
        }

        const isLight = relLuminance(pageBg) > 0.42;
        const candidates = [];

        const metaTheme = document.querySelector('meta[name="theme-color"]')?.getAttribute("content");
        const metaParsed = parseCssColor(metaTheme);
        if (metaParsed) candidates.push({ color: metaParsed, weight: 3 });

        const sampleNodes = document.querySelectorAll(
          "header, nav, a, button, [role='button'], h1, h2"
        );
        let inspected = 0;
        for (const el of sampleNodes) {
          if (inspected >= 48) break;
          if (el.id === "atmosphere-slideout-host" || el.id === "atmosphere-operating-host") continue;
          inspected++;
          const cs = getComputedStyle(el);
          for (const prop of ["backgroundColor", "color", "borderColor"]) {
            const c = parseCssColor(cs[prop]);
            if (!c) continue;
            const hsl = rgbToHsl(c);
            if (hsl.s < 0.22 || hsl.l < 0.12 || hsl.l > 0.9) continue;
            const score = hsl.s * (1 - Math.abs(hsl.l - 0.52)) * (prop === "backgroundColor" ? 1.5 : 1);
            candidates.push({ color: c, hsl, weight: score });
          }
        }
        candidates.sort((a, b) => (b.weight || 0) - (a.weight || 0));

        let accentRgb = candidates[0]?.color || (isLight ? { r: 26, g: 115, b: 232, a: 1 } : { r: 138, g: 180, b: 248, a: 1 });
        let accent2Rgb = null;
        const a1Hsl = rgbToHsl(accentRgb);
        for (const cand of candidates.slice(1)) {
          const h2 = cand.hsl || rgbToHsl(cand.color);
          const hueDiff = Math.min(Math.abs(h2.h - a1Hsl.h), 360 - Math.abs(h2.h - a1Hsl.h));
          if (hueDiff >= 28) {
            accent2Rgb = cand.color;
            break;
          }
        }
        if (!accent2Rgb) {
          accent2Rgb = hslToRgb(a1Hsl.h + 38, Math.max(0.45, a1Hsl.s), isLight ? 0.52 : 0.66);
        }

        // Ensure accents are readable on the sampled page background
        const adjAccent1 = hslToRgb(
          a1Hsl.h,
          Math.max(0.42, Math.min(0.88, a1Hsl.s)),
          isLight ? Math.min(0.46, Math.max(0.32, a1Hsl.l)) : Math.max(0.64, Math.min(0.78, a1Hsl.l))
        );
        const a2Hsl = rgbToHsl(accent2Rgb);
        const adjAccent2 = hslToRgb(
          a2Hsl.h,
          Math.max(0.42, Math.min(0.88, a2Hsl.s)),
          isLight ? Math.min(0.5, Math.max(0.36, a2Hsl.l)) : Math.max(0.62, Math.min(0.76, a2Hsl.l))
        );

        const white = { r: 255, g: 255, b: 255, a: 1 };
        const black = { r: 10, g: 12, b: 16, a: 1 };
        const textRgb = isLight ? { r: 24, g: 27, b: 32, a: 1 } : { r: 232, g: 234, b: 239, a: 1 };
        const mutedRgb = isLight ? { r: 94, g: 102, b: 115, a: 1 } : { r: 152, g: 160, b: 175, a: 1 };
        const surfaceRgb = isLight ? mixRgb(pageBg, black, 0.04) : mixRgb(pageBg, white, 0.06);
        const surface2Rgb = isLight ? mixRgb(pageBg, black, 0.08) : mixRgb(pageBg, white, 0.11);
        const borderRgb = mixRgb(pageBg, textRgb, isLight ? 0.14 : 0.16);
        const borderStrongRgb = mixRgb(pageBg, textRgb, isLight ? 0.24 : 0.28);
        const codeBgRgb = isLight ? mixRgb(pageBg, black, 0.06) : mixRgb(pageBg, black, 0.35);
        const userBgRgb = mixRgb(pageBg, adjAccent1, isLight ? 0.14 : 0.24);
        const userBg2Rgb = mixRgb(pageBg, adjAccent2, isLight ? 0.18 : 0.3);

        return {
          isLight,
          pageBg: rgbCss(pageBg),
          pageAccent: rgbCss(adjAccent1),
          pageAccent2: rgbCss(adjAccent2),
          colors: {
            bg: rgbCss(pageBg),
            surface: rgbCss(surfaceRgb),
            surface2: rgbCss(surface2Rgb),
            border: rgbCss(borderRgb),
            borderStrong: rgbCss(borderStrongRgb),
            text: rgbCss(textRgb),
            muted: rgbCss(mutedRgb),
            accent: rgbCss(adjAccent1),
            accent2: rgbCss(adjAccent2),
            accentFg: isLight ? "#ffffff" : "#0f1115",
            codeBg: rgbCss(codeBgRgb),
            userBg: rgbCss(userBgRgb),
            userBg2: rgbCss(userBg2Rgb),
            userFg: isLight ? "#181b20" : "#ffffff",
          },
        };
      } catch {
        return null;
      }
    }

    _startPageThemeObserver() {
      if (this.fullPage || this._pageThemeObserver) return;
      let timer = null;
      const schedule = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          if (this.isOpen) this._applyTheme();
        }, 180);
      };
      this._pageThemeObserver = new MutationObserver(schedule);
      const opts = {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme", "data-color-mode", "data-darkreader-scheme"],
      };
      try {
        this._pageThemeObserver.observe(document.documentElement, opts);
        if (document.body) this._pageThemeObserver.observe(document.body, opts);
      } catch {
        // ignore
      }
    }

    _stopPageThemeObserver() {
      if (this._pageThemeObserver) {
        this._pageThemeObserver.disconnect();
        this._pageThemeObserver = null;
      }
    }

    _applyTheme() {
      const root = this.rootEl;
      if (!root) return;
      const t = this._getThemeConfig();
      const preset = THEME_PRESETS.find((p) => p.id === t.preset) || THEME_PRESETS[0];

      const varNames = [
        "--ag-bg", "--ag-surface", "--ag-surface-2", "--ag-composer-bg",
        "--ag-user-bg", "--ag-user-bg-2", "--ag-user-fg", "--ag-border",
        "--ag-border-strong", "--ag-text", "--ag-muted", "--ag-accent",
        "--ag-accent-2", "--ag-accent-fg", "--ag-code-bg",
      ];
      const pagePalette = !this.fullPage ? this._samplePageColors() : null;
      if (pagePalette) {
        root.style.setProperty("--ag-page-bg", pagePalette.pageBg);
        root.style.setProperty("--ag-page-accent", pagePalette.pageAccent);
        root.style.setProperty("--ag-page-accent-2", pagePalette.pageAccent2);
      } else {
        root.style.removeProperty("--ag-page-bg");
        root.style.removeProperty("--ag-page-accent");
        root.style.removeProperty("--ag-page-accent-2");
      }

      if (preset.isSystem) {
        if (pagePalette) {
          const c = pagePalette.colors;
          root.style.setProperty("--ag-bg", c.bg);
          root.style.setProperty("--ag-surface", c.surface);
          root.style.setProperty("--ag-surface-2", c.surface2);
          root.style.setProperty("--ag-composer-bg", c.surface);
          root.style.setProperty("--ag-user-bg", c.userBg);
          root.style.setProperty("--ag-user-bg-2", c.userBg2);
          root.style.setProperty("--ag-user-fg", c.userFg);
          root.style.setProperty("--ag-border", c.border);
          root.style.setProperty("--ag-border-strong", c.borderStrong);
          root.style.setProperty("--ag-text", c.text);
          root.style.setProperty("--ag-muted", c.muted);
          root.style.setProperty("--ag-accent", c.accent);
          root.style.setProperty("--ag-accent-2", c.accent2);
          root.style.setProperty("--ag-accent-fg", c.accentFg);
          root.style.setProperty("--ag-code-bg", c.codeBg);
        } else {
          varNames.forEach((v) => root.style.removeProperty(v));
        }
      } else if (preset.colors) {
        const c = preset.colors;
        root.style.setProperty("--ag-bg", c.bg);
        root.style.setProperty("--ag-surface", c.surface);
        root.style.setProperty("--ag-surface-2", c.surface2);
        root.style.setProperty("--ag-composer-bg", c.surface);
        root.style.setProperty("--ag-user-bg", c.userBg);
        root.style.setProperty("--ag-user-bg-2", c.userBg2);
        root.style.setProperty("--ag-user-fg", c.userFg);
        root.style.setProperty("--ag-border", c.border);
        root.style.setProperty("--ag-border-strong", c.border);
        root.style.setProperty("--ag-text", c.text);
        root.style.setProperty("--ag-muted", c.muted);
        root.style.setProperty("--ag-accent", c.accent);
        root.style.setProperty("--ag-accent-2", c.accent2);
        root.style.setProperty("--ag-accent-fg", c.accentFg);
        root.style.setProperty("--ag-code-bg", c.surface2);
      }

      const radiusMap = { pill: "18px", rounded: "12px", sharp: "6px" };
      root.style.setProperty("--ag-bubble-radius", radiusMap[t.shape] || "12px");

      const legacyTransparency = { solid: 0, subtle: 12, translucent: 24, glass: 40 };
      const rawTr =
        typeof t.transparency === "number"
          ? t.transparency
          : typeof t.transparency === "string" && t.transparency in legacyTransparency
          ? legacyTransparency[t.transparency]
          : Number.isFinite(Number(t.transparency))
          ? Number(t.transparency)
          : DEFAULT_THEME.transparency;
      const transparencyPct = Math.min(100, Math.max(0, Math.round(rawTr)));
      const opacityPct = 100 - transparencyPct;
      const blurPx = transparencyPct === 0 ? 0 : Math.round(Math.min(28, 8 + transparencyPct * 0.45));
      root.style.setProperty("--ag-sidebar-opacity", `${opacityPct}%`);
      root.style.setProperty("--ag-sidebar-blur", `${blurPx}px`);
      root.style.colorScheme = preset.isSystem
        ? pagePalette
          ? pagePalette.isLight
            ? "light"
            : "dark"
          : "light dark"
        : preset.isLight
        ? "light"
        : "dark";
      if (this.els?.transparencySlider) {
        this.els.transparencySlider.value = String(transparencyPct);
      }
      if (this.els?.transparencyVal) {
        this.els.transparencyVal.textContent = `${transparencyPct}%`;
      }

      root.classList.remove(
        "ag-style-gradient", "ag-style-solid", "ag-style-minimal", "ag-style-glass",
        "ag-bg-clean", "ag-bg-ambient", "ag-bg-oled",
        "ag-density-cozy", "ag-density-compact"
      );
      root.classList.add(`ag-style-${t.bubbleStyle || "minimal"}`);
      root.classList.add(`ag-bg-${t.backdrop || "clean"}`);
      root.classList.add(`ag-density-${t.density || "cozy"}`);

      if (this.els?.themeGrid) {
        this.els.themeGrid.querySelectorAll("[data-theme-preset]").forEach((el) => {
          el.classList.toggle("ag-active", el.dataset.themePreset === preset.id);
        });
      }
      if (this.els?.settingsPanel) {
        this.els.settingsPanel.querySelectorAll("[data-theme-group]").forEach((group) => {
          const key = group.dataset.themeGroup;
          group.querySelectorAll("[data-theme-val]").forEach((btn) => {
            btn.classList.toggle("ag-active", btn.dataset.themeVal === t[key]);
          });
        });
      }
      if (this.els?.subTheme) {
        this.els.subTheme.textContent = `${preset.name} · ${t.bubbleStyle} · ${t.backdrop}`;
      }
    }

    _updateFieldVisibility() {
      const mode = this.els.adapterSelect.value;
      const isGemini = mode === "gemini";
      const showLocal = isGemini && this.els.localToolsCheck.checked;
      this.els.endpointField.style.display = mode === "http" ? "flex" : "none";
      this.els.modelField.style.display = mode === "gemini" || mode === "http" ? "flex" : "none";
      this.els.apiKeyField.style.display = mode === "demo" ? "none" : "flex";
      this.els.toolsSection.style.display = isGemini ? "flex" : "none";
      this.els.toolServerUrlField.style.display = showLocal ? "flex" : "none";
      this.els.toolServerTokenField.style.display = showLocal ? "flex" : "none";
      if (this.els.shareNodeBox) {
        const activeEndpoint = (this.els.endpointInput.value || this.config.endpointUrl || "").trim();
        const canShare = mode === "http" && Boolean(activeEndpoint);
        this.els.shareNodeBox.hidden = !canShare;
        if (!canShare) {
          this._toggleShareQr(true);
          if (this.els.shareShortBox) this.els.shareShortBox.hidden = true;
        } else {
          if (this.els.shareShortBox && this._activeShortPair && this._activeShortPair.endpoint !== activeEndpoint) {
            this.els.shareShortBox.hidden = true;
          }
          if (this.els.shareQrWrap && !this.els.shareQrWrap.hidden) {
            const payload = this._buildActivePairPayload();
            if (payload && global.AtmosphereQR?.renderToCanvas) {
              try { global.AtmosphereQR.renderToCanvas(this.els.shareQrCanvas, payload.url, 220, 3); } catch {}
            }
          }
        }
      }
    }

    _scrollToBottom() {
      const box = this.els?.messages;
      if (!box) return;
      const snap = () => {
        box.scrollTop = box.scrollHeight;
      };
      snap();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          snap();
          requestAnimationFrame(snap);
        });
      }
    }

    openDrawer() {
      if (!this.els?.drawerLayer) return;
      this.closeVolumePopover();
      this.closeFilesBrowser();
      this.drawerOpen = true;
      this._renderChatList();
      this.els.drawerLayer.classList.add("ag-drawer-open");
      this.els.drawerLayer.setAttribute("aria-hidden", "false");
      this.els.menuBtn.classList.add("ag-active");
      this.els.menuBtn.setAttribute("aria-expanded", "true");
      this._syncNodeConversations();
    }

    closeDrawer() {
      if (!this.els?.drawerLayer) return;
      this.drawerOpen = false;
      this.rootEl?.classList.remove("ag-rail-open");
      if (!this.fullPage) {
        this.settingsOpen = false;
        this.settingsCat = null;
      }
      this.els.drawerLayer.classList.remove("ag-drawer-open");
      this.els.drawerLayer.setAttribute("aria-hidden", "true");
      this.els.menuBtn.classList.remove("ag-active");
      this.els.menuBtn.setAttribute("aria-expanded", "false");
    }

    toggleDrawer() {
      if (this.drawerOpen) this.closeDrawer();
      else this.openDrawer();
    }

    _abortActiveStream() {
      this._resolveConfirm(false);
      if (this.abortController) {
        const controller = this.abortController;
        this.abortController = null;
        this._setStreaming(false);
        const last = this.messages[this.messages.length - 1];
        if (last && last.role === "assistant") {
          last.status = "";
          last.userCancelled = true;
          if (last.content === "…") last.content = "(Paused by user)";
        }
        controller.abort();
      }
    }

    _saveCurrentChatToHistory() {
      if (!this.messages.length) return;
      if (!this.activeChatId) {
        this.activeChatId = makeChatId();
      }
      const existingCustom = this._getCustomTitle(this.conversationId, this.activeChatId);
      if (existingCustom) {
        this.customTitles[this.activeChatId] = existingCustom;
        if (this.conversationId) this.customTitles[this.conversationId] = existingCustom;
      }
      const snapshot = {
        id: this.activeChatId,
        title: existingCustom || deriveChatTitle(this.messages),
        messages: this.messages.slice(-50).map((m) => ({ ...m })),
        conversationId: this.conversationId || null,
        updatedAt: Date.now(),
      };
      this.conversations = [
        snapshot,
        ...this.conversations.filter((c) => c.id !== this.activeChatId),
      ].slice(0, 50);
    }

    async _persistChatState() {
      await this.storage.set({
        agConversations: this.conversations,
        agActiveChatId: this.activeChatId,
        agMessages: this.messages.slice(-50),
        agConversationId: this.conversationId,
        agCustomTitles: this.customTitles,
      });
    }

    _nodeBaseUrl() {
      const ep = String(this.config?.endpointUrl || "").trim();
      if (this.config?.adapter !== "http" || !ep) return "";
      return ep.replace(/\/chat\/?$/, "").replace(/\/+$/, "");
    }

    async _syncNodeConversations() {
      const base = this._nodeBaseUrl();
      if (!base) {
        this.nodeConversations = [];
        this.nodeActiveConversationId = null;
        return;
      }
      try {
        const headers = {};
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const res = await this._proxyFetch(`${base}/conversations`, { method: "GET", headers });
        if (!res?.ok || !res.text) return;
        const data = JSON.parse(res.text);
        if (data?.ok && Array.isArray(data.conversations)) {
          this.nodeConversations = data.conversations;
          this.nodeActiveConversationId = data.activeConversationId || null;
          this.nodeConvSourceName = data.nodeName || "Active World";
          this._renderChatList();
        }
      } catch {}
    }

    _stopLiveFollow() {
      if (this._liveFollowTimer) {
        clearInterval(this._liveFollowTimer);
        this._liveFollowTimer = null;
      }
      this._liveFollowCid = null;
    }

    async _applyServerConversation(conv, cidFallback) {
      const resolvedCid = conv.conversationId || conv.id || cidFallback;
      const prevOpenMap = new Map();
      if (this.conversationId === resolvedCid || this.activeChatId === resolvedCid) {
        this.messages.forEach((m, i) => {
          if (m && m._workOpen) prevOpenMap.set(i, true);
        });
      }
      const loadedMsgs = Array.isArray(conv.messages)
        ? conv.messages.map((m, i) => (prevOpenMap.get(i) ? { ...m, _workOpen: true } : { ...m }))
        : [];
      let localMatch = this.conversations.find((c) => c.conversationId === resolvedCid || c.id === resolvedCid);
      const existingCustom = this._getCustomTitle(resolvedCid, localMatch?.id || null);
      if (!localMatch) {
        localMatch = {
          id: resolvedCid,
          conversationId: resolvedCid,
          title: existingCustom || conv.title || "Resumed conversation",
          messages: loadedMsgs,
          updatedAt: conv.updatedAt || Date.now(),
        };
        this.conversations.unshift(localMatch);
      } else {
        localMatch.title = existingCustom || conv.title || localMatch.title;
        if (loadedMsgs.length) localMatch.messages = loadedMsgs;
        localMatch.conversationId = resolvedCid;
        localMatch.updatedAt = Math.max(localMatch.updatedAt || 0, conv.updatedAt || Date.now());
      }
      if (existingCustom) {
        this.customTitles[resolvedCid] = existingCustom;
        this.customTitles[localMatch.id] = existingCustom;
      }
      this.activeChatId = localMatch.id;
      this.conversationId = resolvedCid;
      this.messages = localMatch.messages.map((m) => ({ ...m }));
      await this._persistChatState();
      this._renderMessages();
      this._updateHeaderTitle();
      this._renderChatList();
      return resolvedCid;
    }

    _startRemoteSyncPoll() {
      this._stopRemoteSyncPoll();
      this._remoteSyncInFlight = false;
      const tick = async () => {
        if (!this.isOpen && !this.fullPage) {
          this._stopRemoteSyncPoll();
          return;
        }
        if (document.visibilityState === "hidden") return;
        if (this.abortController || this._liveFollowTimer || this._remoteSyncInFlight) return;
        if (this.config.adapter !== "http" || !this.conversationId) return;
        const base = this._nodeBaseUrl();
        if (!base) return;

        this._remoteSyncInFlight = true;
        try {
          const headers = {};
          if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
          const cid = this.conversationId;
          const res = await this._proxyFetch(`${base}/conversations/${encodeURIComponent(cid)}`, {
            method: "GET",
            headers,
          });
          if (!res?.ok || !res.text || this.abortController || this.conversationId !== cid) return;
          const data = JSON.parse(res.text);
          const conv = data?.conversation;
          if (!conv || !Array.isArray(conv.messages)) return;
          this._updateTypingIndicator(conv.typing || []);

          const serverMsgs = conv.messages;
          const localCount = this.messages.length;
          const serverCount = serverMsgs.length;
          const lastLocal = this.messages[localCount - 1];
          const lastServer = serverMsgs[serverCount - 1];
          const metaChanged =
            serverCount === localCount &&
            serverMsgs.some((sm, i) => {
              const lm = this.messages[i];
              return (
                lm &&
                sm.role === "user" &&
                ((sm.senderName || "") !== (lm.senderName || "") ||
                  (sm.senderColor || "") !== (lm.senderColor || "") ||
                  (sm.senderAvatar || "") !== (lm.senderAvatar || ""))
              );
            });
          const changed =
            serverCount !== localCount ||
            metaChanged ||
            (lastServer &&
              (!lastLocal ||
                (lastServer.content || "") !== (lastLocal.content || "") ||
                (lastServer.status || "") !== (lastLocal.status || "") ||
                (lastServer.tools?.length || 0) !== (lastLocal.tools?.length || 0) ||
                (lastServer.phases?.length || 0) !== (lastLocal.phases?.length || 0) ||
                JSON.stringify(lastServer.steps || []) !== JSON.stringify(lastLocal.steps || []) ||
                lastServer.role !== lastLocal.role));

          if (changed) {
            await this._applyServerConversation(conv, cid);
            if (!metaChanged || serverCount !== localCount) {
              this._scrollToBottom();
            }
          }
          if (conv.inProgress) {
            this._startLiveFollow(cid);
          }
        } catch {
          // ignore transient poll errors
        } finally {
          this._remoteSyncInFlight = false;
        }
      };

      this._remoteSyncTimer = setInterval(tick, 1200);
      tick();
    }

    _stopRemoteSyncPoll() {
      if (this._remoteSyncTimer) {
        clearInterval(this._remoteSyncTimer);
        this._remoteSyncTimer = null;
      }
      this._remoteSyncInFlight = false;
      if (this._typingClearTimer) {
        clearTimeout(this._typingClearTimer);
        this._typingClearTimer = null;
      }
      this._reportLocalTyping(false);
      this._updateTypingIndicator([]);
    }

    _startLiveFollow(cid) {
      this._stopLiveFollow();
      this._liveFollowCid = cid;
      this._liveFollowTimer = setInterval(async () => {
        if (this.abortController || !this._liveFollowCid || (this.conversationId !== this._liveFollowCid && this.activeChatId !== this._liveFollowCid)) {
          this._stopLiveFollow();
          return;
        }
        const base = this._nodeBaseUrl();
        if (!base) {
          this._stopLiveFollow();
          return;
        }
        try {
          const headers = {};
          if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
          const res = await this._proxyFetch(`${base}/conversations/${encodeURIComponent(this._liveFollowCid)}`, {
            method: "GET",
            headers,
          });
          if (!res?.ok || !res.text) return;
          const data = JSON.parse(res.text);
          const conv = data?.conversation;
          if (!conv) return;
          this._updateTypingIndicator(conv.typing || []);
          await this._applyServerConversation(conv, this._liveFollowCid);
          if (!conv.inProgress) {
            this._stopLiveFollow();
            this._syncNodeConversations();
          }
        } catch {}
      }, 1200);
    }

    async selectNodeChat(cid) {
      if (!cid) return;
      const base = this._nodeBaseUrl();
      if (!base) return;
      if (this._typingClearTimer) {
        clearTimeout(this._typingClearTimer);
        this._typingClearTimer = null;
      }
      this._reportLocalTyping(false);
      this._updateTypingIndicator([]);
      this._stopLiveFollow();
      this._abortActiveStream();
      if (this.messages.length) {
        this._saveCurrentChatToHistory();
      }
      try {
        const headers = {};
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        const res = await this._proxyFetch(`${base}/conversations/${encodeURIComponent(cid)}`, {
          method: "GET",
          headers,
        });
        if (!res?.ok || !res.text) throw new Error(res?.error || "Failed to load conversation");
        const data = JSON.parse(res.text);
        const conv = data?.conversation;
        if (!conv) return;
        const resolvedCid = await this._applyServerConversation(conv, cid);
        this._updateTypingIndicator(conv.typing || []);
        this.closeDrawer();
        if (conv.inProgress) {
          this._startLiveFollow(resolvedCid);
        }
      } catch {
        const localMatch = this.conversations.find((c) => c.conversationId === cid || c.id === cid);
        if (localMatch) this.selectChat(localMatch.id);
      }
    }

    async deleteNodeChat(cid) {
      if (!cid) return;
      this.nodeConversations = (this.nodeConversations || []).filter((c) => (c.conversationId || c.id) !== cid);
      const localMatch = this.conversations.find((c) => c.conversationId === cid || c.id === cid);
      if (localMatch) await this.deleteChat(localMatch.id);
      else this._renderChatList();
      const base = this._nodeBaseUrl();
      if (!base) return;
      try {
        const headers = {};
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        await this._proxyFetch(`${base}/conversations/${encodeURIComponent(cid)}`, { method: "DELETE", headers });
      } catch {}
    }

    _renderChatList() {
      const listEl = this.els?.chatList;
      if (!listEl) return;
      const nodeList = Array.isArray(this.nodeConversations) ? this.nodeConversations : [];
      const nodeCids = new Set(nodeList.map((c) => c.conversationId || c.id));
      const localOnly = this.conversations.filter((c) => !c.conversationId || !nodeCids.has(c.conversationId));

      if (!nodeList.length && !localOnly.length) {
        listEl.innerHTML = `<div class="ag-chat-empty">No previous chats yet</div>`;
        return;
      }

      let html = "";
      if (nodeList.length) {
        const label = this.nodeConvSourceName ? `Active on ${this.nodeConvSourceName}` : "Active on Node";
        html += `<div class="ag-chat-section"><span>${escapeHtml(label)}</span><span>${nodeList.length}</span></div>`;
        html += nodeList
          .map((chat) => {
            const cid = chat.conversationId || chat.id;
            const isActive = this.conversationId === cid || this.activeChatId === cid;
            const isLive = Boolean(chat.isLive) || (this.nodeActiveConversationId && this.nodeActiveConversationId === cid);
            const count = Number(chat.messageCount || 0);
            const time = formatRelativeTime(chat.updatedAt);
            const meta = [time, count ? `${count} msg${count === 1 ? "" : "s"}` : ""]
              .filter(Boolean)
              .join(" · ");
            const groupBadge =
              chat.isGroup || Number(chat.participantCount || 0) > 1
                ? `<span class="ag-group-pill">Group${Number(chat.participantCount || 0) > 1 ? ` · ${chat.participantCount}` : ""}</span>`
                : "";
            const liveBadge = chat.inProgress
              ? `<span class="ag-live-pill"><span class="ag-live-dot"></span>Working…</span>`
              : (isLive
                  ? `<span class="ag-live-pill"><span class="ag-live-dot"></span>Live</span>`
                  : "");
            const displayTitle = this._getDisplayTitle(cid, chat.title || "Conversation");
            return (
              `<div class="ag-chat-item${isActive ? " ag-active" : ""}" role="button" tabindex="0" data-node-cid="${escapeHtml(cid)}">` +
              `<div class="ag-chat-item-main">` +
              `<span class="ag-chat-item-title">${escapeHtml(displayTitle)}</span>` +
              `<span class="ag-chat-item-meta">${groupBadge}${liveBadge}${escapeHtml(meta)}</span>` +
              `</div>` +
              `<div class="ag-chat-item-actions">` +
              `<button type="button" class="ag-chat-item-rename" data-rename-node-cid="${escapeHtml(cid)}" title="Rename conversation" aria-label="Rename conversation">&#9998;</button>` +
              `<button type="button" class="ag-chat-item-del" data-del-node-cid="${escapeHtml(cid)}" title="Delete conversation" aria-label="Delete conversation">&times;</button>` +
              `</div>` +
              `</div>`
            );
          })
          .join("");
      }

      if (localOnly.length) {
        if (nodeList.length) {
          html += `<div class="ag-chat-section"><span>Saved in Browser</span><span>${localOnly.length}</span></div>`;
        }
        html += localOnly
          .map((chat) => {
            const isActive = chat.id === this.activeChatId;
            const count = Array.isArray(chat.messages) ? chat.messages.length : 0;
            const time = formatRelativeTime(chat.updatedAt);
            const meta = [time, count ? `${count} msg${count === 1 ? "" : "s"}` : ""]
              .filter(Boolean)
              .join(" · ");
            const displayTitle = this._getDisplayTitle(chat.id, chat.title || "Conversation", chat.conversationId);
            return (
              `<div class="ag-chat-item${isActive ? " ag-active" : ""}" role="button" tabindex="0" data-chat-id="${escapeHtml(
                chat.id
              )}">` +
              `<div class="ag-chat-item-main">` +
              `<span class="ag-chat-item-title">${escapeHtml(displayTitle)}</span>` +
              (meta ? `<span class="ag-chat-item-meta">${escapeHtml(meta)}</span>` : "") +
              `</div>` +
              `<div class="ag-chat-item-actions">` +
              `<button type="button" class="ag-chat-item-rename" data-rename-chat-id="${escapeHtml(chat.id)}" title="Rename conversation" aria-label="Rename conversation">&#9998;</button>` +
              `<button type="button" class="ag-chat-item-del" data-chat-id="${escapeHtml(
                chat.id
              )}" title="Delete conversation" aria-label="Delete conversation">&times;</button>` +
              `</div>` +
              `</div>`
            );
          })
          .join("");
      }
      listEl.innerHTML = html;
    }

    _syncBrowserRelay() {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
      if (this.config.adapter === "http" && this.config.apiKey) {
        chrome.runtime.sendMessage({ type: "AG_RELAY_START", token: this.config.apiKey }).catch?.(() => {});
      }
    }

    _notifySlideoutState(isOpen) {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
      chrome.runtime.sendMessage({ type: "AG_SLIDEOUT_STATE", open: Boolean(isOpen) }).catch?.(() => {});
    }

    _triggerAutoUpdateOnOpen() {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
      chrome.runtime.sendMessage({ type: "AG_AUTO_UPDATE_ON_OPEN" }, (res) => {
        if (chrome.runtime.lastError || !res) return;
        if (res.hasUpdate && res.latest && this.els?.updateBanner && this.els?.updateBannerText) {
          this.els.updateBannerText.textContent = `Update v${res.latest} available on GitHub`;
          this.els.updateBanner.hidden = false;
        }
      });
    }

    open(opts = {}) {
      if (!this.rootEl) return;
      const instant = Boolean(opts?.instant);
      const wasOpen = this.isOpen;
      this.isOpen = true;
      this._applyTheme();
      if (instant && !wasOpen) {
        this.rootEl.classList.add("ag-no-anim");
      }
      this.rootEl.classList.add("ag-open");
      this._syncPagePush(instant);
      if (instant) {
        void this.rootEl.offsetWidth;
        requestAnimationFrame(() => {
          this.rootEl?.classList.remove("ag-no-anim");
          if (this.isOpen && !this.fullPage) {
            document.documentElement?.classList.remove("ag-slideout-resizing");
          }
        });
      }
      this._startPageThemeObserver();
      this._syncBrowserRelay();
      this._syncProfileToNode().catch(() => {});
      this._startRemoteSyncPoll();
      if (!opts?.silent) {
        this._notifySlideoutState(true);
        this._triggerAutoUpdateOnOpen();
      }
      this._scrollToBottom();
      if (!this.abortController) {
        this.storage
          .get(["agMessages", "agConversationId", "agConversations", "agCustomTitles", "agActiveChatId", "agComposerDraft"])
          .then((saved) => {
            if (typeof saved.agComposerDraft === "string") {
              this._lastSavedDraft = saved.agComposerDraft;
              if (
                this.els?.input &&
                this.els.input.value !== saved.agComposerDraft &&
                this.shadow?.activeElement !== this.els.input
              ) {
                this._setComposerDraftLocal(saved.agComposerDraft);
              }
            }
            if (saved.agCustomTitles && typeof saved.agCustomTitles === "object") {
              this.customTitles = { ...saved.agCustomTitles };
            }
            if (this.abortController) return;
            if (Array.isArray(saved.agConversations)) {
              this.conversations = saved.agConversations;
            }
            if (typeof saved.agActiveChatId === "string" || saved.agActiveChatId === null) {
              this.activeChatId = saved.agActiveChatId || null;
            }
            if (typeof saved.agConversationId === "string" || saved.agConversationId === null) {
              this.conversationId = saved.agConversationId || null;
            }
            this._updateHeaderTitle();
            this._renderChatList();
            if (Array.isArray(saved.agMessages)) {
              const prevJson = JSON.stringify(this.messages);
              const nextJson = JSON.stringify(saved.agMessages);
              if (prevJson !== nextJson) {
                this.messages = saved.agMessages;
                this._renderMessages();
                return;
              }
            }
            this._scrollToBottom();
          })
          .catch(() => {});
      }
      if (!opts?.silent) {
        setTimeout(() => {
          this._scrollToBottom();
          this.els.input.focus();
        }, 180);
      }
    }

    close(opts = {}) {
      if (!this.rootEl || this.fullPage) return;
      const instant = Boolean(opts?.instant);
      this.closeDrawer();
      this.closeSettings();
      this.closeVolumePopover();
      this.closeFilesBrowser();
      this._stopRemoteSyncPoll();
      this._stopPageThemeObserver();
      this.isOpen = false;
      if (instant) {
        this.rootEl.classList.add("ag-no-anim");
        document.documentElement?.classList.add("ag-slideout-resizing");
      }
      this.rootEl.classList.remove("ag-open");
      this._syncPagePush(false);
      if (instant) {
        void this.rootEl.offsetWidth;
        requestAnimationFrame(() => {
          this.rootEl?.classList.remove("ag-no-anim");
        });
      }
      if (!opts?.silent) this._notifySlideoutState(false);
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    async sendSelectionQuery(selectedText) {
      const cleaned = String(selectedText || "").trim();
      if (!cleaned) return;
      this.open();
      const formatted = `Selected text query: ${cleaned}`;
      this._oneShotSelectionContext = {
        title: document.title || "",
        url: location.href || "",
        selection: cleaned.slice(0, 4000),
      };
      this.els.input.value = formatted;
      this._syncComposerHeight();
      this._persistComposerDraft(true);
      if (!this.abortController) {
        await this.send();
      } else {
        this.els.input.focus();
      }
    }

    promptNewConversation() {
      if (!this.rootEl) {
        this.newConversation();
        return;
      }
      const existing = this.rootEl.querySelector(".ag-new-chat-modal");
      if (existing) existing.remove();
      const gate = document.createElement("div");
      gate.className = "ag-auth-gate ag-new-chat-modal";
      gate.innerHTML =
        `<div class="ag-auth-gate-card">` +
        `<div class="ag-auth-gate-brand">` +
        `<div class="ag-auth-gate-logo" aria-hidden="true">` +
        `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 17 12 5 19 17"></polyline><circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none"></circle></svg>` +
        `</div>` +
        `<div>` +
        `<div class="ag-auth-gate-title">New Conversation</div>` +
        `<div class="ag-auth-gate-sub">Name this chat, or leave blank to auto-title.</div>` +
        `</div>` +
        `</div>` +
        `<input type="text" class="ag-input ag-new-chat-input" placeholder="Conversation name…" maxlength="80" />` +
        `<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px">` +
        `<button type="button" class="ag-btn ag-btn-ghost ag-new-chat-cancel">Cancel</button>` +
        `<button type="button" class="ag-btn ag-btn-primary ag-new-chat-create">Create</button>` +
        `</div>` +
        `</div>`;
      const input = gate.querySelector(".ag-new-chat-input");
      const close = () => gate.remove();
      const submit = () => {
        const name = (input?.value || "").replace(/\s+/g, " ").trim().slice(0, 80);
        close();
        this.newConversation(name);
      };
      gate.addEventListener("click", (e) => {
        if (e.target === gate) close();
      });
      gate.querySelector(".ag-new-chat-cancel")?.addEventListener("click", close);
      gate.querySelector(".ag-new-chat-create")?.addEventListener("click", submit);
      input?.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      });
      this.rootEl.appendChild(gate);
      setTimeout(() => input?.focus(), 20);
    }

    async newConversation(customTitle = "") {
      if (this._typingClearTimer) {
        clearTimeout(this._typingClearTimer);
        this._typingClearTimer = null;
      }
      this._reportLocalTyping(false);
      this._updateTypingIndicator([]);
      this._abortActiveStream();
      if (this.messages.length) {
        this._saveCurrentChatToHistory();
      }
      const cleanTitle = String(customTitle || "").replace(/\s+/g, " ").trim().slice(0, 80);
      this.activeChatId = cleanTitle ? makeChatId() : null;
      this.messages = [];
      this.conversationId = null;
      if (cleanTitle && this.activeChatId) {
        this.customTitles[this.activeChatId] = cleanTitle;
      }
      const base = this._nodeBaseUrl();
      if (base && cleanTitle) {
        try {
          const headers = { "Content-Type": "application/json" };
          if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
          const res = await this._proxyFetch(`${base}/conversations/create`, {
            method: "POST",
            headers,
            body: JSON.stringify({ title: cleanTitle }),
          });
          if (res?.ok && res.text) {
            const data = JSON.parse(res.text);
            const cid = data?.conversation?.id || data?.conversation?.conversationId;
            if (cid) {
              this.conversationId = cid;
              this.customTitles[cid] = cleanTitle;
            }
          }
        } catch {}
      } else if (this.config.adapter === "http" && this.adapters?.resetBridgeSession && this.config.endpointUrl) {
        this.adapters.resetBridgeSession(this.config.endpointUrl, this.config.apiKey).catch(() => {});
      }
      if (cleanTitle && this.activeChatId) {
        this.conversations = [
          {
            id: this.activeChatId,
            title: cleanTitle,
            messages: [],
            conversationId: this.conversationId || null,
            updatedAt: Date.now(),
          },
          ...this.conversations.filter((c) => c.id !== this.activeChatId),
        ].slice(0, 50);
      }
      await this._persistChatState();
      this.closeDrawer();
      this._renderMessages();
      if (base) {
        this._syncNodeConversations().catch(() => {});
      } else {
        this._renderChatList();
      }
      this.els.input.focus();
    }

    async clearChat() {
      return this.newConversation();
    }

    async selectChat(chatId) {
      if (!chatId) return;
      if (chatId === this.activeChatId) {
        this.closeDrawer();
        return;
      }
      const target = this.conversations.find((c) => c.id === chatId);
      if (!target) return;

      if (this._typingClearTimer) {
        clearTimeout(this._typingClearTimer);
        this._typingClearTimer = null;
      }
      this._reportLocalTyping(false);
      this._updateTypingIndicator([]);
      this._abortActiveStream();
      if (this.messages.length) {
        this._saveCurrentChatToHistory();
      }

      this.activeChatId = target.id;
      this.messages = Array.isArray(target.messages) ? target.messages.map((m) => ({ ...m })) : [];
      this.conversationId = target.conversationId || null;
      await this._persistChatState();
      this.closeDrawer();
      this._renderMessages();
      this._renderChatList();

      // If connected to a bridge that doesn't natively resume by conversationId (e.g. Android Node),
      // reset the backend session so the next turn restores this chat's history cleanly without cross-talk.
      if (this.config.adapter === "http" && this.adapters?.resetBridgeSession && this.config.endpointUrl) {
        const healthUrl = this.config.endpointUrl.replace(/\/chat\/?$/, "/health");
        if (healthUrl !== this.config.endpointUrl) {
          this._proxyFetch(healthUrl, {
            method: "GET",
            headers: this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {},
          })
            .then((r) => (r?.ok && r.text ? JSON.parse(r.text) : null))
            .then((h) => {
              if (h && !h.supportsHistoryResume && h.conversationId !== this.conversationId) {
                this.adapters.resetBridgeSession(this.config.endpointUrl, this.config.apiKey).catch(() => {});
              }
            })
            .catch(() => {});
        }
      }
    }

    async deleteChat(chatId) {
      if (!chatId) return;
      this.conversations = this.conversations.filter((c) => c.id !== chatId);
      if (this.activeChatId === chatId) {
        if (this._typingClearTimer) {
          clearTimeout(this._typingClearTimer);
          this._typingClearTimer = null;
        }
        this._reportLocalTyping(false);
        this._updateTypingIndicator([]);
        this._abortActiveStream();
        this.activeChatId = null;
        this.messages = [];
        this.conversationId = null;
        if (this.config.adapter === "http" && this.adapters?.resetBridgeSession && this.config.endpointUrl) {
          this.adapters.resetBridgeSession(this.config.endpointUrl, this.config.apiKey).catch(() => {});
        }
        this._renderMessages();
      }
      await this._persistChatState();
      this._renderChatList();
    }

    _collectPageContext() {
      const oneShot = this._oneShotSelectionContext;
      this._oneShotSelectionContext = null;

      if (!this.includeContext && !oneShot) return null;

      const selection =
        oneShot?.selection ||
        (window.getSelection ? String(window.getSelection()).trim() : "");
      const out = {
        title: oneShot?.title || document.title || "",
        url: oneShot?.url || location.href || "",
        selection: selection.slice(0, 4000),
      };

      if (this.includeContext && document.body) {
        try {
          const clone = document.body.cloneNode(true);
          clone
            .querySelectorAll("#atmosphere-slideout-host, script, style, noscript")
            .forEach((n) => n.remove());
          const snippet = (clone.innerText || clone.textContent || "")
            .replace(/\s+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
            .slice(0, 3000);
          if (snippet) out.pageTextSnippet = snippet;
        } catch {
          // ignore
        }
      }

      return out;
    }

    _readFileAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
        reader.readAsDataURL(file);
      });
    }

    _makeImageThumb(dataUrl) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            const maxDim = 160;
            const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/jpeg", 0.75));
          } catch {
            resolve("");
          }
        };
        img.onerror = () => resolve("");
        img.src = dataUrl;
      });
    }

    async _addChatFiles(files) {
      const hasHttpBridge = Boolean(this._nodeBaseUrl() && this.config.adapter === "http");
      const maxBytes = hasHttpBridge ? 250 * 1024 * 1024 : 30 * 1024 * 1024;
      const inlineThreshold = 8 * 1024 * 1024;
      for (const file of files) {
        if (!file) continue;
        if (file.size > maxBytes) {
          this.messages.push({
            role: "assistant",
            content: `Skipped "${file.name}" — exceeds ${Math.round(maxBytes / (1024 * 1024))} MB attachment limit.`,
            isError: true,
          });
          this._renderMessages();
          continue;
        }
        try {
          const mimeType = file.type || "application/octet-stream";
          // Stream large files directly to workspace/uploads/ so huge audio/video clips avoid base64 JSON caps
          if (hasHttpBridge && file.size > inlineThreshold) {
            const safeName = (file.name || "attachment").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
            const relTarget = `uploads/${Date.now()}_${safeName}`;
            const uploadedPath = await this._uploadFileToWorkspace(file, relTarget);
            this.pendingAttachments.push({
              name: file.name || "attachment",
              mimeType,
              size: file.size || 0,
              workspacePath: uploadedPath,
              dataBase64: "",
              textContent: "",
              previewUrl: "",
            });
            continue;
          }
          const dataUrl = await this._readFileAsDataUrl(file);
          const comma = dataUrl.indexOf(",");
          const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
          const previewUrl = mimeType.startsWith("image/") ? await this._makeImageThumb(dataUrl) : "";
          let textContent = "";
          if (isTextLikeFile(mimeType, file.name) && file.size <= 40 * 1024) {
            try {
              textContent = await file.text();
            } catch {}
          }
          this.pendingAttachments.push({
            name: file.name || "attachment",
            mimeType,
            size: file.size || 0,
            workspacePath: "",
            dataBase64,
            textContent,
            previewUrl,
          });
        } catch (err) {
          this.messages.push({
            role: "assistant",
            content: `Failed to attach "${file.name}": ${err?.message || err}`,
            isError: true,
          });
          this._renderMessages();
        }
      }
      this._renderPendingAttachments();
      this.els.input.focus();
    }

    _renderPendingAttachments() {
      const row = this.els?.attachPillRow;
      if (!row) return;
      row.hidden = this.pendingAttachments.length === 0;
      if (!this.pendingAttachments.length) {
        row.innerHTML = "";
        return;
      }
      row.innerHTML = this.pendingAttachments
        .map((att, idx) => {
          const icon = att.previewUrl
            ? `<img class="ag-attach-thumb" src="${escapeHtml(att.previewUrl)}" alt="${escapeHtml(att.name)}" />`
            : `<span class="ag-attach-badge">${escapeHtml(attachKindLabel(att.mimeType, att.name))}</span>`;
          return (
            `<span class="ag-attach-chip">` +
            icon +
            `<span class="ag-attach-meta"><span class="ag-attach-name">${escapeHtml(att.name)}</span>` +
            `<span class="ag-attach-size">${escapeHtml(formatFileSize(att.size))}</span></span>` +
            `<button type="button" class="ag-attach-rm" data-attach-idx="${idx}" aria-label="Remove attachment">&times;</button>` +
            `</span>`
          );
        })
        .join("");
    }

    _getCustomTitle(cid, localId = null) {
      if (!this.customTitles) return "";
      if (cid && this.customTitles[cid]) return this.customTitles[cid];
      if (localId && this.customTitles[localId]) return this.customTitles[localId];
      if (cid || localId) {
        const match = this.conversations.find(
          (c) =>
            (cid && (c.conversationId === cid || c.id === cid)) ||
            (localId && (c.id === localId || c.conversationId === localId))
        );
        if (match) {
          if (match.conversationId && this.customTitles[match.conversationId]) {
            return this.customTitles[match.conversationId];
          }
          if (match.id && this.customTitles[match.id]) {
            return this.customTitles[match.id];
          }
        }
      }
      return "";
    }

    _getDisplayTitle(key, fallback = "Conversation", altKey = null) {
      const custom = this._getCustomTitle(key, altKey);
      if (custom) return custom;
      return fallback;
    }

    async renameConversation(key, newTitle, isNode = false) {
      if (!key) return;
      const cleaned = String(newTitle || "").replace(/\s+/g, " ").trim().slice(0, 80);
      const linkedKeys = new Set([key]);
      if (key === this.conversationId || key === this.activeChatId) {
        if (this.conversationId) linkedKeys.add(this.conversationId);
        if (this.activeChatId) linkedKeys.add(this.activeChatId);
      }
      const localMatch = this.conversations.find(
        (c) => c.id === key || c.conversationId === key
      );
      if (localMatch) {
        if (localMatch.id) linkedKeys.add(localMatch.id);
        if (localMatch.conversationId) linkedKeys.add(localMatch.conversationId);
        if (cleaned) {
          localMatch.title = cleaned;
        } else if (Array.isArray(localMatch.messages) && localMatch.messages.length) {
          localMatch.title = deriveChatTitle(localMatch.messages);
        }
      }
      if (Array.isArray(this.nodeConversations)) {
        for (const nc of this.nodeConversations) {
          const ncid = nc.conversationId || nc.id;
          if (ncid && linkedKeys.has(ncid) && cleaned) {
            nc.title = cleaned;
          }
        }
      }
      for (const k of linkedKeys) {
        if (!cleaned) {
          delete this.customTitles[k];
        } else {
          this.customTitles[k] = cleaned;
        }
      }
      await this.storage.set({
        agCustomTitles: this.customTitles,
        agConversations: this.conversations,
        agActiveChatId: this.activeChatId,
      });
      const base = this._nodeBaseUrl();
      if (base && cleaned) {
        const headers = { "Content-Type": "application/json" };
        if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
        for (const k of linkedKeys) {
          if (String(k).startsWith("chat_")) continue;
          this._proxyFetch(`${base}/conversations/rename`, {
            method: "POST",
            headers,
            body: JSON.stringify({ conversationId: k, title: cleaned }),
          }).catch(() => {});
        }
      }
      this._updateHeaderTitle();
      this._renderChatList();
    }

    _startInlineHeaderRename() {
      if (!this.conversationId && !this.activeChatId) {
        this.activeChatId = makeChatId();
      }
      const key = this.conversationId || this.activeChatId;
      if (!key) return;
      const titleEl = this.els.convTitle;
      if (!titleEl || titleEl.querySelector("input")) return;
      const existingCustom = this._getCustomTitle(this.conversationId, this.activeChatId);
      const current = existingCustom || (titleEl.textContent || "");
      const input = document.createElement("input");
      input.type = "text";
      input.className = "ag-rename-input ag-title-rename-input";
      input.value = current === "New Conversation" ? "" : current;
      input.placeholder = "Conversation name…";
      titleEl.textContent = "";
      titleEl.appendChild(input);
      input.focus();
      input.select();

      let done = false;
      const finish = (save) => {
        if (done) return;
        done = true;
        if (save) {
          const activeKey = this.conversationId || this.activeChatId || key;
          this.renameConversation(activeKey, input.value, Boolean(this.conversationId)).catch(() => {});
        } else {
          this._updateHeaderTitle();
        }
      };
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
    }

    _startInlineListRename(itemEl, key, isNode) {
      if (!itemEl || !key) return;
      const titleEl = itemEl.querySelector(".ag-chat-item-title");
      if (!titleEl || titleEl.querySelector("input")) return;
      const current = this._getCustomTitle(key) || titleEl.textContent || "";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "ag-rename-input";
      input.value = current;
      input.placeholder = "Conversation name…";
      titleEl.textContent = "";
      titleEl.appendChild(input);
      input.focus();
      input.select();

      let done = false;
      const finish = (save) => {
        if (done) return;
        done = true;
        if (save) {
          this.renameConversation(key, input.value, isNode).catch(() => {});
        } else {
          this._renderChatList();
        }
      };
      input.addEventListener("click", (e) => e.stopPropagation());
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
    }

    _updateHeaderTitle() {
      const custom = this._getCustomTitle(this.conversationId, this.activeChatId);
      if (custom) {
        this.els.convTitle.textContent = custom.length > 36 ? `${custom.slice(0, 36)}…` : custom;
        return;
      }
      const firstUser = this.messages.find((m) => m.role === "user");
      const raw = firstUser?.content || firstUser?.attachments?.[0]?.name || "";
      if (raw) {
        const clean = raw.replace(/\s+/g, " ").trim();
        this.els.convTitle.textContent = clean.length > 36 ? `${clean.slice(0, 36)}…` : clean;
      } else {
        this.els.convTitle.textContent = "New Conversation";
      }
    }

    _renderMessages() {
      this._updateHeaderTitle();
      const box = this.els.messages;
      if (!this.messages.length) {
        box.innerHTML = `
          <div class="ag-empty">
            <div class="ag-empty-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="5 17 12 5 19 17"></polyline>
                <circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none"></circle>
              </svg>
            </div>
            <h2>What are we working on?</h2>
            <p>Attach images, audio, or files with <b>+</b>, use browser tools on this tab, or connect your Android Node.</p>
            <div class="ag-suggestions">
              <button type="button" class="ag-suggestion" data-prompt="Read this page and summarize the key points.">Summarize this page</button>
              <button type="button" class="ag-suggestion" data-prompt="Inspect the interactive elements on this page.">Inspect page</button>
              <button type="button" class="ag-suggestion" data-prompt="List the files in my local workspace.">List workspace</button>
            </div>
          </div>`;
        return;
      }

      this._messageEdits = new Map();
      if (!this._revealedMsgKeys) this._revealedMsgKeys = new Set();
      const prevCount = Number(box.dataset.msgCount || "0");
      const curKey = this.activeChatId || this.conversationId || "new";
      const isSameChat = (box.dataset.chatKey || "") === curKey;
      box.dataset.chatKey = curKey;
      box.dataset.msgCount = String(this.messages.length);

      box.innerHTML = "";
      const nodeUserById = new Map(
        (Array.isArray(this.nodeUsers) ? this.nodeUsers : [])
          .filter((u) => u && u.id)
          .map((u) => [u.id, u])
      );
      let newlyCompletedRow = null;
      for (let idx = 0; idx < this.messages.length; idx++) {
        const msg = this.messages[idx];
        const isNewMsg = isSameChat && idx >= prevCount;
        const myId = this.userProfile?.id || "";
        const isPeer =
          msg.role === "user" &&
          Boolean(msg.senderId) &&
          Boolean(myId) &&
          msg.senderId !== myId;
        const rosterPeer = isPeer && msg.senderId ? nodeUserById.get(msg.senderId) : null;
        const senderColor =
          msg.role === "user"
            ? colorForUserId(
                msg.senderId || myId,
                !isPeer
                  ? (this.userProfile?.color || msg.senderColor || "")
                  : (msg.senderColor || rosterPeer?.color || "")
              )
            : "";
        const senderLabel =
          msg.role === "user"
            ? msg.senderName ||
              (!isPeer
                ? (this._getTaggedUsername() || `Client#${this.userProfile?.tag || tagForUserId(myId)}`)
                : (rosterPeer?.name || `Client#${tagForUserId(msg.senderId || "peer")}`))
            : "";
        const senderAvatar =
          msg.role === "user"
            ? (!isPeer
                ? (this.userProfile?.avatar || msg.senderAvatar || "")
                : (msg.senderAvatar || rosterPeer?.avatar || ""))
            : "";

        const row = document.createElement("div");
        row.className = `ag-msg ag-msg-${msg.role}${isPeer ? " ag-msg-peer" : ""}${msg.isError ? " ag-msg-error" : ""}${isNewMsg ? " ag-msg-enter" : ""}`;
        if (isPeer && senderColor) {
          row.style.setProperty("--peer-color", senderColor);
        }
        if (msg.role === "user") {
          const senderEl = document.createElement("div");
          senderEl.className = "ag-msg-sender";
          const displayLabel = senderLabel || (isPeer ? "Client" : `Client#${this.userProfile?.tag || tagForUserId(myId)}`);
          const avatarHtml = this._renderAvatarRingHtml(displayLabel, senderColor, senderAvatar, "ag-avatar-sm");
          const nameHtml = `<span style="color:${escapeHtml(senderColor)}">${escapeHtml(displayLabel)}</span>`;
          senderEl.innerHTML = isPeer ? `${avatarHtml}${nameHtml}` : `${nameHtml}${avatarHtml}`;
          row.appendChild(senderEl);
        }
        const bubble = document.createElement("div");
        bubble.className = "ag-bubble";

        if (msg.role === "user") {
          let attHtml = "";
          if (Array.isArray(msg.attachments) && msg.attachments.length) {
            attHtml =
              `<div class="ag-msg-attachments">` +
              msg.attachments
                .map((att) => {
                  const icon = att.previewUrl
                    ? `<img class="ag-attach-thumb" src="${escapeHtml(att.previewUrl)}" alt="${escapeHtml(att.name)}" />`
                    : `<span class="ag-attach-badge">${escapeHtml(attachKindLabel(att.mimeType, att.name))}</span>`;
                  return (
                    `<span class="ag-msg-attach-chip">` +
                    icon +
                    `<span class="ag-attach-meta"><span class="ag-attach-name">${escapeHtml(att.name)}</span>` +
                    `<span class="ag-attach-size">${escapeHtml(formatFileSize(att.size))}</span></span>` +
                    `</span>`
                  );
                })
                .join("") +
              `</div>`;
          }
          const textHtml = msg.content ? `<div>${replaceEmojiShortcodes(escapeHtml(msg.content))}</div>` : "";
          bubble.innerHTML = attHtml + textHtml;
        } else {
          const workHtml = this._renderWorkBlock(msg, idx);
          const isPending = msg.content === "…" || !msg.content;
          const isWorking = Boolean(msg.status);
          const msgKey = `${curKey}:${idx}:${msg.createdAt || 0}`;
          let revealCls = "";
          if (!isSameChat && !isPending) {
            this._revealedMsgKeys.add(msgKey);
          } else if (isSameChat && !isPending && !this._revealedMsgKeys.has(msgKey)) {
            this._revealedMsgKeys.add(msgKey);
            if (idx === this.messages.length - 1) {
              revealCls = " ag-reveal-top-down";
              if (!isWorking) newlyCompletedRow = row;
            }
          }
          const bodyHtml = isPending
            ? ""
            : `<div class="ag-msg-body${revealCls}">${renderMarkdown(msg.content, {
                nodeBase: this._nodeBaseUrl(),
                nodeToken: this.config.apiKey || "",
              })}</div>`;
          const edits = collectEditedFiles(msg.tools);
          let editsHtml = "";
          if (edits.length) {
            this._messageEdits.set(String(idx), edits);
            const totalAdd = edits.reduce((s, e) => s + (e.added || 0), 0);
            const totalDel = edits.reduce((s, e) => s + (e.removed || 0), 0);
            const rowsHtml = edits
              .map((e, eIdx) => {
                const base = e.filePath.split(/[\\/]/).pop() || e.filePath;
                const meta = fileTypeMeta(base);
                return (
                  `<button class="ag-edit-row" type="button" data-review-msg="${idx}" data-review-idx="${eIdx}">` +
                  `<span class="ag-edit-row-name">` +
                  `<span class="ag-ft-glyph" style="--ft-color:${meta.color}">${escapeHtml(meta.glyph)}</span>` +
                  `<span class="ag-edit-row-path" style="color:${meta.color}">${escapeHtml(base)}</span>` +
                  `</span>` +
                  `<span class="ag-diff-stat"><span class="ag-diff-add">+${e.added}</span><span class="ag-diff-del">-${e.removed}</span>${renderDiffBar(e.added, e.removed)}</span>` +
                  `</button>`
                );
              })
              .join("");
            editsHtml =
              `<div class="ag-edits-card${revealCls}">` +
              `<div class="ag-edits-head">` +
              `<span class="ag-edits-head-left">` +
              `<span>Edited ${edits.length} ${edits.length === 1 ? "file" : "files"}</span>` +
              `<span class="ag-diff-stat"><span class="ag-diff-add">+${totalAdd}</span><span class="ag-diff-del">-${totalDel}</span>${renderDiffBar(totalAdd, totalDel)}</span>` +
              `</span>` +
              `<button class="ag-review-btn" type="button" data-review-msg="${idx}" data-review-idx="0">Review</button>` +
              `</div><div class="ag-edits-list">${rowsHtml}</div></div>`;
          }
          bubble.innerHTML = bodyHtml + workHtml + editsHtml;
        }
        row.appendChild(bubble);

        const showCopy =
          msg.role === "assistant" && msg.content && msg.content !== "…" && !msg.status && !msg.isError;
        const msgTs = msg.completedAt || msg.createdAt || 0;
        if (msgTs || showCopy) {
          const meta = document.createElement("div");
          meta.className = "ag-msg-meta";
          let metaHtml = "";
          if (msgTs) {
            metaHtml += `<span class="ag-msg-time" data-msg-ts="${msgTs}" title="${escapeHtml(
              formatAbsoluteTime(msgTs)
            )}">${escapeHtml(formatMessageAge(msgTs))}</span>`;
          }
          if (showCopy) {
            metaHtml += `<span class="ag-msg-actions"><button type="button" class="ag-msg-action-btn ag-msg-copy-btn" data-msg-index="${idx}">Copy</button></span>`;
          }
          meta.innerHTML = metaHtml;
          row.appendChild(meta);
        }
        box.appendChild(row);
      }
      this._hydrateInlineImages();
      if (newlyCompletedRow && newlyCompletedRow.offsetHeight > box.clientHeight * 0.75) {
        newlyCompletedRow.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        this._scrollToBottom();
      }
    }

    _startLiveClock() {
      if (this._liveClockTimer) return;
      this._clockTickCount = 0;
      this._liveClockTimer = setInterval(() => this._tickLiveTimers(), 1000);
    }

    _tickLiveTimers() {
      const container = this.els?.messages;
      if (!container) return;
      this._clockTickCount = (this._clockTickCount || 0) + 1;
      const now = Date.now();
      const workEls = container.querySelectorAll("[data-work-start]");
      for (const el of workEls) {
        const start = Number(el.dataset.workStart);
        if (start > 0) {
          el.textContent = formatElapsed(now - start);
        }
      }
      if (this._clockTickCount % 15 === 0) {
        const tsEls = container.querySelectorAll("[data-msg-ts]");
        for (const el of tsEls) {
          const ts = Number(el.dataset.msgTs);
          if (ts > 0) {
            el.textContent = formatMessageAge(ts);
          }
        }
      }
    }

    _renderPlanCard(steps) {
      if (!Array.isArray(steps) || !steps.length) return "";
      const rows = steps
        .map((st) => {
          const rawStatus = String(st?.status || "pending").trim().toLowerCase();
          const status =
            rawStatus === "running" || rawStatus === "active" || rawStatus === "in_progress"
              ? "in_progress"
              : rawStatus === "completed" || rawStatus === "skipped" || rawStatus === "done"
              ? "done"
              : rawStatus === "error" || rawStatus === "failed"
              ? "failed"
              : "pending";
          const title = String(st?.title || st?.label || "").trim();
          if (!title) return "";
          let iconHtml;
          if (status === "in_progress") {
            iconHtml = `<svg class="ag-plan-dots" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="5" cy="5" r="1.6"></circle><circle cx="11" cy="5" r="1.6"></circle><circle cx="5" cy="11" r="1.6"></circle><circle cx="11" cy="11" r="1.6"></circle></svg>`;
          } else if (status === "done") {
            iconHtml = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6" opacity="0.55"></circle><polyline points="5.3 8.2 7.2 10.1 10.9 6.2"></polyline></svg>`;
          } else if (status === "failed") {
            iconHtml = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6" opacity="0.65"></circle><line x1="5.8" y1="5.8" x2="10.2" y2="10.2"></line><line x1="10.2" y1="5.8" x2="5.8" y2="10.2"></line></svg>`;
          } else {
            iconHtml = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><circle cx="8" cy="8" r="6"></circle></svg>`;
          }
          const cls = status === "done" ? " ag-done" : status === "failed" ? " ag-failed" : "";
          return `<div class="ag-plan-row${cls}"><span class="ag-plan-icon">${iconHtml}</span><span class="ag-plan-title">${escapeHtml(title)}</span></div>`;
        })
        .join("");
      return rows ? `<div class="ag-plan-card">${rows}</div>` : "";
    }

    _renderWorkBlock(msg, msgIdx) {
      const tools = Array.isArray(msg.tools) ? msg.tools : [];
      const phases = Array.isArray(msg.phases) ? msg.phases : [];
      const steps = Array.isArray(msg.steps) ? msg.steps : [];
      const hasTools = tools.length > 0;
      const hasPhases = phases.length > 0;
      const hasSteps = steps.length > 0;
      const summary = hasTools || hasPhases ? summarizeWorkGroup(tools, phases) : null;
      const isWorking = Boolean(msg.status) || Boolean(summary?.isRunning);
      const durMs =
        typeof msg.durationMs === "number"
          ? msg.durationMs
          : msg.startedAt
          ? Math.max(0, Date.now() - msg.startedAt)
          : 0;

      if (!isWorking && !hasTools && !hasPhases) {
        if (msg.userCancelled && !msg.isError) {
          return `<div class="ag-work-status-only"><span class="ag-work-text">Paused by user</span></div>`;
        }
        if (durMs >= 1000 && !msg.isError && msg.content && msg.content !== "…") {
          return `<div class="ag-work-status-only"><span class="ag-work-text">Thought for ${escapeHtml(
            formatElapsed(durMs)
          )}</span></div>`;
        }
        return "";
      }

      const headingText = isWorking
        ? summary?.isRunning
          ? summary.title
          : msg.status || "Working…"
        : hasTools || hasPhases
        ? summary.title
        : durMs >= 1000
        ? `Thought for ${formatElapsed(durMs)}`
        : "Completed";

      const showTopDur = isWorking || hasTools || hasPhases || hasSteps;
      const durSpan = isWorking && msg.startedAt
        ? `<span class="ag-work-dur" data-work-start="${msg.startedAt}">${escapeHtml(
            formatElapsed(Date.now() - msg.startedAt)
          )}</span>`
        : showTopDur && !isWorking && durMs >= 500
        ? `<span class="ag-work-dur">${escapeHtml(formatElapsed(durMs))}</span>`
        : "";

      const shimmerStyle = ` style="animation-delay:${-((Date.now() % 1800) / 1000).toFixed(3)}s"`;

      if (!hasTools && !hasPhases && !hasSteps) {
        return `<div class="ag-work-status-only" aria-live="polite"><span class="ag-work-shimmer"${shimmerStyle}>${escapeHtml(
          headingText
        )}</span>${durSpan}</div>`;
      }

      const phasesHtml = phases
        .map((p) => {
          const pRun = p.status === "running";
          const pErr = p.status === "error";
          const mark = pRun ? "•" : pErr ? "✕" : "✓";
          const labelCls = pRun ? "ag-work-label ag-work-shimmer" : "ag-work-label";
          const stepStyle = pRun ? shimmerStyle : "";
          const pDur =
            pRun && p.startedAt
              ? `<span class="ag-work-step-dur" data-work-start="${p.startedAt}">${escapeHtml(
                  formatElapsed(Date.now() - p.startedAt)
                )}</span>`
              : typeof p.durationMs === "number"
              ? `<span class="ag-work-step-dur">${escapeHtml(formatStepElapsed(p.durationMs))}</span>`
              : "";
          return (
            `<div class="ag-work-step"><div class="ag-work-step-plain">` +
            `<span class="ag-work-mark${pErr ? " ag-err" : ""}">${mark}</span>` +
            `<span class="${labelCls}"${stepStyle}>${escapeHtml(p.label || "Working…")}</span>` +
            pDur +
            `</div></div>`
          );
        })
        .join("");

      const toolsHtml = tools
        .map((t) => {
          const label = formatPlaintextStep(t);
          const isRunning = t.status === "running";
          const isErr = t.status === "error" || t.status === "denied";
          const mark = isRunning ? "•" : isErr ? "✕" : "✓";
          const labelCls = isRunning ? "ag-work-label ag-work-shimmer" : "ag-work-label";
          const stepStyle = isRunning ? shimmerStyle : "";
          const ed = normalizeToolEdit(t);
          const fp = t.filePath || pickArgKey(t.args, ["AbsolutePath", "Path", "TargetFile", "path", "file_path", "filePath"]);
          const labelContent = fp && looksLikeFile(fp)
            ? `${escapeHtml(label.split(" ")[0])} ${renderFilePill(fp)}`
            : escapeHtml(label);
          const diffSpan = ed
            ? `<span class="ag-diff-stat"><span class="ag-diff-add">+${ed.added}</span><span class="ag-diff-del">-${ed.removed}</span></span>`
            : "";
          const stepDur = isRunning && t.startedAt
            ? `<span class="ag-work-step-dur" data-work-start="${t.startedAt}">${escapeHtml(
                formatElapsed(Date.now() - t.startedAt)
              )}</span>`
            : typeof t.durationMs === "number"
            ? `<span class="ag-work-step-dur">${escapeHtml(formatStepElapsed(t.durationMs))}</span>`
            : "";
          const hasArgs = t.args && Object.keys(t.args).length > 0;
          const outVal = t.result !== undefined ? t.result : t.output;
          const hasOut = Boolean(outVal);
          if (!hasArgs && !hasOut) {
            return (
              `<div class="ag-work-step"><div class="ag-work-step-plain">` +
              `<span class="ag-work-mark${isErr ? " ag-err" : ""}">${mark}</span>` +
              `<span class="${labelCls}"${stepStyle}>${labelContent}</span>` +
              diffSpan +
              stepDur +
              `</div></div>`
            );
          }
          const parts = [];
          if (hasArgs) parts.push(JSON.stringify(t.args, null, 2));
          if (hasOut) parts.push(typeof outVal === "string" ? outVal : JSON.stringify(outVal, null, 2));
          return (
            `<details class="ag-work-step"><summary>` +
            `<span class="ag-work-mark${isErr ? " ag-err" : ""}">${mark}</span>` +
            `<span class="${labelCls}"${stepStyle}>${labelContent}</span>` +
            diffSpan +
            stepDur +
            `</summary><div class="ag-work-detail">${escapeHtml(parts.join("\n\n"))}</div></details>`
          );
        })
        .join("");

      const planHtml = hasSteps ? this._renderPlanCard(steps) : "";
      const stepsHtml = planHtml + phasesHtml + toolsHtml;
      const openAttr = msg._workOpen === true ? " open" : "";
      const textCls = isWorking ? "ag-work-text ag-work-shimmer" : "ag-work-text";
      const headStyle = isWorking ? shimmerStyle : "";
      const doneCls = isWorking ? "" : " ag-work-done";
      return (
        `<details class="ag-work${doneCls}" data-work-idx="${msgIdx}"${openAttr}>` +
        `<summary><span class="${textCls}"${headStyle}>${escapeHtml(headingText)}</span>${durSpan}` +
        `<svg class="ag-work-chev" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>` +
        `</summary><div class="ag-work-steps">${stepsHtml}</div></details>`
      );
    }

    _ensureReviewOverlay() {
      if (this._reviewOverlay) return this._reviewOverlay;
      const overlay = document.createElement("div");
      overlay.className = "ag-review-overlay";
      overlay.hidden = true;
      overlay.innerHTML =
        `<div class="ag-review-head">` +
        `<span>Review Changes</span>` +
        `<div style="display:flex;gap:6px">` +
        `<button type="button" class="ag-review-btn" data-rev-mode>Full File</button>` +
        `<button type="button" class="ag-review-btn" data-rev-close>Done</button>` +
        `</div></div>` +
        `<div class="ag-review-tabs" data-rev-tabs></div>` +
        `<div class="ag-review-bar"><span data-rev-path></span><span class="ag-diff-stat" data-rev-stat></span></div>` +
        `<div class="ag-review-body" data-rev-body></div>`;
      this.rootEl.querySelector(".ag-panel")?.appendChild(overlay);
      overlay.querySelector("[data-rev-close]").addEventListener("click", () => {
        overlay.hidden = true;
      });
      overlay.querySelector("[data-rev-mode]").addEventListener("click", () => {
        if (!this._reviewState) return;
        this._reviewState.mode = this._reviewState.mode === "diff" ? "full" : "diff";
        this._renderReviewOverlay();
      });
      overlay.querySelector("[data-rev-tabs]").addEventListener("click", (e) => {
        const tab = e.target.closest("[data-rtab]");
        if (!tab || !this._reviewState) return;
        this._reviewState.idx = Number(tab.dataset.rtab) || 0;
        this._renderReviewOverlay();
      });
      this._reviewOverlay = overlay;
      return overlay;
    }

    async _renderReviewOverlay() {
      const overlay = this._ensureReviewOverlay();
      const st = this._reviewState;
      const cur = st?.edits?.[st.idx];
      if (!cur) return;
      overlay.querySelector("[data-rev-path]").textContent = cur.relPath || cur.filePath;
      overlay.querySelector("[data-rev-stat]").innerHTML =
        cur.added || cur.removed
          ? `<span class="ag-diff-add">+${cur.added || 0}</span><span class="ag-diff-del">-${cur.removed || 0}</span>`
          : "";
      overlay.querySelector("[data-rev-mode]").textContent = st.mode === "diff" ? "Full File" : "Diff";
      overlay.querySelector("[data-rev-tabs]").innerHTML = st.edits
        .map((e, i) => {
          const base = (e.filePath || e.relPath || "file").split(/[\\/]/).pop();
          const meta = fileTypeMeta(base);
          return (
            `<button type="button" class="ag-review-tab${i === st.idx ? " ag-active" : ""}" data-rtab="${i}">` +
            `<span class="ag-ft-glyph" style="--ft-color:${meta.color}">${escapeHtml(meta.glyph)}</span>` +
            `<span style="color:${meta.color}">${escapeHtml(base)}</span></button>`
          );
        })
        .join("");

      const body = overlay.querySelector("[data-rev-body]");
      if (st.mode === "diff" && cur.diff) {
        body.innerHTML = cur.diff
          .split("\n")
          .map((l) => {
            let cls = "ctx";
            if (l.startsWith("+ ") || l === "+") cls = "add";
            else if (l.startsWith("- ") || l === "-") cls = "del";
            else if (l.startsWith("@@")) cls = "hunk";
            return `<div class="ag-diff-line ${cls}">${escapeHtml(l)}</div>`;
          })
          .join("");
        return;
      }
      const baseUrl = this._nodeBaseUrl();
      if (!baseUrl) {
        body.innerHTML = `<div class="ag-diff-line ctx">(Connect to a world to inspect full file contents.)</div>`;
        return;
      }
      body.innerHTML = `<div class="ag-diff-line ctx">Loading ${escapeHtml(cur.relPath || cur.filePath)}…</div>`;
      try {
        const rel = (cur.relPath || cur.filePath || "").replace(/^\/+/, "");
        const headers = this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {};
        const res = await this._proxyFetch(`${baseUrl}/files/${encodeURIComponent(rel)}`, { method: "GET", headers });
        if (!res?.ok) throw new Error(res?.error || `HTTP ${res?.status}`);
        body.innerHTML = String(res.text || "")
          .split("\n")
          .map(
            (l, i) =>
              `<div class="ag-diff-line ctx"><span style="opacity:.45;display:inline-block;width:36px;user-select:none">${i + 1}</span>${escapeHtml(l)}</div>`
          )
          .join("");
      } catch (err) {
        body.innerHTML = `<div class="ag-diff-line del">Could not load file (${escapeHtml(err.message)}).</div>`;
      }
    }

    _openReviewOverlay(edits, idx = 0, mode = "diff") {
      if (!edits?.length) return;
      const overlay = this._ensureReviewOverlay();
      this._reviewState = { edits, idx: Math.max(0, Math.min(idx, edits.length - 1)), mode };
      overlay.hidden = false;
      this._renderReviewOverlay();
    }

    _setStreaming(active) {
      const btn = this.els.sendBtn;
      btn.classList.toggle("ag-stop", active);
      btn.title = active ? "Stop" : "Send (Enter)";
      btn.innerHTML = active
        ? `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>`
        : `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"></line><polyline points="5 12 12 5 19 12"></polyline></svg>`;
    }

    _syncComposerHeight() {
      const input = this.els?.input;
      if (!input) return;
      input.style.height = "auto";
      input.style.height = `${Math.min(160, input.scrollHeight)}px`;
    }

    _setComposerDraftLocal(text) {
      const input = this.els?.input;
      if (!input) return;
      input.value = String(text ?? "");
      this._syncComposerHeight();
    }

    _persistComposerDraft(immediate = false) {
      if (this._draftSaveTimer) {
        clearTimeout(this._draftSaveTimer);
        this._draftSaveTimer = null;
      }
      const saveNow = () => {
        const val = this.els?.input ? String(this.els.input.value || "") : "";
        if (val === this._lastSavedDraft) return;
        this._lastSavedDraft = val;
        this.storage.set({ agComposerDraft: val }).catch(() => {});
      };
      if (immediate) {
        saveNow();
      } else {
        this._draftSaveTimer = setTimeout(() => {
          this._draftSaveTimer = null;
          saveNow();
        }, 100);
      }
    }

    _updateSlashMenu(rawVal) {
      const menu = this.els?.slashMenu;
      if (!menu) return;
      const val = String(rawVal || "");
      const commands = [
        { usage: "/system-prompt <new prompt>", desc: "save new system prompt", insert: "/system-prompt " },
        { usage: "/system-prompt reset", desc: "restore default prompt", insert: "/system-prompt reset" },
        { usage: "/system <new prompt>", desc: "alias for /system-prompt", insert: "/system " },
        { usage: "/shrug [text]", desc: "append ¯\\_(ツ)_/¯", insert: "/shrug " },
        { usage: "/tableflip [text]", desc: "append (╯°□°）╯︵ ┻━┻", insert: "/tableflip " },
        { usage: "/unflip [text]", desc: "append ┬─┬ノ( º _ ºノ)", insert: "/unflip " },
        { usage: "/lenny [text]", desc: "append ( ͡° ͜ʖ ͡°)", insert: "/lenny " },
        { usage: "/disapprove [text]", desc: "append ಠ_ಠ", insert: "/disapprove " },
        { usage: "/coin", desc: "flip a coin", insert: "/coin" },
        { usage: "/roll [NdM]", desc: "roll dice (e.g. 2d20)", insert: "/roll " },
        { usage: "/8ball <question>", desc: "ask the magic 8-ball", insert: "/8ball " },
        { usage: "/time", desc: "show local date & time", insert: "/time" },
        { usage: "/export", desc: "copy chat as markdown", insert: "/export" },
        { usage: "/help", desc: "list slash commands", insert: "/help" },
        { usage: "/new", desc: "start new conversation", insert: "/new" },
        { usage: "/clear", desc: "clear current chat", insert: "/clear" },
      ];
      const show = val.startsWith("/") && !val.includes("\n") && !val.includes(" ");
      const matches = show
        ? commands.filter(
            (c) =>
              c.usage.toLowerCase().startsWith(val.toLowerCase()) ||
              c.insert.trim().toLowerCase().startsWith(val.toLowerCase())
          )
        : [];
      if (!matches.length) {
        this._slashMatches = [];
        this._slashActiveIdx = -1;
        menu.hidden = true;
        menu.classList.remove("ag-slash-open");
        menu.innerHTML = "";
        return;
      }
      this._slashMatches = matches;
      this._slashActiveIdx = 0;
      menu.innerHTML = matches
        .map(
          (c, i) =>
            `<button type="button" class="ag-slash-item${i === 0 ? " is-active" : ""}" data-slash-idx="${i}" data-insert="${escapeHtml(c.insert)}">` +
            `<span class="ag-slash-usage">${escapeHtml(c.usage)}</span>` +
            `<span class="ag-slash-desc">${escapeHtml(c.desc)}</span>` +
            `</button>`
        )
        .join("");
      menu.querySelectorAll(".ag-slash-item").forEach((btn) => {
        btn.addEventListener("mouseenter", () => {
          const idx = Number(btn.getAttribute("data-slash-idx"));
          if (Number.isFinite(idx)) this._setSlashSelection(idx);
        });
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-slash-idx"));
          if (Number.isFinite(idx)) this._slashActiveIdx = idx;
          this._commitSlashSelection();
        });
      });
      menu.hidden = false;
      requestAnimationFrame(() => menu.classList.add("ag-slash-open"));
    }

    _setSlashSelection(idx) {
      const menu = this.els?.slashMenu;
      if (!menu || !this._slashMatches?.length) return;
      const clamped = ((idx % this._slashMatches.length) + this._slashMatches.length) % this._slashMatches.length;
      this._slashActiveIdx = clamped;
      const items = menu.querySelectorAll(".ag-slash-item");
      items.forEach((el, i) => {
        el.classList.toggle("is-active", i === clamped);
        if (i === clamped) {
          try { el.scrollIntoView({ block: "nearest" }); } catch {}
        }
      });
    }

    _moveSlashSelection(delta) {
      if (!this._slashMatches?.length) return;
      const cur = typeof this._slashActiveIdx === "number" && this._slashActiveIdx >= 0 ? this._slashActiveIdx : 0;
      this._setSlashSelection(cur + delta);
    }

    _commitSlashSelection() {
      if (!this._slashMatches?.length) return;
      const idx = Math.max(0, Math.min(this._slashMatches.length - 1, this._slashActiveIdx >= 0 ? this._slashActiveIdx : 0));
      const item = this._slashMatches[idx];
      if (!item) return;
      const ins = item.insert || "";
      this.els.input.value = ins;
      this.els.input.focus();
      try {
        this.els.input.setSelectionRange(ins.length, ins.length);
      } catch {}
      this._syncComposerHeight();
      this._updateSlashMenu("");
    }

    async send() {
      let text = this.els.input.value.trim();
      const outboundAttachments = this.pendingAttachments.slice();
      if ((!text && !outboundAttachments.length) || this.abortController) return;
      global.AtmosphereTools?.resumePageInteraction?.();
      this._syncBrowserRelay();

      this.els.input.value = "";
      this.els.input.style.height = "auto";
      this._updateSlashMenu("");
      this._persistComposerDraft(true);
      this.pendingAttachments = [];
      this._renderPendingAttachments();

      if (/^\/(new|clear)$/i.test(text)) {
        await this.clearChat();
        return;
      }

      const kaomojis = {
        shrug: "¯\\_(ツ)_/¯",
        tableflip: "(╯°□°）╯︵ ┻━┻",
        unflip: "┬─┬ノ( º _ ºノ)",
        lenny: "( ͡° ͜ʖ ͡°)",
        disapprove: "ಠ_ಠ",
      };
      const kMatch = text.match(/^\/(shrug|tableflip|unflip|lenny|disapprove)(?:\s+([\s\S]+))?$/i);
      if (kMatch) {
        const kFace = kaomojis[kMatch[1].toLowerCase()];
        const kBody = (kMatch[2] || "").trim();
        text = kBody ? `${kBody} ${kFace}` : kFace;
      }

      const localCmd = text.match(/^\/(coin|roll|8ball|time|export|help)(?:\s+([\s\S]+))?$/i);
      if (localCmd) {
        const cmd = localCmd[1].toLowerCase();
        const arg = (localCmd[2] || "").trim();
        let replyText = "";
        if (cmd === "coin") {
          replyText = `Coin flip: **${Math.random() < 0.5 ? "Heads" : "Tails"}**`;
        } else if (cmd === "roll") {
          const m = (arg || "1d6").match(/^(\d{1,2})d(\d{1,4})$/i);
          if (!m) {
            replyText = "Usage: `/roll [NdM]` (e.g. `/roll 2d20`)";
          } else {
            const n = Math.max(1, Math.min(20, Number(m[1])));
            const sides = Math.max(2, Math.min(1000, Number(m[2])));
            const rolls = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * sides));
            const total = rolls.reduce((a, b) => a + b, 0);
            replyText = `Rolled **${n}d${sides}**: [${rolls.join(", ")}] = **${total}**`;
          }
        } else if (cmd === "8ball") {
          const answers = [
            "It is certain.", "Without a doubt.", "You may rely on it.",
            "Yes, definitely.", "Most likely.", "Outlook good.",
            "Ask again later.", "Cannot predict now.", "Concentrate and ask again.",
            "Don't count on it.", "My reply is no.", "Outlook not so good.",
          ];
          const pick = answers[Math.floor(Math.random() * answers.length)];
          replyText = arg ? `**Q:** ${arg}\n\n**8-Ball:** ${pick}` : `**8-Ball:** ${pick}`;
        } else if (cmd === "time") {
          replyText = `Local time: **${new Date().toLocaleString()}**`;
        } else if (cmd === "export") {
          const md = this.messages
            .map((m) => `### ${m.role === "user" ? "User" : "Assistant"}\n${m.content || ""}`)
            .join("\n\n");
          try {
            await navigator.clipboard.writeText(md || "(empty chat)");
            replyText = `Copied ${this.messages.length} message(s) to clipboard as Markdown.`;
          } catch {
            replyText = "Could not access clipboard in this context.";
          }
        } else if (cmd === "help") {
          replyText = [
            "**Available Slash Commands:**",
            "- `/system-prompt <prompt>` / `reset` — update or reset system prompt",
            "- `/shrug [text]` — `¯\\_(ツ)_/¯`",
            "- `/tableflip [text]` — `(╯°□°）╯︵ ┻━┻`",
            "- `/unflip [text]` — `┬─┬ノ( º _ ºノ)`",
            "- `/lenny [text]` — `( ͡° ͜ʖ ͡°)`",
            "- `/disapprove [text]` — `ಠ_ಠ`",
            "- `/coin` — flip a coin",
            "- `/roll [NdM]` — roll dice (default `1d6`)",
            "- `/8ball <question>` — ask the magic 8-ball",
            "- `/time` — show local date & time",
            "- `/export` — copy chat as Markdown",
            "- `/new` or `/clear` — clear current chat",
          ].join("\n");
        }
        this.messages.push({ role: "user", content: text, createdAt: Date.now() });
        this.messages.push({ role: "assistant", content: replyText, createdAt: Date.now() });
        this._renderMessages();
        this._persistActiveChat();
        return;
      }

      const spMatch = text.match(/^\/system(?:-prompt)?(?:\s+([\s\S]+))?$/i);
      if (spMatch) {
        const spArg = (spMatch[1] || "").trim();
        const nowSp = Date.now();
        this.messages.push({ role: "user", content: text, createdAt: nowSp });
        let replyText = "";
        const base = this._nodeBaseUrl ? this._nodeBaseUrl() : "";
        if (base && this.config.adapter === "http") {
          try {
            const headers = { "Content-Type": "application/json" };
            if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
            const isReset = /^(reset|default)$/i.test(spArg);
            const res = await this._proxyFetch(`${base}/system-prompt`, spArg ? {
              method: "POST",
              headers,
              body: JSON.stringify({ systemPrompt: isReset ? "" : spArg }),
            } : { method: "GET", headers });
            const data = res?.text ? JSON.parse(res.text) : {};
            if (!res?.ok || !data.ok) throw new Error(res?.error || data.error || `HTTP ${res?.status || 0}`);
            replyText = !spArg
              ? `Current system prompt:\n\n${data.systemPrompt}`
              : isReset
              ? "System prompt reset to default."
              : "Saved new system prompt.";
          } catch (err) {
            replyText = `Failed to update system prompt: ${err.message}`;
          }
        } else {
          const isReset = /^(reset|default)$/i.test(spArg);
          if (!spArg) {
            replyText = `Current system prompt:\n\n${this.config.systemPrompt || "(default)"}`;
          } else {
            this.config.systemPrompt = isReset ? "" : spArg;
            if (typeof this.onSaveConfig === "function") this.onSaveConfig(this.config);
            replyText = isReset ? "System prompt reset to default." : "Saved new system prompt.";
          }
        }
        this.messages.push({ role: "assistant", content: replyText, createdAt: Date.now() });
        this._renderMessages();
        this._persistActiveChat();
        return;
      }

      const context = this._collectPageContext();
      const displayAttachments = outboundAttachments.map((a) => ({
        name: a.name,
        mimeType: a.mimeType,
        size: a.size,
        previewUrl: a.previewUrl || "",
      }));
      const effectiveText =
        text ||
        (outboundAttachments.length === 1
          ? `Attached ${outboundAttachments[0].name}`
          : `Attached ${outboundAttachments.length} files`);

      if (this._typingClearTimer) {
        clearTimeout(this._typingClearTimer);
        this._typingClearTimer = null;
      }
      this._reportLocalTyping(false);

      const nowMs = Date.now();
      const uid = this.userProfile?.id || makeUserId();
      const tag = /^\d{4}$/.test(String(this.userProfile?.tag || "")) ? String(this.userProfile.tag) : tagForUserId(uid);
      const taggedName = this._getTaggedUsername() || `Client#${tag}`;
      const sender = {
        id: uid,
        tag,
        name: taggedName,
        color: colorForUserId(uid, this.userProfile?.color),
        avatar: this.userProfile?.avatar || "",
      };
      const isGroup = true;
      const mentionOnly = Boolean(this.userProfile?.mentionOnly);
      const shouldTriggerAgent =
        this.config.adapter !== "http" ||
        !mentionOnly ||
        /@(agy|ai|Atmosphere)\b/i.test(effectiveText);

      this.messages.push({
        role: "user",
        content: text,
        createdAt: nowMs,
        senderId: sender.id,
        senderName: sender.name,
        senderColor: sender.color,
        senderAvatar: sender.avatar,
        attachments: displayAttachments.length ? displayAttachments : undefined,
      });

      let assistantMsg = null;
      if (shouldTriggerAgent) {
        assistantMsg = {
          role: "assistant",
          content: "…",
          tools: [],
          phases: [],
          steps: [],
          status: text.startsWith("/agy") ? "Running agy CLI…" : "Thinking…",
          createdAt: nowMs,
          startedAt: nowMs,
        };
        this.messages.push(assistantMsg);
      }
      this._saveCurrentChatToHistory();
      this._renderMessages();
      this._renderChatList();

      const controller = new AbortController();
      this.abortController = controller;
      this._setStreaming(true);

      let livePersistTimer = null;
      const scheduleLivePersist = () => {
        if (livePersistTimer || this.abortController !== controller) return;
        livePersistTimer = setTimeout(() => {
          livePersistTimer = null;
          if (this.abortController !== controller) return;
          this._saveCurrentChatToHistory();
          this._persistChatState().catch(() => {});
        }, 450);
      };

      let wasAborted = false;
      try {
        const adapter = this.adapters.get(this.config.adapter);
        let started = false;
        const historySlice = shouldTriggerAgent ? this.messages.slice(0, -1) : this.messages.slice();
        const outboundMessages = historySlice.map((m, idx, arr) => ({
          role: m.role,
          content: idx === arr.length - 1 ? effectiveText : (m.content || ""),
          tools:
            Array.isArray(m.tools) && m.tools.length
              ? m.tools
                  .filter((t) => t && t.name && t.status !== "running")
                  .map((t) => {
                    const outVal = t.output !== undefined ? t.output : t.result;
                    const outStr =
                      typeof outVal === "string"
                        ? outVal
                        : outVal !== undefined
                        ? JSON.stringify(outVal)
                        : "";
                    return {
                      name: t.name,
                      args: t.args || {},
                      output: outStr.slice(0, 500),
                    };
                  })
              : undefined,
          senderId: m.senderId,
          senderName: m.senderName,
          senderColor: m.senderColor,
          senderAvatar: m.senderAvatar,
          userCancelled: m.userCancelled ? true : undefined,
        }));
        if (this._dnsGatePromise) {
          await this._dnsGatePromise.catch(() => {});
        }
        const reply = await adapter.send({
          messages: outboundMessages,
          context,
          attachments: outboundAttachments.length ? outboundAttachments : undefined,
          config: { ...this.config, sessionToken: this.authSession?.sessionToken || "" },
          signal: controller.signal,
          conversationId: this.conversationId,
          sender,
          isGroup,
          triggerAgent: shouldTriggerAgent,
          onRecoverEndpoint: () => this._discoverLiveTunnelEndpoint(true),
          onConversationId: (cid) => {
            if (this.abortController !== controller) return;
            if (cid && cid !== this.conversationId) {
              const prevCid = this.conversationId;
              this.conversationId = cid;
              const existingCustom = this._getCustomTitle(prevCid, this.activeChatId);
              if (existingCustom) {
                this.customTitles[cid] = existingCustom;
                this.storage
                  .set({ agConversationId: cid, agCustomTitles: this.customTitles })
                  .catch(() => {});
                const base = this._nodeBaseUrl();
                if (base) {
                  const headers = { "Content-Type": "application/json" };
                  if (this.config.apiKey) headers["Authorization"] = `Bearer ${this.config.apiKey}`;
                  this._proxyFetch(`${base}/conversations/rename`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ conversationId: cid, title: existingCustom }),
                  }).catch(() => {});
                }
              } else {
                this.storage.set({ agConversationId: cid }).catch(() => {});
              }
              this._updateHeaderTitle();
            }
          },
          onToken: (chunk) => {
            if (this.abortController !== controller || !assistantMsg) return;
            if (!started) {
              assistantMsg.content = "";
              started = true;
            }
            assistantMsg.content += chunk;
            this._renderMessages();
            scheduleLivePersist();
          },
          onStatus: (statusText) => {
            if (this.abortController !== controller || !assistantMsg) return;
            assistantMsg.status = statusText;
            this._renderMessages();
            scheduleLivePersist();
          },
          onPhaseEvent: (ev) => {
            if (this.abortController !== controller || !assistantMsg || !ev) return;
            if (!Array.isArray(assistantMsg.phases)) assistantMsg.phases = [];
            const pNow = Date.now();
            const pid = ev.id || "";
            const pidx = pid ? assistantMsg.phases.findIndex((p) => p.id === pid) : -1;
            if (pidx !== -1) {
              const prevStart = assistantMsg.phases[pidx].startedAt || pNow;
              assistantMsg.phases[pidx] = {
                ...ev,
                startedAt: prevStart,
                durationMs:
                  typeof ev.durationMs === "number"
                    ? ev.durationMs
                    : ev.status === "running"
                    ? undefined
                    : Math.max(0, pNow - prevStart),
              };
            } else {
              assistantMsg.phases.push({
                ...ev,
                startedAt: ev.startedAt || pNow,
                durationMs:
                  typeof ev.durationMs === "number"
                    ? ev.durationMs
                    : ev.status === "running"
                    ? undefined
                    : 0,
              });
            }
            this._renderMessages();
            scheduleLivePersist();
          },
          onStepsEvent: (steps) => {
            if (this.abortController !== controller || !assistantMsg) return;
            assistantMsg.steps = Array.isArray(steps) ? steps.map((s) => ({ ...s })) : [];
            this._renderMessages();
            scheduleLivePersist();
          },
          onToolEvent: (ev) => {
            if (this.abortController !== controller || !assistantMsg) return;
            const tNow = Date.now();
            const idx = assistantMsg.tools.findIndex(
              (t) => t.name === ev.name && t.status === "running"
            );
            if (idx !== -1 && ev.status !== "running") {
              const prevStart = assistantMsg.tools[idx].startedAt || tNow;
              assistantMsg.tools[idx] = {
                ...ev,
                startedAt: prevStart,
                durationMs:
                  typeof ev.durationMs === "number" ? ev.durationMs : Math.max(0, tNow - prevStart),
              };
            } else {
              assistantMsg.tools.push({
                ...ev,
                startedAt: ev.startedAt || tNow,
                durationMs: ev.status === "running" ? undefined : (ev.durationMs ?? 0),
              });
            }
            this._renderMessages();
            scheduleLivePersist();
          },
          confirmTool: (call) => this._confirmTool(call),
        });
        if (this.abortController === controller && assistantMsg && !started && typeof reply === "string") {
          assistantMsg.content = reply;
        }
      } catch (err) {
        if (this.abortController === controller && assistantMsg) {
          if (err.name === "AbortError") {
            wasAborted = true;
            assistantMsg.userCancelled = true;
            assistantMsg.content = assistantMsg.content === "…" ? "(Paused by user)" : assistantMsg.content;
          } else {
            assistantMsg.content = `Error: ${err.message || String(err)}`;
            assistantMsg.isError = true;
          }
        }
      } finally {
        if (livePersistTimer) {
          clearTimeout(livePersistTimer);
          livePersistTimer = null;
        }
        if (this.abortController === controller) {
          const endMs = Date.now();
          if (assistantMsg) {
            assistantMsg.status = "";
            assistantMsg.completedAt = endMs;
            assistantMsg.durationMs = Math.max(0, endMs - (assistantMsg.startedAt || endMs));
            if (Array.isArray(assistantMsg.phases)) {
              for (const p of assistantMsg.phases) {
                if (p.status === "running") {
                  p.status = "done";
                  if (p.startedAt && typeof p.durationMs !== "number") {
                    p.durationMs = Math.max(0, endMs - p.startedAt);
                  }
                }
              }
            }
            for (const t of assistantMsg.tools) {
              if (t.status === "running") {
                t.status = "done";
                if (t.startedAt && typeof t.durationMs !== "number") {
                  t.durationMs = Math.max(0, endMs - t.startedAt);
                }
              }
            }
            if (!wasAborted && !assistantMsg.isError && Array.isArray(assistantMsg.steps)) {
              for (const s of assistantMsg.steps) {
                if (s && s.status === "in_progress") {
                  s.status = "done";
                }
              }
            }
          }
          this._resolveConfirm(false);
          this.abortController = null;
          this._setStreaming(false);
          this._renderMessages();
          this._saveCurrentChatToHistory();
          this._renderChatList();
          await this._persistChatState();
        }
      }
    }
  }

  function createLocalStorageBridge() {
    return {
      async get(keys) {
        const result = {};
        for (const k of keys) {
          try {
            const raw = localStorage.getItem(k);
            if (raw != null) result[k] = JSON.parse(raw);
          } catch {
            // ignore
          }
        }
        return result;
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) {
          try {
            localStorage.setItem(k, JSON.stringify(v));
          } catch {
            // ignore
          }
        }
      },
    };
  }

  global.AtmosphereSlideOut = { SlideOutSidebar, renderMarkdown };
})(typeof window !== "undefined" ? window : globalThis);
