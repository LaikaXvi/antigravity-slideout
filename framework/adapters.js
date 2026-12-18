/**
 * Pluggable transport adapters for Atmosphere Framework.
 * Includes a full Gemini Function Calling + Code Execution agent loop.
 */
(function (global) {
  "use strict";

  const registry = new Map();

  function register(name, adapter) {
    registry.set(name, adapter);
  }

  function get(name) {
    return registry.get(name) || registry.get("gemini");
  }

  async function crossOriginFetch(url, init, signal) {
    if (
      typeof chrome !== "undefined" &&
      chrome.runtime &&
      typeof chrome.runtime.sendMessage === "function" &&
      typeof document !== "undefined"
    ) {
      if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      let res = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          res = await chrome.runtime.sendMessage({
            type: "AG_PROXY_FETCH",
            url,
            method: init.method || "POST",
            headers: init.headers || {},
            body: init.body || null,
          });
          if (res && typeof res.status === "number") break;
        } catch (err) {
          if (/Extension context invalidated/i.test(String(err?.message || err || ""))) {
            throw new Error("Extension updated — refresh this tab to reconnect.");
          }
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 120));
      }
      if (!res || !res.ok) {
        throw new Error(res?.error || `HTTP ${res?.status || "error"}`);
      }
      return res;
    }

    const response = await fetch(url, { ...init, signal });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    return {
      ok: true,
      status: response.status,
      contentType: response.headers.get("content-type") || "",
      text,
    };
  }

  async function executeLocalTool(name, args, config, signal) {
    const base = (config.toolServerUrl || "http://127.0.0.1:8765").replace(/\/+$/, "");
    const headers = { "Content-Type": "application/json" };
    if (config.toolServerToken) {
      headers["Authorization"] = `Bearer ${config.toolServerToken}`;
    }
    const res = await crossOriginFetch(
      `${base}/tool`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name, args }),
      },
      signal
    );
    try {
      return JSON.parse(res.text);
    } catch {
      return { ok: true, output: res.text };
    }
  }

  function formatGeminiParts(parts) {
    const chunks = [];
    for (const part of parts) {
      if (part.text) {
        chunks.push(part.text);
      } else if (part.executableCode?.code) {
        const lang = (part.executableCode.language || "python").toLowerCase();
        chunks.push(`\`\`\`${lang}\n${part.executableCode.code}\n\`\`\``);
      } else if (part.codeExecutionResult?.output) {
        chunks.push(`\`\`\`output\n${part.codeExecutionResult.output.trim()}\n\`\`\``);
      }
    }
    return chunks.join("\n\n").trim();
  }

  function formatActionLabel(name, args = {}) {
    const custom = String(args?.toolAction || "").trim();
    if (custom) {
      return custom.endsWith("…") || custom.endsWith("...") ? custom : `${custom}…`;
    }
    const n = String(name || "").toLowerCase();
    const rawPath = args.path || args.Path || args.TargetFile || args.AbsolutePath || args.DirectoryPath || "";
    const base = rawPath ? String(rawPath).split(/[\\/]/).pop() : "";
    if (n === "web_search" || n === "search_web") {
      const q = String(args.query || "").trim().slice(0, 34);
      return q ? `Searching "${q}"…` : "Searching the web…";
    }
    if (n === "fetch_url" || n === "read_url_content") {
      const rawUrl = String(args.url || args.Url || "").trim();
      if (/^https?:\/\//i.test(rawUrl)) {
        try {
          const host = new URL(rawUrl).hostname.replace(/^www\./i, "");
          if (host) return `Reading ${host}…`;
        } catch {}
      }
      return "Reading web page…";
    }
    if (n === "read_page") return "Reading current page…";
    if (n === "query_dom") {
      const sel = String(args.selector || "").trim().slice(0, 28);
      return sel ? `Querying ${sel}…` : "Querying page DOM…";
    }
    if (n === "inspect_dom") {
      const sel = String(args.selector || "").trim().slice(0, 28);
      return sel ? `Inspecting ${sel}…` : "Inspecting page element…";
    }
    if (n === "edit_dom") return "Editing page DOM…";
    if (n === "undo_dom") return "Undoing page edit…";
    if (n === "inject_css") return "Applying page CSS…";
    if (n === "click_element") return `Clicking ${args.text || args.selector || "element"}…`;
    if (n === "type_text") return "Typing into page…";
    if (n === "scroll_page") return `Scrolling ${args.direction || "page"}…`;
    if (n === "navigate") return "Navigating…";
    if (n === "read_file" || n === "view_file" || n === "read_resource") {
      return base ? `Reading ${base}…` : "Reading file…";
    }
    if (n === "write_file" || n === "write_to_file" || n === "create_file") {
      return base ? `Writing ${base}…` : "Writing file…";
    }
    if (
      n === "edit_file" ||
      n === "replace_file_content" ||
      n === "multi_replace_file_content" ||
      n === "sed_file"
    ) {
      return base ? `Editing ${base}…` : "Editing file…";
    }
    if (n === "list_dir") return base ? `Listing ${base}…` : "Listing workspace…";
    if (n === "search_files" || n === "grep_search" || n === "find_by_name") {
      const q = String(args.query || args.Query || "").trim().slice(0, 28);
      if (q) return `Searching ${q}…`;
      return base ? `Searching ${base}…` : "Searching workspace…";
    }
    if (n === "run_python") return "Running Python…";
    if (n === "run_command") {
      const rawCmd = String(args.toolSummary || args.command || args.CommandLine || "").trim();
      const cmd = (rawCmd.split(/\r?\n/)[0] || "").trim().slice(0, 36);
      return cmd ? `Running ${cmd}…` : "Running command…";
    }
    if (n === "device_info") return "Checking device info…";
    if (n === "read_skill") {
      const skill = String(args.name || "").trim();
      return skill ? `Reading skill ${skill}…` : "Reading skill…";
    }
    if (n === "write_skill") {
      const skill = String(args.name || "").trim();
      return skill ? `Writing skill ${skill}…` : "Writing skill…";
    }
    if (n === "propose_learning") return "Creating learning proposal…";
    if (n === "update_plan" || n === "update_steps") return "Planning approach…";
    return n ? `Working on ${n.replace(/_/g, " ")}…` : "Working…";
  }

  function normalizeStepStatus(raw) {
    const s = String(raw || "pending").trim().toLowerCase();
    if (s === "in_progress" || s === "running" || s === "active") return "in_progress";
    if (s === "done" || s === "completed" || s === "skipped") return "done";
    if (s === "failed" || s === "error") return "failed";
    return "pending";
  }

  function normalizePlanSteps(rawSteps) {
    if (!Array.isArray(rawSteps)) return [];
    const out = [];
    for (const item of rawSteps.slice(0, 12)) {
      if (typeof item === "string") {
        const title = item.trim();
        if (title) out.push({ title, status: out.length === 0 ? "in_progress" : "pending" });
      } else if (item && typeof item === "object") {
        const title = String(item.title || item.label || "").trim();
        if (title) out.push({ title, status: normalizeStepStatus(item.status) });
      }
    }
    return out;
  }

  const DISCOVERY_TOOLS = new Set([
    "read_page",
    "query_dom",
    "inspect_dom",
    "list_dir",
    "read_file",
    "view_file",
    "search_files",
    "grep_search",
    "find_by_name",
    "device_info",
    "read_skill",
  ]);

  function stepTitleFromAction(name, args = {}) {
    const lbl = formatActionLabel(name, args).replace(/(?:\.\.\.|…)+$/, "").trim();
    return lbl
      .replace(/^Reading\b/i, "Read")
      .replace(/^Writing\b/i, "Write")
      .replace(/^Editing\b/i, "Edit")
      .replace(/^Listing\b/i, "List")
      .replace(/^Searching\b/i, "Search")
      .replace(/^Querying\b/i, "Query")
      .replace(/^Inspecting\b/i, "Inspect")
      .replace(/^Checking\b/i, "Check")
      .replace(/^Running\b/i, "Run")
      .replace(/^Clicking\b/i, "Click")
      .replace(/^Typing\b/i, "Type")
      .replace(/^Scrolling\b/i, "Scroll")
      .replace(/^Navigating\b/i, "Navigate")
      .replace(/^Applying\b/i, "Apply")
      .replace(/^Undoing\b/i, "Undo")
      .replace(/^Creating\b/i, "Create");
  }

  // 1. Google Gemini API adapter with multi-step tool calling
  register("gemini", {
    async send({
      messages,
      context,
      attachments,
      config,
      signal,
      onToolEvent,
      onPhaseEvent,
      onStepsEvent,
      onStatus,
      confirmTool,
    }) {
      if (!config.apiKey) {
        throw new Error("Enter your Gemini API key in Settings (gear icon).");
      }

      const toolsLib = global.AtmosphereTools;
      const model = encodeURIComponent(config.model || "gemini-2.5-flash");
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
        config.apiKey
      )}`;

      const functionDeclarations = [];
      if (toolsLib && config.enableBrowserTools) {
        functionDeclarations.push(...toolsLib.BROWSER_TOOL_DECLARATIONS);
      }
      if (toolsLib && config.enableLocalTools && config.toolServerUrl) {
        functionDeclarations.push(...toolsLib.LOCAL_TOOL_DECLARATIONS);
      }

      const tools = [];
      if (functionDeclarations.length) {
        if (toolsLib?.PLAN_TOOL_DECLARATIONS) {
          functionDeclarations.push(...toolsLib.PLAN_TOOL_DECLARATIONS);
        }
        tools.push({ functionDeclarations });
      } else if (config.enableCodeExecution) {
        tools.push({ codeExecution: {} });
      }

      const contents = messages.map((m, idx) => {
        let text = m.content || "";
        const parts = [];
        const isLastUser = idx === messages.length - 1 && m.role === "user";
        if (isLastUser && context) {
          let ctxBlock = `[Page context]\nTitle: ${context.title || ""}\nURL: ${context.url || ""}`;
          if (context.selection) {
            ctxBlock += `\nSelected text:\n${context.selection}`;
          }
          if (context.pageTextSnippet) {
            ctxBlock += `\nPage text excerpt:\n${context.pageTextSnippet}`;
          }
          if (context.domElement) {
            const d = context.domElement;
            ctxBlock += `\n\n[Inspected DOM element]\nSelector: ${d.selector || d.label || ""}`;
            if (d.rect) {
              ctxBlock += `\nDimensions: ${d.rect.width}x${d.rect.height} at (${d.rect.x}, ${d.rect.y})`;
            }
            if (d.computedStyles && Object.keys(d.computedStyles).length) {
              ctxBlock += `\nComputed styles: ${JSON.stringify(d.computedStyles)}`;
            }
            if (d.outerHTML) {
              ctxBlock += `\nHTML:\n\`\`\`html\n${d.outerHTML}\n\`\`\``;
            }
            if (d.livePrototypeCss) {
              ctxBlock += `\nLive prototype CSS:\n\`\`\`css\n${d.livePrototypeCss}\n\`\`\``;
            }
          }
          text = `${ctxBlock}\n\n[User message]\n${text}`;
        }
        if (isLastUser && Array.isArray(attachments) && attachments.length) {
          for (const att of attachments) {
            const mime = String(att.mimeType || "application/octet-stream").toLowerCase();
            const isInlineMedia =
              mime.startsWith("image/") ||
              mime.startsWith("audio/") ||
              mime.startsWith("video/") ||
              mime === "application/pdf";
            if (isInlineMedia && att.dataBase64) {
              parts.push({ inlineData: { mimeType: att.mimeType || mime, data: att.dataBase64 } });
            } else if (att.textContent) {
              parts.push({
                text: `[Attached file: ${att.name} (${att.mimeType || "text/plain"})]\n\`\`\`\n${att.textContent.slice(0, 32000)}\n\`\`\``,
              });
            } else if (att.dataBase64 && mime.startsWith("text/")) {
              try {
                const decoded = atob(att.dataBase64).slice(0, 32000);
                parts.push({ text: `[Attached file: ${att.name} (${mime})]\n\`\`\`\n${decoded}\n\`\`\`` });
              } catch {
                parts.push({ text: `[Attached file: ${att.name} (${mime}, ${att.size || 0} bytes)]` });
              }
            } else {
              parts.push({ text: `[Attached file: ${att.name} (${mime}, ${att.size || 0} bytes)]` });
            }
          }
        }
        parts.push({ text: text || "Please inspect the attached file(s)." });
        return {
          role: m.role === "assistant" ? "model" : "user",
          parts,
        };
      });

      let hasExplicitPlan = false;
      let autoSteps = [];
      let exploreStartedAt = 0;
      let didDiscovery = false;
      let didMutation = false;

      const finishExplorePhaseIfOpen = () => {
        if (exploreStartedAt > 0 && didDiscovery) {
          const dur = Math.max(0, Date.now() - exploreStartedAt);
          onPhaseEvent?.({
            id: "explore",
            status: "done",
            label: "Assessed tools & context",
            durationMs: dur,
          });
          exploreStartedAt = 0;
        }
      };

      const maxSteps = 8;
      for (let step = 0; step < maxSteps; step++) {
        if (signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }

        onStatus?.(step === 0 ? "Thinking…" : "Analyzing…");
        const body = { contents };
        if (tools.length) body.tools = tools;
        if (functionDeclarations.length) {
          body.systemInstruction = {
            parts: [
              {
                text:
                  "Follow systematic problem solving: only inspect workspace files when the user's request involves them (never list workspace files unprompted), for multi-step tasks (2+ actions) call update_plan to track progress across steps (pending, in_progress, done, skipped, failed), and do NOT paste raw console output into your chat reply — summarize results concisely in plain prose.",
              },
            ],
          };
        }

        const res = await crossOriginFetch(
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
          signal
        );

        const data = JSON.parse(res.text);
        const candidate = data.candidates?.[0];
        const parts = candidate?.content?.parts || [];
        const functionCalls = parts.filter((p) => p.functionCall);

        if (!functionCalls.length) {
          finishExplorePhaseIfOpen();
          if (!hasExplicitPlan && autoSteps.length >= 2) {
            autoSteps = autoSteps.map((s) =>
              s.status === "in_progress" || s.status === "pending" ? { ...s, status: "done" } : s
            );
            onStepsEvent?.(autoSteps);
          }
          const reply = formatGeminiParts(parts);
          if (!reply) {
            throw new Error(data.error?.message || "Empty response from Gemini API.");
          }
          return reply;
        }

        // Preserve model's tool-call turn in conversation history
        contents.push({ role: "model", parts });

        const responseParts = [];
        for (const callPart of functionCalls) {
          const { name, args = {} } = callPart.functionCall;
          if (toolsLib?.PLAN_TOOL_NAMES?.has(name) || name === "update_plan") {
            const norm = normalizePlanSteps(args.steps);
            if (norm.length) {
              hasExplicitPlan = true;
              onStatus?.("Planning approach…");
              onStepsEvent?.(norm);
              onPhaseEvent?.({
                id: "plan",
                status: "done",
                label: `Planned ${norm.length} steps`,
                durationMs: 0,
              });
            }
            responseParts.push({
              functionResponse: { name, response: { ok: true, stepsUpdated: norm.length } },
            });
            continue;
          }

          const isDiscovery = DISCOVERY_TOOLS.has(String(name || "").toLowerCase());
          if (isDiscovery && !didMutation && step === 0) {
            didDiscovery = true;
            if (!exploreStartedAt) {
              exploreStartedAt = Date.now();
              onStatus?.("Exploring options…");
              onPhaseEvent?.({
                id: "explore",
                status: "running",
                label: "Exploring context and options…",
                startedAt: exploreStartedAt,
              });
            }
          } else if (!isDiscovery) {
            didMutation = true;
            finishExplorePhaseIfOpen();
          }

          const isSensitive = toolsLib?.SENSITIVE_TOOLS?.has(name);
          const label = formatActionLabel(name, args);

          onStatus?.(label);
          onToolEvent?.({ status: "running", name, label, args });

          if (!hasExplicitPlan) {
            const sTitle = stepTitleFromAction(name, args);
            if (autoSteps.length === 1) {
              autoSteps.push({ title: sTitle, status: "in_progress" });
              autoSteps.push({ title: "Summarize result", status: "pending" });
              onStepsEvent?.(autoSteps.map((s) => ({ ...s })));
            } else if (autoSteps.length >= 2) {
              const sumIdx = autoSteps.findIndex((s) => /^Summarize/i.test(s.title));
              const insertAt = sumIdx >= 0 ? sumIdx : autoSteps.length;
              autoSteps.splice(insertAt, 0, { title: sTitle, status: "in_progress" });
              onStepsEvent?.(autoSteps.map((s) => ({ ...s })));
            } else {
              autoSteps.push({ title: sTitle, status: "done" });
            }
          }

          let result;
          if (isSensitive && !config.autoApproveTools && typeof confirmTool === "function") {
            const approved = await confirmTool({ name, args });
            if (!approved) {
              result = { ok: false, error: "User denied this tool call." };
              onToolEvent?.({ status: "denied", name, label, args, result });
              if (!hasExplicitPlan && autoSteps.length >= 2) {
                const cur = autoSteps.find((s) => s.status === "in_progress");
                if (cur) cur.status = "failed";
                onStepsEvent?.(autoSteps.map((s) => ({ ...s })));
              }
              responseParts.push({ functionResponse: { name, response: result } });
              continue;
            }
          }

          try {
            if (toolsLib?.BROWSER_TOOL_NAMES?.has(name)) {
              result = await toolsLib.executeBrowserTool(name, args);
            } else if (toolsLib?.LOCAL_TOOL_NAMES?.has(name)) {
              result = await executeLocalTool(name, args, config, signal);
            } else {
              result = { ok: false, error: `Unsupported tool: ${name}` };
            }
          } catch (err) {
            result = { ok: false, error: err.message || String(err) };
          }

          const stepStatus = result?.ok === false ? "error" : "done";
          onToolEvent?.({
            status: stepStatus,
            name,
            label,
            args,
            result,
          });
          if (!hasExplicitPlan && autoSteps.length >= 2) {
            const cur = autoSteps.find((s) => s.status === "in_progress");
            if (cur) {
              cur.status = stepStatus === "error" ? "failed" : "done";
              onStepsEvent?.(autoSteps.map((s) => ({ ...s })));
            }
          }
          responseParts.push({ functionResponse: { name, response: result } });
        }

        contents.push({ role: "user", parts: responseParts });
      }

      finishExplorePhaseIfOpen();
      return "Reached maximum tool steps (8) for a single turn. Ask me to continue if needed.";
    },
  });

  function buildRestoredHistoryPrefix(messages, maxMessages = 24, maxChars = 12000) {
    const prior = (messages || [])
      .slice(0, -1)
      .filter(
        (m) =>
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim() &&
          m.content.trim() !== "…" &&
          !m.isError
      )
      .slice(-maxMessages);
    if (!prior.length) return "";
    const chunks = [];
    let total = 0;
    for (let i = prior.length - 1; i >= 0; i--) {
      const m = prior[i];
      const role = m.role === "user" ? (m.senderName || "User") : "Assistant";
      let text = m.content.trim();
      if (text.length > 2500) {
        text = text.slice(0, 2500) + "… [truncated]";
      }
      const entry = `${role}: ${text}`;
      if (total + entry.length > maxChars && chunks.length) break;
      chunks.push(entry);
      total += entry.length;
    }
    chunks.reverse();
    if (!chunks.length) return "";
    return (
      "[Prior conversation history restored from slide-out]\n" +
      chunks.join("\n\n") +
      "\n\n[Current message]\n"
    );
  }

  async function getBridgeHealth(endpointUrl, token, signal) {
    if (!endpointUrl || !/\/chat\/?$/.test(endpointUrl)) return null;
    const healthUrl = endpointUrl.replace(/\/chat\/?$/, "/health");
    const headers = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    try {
      const res = await crossOriginFetch(healthUrl, { method: "GET", headers }, signal);
      return JSON.parse(res.text);
    } catch {
      return null;
    }
  }

  async function proxySseStream(url, init, signal, onChunk, onRetry) {
    if (
      typeof chrome === "undefined" ||
      !chrome.runtime ||
      typeof chrome.runtime.connect !== "function" ||
      typeof document === "undefined"
    ) {
      throw new Error("PORT_STREAM_UNAVAILABLE");
    }
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      let meta = { status: 200, contentType: "" };
      let fullText = "";
      let port;
      try {
        port = chrome.runtime.connect({ name: "ag-sse-stream" });
      } catch (err) {
        reject(err);
        return;
      }
      const cleanup = () => {
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
        }
        try {
          port.disconnect();
        } catch {}
      };
      const finishOk = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ...meta, text: fullText });
      };
      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => {
        try {
          port.postMessage({ type: "abort" });
        } catch {}
        const err = new Error("Aborted");
        err.name = "AbortError";
        finishErr(err);
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      port.onMessage.addListener((msg) => {
        if (settled || !msg) return;
        if (msg.type === "retry") {
          onRetry?.();
        } else if (msg.type === "meta") {
          meta = { status: msg.status || 200, contentType: msg.contentType || "" };
        } else if (msg.type === "chunk" && msg.chunk) {
          fullText += msg.chunk;
          if (meta.contentType.includes("text/event-stream")) {
            onChunk?.(msg.chunk);
          }
        } else if (msg.type === "end") {
          finishOk();
        } else if (msg.type === "aborted") {
          const err = new Error("Aborted");
          err.name = "AbortError";
          finishErr(err);
        } else if (msg.type === "error") {
          const streamErr = new Error(msg.error || `HTTP ${msg.status || "error"}`);
          streamErr.httpStatus = typeof msg.status === "number" ? msg.status : 0;
          finishErr(streamErr);
        }
      });
      port.onDisconnect.addListener(() => {
        if (!settled) {
          if (signal?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            finishErr(err);
          } else {
            finishErr(new Error("Stream port disconnected"));
          }
        }
      });
      port.postMessage({
        type: "start",
        url,
        method: init.method || "POST",
        headers: init.headers || {},
        body: init.body || null,
      });
    });
  }

  function isCloudflareTunnelDisconnect(errOrText, status = 0) {
    if (status === 530 || status === 502 || status === 503 || status === 504) return true;
    const msg = String(errOrText?.message || errOrText || "");
    return /HTTP\s*(?:530|502|503|504)\b|Error\s*1033|error-1033|Cloudflare Tunnel error|Failed to fetch|NetworkError|Load failed/i.test(
      msg
    );
  }

  function formatTunnelAwareError(err, endpointUrl = "") {
    const msg = String(err?.message || err || "Request failed");
    if (/HTTP\s*530\b|Error\s*1033|error-1033|Cloudflare Tunnel error/i.test(msg)) {
      return new Error(
        "Cloudflare Tunnel offline (Error 1033) — the host node's tunnel rotated or disconnected and auto-reconnect could not reach a live endpoint yet. Open Atmosphere on your phone, wait a few seconds, and retry."
      );
    }
    if (
      /Failed to fetch|NetworkError|Load failed/i.test(msg) &&
      /\.trycloudflare\.com\b/i.test(String(endpointUrl || ""))
    ) {
      return new Error(
        "Could not reach Atmosphere node (Quick Tunnel rotated after update or phone is offline) — open Atmosphere on your phone and retry in a few seconds."
      );
    }
    return err instanceof Error ? err : new Error(msg);
  }

  // 2. Custom HTTP JSON / SSE Endpoint adapter (streams SSE live when supported)
  register("http", {
    async send({
      messages,
      context,
      attachments,
      config,
      signal,
      conversationId,
      sender,
      isGroup,
      triggerAgent,
      onConversationId,
      onToken,
      onToolEvent,
      onPhaseEvent,
      onStepsEvent,
      onStatus,
      onRecoverEndpoint,
    }) {
      if (!config.endpointUrl) {
        throw new Error("Set an Endpoint URL in Settings first.");
      }
      let activeEndpoint = config.endpointUrl;
      const headers = {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      };
      if (config.apiKey) {
        headers["Authorization"] = `Bearer ${config.apiKey}`;
      }
      if (config.sessionToken) {
        headers["X-Atmosphere-Session"] = config.sessionToken;
      }

      let outboundMessages = messages;
      let healthCid = null;
      let reportedCid = null;
      const reportCid = (cid) => {
        if (cid && cid !== reportedCid) {
          reportedCid = cid;
          onConversationId?.(cid);
        }
      };

      if (messages.length > 1) {
        const health = await getBridgeHealth(activeEndpoint, config.apiKey, signal);
        if (health && health.ok) {
          healthCid = health.conversationId || null;
          const serverHandlesResume = Boolean(health.supportsHistoryResume);
          if (!serverHandlesResume && healthCid && healthCid !== conversationId) {
            const prefix = buildRestoredHistoryPrefix(messages);
            if (prefix) {
              outboundMessages = messages.map((m, idx) =>
                idx === messages.length - 1 ? { ...m, content: prefix + (m.content || "") } : m
              );
            }
          }
        }
      }

      const payload = JSON.stringify({
        model: config.model && config.model !== "default" ? config.model : undefined,
        conversationId: conversationId || undefined,
        sender: sender && sender.id ? sender : undefined,
        isGroup: isGroup ? true : undefined,
        triggerAgent: triggerAgent === false ? false : undefined,
        messages: outboundMessages,
        context,
        attachments:
          Array.isArray(attachments) && attachments.length
            ? attachments.map((a) => ({
                name: a.name,
                mimeType: a.mimeType,
                size: a.size,
                workspacePath: a.workspacePath || "",
                dataBase64: a.dataBase64 || "",
                textContent: a.textContent || "",
              }))
            : undefined,
      });

      const finalizeCid = async () => {
        if (reportedCid) return;
        if (healthCid) {
          reportCid(healthCid);
          return;
        }
        const health = await getBridgeHealth(activeEndpoint, config.apiKey, signal);
        if (health?.conversationId) {
          reportCid(health.conversationId);
        }
      };

      let acc = "";
      let finalReply = "";
      let sseBuf = "";
      let sawToolEvent = false;

      const processSseChunk = (chunkText) => {
        sseBuf += chunkText;
        const lines = sseBuf.split(/\r?\n/);
        sseBuf = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === "[DONE]") continue;
          try {
            const parsed = JSON.parse(raw);
            if (parsed.conversationId || parsed.conversation_id) {
              reportCid(parsed.conversationId || parsed.conversation_id);
            }
            if (parsed.status && typeof onStatus === "function") {
              onStatus(parsed.status);
            }
            if (Array.isArray(parsed.steps) && typeof onStepsEvent === "function") {
              onStepsEvent(normalizePlanSteps(parsed.steps));
            }
            if (parsed.phase && typeof parsed.phase === "object" && typeof onPhaseEvent === "function") {
              onPhaseEvent(parsed.phase);
            }
            if (Array.isArray(parsed.phases) && typeof onPhaseEvent === "function") {
              for (const p of parsed.phases) {
                if (p && typeof p === "object") onPhaseEvent(p);
              }
            }
            if (parsed.tool && typeof parsed.tool === "object" && typeof onToolEvent === "function") {
              sawToolEvent = true;
              const tObj = parsed.tool;
              onToolEvent({
                ...tObj,
                label: tObj.label || formatActionLabel(tObj.name, tObj.args || {}),
              });
            }
            const delta =
              parsed.delta || parsed.text || parsed.choices?.[0]?.delta?.content || "";
            if (delta) {
              acc += delta;
              onToken?.(delta);
            }
            if (parsed.reply) {
              finalReply = parsed.reply;
            }
          } catch {
            acc += raw;
            onToken?.(raw);
          }
        }
      };

      const applyJsonPayload = async (rawText) => {
        try {
          const data = JSON.parse(rawText);
          if (data.conversationId || data.conversation_id) {
            reportCid(data.conversationId || data.conversation_id);
          }
          if (Array.isArray(data.steps) && typeof onStepsEvent === "function") {
            onStepsEvent(normalizePlanSteps(data.steps));
          }
          if (Array.isArray(data.phases) && typeof onPhaseEvent === "function") {
            for (const p of data.phases) {
              if (p && typeof p === "object") onPhaseEvent(p);
            }
          }
          if (!sawToolEvent && Array.isArray(data.tools) && typeof onToolEvent === "function") {
            for (const t of data.tools) {
              onToolEvent({
                status: t.status || "done",
                name: t.name || "tool",
                label: t.label || formatActionLabel(t.name, t.args || {}),
                args: t.args || {},
                durationMs: typeof t.durationMs === "number" ? t.durationMs : undefined,
                output: t.output || undefined,
                result: t.result !== undefined ? t.result : t.output || undefined,
              });
            }
          }
          await finalizeCid();
          if (data.skippedAgent) return "";
          return (
            data.reply ||
            data.content ||
            data.text ||
            data.choices?.[0]?.message?.content ||
            JSON.stringify(data, null, 2)
          );
        } catch {
          await finalizeCid();
          return rawText;
        }
      };

      const executeAgainstEndpoint = async (endpointUrl) => {
        try {
          const isMixedContent =
            typeof window !== "undefined" &&
            window.location?.protocol === "https:" &&
            /^http:\/\//i.test(endpointUrl) &&
            !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(endpointUrl);
          if (isMixedContent) {
            throw new Error("MIXED_CONTENT_USE_PROXY");
          }
          let response = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt > 0) {
              onStatus?.("Reconnecting to node…");
              await new Promise((r) => setTimeout(r, 1500));
              if (signal?.aborted) {
                const err = new Error("Aborted");
                err.name = "AbortError";
                throw err;
              }
            }
            const res = await fetch(endpointUrl, {
              method: "POST",
              headers,
              body: payload,
              signal,
            });
            if (!res.ok) {
              const transient = res.status === 502 || res.status === 503 || res.status === 504;
              if (transient && attempt === 0) continue;
              const errText = await res.text();
              const httpErr = new Error(`HTTP ${res.status}: ${errText.slice(0, 240)}`);
              httpErr.httpStatus = res.status;
              throw httpErr;
            }
            response = res;
            break;
          }
          const ct = response.headers.get("content-type") || "";

          if (ct.includes("text/event-stream") && response.body) {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              processSseChunk(decoder.decode(value, { stream: true }));
            }
            const tail = decoder.decode();
            if (tail) processSseChunk(tail + "\n");
            await finalizeCid();
            return acc || finalReply || "(No response)";
          }

          const text = await response.text();
          return applyJsonPayload(text);
        } catch (directErr) {
          if (directErr.name === "AbortError") throw directErr;
          // If direct fetch received an explicit HTTP response (e.g. 530/1033, 401, 500),
          // or we are already inside an extension document (chrome-extension:// Side Panel) where
          // host_permissions apply directly without page CORS/CSP, skip redundant retries on the
          // dead URL and immediately trigger tunnel beacon recovery.
          if (
            (typeof directErr.httpStatus === "number" && directErr.httpStatus > 0) ||
            (typeof location !== "undefined" &&
              location.protocol === "chrome-extension:" &&
              isCloudflareTunnelDisconnect(directErr, directErr.httpStatus || 0))
          ) {
            throw directErr;
          }
          try {
            const streamed = await proxySseStream(
              endpointUrl,
              { method: "POST", headers, body: payload },
              signal,
              processSseChunk,
              () => onStatus?.("Reconnecting to node…")
            );
            if ((streamed.contentType || "").includes("text/event-stream")) {
              if (sseBuf.trim()) processSseChunk("\n");
              await finalizeCid();
              return acc || finalReply || "(No response)";
            }
            return applyJsonPayload(streamed.text || "");
          } catch (portErr) {
            if (portErr.name === "AbortError") throw portErr;
            if (isCloudflareTunnelDisconnect(portErr)) throw portErr;
            const res = await crossOriginFetch(
              endpointUrl,
              { method: "POST", headers: { ...headers, Accept: "application/json" }, body: payload },
              signal
            );
            return applyJsonPayload(res.text);
          }
        }
      };

      for (let recoveryPass = 0; recoveryPass < 2; recoveryPass++) {
        try {
          return await executeAgainstEndpoint(activeEndpoint);
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          const canRecover =
            recoveryPass === 0 &&
            !acc &&
            typeof onRecoverEndpoint === "function" &&
            isCloudflareTunnelDisconnect(err, err?.httpStatus || 0);
          if (canRecover) {
            onStatus?.("Tunnel interrupted — finding live node…");
            try {
              const rec = await onRecoverEndpoint(activeEndpoint, err);
              if (rec?.ok && rec.url) {
                activeEndpoint = rec.url;
                sseBuf = "";
                onStatus?.(
                  rec.changed
                    ? "Reconnected to updated node tunnel…"
                    : "Node tunnel restored — retrying…"
                );
                continue;
              }
            } catch {
              // fall through to clean error
            }
          }
          throw formatTunnelAwareError(err, activeEndpoint);
        }
      }
    },
  });

  // 3. Built-in Demo adapter
  register("demo", {
    async send({ messages, context, signal, onToken }) {
      const last = messages[messages.length - 1]?.content || "";
      const ctxNote = context
        ? `\n\nAttached page: **${context.title || "Untitled"}** (${context.url})`
        : "";
      const full = `Demo mode received: \`${last}\`${ctxNote}\n\nSwitch to **Google Gemini API** in Settings to use live chat and tools.`;
      const chunks = full.match(/.{1,14}/gs) || [full];
      for (const chunk of chunks) {
        if (signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        onToken?.(chunk);
        await new Promise((r) => setTimeout(r, 12));
      }
      return full;
    },
  });

  async function listGeminiModels(apiKey) {
    if (!apiKey) return [];
    const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(
      apiKey
    )}`;
    const res = await crossOriginFetch(url, { method: "GET", headers: {} });
    const data = JSON.parse(res.text);
    const models = Array.isArray(data.models) ? data.models : [];
    return models
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes("generateContent")
      )
      .map((m) => ({
        id: String(m.name || "").replace(/^models\//, ""),
        label: m.displayName || String(m.name || "").replace(/^models\//, ""),
      }))
      .filter((m) => m.id && !m.id.includes("embedding") && !m.id.includes("aqa"));
  }

  async function listBridgeModels(endpointUrl, token, sessionToken) {
    if (!endpointUrl) return [];
    const modelsUrl = endpointUrl.replace(/\/chat\/?$/, "/models");
    const headers = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (sessionToken) headers["X-Atmosphere-Session"] = sessionToken;
    const res = await crossOriginFetch(modelsUrl, { method: "GET", headers });
    const data = JSON.parse(res.text);
    return Array.isArray(data.models) ? data.models : [];
  }

  async function resetBridgeSession(endpointUrl, token, sessionToken) {
    if (!endpointUrl) return;
    const resetUrl = endpointUrl.replace(/\/chat\/?$/, "/reset");
    const headers = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (sessionToken) headers["X-Atmosphere-Session"] = sessionToken;
    await crossOriginFetch(resetUrl, { method: "POST", headers, body: "{}" });
  }

  global.AtmosphereAdapters = {
    register,
    get,
    formatActionLabel,
    normalizePlanSteps,
    listGeminiModels,
    listBridgeModels,
    resetBridgeSession,
  };
})(typeof window !== "undefined" ? window : globalThis);
