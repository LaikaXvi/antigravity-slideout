/**
 * Pluggable transport adapters for Antigravity Slide-Out Framework.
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
      location.protocol !== "chrome-extension:"
    ) {
      if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      const res = await chrome.runtime.sendMessage({
        type: "AG_PROXY_FETCH",
        url,
        method: init.method || "POST",
        headers: init.headers || {},
        body: init.body || null,
      });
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
    const n = String(name || "").toLowerCase();
    const rawPath = args.path || args.Path || args.TargetFile || "";
    const base = rawPath ? String(rawPath).split(/[\\/]/).pop() : "";
    if (n === "read_page") return "Reading current page…";
    if (n === "click_element") return `Clicking ${args.text || args.selector || "element"}…`;
    if (n === "type_text") return "Typing into page…";
    if (n === "scroll_page") return `Scrolling ${args.direction || "page"}…`;
    if (n === "navigate") return "Navigating…";
    if (n === "read_file" || n === "view_file") return base ? `Reading ${base}…` : "Reading file…";
    if (n === "write_file" || n === "write_to_file") return base ? `Writing ${base}…` : "Writing file…";
    if (n === "edit_file" || n === "replace_file_content") return base ? `Editing ${base}…` : "Editing file…";
    if (n === "list_dir") return base ? `Listing ${base}…` : "Listing workspace…";
    if (n === "run_command") {
      const cmd = String(args.command || args.CommandLine || "").trim().slice(0, 36);
      return cmd ? `Running ${cmd}…` : "Running command…";
    }
    return n ? `Working on ${n.replace(/_/g, " ")}…` : "Working…";
  }

  // 1. Google Gemini API adapter with multi-step tool calling
  register("gemini", {
    async send({ messages, context, attachments, config, signal, onToolEvent, onStatus, confirmTool }) {
      if (!config.apiKey) {
        throw new Error("Enter your Gemini API key in Settings (gear icon).");
      }

      const toolsLib = global.AntigravityTools;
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

      const maxSteps = 8;
      for (let step = 0; step < maxSteps; step++) {
        if (signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }

        onStatus?.(step === 0 ? "Thinking…" : "Working…");
        const body = { contents };
        if (tools.length) body.tools = tools;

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
          const isSensitive = toolsLib?.SENSITIVE_TOOLS?.has(name);
          const label = formatActionLabel(name, args);

          onStatus?.(label);
          onToolEvent?.({ status: "running", name, label, args });

          let result;
          if (isSensitive && !config.autoApproveTools && typeof confirmTool === "function") {
            const approved = await confirmTool({ name, args });
            if (!approved) {
              result = { ok: false, error: "User denied this tool call." };
              onToolEvent?.({ status: "denied", name, args, result });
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

          onToolEvent?.({
            status: result?.ok === false ? "error" : "done",
            name,
            args,
            result,
          });
          responseParts.push({ functionResponse: { name, response: result } });
        }

        contents.push({ role: "user", parts: responseParts });
      }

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
      const response = await fetch(healthUrl, { method: "GET", headers, signal });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      try {
        const res = await crossOriginFetch(healthUrl, { method: "GET", headers }, signal);
        return JSON.parse(res.text);
      } catch {
        return null;
      }
    }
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
      onStatus,
    }) {
      if (!config.endpointUrl) {
        throw new Error("Set an Endpoint URL in Settings first.");
      }
      const headers = {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      };
      if (config.apiKey) {
        headers["Authorization"] = `Bearer ${config.apiKey}`;
      }
      if (config.sessionToken) {
        headers["X-AG-Session"] = config.sessionToken;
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
        const health = await getBridgeHealth(config.endpointUrl, config.apiKey, signal);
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
        const health = await getBridgeHealth(config.endpointUrl, config.apiKey, signal);
        if (health?.conversationId) {
          reportCid(health.conversationId);
        }
      };

      // Prefer direct streaming fetch (bridge sends Access-Control-Allow-Origin: *)
      // so tokens and tool cards render live in real time without waiting for EOF.
      // Skip direct fetch immediately on https -> http mixed content (browsers always block it),
      // and only retry with "Reconnecting to node…" on transient 502-504 responses — deterministic
      // TypeError blocks (CSP / PNA / Mixed Content) should fall through to crossOriginFetch right away.
      try {
        const isMixedContent =
          typeof window !== "undefined" &&
          window.location?.protocol === "https:" &&
          /^http:\/\//i.test(config.endpointUrl) &&
          !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(config.endpointUrl);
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
          try {
            const res = await fetch(config.endpointUrl, {
              method: "POST",
              headers,
              body: payload,
              signal,
            });
            if (!res.ok) {
              const transient = res.status === 502 || res.status === 503 || res.status === 504;
              if (transient && attempt === 0) continue;
              const errText = await res.text();
              throw new Error(`HTTP ${res.status}: ${errText.slice(0, 240)}`);
            }
            response = res;
            break;
          } catch (attemptErr) {
            if (attemptErr.name === "AbortError") throw attemptErr;
            // Let CSP / Mixed Content / PNA TypeErrors fall straight through to crossOriginFetch
            // instead of flashing "Reconnecting to node…" and sleeping 1.5s on every message.
            throw attemptErr;
          }
        }
        const ct = response.headers.get("content-type") || "";

        if (ct.includes("text/event-stream") && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          let acc = "";
          let finalReply = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || "";
            for (const line of lines) {
              if (!line.startsWith("data:")) continue;
              const raw = line.slice(5).trim();
              if (!raw || raw === "[DONE]") continue;
              try {
                const parsed = JSON.parse(raw);
                if (parsed.conversationId) {
                  reportCid(parsed.conversationId);
                }
                if (parsed.status && typeof onStatus === "function") {
                  onStatus(parsed.status);
                }
                if (parsed.tool && typeof onToolEvent === "function") {
                  onToolEvent(parsed.tool);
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
          }
          await finalizeCid();
          return acc || finalReply || "(No response)";
        }

        const text = await response.text();
        try {
          const data = JSON.parse(text);
          if (data.conversationId) {
            reportCid(data.conversationId);
          }
          if (Array.isArray(data.tools) && typeof onToolEvent === "function") {
            for (const t of data.tools) {
              onToolEvent({
                status: t.status || "done",
                name: t.name || "tool",
                args: t.args || {},
                result: t.output || undefined,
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
          return text;
        }
      } catch (directErr) {
        if (directErr.name === "AbortError") throw directErr;
        // Fallback to background proxy fetch if host page CSP blocks direct fetch
        const res = await crossOriginFetch(
          config.endpointUrl,
          { method: "POST", headers: { ...headers, Accept: "application/json" }, body: payload },
          signal
        );
        try {
          const data = JSON.parse(res.text);
          if (data.conversationId) {
            reportCid(data.conversationId);
          }
          if (Array.isArray(data.tools) && typeof onToolEvent === "function") {
            for (const t of data.tools) {
              onToolEvent({
                status: t.status || "done",
                name: t.name || "tool",
                args: t.args || {},
                result: t.output || undefined,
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
          return res.text;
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
    if (sessionToken) headers["X-AG-Session"] = sessionToken;
    const res = await crossOriginFetch(modelsUrl, { method: "GET", headers });
    const data = JSON.parse(res.text);
    return Array.isArray(data.models) ? data.models : [];
  }

  async function resetBridgeSession(endpointUrl, token, sessionToken) {
    if (!endpointUrl) return;
    const resetUrl = endpointUrl.replace(/\/chat\/?$/, "/reset");
    const headers = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (sessionToken) headers["X-AG-Session"] = sessionToken;
    await crossOriginFetch(resetUrl, { method: "POST", headers, body: "{}" });
  }

  global.AntigravityAdapters = {
    register,
    get,
    listGeminiModels,
    listBridgeModels,
    resetBridgeSession,
  };
})(typeof window !== "undefined" ? window : globalThis);
