#!/usr/bin/env python3
"""
Atmosphere Persistent CLI Bridge Server (Google AI Ultra).
Keeps a single warm `agy --input-format stream-json --output-format stream-json`
process running in memory for fast, reliable, real-time SSE streaming with
live tool-call updates and Cloudflare-safe keep-alive heartbeats.

Usage:
  python server/atmosphere_bridge.py --workspace "C:\\Users\\You\\Documents\\remote" --port 8766
"""

import argparse
import asyncio
import base64
from contextlib import asynccontextmanager
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

import uvicorn
from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, StreamingResponse
from starlette.routing import Route

try:
    from server.abl_bridge import (
        DEFAULT_ABL_BASE,
        AblBridgeState,
        canonical_tool_name as abl_canonical_tool,
        execute_windows_tool,
        load_abl_key,
    )
except ImportError:
    from abl_bridge import (
        DEFAULT_ABL_BASE,
        AblBridgeState,
        canonical_tool_name as abl_canonical_tool,
        execute_windows_tool,
        load_abl_key,
    )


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
        "Could not find `agy` CLI. Install it via: irm https://Atmosphere.google/cli/install.ps1 | iex"
    )


def format_tool_action(name: str, args: dict) -> str:
    args = args or {}
    custom = str(args.get("toolAction") or "").strip()
    if custom:
        return custom if custom.endswith(("…", "...")) else f"{custom}…"
    n = (name or "").lower()
    raw_path = (
        args.get("AbsolutePath")
        or args.get("Path")
        or args.get("TargetFile")
        or args.get("path")
        or args.get("DirectoryPath")
        or ""
    )
    base = Path(str(raw_path)).name if raw_path else ""

    if n in ("view_file", "read_file", "read_resource"):
        return f"Reading {base}…" if base else "Reading file…"
    if n in ("write_to_file", "write_file"):
        return f"Writing {base}…" if base else "Writing file…"
    if n in ("replace_file_content", "multi_replace_file_content", "edit_file", "sed_file"):
        return f"Editing {base}…" if base else "Editing file…"
    if n == "run_python":
        return "Running Python…"
    if n == "run_command":
        summary = args.get("toolSummary") or args.get("CommandLine") or args.get("command") or ""
        short = str(summary).strip().splitlines()[0][:42] if summary else ""
        return f"Running {short}…" if short else "Running command…"
    if n == "list_dir":
        return f"Listing {base}…" if base else "Listing workspace…"
    if n in ("find_by_name", "grep_search", "search_files"):
        q = str(args.get("query") or args.get("Query") or args.get("Pattern") or "").strip()[:30]
        if q:
            return f"Searching {q}…"
        return f"Searching {base}…" if base else "Searching workspace…"
    if n in ("search_web", "web_search"):
        q = str(args.get("query") or "").strip()[:36]
        return f'Searching "{q}"…' if q else "Searching the web…"
    if n in ("read_url_content", "fetch_url"):
        return "Reading web page…"
    if n == "invoke_subagent":
        tn = str(args.get("TypeName") or "").strip().lower()
        if tn == "research":
            return "Exploring codebase…"
        if tn == "browser":
            return "Operating browser…"
        role = str(args.get("Role") or "").strip()
        return f"Running {role}…" if role else "Running subagent…"
    if n == "device_info":
        return "Checking device info…"
    if n == "read_skill":
        skill = str(args.get("name") or "").strip()
        return f"Reading skill {skill}…" if skill else "Reading skill…"
    if n == "write_skill":
        skill = str(args.get("name") or "").strip()
        return f"Writing skill {skill}…" if skill else "Writing skill…"
    if n == "propose_learning":
        return "Creating learning proposal…"
    if n in ("update_steps", "update_plan"):
        return "Planning approach…"
    if n == "exit_plan_mode":
        return "Planning approach…"
    if n.startswith("browser_") or n in ("open_browser_url", "read_browser_page"):
        return "Operating browser…"
    label = n.replace("_", " ").strip()
    return f"Working on {label}…" if label else "Working…"


def normalize_plan_steps(raw_steps) -> list[dict]:
    if not isinstance(raw_steps, list):
        return []
    out: list[dict] = []
    for item in raw_steps[:12]:
        if isinstance(item, str):
            title = item.strip()
            if title:
                out.append({"title": title, "status": "in_progress" if not out else "pending"})
        elif isinstance(item, dict):
            title = str(item.get("title") or item.get("label") or "").strip()
            if not title:
                continue
            raw_st = str(item.get("status") or "pending").strip().lower()
            if raw_st in ("in_progress", "running", "active"):
                st = "in_progress"
            elif raw_st in ("done", "completed", "skipped"):
                st = "done"
            elif raw_st in ("failed", "error"):
                st = "failed"
            else:
                st = "pending"
            out.append({"title": title, "status": st})
    return out


def format_prior_history(messages: list[dict], max_messages: int = 24, max_chars: int = 12000) -> str:
    """Format prior user/assistant turns to seed a fresh agy session if resume isn't available."""
    prior = [
        m
        for m in (messages or [])
        if m.get("role") in ("user", "assistant")
        and isinstance(m.get("content"), str)
        and m.get("content").strip()
        and m.get("content").strip() != "…"
        and not m.get("isError")
    ]
    if not prior:
        return ""
    prior = prior[-max_messages:]
    chunks: list[str] = []
    total = 0
    for m in reversed(prior):
        role = "User" if m["role"] == "user" else "Assistant"
        text = m["content"].strip()
        if len(text) > 2500:
            text = text[:2500] + "… [truncated]"
        entry = f"{role}: {text}"
        if total + len(entry) > max_chars and chunks:
            break
        chunks.append(entry)
        total += len(entry)
    chunks.reverse()
    if not chunks:
        return ""
    return (
        "[Prior conversation history restored from slide-out]\n"
        + "\n\n".join(chunks)
        + "\n\n[Current message]\n"
    )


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
        self.state_file = Path.home() / ".Atmosphere_slideout_sessions.json"
        self.conversation_id: str | None = self._load_saved_conversation_id()
        self.session_is_fresh: bool = self.conversation_id is None
        self.cached_models: list[dict] | None = None
        self.pair_tickets: dict[str, dict] = {}
        self.recent_stderr: list[str] = []
        self.lock = asyncio.Lock()

    def mint_pair_ticket(self, ttl_sec: int = 900, max_uses: int = 5) -> dict:
        now = time.time()
        expired = [
            tid for tid, info in self.pair_tickets.items()
            if info["expires_at"] < now or info["remaining"] <= 0
        ]
        for tid in expired:
            self.pair_tickets.pop(tid, None)
        alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        tid = "".join(secrets.choice(alphabet) for _ in range(10))
        ticket = {"id": tid, "expires_at": now + ttl_sec, "remaining": max_uses}
        self.pair_tickets[tid] = ticket
        return ticket

    def _load_saved_conversation_id(self) -> str | None:
        try:
            if self.state_file.exists():
                data = json.loads(self.state_file.read_text(encoding="utf-8"))
                cid = data.get(self.workspace)
                if isinstance(cid, str) and cid.strip():
                    return cid.strip()
        except Exception:
            pass
        return None

    def _save_conversation_id(self, cid: str | None):
        try:
            data = {}
            if self.state_file.exists():
                try:
                    data = json.loads(self.state_file.read_text(encoding="utf-8"))
                    if not isinstance(data, dict):
                        data = {}
                except Exception:
                    data = {}
            if cid:
                data[self.workspace] = cid
            else:
                data.pop(self.workspace, None)
            self.state_file.write_text(json.dumps(data, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _set_conversation_id(self, cid: str | None):
        if cid and cid != self.conversation_id:
            self.conversation_id = cid
            self._save_conversation_id(cid)
        elif cid is None and self.conversation_id is not None:
            self.conversation_id = None
            self._save_conversation_id(None)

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
                text = line.decode("utf-8", errors="replace").strip()
                if text and "logging before google.Init" not in text:
                    self.recent_stderr.append(text)
                    if len(self.recent_stderr) > 12:
                        self.recent_stderr = self.recent_stderr[-12:]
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

    async def close_process(self, preserve_conversation: bool = False):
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
        if not preserve_conversation:
            self._set_conversation_id(None)
            self.session_is_fresh = True

    async def _spawn_agy(self, target_model: str | None, resume_id: str | None) -> bool:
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
        if target_model:
            cmd.extend(["--model", target_model])
        if resume_id:
            cmd.extend(["--conversation", resume_id])

        self.proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=self.workspace,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=self._win_creationflags(),
        )
        self.stderr_task = asyncio.create_task(self._drain_stderr(self.proc.stderr))
        self.active_model = target_model

        # Drain the initial "init" event so the process is warm and ready
        try:
            first_line = await asyncio.wait_for(self.proc.stdout.readline(), timeout=20)
            if not first_line:
                await self.proc.wait()
                return False
            line = first_line.decode("utf-8", errors="replace").strip()
            if line.startswith("{"):
                ev = json.loads(line)
                if ev.get("conversation_id"):
                    self._set_conversation_id(ev["conversation_id"])
            return self.proc.returncode is None
        except Exception:
            return self.proc is not None and self.proc.returncode is None

    @staticmethod
    def _find_neon_medium_model(known: list[dict] | None) -> str | None:
        if not known:
            return None
        for m in known:
            combined = f"{m.get('id', '')} {m.get('label', '')}".lower()
            if "neon" in combined and "medium" in combined:
                return m.get("id")
        for m in known:
            combined = f"{m.get('id', '')} {m.get('label', '')}".lower()
            if "neon" in combined:
                return m.get("id")
        return None

    async def ensure_process(
        self,
        requested_model: str | None = None,
        requested_conversation_id: str | None = None,
    ) -> asyncio.subprocess.Process:
        known = self.cached_models
        if known is None:
            try:
                known = await self.list_models(force=False)
            except Exception:
                known = []
        target = requested_model if (requested_model and requested_model != "default") else None
        if target and known and not any(m.get("id") == target for m in known):
            target = None
        if target is None:
            target = self._find_neon_medium_model(known)
        want_cid = (requested_conversation_id or "").strip() or None
        if (
            self.proc is not None
            and self.proc.returncode is None
            and self.active_model == target
            and (not want_cid or want_cid == self.conversation_id)
        ):
            return self.proc

        resume_id = want_cid or self.conversation_id
        await self.close_process(preserve_conversation=True)

        if resume_id:
            ok = await self._spawn_agy(target, resume_id)
            if ok:
                self.session_is_fresh = False
                return self.proc
            # Stale or unknown conversation ID (e.g. from another machine) — fall back cleanly
            await self.close_process(preserve_conversation=False)

        ok = await self._spawn_agy(target, None)
        if not ok and target is not None:
            await self.close_process(preserve_conversation=False)
            await self._spawn_agy(None, None)
        self.session_is_fresh = True
        return self.proc

    async def stream_turn(
        self,
        prompt: str,
        model: str | None = None,
        conversation_id: str | None = None,
        prior_messages: list[dict] | None = None,
    ):
        """Async generator yielding dict events: status, phase, steps, delta, tool, ping, done, error."""
        async with self.lock:
            deltas: list[str] = []
            tools_done: list[dict] = []
            phases_done: list[dict] = []
            latest_steps: list[dict] = []
            final_response = ""
            result_error = ""
            usage = None
            drop_conversation = False

            def record_phase(phase_obj: dict):
                pid = phase_obj.get("id") or ""
                if pid:
                    for idx, existing in enumerate(phases_done):
                        if existing.get("id") == pid:
                            phases_done[idx] = phase_obj
                            return
                phases_done.append(phase_obj)

            for attempt in range(2):
                if attempt > 0:
                    await self.close_process(preserve_conversation=not drop_conversation)

                self.recent_stderr.clear()
                turn_cid = None if drop_conversation else conversation_id
                proc = await self.ensure_process(model, requested_conversation_id=turn_cid)
                if not proc.stdin or not proc.stdout:
                    yield {"error": "agy process pipes unavailable"}
                    return

                effective_prompt = prompt
                if self.session_is_fresh and prior_messages:
                    history_prefix = format_prior_history(prior_messages)
                    if history_prefix:
                        effective_prompt = history_prefix + prompt
                self.session_is_fresh = False

                payload = json.dumps({"event": "user", "message": {"content": effective_prompt}}) + "\n"
                proc.stdin.write(payload.encode("utf-8"))
                await proc.stdin.drain()
                if attempt == 0:
                    yield {"status": "Thinking…"}

                received_any = False
                hit_immediate_eof = False

                while True:
                    try:
                        raw_line = await asyncio.wait_for(proc.stdout.readline(), timeout=5.0)
                    except asyncio.TimeoutError:
                        if proc.returncode is not None:
                            await asyncio.sleep(0.1)
                            stderr_note = "\n".join(self.recent_stderr[-6:]).strip()
                            if not received_any and attempt == 0:
                                drop_conversation = True
                                hit_immediate_eof = True
                                await self.close_process(preserve_conversation=False)
                                break
                            yield {"error": stderr_note or f"agy exited unexpectedly (code {proc.returncode})"}
                            await self.close_process(preserve_conversation=True)
                            return
                        yield {"ping": True}
                        continue

                    if not raw_line:
                        # EOF — process died
                        await asyncio.sleep(0.1)
                        stderr_note = "\n".join(self.recent_stderr[-6:]).strip()
                        missing_conv = bool(re.search(r"conversation.+not found", stderr_note, re.IGNORECASE))
                        if missing_conv or (not received_any and attempt == 0 and (turn_cid or self.conversation_id)):
                            drop_conversation = True
                        await self.close_process(preserve_conversation=not drop_conversation)
                        if not received_any and attempt == 0:
                            hit_immediate_eof = True
                        break

                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not (line.startswith("{") and line.endswith("}")):
                        continue
                    try:
                        ev = json.loads(line)
                    except json.JSONDecodeError:
                        continue

                    received_any = True
                    if ev.get("conversation_id"):
                        self._set_conversation_id(ev["conversation_id"])

                    ev_type = ev.get("event")
                    if ev_type == "step_update":
                        su = ev.get("step_update") or {}
                        if su.get("conversation_id"):
                            self._set_conversation_id(su["conversation_id"])
                        if su.get("text_delta"):
                            chunk = su["text_delta"]
                            deltas.append(chunk)
                            yield {"delta": chunk}
                        if su.get("step_type") == "tool":
                            tinfo = su.get("tool_info") or {}
                            tname = su.get("tool_name") or tinfo.get("name") or "tool"
                            tname_low = str(tname).lower()
                            targs = tinfo.get("parameters") or {}
                            state = (su.get("state") or "").upper()
                            if tname_low == "update_focus":
                                if state == "ACTIVE":
                                    focus = str(targs.get("focus") or "").strip()
                                    if focus:
                                        focus_status = focus if focus.endswith(("…", "...")) else f"{focus}…"
                                        yield {"status": focus_status}
                                        fl = focus.lower()
                                        if fl.startswith(("explor", "inspect", "research")):
                                            ph = {"id": "explore", "status": "done", "label": focus}
                                            record_phase(ph)
                                            yield {"phase": ph}
                                        elif fl.startswith("re-plan"):
                                            ph = {"id": "replan", "status": "done", "label": focus}
                                            record_phase(ph)
                                            yield {"phase": ph}
                                        elif fl.startswith("plan"):
                                            ph = {"id": "plan", "status": "done", "label": focus}
                                            record_phase(ph)
                                            yield {"phase": ph}
                                continue
                            if tname_low in ("update_steps", "update_plan"):
                                norm_steps = normalize_plan_steps(targs.get("steps"))
                                if norm_steps:
                                    latest_steps = norm_steps
                                    yield {"steps": latest_steps}
                                if state == "ACTIVE":
                                    yield {"status": "Planning approach…"}
                                else:
                                    yield {"status": "Working…"}
                                continue
                            if tname_low == "exit_plan_mode":
                                if state == "ACTIVE":
                                    yield {"status": "Planning approach…"}
                                elif state in ("DONE", "FAILED", "ERROR", "CANCELLED"):
                                    st_p = "error" if state in ("FAILED", "ERROR", "CANCELLED") else "done"
                                    ph = {"id": "plan", "status": st_p, "label": "Completed execution plan"}
                                    record_phase(ph)
                                    yield {"phase": ph}
                                    yield {"status": "Working…"}
                                continue
                            if state == "ACTIVE":
                                action_label = format_tool_action(tname, targs)
                                yield {"status": action_label}
                                yield {"tool": {"name": tname, "label": action_label, "args": targs, "status": "running"}}
                            elif state in ("DONE", "FAILED", "ERROR", "CANCELLED"):
                                toutput = str(tinfo.get("output") or "")
                                tstatus = "error" if state in ("FAILED", "ERROR", "CANCELLED") else "done"
                                tool_obj = {
                                    "name": tname,
                                    "label": format_tool_action(tname, targs),
                                    "args": targs,
                                    "output": toutput[:2000],
                                    "status": tstatus,
                                }
                                tools_done.append(tool_obj)
                                yield {"tool": tool_obj}
                                yield {"status": "Working…"}
                    elif ev_type == "result":
                        res = ev.get("result") or {}
                        if res.get("conversation_id"):
                            self._set_conversation_id(res["conversation_id"])
                        if res.get("response") or res.get("text"):
                            final_response = str(res.get("response") or res.get("text")).strip()
                        if res.get("error") or ev.get("error"):
                            result_error = str(res.get("error") or ev.get("error")).strip()
                        if res.get("usage"):
                            usage = res["usage"]
                        break
                    elif ev_type == "error":
                        err_val = ev.get("error")
                        if isinstance(err_val, dict):
                            result_error = str(err_val.get("message") or err_val).strip()
                        else:
                            result_error = str(ev.get("message") or err_val or "").strip()
                        break

                if not hit_immediate_eof:
                    break

            streamed_text = "".join(deltas).strip()
            reply = final_response or streamed_text
            if not reply and not result_error and self.recent_stderr:
                result_error = "\n".join(self.recent_stderr[-6:]).strip()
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
                "phases": phases_done,
                "steps": latest_steps,
                "conversationId": self.conversation_id,
                "usage": usage,
            }


def build_app(state: PersistentAgyBridge, abl_state: AblBridgeState | None = None) -> Starlette:
    def check_auth(request: Request) -> bool:
        if not state.token:
            return True
        if request.headers.get("authorization", "") == f"Bearer {state.token}":
            return True
        return request.query_params.get("token", "") == state.token

    async def health(_request: Request):
        return JSONResponse(
            {
                "ok": True,
                "backend": "agy-cli-persistent",
                "workspace": state.workspace,
                "warm": state.proc is not None and state.proc.returncode is None,
                "activeModel": state.active_model or "default",
                "conversationId": state.conversation_id,
                "supportsHistoryResume": True,
                "ablConfigured": bool(abl_state and abl_state.abl_key),
                "windowsTools": True,
            }
        )

    async def models(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        try:
            force = request.query_params.get("refresh") == "1"
            items = await state.list_models(force=force) if state.agy_bin else []
            if abl_state and abl_state.abl_key:
                abl_items = await asyncio.to_thread(abl_state.fetch_models)
                seen_ids = {str(x.get("id") or "") for x in items}
                for am in abl_items:
                    aid = f"abl:{am['id']}"
                    if aid not in seen_ids:
                        items.append({"id": aid, "label": f"ABL · {am['id']}", "provider": "abl"})
            return JSONResponse({"ok": True, "models": items})
        except Exception as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)

    async def tools_exec(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "Invalid JSON body"}, status_code=400)
        name = abl_canonical_tool(str(body.get("tool") or body.get("name") or ""))
        args = body.get("args") or body.get("arguments") or {}
        res = await asyncio.to_thread(execute_windows_tool, Path(state.workspace), name, args if isinstance(args, dict) else {})
        return JSONResponse(res, status_code=200 if res.get("ok") else 400)

    async def system_prompt_ep(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        if abl_state is None:
            return JSONResponse({"ok": False, "error": "ABL state unavailable"}, status_code=500)
        if request.method == "POST":
            try:
                body = await request.json()
            except Exception:
                return JSONResponse({"ok": False, "error": "Invalid JSON body"}, status_code=400)
            abl_state.set_system_prompt(str(body.get("systemPrompt") or ""))
        return JSONResponse({
            "ok": True,
            "systemPrompt": abl_state.get_system_prompt(),
            "defaultSystemPrompt": abl_state.DEFAULT_SYSTEM_PROMPT,
            "isCustomSystemPrompt": abl_state.system_prompt_file.is_file(),
        })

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
            cid = state.conversation_id
            await state.close_process(preserve_conversation=True)
            await state.ensure_process(model, requested_conversation_id=cid)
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
        attachments = body.get("attachments") or []
        model = body.get("model") or None
        conversation_id = body.get("conversationId") or None
        if not messages:
            return JSONResponse({"ok": False, "error": "No messages provided"}, status_code=400)

        prior_messages = messages[:-1] if len(messages) > 1 else None
        last_user = messages[-1].get("content", "")

        attach_prefix = ""
        if isinstance(attachments, list) and attachments:
            uploads_dir = Path(state.workspace) / "uploads"
            uploads_dir.mkdir(parents=True, exist_ok=True)
            stamp = int(time.time() * 1000)
            lines = ["[Attached files]"]
            for idx, att in enumerate(attachments):
                if not isinstance(att, dict):
                    continue
                raw_name = str(att.get("name") or f"file_{idx + 1}")
                safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", raw_name)[:80]
                mime = str(att.get("mimeType") or "application/octet-stream")
                data_b64 = str(att.get("dataBase64") or "")
                text_content = str(att.get("textContent") or "")
                target = uploads_dir / f"{stamp}_{idx}_{safe_name}"
                written_size = int(att.get("size") or 0)
                try:
                    if data_b64:
                        raw_bytes = base64.b64decode(data_b64)
                        target.write_bytes(raw_bytes)
                        written_size = len(raw_bytes)
                        if not text_content and mime.startswith("text/") and len(raw_bytes) <= 40000:
                            text_content = raw_bytes.decode("utf-8", errors="replace")
                    elif text_content:
                        raw_bytes = text_content.encode("utf-8")
                        target.write_bytes(raw_bytes)
                        written_size = len(raw_bytes)
                except Exception:
                    pass
                lines.append(f"- File: {raw_name} ({mime}, {written_size} bytes)")
                lines.append(f"  Saved path: {target.resolve()} (workspace relative: uploads/{target.name})")
                if text_content:
                    snippet = text_content[:24000] + ("\n… [truncated; read full file from saved path]" if len(text_content) > 24000 else "")
                    lines.append(f"  Content:\n```\n{snippet}\n```")
                else:
                    lines.append("  Note: Binary/media attachment saved on disk — inspect or process at the saved path with your tools.")
            attach_prefix = "\n".join(lines) + "\n\n"

        prompt_parts: list[str] = []
        if context:
            ctx_lines = [
                "[Browser page context]\n",
                f"Title: {context.get('title', '')}\n",
                f"URL: {context.get('url', '')}\n",
            ]
            if context.get("selection"):
                ctx_lines.append(f"Selection:\n{context['selection']}\n")
            if context.get("pageTextSnippet"):
                ctx_lines.append(f"Page text excerpt:\n{context['pageTextSnippet']}\n")
            dom_el = context.get("domElement")
            if isinstance(dom_el, dict):
                ctx_lines.append(f"\n[Inspected DOM element]\nSelector: {dom_el.get('selector') or dom_el.get('label', '')}\n")
                rect = dom_el.get("rect")
                if isinstance(rect, dict):
                    ctx_lines.append(
                        f"Dimensions: {rect.get('width')}x{rect.get('height')} at ({rect.get('x')}, {rect.get('y')})\n"
                    )
                styles = dom_el.get("computedStyles")
                if isinstance(styles, dict) and styles:
                    ctx_lines.append(f"Computed styles: {json.dumps(styles)}\n")
                if dom_el.get("outerHTML"):
                    ctx_lines.append(f"HTML:\n```html\n{dom_el['outerHTML']}\n```\n")
                if dom_el.get("livePrototypeCss"):
                    ctx_lines.append(f"Live prototype CSS:\n```css\n{dom_el['livePrototypeCss']}\n```\n")
            ctx_lines.append("\n")
            prompt_parts.append("".join(ctx_lines))
        if attach_prefix:
            prompt_parts.append(attach_prefix)
        if prompt_parts:
            prompt_parts.append("[User message]\n")
        prompt_parts.append(last_user or "Please inspect the attached file(s).")
        prompt = "".join(prompt_parts)

        wants_sse = "text/event-stream" in request.headers.get("accept", "")
        is_abl_model = bool(
            abl_state
            and (
                (isinstance(model, str) and model.startswith("abl:"))
                or (isinstance(model, str) and any(m.get("id") == model for m in abl_state.cached_models))
                or not state.agy_bin
            )
        )
        turn_fn = (
            (lambda: abl_state.stream_turn(prompt, model=model or "", conversation_id=conversation_id, prior_messages=prior_messages))
            if is_abl_model
            else (lambda: state.stream_turn(prompt, model=model, conversation_id=conversation_id, prior_messages=prior_messages))
        )

        if wants_sse:
            async def sse_gen():
                async for item in turn_fn():
                    if item.get("ping"):
                        yield ": keepalive\n\n"
                        continue
                    if item.get("error"):
                        yield f"data: {json.dumps({'delta': 'Error: ' + item['error']})}\n\n"
                        yield "data: [DONE]\n\n"
                        return
                    if item.get("done"):
                        done_payload = {
                            "reply": item["reply"],
                            "conversationId": item["conversationId"],
                        }
                        if item.get("phases"):
                            done_payload["phases"] = item["phases"]
                        if item.get("steps"):
                            done_payload["steps"] = item["steps"]
                        yield f"data: {json.dumps(done_payload)}\n\n"
                        yield "data: [DONE]\n\n"
                        return
                    yield f"data: {json.dumps(item)}\n\n"

            return StreamingResponse(
                sse_gen(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )

        final_item = None
        async for item in turn_fn():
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
                "phases": final_item.get("phases") or [],
                "steps": final_item.get("steps") or [],
                "conversationId": final_item["conversationId"],
                "usage": final_item["usage"],
            }
        )

    @asynccontextmanager
    async def lifespan(_app: Starlette):
        # Pre-warm the agy process on startup when available so the first message is instant
        if state.agy_bin:
            try:
                async with state.lock:
                    await state.ensure_process()
            except Exception:
                pass
        yield
        await state.close_process(preserve_conversation=True)

    def public_base_url(request: Request) -> str:
        proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip()
        host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
        if host:
            if not proto:
                proto = "https" if host.endswith(".trycloudflare.com") else request.url.scheme
            return f"{proto}://{host}".rstrip("/")
        return str(request.base_url).rstrip("/")

    async def create_pair_ticket(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        ticket = state.mint_pair_ticket(ttl_sec=900, max_uses=5)
        base = public_base_url(request)
        return JSONResponse(
            {
                "ok": True,
                "ticketId": ticket["id"],
                "ticketUrl": f"{base}/p/{ticket['id']}",
                "endpoint": f"{base}/chat",
                "expiresInSec": 900,
            }
        )

    async def redeem_pair_ticket(request: Request):
        tid = (request.path_params.get("ticket_id") or "").strip()
        ticket = state.pair_tickets.get(tid)
        now = time.time()
        wants_json = (
            "application/json" in request.headers.get("accept", "").lower()
            or request.query_params.get("format") == "json"
        )
        if not ticket or ticket["expires_at"] < now or ticket["remaining"] <= 0:
            if tid:
                state.pair_tickets.pop(tid, None)
            if wants_json:
                return JSONResponse({"ok": False, "error": "Pairing code expired"}, status_code=410)
            expired_html = (
                "<!doctype html><html><body style='background:#0f1115;color:#e6e8ec;"
                "font-family:system-ui;display:grid;place-items:center;min-height:100vh'>"
                "<div style='max-width:400px;text-align:center'><h2>Pairing Code Expired</h2>"
                "<p style='color:#8e96a4'>Generate a fresh 6-character code on your Atmosphere Node.</p>"
                "</div></body></html>"
            )
            return HTMLResponse(expired_html, status_code=410)

        ticket["remaining"] -= 1
        if ticket["remaining"] <= 0:
            state.pair_tickets.pop(tid, None)

        base = public_base_url(request)
        endpoint = f"{base}/chat"
        node_name = "Atmosphere Desktop Bridge"
        if wants_json:
            return JSONResponse(
                {
                    "ok": True,
                    "url": endpoint,
                    "token": state.token,
                    "name": node_name,
                }
            )

        raw_payload = json.dumps({"url": endpoint, "token": state.token, "name": node_name}).encode("utf-8")
        b64 = base64.urlsafe_b64encode(raw_payload).decode("ascii").rstrip("=")
        pair_code = f"atmpair://{b64}"
        html = f"""<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pair Atmosphere Node</title>
<style>
  body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1115;color:#e6e8ec;font-family:system-ui,sans-serif;padding:20px}}
  .card{{max-width:440px;width:100%;background:#161920;border:1px solid #252a35;border-radius:14px;padding:22px;display:flex;flex-direction:column;gap:12px}}
  h1{{margin:0;font-size:18px}}p{{margin:0;color:#8e96a4;font-size:13px;line-height:1.5}}
  .mono{{font-family:monospace;font-size:12px;background:#0a0c10;border:1px solid #252a35;border-radius:8px;padding:10px;word-break:break-all}}
  button{{padding:10px 14px;border:none;border-radius:9px;background:#8ab4f8;color:#0f1115;font-weight:700;font-size:13.5px;cursor:pointer}}
</style></head><body><div class="card">
  <h1>Pair with Atmosphere Node</h1>
  <p>Copy the pairing code below and paste it into <b>Quick Pair</b> in Atmosphere Settings or another Android Node client.</p>
  <div class="mono" id="codeBox"></div>
  <button id="copyBtn">Copy Pairing Code</button>
</div><script>
  const code = {json.dumps(pair_code)};
  document.getElementById("codeBox").textContent = code;
  document.getElementById("copyBtn").onclick = () => {{
    navigator.clipboard.writeText(code).then(() => {{
      document.getElementById("copyBtn").textContent = "Copied! Paste into Quick Pair";
    }});
  }};
</script></body></html>"""
        return HTMLResponse(html)

    async def pair_page(_request: Request):
        html = """<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pair Atmosphere Node</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1115;color:#e6e8ec;font-family:system-ui,sans-serif;padding:20px}
  .card{max-width:440px;width:100%;background:#161920;border:1px solid #252a35;border-radius:14px;padding:22px;display:flex;flex-direction:column;gap:12px}
  h1{margin:0;font-size:18px}p{margin:0;color:#8e96a4;font-size:13px;line-height:1.5}
  .mono{font-family:monospace;font-size:12px;background:#0a0c10;border:1px solid #252a35;border-radius:8px;padding:10px;word-break:break-all}
  button{padding:10px 14px;border:none;border-radius:9px;background:#8ab4f8;color:#0f1115;font-weight:700;font-size:13.5px;cursor:pointer}
</style></head><body><div class="card">
  <h1>Pair with Atmosphere Node</h1>
  <p>Copy the single pairing code below and paste it into <b>Quick Pair</b> in Atmosphere Settings or another Android Node client.</p>
  <div class="mono" id="codeBox">Reading pairing fragment…</div>
  <button id="copyBtn">Copy Pairing Code</button>
</div><script>
  const frag = (location.hash || "").replace(/^#/, "");
  const code = frag ? "atmpair://" + frag : "";
  document.getElementById("codeBox").textContent = code || "Missing #fragment in URL.";
  document.getElementById("copyBtn").onclick = () => {
    if (!code) return;
    navigator.clipboard.writeText(code).then(() => {
      document.getElementById("copyBtn").textContent = "Copied! Paste into Slide-Out Quick Pair";
    });
  };
</script></body></html>"""
        return HTMLResponse(html)

    IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".bmp", ".ico"}

    def _safe_file_response(target: Path, allow_any_in_roots: list[Path]):
        try:
            resolved = target.resolve()
        except Exception:
            return JSONResponse({"ok": False, "error": "Invalid path"}, status_code=400)
        if not resolved.exists() or not resolved.is_file():
            return JSONResponse({"ok": False, "error": "File not found"}, status_code=404)
        in_allowed_root = False
        for root in allow_any_in_roots:
            try:
                resolved.relative_to(root.resolve())
                in_allowed_root = True
                break
            except Exception:
                continue
        if not in_allowed_root and resolved.suffix.lower() not in IMAGE_EXTS:
            return JSONResponse({"ok": False, "error": "Forbidden"}, status_code=403)
        return FileResponse(str(resolved), headers={"Cache-Control": "private, max-age=300"})

    async def list_workspace_files(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        import mimetypes
        inc_hidden = (request.query_params.get("includeHidden") or "").lower() in ("1", "true", "yes")
        ws_root = Path(state.workspace).resolve()
        items = []
        skip_dirs = {"__pycache__", ".git", "node_modules"}
        def _video_has_visual_track(fp: Path, size: int) -> bool:
            if size <= 0:
                return False
            ext = fp.suffix.lower()
            try:
                with fp.open("rb") as fh:
                    head = fh.read(131072)
                    tail = b""
                    if size > 131072:
                        fh.seek(max(0, size - 131072))
                        tail = fh.read(131072)
                blob = head + tail
                if ext in (".mp4", ".m4v", ".mov"):
                    has_v = b"vmhd" in blob or b"vide" in blob
                    has_a = b"smhd" in blob or b"soun" in blob
                    if has_a and not has_v:
                        return False
                elif ext in (".webm", ".mkv"):
                    # EBML TrackType element 0x83 0x81: 0x01=video, 0x02=audio
                    has_v = b"\x83\x81\x01" in blob
                    has_a = b"\x83\x81\x02" in blob
                    if has_a and not has_v:
                        return False
            except OSError:
                pass
            return True

        meta_file = ws_root / ".agents" / "audio_metadata.json"
        sidecar_meta: dict[str, dict] = {}
        if meta_file.is_file():
            try:
                raw_m = json.loads(meta_file.read_text(encoding="utf-8"))
                if isinstance(raw_m, dict):
                    sidecar_meta = raw_m
            except Exception:
                sidecar_meta = {}

        if ws_root.exists():
            for root_dir, dirs, filenames in os.walk(ws_root):
                rel_dir_path = Path(root_dir).resolve().relative_to(ws_root)
                dirs[:] = [
                    d for d in dirs
                    if d not in skip_dirs and (inc_hidden or not d.startswith("."))
                ]
                for fn in filenames:
                    if not inc_hidden and fn.startswith("."):
                        continue
                    fp = Path(root_dir) / fn
                    try:
                        st = fp.stat()
                    except OSError:
                        continue
                    rel = (rel_dir_path / fn).as_posix() if str(rel_dir_path) != "." else fn
                    mime = mimetypes.guess_type(fn)[0] or "application/octet-stream"
                    is_img = mime.startswith("image/")
                    is_aud = mime.startswith("audio/")
                    is_vid = mime.startswith("video/")
                    if is_vid and not _video_has_visual_track(fp, st.st_size):
                        is_vid = False
                        is_aud = True
                        mime = "audio/webm" if fp.suffix.lower() == ".webm" else "audio/mp4"
                    cat = (
                        "image" if is_img else
                        "audio" if is_aud else
                        "video" if is_vid else
                        "document" if mime == "application/pdf" else
                        "code" if (mime.startswith("text/") or "json" in mime or "xml" in mime or "javascript" in mime) else
                        "file"
                    )
                    parent_dir = rel.rsplit("/", 1)[0] if "/" in rel else ""
                    item = {
                        "path": rel,
                        "name": fn,
                        "dir": parent_dir,
                        "size": st.st_size,
                        "modified": int(st.st_mtime * 1000),
                        "mime": mime,
                        "isImage": is_img,
                        "isAudio": is_aud,
                        "isVideo": is_vid,
                        "category": cat,
                    }
                    if is_aud:
                        sc = sidecar_meta.get(rel)
                        if isinstance(sc, dict):
                            if sc.get("artist"):
                                item["artist"] = str(sc["artist"]).strip()
                            if sc.get("title"):
                                item["title"] = str(sc["title"]).strip()
                    items.append(item)
        items.sort(key=lambda x: x["modified"], reverse=True)
        return JSONResponse({"ok": True, "workspace": str(ws_root), "files": items[:500]})

    def _load_audio_meta(ws_root: Path) -> dict:
        mf = ws_root / ".agents" / "audio_metadata.json"
        if mf.is_file():
            try:
                data = json.loads(mf.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
        return {}

    def _save_audio_meta(ws_root: Path, data: dict) -> None:
        mf = ws_root / ".agents" / "audio_metadata.json"
        mf.parent.mkdir(parents=True, exist_ok=True)
        mf.write_text(json.dumps(data, indent=2), encoding="utf-8")

    async def move_workspace_file(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json()
        from_rel = str(body.get("from") or "").replace("\\", "/").strip().strip("/")
        to_rel = str(body.get("to") or "").replace("\\", "/").strip().strip("/")
        if not from_rel or not to_rel:
            return JSONResponse({"ok": False, "error": "Missing source or destination path"}, status_code=400)
        ws_root = Path(state.workspace).resolve()
        src = (ws_root / from_rel).resolve()
        dst = (ws_root / to_rel).resolve()
        try:
            src.relative_to(ws_root)
            dst.relative_to(ws_root)
        except ValueError:
            return JSONResponse({"ok": False, "error": "Access denied"}, status_code=403)
        if src == ws_root or dst == ws_root:
            return JSONResponse({"ok": False, "error": "Access denied"}, status_code=403)
        if not src.exists():
            return JSONResponse({"ok": False, "error": "Source not found"}, status_code=404)
        if src == dst:
            return JSONResponse({"ok": True, "from": from_rel, "to": to_rel})
        if src.is_dir() and str(dst).startswith(str(src) + os.sep):
            return JSONResponse({"ok": False, "error": "Cannot move a folder into itself"}, status_code=400)
        if dst.exists() and str(src).lower() != str(dst).lower():
            return JSONResponse({"ok": False, "error": "Destination already exists"}, status_code=409)
        dst.parent.mkdir(parents=True, exist_ok=True)
        import shutil
        shutil.move(str(src), str(dst))
        meta = _load_audio_meta(ws_root)
        if meta:
            prefix = f"{from_rel}/"
            new_meta = {}
            changed = False
            for k, v in meta.items():
                if k == from_rel:
                    new_meta[to_rel] = v
                    changed = True
                elif k.startswith(prefix):
                    new_meta[f"{to_rel}/{k[len(prefix):]}"] = v
                    changed = True
                else:
                    new_meta[k] = v
            if changed:
                _save_audio_meta(ws_root, new_meta)
        return JSONResponse({"ok": True, "from": from_rel, "to": dst.relative_to(ws_root).as_posix()})

    async def update_audio_metadata(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json()
        rel = str(body.get("path") or "").replace("\\", "/").strip().strip("/")
        artist = str(body.get("artist") or "").strip()
        has_title = "title" in body and body.get("title") is not None
        title = str(body.get("title") or "").strip() if has_title else None
        if not rel:
            return JSONResponse({"ok": False, "error": "Missing path"}, status_code=400)
        ws_root = Path(state.workspace).resolve()
        target = (ws_root / rel).resolve()
        try:
            target.relative_to(ws_root)
        except ValueError:
            return JSONResponse({"ok": False, "error": "Access denied"}, status_code=403)
        if target == ws_root or not target.is_file():
            return JSONResponse({"ok": False, "error": "Audio file not found"}, status_code=404)
        embedded = False
        import shutil
        ffmpeg_bin = shutil.which("ffmpeg")
        if ffmpeg_bin and target.suffix.lower() in {".mp3", ".m4a", ".mp4", ".aac", ".ogg", ".opus", ".flac", ".wav", ".webm", ".mkv", ".mka"}:
            tmp_out = target.parent / f".meta_{int(time.time() * 1000)}_{target.name}"
            cmd = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-i", str(target), "-map", "0", "-c", "copy", "-map_metadata", "0", "-metadata", f"artist={artist}"]
            if title is not None:
                cmd += ["-metadata", f"title={title}"]
            if target.suffix.lower() in {".mp4", ".m4a"}:
                cmd += ["-movflags", "+faststart"]
            cmd.append(str(tmp_out))
            try:
                r = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
                if r.returncode == 0 and tmp_out.is_file() and tmp_out.stat().st_size > 0:
                    os.replace(tmp_out, target)
                    embedded = True
                elif tmp_out.exists():
                    tmp_out.unlink()
            except Exception:
                try:
                    if tmp_out.exists():
                        tmp_out.unlink()
                except Exception:
                    pass
        meta = _load_audio_meta(ws_root)
        entry = meta.get(rel) if isinstance(meta.get(rel), dict) else {}
        entry["artist"] = artist
        if title is not None:
            entry["title"] = title
        meta[rel] = entry
        _save_audio_meta(ws_root, meta)
        return JSONResponse({"ok": True, "path": rel, "artist": artist, "title": entry.get("title", ""), "embedded": embedded})

    async def delete_workspace_file(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        rel = request.path_params.get("relpath", "").lstrip("/\\")
        if not rel:
            return JSONResponse({"ok": False, "error": "Missing path"}, status_code=400)
        ws_root = Path(state.workspace).resolve()
        target = (ws_root / rel).resolve()
        try:
            target.relative_to(ws_root)
        except ValueError:
            return JSONResponse({"ok": False, "error": "Access denied"}, status_code=403)
        if target == ws_root or not target.exists():
            return JSONResponse({"ok": False, "error": "Not found"}, status_code=404)
        import shutil
        if target.is_dir():
            shutil.rmtree(target)
        else:
            target.unlink()
        return JSONResponse({"ok": True, "deleted": rel})

    async def serve_workspace_file(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        rel = request.path_params.get("relpath", "").lstrip("/\\")
        if not rel:
            return JSONResponse({"ok": False, "error": "Missing path"}, status_code=400)
        ws_root = Path(state.workspace)
        brain_root = Path.home() / ".gemini" / "Atmosphere-cli" / "brain"
        return _safe_file_response(ws_root / rel, [ws_root, brain_root])

    async def serve_any_file(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        raw_path = (request.query_params.get("path") or "").strip()
        if not raw_path:
            return JSONResponse({"ok": False, "error": "Missing path"}, status_code=400)
        if raw_path.startswith("file://"):
            raw_path = raw_path[7:]
            if len(raw_path) >= 3 and raw_path[0] == "/" and raw_path[2] == ":":
                raw_path = raw_path[1:]
        ws_root = Path(state.workspace)
        brain_root = Path.home() / ".gemini" / "Atmosphere-cli" / "brain"
        target = Path(raw_path)
        if not target.is_absolute():
            target = ws_root / target
        return _safe_file_response(target, [ws_root, brain_root])

    async def upload_workspace_file(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        rel = request.path_params.get("relpath", "").lstrip("/\\")
        if not rel or rel.endswith("/"):
            return JSONResponse({"ok": False, "error": "Missing target path"}, status_code=400)
        ws_root = Path(state.workspace).resolve()
        target = (ws_root / rel).resolve()
        if target == ws_root or ws_root not in target.parents:
            return JSONResponse({"ok": False, "error": "Access denied"}, status_code=403)
        target.parent.mkdir(parents=True, exist_ok=True)
        max_bytes = 250 * 1024 * 1024
        written = 0
        tmp = target.with_name(f".upload_{target.name}.tmp")
        try:
            with open(tmp, "wb") as f:
                async for chunk in request.stream():
                    written += len(chunk)
                    if written > max_bytes:
                        raise ValueError("File too large (max 250 MB)")
                    f.write(chunk)
            tmp.replace(target)
        except ValueError as ve:
            if tmp.exists():
                tmp.unlink(missing_ok=True)
            return JSONResponse({"ok": False, "error": str(ve)}, status_code=413)
        except Exception as e:
            if tmp.exists():
                tmp.unlink(missing_ok=True)
            return JSONResponse({"ok": False, "error": str(e)}, status_code=500)
        return JSONResponse({"ok": True, "path": target.relative_to(ws_root).as_posix(), "name": target.name, "size": written})

    async def mkdir_workspace_dir(request: Request):
        if not check_auth(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        try:
            body = await request.json()
        except Exception:
            body = {}
        rel = str(body.get("path") or "").strip().strip("/\\")
        if not rel:
            return JSONResponse({"ok": False, "error": "Missing folder path"}, status_code=400)
        ws_root = Path(state.workspace).resolve()
        target = (ws_root / rel).resolve()
        if target == ws_root or ws_root not in target.parents:
            return JSONResponse({"ok": False, "error": "Access denied"}, status_code=403)
        target.mkdir(parents=True, exist_ok=True)
        return JSONResponse({"ok": True, "path": target.relative_to(ws_root).as_posix()})

    app = Starlette(
        routes=[
            Route("/health", health, methods=["GET"]),
            Route("/pair", pair_page, methods=["GET"]),
            Route("/pair-ticket", create_pair_ticket, methods=["POST"]),
            Route("/p/{ticket_id}", redeem_pair_ticket, methods=["GET"]),
            Route("/models", models, methods=["GET"]),
            Route("/tools", tools_exec, methods=["POST"]),
            Route("/files", list_workspace_files, methods=["GET"]),
            Route("/files/mkdir", mkdir_workspace_dir, methods=["POST"]),
            Route("/files/move", move_workspace_file, methods=["POST"]),
            Route("/files/metadata", update_audio_metadata, methods=["POST"]),
            Route("/files/{relpath:path}", serve_workspace_file, methods=["GET"]),
            Route("/files/{relpath:path}", upload_workspace_file, methods=["PUT"]),
            Route("/files/{relpath:path}", delete_workspace_file, methods=["DELETE"]),
            Route("/file", serve_any_file, methods=["GET"]),
            Route("/system-prompt", system_prompt_ep, methods=["GET", "POST"]),
            Route("/reset", reset, methods=["POST"]),
            Route("/reload", reload_agent, methods=["POST"]),
            Route("/chat", chat, methods=["POST"]),
        ],
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "Accept", "X-Atmosphere-Session", "X-File-Path"],
    )
    return app


def main():
    parser = argparse.ArgumentParser(description="Atmosphere Persistent CLI Bridge")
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
    parser.add_argument("--abl-base", default=os.environ.get("ABL_BASE_URL", DEFAULT_ABL_BASE), help="Abliteration.ai base URL")
    parser.add_argument("--abl-key", default="", help="Abliteration.ai API key (or ABL_API_KEY / ~/.Atmosphere-abl-key)")
    parser.add_argument("--abl-model", default="", help="Default ABL model ID")
    args = parser.parse_args()

    abl_key = load_abl_key(args.abl_key)
    try:
        agy_bin = find_agy_binary(args.agy)
    except FileNotFoundError:
        if not abl_key:
            raise
        agy_bin = ""
    workspace = str(Path(args.workspace).resolve())
    token = args.token or secrets.token_urlsafe(24)

    print("Atmosphere Persistent CLI Bridge (Google AI Ultra + Windows ABL)")
    print(f"  agy:       {agy_bin or '(not installed — ABL mode)'}")
    print(f"  ABL:       {'configured' if abl_key else 'not configured'} ({args.abl_base})")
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
    abl_state = AblBridgeState(Path(workspace), args.abl_base, abl_key, args.abl_model)
    app = build_app(state, abl_state=abl_state)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
