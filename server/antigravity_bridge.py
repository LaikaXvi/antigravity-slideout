#!/usr/bin/env python3
"""
Antigravity Slide-Out Persistent CLI Bridge Server (Google AI Ultra).
Keeps a single warm `agy --input-format stream-json --output-format stream-json`
process running in memory for fast, reliable, real-time SSE streaming with
live tool-call updates and Cloudflare-safe keep-alive heartbeats.

Usage:
  python server/antigravity_bridge.py --workspace "C:\\Users\\You\\Documents\\remote" --port 8766
"""

import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import os
import secrets
import shutil
import subprocess
import sys
from pathlib import Path

import uvicorn
from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route


def find_agy_binary(explicit: str | None = None) -> str:
    if explicit and Path(explicit).exists():
        return explicit
    found = shutil.which("agy")
    if found:
        return found
    local_app = os.environ.get("LOCALAPPDATA", "")
    win_default = Path(local_app) / "agy" / "bin" / "agy.exe"
    if win_default.exists():
        return str(win_default)
    raise FileNotFoundError(
        "Could not find `agy` CLI. Install it via: irm https://antigravity.google/cli/install.ps1 | iex"
    )


def format_tool_action(name: str, args: dict) -> str:
    args = args or {}
    n = (name or "").lower()
    raw_path = args.get("Path") or args.get("TargetFile") or args.get("path") or args.get("DirectoryPath") or ""
    base = Path(str(raw_path)).name if raw_path else ""

    if n in ("view_file", "read_file", "read_resource"):
        return f"Reading {base}" if base else "Reading file…"
    if n in ("write_to_file", "write_file"):
        return f"Writing {base}" if base else "Writing file…"
    if n in ("replace_file_content", "multi_replace_file_content", "edit_file", "sed_file"):
        return f"Editing {base}" if base else "Editing file…"
    if n == "run_command":
        summary = args.get("toolSummary") or args.get("CommandLine") or args.get("command") or ""
        short = str(summary).strip().splitlines()[0][:42] if summary else ""
        return f"Running {short}…" if short else "Running command…"
    if n in ("list_dir", "find_by_name", "grep_search"):
        return f"Searching {base}" if base else "Searching workspace…"
    if n == "search_web":
        q = str(args.get("query") or "").strip()[:36]
        return f'Searching "{q}"…' if q else "Searching the web…"
    if n == "read_url_content":
        return "Reading web page…"
    if n.startswith("browser_") or n in ("open_browser_url", "read_browser_page"):
        return "Operating browser…"
    label = n.replace("_", " ").strip()
    return f"Working on {label}…" if label else "Working…"


class PersistentAgyBridge:
    def __init__(
        self,
        agy_bin: str,
        workspace: str,
        token: str,
        mode: str = "default",
        skip_permissions: bool = False,
    ):
        self.agy_bin = agy_bin
        self.workspace = workspace
        self.token = token
        self.mode = mode
        self.skip_permissions = skip_permissions
        self.proc: asyncio.subprocess.Process | None = None
        self.stderr_task: asyncio.Task | None = None
        self.active_model: str | None = None
        self.conversation_id: str | None = None
        self.cached_models: list[dict] | None = None
        self.lock = asyncio.Lock()

    @staticmethod
    def _win_creationflags() -> int:
        if sys.platform != "win32":
            return 0
        return subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP

    async def _drain_stderr(self, stream: asyncio.StreamReader | None):
        if stream is None:
            return
        try:
            while True:
                line = await stream.readline()
                if not line:
                    break
        except asyncio.CancelledError:
            pass
        except Exception:
            pass

    async def list_models(self, force: bool = False) -> list[dict]:
        if self.cached_models is not None and not force:
            return self.cached_models
        proc = await asyncio.create_subprocess_exec(
            self.agy_bin,
            "models",
            cwd=self.workspace,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            creationflags=self._win_creationflags(),
        )
        stdout, _ = await proc.communicate()
        models = []
        for raw_line in stdout.decode("utf-8", errors="replace").splitlines():
            line = raw_line.strip()
            if "\t" not in line:
                continue
            model_id, label = line.split("\t", 1)
            model_id = model_id.strip()
            label = label.strip()
            if model_id and label:
                models.append({"id": model_id, "label": label})
        if models:
            self.cached_models = models
        return models

    async def close_process(self):
        if self.stderr_task is not None:
            self.stderr_task.cancel()
            try:
                await self.stderr_task
            except Exception:
                pass
            self.stderr_task = None
        if self.proc is not None:
            try:
                if self.proc.stdin and not self.proc.stdin.is_closing():
                    self.proc.stdin.close()
                if self.proc.returncode is None:
                    self.proc.terminate()
                    try:
                        await asyncio.wait_for(self.proc.wait(), timeout=3)
                    except asyncio.TimeoutError:
                        self.proc.kill()
            except Exception:
                pass
            finally:
                self.proc = None
                self.active_model = None
                self.conversation_id = None

    async def ensure_process(self, requested_model: str | None = None) -> asyncio.subprocess.Process:
        target = requested_model if (requested_model and requested_model != "default") else None
        if (
            self.proc is not None
            and self.proc.returncode is None
            and self.active_model == target
        ):
            return self.proc

        await self.close_process()
        cmd = [
            self.agy_bin,
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
        ]
        if self.mode and self.mode != "default":
            cmd.extend(["--mode", self.mode])
        if self.skip_permissions:
            cmd.append("--dangerously-skip-permissions")
        if target:
            cmd.extend(["--model", target])

        self.proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=self.workspace,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=self._win_creationflags(),
        )
        self.stderr_task = asyncio.create_task(self._drain_stderr(self.proc.stderr))
        self.active_model = target

        # Drain the initial "init" event so the process is warm and ready
        try:
            first_line = await asyncio.wait_for(self.proc.stdout.readline(), timeout=20)
            if first_line:
                line = first_line.decode("utf-8", errors="replace").strip()
                if line.startswith("{"):
                    ev = json.loads(line)
                    if ev.get("conversation_id"):
                        self.conversation_id = ev["conversation_id"]
        except Exception:
            pass

        return self.proc

    async def stream_turn(self, prompt: str, model: str | None = None):
        """Async generator yielding dict events: delta, tool, ping, done, error."""
        async with self.lock:
            proc = await self.ensure_process(model)
            if not proc.stdin or not proc.stdout:
                yield {"error": "agy process pipes unavailable"}
                return

            payload = json.dumps({"event": "user", "message": {"content": prompt}}) + "\n"
            proc.stdin.write(payload.encode("utf-8"))
            await proc.stdin.drain()
            yield {"status": "Thinking…"}

            deltas: list[str] = []
            tools_done: list[dict] = []
            final_response = ""
            result_error = ""
            usage = None

            while True:
                try:
                    raw_line = await asyncio.wait_for(proc.stdout.readline(), timeout=5.0)
                except asyncio.TimeoutError:
                    if proc.returncode is not None:
                        yield {"error": f"agy exited unexpectedly (code {proc.returncode})"}
                        await self.close_process()
                        return
                    yield {"ping": True}
                    continue

                if not raw_line:
                    # EOF — process died
                    await self.close_process()
                    break

                line = raw_line.decode("utf-8", errors="replace").strip()
                if not (line.startswith("{") and line.endswith("}")):
                    continue
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue

                if ev.get("conversation_id"):
                    self.conversation_id = ev["conversation_id"]

                ev_type = ev.get("event")
                if ev_type == "step_update":
                    su = ev.get("step_update") or {}
                    if su.get("conversation_id"):
                        self.conversation_id = su["conversation_id"]
                    if su.get("text_delta"):
                        chunk = su["text_delta"]
                        deltas.append(chunk)
                        yield {"delta": chunk}
                    if su.get("step_type") == "tool":
                        tinfo = su.get("tool_info") or {}
                        tname = su.get("tool_name") or tinfo.get("name") or "tool"
                        targs = tinfo.get("parameters") or {}
                        state = (su.get("state") or "").upper()
                        if state == "ACTIVE":
                            action_label = format_tool_action(tname, targs)
                            yield {"status": action_label}
                            yield {"tool": {"name": tname, "label": action_label, "args": targs, "status": "running"}}
                        elif state == "DONE":
                            toutput = str(tinfo.get("output") or "")
                            tool_obj = {
                                "name": tname,
                                "label": format_tool_action(tname, targs),
                                "args": targs,
                                "output": toutput[:2000],
                                "status": "done",
                            }
                            tools_done.append(tool_obj)
                            yield {"tool": tool_obj}
                            yield {"status": "Working…"}
                elif ev_type == "result":
                    res = ev.get("result") or {}
                    if res.get("conversation_id"):
                        self.conversation_id = res["conversation_id"]
                    if res.get("response"):
                        final_response = str(res["response"]).strip()
                    if res.get("error"):
                        result_error = str(res["error"]).strip()
                    if res.get("usage"):
                        usage = res["usage"]
                    break

            streamed_text = "".join(deltas).strip()
            reply = final_response or streamed_text
            if not reply and result_error:
                reply = f"Error: {result_error}"
            elif not reply and tools_done:
                summary = "\n".join(
                    f"- `{t['name']}`" + (f": {t['output'].splitlines()[-1][:140]}" if t["output"] else "")
                    for t in tools_done
                )
                reply = f"Completed tool calls:\n{summary}"
            elif not reply:
                reply = "(No text response returned.)"

            yield {
                "done": True,
                "reply": reply,
                "tools": tools_done,
                "conversationId": self.conversation_id,
                "usage": usage,
            }


def build_app(state: PersistentAgyBridge) -> Starlette:
    def check_auth(request: Request) -> bool:
        if not state.token:
            return True
        return request.headers.get("authorization", "") == f"Bearer {state.token}"

    async def health(_request: Request):
        return JSONResponse(
            {
                "ok": True,
                "backend": "agy-cli-persistent",
                "workspace": state.workspace,
                "warm": state.proc is not None and state.proc.returncode is None,
                "activeModel": state.active_model or "default",
                "conversationId": state.conversation_id,
            }
        )

    async def models(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        try:
            force = request.query_params.get("refresh") == "1"
            items = await state.list_models(force=force)
            return JSONResponse({"ok": True, "models": items})
        except Exception as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)

    async def reset(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        async with state.lock:
            await state.close_process()
        return JSONResponse({"ok": True})

    async def reload_agent(request: Request):
        """Restart the warm agy process to pick up newly registered MCP tools/plugins."""
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        async with state.lock:
            model = state.active_model
            await state.close_process()
            await state.ensure_process(model)
        return JSONResponse({"ok": True, "reloaded": True, "conversationId": state.conversation_id})

    async def chat(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "Invalid JSON body"}, status_code=400)

        messages = body.get("messages") or []
        context = body.get("context")
        model = body.get("model") or None
        if not messages:
            return JSONResponse({"ok": False, "error": "No messages provided"}, status_code=400)

        last_user = messages[-1].get("content", "")
        if context:
            prompt = (
                f"[Browser page context]\n"
                f"Title: {context.get('title', '')}\n"
                f"URL: {context.get('url', '')}\n"
                + (f"Selection:\n{context['selection']}\n" if context.get("selection") else "")
                + f"\n[User message]\n{last_user}"
            )
        else:
            prompt = last_user

        wants_sse = "text/event-stream" in request.headers.get("accept", "")

        if wants_sse:
            async def sse_gen():
                async for item in state.stream_turn(prompt, model=model):
                    if item.get("ping"):
                        yield ": keepalive\n\n"
                        continue
                    if item.get("error"):
                        yield f"data: {json.dumps({'delta': 'Error: ' + item['error']})}\n\n"
                        yield "data: [DONE]\n\n"
                        return
                    if item.get("done"):
                        yield f"data: {json.dumps({'reply': item['reply']})}\n\n"
                        yield "data: [DONE]\n\n"
                        return
                    yield f"data: {json.dumps(item)}\n\n"

            return StreamingResponse(
                sse_gen(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )

        final_item = None
        async for item in state.stream_turn(prompt, model=model):
            if item.get("error"):
                return JSONResponse({"ok": False, "error": item["error"]}, status_code=500)
            if item.get("done"):
                final_item = item
        if not final_item:
            return JSONResponse({"ok": False, "error": "No response"}, status_code=500)
        return JSONResponse(
            {
                "ok": True,
                "reply": final_item["reply"],
                "tools": final_item["tools"],
                "conversationId": final_item["conversationId"],
                "usage": final_item["usage"],
            }
        )

    @asynccontextmanager
    async def lifespan(_app: Starlette):
        # Pre-warm the agy process on startup so the first message is instant
        try:
            async with state.lock:
                await state.ensure_process()
        except Exception:
            pass
        yield
        await state.close_process()

    app = Starlette(
        routes=[
            Route("/health", health, methods=["GET"]),
            Route("/models", models, methods=["GET"]),
            Route("/reset", reset, methods=["POST"]),
            Route("/reload", reload_agent, methods=["POST"]),
            Route("/chat", chat, methods=["POST"]),
        ],
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "Accept"],
    )
    return app


def main():
    parser = argparse.ArgumentParser(description="Antigravity Slide-Out Persistent CLI Bridge")
    parser.add_argument("--workspace", default=os.getcwd(), help="Workspace directory")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8766, help="Port (default 8766)")
    parser.add_argument("--agy", default=None, help="Path to agy executable")
    parser.add_argument("--mode", default="default", help="agy mode (default, accept-edits, plan)")
    parser.add_argument(
        "--skip-permissions",
        action="store_true",
        help="Pass --dangerously-skip-permissions to agy for unattended bare-machine tool execution",
    )
    parser.add_argument("--token", default="", help="Bearer token (auto-generated if omitted)")
    args = parser.parse_args()

    agy_bin = find_agy_binary(args.agy)
    workspace = str(Path(args.workspace).resolve())
    token = args.token or secrets.token_urlsafe(24)

    print("Antigravity Slide-Out Persistent CLI Bridge (Google AI Ultra)")
    print(f"  agy:       {agy_bin}")
    print(f"  Endpoint:  http://{args.host}:{args.port}/chat")
    print(f"  Workspace: {workspace}")
    print(f"  Mode:      {args.mode}" + (" (skip-permissions)" if args.skip_permissions else ""))
    print(f"  Token:     {token}")

    state = PersistentAgyBridge(
        agy_bin=agy_bin,
        workspace=workspace,
        token=token,
        mode=args.mode,
        skip_permissions=args.skip_permissions,
    )
    app = build_app(state)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
