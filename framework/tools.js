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
    return Boolean(el?.closest?.("#antigravity-slideout-host"));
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
    clone.querySelectorAll("#antigravity-slideout-host, script, style, noscript").forEach((n) => n.remove());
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

  function inspectDom(args = {}) {
    const inspector = global.AntigravityDomInspector?.instance;
    const descFn = global.AntigravityDomInspector?.describeElement;
    let el = null;
    if (args.selector) {
      try {
        el = document.querySelector(args.selector);
      } catch (err) {
        return { ok: false, error: `Invalid selector: ${err.message}` };
      }
    } else if (inspector?.selectedEl?.isConnected) {
      el = inspector.selectedEl;
    } else {
      el = document.body;
    }
    if (!el || isInsideSlideOut(el)) {
      return { ok: false, error: "Element not found on page." };
    }
    const maxHtml = Math.min(12000, Math.max(500, Number(args.max_html_chars) || 4000));
    if (descFn) {
      const info = descFn(el, maxHtml);
      if (args.include_styles === false) delete info.computedStyles;
      return { ok: true, element: info };
    }
    return {
      ok: true,
      element: {
        tag: el.tagName.toLowerCase(),
        outerHTML: (el.outerHTML || "").slice(0, maxHtml),
      },
    };
  }

  function editDom(args = {}) {
    const inspector = global.AntigravityDomInspector?.instance;
    let el = null;
    if (args.selector) {
      try {
        el = document.querySelector(args.selector);
      } catch (err) {
        return { ok: false, error: `Invalid selector: ${err.message}` };
      }
    } else if (inspector?.selectedEl?.isConnected) {
      el = inspector.selectedEl;
    }
    if (!el || isInsideSlideOut(el)) {
      return { ok: false, error: "Target element not found on page." };
    }
    const mode = String(args.mode || "replace_inner").toLowerCase();
    try {
      let info = null;
      if (mode === "replace_inner") {
        info = inspector
          ? inspector.applyInnerHtml(el, args.html ?? "")
          : ((el.innerHTML = String(args.html ?? "")), null);
      } else if (mode === "replace_outer") {
        info = inspector
          ? inspector.applyOuterHtml(el, args.html ?? "")
          : ((el.outerHTML = String(args.html ?? "")), null);
      } else if (mode === "set_style") {
        info = inspector
          ? inspector.applyInlineStyle(el, args.style ?? "")
          : (el.setAttribute("style", String(args.style ?? "")), null);
      } else if (mode === "set_attribute") {
        info = inspector
          ? inspector.setAttribute(el, args.attr_name, args.attr_value)
          : (el.setAttribute(String(args.attr_name || ""), String(args.attr_value ?? "")), null);
      } else if (mode === "insert_adjacent") {
        info = inspector
          ? inspector.insertAdjacentHtml(el, args.position || "beforeend", args.html ?? "")
          : (el.insertAdjacentHTML(args.position || "beforeend", String(args.html ?? "")), null);
      } else if (mode === "remove") {
        info = inspector ? inspector.removeElement(el) : (el.remove(), null);
      } else {
        return { ok: false, error: `Unsupported edit_dom mode: ${mode}` };
      }
      return { ok: true, mode, element: info };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  function injectCss(args = {}) {
    const api = global.AntigravityDomInspector;
    const css = String(args.css ?? "");
    const append = Boolean(args.append);
    if (api?.setLiveCss) {
      const full = api.setLiveCss(css, append);
      return { ok: true, cssLength: full.length };
    }
    let tag = document.getElementById("ag-live-prototype-css");
    if (!tag) {
      tag = document.createElement("style");
      tag.id = "ag-live-prototype-css";
      (document.head || document.documentElement).appendChild(tag);
    }
    tag.textContent = append && tag.textContent ? `${tag.textContent}\n\n${css}` : css;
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
      name: "inspect_dom",
      description: "Inspect a DOM element on the current page (or the user's currently selected inspector element) and return its CSS selector, outerHTML, attributes, bounding rect, and computed styles.",
      parameters: {
        type: "OBJECT",
        properties: {
          selector: { type: "STRING", description: "Optional CSS selector. Omit to inspect the currently selected DOM Inspector element (or document.body)." },
          include_styles: { type: "BOOLEAN", description: "Include computed CSS styles summary (default true)." },
          max_html_chars: { type: "INTEGER", description: "Max outerHTML characters to return (default 4000)." },
        },
      },
    },
    {
      name: "edit_dom",
      description: "Live-edit a DOM element on the current webpage for HTML prototyping (recorded in the inspector Undo stack).",
      parameters: {
        type: "OBJECT",
        properties: {
          selector: { type: "STRING", description: "CSS selector of the target element (omit to edit the currently selected DOM Inspector element)." },
          mode: { type: "STRING", description: "One of: replace_inner, replace_outer, set_style, set_attribute, insert_adjacent, remove." },
          html: { type: "STRING", description: "HTML string for replace_inner, replace_outer, or insert_adjacent." },
          style: { type: "STRING", description: "Inline CSS string for set_style." },
          attr_name: { type: "STRING", description: "Attribute name for set_attribute." },
          attr_value: { type: "STRING", description: "Attribute value for set_attribute." },
          position: { type: "STRING", description: "Position for insert_adjacent: beforebegin, afterbegin, beforeend, afterend." },
        },
        required: ["mode"],
      },
    },
    {
      name: "inject_css",
      description: "Inject or append live CSS rules into the current webpage (<style id='ag-live-prototype-css'>) for rapid prototyping.",
      parameters: {
        type: "OBJECT",
        properties: {
          css: { type: "STRING", description: "CSS rules to apply live on the page." },
          append: { type: "BOOLEAN", description: "If true, append to existing prototype CSS instead of replacing." },
        },
        required: ["css"],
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

  async function executeBrowserTool(name, args) {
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
      case "inspect_dom":
        return inspectDom(args);
      case "edit_dom":
        return editDom(args);
      case "inject_css":
        return injectCss(args);
      default:
        return { ok: false, error: `Unknown browser tool: ${name}` };
    }
  }

  const BROWSER_TOOL_NAMES = new Set(BROWSER_TOOL_DECLARATIONS.map((d) => d.name));
  const LOCAL_TOOL_NAMES = new Set(LOCAL_TOOL_DECLARATIONS.map((d) => d.name));
  const SENSITIVE_TOOLS = new Set(["write_file", "edit_file", "run_command", "click_element", "type_text", "navigate", "edit_dom", "inject_css"]);

  global.AntigravityTools = {
    BROWSER_TOOL_DECLARATIONS,
    LOCAL_TOOL_DECLARATIONS,
    BROWSER_TOOL_NAMES,
    LOCAL_TOOL_NAMES,
    SENSITIVE_TOOLS,
    executeBrowserTool,
  };
})(typeof window !== "undefined" ? window : globalThis);
