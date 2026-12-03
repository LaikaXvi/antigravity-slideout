#!/usr/bin/env python3
"""
Antigravity Slide-Out CLI Bridge Server.
Wraps the official `agy` CLI (`agy -p --output-format json`) so the browser
slide-out uses your signed-in Google AI Ultra subscription directly (including
Gemini 4 Neon, Orchestrator, Claude, and native file/code tools) with zero
separate Gemini API key required.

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
from pathlib import Path

import uvicorn
from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse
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


class AgyBridgeState:
    def __init__(self, agy_bin: str, workspace: str, token: str, mode: str):
        self.agy_bin = agy_bin
        self.workspace = workspace
        self.token = token
        self.mode = mode
        self.conversation_id: str | None = None
        self.cached_models: list[dict] | None = None
        self.lock = asyncio.Lock()

    async def list_models(self, force: bool = False) -> list[dict]:
        if self.cached_models is not None and not force:
            return self.cached_models
        proc = await asyncio.create_subprocess_exec(
            self.agy_bin,
            "models",
            cwd=self.workspace,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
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

    async def run_prompt(self, prompt: str, model: str | None = None) -> dict:
        cmd = [
            self.agy_bin,
            "-p",
            prompt,
            "--output-format",
            "stream-json",
        ]
        if self.mode and self.mode != "default":
            cmd.extend(["--mode", self.mode])
        if self.conversation_id:
            cmd.extend(["--conversation", self.conversation_id])
        if model and model != "default":
            cmd.extend(["--model", model])

        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=self.workspace,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await proc.communicate()
        out_text = stdout.decode("utf-8", errors="replace").strip()
        err_text = stderr.decode("utf-8", errors="replace").strip()

        deltas: list[str] = []
        final_response = ""
        result_error = ""
        usage = None
        tools_done: list[dict] = []

        for raw_line in out_text.splitlines():
            line = raw_line.strip()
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
                    deltas.append(su["text_delta"])
                if su.get("step_type") == "tool" and su.get("state") == "DONE":
                    tinfo = su.get("tool_info") or {}
                    tname = su.get("tool_name") or tinfo.get("name") or "tool"
                    targs = tinfo.get("parameters") or {}
                    toutput = str(tinfo.get("output") or "")
                    tools_done.append(
                        {
                            "name": tname,
                            "args": targs,
                            "output": toutput[:2000],
                            "status": "done",
                        }
                    )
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

        if proc.returncode != 0 and not final_response and not deltas:
            raise RuntimeError(result_error or err_text or out_text or f"agy exited with code {proc.returncode}")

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
            reply = "(No text response returned — try rephrasing or starting a new conversation.)"

        return {
            "reply": reply,
            "tools": tools_done,
            "conversationId": self.conversation_id,
            "usage": usage,
        }


def build_app(state: AgyBridgeState) -> Starlette:
    def check_auth(request: Request) -> bool:
        if not state.token:
            return True
        return request.headers.get("authorization", "") == f"Bearer {state.token}"

    async def health(_request: Request):
        return JSONResponse(
            {
                "ok": True,
                "backend": "agy-cli",
                "workspace": state.workspace,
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
            state.conversation_id = None
        return JSONResponse({"ok": True})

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
                + (
                    f"Selection:\n{context['selection']}\n"
                    if context.get("selection")
                    else ""
                )
                + f"\n[User message]\n{last_user}"
            )
        else:
            prompt = last_user

        async with state.lock:
            try:
                result = await state.run_prompt(prompt, model=model)
                return JSONResponse({"ok": True, **result})
            except Exception as exc:
                return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)

    @asynccontextmanager
    async def lifespan(_app: Starlette):
        yield

    app = Starlette(
        routes=[
            Route("/health", health, methods=["GET"]),
            Route("/models", models, methods=["GET"]),
            Route("/reset", reset, methods=["POST"]),
            Route("/chat", chat, methods=["POST"]),
        ],
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization"],
    )
    return app


def main():
    parser = argparse.ArgumentParser(description="Antigravity Slide-Out CLI Bridge (AI Ultra)")
    parser.add_argument("--workspace", default=os.getcwd(), help="Workspace directory")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8766, help="Port (default 8766)")
    parser.add_argument("--mode", default="default", help="Optional agy execution mode (default, accept-edits, plan)")
    parser.add_argument("--agy", default=None, help="Path to agy executable")
    parser.add_argument("--token", default="", help="Bearer token (auto-generated if omitted)")
    args = parser.parse_args()

    agy_bin = find_agy_binary(args.agy)
    workspace = str(Path(args.workspace).resolve())
    token = args.token or secrets.token_urlsafe(24)

    print("Antigravity Slide-Out CLI Bridge (Google AI Ultra)")
    print(f"  agy:       {agy_bin}")
    print(f"  Endpoint:  http://{args.host}:{args.port}/chat")
    print(f"  Workspace: {workspace}")
    print(f"  Token:     {token}")

    state = AgyBridgeState(agy_bin=agy_bin, workspace=workspace, token=token, mode=args.mode)
    app = build_app(state)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
