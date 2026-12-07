/**
 * Browser operation tool executor (runs inside the active tab's content script).
 * Exposes read_page, click_element, type_text, scroll_page, and navigate.
 */
(function (global) {
  "use strict";

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }

  function isInsideSlideOut(el) {
    return Boolean(
      el?.closest?.("#antigravity-slideout-host") ||
      el?.closest?.("#antigravity-operating-host")
    );
  }

  const OPERATING_HOST_ID = "antigravity-operating-host";
  let operatingShadow = null;
  let operatingHideTimer = null;
  let pageInteractionStopped = false;

  function hideOperatingIndicator() {
    if (operatingHideTimer) {
      clearTimeout(operatingHideTimer);
      operatingHideTimer = null;
    }
    const cur = document.getElementById(OPERATING_HOST_ID);
    if (cur) cur.remove();
    operatingShadow = null;
  }

  function stopPageInteraction() {
    pageInteractionStopped = true;
    hideOperatingIndicator();
    try {
      window.dispatchEvent(new CustomEvent("ag-stop-operating"));
    } catch {
      // ignore
    }
  }

  function resumePageInteraction() {
    pageInteractionStopped = false;
  }

  function showOperatingIndicator(holdMs = 3000) {
    try {
      let host = document.getElementById(OPERATING_HOST_ID);
      if (!host) {
        host = document.createElement("div");
        host.id = OPERATING_HOST_ID;
        host.setAttribute("data-darkreader-ignore", "true");
        host.style.cssText =
          "position:fixed;inset:0;pointer-events:none;z-index:2147483644;";
        const shadow = host.attachShadow({ mode: "closed" });
        operatingShadow = shadow;
        shadow.innerHTML = `
          <style>
            .ag-op-wrap {
              position: fixed;
              inset: 0;
              pointer-events: none;
              opacity: 0;
              transition: opacity 220ms ease;
            }
            .ag-op-wrap.ag-op-visible {
              opacity: 1;
            }
            .ag-op-vignette {
              position: fixed;
              inset: 0;
              pointer-events: none;
              box-shadow:
                inset 0 0 88px rgba(99, 102, 241, 0.16),
                inset 0 0 24px rgba(56, 189, 248, 0.10);
            }
            .ag-op-pill {
              position: fixed;
              left: 50%;
              bottom: 18px;
              transform: translateX(-50%);
              pointer-events: auto;
              display: inline-flex;
              align-items: center;
              gap: 8px;
              padding: 5px 6px 5px 13px;
              border-radius: 999px;
              background: rgba(15, 18, 26, 0.82);
              backdrop-filter: blur(10px);
              -webkit-backdrop-filter: blur(10px);
              border: 1px solid rgba(138, 180, 248, 0.28);
              box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28);
              color: rgba(232, 234, 237, 0.92);
              font: 500 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
              letter-spacing: 0.01em;
              white-space: nowrap;
            }
            .ag-op-dot {
              width: 7px;
              height: 7px;
              border-radius: 50%;
              background: #60a5fa;
              box-shadow: 0 0 8px rgba(96, 165, 250, 0.85);
              animation: ag-op-pulse 1.8s ease-in-out infinite;
            }
            .ag-op-stop {
              margin-left: 4px;
              padding: 3px 10px;
              border-radius: 999px;
              border: 1px solid rgba(248, 113, 113, 0.45);
              background: rgba(239, 68, 68, 0.22);
              color: #fecaca;
              font: 600 11px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
              cursor: pointer;
              transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
            }
            .ag-op-stop:hover {
              background: rgba(239, 68, 68, 0.38);
              border-color: rgba(248, 113, 113, 0.75);
              color: #ffffff;
            }
            .ag-op-stop:active {
              transform: scale(0.96);
            }
            @keyframes ag-op-pulse {
              0%, 100% { opacity: 0.55; transform: scale(0.92); }
              50% { opacity: 1; transform: scale(1.12); }
            }
          </style>
          <div class="ag-op-wrap" id="agOpWrap">
            <div class="ag-op-vignette" aria-hidden="true"></div>
            <div class="ag-op-pill" role="status" aria-live="polite">
              <span class="ag-op-dot"></span>
              <span>antigravity is operating this page</span>
              <button type="button" class="ag-op-stop" id="agOpStopBtn" title="Stop Antigravity page interaction immediately">Stop</button>
            </div>
          </div>
        `;
        shadow.getElementById("agOpStopBtn")?.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          stopPageInteraction();
        });
        document.documentElement.appendChild(host);
      }
      const wrap = operatingShadow?.getElementById("agOpWrap");
      if (wrap) {
        requestAnimationFrame(() => wrap.classList.add("ag-op-visible"));
      }
      if (operatingHideTimer) clearTimeout(operatingHideTimer);
      operatingHideTimer = setTimeout(() => {
        const w = operatingShadow?.getElementById("agOpWrap");
        if (w) w.classList.remove("ag-op-visible");
        setTimeout(() => {
          const still = document.getElementById(OPERATING_HOST_ID);
          const sw = operatingShadow?.getElementById("agOpWrap");
          if (still && sw && !sw.classList.contains("ag-op-visible")) {
            still.remove();
            operatingShadow = null;
          }
        }, 260);
      }, holdMs);
    } catch {
      // ignore overlay errors
    }
  }

  function findElement({ selector, text }) {
    if (selector) {
      const el = document.querySelector(selector);
      if (el && !isInsideSlideOut(el)) return el;
    }
    if (text) {
      const needle = text.trim().toLowerCase();
      const candidates = Array.from(
        document.querySelectorAll(
          'a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [contenteditable="true"]'
        )
      ).filter((el) => isVisible(el) && !isInsideSlideOut(el));

      const exact = candidates.find((el) => {
        const label = (
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.innerText ||
          el.value ||
          ""
        )
          .trim()
          .toLowerCase();
        return label === needle;
      });
      if (exact) return exact;

      const partial = candidates.find((el) => {
        const label = (
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.innerText ||
          el.value ||
          ""
        )
          .trim()
          .toLowerCase();
        return label.includes(needle);
      });
      if (partial) return partial;
    }
    return null;
  }

  function readPage(args = {}) {
    const maxChars = Math.min(12000, Math.max(500, Number(args.max_chars) || 6000));
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll("#antigravity-slideout-host, #antigravity-operating-host, script, style, noscript").forEach((n) => n.remove());
    const text = (clone.innerText || clone.textContent || "")
      .replace(/\s+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, maxChars);

    const interactive = Array.from(
      document.querySelectorAll(
        'a[href], button, input, textarea, select, [role="button"], [contenteditable="true"]'
      )
    )
      .filter((el) => isVisible(el) && !isInsideSlideOut(el))
      .slice(0, 60)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || undefined,
        name: el.getAttribute("name") || undefined,
        type: el.getAttribute("type") || undefined,
        ariaLabel: el.getAttribute("aria-label") || undefined,
        placeholder: el.getAttribute("placeholder") || undefined,
        text: (el.innerText || el.value || "").trim().slice(0, 80) || undefined,
        href: el.tagName === "A" ? el.href : undefined,
      }));

    return {
      title: document.title,
      url: location.href,
      selection: String(window.getSelection?.() || "").trim().slice(0, 2000),
      text,
      interactive,
    };
  }

  function clickElement(args = {}) {
    const el = findElement({ selector: args.selector, text: args.text });
    if (!el) {
      return { ok: false, error: "Element not found on page." };
    }
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.focus?.();
    el.click();
    return {
      ok: true,
      clicked: {
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 80),
      },
    };
  }

  function typeText(args = {}) {
    const el = findElement({ selector: args.selector, text: args.target_text });
    if (!el) {
      return { ok: false, error: "Input element not found on page." };
    }
    const value = String(args.value ?? "");
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.focus();

    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      const proto =
        el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (el.isContentEditable) {
      el.textContent = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    } else {
      return { ok: false, error: `Element <${el.tagName.toLowerCase()}> is not editable.` };
    }

    if (args.submit) {
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
      el.form?.requestSubmit?.();
    }
    return { ok: true, typedLength: value.length };
  }

  function scrollPage(args = {}) {
    const amount = Number(args.pixels) || 600;
    const dir = String(args.direction || "down").toLowerCase();
    if (dir === "top") window.scrollTo({ top: 0, behavior: "smooth" });
    else if (dir === "bottom") window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    else if (dir === "up") window.scrollBy({ top: -Math.abs(amount), behavior: "smooth" });
    else window.scrollBy({ top: Math.abs(amount), behavior: "smooth" });
    return { ok: true, scrollY: window.scrollY, scrollHeight: document.body.scrollHeight };
  }

  function navigatePage(args = {}) {
    const raw = String(args.url || "").trim();
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return { ok: false, error: "Invalid URL." };
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { ok: false, error: "Only http:// and https:// URLs are allowed." };
    }
    if (args.new_tab) {
      chrome.runtime.sendMessage({ type: "AG_OPEN_TAB", url: parsed.toString() });
      return { ok: true, openedInNewTab: parsed.toString() };
    }
    location.href = parsed.toString();
    return { ok: true, navigatingTo: parsed.toString() };
  }

  const LIVE_STYLE_ID = "ag-live-prototype-css";
  const DOM_UNDO_STACK = [];
  const MAX_DOM_UNDO = 40;

  function cssEscapeIdent(str) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      return CSS.escape(str);
    }
    return String(str).replace(/([^\w-])/g, "\\$1");
  }

  function getUniqueSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) {
      const idSel = `#${cssEscapeIdent(el.id)}`;
      try {
        if (document.querySelectorAll(idSel).length === 1) return idSel;
      } catch {
        // fallback
      }
    }
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        part = `#${cssEscapeIdent(cur.id)}`;
        parts.unshift(part);
        break;
      }
      const classes = Array.from(cur.classList || [])
        .filter((c) => c && !c.startsWith("ag-"))
        .slice(0, 2);
      if (classes.length) {
        part += classes.map((c) => `.${cssEscapeIdent(c)}`).join("");
      }
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
        if (sameTag.length > 1) {
          part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(part);
      cur = parent;
      if (parts.length >= 6) break;
    }
    return parts.join(" > ");
  }

  function getKeyComputedStyles(el) {
    const cs = getComputedStyle(el);
    const props = [
      "display", "position", "width", "height", "margin", "padding",
      "color", "backgroundColor", "fontFamily", "fontSize", "fontWeight",
      "borderRadius", "border", "zIndex", "flexDirection", "justifyContent", "alignItems", "gap",
    ];
    const out = {};
    for (const p of props) {
      const val = cs[p];
      if (val && val !== "none" && val !== "normal" && val !== "auto" && val !== "0px") {
        out[p] = val;
      }
    }
    return out;
  }

  function describeElement(el, maxHtmlChars = 4000, includeStyles = true, includeChildren = false) {
    const rect = el.getBoundingClientRect();
    const attrs = {};
    for (const a of Array.from(el.attributes || [])) {
      attrs[a.name] = a.value;
    }
    const outerHtml = el.outerHTML || "";
    const out = {
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      selector: getUniqueSelector(el),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      attributes: attrs,
      textPreview: (el.innerText || el.textContent || "").trim().slice(0, 500) || undefined,
      childCount: el.children ? el.children.length : 0,
      outerHTML: outerHtml.slice(0, maxHtmlChars),
      outerHTMLTruncated: outerHtml.length > maxHtmlChars,
    };
    if (includeStyles) out.computedStyles = getKeyComputedStyles(el);
    if (includeChildren) {
      out.children = Array.from(el.children || [])
        .filter((c) => !isInsideSlideOut(c))
        .slice(0, 40)
        .map((c) => ({
          tag: c.tagName.toLowerCase(),
          id: c.id || undefined,
          classes: Array.from(c.classList || []).slice(0, 4),
          selector: getUniqueSelector(c),
          text: (c.innerText || c.textContent || "").trim().slice(0, 80) || undefined,
        }));
    }
    return out;
  }

  function pushDomUndo(entry) {
    DOM_UNDO_STACK.push(entry);
    if (DOM_UNDO_STACK.length > MAX_DOM_UNDO) DOM_UNDO_STACK.shift();
  }

  function queryDom(args = {}) {
    const sel = String(args.selector || "").trim();
    if (!sel) return { ok: false, error: "selector is required." };
    const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
    let nodes;
    try {
      nodes = Array.from(document.querySelectorAll(sel)).filter((el) => !isInsideSlideOut(el));
    } catch (err) {
      return { ok: false, error: `Invalid selector: ${err.message}` };
    }
    return {
      ok: true,
      totalMatches: nodes.length,
      matches: nodes.slice(0, limit).map((el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          id: el.id || undefined,
          classes: Array.from(el.classList || []).slice(0, 5),
          selector: getUniqueSelector(el),
          rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
          text: (el.innerText || el.textContent || "").trim().slice(0, 120) || undefined,
        };
      }),
    };
  }

  function inspectDom(args = {}) {
    let el = null;
    if (args.selector) {
      try {
        el = document.querySelector(args.selector);
      } catch (err) {
        return { ok: false, error: `Invalid selector: ${err.message}` };
      }
    } else {
      el = document.body;
    }
    if (!el || isInsideSlideOut(el)) {
      return { ok: false, error: "Element not found on page." };
    }
    const maxHtml = Math.min(16000, Math.max(500, Number(args.max_html_chars) || 4000));
    return {
      ok: true,
      element: describeElement(el, maxHtml, args.include_styles !== false, Boolean(args.include_children)),
    };
  }

  function editDom(args = {}) {
    if (!args.selector) return { ok: false, error: "selector is required." };
    let el = null;
    try {
      el = document.querySelector(args.selector);
    } catch (err) {
      return { ok: false, error: `Invalid selector: ${err.message}` };
    }
    if (!el || isInsideSlideOut(el)) {
      return { ok: false, error: "Target element not found on page." };
    }
    const mode = String(args.mode || "replace_inner").toLowerCase();
    try {
      if (mode === "replace_inner") {
        pushDomUndo({ type: "innerHTML", el, prevHtml: el.innerHTML });
        el.innerHTML = String(args.html ?? "");
      } else if (mode === "replace_outer") {
        const parent = el.parentElement;
        if (!parent) return { ok: false, error: "Cannot replace outerHTML without a parent element." };
        const prevOuter = el.outerHTML;
        const tpl = document.createElement("template");
        tpl.innerHTML = String(args.html ?? "").trim();
        const replacement = tpl.content.firstElementChild;
        if (!replacement) return { ok: false, error: "Replacement HTML must contain a root element." };
        parent.replaceChild(replacement, el);
        pushDomUndo({ type: "outerHTML", parent, prevOuter, currentEl: replacement });
        el = replacement;
      } else if (mode === "set_style") {
        pushDomUndo({ type: "attribute", el, name: "style", prevValue: el.getAttribute("style") });
        const s = String(args.style ?? "").trim();
        if (s) el.setAttribute("style", s);
        else el.removeAttribute("style");
      } else if (mode === "set_attribute") {
        const name = String(args.attr_name || "").trim();
        if (!name) return { ok: false, error: "attr_name is required." };
        pushDomUndo({ type: "attribute", el, name, prevValue: el.getAttribute(name) });
        if (args.attr_value === null || args.attr_value === undefined) el.removeAttribute(name);
        else el.setAttribute(name, String(args.attr_value));
      } else if (mode === "insert_adjacent") {
        const allowed = new Set(["beforebegin", "afterbegin", "beforeend", "afterend"]);
        const pos = allowed.has(args.position) ? args.position : "beforeend";
        const targetParent = pos === "beforebegin" || pos === "afterend" ? el.parentElement : el;
        if (!targetParent) return { ok: false, error: "Target has no parent for insertion." };
        pushDomUndo({ type: "innerHTML", el: targetParent, prevHtml: targetParent.innerHTML });
        el.insertAdjacentHTML(pos, String(args.html ?? ""));
      } else if (mode === "remove") {
        const parent = el.parentElement;
        if (!parent) return { ok: false, error: "Cannot remove root element." };
        pushDomUndo({ type: "innerHTML", el: parent, prevHtml: parent.innerHTML });
        el.remove();
        return { ok: true, mode, undoDepth: DOM_UNDO_STACK.length };
      } else {
        return { ok: false, error: `Unsupported edit_dom mode: ${mode}` };
      }
      return {
        ok: true,
        mode,
        undoDepth: DOM_UNDO_STACK.length,
        element: describeElement(el, 2000, false, false),
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  function undoDom() {
    const entry = DOM_UNDO_STACK.pop();
    if (!entry) return { ok: false, error: "Nothing to undo." };
    if (entry.type === "innerHTML" && entry.el?.isConnected) {
      entry.el.innerHTML = entry.prevHtml;
    } else if (entry.type === "outerHTML" && entry.parent?.isConnected && entry.currentEl?.isConnected) {
      const tpl = document.createElement("template");
      tpl.innerHTML = entry.prevOuter;
      const restored = tpl.content.firstElementChild;
      if (restored) entry.parent.replaceChild(restored, entry.currentEl);
    } else if (entry.type === "attribute" && entry.el?.isConnected) {
      if (entry.prevValue === null) entry.el.removeAttribute(entry.name);
      else entry.el.setAttribute(entry.name, entry.prevValue);
    }
    return { ok: true, remainingUndo: DOM_UNDO_STACK.length };
  }

  function injectCss(args = {}) {
    let tag = document.getElementById(LIVE_STYLE_ID);
    if (args.clear) {
      if (tag) tag.remove();
      return { ok: true, cleared: true, cssLength: 0 };
    }
    const css = String(args.css ?? "");
    const append = Boolean(args.append);
    if (!tag) {
      tag = document.createElement("style");
      tag.id = LIVE_STYLE_ID;
      (document.head || document.documentElement).appendChild(tag);
    }
    tag.textContent = append && tag.textContent.trim() ? `${tag.textContent.trim()}\n\n${css}` : css;
    return { ok: true, cssLength: tag.textContent.length };
  }

  const BROWSER_TOOL_DECLARATIONS = [
    {
      name: "read_page",
      description: "Read the current browser tab's title, URL, selected text, visible page text, and interactive elements.",
      parameters: {
        type: "OBJECT",
        properties: {
          max_chars: { type: "INTEGER", description: "Max characters of page text to return (default 6000)." },
        },
      },
    },
    {
      name: "click_element",
      description: "Click a visible button, link, or interactive element on the current webpage by CSS selector or visible text.",
      parameters: {
        type: "OBJECT",
        properties: {
          selector: { type: "STRING", description: "CSS selector of the element to click." },
          text: { type: "STRING", description: "Visible text or aria-label of the element to click." },
        },
      },
    },
    {
      name: "type_text",
      description: "Type text into an input, textarea, or contenteditable field on the current webpage.",
      parameters: {
        type: "OBJECT",
        properties: {
          selector: { type: "STRING", description: "CSS selector of the input element." },
          target_text: { type: "STRING", description: "Placeholder or aria-label of the input element." },
          value: { type: "STRING", description: "Text to enter." },
          submit: { type: "BOOLEAN", description: "Press Enter / submit the form after typing." },
        },
        required: ["value"],
      },
    },
    {
      name: "scroll_page",
      description: "Scroll the current webpage up, down, to the top, or to the bottom.",
      parameters: {
        type: "OBJECT",
        properties: {
          direction: { type: "STRING", description: "One of: down, up, top, bottom." },
          pixels: { type: "INTEGER", description: "Pixels to scroll for up/down (default 600)." },
        },
      },
    },
    {
      name: "navigate",
      description: "Navigate the current tab or open a new tab to an http/https URL.",
      parameters: {
        type: "OBJECT",
        properties: {
          url: { type: "STRING", description: "Destination http(s) URL." },
          new_tab: { type: "BOOLEAN", description: "If true, open in a new tab instead of replacing the current tab." },
        },
        required: ["url"],
      },
    },
    {
      name: "query_dom",
      description: "Query matching DOM elements on the current page by CSS selector and return their unique selectors, tags, classes, bounding boxes, and text previews.",
      parameters: {
        type: "OBJECT",
        properties: {
          selector: { type: "STRING", description: "CSS selector to query (e.g. 'main section', 'h1, h2', '.card')." },
          limit: { type: "INTEGER", description: "Max matches to return (default 20, max 50)." },
        },
        required: ["selector"],
      },
    },
    {
      name: "inspect_dom",
      description: "Inspect a DOM element on the current page and return its unique CSS selector, outerHTML, attributes, bounding rect, computed styles, and optional child list.",
      parameters: {
        type: "OBJECT",
        properties: {
          selector: { type: "STRING", description: "CSS selector of the element to inspect (defaults to document.body)." },
          include_styles: { type: "BOOLEAN", description: "Include key computed CSS styles (default true)." },
          include_children: { type: "BOOLEAN", description: "Include direct child element summaries (default false)." },
          max_html_chars: { type: "INTEGER", description: "Max outerHTML characters to return (default 4000, max 16000)." },
        },
      },
    },
    {
      name: "edit_dom",
      description: "Live-edit a DOM element on the current webpage for live HTML prototyping (automatically pushes to the undo_dom stack).",
      parameters: {
        type: "OBJECT",
        properties: {
          selector: { type: "STRING", description: "CSS selector of the target element." },
          mode: { type: "STRING", description: "One of: replace_inner, replace_outer, set_style, set_attribute, insert_adjacent, remove." },
          html: { type: "STRING", description: "HTML string for replace_inner, replace_outer, or insert_adjacent." },
          style: { type: "STRING", description: "Inline CSS string for set_style." },
          attr_name: { type: "STRING", description: "Attribute name for set_attribute." },
          attr_value: { type: "STRING", description: "Attribute value for set_attribute (omit/null to remove)." },
          position: { type: "STRING", description: "Position for insert_adjacent: beforebegin, afterbegin, beforeend, afterend." },
        },
        required: ["selector", "mode"],
      },
    },
    {
      name: "undo_dom",
      description: "Revert the most recent edit_dom mutation on the current webpage.",
      parameters: { type: "OBJECT", properties: {} },
    },
    {
      name: "inject_css",
      description: "Inject, append, or clear live prototype CSS rules on the current webpage (<style id='ag-live-prototype-css'>).",
      parameters: {
        type: "OBJECT",
        properties: {
          css: { type: "STRING", description: "CSS rules to apply live on the page." },
          append: { type: "BOOLEAN", description: "If true, append to existing prototype CSS instead of replacing." },
          clear: { type: "BOOLEAN", description: "If true, remove the live prototype stylesheet." },
        },
      },
    },
  ];

  const LOCAL_TOOL_DECLARATIONS = [
    {
      name: "list_dir",
      description: "List files and folders inside the local workspace directory.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Relative path inside the workspace (default '.')." },
        },
      },
    },
    {
      name: "read_file",
      description: "Read a text file from the local workspace.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Relative file path inside the workspace." },
        },
        required: ["path"],
      },
    },
    {
      name: "write_file",
      description: "Create or overwrite a text file in the local workspace.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Relative file path inside the workspace." },
          content: { type: "STRING", description: "Full file contents to write." },
        },
        required: ["path", "content"],
      },
    },
    {
      name: "edit_file",
      description: "Replace an exact target string in an existing workspace file.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Relative file path inside the workspace." },
          target: { type: "STRING", description: "Exact substring to replace." },
          replacement: { type: "STRING", description: "Replacement text." },
        },
        required: ["path", "target", "replacement"],
      },
    },
    {
      name: "run_command",
      description: "Execute a shell command or code snippet inside the local workspace directory.",
      parameters: {
        type: "OBJECT",
        properties: {
          command: { type: "STRING", description: "Command line to execute." },
          timeout_sec: { type: "INTEGER", description: "Timeout in seconds (default 20, max 60)." },
        },
        required: ["command"],
      },
    },
  ];

  const PROHIBITED_DOM_EDIT_HOSTS = [
    "engage.ringcentral.com",
    "agent-os.prod.portal.charter.com",
  ];
  const DOM_EDIT_TOOLS = new Set(["edit_dom", "undo_dom", "inject_css"]);

  function isDomEditProhibitedHost(
    hostname = typeof location !== "undefined" ? location.hostname : ""
  ) {
    const host = String(hostname || "").toLowerCase();
    if (!host) return false;
    return PROHIBITED_DOM_EDIT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  }

  async function executeBrowserTool(name, args) {
    if (pageInteractionStopped) {
      return {
        ok: false,
        stopped: true,
        error: "Page interaction was stopped by the user. Send a new message to resume.",
      };
    }
    if (DOM_EDIT_TOOLS.has(name) && isDomEditProhibitedHost()) {
      return {
        ok: false,
        prohibited: true,
        error: `Blocked: page editing (${name}) is prohibited on ${location.hostname}.`,
      };
    }
    showOperatingIndicator(3000);
    switch (name) {
      case "read_page":
        return readPage(args);
      case "click_element":
        return clickElement(args);
      case "type_text":
        return typeText(args);
      case "scroll_page":
        return scrollPage(args);
      case "navigate":
        return navigatePage(args);
      case "query_dom":
        return queryDom(args);
      case "inspect_dom":
        return inspectDom(args);
      case "edit_dom":
        return editDom(args);
      case "undo_dom":
        return undoDom();
      case "inject_css":
        return injectCss(args);
      default:
        return { ok: false, error: `Unknown browser tool: ${name}` };
    }
  }

  const PLAN_TOOL_DECLARATIONS = [
    {
      name: "update_plan",
      description:
        "Create or update the live multi-step operation checklist for tasks requiring 2 or more steps (explore, research, edit, verify). Mark the active step in_progress, finished steps done, failed steps failed, and upcoming steps pending.",
      parameters: {
        type: "OBJECT",
        properties: {
          steps: {
            type: "ARRAY",
            description: "Ordered checklist steps (2 to 10 items).",
            items: {
              type: "OBJECT",
              properties: {
                title: { type: "STRING", description: "Concise imperative step title (2-8 words)." },
                status: {
                  type: "STRING",
                  description: "One of pending, in_progress, done, or failed.",
                },
              },
              required: ["title", "status"],
            },
          },
        },
        required: ["steps"],
      },
    },
  ];

  const BROWSER_TOOL_NAMES = new Set(BROWSER_TOOL_DECLARATIONS.map((d) => d.name));
  const LOCAL_TOOL_NAMES = new Set(LOCAL_TOOL_DECLARATIONS.map((d) => d.name));
  const PLAN_TOOL_NAMES = new Set(PLAN_TOOL_DECLARATIONS.map((d) => d.name));
  const SENSITIVE_TOOLS = new Set(["write_file", "edit_file", "run_command", "click_element", "type_text", "navigate", "edit_dom", "inject_css"]);

  global.AntigravityTools = {
    BROWSER_TOOL_DECLARATIONS,
    LOCAL_TOOL_DECLARATIONS,
    PLAN_TOOL_DECLARATIONS,
    BROWSER_TOOL_NAMES,
    LOCAL_TOOL_NAMES,
    PLAN_TOOL_NAMES,
    SENSITIVE_TOOLS,
    PROHIBITED_DOM_EDIT_HOSTS,
    DOM_EDIT_TOOLS,
    isDomEditProhibitedHost,
    executeBrowserTool,
    stopPageInteraction,
    resumePageInteraction,
  };
})(typeof window !== "undefined" ? window : globalThis);
