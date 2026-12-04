/**
 * In-browser DOM Inspector & Live HTML/CSS Prototyping Engine.
 * Runs in the active page content script alongside AntigravitySlideOut.
 * Provides:
 *  - Hover-to-highlight visual element picker (Shadow DOM overlay, ignores slide-out)
 *  - Unique CSS selector generator + DOM tree traversal helpers
 *  - Live outerHTML / innerHTML / inline-style / attribute editing with Undo stack
 *  - Persistent live <style id="ag-live-prototype-css"> stylesheet injector
 *  - Rich impromptu element & page context snapshot builder for the AI sidebar
 */
(function (global) {
  "use strict";

  const OVERLAY_HOST_ID = "antigravity-dom-inspector-host";
  const LIVE_STYLE_ID = "ag-live-prototype-css";
  const MAX_UNDO = 40;

  function isIgnoredNode(el) {
    if (!el || el.nodeType !== 1) return true;
    return Boolean(
      el.closest?.("#antigravity-slideout-host") ||
      el.closest?.(`#${OVERLAY_HOST_ID}`)
    );
  }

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
        const sameTag = Array.from(parent.children).filter(
          (sib) => sib.tagName === cur.tagName
        );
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

  function getShortLabel(el) {
    if (!el || el.nodeType !== 1) return "";
    let label = el.tagName.toLowerCase();
    if (el.id) label += `#${el.id}`;
    const cls = Array.from(el.classList || []).slice(0, 2);
    if (cls.length) label += `.${cls.join(".")}`;
    return label;
  }

  function getKeyComputedStyles(el) {
    if (!el || el.nodeType !== 1) return {};
    const cs = getComputedStyle(el);
    const props = [
      "display",
      "position",
      "width",
      "height",
      "margin",
      "padding",
      "color",
      "backgroundColor",
      "fontFamily",
      "fontSize",
      "fontWeight",
      "borderRadius",
      "border",
      "zIndex",
      "flexDirection",
      "justifyContent",
      "alignItems",
      "gap",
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

  function getElementAttributes(el) {
    const attrs = {};
    if (!el || !el.attributes) return attrs;
    for (const a of Array.from(el.attributes)) {
      attrs[a.name] = a.value;
    }
    return attrs;
  }

  function describeElement(el, maxHtmlChars = 4000) {
    if (!el || el.nodeType !== 1) return null;
    const rect = el.getBoundingClientRect();
    const outerHtml = el.outerHTML || "";
    const innerHtml = el.innerHTML || "";
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      label: getShortLabel(el),
      selector: getUniqueSelector(el),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      attributes: getElementAttributes(el),
      inlineStyle: el.getAttribute("style") || "",
      computedStyles: getKeyComputedStyles(el),
      textPreview: (el.innerText || el.textContent || "").trim().slice(0, 600),
      outerHTML: outerHtml.slice(0, maxHtmlChars),
      outerHTMLTruncated: outerHtml.length > maxHtmlChars,
      innerHTML: innerHtml.slice(0, maxHtmlChars),
      childCount: el.children ? el.children.length : 0,
    };
  }

  function getLiveStyleTag(createIfMissing = false) {
    let tag = document.getElementById(LIVE_STYLE_ID);
    if (!tag && createIfMissing) {
      tag = document.createElement("style");
      tag.id = LIVE_STYLE_ID;
      (document.head || document.documentElement).appendChild(tag);
    }
    return tag;
  }

  function getLiveCss() {
    const tag = getLiveStyleTag(false);
    return tag ? tag.textContent || "" : "";
  }

  function setLiveCss(css, append = false) {
    const tag = getLiveStyleTag(true);
    if (append && tag.textContent.trim()) {
      tag.textContent = `${tag.textContent.trim()}\n\n${css}`;
    } else {
      tag.textContent = String(css || "");
    }
    return tag.textContent;
  }

  function clearLiveCss() {
    const tag = getLiveStyleTag(false);
    if (tag) tag.remove();
  }

  class DomInspector {
    constructor() {
      this.picking = false;
      this.selectedEl = null;
      this.hoveredEl = null;
      this.undoStack = [];
      this.listeners = new Set();

      this._host = null;
      this._shadow = null;
      this._hoverBox = null;
      this._hoverLabel = null;
      this._selectBox = null;

      this._onMouseMove = this._onMouseMove.bind(this);
      this._onClick = this._onClick.bind(this);
      this._onKeyDown = this._onKeyDown.bind(this);
      this._onScrollOrResize = this._onScrollOrResize.bind(this);
    }

    onChange(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    _emit(eventName, payload) {
      for (const fn of this.listeners) {
        try {
          fn(eventName, payload);
        } catch {
          // ignore listener errors
        }
      }
    }

    _ensureOverlay() {
      if (this._host && this._host.isConnected) return;
      const existing = document.getElementById(OVERLAY_HOST_ID);
      if (existing) existing.remove();

      const host = document.createElement("div");
      host.id = OVERLAY_HOST_ID;
      host.style.cssText =
        "position:fixed;inset:0;pointer-events:none;z-index:2147483645;";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `
        <style>
          .ag-dom-box {
            position: fixed;
            pointer-events: none;
            box-sizing: border-box;
            transition: all 40ms linear;
            display: none;
          }
          .ag-dom-hover {
            border: 2px solid #2563eb;
            background: rgba(37, 99, 235, 0.14);
            border-radius: 3px;
          }
          .ag-dom-selected {
            border: 2px dashed #10b981;
            background: rgba(16, 185, 129, 0.08);
            border-radius: 3px;
          }
          .ag-dom-label {
            position: fixed;
            pointer-events: none;
            display: none;
            background: #111827;
            color: #f9fafb;
            font: 600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            padding: 3px 7px;
            border-radius: 4px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.32);
            white-space: nowrap;
            max-width: 75vw;
            overflow: hidden;
            text-overflow: ellipsis;
          }
        </style>
        <div class="ag-dom-box ag-dom-selected" id="selectBox"></div>
        <div class="ag-dom-box ag-dom-hover" id="hoverBox"></div>
        <div class="ag-dom-label" id="hoverLabel"></div>
      `;
      document.documentElement.appendChild(host);
      this._host = host;
      this._shadow = shadow;
      this._hoverBox = shadow.getElementById("hoverBox");
      this._hoverLabel = shadow.getElementById("hoverLabel");
      this._selectBox = shadow.getElementById("selectBox");
    }

    _positionBox(boxEl, targetEl) {
      if (!boxEl) return;
      if (!targetEl || !targetEl.isConnected) {
        boxEl.style.display = "none";
        return;
      }
      const r = targetEl.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) {
        boxEl.style.display = "none";
        return;
      }
      boxEl.style.display = "block";
      boxEl.style.left = `${r.left}px`;
      boxEl.style.top = `${r.top}px`;
      boxEl.style.width = `${r.width}px`;
      boxEl.style.height = `${r.height}px`;
    }

    _updateSelectedOutline() {
      if (!this._selectBox) return;
      if (this.selectedEl && this.selectedEl.isConnected) {
        this._positionBox(this._selectBox, this.selectedEl);
      } else {
        this._selectBox.style.display = "none";
      }
    }

    startPicking() {
      if (this.picking) return;
      this._ensureOverlay();
      this.picking = true;
      document.addEventListener("mousemove", this._onMouseMove, true);
      document.addEventListener("click", this._onClick, true);
      document.addEventListener("keydown", this._onKeyDown, true);
      window.addEventListener("scroll", this._onScrollOrResize, true);
      window.addEventListener("resize", this._onScrollOrResize, true);
      document.documentElement.style.cursor = "crosshair";
      this._emit("picking", { picking: true });
    }

    stopPicking() {
      if (!this.picking) return;
      this.picking = false;
      this.hoveredEl = null;
      document.removeEventListener("mousemove", this._onMouseMove, true);
      document.removeEventListener("click", this._onClick, true);
      document.removeEventListener("keydown", this._onKeyDown, true);
      document.documentElement.style.cursor = "";
      if (this._hoverBox) this._hoverBox.style.display = "none";
      if (this._hoverLabel) this._hoverLabel.style.display = "none";
      this._emit("picking", { picking: false });
    }

    clearSelection() {
      this.selectedEl = null;
      if (this._selectBox) this._selectBox.style.display = "none";
      this._emit("select", { element: null, info: null });
    }

    selectElement(el) {
      if (!el || isIgnoredNode(el)) return null;
      this._ensureOverlay();
      this.selectedEl = el;
      this._updateSelectedOutline();
      window.addEventListener("scroll", this._onScrollOrResize, true);
      window.addEventListener("resize", this._onScrollOrResize, true);
      const info = describeElement(el);
      this._emit("select", { element: el, info });
      return info;
    }

    selectBySelector(selector) {
      if (!selector) return null;
      try {
        const el = document.querySelector(selector);
        if (el && !isIgnoredNode(el)) return this.selectElement(el);
      } catch {
        // invalid selector
      }
      return null;
    }

    navigateSelection(direction) {
      const el = this.selectedEl;
      if (!el || !el.isConnected) return null;
      let next = null;
      if (direction === "parent") {
        next = el.parentElement;
      } else if (direction === "child") {
        next = Array.from(el.children).find((c) => !isIgnoredNode(c)) || null;
      } else if (direction === "prev") {
        next = el.previousElementSibling;
        while (next && isIgnoredNode(next)) next = next.previousElementSibling;
      } else if (direction === "next") {
        next = el.nextElementSibling;
        while (next && isIgnoredNode(next)) next = next.nextElementSibling;
      }
      if (next && !isIgnoredNode(next) && next !== document.documentElement) {
        return this.selectElement(next);
      }
      return describeElement(el);
    }

    _pushUndo(entry) {
      this.undoStack.push(entry);
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
      this._emit("undoChanged", { count: this.undoStack.length });
    }

    applyInnerHtml(el, newHtml) {
      if (!el || isIgnoredNode(el)) throw new Error("No valid element selected.");
      const prevHtml = el.innerHTML;
      this._pushUndo({ type: "innerHTML", el, prevHtml });
      el.innerHTML = String(newHtml ?? "");
      this._updateSelectedOutline();
      const info = describeElement(el);
      this._emit("mutated", { element: el, info });
      return info;
    }

    applyOuterHtml(el, newHtml) {
      if (!el || isIgnoredNode(el) || !el.parentElement) {
        throw new Error("Cannot replace outerHTML of this element.");
      }
      const parent = el.parentElement;
      const index = Array.from(parent.children).indexOf(el);
      const prevOuter = el.outerHTML;
      const tpl = document.createElement("template");
      tpl.innerHTML = String(newHtml ?? "").trim();
      const replacement = tpl.content.firstElementChild;
      if (!replacement) {
        throw new Error("Replacement HTML must contain a valid root element.");
      }
      parent.replaceChild(replacement, el);
      this._pushUndo({ type: "outerHTML", parent, index, prevOuter, currentEl: replacement });
      if (this.selectedEl === el) this.selectedEl = replacement;
      this._updateSelectedOutline();
      const info = describeElement(replacement);
      this._emit("mutated", { element: replacement, info });
      return info;
    }

    applyInlineStyle(el, styleText) {
      if (!el || isIgnoredNode(el)) throw new Error("No valid element selected.");
      const prevStyle = el.getAttribute("style");
      this._pushUndo({ type: "attribute", el, name: "style", prevValue: prevStyle });
      const trimmed = String(styleText ?? "").trim();
      if (trimmed) el.setAttribute("style", trimmed);
      else el.removeAttribute("style");
      this._updateSelectedOutline();
      const info = describeElement(el);
      this._emit("mutated", { element: el, info });
      return info;
    }

    setAttribute(el, name, value) {
      if (!el || isIgnoredNode(el)) throw new Error("No valid element selected.");
      const attrName = String(name || "").trim();
      if (!attrName) throw new Error("Attribute name is required.");
      const prevValue = el.getAttribute(attrName);
      this._pushUndo({ type: "attribute", el, name: attrName, prevValue });
      if (value === null || value === undefined) el.removeAttribute(attrName);
      else el.setAttribute(attrName, String(value));
      this._updateSelectedOutline();
      const info = describeElement(el);
      this._emit("mutated", { element: el, info });
      return info;
    }

    insertAdjacentHtml(el, position, html) {
      if (!el || isIgnoredNode(el)) throw new Error("No valid element selected.");
      const allowed = new Set(["beforebegin", "afterbegin", "beforeend", "afterend"]);
      const pos = allowed.has(position) ? position : "beforeend";
      const targetParent = pos === "beforebegin" || pos === "afterend" ? el.parentElement : el;
      if (!targetParent) throw new Error("Target has no parent for insertion.");
      const prevHtml = targetParent.innerHTML;
      this._pushUndo({ type: "innerHTML", el: targetParent, prevHtml });
      el.insertAdjacentHTML(pos, String(html ?? ""));
      this._updateSelectedOutline();
      const info = describeElement(el);
      this._emit("mutated", { element: el, info });
      return info;
    }

    removeElement(el) {
      if (!el || isIgnoredNode(el) || !el.parentElement) {
        throw new Error("Cannot remove this element.");
      }
      const parent = el.parentElement;
      const prevHtml = parent.innerHTML;
      this._pushUndo({ type: "innerHTML", el: parent, prevHtml });
      el.remove();
      if (this.selectedEl === el) this.selectedEl = parent;
      this._updateSelectedOutline();
      const info = describeElement(parent);
      this._emit("mutated", { element: parent, info });
      return info;
    }

    undo() {
      const entry = this.undoStack.pop();
      if (!entry) return { ok: false, remaining: 0 };
      if (entry.type === "innerHTML" && entry.el?.isConnected) {
        entry.el.innerHTML = entry.prevHtml;
        this.selectedEl = entry.el;
      } else if (entry.type === "outerHTML" && entry.parent?.isConnected) {
        const tpl = document.createElement("template");
        tpl.innerHTML = entry.prevOuter;
        const restored = tpl.content.firstElementChild;
        if (restored && entry.currentEl?.isConnected) {
          entry.parent.replaceChild(restored, entry.currentEl);
          this.selectedEl = restored;
        }
      } else if (entry.type === "attribute" && entry.el?.isConnected) {
        if (entry.prevValue === null) entry.el.removeAttribute(entry.name);
        else entry.el.setAttribute(entry.name, entry.prevValue);
        this.selectedEl = entry.el;
      }
      this._updateSelectedOutline();
      const info = this.selectedEl ? describeElement(this.selectedEl) : null;
      this._emit("undoChanged", { count: this.undoStack.length });
      this._emit("mutated", { element: this.selectedEl, info });
      return { ok: true, remaining: this.undoStack.length, info };
    }

    getSelectedContext() {
      if (!this.selectedEl || !this.selectedEl.isConnected) return null;
      const info = describeElement(this.selectedEl, 3500);
      const liveCss = getLiveCss().trim();
      return {
        ...info,
        livePrototypeCss: liveCss ? liveCss.slice(0, 2500) : "",
      };
    }

    _onMouseMove(e) {
      if (!this.picking) return;
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (!target || isIgnoredNode(target)) {
        if (this._hoverBox) this._hoverBox.style.display = "none";
        if (this._hoverLabel) this._hoverLabel.style.display = "none";
        return;
      }
      this.hoveredEl = target;
      this._positionBox(this._hoverBox, target);
      if (this._hoverLabel) {
        const r = target.getBoundingClientRect();
        this._hoverLabel.textContent = `${getShortLabel(target)} · ${Math.round(r.width)}×${Math.round(r.height)}`;
        this._hoverLabel.style.display = "block";
        const top = r.top > 28 ? r.top - 26 : Math.min(window.innerHeight - 28, r.bottom + 6);
        const left = Math.max(6, Math.min(window.innerWidth - 220, r.left));
        this._hoverLabel.style.top = `${top}px`;
        this._hoverLabel.style.left = `${left}px`;
      }
    }

    _onClick(e) {
      if (!this.picking) return;
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (!target || isIgnoredNode(target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.stopPicking();
      this.selectElement(target);
    }

    _onKeyDown(e) {
      if (!this.picking) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.stopPicking();
      }
    }

    _onScrollOrResize() {
      this._updateSelectedOutline();
    }
  }

  const sharedInstance = new DomInspector();

  global.AntigravityDomInspector = {
    DomInspector,
    instance: sharedInstance,
    getUniqueSelector,
    describeElement,
    getLiveCss,
    setLiveCss,
    clearLiveCss,
    isIgnoredNode,
  };
})(typeof window !== "undefined" ? window : globalThis);
