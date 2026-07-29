/**
 * Background service worker: side panel + agent orchestration.
 */
import { runAgent, ensureContentScript } from "../lib/agent.js";
import { DEFAULT_MODEL } from "../lib/openai.js";
import { agent } from "../src/browser-agent/index.js";
import { Events } from "../src/browser-agent/protocol/Events.js";

let running = false;
let stopRequested = false;
/** @type {number | null} */
let activeTabId = null;
/** @type {((answer: string) => void) | null} */
let pendingAskResolve = null;
/** @type {((err: Error) => void) | null} */
let pendingAskReject = null;

/** Browser Agent WebSocket connected? */
let _agentConnected = false;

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

agent.events.on(Events.CONNECTED, () => {
  _agentConnected = true;
  broadcast({ kind: "agent_ws", status: "connected" });
});
agent.events.on(Events.DISCONNECTED, () => {
  _agentConnected = false;
  broadcast({ kind: "agent_ws", status: "disconnected" });
});
agent.events.on(Events.ERROR, () => {
  broadcast({ kind: "agent_ws", status: "error" });
});

// Keep the MV3 service worker alive while the Browser Agent WS should stay up
if (chrome.alarms) {
  chrome.alarms.create("browser-agent-keepalive", { periodInMinutes: 0.4 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "browser-agent-keepalive" && !_agentConnected) {
      try {
        agent.start();
      } catch (_) {
        /* ignore */
      }
    }
  });
}

/**
 * Light yellow overlay on the main webpage while the agent is active.
 * @param {number | null | undefined} tabId
 * @param {boolean} on
 */
async function setPageWorkingOverlay(tabId, on) {
  if (!tabId) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.url || /^(chrome|chrome-extension|edge|about|devtools):/i.test(tab.url)) {
      return;
    }
    await ensureContentScript(tabId);
    await chrome.tabs.sendMessage(tabId, { type: "PN_WORKING_OVERLAY", on: Boolean(on) });
  } catch (_) {
    /* page may not be injectable yet */
  }
}

function clearPendingAsk(errorMessage) {
  if (pendingAskReject && errorMessage) {
    const reject = pendingAskReject;
    pendingAskResolve = null;
    pendingAskReject = null;
    reject(new Error(errorMessage));
    return;
  }
  if (pendingAskResolve) {
    const resolve = pendingAskResolve;
    pendingAskResolve = null;
    pendingAskReject = null;
    resolve("__STOPPED__");
  }
}

/**
 * Pause until the side panel sends PN_USER_ANSWER (or stop).
 * @returns {Promise<string>}
 */
function waitForUserAnswer() {
  return new Promise((resolve, reject) => {
    pendingAskResolve = resolve;
    pendingAskReject = reject;
  });
}

const IDLE_STATUSES = new Set(["done", "fail", "error", "stopped", "idle"]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) return;

  if (message.type === "PN_GET_STATE") {
    sendResponse({ running, defaultModel: DEFAULT_MODEL, asking: Boolean(pendingAskResolve) });
    return;
  }

  if (message.type === "PN_STOP") {
    stopRequested = true;
    clearPendingAsk();
    setPageWorkingOverlay(activeTabId, false);
    sendResponse({ ok: true });
    return;
  }

  if (message.type === "PN_AGENT_START") {
    const url = String(message.url || "").trim();
    if (url) agent.setUrl(url);
    agent.start();
    sendResponse({ ok: true });
    return;
  }

  if (message.type === "PN_AGENT_STOP") {
    agent.stop();
    _agentConnected = false;
    sendResponse({ ok: true });
    return;
  }

  if (message.type === "PN_AGENT_STATUS") {
    sendResponse({ connected: _agentConnected });
    return;
  }

  if (message.type === "PN_USER_ANSWER") {
    const answer = String(message.answer || "").trim();
    if (pendingAskResolve) {
      const resolve = pendingAskResolve;
      pendingAskResolve = null;
      pendingAskReject = null;
      resolve(answer || "Yes");
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false, message: "No pending question" });
    }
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
      pendingAskResolve = null;
      pendingAskReject = null;
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("No active tab found");
        activeTabId = tab.id;

        const stored = await chrome.storage.local.get(["apiKey", "model", "speed"]);
        const apiKey = message.apiKey || stored.apiKey;
        const model = message.model || stored.model || DEFAULT_MODEL;
        const speed = message.speed || stored.speed || "slow";

        if (!apiKey) throw new Error("Save your OpenAI API key in Settings first");

        await setPageWorkingOverlay(activeTabId, true);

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
          waitForUserAnswer,
          onEvent: (event) => {
            broadcast(event);
            // Keep overlay on during work/ask; clear on terminal statuses
            if (event?.kind === "status" && IDLE_STATUSES.has(event.status)) {
              setPageWorkingOverlay(activeTabId, false);
            } else if (
              event?.kind === "status" ||
              event?.kind === "observe" ||
              event?.kind === "action" ||
              event?.kind === "ask"
            ) {
              setPageWorkingOverlay(activeTabId, true);
            }
          },
        });

        sendResponse({ ok: true, result });
      } catch (err) {
        const msg = String(err?.message || err);
        broadcast({ kind: "status", status: "error", message: msg });
        sendResponse({ ok: false, message: msg });
      } finally {
        await setPageWorkingOverlay(activeTabId, false);
        running = false;
        stopRequested = false;
        activeTabId = null;
        pendingAskResolve = null;
        pendingAskReject = null;
      }
    })();

    return true; // async response
  }
});
