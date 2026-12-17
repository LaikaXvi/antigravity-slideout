#!/usr/bin/env python3
"""
Atmosphere Windows ABL Bridge Server.
Connects Abliteration.ai (OpenAI-compatible) models to a workspace-confined
Windows backend capable of running scripts (PowerShell, cmd, Python) and
creating, editing, moving, listing, searching, and removing files, while
streaming Atmosphere-compatible SSE events (`status`, `phase`, `steps`, `tool`, `delta`).

Usage:
  python server/abl_bridge.py --workspace "C:\\path\\to\\workspace" --port 8767
"""

import argparse
import asyncio
import difflib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import uvicorn
from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.routing import Route

DEFAULT_ABL_BASE = "https://api.abliteration.ai/v1"
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", ".gradle", "build"}


def load_abl_key(explicit: str | None = None) -> str:
    if explicit and explicit.strip():
        return explicit.strip()
    env_key = os.environ.get("ABL_API_KEY", "").strip()
    if env_key:
        return env_key
    key_file = Path.home() / ".Atmosphere-abl-key"
    if key_file.exists():
        return key_file.read_text(encoding="utf-8").strip()
    return ""


def resolve_safe_path(root: Path, raw_path: str) -> Path:
    clean = (raw_path or ".").strip().replace("\\", "/")
    if clean in ("", ".", "./", "~", "/workspace", "workspace"):
        clean = "."
    elif clean.startswith("/workspace/"):
        clean = clean[len("/workspace/"):]
    p = Path(clean)
    root_resolved = root.resolve()
    candidate = p.resolve() if p.is_absolute() else (root_resolved / p).resolve()
    if candidate != root_resolved and root_resolved not in candidate.parents:
        raise ValueError(f"Path escapes configured workspace root: {raw_path}")
    return candidate


def compute_diff_meta(old_text: str, new_text: str, rel_path: str) -> dict[str, Any]:
    old_lines = old_text.splitlines()
    new_lines = new_text.splitlines()
    diff_lines = list(
        difflib.unified_diff(
            old_lines,
            new_lines,
            fromfile=f"a/{rel_path}",
            tofile=f"b/{rel_path}",
            lineterm="",
            n=2,
        )
    )
    added = sum(1 for ln in diff_lines if ln.startswith("+") and not ln.startswith("+++"))
    removed = sum(1 for ln in diff_lines if ln.startswith("-") and not ln.startswith("---"))
    return {
        "isEdit": True,
        "added": added,
        "removed": removed,
        "diff": "\n".join(diff_lines[:160]),
    }


def format_tool_label(name: str, args: dict[str, Any]) -> str:
    n = (name or "").lower()
    raw_path = str(args.get("path") or args.get("source") or "").strip()
    base = Path(raw_path).name if raw_path else ""
    if n == "list_dir":
        return f"Listing {base}…" if base else "Listing workspace…"
    if n == "read_file":
        return f"Reading {base}…" if base else "Reading file…"
    if n == "write_file":
        return f"Writing {base}…" if base else "Writing file…"
    if n == "edit_file":
        return f"Editing {base}…" if base else "Editing file…"
    if n == "delete_file":
        return f"Removing {base}…" if base else "Removing file…"
    if n == "move_file":
        return f"Moving {base}…" if base else "Moving file…"
    if n == "make_dir":
        return f"Creating {base}…" if base else "Creating directory…"
    if n == "search_files":
        q = str(args.get("query") or "").strip()[:30]
        return f"Searching {q}…" if q else "Searching files…"
    if n == "run_powershell":
        return "Running PowerShell script…"
    if n == "run_python":
        return "Running Python script…"
    if n == "run_command":
        cmd = str(args.get("command") or "").strip().splitlines()[0][:40]
        return f"Running {cmd}…" if cmd else "Running command…"
    if n in ("update_steps", "update_plan"):
        return "Updating tasks…"
    if n == "update_focus":
        return str(args.get("focus") or "Working…").strip()
    return f"Running {n}…"


def execute_windows_tool(root: Path, name: str, args: dict[str, Any]) -> dict[str, Any]:
    root_res = root.resolve()
    try:
        if name == "list_dir":
            target = resolve_safe_path(root_res, str(args.get("path", ".")))
            if not target.exists() or not target.is_dir():
                return {"ok": False, "error": f"Directory not found: {args.get('path', '.')}"}
            recursive = bool(args.get("recursive", False))
            max_depth = max(1, min(5, int(args.get("max_depth", 3) or 3)))
            entries: list[dict[str, Any]] = []
            if not recursive:
                for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))[:250]:
                    entries.append({
                        "name": item.name,
                        "type": "dir" if item.is_dir() else "file",
                        "size": item.stat().st_size if item.is_file() else None,
                    })
            else:
                for cur_root, dirs, files in os.walk(target):
                    dirs[:] = sorted([d for d in dirs if d not in SKIP_DIRS])
                    rel_cur = Path(cur_root).relative_to(target)
                    depth = 0 if str(rel_cur) == "." else len(rel_cur.parts)
                    if depth >= max_depth:
                        dirs[:] = []
                    for d in dirs:
                        rel_p = (Path(cur_root) / d).relative_to(root_res).as_posix()
                        entries.append({"name": rel_p, "type": "dir", "size": None})
                    for f in sorted(files):
                        fp = Path(cur_root) / f
                        rel_p = fp.relative_to(root_res).as_posix()
                        entries.append({"name": rel_p, "type": "file", "size": fp.stat().st_size})
                    if len(entries) >= 300:
                        break
            rel_base = "." if target == root_res else target.relative_to(root_res).as_posix()
            return {"ok": True, "path": rel_base, "entries": entries[:300]}

        if name == "read_file":
            raw = str(args.get("path", ""))
            target = resolve_safe_path(root_res, raw)
            if not target.exists() or not target.is_file():
                return {"ok": False, "error": f"File not found: {raw}"}
            lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
            start = max(1, int(args.get("start_line") or 1))
            end = int(args.get("end_line") or len(lines))
            sliced = "\n".join(lines[start - 1:end])
            truncated = len(sliced) > 32000
            return {
                "ok": True,
                "path": target.relative_to(root_res).as_posix(),
                "totalLines": len(lines),
                "content": sliced[:32000],
                "truncated": truncated,
            }

        if name == "write_file":
            raw = str(args.get("path", ""))
            target = resolve_safe_path(root_res, raw)
            old_text = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else ""
            content = str(args.get("content", ""))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
            rel = target.relative_to(root_res).as_posix()
            meta = compute_diff_meta(old_text, content, rel)
            return {
                "ok": True,
                "path": rel,
                "bytesWritten": len(content.encode("utf-8")),
                "editMeta": meta,
            }

        if name == "edit_file":
            raw = str(args.get("path", ""))
            target = resolve_safe_path(root_res, raw)
            if not target.exists() or not target.is_file():
                return {"ok": False, "error": f"File not found: {raw}"}
            original = target.read_text(encoding="utf-8")
            needle = str(args.get("target", ""))
            replacement = str(args.get("replacement", ""))
            if not needle:
                return {"ok": False, "error": "Target string cannot be empty."}
            count = original.count(needle)
            if count == 0:
                return {"ok": False, "error": "Target string not found in file."}
            updated = original.replace(needle, replacement)
            target.write_text(updated, encoding="utf-8")
            rel = target.relative_to(root_res).as_posix()
            meta = compute_diff_meta(original, updated, rel)
            return {"ok": True, "path": rel, "replacements": count, "editMeta": meta}

        if name == "delete_file":
            raw = str(args.get("path", ""))
            target = resolve_safe_path(root_res, raw)
            if target == root_res:
                return {"ok": False, "error": "Refusing to delete workspace root."}
            if not target.exists():
                return {"ok": False, "error": f"Path not found: {raw}"}
            rel = target.relative_to(root_res).as_posix()
            if target.is_dir():
                if args.get("recursive", False):
                    shutil.rmtree(target)
                else:
                    target.rmdir()
            else:
                target.unlink()
            return {"ok": True, "removed": rel}

        if name == "move_file":
            src_raw = str(args.get("source", ""))
            dst_raw = str(args.get("destination", ""))
            src = resolve_safe_path(root_res, src_raw)
            dst = resolve_safe_path(root_res, dst_raw)
            if src == root_res:
                return {"ok": False, "error": "Cannot move workspace root."}
            if not src.exists():
                return {"ok": False, "error": f"Source not found: {src_raw}"}
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))
            return {
                "ok": True,
                "source": src.relative_to(root_res).as_posix(),
                "destination": dst.relative_to(root_res).as_posix(),
            }

        if name == "make_dir":
            raw = str(args.get("path", ""))
            target = resolve_safe_path(root_res, raw)
            target.mkdir(parents=True, exist_ok=True)
            return {"ok": True, "path": target.relative_to(root_res).as_posix()}

        if name == "search_files":
            query = str(args.get("query", "")).strip()
            if not query:
                return {"ok": False, "error": "Empty search query."}
            base = resolve_safe_path(root_res, str(args.get("path", ".")))
            q_low = query.lower()
            matches: list[dict[str, Any]] = []
            for cur_root, dirs, files in os.walk(base):
                dirs[:] = sorted([d for d in dirs if d not in SKIP_DIRS])
                for fn in sorted(files):
                    fp = Path(cur_root) / fn
                    rel = fp.relative_to(root_res).as_posix()
                    if q_low in fn.lower():
                        matches.append({"file": rel, "line": 0, "text": f"[filename] {rel}"})
                    if fp.stat().st_size <= 512_000:
                        try:
                            for idx, ln in enumerate(fp.read_text(encoding="utf-8", errors="ignore").splitlines(), start=1):
                                if q_low in ln.lower():
                                    matches.append({"file": rel, "line": idx, "text": ln.strip()[:200]})
                                    if len(matches) >= 60:
                                        return {"ok": True, "query": query, "matches": matches}
                        except Exception:
                            pass
            return {"ok": True, "query": query, "matches": matches}

        if name == "run_command":
            cmd = str(args.get("command", "")).strip()
            if not cmd:
                return {"ok": False, "error": "Empty command."}
            cwd_path = resolve_safe_path(root_res, str(args.get("cwd", ".")))
            timeout = max(1, min(120, int(args.get("timeout_sec", 30) or 30)))
            shell_cmd = (
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", cmd]
                if os.name == "nt"
                else ["/bin/sh", "-c", cmd]
            )
            proc = subprocess.run(shell_cmd, cwd=str(cwd_path), capture_output=True, text=True, timeout=timeout)
            return {
                "ok": proc.returncode == 0,
                "exitCode": proc.returncode,
                "stdout": proc.stdout[-12000:],
                "stderr": proc.stderr[-8000:],
            }

        if name == "run_powershell":
            script = str(args.get("script", "")).strip()
            if not script:
                return {"ok": False, "error": "Empty PowerShell script."}
            cwd_path = resolve_safe_path(root_res, str(args.get("cwd", ".")))
            timeout = max(1, min(120, int(args.get("timeout_sec", 30) or 30)))
            with tempfile.NamedTemporaryFile("w", suffix=".ps1", delete=False, encoding="utf-8") as tf:
                tf.write(script)
                ps_path = tf.name
            try:
                proc = subprocess.run(
                    ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps_path],
                    cwd=str(cwd_path),
                    capture_output=True,
                    text=True,
                    timeout=timeout,
                )
                return {
                    "ok": proc.returncode == 0,
                    "exitCode": proc.returncode,
                    "stdout": proc.stdout[-12000:],
                    "stderr": proc.stderr[-8000:],
                }
            finally:
                try:
                    os.unlink(ps_path)
                except OSError:
                    pass

        if name == "run_python":
            code = str(args.get("code", "")).strip()
            if not code:
                return {"ok": False, "error": "Empty Python code."}
            cwd_path = resolve_safe_path(root_res, str(args.get("cwd", ".")))
            timeout = max(1, min(120, int(args.get("timeout_sec", 30) or 30)))
            proc = subprocess.run(
                [sys.executable, "-B", "-c", code],
                cwd=str(cwd_path),
                capture_output=True,
                text=True,
                timeout=timeout,
            )
            return {
                "ok": proc.returncode == 0,
                "exitCode": proc.returncode,
                "stdout": proc.stdout[-12000:],
                "stderr": proc.stderr[-8000:],
            }

        if name == "generate_image":
            import base64
            import urllib.parse
            import urllib.request

            prompt = str(args.get("prompt", "")).strip()
            if not prompt:
                return {"ok": False, "error": "Missing image prompt."}
            width = max(256, min(1536, int(args.get("width", 1024) or 1024)))
            height = max(256, min(1536, int(args.get("height", 1024) or 1024)))
            raw_out = str(args.get("output_path", args.get("path", ""))).strip().replace("\\", "/")
            if not raw_out:
                raw_out = f"generated/img_{secrets.token_hex(4)}.png"
            elif "." not in Path(raw_out).name:
                raw_out = f"{raw_out}.png"
            target = resolve_safe_path(root_res, raw_out)
            target.parent.mkdir(parents=True, exist_ok=True)

            img_bytes = None
            bridge_url = os.environ.get("AG_IMAGE_BRIDGE_URL", "").strip().rstrip("/")
            if bridge_url:
                try:
                    if bridge_url.endswith("/txt2img"):
                        payload = json.dumps({"prompt": prompt, "width": width, "height": height, "steps": 24}).encode()
                    elif bridge_url.endswith("/image/generate"):
                        payload = json.dumps({"prompt": prompt, "width": width, "height": height}).encode()
                    else:
                        if not bridge_url.endswith("/images/generations"):
                            bridge_url = f"{bridge_url}/images/generations"
                        payload = json.dumps({"prompt": prompt, "n": 1, "size": f"{width}x{height}", "response_format": "b64_json"}).encode()
                    req = urllib.request.Request(bridge_url, data=payload, headers={"Content-Type": "application/json"})
                    with urllib.request.urlopen(req, timeout=90) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    if "images" in data and data["images"]:
                        img_bytes = base64.b64decode(data["images"][0].split(",")[-1])
                    elif "data" in data and data["data"]:
                        item = data["data"][0]
                        if item.get("b64_json"):
                            img_bytes = base64.b64decode(item["b64_json"])
                        elif item.get("url"):
                            with urllib.request.urlopen(item["url"], timeout=45) as r2:
                                img_bytes = r2.read()
                    elif data.get("base64"):
                        img_bytes = base64.b64decode(data["base64"])
                except Exception:
                    img_bytes = None

            if not img_bytes:
                enc_p = urllib.parse.quote(prompt, safe="")
                poll_url = f"https://image.pollinations.ai/prompt/{enc_p}?width={width}&height={height}&nologo=true&seed={secrets.randbelow(100000)}"
                req = urllib.request.Request(poll_url, headers={"User-Agent": "AtmosphereBridge/1.0"})
                with urllib.request.urlopen(req, timeout=60) as resp:
                    img_bytes = resp.read()

            if not img_bytes:
                return {"ok": False, "error": "Image generation returned empty bytes."}
            target.write_bytes(img_bytes)
            rel = str(target.relative_to(root_res)).replace("\\", "/")
            return {
                "ok": True,
                "path": rel,
                "url": f"/files/{rel}",
                "bytes": len(img_bytes),
                "markdown": f"![{prompt[:40]}]({rel})",
            }

        return {"ok": False, "error": f"Unknown tool: {name}"}
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "Command timed out."}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


TOOL_SCHEMAS = [
    {
        "type": "function",
        "function": {
            "name": "list_dir",
            "description": "List files and subdirectories in the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative directory path (default '.')"},
                    "recursive": {"type": "boolean"},
                    "max_depth": {"type": "integer"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read text contents of a file in the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "start_line": {"type": "integer"},
                    "end_line": {"type": "integer"},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Create or overwrite a file in the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": "Replace an exact target string in an existing file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "target": {"type": "string"},
                    "replacement": {"type": "string"},
                },
                "required": ["path", "target", "replacement"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "delete_file",
            "description": "Remove a file or directory from the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "recursive": {"type": "boolean", "description": "Required true to delete non-empty directories"},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "move_file",
            "description": "Move or rename a file or directory in the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "source": {"type": "string"},
                    "destination": {"type": "string"},
                },
                "required": ["source", "destination"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "make_dir",
            "description": "Create a directory (including parent directories) in the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_files",
            "description": "Search filenames and text content across the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "path": {"type": "string"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "Run a Windows PowerShell/shell command in the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string"},
                    "cwd": {"type": "string"},
                    "timeout_sec": {"type": "integer"},
                },
                "required": ["command"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_powershell",
            "description": "Execute a multi-line PowerShell script (.ps1) in the Windows workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "script": {"type": "string"},
                    "cwd": {"type": "string"},
                    "timeout_sec": {"type": "integer"},
                },
                "required": ["script"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_python",
            "description": "Execute a Python script on Windows in the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "code": {"type": "string"},
                    "cwd": {"type": "string"},
                    "timeout_sec": {"type": "integer"},
                },
                "required": ["code"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_image",
            "description": "Generate an image from a text prompt via the image bridge and save it into the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "prompt": {"type": "string"},
                    "output_path": {"type": "string"},
                    "width": {"type": "integer"},
                    "height": {"type": "integer"},
                },
                "required": ["prompt"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_steps",
            "description": "Update the live multi-step task checklist.",
            "parameters": {
                "type": "object",
                "properties": {
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": {"type": "string"},
                                "status": {"type": "string"},
                            },
                        },
                    }
                },
                "required": ["steps"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_focus",
            "description": "Update the live shimmering status heading for the current phase.",
            "parameters": {
                "type": "object",
                "properties": {"focus": {"type": "string"}},
                "required": ["focus"],
            },
        },
    },
]

READ_ONLY_TOOLS = {"list_dir", "read_file", "search_files"}


def canonical_tool_name(raw: str) -> str:
    cleaned = (raw or "").strip().split("(")[0].split(":")[-1].split(".")[-1].split("/")[-1].lower()
    aliases = {
        "view_file": "read_file",
        "create_image": "generate_image",
        "draw_image": "generate_image",
        "make_image": "generate_image",
        "text_to_image": "generate_image",
        "write_to_file": "write_file",
        "create_file": "write_file",
        "replace_file_content": "edit_file",
        "rm": "delete_file",
        "remove_file": "delete_file",
        "unlink": "delete_file",
        "mv": "move_file",
        "rename_file": "move_file",
        "mkdir": "make_dir",
        "grep_search": "search_files",
        "find_by_name": "search_files",
        "shell": "run_command",
        "bash": "run_command",
        "powershell": "run_powershell",
        "update_plan": "update_steps",
    }
    return aliases.get(cleaned, cleaned)


def parse_fallback_tool_calls(text: str) -> list[tuple[str, dict[str, Any]]]:
    calls: list[tuple[str, dict[str, Any]]] = []
    for m in re.finditer(r"<tool_call>\s*(\{[\s\S]*?\})\s*</tool_call>", text, re.IGNORECASE):
        try:
            obj = json.loads(m.group(1))
            name = canonical_tool_name(str(obj.get("name", "")))
            args = obj.get("arguments") or obj.get("args") or {}
            if isinstance(args, str):
                args = json.loads(args)
            if name:
                calls.append((name, args if isinstance(args, dict) else {}))
        except Exception:
            pass
    for m in re.finditer(r'<write_file\s+path=["\']([^"\']+)["\']\s*>([\s\S]*?)</write_file>', text, re.IGNORECASE):
        calls.append(("write_file", {"path": m.group(1), "content": m.group(2)}))
    return calls


class AblBridgeState:
    DEFAULT_SYSTEM_PROMPT = (
        "You are Atmosphere running on a Windows host.\n"
        "You can run scripts (run_command, run_powershell, run_python) and create, edit, move, "
        "list, search, and remove files (write_file, edit_file, delete_file, move_file, make_dir, read_file, list_dir, search_files).\n"
        "Rules:\n"
        "1. Only inspect workspace files when the request actually involves workspace files; never list files unprompted.\n"
        "2. For multi-step work, call update_steps and update_focus alongside tool calls.\n"
        "3. Do NOT paste raw console output into your chat reply; summarize results concisely in plain prose."
    )

    def __init__(self, workspace: Path, abl_base: str, abl_key: str, default_model: str = ""):
        self.workspace = workspace.resolve()
        self.abl_base = abl_base.rstrip("/")
        self.abl_key = abl_key
        self.default_model = default_model
        self.cached_models: list[dict[str, Any]] = []
        self.conversations: dict[str, list[dict[str, Any]]] = {}

    @property
    def system_prompt_file(self) -> Path:
        return self.workspace / ".agents" / "system_prompt.txt"

    def get_system_prompt(self) -> str:
        if self.system_prompt_file.is_file():
            raw = self.system_prompt_file.read_text(encoding="utf-8").strip()
            if raw:
                return raw
        return self.DEFAULT_SYSTEM_PROMPT

    def set_system_prompt(self, prompt: str) -> str:
        trimmed = (prompt or "").strip()
        if not trimmed or trimmed == self.DEFAULT_SYSTEM_PROMPT:
            if self.system_prompt_file.exists():
                self.system_prompt_file.unlink()
            return self.DEFAULT_SYSTEM_PROMPT
        self.system_prompt_file.parent.mkdir(parents=True, exist_ok=True)
        self.system_prompt_file.write_text(trimmed, encoding="utf-8")
        return trimmed

    def fetch_models(self) -> list[dict[str, Any]]:
        if not self.abl_key:
            return []
        req = urllib.request.Request(
            f"{self.abl_base}/models",
            headers={"Authorization": f"Bearer {self.abl_key}", "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            items = data.get("data") or []
            out = []
            for m in items:
                mid = str(m.get("id") or "").strip()
                if mid:
                    out.append({"id": mid, "label": mid, "provider": "abl"})
            if out:
                self.cached_models = out
            return out
        except Exception:
            return self.cached_models

    def _call_abl_stream(
        self,
        model: str,
        messages: list[dict[str, Any]],
        include_tools: bool,
    ) -> tuple[int, str, list[dict[str, Any]], str]:
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "stream": True,
        }
        if include_tools:
            payload["tools"] = TOOL_SCHEMAS
            payload["tool_choice"] = "auto"
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            f"{self.abl_base}/chat/completions",
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {self.abl_key}",
                "Content-Type": "application/json",
                "Accept": "text/event-stream",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                content_parts: list[str] = []
                tc_map: dict[int, dict[str, Any]] = {}
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        ev = json.loads(data_str)
                    except Exception:
                        continue
                    choices = ev.get("choices") or []
                    if not choices:
                        continue
                    delta = choices[0].get("delta") or {}
                    if isinstance(delta.get("content"), str):
                        content_parts.append(delta["content"])
                    for tc in delta.get("tool_calls") or []:
                        idx = int(tc.get("index", 0))
                        entry = tc_map.setdefault(idx, {"id": tc.get("id") or f"call_{idx}", "type": "function", "function": {"name": "", "arguments": ""}})
                        if tc.get("id"):
                            entry["id"] = tc["id"]
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            entry["function"]["name"] += fn["name"]
                        if fn.get("arguments"):
                            entry["function"]["arguments"] += fn["arguments"]
                tool_calls = [tc_map[k] for k in sorted(tc_map.keys())]
                return resp.status, "".join(content_parts), tool_calls, ""
        except urllib.error.HTTPError as he:
            err_txt = he.read().decode("utf-8", errors="replace")[:400]
            return he.code, "", [], err_txt
        except Exception as exc:
            return 500, "", [], str(exc)

    async def stream_turn(
        self,
        user_prompt: str,
        model: str = "",
        conversation_id: str | None = None,
        prior_messages: list[dict[str, Any]] | None = None,
    ):
        if not self.abl_key:
            yield {"error": "ABL API key is not configured. Set ABL_API_KEY or run scripts/start-abl-bridge.ps1."}
            return

        cid = conversation_id or f"abl_{secrets.token_hex(6)}"
        chosen_model = (model or "").removeprefix("abl:").strip() or self.default_model
        if not chosen_model:
            models = self.fetch_models()
            chosen_model = models[0]["id"] if models else ""
        if not chosen_model:
            yield {"error": "No ABL model specified or available from /models."}
            return

        sys_prompt = f"{self.get_system_prompt()}\n\nWorkspace root: {self.workspace}"

        history: list[dict[str, Any]] = [{"role": "system", "content": sys_prompt}]
        if cid in self.conversations:
            history.extend(self.conversations[cid][-20:])
        elif prior_messages:
            for pm in prior_messages[-12:]:
                r = pm.get("role")
                c = pm.get("content")
                if r in ("user", "assistant") and isinstance(c, str) and c.strip():
                    history.append({"role": r, "content": c})
        history.append({"role": "user", "content": user_prompt})

        tools_log: list[dict[str, Any]] = []
        phases_log: list[dict[str, Any]] = []
        steps_log: list[dict[str, Any]] = []
        active_phase: dict[str, Any] | None = None
        use_native_tools = True
        final_reply = ""

        def close_phase():
            nonlocal active_phase
            if active_phase and active_phase.get("status") == "running":
                active_phase["status"] = "done"
                active_phase["durationMs"] = int((time.time() - active_phase["_t0"]) * 1000)
                return {k: v for k, v in active_phase.items() if k != "_t0"}
            return None

        yield {"status": "Thinking…"}

        for step_idx in range(12):
            code, content, native_calls, err_txt = await asyncio.to_thread(
                self._call_abl_stream, chosen_model, history, use_native_tools
            )
            if use_native_tools and code in (400, 422):
                use_native_tools = False
                compat_sys = sys_prompt + "\nCompat tool format: <tool_call>{\"name\":\"TOOL\",\"arguments\":{...}}</tool_call>"
                history[0] = {"role": "system", "content": compat_sys}
                code, content, native_calls, err_txt = await asyncio.to_thread(
                    self._call_abl_stream, chosen_model, history, False
                )
            if code < 200 or code >= 300:
                yield {"error": f"ABL HTTP {code}: {err_txt}"}
                return

            parsed_calls: list[tuple[str, str, dict[str, Any]]] = []
            if native_calls:
                for i, tc in enumerate(native_calls):
                    fn = tc.get("function") or {}
                    cname = canonical_tool_name(fn.get("name", ""))
                    try:
                        cargs = json.loads(fn.get("arguments") or "{}")
                    except Exception:
                        cargs = {}
                    if cname:
                        parsed_calls.append((tc.get("id") or f"call_{step_idx}_{i}", cname, cargs if isinstance(cargs, dict) else {}))
            else:
                for i, (cname, cargs) in enumerate(parse_fallback_tool_calls(content)):
                    parsed_calls.append((f"call_{step_idx}_{i}", cname, cargs))

            if not parsed_calls:
                final_reply = content.strip() or "Completed."
                for ch_idx in range(0, len(final_reply), 48):
                    yield {"delta": final_reply[ch_idx:ch_idx + 48]}
                break

            if native_calls:
                history.append({"role": "assistant", "content": content or None, "tool_calls": native_calls})
            else:
                history.append({"role": "assistant", "content": content})

            # Execute read-only tools concurrently
            read_batch = [(cid_t, fn_t, args_t) for cid_t, fn_t, args_t in parsed_calls if fn_t in READ_ONLY_TOOLS]
            precomputed: dict[str, dict[str, Any]] = {}
            if len(read_batch) >= 2:
                results = await asyncio.gather(
                    *[asyncio.to_thread(execute_windows_tool, self.workspace, fn_t, args_t) for _, fn_t, args_t in read_batch]
                )
                for (cid_t, _, _), res_t in zip(read_batch, results):
                    precomputed[cid_t] = res_t

            for call_id, fn_name, args_obj in parsed_calls:
                if fn_name == "update_focus":
                    focus = str(args_obj.get("focus") or "").strip()
                    if focus:
                        closed = close_phase()
                        if closed:
                            yield {"phase": closed}
                        pid = f"p_{len(phases_log) + 1}"
                        active_phase = {"id": pid, "status": "running", "label": focus, "_t0": time.time()}
                        phases_log.append(active_phase)
                        yield {"status": focus}
                        yield {"phase": {"id": pid, "status": "running", "label": focus}}
                    history.append({"role": "tool", "tool_call_id": call_id, "name": fn_name, "content": json.dumps({"ok": True})})
                    continue

                if fn_name == "update_steps":
                    raw_steps = args_obj.get("steps") or []
                    if isinstance(raw_steps, list):
                        steps_log = [
                            {
                                "title": str(s.get("title") or "").strip(),
                                "status": str(s.get("status") or "pending").strip().lower(),
                            }
                            for s in raw_steps[:12]
                            if isinstance(s, dict) and str(s.get("title") or "").strip()
                        ]
                        yield {"steps": steps_log}
                    history.append({"role": "tool", "tool_call_id": call_id, "name": fn_name, "content": json.dumps({"ok": True, "count": len(steps_log)})})
                    continue

                label = format_tool_label(fn_name, args_obj)
                yield {"status": label}
                t0 = time.time()
                yield {"tool": {"id": call_id, "name": fn_name, "label": label, "status": "running", "args": args_obj}}

                res = precomputed.get(call_id)
                if res is None:
                    res = await asyncio.to_thread(execute_windows_tool, self.workspace, fn_name, args_obj)

                dur_ms = int((time.time() - t0) * 1000)
                edit_meta = res.get("editMeta") if isinstance(res, dict) else None
                out_str = json.dumps(res, ensure_ascii=False)[:4000]
                done_tool: dict[str, Any] = {
                    "id": call_id,
                    "name": fn_name,
                    "label": label,
                    "status": "done" if res.get("ok") else "error",
                    "args": args_obj,
                    "output": out_str,
                    "durationMs": dur_ms,
                }
                if isinstance(edit_meta, dict):
                    done_tool.update(edit_meta)
                if res.get("path"):
                    done_tool["relPath"] = res["path"]
                    done_tool["filePath"] = res["path"]
                tools_log.append(done_tool)
                yield {"tool": done_tool}
                history.append({"role": "tool", "tool_call_id": call_id, "name": fn_name, "content": out_str})

        closed = close_phase()
        if closed:
            yield {"phase": closed}

        self.conversations[cid] = [m for m in history[1:] if m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str)][-20:]
        clean_phases = [{k: v for k, v in p.items() if k != "_t0"} for p in phases_log]
        yield {
            "done": True,
            "reply": final_reply or "Completed.",
            "tools": tools_log,
            "phases": clean_phases,
            "steps": steps_log,
            "conversationId": cid,
            "usage": {},
        }


def create_app(state: AblBridgeState, token: str) -> Starlette:
    def authorized(request: Request) -> bool:
        auth = request.headers.get("authorization", "")
        if auth.startswith("Bearer "):
            return secrets.compare_digest(auth[7:].strip(), token)
        return secrets.compare_digest(request.query_params.get("token", ""), token)

    async def health(request: Request):
        return JSONResponse({
            "ok": True,
            "backend": "abl-windows",
            "workspace": str(state.workspace),
            "ablBase": state.abl_base,
            "ablConfigured": bool(state.abl_key),
        })

    async def models(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        items = await asyncio.to_thread(state.fetch_models)
        return JSONResponse({"ok": True, "models": items})

    async def tools_exec(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json()
        name = canonical_tool_name(str(body.get("tool") or body.get("name") or ""))
        args = body.get("args") or body.get("arguments") or {}
        res = await asyncio.to_thread(execute_windows_tool, state.workspace, name, args)
        return JSONResponse(res, status_code=200 if res.get("ok") else 400)

    async def system_prompt_ep(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        if request.method == "POST":
            body = await request.json()
            state.set_system_prompt(str(body.get("systemPrompt") or ""))
        return JSONResponse({
            "ok": True,
            "systemPrompt": state.get_system_prompt(),
            "defaultSystemPrompt": state.DEFAULT_SYSTEM_PROMPT,
            "isCustomSystemPrompt": state.system_prompt_file.is_file(),
        })

    async def reset(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json() if request.headers.get("content-length") else {}
        cid = body.get("conversationId") if isinstance(body, dict) else None
        if cid and cid in state.conversations:
            del state.conversations[cid]
        elif not cid:
            state.conversations.clear()
        return JSONResponse({"ok": True})

    async def image_generate(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json()
        res = execute_windows_tool(state.workspace, "generate_image", body if isinstance(body, dict) else {})
        return JSONResponse(res, status_code=200 if res.get("ok") else 502)

    async def list_files(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        import mimetypes
        inc_hidden = (request.query_params.get("includeHidden") or "").lower() in ("1", "true", "yes")
        ws_root = state.workspace.resolve()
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

    async def move_file(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json()
        from_rel = str(body.get("from") or "").replace("\\", "/").strip().strip("/")
        to_rel = str(body.get("to") or "").replace("\\", "/").strip().strip("/")
        if not from_rel or not to_rel:
            return JSONResponse({"ok": False, "error": "Missing source or destination path"}, status_code=400)
        ws_root = state.workspace.resolve()
        try:
            src = resolve_safe_path(state.workspace, from_rel)
            dst = resolve_safe_path(state.workspace, to_rel)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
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
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json()
        rel = str(body.get("path") or "").replace("\\", "/").strip().strip("/")
        artist = str(body.get("artist") or "").strip()
        has_title = "title" in body and body.get("title") is not None
        title = str(body.get("title") or "").strip() if has_title else None
        if not rel:
            return JSONResponse({"ok": False, "error": "Missing path"}, status_code=400)
        ws_root = state.workspace.resolve()
        try:
            target = resolve_safe_path(state.workspace, rel)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        if target == ws_root or not target.is_file():
            return JSONResponse({"ok": False, "error": "Audio file not found"}, status_code=404)
        embedded = False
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

    async def delete_file(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        rel = request.path_params.get("relpath", "")
        try:
            target = resolve_safe_path(state.workspace, rel)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        if target == state.workspace.resolve() or not target.exists():
            return JSONResponse({"ok": False, "error": "Not found"}, status_code=404)
        import shutil
        if target.is_dir():
            shutil.rmtree(target)
        else:
            target.unlink()
        return JSONResponse({"ok": True, "deleted": rel})

    async def serve_file(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        rel = request.path_params.get("relpath", "")
        try:
            target = resolve_safe_path(state.workspace, rel)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        if not target.is_file():
            return JSONResponse({"ok": False, "error": "Not found"}, status_code=404)
        return FileResponse(str(target))

    async def chat(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        body = await request.json()
        msgs = body.get("messages") or []
        last_user = ""
        for m in reversed(msgs):
            if m.get("role") == "user":
                last_user = str(m.get("content") or "").strip()
                break
        model = str(body.get("model") or "")
        cid = body.get("conversationId")
        wants_sse = "text/event-stream" in request.headers.get("accept", "")

        if wants_sse:
            async def sse_gen():
                async for item in state.stream_turn(last_user, model=model, conversation_id=cid, prior_messages=msgs[:-1]):
                    if item.get("error"):
                        yield f"data: {json.dumps({'delta': 'Error: ' + item['error']})}\n\n"
                        yield "data: [DONE]\n\n"
                        return
                    if item.get("done"):
                        done_payload = {
                            "reply": item["reply"],
                            "conversationId": item["conversationId"],
                            "phases": item.get("phases") or [],
                            "steps": item.get("steps") or [],
                        }
                        yield f"data: {json.dumps(done_payload)}\n\n"
                        yield "data: [DONE]\n\n"
                        return
                    yield f"data: {json.dumps(item)}\n\n"
            return StreamingResponse(sse_gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})

        final_item = None
        async for item in state.stream_turn(last_user, model=model, conversation_id=cid, prior_messages=msgs[:-1]):
            if item.get("error"):
                return JSONResponse({"ok": False, "error": item["error"]}, status_code=500)
            if item.get("done"):
                final_item = item
        return JSONResponse({"ok": True, **(final_item or {})})

    async def upload_file(request: Request):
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

    async def mkdir_dir(request: Request):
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
            Route("/models", models, methods=["GET"]),
            Route("/tools", tools_exec, methods=["POST"]),
            Route("/image/generate", image_generate, methods=["POST"]),
            Route("/system-prompt", system_prompt_ep, methods=["GET", "POST"]),
            Route("/reset", reset, methods=["POST"]),
            Route("/files", list_files, methods=["GET"]),
            Route("/files/mkdir", mkdir_dir, methods=["POST"]),
            Route("/files/move", move_file, methods=["POST"]),
            Route("/files/metadata", update_audio_metadata, methods=["POST"]),
            Route("/files/{relpath:path}", serve_file, methods=["GET"]),
            Route("/files/{relpath:path}", upload_file, methods=["PUT"]),
            Route("/files/{relpath:path}", delete_file, methods=["DELETE"]),
            Route("/chat", chat, methods=["POST"]),
        ]
    )
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    return app


def main():
    parser = argparse.ArgumentParser(description="Atmosphere Windows ABL Bridge Server")
    parser.add_argument("--workspace", default=os.getcwd(), help="Workspace root directory")
    parser.add_argument("--port", type=int, default=8767, help="Port to listen on")
    parser.add_argument("--host", default="127.0.0.1", help="Host to bind")
    parser.add_argument("--token", default="", help="Bearer auth token")
    parser.add_argument("--abl-base", default=os.environ.get("ABL_BASE_URL", DEFAULT_ABL_BASE))
    parser.add_argument("--abl-key", default="", help="Abliteration.ai API key (or set ABL_API_KEY)")
    parser.add_argument("--model", default="", help="Default ABL model ID")
    args = parser.parse_args()

    token = args.token.strip() or secrets.token_urlsafe(24)
    abl_key = load_abl_key(args.abl_key)
    state = AblBridgeState(Path(args.workspace), args.abl_base, abl_key, args.model)
    app = create_app(state, token)
    print(f"Windows ABL Bridge listening on http://{args.host}:{args.port} (workspace={state.workspace})")
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
