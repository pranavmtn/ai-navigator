# AI Navigator

**OpenAI-powered Chrome extension** that acts like a browser agent: it reads the page, decides the next step, and performs real user actions — navigate, click, type, scroll, and download images — until your goal is done.

It also speaks the **Browser Agent Protocol (v1.0.0)** so the [QA sub-agent system](https://github.com/pranavmtn/sub-agent-system) can remote-control the same browser over WebSocket (form fill, screenshots, DOM extract, etc.).

Repository: [github.com/pranavmtn/ai-navigator](https://github.com/pranavmtn/ai-navigator)

---

## What this project does

AI Navigator has **two layers** that work side by side:

| Layer | Who uses it | Purpose |
|---|---|---|
| **Local AI agent** | You, in the Chrome side panel | Natural-language goals via OpenAI |
| **Browser Agent Runtime** | QA-sub-agent / Browser Gateway | Remote commands over WebSocket |

The local agent is unchanged. The Browser Agent is an extra communication + command-dispatch layer used by the QA planner/execute pipeline.

---

## Features

### Local AI agent (side panel)

- Natural-language goals (“go to wikipedia and download an image…”)
- Conservative mode: does **only** what you asked
- Ask popup: Yes / No / Done / custom answer
- Clicks, types, selects, scrolls, hovers
- Downloads images to `Downloads/PageNavigator/`
- Settings gear, conversation history, yellow working overlay

### Browser Agent Runtime (QA Gateway)

- Persistent WebSocket client with auto-reconnect
- Registers as `chrome_extension` with a stable UUID
- Heartbeat + ack; speaks protocol `1.0.0`
- **GatewayHandler** implements the actions the QA Browser Gateway sends
- Side panel: WebSocket URL + **Connect** / **Disconnect**
- Default URL for QA: `ws://localhost:8080/ws`

---

## Requirements

- Google Chrome (Manifest V3)
- An [OpenAI API key](https://platform.openai.com/api-keys) (for the local AI agent only)
- For remote QA control: run **QA-sub-agent** (`Visual QA Agent.py`) so the Browser Gateway listens on `:8080`

---

## Install

```bash
git clone https://github.com/pranavmtn/ai-navigator.git
cd ai-navigator
```

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this folder (contains `manifest.json`)
4. Open the **side panel** from the extension icon

After code updates: click **Reload** on the extension card. If permissions changed, remove and re-add the extension.

---

## Setup — connect to QA Browser Gateway

1. Start QA-sub-agent:

```bash
cd path/to/QA-sub-agent
python "Visual QA Agent.py"
```

2. In the extension side panel → **Browser Agent (Remote Control)**
3. WebSocket URL: `ws://localhost:8080/ws`
4. Click **Connect** (status → **Connected**)
5. Confirm: http://127.0.0.1:8080/agents shows `chrome_extension`
6. Run tests at http://localhost:5000/browser-gateway-test

Do **not** point the extension at the old sample gateway (`python -m gateway` on `:8765` / `:3000`) when using QA-sub-agent — that is a legacy ping harness and speaks a different reply shape.

---

## Architecture (v1.4) — DOM-first automation

Remote QA and the local side-panel agent now share the same semantic page model:

```text
DOM-first observation (read_page / PN_SNAPSHOT)
  → ref-based interaction (click_ref / type_ref / …)
  → DOM verification (read_page again)
  → final proof screenshot (capture_proof)
```

Screenshots are **not** used for every step. They are reserved for:

1. Final completion / failure proof (`capture_proof`)
2. Explicit user requests
3. Visual-only cases (canvas, maps, charts, video, layout defects) with a recorded `reason`

### New gateway actions

| Action | Purpose |
|---|---|
| `read_page` | Semantic snapshot with refs (`e1`…) — **no screenshot** |
| `click_ref` / `double_click_ref` / `hover_ref` | Act by `snapshotId` + `ref` via content script |
| `type_ref` / `clear_ref` / `select_ref` / `set_checked_ref` | Form control by ref (value verified) |
| `press_key` / `scroll_ref` | Keyboard / scroll-into-view by ref |
| `wait_for_page` | readyState + MutationObserver quiet period |
| `capture_proof` | Clean final evidence PNG (clears overlays first) |

Legacy `click` / `type` / `extract_dom` / `screenshot` remain for compatibility.

### Examples

**read_page**
```json
{ "action": "read_page", "params": {} }
```

**click_ref**
```json
{
  "action": "click_ref",
  "params": { "snapshotId": "snapshot-…", "ref": "e12" }
}
```

**type_ref**
```json
{
  "action": "type_ref",
  "params": {
    "snapshotId": "snapshot-…",
    "ref": "e8",
    "text": "test@example.com",
    "clearFirst": true,
    "pressEnter": false
  }
}
```

**wait_for_page**
```json
{
  "action": "wait_for_page",
  "params": { "timeoutMs": 10000, "quietPeriodMs": 500 }
}
```

**capture_proof**
```json
{
  "action": "capture_proof",
  "params": {
    "purpose": "final_confirmation",
    "status": "passed",
    "summary": "Contact form submitted",
    "fullPage": false
  }
}
```

Stale refs return `STALE_SNAPSHOT` — call `read_page` again before acting.

---

## Gateway actions (implemented)

These are what the QA planner/execute agents call:

| Action | Status | Notes |
|---|---|---|
| `system.ping` | Done | Health check / agent id |
| `open_url` | Done | Opens/navigates a real http(s) tab |
| `read_page` | Done | Semantic DOM/a11y snapshot + refs |
| `click_ref` / `type_ref` / … | Done | Preferred DOM-first path |
| `wait_for_page` | Done | Page settle / quiet DOM |
| `capture_proof` | Done | Final clean evidence screenshot |
| `screenshot` | Done | Legacy / visual fallback (pass `reason`) |
| `extract_dom` | Done | HTML + text excerpt (legacy) |
| `click` | Done | CSS selector / CDP mouse (legacy fallback) |
| `scroll` | Done | Real mouse-wheel via CDP (fallback: JS scroll) |
| `execute_js` | Done | MV3-safe builtins + static DOM probes (no eval/Function) |
| `type` | Done | Inputs, textareas, **selects**, checkbox/radio (legacy) |
| `reload` | Done | Reload current tab |
| `close_tab` | Done | Close current usable tab |
| `navigate_back` / `navigate_forward` | Done | Tab history via `chrome.tabs.goBack` / `goForward` |
| `set_viewport` | Done | Responsive viewport presets |

Stub handlers still exist for older names (`tabs.*`, `dom.*`, …) — prefer the gateway action names above.

### Wire format (QA gateway)

Commands arrive as:

```json
{
  "commandId": "…",
  "sessionId": "…",
  "jobId": "…",
  "action": "type",
  "params": { "selector": "input[name=firstname]", "text": "Ada", "clearFirst": true },
  "protocolVersion": "1.0.0"
}
```

Results go back as:

```json
{
  "event": "command:result",
  "commandId": "…",
  "data": { "typed": true },
  "protocolVersion": "1.0.0"
}
```

---

## Usage — local AI agent

1. Open any tab
2. Open the side panel
3. Paste OpenAI key in settings (gear)
4. Describe a goal → **Enter** / **Run**

Example goals: “Can you see this page?”, “Go to wikipedia…”, “Fill the contact form…”.

---

## How remote QA form-fill works

```text
QA UI (instructions)
   → Planner agent (inventory fields + LLM plan)
   → Execute agent (type / click / execute_js)
   → Browser Gateway :8080
   → This extension (GatewayHandler)
   → Live Chrome tab
```

The extension does **not** plan by itself for remote QA — it only executes protocol actions. Planning lives in QA-sub-agent.

---

## Project structure

```text
page-navigator/
├── manifest.json
├── README.md
├── background/service-worker.js
├── content/                 # Local AI agent DOM helpers
├── lib/                     # Local OpenAI agent loop
├── sidepanel/               # UI + Connect/Disconnect
├── src/browser-agent/       # Remote Browser Agent Runtime
│   ├── BrowserAgent.js
│   ├── handlers/GatewayHandler.js   ← QA gateway actions
│   └── protocol/
└── gateway/                 # LEGACY sample ping server (optional; prefer QA-sub-agent)
```

---

## Permissions

| Permission | Why |
|---|---|
| `sidePanel` | Agent UI |
| `storage` | API key, settings, agent UUID |
| `scripting` / `activeTab` / `tabs` | Observe and control tabs |
| `downloads` | Save images (local agent) |
| `alarms` | Keep MV3 service worker alive for WebSocket |
| `<all_urls>` | Sites you visit + local gateway WS |

---

## Troubleshooting

| Issue | Fix |
|---|---|
| Changes not applied | **Reload** extension on `chrome://extensions` |
| `/agents` empty | Connect to `ws://localhost:8080/ws` while QA Flask is running |
| `No agent connected` on `:3000` | You hit the **legacy** sample gateway — use QA-sub-agent `:8080` |
| Timeout after connect | Reload extension; ensure only one gateway owns port 8080 |
| Form fields not filling | Reload extension (needs latest `GatewayHandler`); check selector in plan logs |
| `execute_js` empty result | Use latest handler (`Function`, not `eval`) |

---

## Changelog (relevant)

- GatewayHandler: `open_url`, `click` (CDP mouse), `scroll` (CDP wheel), `type`, `extract_dom`, `screenshot`, `execute_js`, `reload`, `navigate_back`, `navigate_forward`, `close_tab`, `system.ping`
- Clicks/scrolls use `chrome.debugger` → real OS cursor; falls back to DOM if attach fails
- `type` supports select / checkbox / radio + stronger input events
- Align with QA-sub-agent Browser Gateway on `ws://localhost:8080/ws`

---

## License

MIT — see repository for details if a `LICENSE` file is added.
