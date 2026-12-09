#!/usr/bin/env python3
"""
Local companion tool server for Antigravity Slide-Out.
Provides workspace-confined file editing and shell/code execution over HTTP+JSON
with bearer-token authentication. Zero external dependencies (Python 3 stdlib only).

Usage:
  python server/tool_server.py --root "C:\\Users\\You\\Documents\\remote" --port 8765
"""

import argparse
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def resolve_safe_path(root: Path, rel_path: str) -> Path:
    candidate = (root / (rel_path or ".")).resolve()
    root_resolved = root.resolve()
    if candidate != root_resolved and root_resolved not in candidate.parents:
        raise ValueError("Path escapes the configured workspace root.")
    return candidate


def handle_tool(root: Path, name: str, args: dict) -> dict:
    if name == "list_dir":
        target = resolve_safe_path(root, args.get("path", "."))
        if not target.exists() or not target.is_dir():
            return {"ok": False, "error": f"Directory not found: {target}"}
        entries = []
        for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))[:200]:
            entries.append({
                "name": item.name,
                "type": "dir" if item.is_dir() else "file",
                "size": item.stat().st_size if item.is_file() else None,
            })
        return {"ok": True, "path": str(target.relative_to(root.resolve())) if target != root.resolve() else ".", "entries": entries}

    if name == "read_file":
        target = resolve_safe_path(root, args["path"])
        if not target.exists() or not target.is_file():
            return {"ok": False, "error": f"File not found: {args['path']}"}
        text = target.read_text(encoding="utf-8", errors="replace")
        truncated = len(text) > 32000
        return {"ok": True, "path": args["path"], "content": text[:32000], "truncated": truncated}

    if name == "write_file":
        target = resolve_safe_path(root, args["path"])
        target.parent.mkdir(parents=True, exist_ok=True)
        content = str(args.get("content", ""))
        target.write_text(content, encoding="utf-8")
        return {"ok": True, "path": args["path"], "bytesWritten": len(content.encode("utf-8"))}

    if name == "edit_file":
        target = resolve_safe_path(root, args["path"])
        if not target.exists() or not target.is_file():
            return {"ok": False, "error": f"File not found: {args['path']}"}
        original = target.read_text(encoding="utf-8")
        needle = str(args["target"])
        replacement = str(args.get("replacement", ""))
        count = original.count(needle)
        if count == 0:
            return {"ok": False, "error": "Target string not found in file."}
        updated = original.replace(needle, replacement)
        target.write_text(updated, encoding="utf-8")
        return {"ok": True, "path": args["path"], "replacements": count}

    if name == "run_command":
        cmd = str(args.get("command", "")).strip()
        if not cmd:
            return {"ok": False, "error": "Empty command."}
        timeout = max(1, min(60, int(args.get("timeout_sec", 20))))
        try:
            proc = subprocess.run(
                cmd,
                shell=True,
                cwd=str(root.resolve()),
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
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": f"Command timed out after {timeout}s."}

    if name == "delete_file":
        target = resolve_safe_path(root, args["path"])
        if target == root.resolve():
            return {"ok": False, "error": "Refusing to delete workspace root."}
        if not target.exists():
            return {"ok": False, "error": f"Not found: {args['path']}"}
        if target.is_dir():
            if args.get("recursive", False):
                shutil.rmtree(target)
            else:
                target.rmdir()
        else:
            target.unlink()
        return {"ok": True, "removed": args["path"]}

    if name == "move_file":
        src = resolve_safe_path(root, args["source"])
        dst = resolve_safe_path(root, args["destination"])
        if not src.exists():
            return {"ok": False, "error": f"Source not found: {args['source']}"}
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        return {"ok": True, "source": args["source"], "destination": args["destination"]}

    if name == "make_dir":
        target = resolve_safe_path(root, args["path"])
        target.mkdir(parents=True, exist_ok=True)
        return {"ok": True, "path": args["path"]}

    if name == "run_powershell":
        script = str(args.get("script", "")).strip()
        if not script:
            return {"ok": False, "error": "Empty PowerShell script."}
        timeout = max(1, min(60, int(args.get("timeout_sec", 25))))
        with tempfile.NamedTemporaryFile("w", suffix=".ps1", delete=False, encoding="utf-8") as tf:
            tf.write(script)
            ps_path = tf.name
        try:
            proc = subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps_path],
                cwd=str(root.resolve()),
                capture_output=True,
                text=True,
                timeout=timeout,
            )
            return {"ok": proc.returncode == 0, "exitCode": proc.returncode, "stdout": proc.stdout[-12000:], "stderr": proc.stderr[-8000:]}
        finally:
            try:
                os.unlink(ps_path)
            except OSError:
                pass

    return {"ok": False, "error": f"Unknown tool: {name}"}


def make_handler(root: Path, token: str):
    class ToolHandler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, payload: dict):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self._send_json(204, {})

        def do_GET(self):
            if self.path == "/health":
                self._send_json(200, {"ok": True, "root": str(root.resolve())})
                return
            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self):
            if self.path != "/tool":
                self._send_json(404, {"ok": False, "error": "Not found"})
                return
            auth = self.headers.get("Authorization", "")
            if auth != f"Bearer {token}":
                self._send_json(401, {"ok": False, "error": "Unauthorized: invalid or missing bearer token."})
                return
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
                name = str(data.get("name", ""))
                args = data.get("args") or {}
                result = handle_tool(root, name, args)
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})

        def log_message(self, fmt, *args):
            sys.stdout.write(f"[tool-server] {self.address_string()} - {fmt % args}\n")
            sys.stdout.flush()

    return ToolHandler


def main():
    parser = argparse.ArgumentParser(description="Antigravity Slide-Out local tool server")
    parser.add_argument("--root", default=os.getcwd(), help="Workspace root directory")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Port (default 8765)")
    parser.add_argument("--token", default="", help="Bearer token (auto-generated if omitted)")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    if not root.exists():
        print(f"Error: root directory does not exist: {root}", file=sys.stderr)
        sys.exit(1)

    token = args.token or secrets.token_urlsafe(24)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(root, token))

    print("Antigravity Slide-Out Local Tool Server")
    print(f"  URL:       http://{args.host}:{args.port}")
    print(f"  Workspace: {root}")
    print(f"  Token:     {token}")
    print("Paste the URL and Token into the slide-out's Settings panel.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
        server.server_close()


if __name__ == "__main__":
    main()
