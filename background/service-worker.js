/**
 * Background service worker: side panel + agent orchestration.
 */
import { runAgent } from "../lib/agent.js";
import { DEFAULT_MODEL } from "../lib/openai.js";

let running = false;
let stopRequested = false;

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

/**
 * Broadcast progress to the side panel (and any other extension pages).
 * @param {object} event
 */
function broadcast(event) {
  chrome.runtime.sendMessage({ type: "PN_AGENT_EVENT", event }).catch(() => {
    /* side panel may be closed */
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) return;

  if (message.type === "PN_GET_STATE") {
    sendResponse({ running, defaultModel: DEFAULT_MODEL });
    return;
  }

  if (message.type === "PN_STOP") {
    stopRequested = true;
    sendResponse({ ok: true });
    return;
  }

  if (message.type === "PN_RUN") {
    if (running) {
      sendResponse({ ok: false, message: "Agent is already running" });
      return;
    }

    (async () => {
      running = true;
      stopRequested = false;
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("No active tab found");

        const stored = await chrome.storage.local.get(["apiKey", "model", "speed"]);
        const apiKey = message.apiKey || stored.apiKey;
        const model = message.model || stored.model || DEFAULT_MODEL;
        const speed = message.speed || stored.speed || "slow";

        if (!apiKey) throw new Error("Save your OpenAI API key in Settings first");

        broadcast({
          kind: "status",
          status: "running",
          message: `Starting intelligent agent (${speed})…`,
        });

        const result = await runAgent({
          tabId: tab.id,
          goal: message.goal,
          apiKey,
          model,
          speed,
          shouldStop: () => stopRequested,
          onEvent: broadcast,
        });

        sendResponse({ ok: true, result });
      } catch (err) {
        const msg = String(err?.message || err);
        broadcast({ kind: "status", status: "error", message: msg });
        sendResponse({ ok: false, message: msg });
      } finally {
        running = false;
        stopRequested = false;
      }
    })();

    return true; // async response
  }
});
