#!/usr/bin/env python3
"""
Antigravity Slide-Out HTTP/SSE Bridge Server.
Wraps the official `google-antigravity` Python SDK (`Agent`) so the browser
slide-out can talk directly to a real Antigravity agent (with native file editing,
code execution, and subagent capabilities) without needing a separate Gemini API key.

Usage:
  python server/antigravity_bridge.py --workspace "C:\\Users\\You\\Documents\\remote" --port 8766
"""

import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import os
import secrets
from pathlib import Path

import uvicorn
from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

from google.antigravity import Agent, CapabilitiesConfig, LocalAgentConfig


class BridgeState:
    def __init__(self, workspace: str, default_model: str | None, token: str):
        self.workspace = workspace
        self.default_model = default_model
        self.token = token
        self.agent: Agent | None = None
        self.active_model: str | None = None
        self.lock = asyncio.Lock()

    async def ensure_agent(self, requested_model: str | None = None) -> Agent:
        target_model = requested_model or self.default_model
        if self.agent is not None and self.active_model == target_model:
            return self.agent

        await self.close_agent()
        kwargs = {
            "workspaces": [self.workspace],
            "capabilities": CapabilitiesConfig(),
        }
        if target_model and target_model != "default":
            kwargs["model"] = target_model

        config = LocalAgentConfig(**kwargs)
        agent = Agent(config)
        await agent.__aenter__()
        self.agent = agent
        self.active_model = target_model
        return agent

    async def close_agent(self):
        if self.agent is not None:
            try:
                await self.agent.__aexit__(None, None, None)
            finally:
                self.agent = None
                self.active_model = None


def build_app(state: BridgeState) -> Starlette:
    def check_auth(request: Request) -> bool:
        if not state.token:
            return True
        return request.headers.get("authorization", "") == f"Bearer {state.token}"

    async def health(_request: Request):
        return JSONResponse(
            {
                "ok": True,
                "backend": "google-antigravity",
                "workspace": state.workspace,
                "activeModel": state.active_model or "default",
            }
        )

    async def reset(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        async with state.lock:
            await state.close_agent()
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

        stream_requested = "text/event-stream" in request.headers.get("accept", "")

        async def event_stream():
            async with state.lock:
                try:
                    agent = await state.ensure_agent(model)
                    response = await agent.chat(prompt)
                    async for token in response:
                        payload = json.dumps({"delta": token})
                        yield f"data: {payload}\n\n"
                    yield "data: [DONE]\n\n"
                except Exception as exc:
                    err_payload = json.dumps({"delta": f"\n\nError: {exc}"})
                    yield f"data: {err_payload}\n\n"
                    yield "data: [DONE]\n\n"

        if stream_requested:
            return StreamingResponse(event_stream(), media_type="text/event-stream")

        async with state.lock:
            try:
                agent = await state.ensure_agent(model)
                response = await agent.chat(prompt)
                chunks = []
                async for token in response:
                    chunks.append(token)
                return JSONResponse({"ok": True, "reply": "".join(chunks)})
            except Exception as exc:
                return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)

    @asynccontextmanager
    async def lifespan(_app: Starlette):
        yield
        await state.close_agent()

    app = Starlette(
        routes=[
            Route("/health", health, methods=["GET"]),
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
    parser = argparse.ArgumentParser(description="Antigravity Slide-Out HTTP/SSE Bridge")
    parser.add_argument("--workspace", default=os.getcwd(), help="Workspace directory")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8766, help="Port (default 8766)")
    parser.add_argument("--model", default=None, help="Optional default Antigravity model")
    parser.add_argument("--token", default="", help="Bearer token (auto-generated if omitted)")
    args = parser.parse_args()

    workspace = str(Path(args.workspace).resolve())
    token = args.token or secrets.token_urlsafe(24)

    print("Antigravity Slide-Out SDK Bridge")
    print(f"  Endpoint:  http://{args.host}:{args.port}/chat")
    print(f"  Workspace: {workspace}")
    print(f"  Token:     {token}")
    print("In the slide-out Settings, select 'Antigravity Bridge (AI Ultra / SDK)',")
    print("paste the Endpoint URL + Token, and click Save.")

    state = BridgeState(workspace=workspace, default_model=args.model, token=token)
    app = build_app(state)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
