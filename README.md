# Antigravity Slide-Out Framework

A zero-dependency **HTML / CSS / JS** slide-out sidebar framework and Chromium MV3 extension (Chrome, Edge, Brave, Arc) powered by Gemini Function Calling with **browser operation**, **local file editing**, and **code execution** tools.

## Features

- **In-browser Shadow DOM slide-out:** Click the toolbar icon right of the URL bar (or press `Alt+Shift+A`) on any webpage. Works even when Edge's native Sidebar is disabled.
- **Browser operation tools (built in):** `read_page`, `click_element`, `type_text`, `scroll_page`, `navigate`.
- **Local file editing & code execution:** Connect to the included zero-dependency Python companion server (`server/tool_server.py`) for workspace-confined `list_dir`, `read_file`, `write_file`, `edit_file`, and `run_command`.
- **Safety confirmation:** Sensitive actions (writes, shell commands, clicks, typing, navigation) prompt **Allow / Deny** inline unless you enable auto-approve in Settings.
- **GitHub CI & auto-release pipeline:** `.github/workflows/release.yml` validates the extension, packages `antigravity-slideout.zip`, and publishes GitHub Releases on `v*` tags (with an in-extension **Check for updates** button).

## Install in Chrome / Edge / Brave

1. Extract `antigravity-slideout.zip` into a folder.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted folder (containing `manifest.json`).
4. Pin **Antigravity Slide-Out** next to the URL bar, open any webpage, and click the icon.
5. Open **Settings (gear icon)**, enter your Gemini API key, and click **Save**.

## Enable Local File Editing & Code Execution

Run the zero-dependency companion server on your machine:

```bash
python server/tool_server.py --root "C:\Users\Layla Branom\Documents\remote" --port 8765
```

It prints a one-time bearer token. In the slide-out's **Settings**:
1. Check **Local file editing & code execution**.
2. Set **Local Tool Server URL** to `http://127.0.0.1:8765` (or your private Tailscale/tunnel URL).
3. Paste the printed **Token** and click **Save**.

## GitHub CI & Releases (`LaikaXvi/antigravity-slideout`)

Push this directory to `https://github.com/LaikaXvi/antigravity-slideout`:
- Every push / PR to `main` validates `manifest.json`, checks JS & Python syntax, and uploads `antigravity-slideout.zip` as an artifact.
- Pushing a version tag (e.g. `git tag v1.2.0 && git push --tags`) or running the workflow manually publishes a GitHub Release with `antigravity-slideout.zip` attached, which the extension's **Check for updates** button detects automatically.
