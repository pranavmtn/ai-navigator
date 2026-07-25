# AI Navigator

**OpenAI-powered Chrome extension** that acts like a browser agent: it reads the page, decides the next step, and performs real user actions — navigate, click, type, scroll, and download images — until your goal is done.

Repository: [github.com/pranavmtn/ai-navigator](https://github.com/pranavmtn/ai-navigator)

## Features

- Natural-language goals (“go to wikipedia and download an image…”)
- Navigates to sites by name or full URL
- Clicks, types (slowly), selects, scrolls, hovers
- Browser controls: back, forward, reload
- Downloads images to `Downloads/PageNavigator/`
- Repeat guard so the agent does not loop the same successful action
- Side panel UI with live activity log and speed control
- API key stored locally in Chrome (`chrome.storage.local`)

## Requirements

- Google Chrome (Manifest V3)
- An [OpenAI API key](https://platform.openai.com/api-keys)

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

## Setup

1. In the side panel **Settings**, paste your OpenAI API key
2. Pick a model (`gpt-4o-mini` default; `gpt-4o` for harder pages)
3. Set **Action speed** to **Slow** (recommended) or Careful
4. Click **Save settings**

## Usage

1. Open any tab (a website, or even a new / internal tab)
2. Open the AI Navigator side panel
3. Describe a goal and click **Run**
4. Watch the teal highlight and activity log
5. Click **Stop** to cancel after the current step

### Example goals

```text
Go to wikipedia, search Indian Independence Day, open the article, download a main image from the page.
```

```text
Navigate to https://example.com, fill the contact form with name Ada Lovelace and email ada@example.com, then submit.
```

```text
Open google, search wireless headphones, open the first result.
```

## How it works

```text
Side panel  →  Service worker (agent loop)  →  OpenAI
                      ↓
              Content script (DOM snapshot + actions)
                      ↓
              Browser APIs (tabs, downloads)
```

1. Snapshot interactive elements and images (`e1`, `e2`, …)
2. OpenAI returns one next JSON action
3. Successful actions are not repeated; the agent moves on or finishes
4. Loop continues (max 30 steps) until `done`, `fail`, stop, or the limit

## Project structure

```text
ai-navigator/
├── manifest.json
├── README.md
├── background/
│   └── service-worker.js
├── content/
│   ├── actions.js
│   └── content.js
├── lib/
│   ├── agent.js
│   └── openai.js
├── sidepanel/
│   ├── index.html
│   ├── sidepanel.css
│   └── sidepanel.js
└── icons/
```

## Permissions

| Permission | Why |
|---|---|
| `sidePanel` | Agent UI |
| `storage` | Save API key / settings locally |
| `scripting` / `activeTab` / `tabs` | Observe and control the active tab |
| `downloads` | Save images to disk |
| `<all_urls>` | Run on sites you visit |
| Network to `api.openai.com` | Model decisions |

## Safety

- You are responsible for complying with each site’s terms of use
- Do not use this to abuse logins, bypass CAPTCHAs, or automate harmful actions
- Password field values are masked in snapshots sent to the model
- Native OS file pickers cannot be fully automated from an extension

## Troubleshooting

| Issue | Fix |
|---|---|
| Changes not applied | Reload the extension on `chrome://extensions`, then Run again |
| Starting on `chrome://…` | Supported — goals like “go to wikipedia” auto-open the site |
| Where did my image go? | Chrome **Downloads** → `PageNavigator/` |
| Actions too fast | Settings → Action speed → **Careful** |
| API errors | Check key, billing, and model name |

## License

MIT — see repository for details if a `LICENSE` file is added.
