/**
 * Background service worker: side panel + agent orchestration.
 */
import { runAgent, ensureContentScript } from "../lib/agent.js";
import { DEFAULT_MODEL } from "../lib/openai.js";
import { agent, startAgentFromStorage } from "../src/browser-agent/index.js";
import { Events } from "../src/browser-agent/protocol/Events.js";
import { withGatewayToken } from "../src/browser-agent/gatewayAuth.js";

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
  // Avoid flipping the Settings UI to Disconnected during Connect's stop→start
  // or while auto-reconnect is intended.
  chrome.storage.local.get(["agentWantConnected"]).then(({ agentWantConnected }) => {
    if (agentWantConnected) {
      broadcast({ kind: "agent_ws", status: "connecting" });
      return;
    }
    broadcast({ kind: "agent_ws", status: "disconnected" });
  });
  setPageWorkingOverlay(agent.lastGatewayTabId || activeTabId, false);
});
agent.events.on(Events.ERROR, () => {
  broadcast({ kind: "agent_ws", status: "error" });
});

/** Remote QA (Browser Gateway) — mirror commands into the side-panel activity log. */
let _gatewayStep = 0;
/**
 * The gateway sends individual commands with no "task finished" signal, so a
 * run is treated as complete once no further command arrives.
 * @type {number | null}
 */
let _gatewaySettleTimer = null;
const GATEWAY_SETTLE_MS = 6000;

function _clearGatewaySettleTimer() {
  if (_gatewaySettleTimer !== null) {
    clearTimeout(_gatewaySettleTimer);
    _gatewaySettleTimer = null;
  }
}

function _scheduleGatewaySettle(failed) {
  _clearGatewaySettleTimer();
  _gatewaySettleTimer = setTimeout(() => {
    _gatewaySettleTimer = null;
    const steps = _gatewayStep;
    _gatewayStep = 0;
    broadcast({
      kind: "status",
      status: failed ? "fail" : "completed",
      message: failed
        ? `Remote QA task finished with errors (${steps} step${steps === 1 ? "" : "s"})`
        : `Remote QA task completed — ${steps} step${steps === 1 ? "" : "s"}`,
    });
    setPageWorkingOverlay(agent.lastGatewayTabId || activeTabId, false);
  }, GATEWAY_SETTLE_MS);
}

function _qaActionDetail(command) {
  const params = command.params || {};
  const action = command.action || "";
  const parts = [];
  if (params.url) parts.push(`url=${params.url}`);
  if (params.selector) parts.push(`selector=${params.selector}`);
  if (params.text != null && params.text !== "") {
    parts.push(`text=${String(params.text).slice(0, 40)}`);
  }
  if (params.script) {
    const s = String(params.script).replace(/\s+/g, " ").trim();
    if (s === "__PAGE_META__") parts.push("check page title/URL");
    else if (s === "__PAGE_INVENTORY__") parts.push("scan fields & links");
    else if (s.startsWith("__BREADCRUMB_LINK__:")) parts.push(`find breadcrumb ${s.split(":")[1] || ""}`);
    else if (s === "location.href") parts.push("read current URL");
    else parts.push(`js=${s.slice(0, 60)}`);
  }
  if (!parts.length) {
    const labels = {
      screenshot: "capture visible tab",
      extract_dom: "read page text/HTML",
      reload: "reload QA tab",
      navigate_back: "browser back",
      navigate_forward: "browser forward",
      scroll: "scroll page / to element",
      set_viewport: "resize viewport (responsive)",
      open_url: "open/navigate URL",
      click: "mouse-click element",
      type: "type into field",
      execute_js: "run page check",
    };
    parts.push(labels[action] || "from Browser Gateway / QA agent");
  }
  return parts.join(" · ");
}

agent.events.on(Events.COMMAND_RECEIVED, (command) => {
  if (!command || command.action === "system.ping") return;
  _clearGatewaySettleTimer();
  // Step 0 means the previous task already settled, so this command starts a
  // new QA task and the side panel should open a fresh request.
  if (_gatewayStep === 0) {
    broadcast({
      kind: "qa_task_start",
      title: command.params?.url
        ? `Remote QA · ${command.params.url}`
        : `Remote QA · ${command.action}`,
    });
  }
  _gatewayStep += 1;
  const detail = _qaActionDetail(command);

  broadcast({
    kind: "status",
    status: "running",
    message: `Remote QA: ${command.action}`,
  });
  broadcast({
    kind: "action",
    step: _gatewayStep,
    action: {
      type: command.action,
      message: detail,
    },
  });

  const tabId = agent.lastGatewayTabId || activeTabId;
  setPageWorkingOverlay(tabId, true);
});
agent.events.on(Events.COMMAND_COMPLETED, (result) => {
  const ok = result?.event !== "command:error";
  broadcast({
    kind: "status",
    status: ok ? "running" : "fail",
    message: ok
      ? "Remote QA step done"
      : `Remote QA error: ${result?.message || "failed"}`,
  });
  // Keep overlay briefly visible during multi-step plans; clear on idle ping bursts
  const tabId = agent.lastGatewayTabId || activeTabId;
  setTimeout(() => setPageWorkingOverlay(tabId, false), 400);
  // No "task finished" signal exists, so settle once commands stop arriving.
  _scheduleGatewaySettle(!ok);
});

// Keep the MV3 service worker alive while the Browser Agent WS should stay up
if (chrome.alarms) {
  chrome.alarms.create("browser-agent-keepalive", { periodInMinutes: 0.4 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== "browser-agent-keepalive" || _agentConnected) return;
    (async () => {
      try {
        const { agentWantConnected } = await chrome.storage.local.get(["agentWantConnected"]);
        if (!agentWantConnected) return;
        await startAgentFromStorage();
      } catch (_) {
        /* ignore */
      }
    })();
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

const IDLE_STATUSES = new Set(["done", "completed", "fail", "error", "stopped", "idle"]);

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
    (async () => {
      try {
        try {
          agent.stop();
        } catch (_) {
          /* ignore */
        }
        const url = String(message.url || "").trim();
        const secret = String(message.gatewaySecret || "").trim();
        const labelFromMsg = Object.prototype.hasOwnProperty.call(message, "agentLabel")
          ? String(message.agentLabel || "").trim()
          : null;
        if (url || secret || labelFromMsg !== null) {
          const stored = await chrome.storage.local.get(["wsUrl", "gatewaySecret", "agentLabel"]);
          const finalUrl = url || stored.wsUrl || "wss://sub-agent-system-production-e8c5.up.railway.app/ws";
          const finalSecret = secret || stored.gatewaySecret || "";
          const toSave = { agentWantConnected: true };
          if (url) toSave.wsUrl = url;
          if (Object.prototype.hasOwnProperty.call(message, "gatewaySecret")) {
            toSave.gatewaySecret = secret;
          }
          if (labelFromMsg !== null) {
            toSave.agentLabel = labelFromMsg;
          }
          await chrome.storage.local.set(toSave);
          agent.setUrl(withGatewayToken(finalUrl, finalSecret));
          await agent.start();
        } else {
          await chrome.storage.local.set({ agentWantConnected: true });
          await startAgentFromStorage();
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, message: String(err?.message || err) });
      }
    })();
    return true; // async sendResponse
  }

  if (message.type === "PN_AGENT_STOP") {
    (async () => {
      try {
        // Clear intent FIRST so SW wake / module reload cannot auto-reconnect
        await chrome.storage.local.set({ agentWantConnected: false });
        agent.stop();
        _agentConnected = false;
        broadcast({ kind: "agent_ws", status: "disconnected" });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, message: String(err?.message || err) });
      }
    })();
    return true;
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
