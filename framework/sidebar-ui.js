/**
 * Antigravity Slide-Out Sidebar UI Framework (Vanilla HTML/JS/CSS + Shadow DOM)
 * Includes tool-call cards, inline approval prompts, and GitHub update checking.
 */
(function (global) {
  "use strict";

  const UPDATE_REPO = "LaikaXvi/antigravity-slideout";

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderMarkdown(text) {
    const src = String(text || "");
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
          `<pre><code>${escapeHtml(code)}</code></pre></div>`;
        continue;
      }

      const blocks = part.trim().split(/\n{2,}/);
      for (const block of blocks) {
        if (!block.trim()) continue;
        const lines = block.split("\n");
        if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
          const items = lines
            .map((l) => `<li>${formatInline(l.replace(/^\s*[-*]\s+/, ""))}</li>`)
            .join("");
          html += `<ul>${items}</ul>`;
        } else {
          html += `<p>${lines.map(formatInline).join("<br>")}</p>`;
        }
      }
    }
    return html || "<p></p>";
  }

  function formatInline(line) {
    let out = escapeHtml(line);
    out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    out = out.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    );
    return out;
  }

  class SlideOutSidebar {
    constructor(options = {}) {
      this.options = options;
      this.storage = options.storage || createLocalStorageBridge();
      this.adapters = options.adapters || global.AntigravityAdapters;
      this.cssText = options.cssText || "";
      this.cssUrl = options.cssUrl || "";
      this.messages = [];
      this.config = {
        adapter: "gemini",
        endpointUrl: "http://localhost:8080/chat",
        apiKey: "",
        model: "gemini-2.5-flash",
        width: 430,
        enableBrowserTools: true,
        enableLocalTools: false,
        enableCodeExecution: false,
        autoApproveTools: false,
        toolServerUrl: "http://127.0.0.1:8765",
        toolServerToken: "",
      };
      this.includeContext = false;
      this.abortController = null;
      this.pendingConfirm = null;
      this.isOpen = false;
      this.hostEl = null;
      this.shadow = null;
      this.rootEl = null;
    }

    async mount(parent = document.documentElement) {
      if (this.hostEl) return;

      const saved = await this.storage.get(["agConfig", "agMessages"]);
      if (saved.agConfig) {
        this.config = { ...this.config, ...saved.agConfig };
        if (this.config.adapter === "antigravity-tab") {
          this.config.adapter = "gemini";
        }
      }
      if (Array.isArray(saved.agMessages)) {
        this.messages = saved.agMessages;
      }

      this.hostEl = document.createElement("div");
      this.hostEl.id = "antigravity-slideout-host";
      this.shadow = this.hostEl.attachShadow({ mode: "open" });

      if (this.cssUrl) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = this.cssUrl;
        this.shadow.appendChild(link);
      } else if (this.cssText) {
        const style = document.createElement("style");
        style.textContent = this.cssText;
        this.shadow.appendChild(style);
      }

      const wrapper = document.createElement("aside");
      wrapper.className = "ag-root";
      wrapper.style.setProperty("--ag-width", `${this.config.width}px`);
      wrapper.innerHTML = this._template();
      this.shadow.appendChild(wrapper);
      this.rootEl = wrapper;

      this._bindElements();
      this._bindEvents();
      this._syncSettingsUI();
      this._renderMessages();

      parent.appendChild(this.hostEl);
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
            <span class="ag-dot" aria-hidden="true"></span>
            <span>Antigravity</span>
            <span class="ag-badge" id="agAdapterBadge">gemini</span>
          </div>
          <div class="ag-header-actions">
            <button type="button" class="ag-icon-btn" id="agNewBtn" title="New chat" aria-label="New chat">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="5" x2="12" y2="19"></line>
                <line x1="5" y1="12" x2="19" y2="12"></line>
              </svg>
            </button>
            <button type="button" class="ag-icon-btn" id="agSettingsBtn" title="Settings & Tools" aria-label="Settings">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="3"></circle>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
              </svg>
            </button>
            <button type="button" class="ag-icon-btn" id="agCloseBtn" title="Close" aria-label="Close">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
        </header>

        <section class="ag-settings" id="agSettingsPanel" hidden>
          <div class="ag-field">
            <label for="agAdapterSelect">Backend Adapter</label>
            <select id="agAdapterSelect">
              <option value="gemini">Google Gemini API (Tools Enabled)</option>
              <option value="http">Custom HTTP JSON / SSE Endpoint</option>
              <option value="demo">Demo (local preview)</option>
            </select>
          </div>
          <div class="ag-field" id="agEndpointField">
            <label for="agEndpointInput">Endpoint URL</label>
            <input id="agEndpointInput" type="url" placeholder="http://localhost:8080/chat" />
          </div>
          <div class="ag-field" id="agModelField">
            <label for="agModelInput">Model</label>
            <input id="agModelInput" type="text" placeholder="gemini-2.5-flash" />
          </div>
          <div class="ag-field" id="agApiKeyField">
            <label for="agApiKeyInput">API Key</label>
            <input id="agApiKeyInput" type="password" placeholder="Paste your Gemini API key" />
          </div>

          <div class="ag-toggles" id="agToolsSection">
            <label class="ag-check">
              <input type="checkbox" id="agBrowserToolsCheck" />
              <span>Browser operation tools (read, click, type, scroll, navigate)</span>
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

          <div class="ag-settings-footer">
            <span class="ag-status-text" id="agSettingsStatus"></span>
            <button type="button" class="ag-btn ag-btn-primary" id="agSaveSettingsBtn">Save</button>
          </div>

          <div class="ag-update-row">
            <span id="agVersionLabel">v${escapeHtml(version)}</span>
            <button type="button" class="ag-btn" id="agCheckUpdateBtn">Check for updates</button>
          </div>
        </section>

        <div class="ag-messages" id="agMessages"></div>

        <div class="ag-confirm-bar" id="agConfirmBar" hidden>
          <div class="ag-confirm-title" id="agConfirmTitle">Allow tool call?</div>
          <div class="ag-tool-args" id="agConfirmArgs"></div>
          <div class="ag-confirm-actions">
            <button type="button" class="ag-btn" id="agDenyBtn">Deny</button>
            <button type="button" class="ag-btn ag-btn-primary" id="agAllowBtn">Allow</button>
          </div>
        </div>

        <footer class="ag-composer">
          <div class="ag-context-row">
            <button type="button" class="ag-chip" id="agContextChip" title="Attach current page title, URL, and selected text">
              <span>+ Attach page context</span>
            </button>
          </div>
          <div class="ag-input-box">
            <textarea
              id="agInput"
              class="ag-textarea"
              rows="1"
              placeholder="Ask anything… (Enter to send)"
            ></textarea>
            <button type="button" id="agSendBtn" class="ag-send-btn" title="Send" aria-label="Send">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="22" y1="2" x2="11" y2="13"></line>
                <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
              </svg>
            </button>
          </div>
        </footer>
      `;
    }

    _bindElements() {
      const $ = (sel) => this.rootEl.querySelector(sel);
      this.els = {
        resizeHandle: $(".ag-resize-handle"),
        badge: $("#agAdapterBadge"),
        newBtn: $("#agNewBtn"),
        settingsBtn: $("#agSettingsBtn"),
        closeBtn: $("#agCloseBtn"),
        settingsPanel: $("#agSettingsPanel"),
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
        messages: $("#agMessages"),
        confirmBar: $("#agConfirmBar"),
        confirmTitle: $("#agConfirmTitle"),
        confirmArgs: $("#agConfirmArgs"),
        denyBtn: $("#agDenyBtn"),
        allowBtn: $("#agAllowBtn"),
        contextChip: $("#agContextChip"),
        input: $("#agInput"),
        sendBtn: $("#agSendBtn"),
      };
    }

    _bindEvents() {
      const { els } = this;

      els.closeBtn.addEventListener("click", () => this.close());
      els.newBtn.addEventListener("click", () => this.clearChat());

      els.settingsBtn.addEventListener("click", () => {
        const opening = els.settingsPanel.hidden;
        els.settingsPanel.hidden = !opening;
        els.settingsBtn.classList.toggle("ag-active", opening);
        els.settingsStatus.textContent = "";
      });

      els.adapterSelect.addEventListener("change", () => this._updateFieldVisibility());
      els.localToolsCheck.addEventListener("change", () => this._updateFieldVisibility());

      els.saveSettingsBtn.addEventListener("click", async () => {
        this.config.adapter = els.adapterSelect.value;
        this.config.endpointUrl = els.endpointInput.value.trim();
        this.config.model = els.modelInput.value.trim() || "gemini-2.5-flash";
        this.config.apiKey = els.apiKeyInput.value.trim();
        this.config.enableBrowserTools = els.browserToolsCheck.checked;
        this.config.enableLocalTools = els.localToolsCheck.checked;
        this.config.enableCodeExecution = els.codeExecCheck.checked;
        this.config.autoApproveTools = els.autoApproveCheck.checked;
        this.config.toolServerUrl = els.toolServerUrlInput.value.trim() || "http://127.0.0.1:8765";
        this.config.toolServerToken = els.toolServerTokenInput.value.trim();
        await this.storage.set({ agConfig: this.config });
        this._syncSettingsUI();
        els.settingsStatus.textContent = "Saved";
        els.settingsStatus.classList.remove("ag-error");
      });

      els.checkUpdateBtn.addEventListener("click", () => this._checkForUpdates());

      els.allowBtn.addEventListener("click", () => this._resolveConfirm(true));
      els.denyBtn.addEventListener("click", () => this._resolveConfirm(false));

      els.contextChip.addEventListener("click", () => {
        this.includeContext = !this.includeContext;
        els.contextChip.classList.toggle("ag-chip-on", this.includeContext);
        els.contextChip.textContent = this.includeContext
          ? "✓ Page context attached"
          : "+ Attach page context";
      });

      els.input.addEventListener("input", () => {
        els.input.style.height = "auto";
        els.input.style.height = `${Math.min(140, els.input.scrollHeight)}px`;
      });

      els.input.addEventListener("keydown", (e) => {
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
        const btn = e.target.closest(".ag-copy-btn");
        if (!btn) return;
        const code = btn.closest(".ag-code-wrap")?.querySelector("code")?.textContent || "";
        navigator.clipboard?.writeText(code).then(() => {
          btn.textContent = "Copied";
          setTimeout(() => (btn.textContent = "Copy"), 1200);
        });
      });

      els.resizeHandle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.rootEl.classList.add("ag-resizing");
        const onMove = (ev) => {
          const nextWidth = Math.max(320, Math.min(760, window.innerWidth - ev.clientX));
          this.config.width = nextWidth;
          this.rootEl.style.setProperty("--ag-width", `${nextWidth}px`);
        };
        const onUp = () => {
          this.rootEl.classList.remove("ag-resizing");
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this.storage.set({ agConfig: this.config });
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    }

    async _checkForUpdates() {
      const { versionLabel } = this.els;
      const current =
        typeof chrome !== "undefined" && chrome.runtime?.getManifest
          ? chrome.runtime.getManifest().version
          : "0.0.0";
      versionLabel.textContent = "Checking…";
      try {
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
      els.toolServerUrlInput.value = config.toolServerUrl;
      els.toolServerTokenInput.value = config.toolServerToken;
      els.badge.textContent = config.adapter;
      this._updateFieldVisibility();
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
    }

    open() {
      if (!this.rootEl) return;
      this.isOpen = true;
      this.rootEl.classList.add("ag-open");
      setTimeout(() => this.els.input.focus(), 180);
    }

    close() {
      if (!this.rootEl) return;
      this.isOpen = false;
      this.rootEl.classList.remove("ag-open");
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    async clearChat() {
      this._resolveConfirm(false);
      if (this.abortController) this.abortController.abort();
      this.messages = [];
      await this.storage.set({ agMessages: [] });
      this._renderMessages();
    }

    _collectPageContext() {
      if (!this.includeContext) return null;
      const selection = window.getSelection ? String(window.getSelection()).trim() : "";
      return {
        title: document.title || "",
        url: location.href || "",
        selection: selection.slice(0, 4000),
      };
    }

    _renderMessages() {
      const box = this.els.messages;
      if (!this.messages.length) {
        box.innerHTML = `
          <div class="ag-empty">
            <h2>Antigravity Slide-Out</h2>
            <p>Browser tools are ready. Open Settings (gear icon) to enter your Gemini API key or connect the local file &amp; code execution server.</p>
          </div>`;
        return;
      }

      box.innerHTML = "";
      for (const msg of this.messages) {
        const row = document.createElement("div");
        row.className = `ag-msg ag-msg-${msg.role}${msg.isError ? " ag-msg-error" : ""}`;
        const bubble = document.createElement("div");
        bubble.className = "ag-bubble";

        if (msg.role === "user") {
          bubble.textContent = msg.content;
        } else {
          let toolsHtml = "";
          if (Array.isArray(msg.tools) && msg.tools.length) {
            toolsHtml =
              `<div class="ag-tool-list">` +
              msg.tools
                .map(
                  (t) =>
                    `<div class="ag-tool-card">` +
                    `<div class="ag-tool-head"><span>${escapeHtml(t.name)}</span>` +
                    `<span class="ag-tool-state ag-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span></div>` +
                    `<div class="ag-tool-args">${escapeHtml(JSON.stringify(t.args || {}))}</div>` +
                    `</div>`
                )
                .join("") +
              `</div>`;
          }
          bubble.innerHTML = toolsHtml + renderMarkdown(msg.content);
        }
        row.appendChild(bubble);
        box.appendChild(row);
      }
      box.scrollTop = box.scrollHeight;
    }

    _setStreaming(active) {
      const btn = this.els.sendBtn;
      btn.classList.toggle("ag-stop", active);
      btn.title = active ? "Stop" : "Send";
      btn.innerHTML = active
        ? `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>`
        : `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>`;
    }

    async send() {
      const text = this.els.input.value.trim();
      if (!text || this.abortController) return;

      this.els.input.value = "";
      this.els.input.style.height = "auto";

      const context = this._collectPageContext();
      this.messages.push({ role: "user", content: text });
      const assistantMsg = { role: "assistant", content: "…", tools: [] };
      this.messages.push(assistantMsg);
      this._renderMessages();

      this.abortController = new AbortController();
      this._setStreaming(true);

      try {
        const adapter = this.adapters.get(this.config.adapter);
        let started = false;
        const reply = await adapter.send({
          messages: this.messages.slice(0, -1),
          context,
          config: this.config,
          signal: this.abortController.signal,
          onToken: (chunk) => {
            if (!started) {
              assistantMsg.content = "";
              started = true;
            }
            assistantMsg.content += chunk;
            this._renderMessages();
          },
          onToolEvent: (ev) => {
            const idx = assistantMsg.tools.findIndex(
              (t) => t.name === ev.name && t.status === "running"
            );
            if (idx !== -1 && ev.status !== "running") {
              assistantMsg.tools[idx] = ev;
            } else {
              assistantMsg.tools.push(ev);
            }
            this._renderMessages();
          },
          confirmTool: (call) => this._confirmTool(call),
        });
        if (!started && typeof reply === "string") {
          assistantMsg.content = reply;
        }
      } catch (err) {
        if (err.name === "AbortError") {
          assistantMsg.content = assistantMsg.content === "…" ? "(Stopped)" : assistantMsg.content;
        } else {
          assistantMsg.content = `Error: ${err.message || String(err)}`;
          assistantMsg.isError = true;
        }
      } finally {
        this._resolveConfirm(false);
        this.abortController = null;
        this._setStreaming(false);
        this._renderMessages();
        await this.storage.set({ agMessages: this.messages.slice(-50) });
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

  global.AntigravitySlideOut = { SlideOutSidebar, renderMarkdown };
})(typeof window !== "undefined" ? window : globalThis);
