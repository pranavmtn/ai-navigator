# AI Navigator

**OpenAI-powered Chrome extension** that acts like a browser agent: it reads the page, decides the next step, and performs real user actions — navigate, click, type, scroll, and download images — until your goal is done.

**Recent update:** a remote **Browser Agent Runtime** layer so an external gateway can control the same browser over WebSocket (protocol v1.0.0), without replacing the existing side-panel AI agent.

Repository: [github.com/pranavmtn/ai-navigator](https://github.com/pranavmtn/ai-navigator)

---

## What this project does

AI Navigator has **two layers** that work side by side:

| Layer | Who uses it | Purpose |
|---|---|---|
| **Local AI agent** | You, in the Chrome side panel | Natural-language goals via OpenAI |
| **Browser Agent Runtime** | External apps / QA gateway | Remote commands over WebSocket |

The local agent is unchanged. The Browser Agent is an extra communication + command-dispatch layer.

---

## Features

### Local AI agent (side panel)

- Natural-language goals (“go to wikipedia and download an image…”)
- Conservative mode: does **only** what you asked (e.g. “can you see this page?” → confirm, then ask what’s next — no random clicks)
- Ask popup: Yes / No / Done / custom answer for back-and-forth
- Navigates to sites by name or full URL
- Clicks, types (slowly), selects, scrolls, hovers
- Browser controls: back, forward, reload
- Downloads images to `Downloads/PageNavigator/`
- Repeat guard so the agent does not loop the same successful action
- Settings gear, newest activity on top, yellow overlay while working (side panel + page)
- **Enter** runs the goal; **Shift+Enter** inserts a new line
- Conversation history for past runs
- API key stored locally in Chrome (`chrome.storage.local`)

### Browser Agent Runtime (recent)

- Persistent WebSocket client with auto-reconnect (exponential backoff)
- Agent registration with a stable UUID (`chrome.storage.local`)
- Heartbeat + ack timeout → force reconnect
- Versioned **Browser Agent Protocol** (`1.0.0`) — shared contract for future agents
- Command dispatcher + pluggable handlers (tabs / dom / screenshot / storage / system / gateway)
- `system.ping` → `pong` (no Chrome APIs; used to verify the wire)
- Settings UI: WebSocket URL + **Connect** / **Disconnect**
- Python gateway sample: WebSocket server + `GET /api/browser/ping`
- MV3 keepalive via `chrome.alarms`

---

## Requirements

- Google Chrome (Manifest V3)
- An [OpenAI API key](https://platform.openai.com/api-keys) (for the local AI agent)
- Optional (for remote control): Python 3.10+ with `websockets` and `aiohttp`

---

## Install from GitHub

```bash
git clone https://github.com/pranavmtn/ai-navigator.git
cd ai-navigator
```

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select the cloned `ai-navigator` folder (the one that contains `manifest.json`)
5. Click the extension icon to open the **side panel**

After pulling updates, click **Reload** on the extension card. If permissions changed (e.g. `alarms`), remove and re-add the extension so Chrome applies them.

---

## Setup — local AI agent

1. Click the **gear icon** (top right) in the side panel
2. Paste your OpenAI API key, pick a model and speed
3. Click **Save settings**

---

## Usage — local AI agent

1. Open any tab (a website, or even a new / internal tab)
2. Open the AI Navigator side panel
3. Describe a goal and press **Enter** (or click **Run**). Use **Shift+Enter** for a new line.
4. Watch the activity log (newest on top). A light yellow overlay means the agent is working.
5. If the agent asks a question, answer with **Yes**, **No**, **Done**, or a custom reply
6. Click **Stop** to cancel after the current step

### Example goals

```text
Can you see this page?
```

```text
Go to wikipedia, search Indian Independence Day, open the article, download a main image from the page.
```

```text
Navigate to https://example.com, fill the contact form with name Ada Lovelace and email ada@example.com, then submit.
```

```text
Open google, search wireless headphones, open the first result.
```

---

## How the local AI agent works

```text
Side panel  →  Service worker (agent loop)  →  OpenAI
                      ↓
              Content script (DOM snapshot + actions)
                      ↓
              Browser APIs (tabs, downloads)
```

1. Snapshot interactive elements and images (`e1`, `e2`, …)
2. OpenAI returns one next JSON action (`click`, `type`, `navigate`, `ask`, `done`, …)
3. Successful actions are not repeated; the agent moves on or finishes
4. Observational goals (“can you see this page?”) short-circuit: confirm → ask what’s next → stop unless you give a concrete task
5. Loop continues (max ~30 steps) until `done`, `fail`, stop, or the limit

---

## Browser Agent Runtime (recent updates)

### Architecture

```text
External app / CLI / REST
        ↓
 Python Gateway (WebSocket + optional REST)
        ↓  ws://…  (register, heartbeat, command, result)
 Chrome service worker → BrowserAgent
        ↓
 CommandDispatcher → Handlers (SystemHandler, TabsHandler, …)
```

`BrowserAgent` only **communicates**. It does not know how Chrome APIs work. Handlers own browser logic (most are stubs except `system.ping`).

### Protocol (`src/browser-agent/protocol/`)

Pure JavaScript contract — no Chrome / WebSocket imports:

| File | Role |
|---|---|
| `ProtocolVersion.js` | `PROTOCOL_VERSION = "1.0.0"` |
| `Actions.js` | Action names (`system.ping`, `tabs.list`, `dom.click`, …) |
| `Events.js` | Lifecycle events (`connected`, `command_received`, …) |
| `Errors.js` | Standard codes (`UNKNOWN_ACTION`, `HANDLER_FAILED`, …) |
| `Capabilities.js` | Capability IDs advertised on register |
| `MessageFactory.js` | Build register / heartbeat / command / result / error |
| `Validators.js` | Validate command / response / registration / heartbeat |

Every message includes `protocolVersion` and `timestamp`.

### Command flow

1. Gateway sends a command (e.g. `system.ping`)
2. `BrowserAgent` normalizes the frame and emits `command_received`
3. `CommandDispatcher` validates and routes by action
4. Handler returns data (or stub “Not implemented”)
5. Agent sends a protocol `result` / `error` back over WebSocket

### Supported actions (status)

| Action | Status |
|---|---|
| `system.ping` | **Implemented** — returns `pong` + agent time + protocol version |
| `tabs.*` / `dom.*` / `screenshot.*` / `storage.*` | Stub handlers (“Not implemented”) |
| Gateway-style browser actions | Routed via `GatewayHandler` (extend as needed) |

### Message examples

**Command (ping)**

```json
{
  "id": "a1b2c3d4-…",
  "type": "command",
  "protocolVersion": "1.0.0",
  "timestamp": "2026-07-30T08:00:00.000Z",
  "action": "system.ping",
  "params": {}
}
```

**Result**

```json
{
  "id": "a1b2c3d4-…",
  "type": "result",
  "protocolVersion": "1.0.0",
  "timestamp": "2026-07-30T08:00:00.024Z",
  "success": true,
  "data": {
    "success": true,
    "message": "pong",
    "timestamp": "2026-07-30T08:00:00.024Z",
    "agentTime": "2026-07-30T08:00:00.024Z",
    "protocolVersion": "1.0.0"
  }
}
```

### Connect from the side panel

1. Gear icon → scroll to **Browser Agent (Remote Control)**
2. Set WebSocket URL (default in code is often `ws://localhost:8080/ws` — match your gateway)
3. Click **Connect** (status should become **Connected**)
4. **Disconnect** stops the socket cleanly

### Run the sample Python gateway

```bash
cd ai-navigator
pip install -r gateway/requirements.txt
python -m gateway
```

- WebSocket: typically `ws://localhost:8765` or `ws://localhost:8080` depending on `BrowserGateway` port
- REST ping: `GET http://localhost:3000/api/browser/ping`

Example response:

```json
{
  "success": true,
  "latency": 5,
  "agent_time": "2026-07-30T08:00:00.024Z",
  "protocol": "1.0.0"
}
```

CLI-style usage:

```python
from gateway import BrowserGateway

browser = BrowserGateway()
await browser.start()
response = await browser.ping()
print(response)
# Ping successful
#   Latency: 24 ms
#   Protocol: 1.0.0
#   Agent Time: …
```

### How to add a new remote command

1. Add the action constant in `src/browser-agent/protocol/Actions.js` (and `ALL_ACTIONS`)
2. Create or extend a handler under `src/browser-agent/handlers/`
3. Register the handler in `BrowserAgent.js`
4. Implement real Chrome logic inside `execute()` when ready

---

## Project structure

```text
ai-navigator/
├── manifest.json
├── README.md
├── background/
│   └── service-worker.js          # Side panel agent + boots Browser Agent
├── content/
│   ├── actions.js                 # Click / type / scroll / overlay helpers
│   └── content.js                 # Snapshot + message bridge
├── lib/
│   ├── agent.js                   # Local OpenAI agent loop
│   └── openai.js                  # Prompts + action parsing
├── sidepanel/
│   ├── index.html
│   ├── sidepanel.css
│   └── sidepanel.js               # UI, ask modal, Connect/Disconnect
├── src/browser-agent/             # Remote Browser Agent Runtime
│   ├── index.js
│   ├── BrowserAgent.js
│   ├── WebSocketClient.js
│   ├── Config.js
│   ├── protocol/                  # Versioned wire contract
│   ├── dispatcher/                # CommandDispatcher + registry
│   └── handlers/                  # system / tabs / dom / …
├── gateway/                       # Python WebSocket + REST sample
│   ├── browser_gateway.py
│   ├── server.py
│   └── requirements.txt
└── icons/
```

---

## Permissions

| Permission | Why |
|---|---|
| `sidePanel` | Agent UI |
| `storage` | API key, settings, agent UUID |
| `scripting` / `activeTab` / `tabs` | Observe and control tabs |
| `downloads` | Save images |
| `alarms` | Keep the MV3 service worker alive for WebSocket |
| `<all_urls>` | Run on sites you visit + allow WS to local gateway |

---

## Safety

- You are responsible for complying with each site’s terms of use
- Do not use this to abuse logins, bypass CAPTCHAs, or automate harmful actions
- Password field values are masked in snapshots sent to the model
- Native OS file pickers cannot be fully automated from an extension
- Remote commands are powerful — only connect to gateways you trust

---

## Troubleshooting

| Issue | Fix |
|---|---|
| Changes not applied | Reload the extension on `chrome://extensions` |
| Service worker status code 15 / `chrome.alarms` undefined | Ensure `alarms` is in `manifest.json`, then remove + re-load the extension |
| `ERR_CONNECTION_REFUSED` on WebSocket | Start the gateway; use the correct port/path (e.g. `/ws` if required) |
| Settings stuck on “Connecting…” | Connection may still be live — check `/api/browser/ping`; reload after UI fixes |
| Port 8080 already in use | Another Python/HTTP server may own it — change gateway or extension URL |
| Starting on `chrome://…` | Supported — goals like “go to wikipedia” auto-open the site |
| Where did my image go? | Chrome **Downloads** → `PageNavigator/` |
| Actions too fast | Settings → Action speed → **Careful** |
| API errors | Check key, billing, and model name |

---

## Changelog (recent)

- **Browser Agent Runtime** under `src/browser-agent/` (WS, register, heartbeat, reconnect)
- **Protocol package** — versioned actions, events, errors, message factories, validators
- **Command dispatcher** + stub handlers; **`system.ping`** implemented
- **Settings UI** — WebSocket URL, Connect / Disconnect
- **Python gateway** — `BrowserGateway.ping()` + `GET /api/browser/ping`
- Conservative ask-user flow for observational goals
- Page + side-panel yellow working overlay
- Service worker `alarms` permission for MV3 keepalive

---

## License

MIT — see repository for details if a `LICENSE` file is added.
