/**
 * Side panel UI for AI Page Navigator.
 */

const els = {
  apiKey: document.getElementById("apiKey"),
  model: document.getElementById("model"),
  speed: document.getElementById("speed"),
  saveSettings: document.getElementById("saveSettings"),
  settingsMsg: document.getElementById("settingsMsg"),
  settingsBtn: document.getElementById("settingsBtn"),
  settingsClose: document.getElementById("settingsClose"),
  settingsModal: document.getElementById("settingsModal"),
  askModal: document.getElementById("askModal"),
  askTitle: document.getElementById("askTitle"),
  askPermissionBanner: document.getElementById("askPermissionBanner"),
  askQuestion: document.getElementById("askQuestion"),
  askYes: document.getElementById("askYes"),
  askNo: document.getElementById("askNo"),
  askDone: document.getElementById("askDone"),
  askCustom: document.getElementById("askCustom"),
  askCustomLabel: document.getElementById("askCustomLabel"),
  askSend: document.getElementById("askSend"),
  goal: document.getElementById("goal"),
  runBtn: document.getElementById("runBtn"),
  stopBtn: document.getElementById("stopBtn"),
  clearLogBtn: document.getElementById("clearLogBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  chatLabel: document.getElementById("chatLabel"),
  log: document.getElementById("log"),
  statusBadge: document.getElementById("statusBadge"),
  stepLabel: document.getElementById("stepLabel"),
  latestActivity: document.getElementById("latestActivity"),
  activityAccordion: document.getElementById("activityAccordion"),
  workingOverlay: document.getElementById("workingOverlay"),
  wsUrl: document.getElementById("wsUrl"),
  agentStartBtn: document.getElementById("agentStartBtn"),
  agentStopBtn: document.getElementById("agentStopBtn"),
  agentStatusMsg: document.getElementById("agentStatusMsg"),
  outputCard: document.getElementById("outputCard"),
  outputBody: document.getElementById("outputBody"),
  outputStatus: document.getElementById("outputStatus"),
  conversationsCard: document.getElementById("conversationsCard"),
  conversationsList: document.getElementById("conversationsList"),
  clearConversationsBtn: document.getElementById("clearConversationsBtn"),
};

let running = false;
let asking = false;

/** @type {Array<object>} */
let pastConversations = [];

/** @type {object|null} */
let currentConversation = null;

const WORKING_STATUSES = new Set([
  "running",
  "observing",
  "thinking",
  "asking",
]);

const FINISHED_STATUSES = new Set(["done", "fail", "error", "stopped"]);

function setWorking(on) {
  if (on) {
    els.workingOverlay.hidden = false;
    document.body.classList.add("working");
  } else {
    els.workingOverlay.hidden = true;
    document.body.classList.remove("working");
  }
}

function setRunning(isRunning) {
  running = isRunning;
  els.runBtn.disabled = isRunning;
  els.stopBtn.disabled = !isRunning;
  els.goal.disabled = isRunning && !asking;
  if (els.newChatBtn) els.newChatBtn.disabled = isRunning;
  if (!isRunning) {
    setWorking(false);
    hideAskModal();
  }
}

function setStatus(status) {
  const label = status || "idle";
  els.statusBadge.textContent = label;
  els.statusBadge.className = `badge ${label}`;
  if (WORKING_STATUSES.has(label) || asking) {
    setWorking(true);
  } else if (!running) {
    setWorking(false);
  }
}

function showSettingsMsg(text, isError = false) {
  els.settingsMsg.hidden = !text;
  els.settingsMsg.textContent = text || "";
  els.settingsMsg.className = isError ? "hint error" : "hint";
}

function openSettingsModal() {
  els.settingsModal.hidden = false;
}

function closeSettingsModal() {
  els.settingsModal.hidden = true;
}

function showAskModal(question, permission = false) {
  asking = true;
  els.askQuestion.textContent = question || "What should I do next?";
  els.askCustom.value = "";
  els.askModal.hidden = false;
  els.askModal.classList.toggle("permission", Boolean(permission));
  if (els.askPermissionBanner) {
    els.askPermissionBanner.hidden = !permission;
  }
  if (els.askTitle) {
    els.askTitle.textContent = permission ? "Permission required" : "Agent question";
  }
  if (els.askCustomLabel) {
    els.askCustomLabel.textContent = permission
      ? "Or type a different instruction (skips this change)"
      : "Or type a specific next task";
  }
  if (els.askCustom) {
    els.askCustom.placeholder = permission
      ? "Example: No — click Contact instead"
      : "Example: download the main logo\n(Yes/No alone will not start browsing)";
  }
  setStatus("asking");
  setWorking(true);
  els.goal.disabled = true;
  els.askCustom.focus();
}

function hideAskModal() {
  asking = false;
  els.askModal.hidden = true;
  els.askModal.classList.remove("permission");
  if (els.askPermissionBanner) els.askPermissionBanner.hidden = true;
}

async function sendUserAnswer(answer) {
  const text = String(answer || "").trim();
  if (!text) return;
  hideAskModal();
  prependLog({
    kind: "ask",
    title: "Your answer",
    body: text,
  });
  setStatus("running");
  await chrome.runtime.sendMessage({ type: "PN_USER_ANSWER", answer: text });
}

function truncate(text, max = 90) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function setLatestActivity(title, body) {
  if (!els.latestActivity) return;
  const line = [title, body].filter(Boolean).join(" — ");
  const text = truncate(line, 120) || "No activity yet";
  els.latestActivity.textContent = text;
  els.latestActivity.classList.toggle("empty", text === "No activity yet");
  els.latestActivity.title = line || "";
}

function createConversation(goal) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    goal: goal || "",
    status: "running",
    result: "",
    activities: [],
    createdAt: Date.now(),
  };
}

function conversationHasContent(conv) {
  if (!conv) return false;
  return Boolean(
    conv.goal ||
      conv.result ||
      (Array.isArray(conv.activities) && conv.activities.length > 0)
  );
}

async function persistConversations() {
  await chrome.storage.local.set({
    pastConversations: pastConversations.slice(0, 40),
  });
}

function renderConversations() {
  if (!els.conversationsList || !els.conversationsCard) return;
  els.conversationsList.innerHTML = "";

  if (!pastConversations.length) {
    els.conversationsCard.hidden = true;
    return;
  }

  els.conversationsCard.hidden = false;

  for (const conv of pastConversations) {
    const details = document.createElement("details");
    details.className = "conversation-item";

    const summary = document.createElement("summary");
    const top = document.createElement("div");
    top.className = "conversation-item-top";
    const strong = document.createElement("strong");
    strong.textContent = truncate(conv.goal || "Untitled", 48) || "Untitled";
    const status = document.createElement("span");
    status.className = "muted";
    status.textContent = conv.status || "";
    top.append(strong, status);

    const preview = document.createElement("div");
    preview.className = "conversation-preview";
    const latest =
      conv.activities?.[0] ||
      (conv.result
        ? { title: "Result", body: conv.result }
        : { title: "", body: "No activity" });
    preview.textContent = truncate(
      [latest.title, latest.body].filter(Boolean).join(" — "),
      100
    );
    summary.append(top, preview);

    const body = document.createElement("div");
    body.className = "conversation-body";

    if (conv.result) {
      const resultEl = document.createElement("div");
      resultEl.className = "conv-result";
      resultEl.textContent = conv.result;
      body.append(resultEl);
    }

    const ol = document.createElement("ol");
    ol.className = "conv-log";
    for (const item of conv.activities || []) {
      const li = document.createElement("li");
      const t = document.createElement("strong");
      t.textContent = item.title || "";
      const b = document.createElement("div");
      b.textContent = item.body || "";
      li.append(t, b);
      ol.append(li);
    }
    if (ol.children.length) body.append(ol);

    const restoreBtn = document.createElement("button");
    restoreBtn.type = "button";
    restoreBtn.className = "btn ghost btn-sm";
    restoreBtn.textContent = "Use this goal again";
    restoreBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (running) return;
      els.goal.value = conv.goal || "";
      els.goal.focus();
    });
    body.append(restoreBtn);

    details.append(summary, body);
    els.conversationsList.append(details);
  }
}

function archiveCurrentConversation() {
  if (!conversationHasContent(currentConversation)) {
    currentConversation = null;
    return;
  }
  pastConversations.unshift({
    ...currentConversation,
    activities: [...(currentConversation.activities || [])],
  });
  currentConversation = null;
  persistConversations();
  renderConversations();
}

function resetCurrentUi({ keepGoal = false } = {}) {
  els.log.innerHTML = "";
  els.stepLabel.textContent = "";
  setLatestActivity("", "");
  clearOutput();
  if (!keepGoal) els.goal.value = "";
  if (els.activityAccordion) els.activityAccordion.open = false;
  if (els.chatLabel) els.chatLabel.textContent = "Current chat";
  setStatus("idle");
}

function startNewChat({ keepGoal = false } = {}) {
  if (running) return;
  archiveCurrentConversation();
  resetCurrentUi({ keepGoal });
  currentConversation = null;
}

/** Newest entries at the top */
function prependLog({ kind, title, body, ok }) {
  const entry = {
    kind: kind || "status",
    title: title || "",
    body: body || "",
    ok,
    at: Date.now(),
  };

  if (currentConversation) {
    currentConversation.activities.unshift(entry);
  }

  setLatestActivity(entry.title, entry.body);

  const li = document.createElement("li");
  if (ok === false) li.className = "err";
  else if (kind === "ask") li.className = "ask";
  else if (kind === "status") li.className = "info";
  else li.className = "ok";

  const meta = document.createElement("div");
  meta.className = "meta";
  const strong = document.createElement("strong");
  strong.textContent = title;
  const time = document.createElement("span");
  time.textContent = new Date().toLocaleTimeString();
  meta.append(strong, time);

  const bodyEl = document.createElement("div");
  bodyEl.className = "body";
  bodyEl.textContent = body;

  li.append(meta, bodyEl);
  els.log.insertBefore(li, els.log.firstChild);
  els.log.scrollTop = 0;
}

function clearOutput() {
  if (!els.outputCard) return;
  els.outputCard.hidden = true;
  els.outputCard.classList.remove("fail");
  els.outputBody.textContent = "";
  els.outputStatus.textContent = "";
}

/**
 * Show the agent's final answer prominently (summary, extraction, etc.).
 * @param {string} text
 * @param {string} status
 */
function showOutput(text, status = "done") {
  if (!els.outputCard) return;
  const body = String(text || "").trim();
  if (!body) return;
  els.outputCard.hidden = false;
  els.outputCard.classList.toggle("fail", status === "fail" || status === "error");
  els.outputStatus.textContent = status || "done";
  els.outputBody.textContent = body;
  if (currentConversation) {
    currentConversation.result = body;
    currentConversation.status = status || "done";
  }
}

function looksLikeMetaOnly(message) {
  const m = String(message || "").trim().toLowerCase();
  if (!m) return true;
  if (
    /^(the .+ has been summarized|task completed|done|completed|summary (is )?ready|i have summarized)/i.test(
      m
    ) &&
    m.length < 160 &&
    !m.includes(":")
  ) {
    return true;
  }
  return false;
}

function formatAction(action) {
  try {
    return JSON.stringify(action);
  } catch (_) {
    return String(action);
  }
}

async function loadSettings() {
  const data = await chrome.storage.local.get([
    "apiKey",
    "model",
    "speed",
    "goal",
    "pastConversations",
    "wsUrl",
  ]);
  if (data.apiKey) els.apiKey.value = data.apiKey;
  if (data.model) els.model.value = data.model;
  if (data.speed) els.speed.value = data.speed;
  if (data.goal) els.goal.value = data.goal;
  if (data.wsUrl && els.wsUrl) els.wsUrl.value = data.wsUrl;
  if (Array.isArray(data.pastConversations)) {
    pastConversations = data.pastConversations;
    renderConversations();
  }

  setLatestActivity("", "");

  const state = await chrome.runtime.sendMessage({ type: "PN_GET_STATE" }).catch(() => null);
  if (state?.running) {
    setRunning(true);
    setStatus("running");
  }

  const agentState = await chrome.runtime.sendMessage({ type: "PN_AGENT_STATUS" }).catch(() => null);
  if (agentState?.connected) {
    setAgentConnected(true);
  }
}

async function runGoal() {
  if (running) return;

  const goal = els.goal.value.trim();
  if (!goal) {
    prependLog({
      kind: "status",
      title: "Missing goal",
      body: "Describe what you want done on the page.",
      ok: false,
    });
    return;
  }

  await chrome.storage.local.set({ goal });

  // Each finished task becomes its own conversation when you run again
  if (
    currentConversation &&
    FINISHED_STATUSES.has(currentConversation.status) &&
    conversationHasContent(currentConversation)
  ) {
    archiveCurrentConversation();
  }

  els.log.innerHTML = "";
  clearOutput();
  if (els.activityAccordion) els.activityAccordion.open = false;

  currentConversation = createConversation(goal);
  if (els.chatLabel) {
    els.chatLabel.textContent = truncate(goal, 36) || "Current chat";
  }

  setRunning(true);
  setWorking(true);
  setStatus("running");
  prependLog({ kind: "status", title: "Started", body: goal });

  try {
    const response = await chrome.runtime.sendMessage({
      type: "PN_RUN",
      goal,
      apiKey: els.apiKey.value.trim() || undefined,
      model: els.model.value,
      speed: els.speed.value || "slow",
    });

    if (!response?.ok) {
      setStatus("error");
      prependLog({
        kind: "status",
        title: "Error",
        body: response?.message || "Agent failed",
        ok: false,
      });
      showOutput(response?.message || "Agent failed", "error");
    } else {
      const status = response.result?.status || "done";
      const message = response.result?.message || status;
      setStatus(status);
      if (currentConversation) currentConversation.status = status;
      prependLog({
        kind: "status",
        title: `Finished: ${status}`,
        body: message,
        ok: status === "done",
      });
      showOutput(message, status);
    }
  } catch (err) {
    setStatus("error");
    const msg = String(err?.message || err);
    if (currentConversation) currentConversation.status = "error";
    prependLog({
      kind: "status",
      title: "Error",
      body: msg,
      ok: false,
    });
    showOutput(msg, "error");
  } finally {
    setRunning(false);
    persistConversations();
  }
}

els.settingsBtn.addEventListener("click", openSettingsModal);
els.settingsClose.addEventListener("click", closeSettingsModal);
els.settingsModal.addEventListener("click", (e) => {
  if (e.target?.dataset?.close === "settings") closeSettingsModal();
});

els.saveSettings.addEventListener("click", async () => {
  const apiKey = els.apiKey.value.trim();
  const model = els.model.value;
  const speed = els.speed.value || "slow";
  await chrome.storage.local.set({ apiKey, model, speed });
  showSettingsMsg(apiKey ? "Settings saved." : "Saved (API key empty).", !apiKey);
});

function setAgentConnected(connected) {
  if (els.agentStartBtn) els.agentStartBtn.disabled = connected;
  if (els.agentStopBtn) els.agentStopBtn.disabled = !connected;
  showAgentStatus(connected ? "Connected" : "Disconnected", !connected);
}

function showAgentStatus(text, isError = false) {
  if (!els.agentStatusMsg) return;
  els.agentStatusMsg.hidden = !text;
  els.agentStatusMsg.textContent = text || "";
  els.agentStatusMsg.className = isError ? "hint error" : "hint";
}

els.agentStartBtn?.addEventListener("click", async () => {
  let url = (els.wsUrl?.value || "").trim() || "ws://localhost:8080/ws";
  // Browser Gateway serves the protocol socket at /ws
  if (url === "ws://localhost:8080" || url === "ws://127.0.0.1:8080") {
    url = `${url}/ws`;
  }
  if (els.wsUrl) els.wsUrl.value = url;
  await chrome.storage.local.set({ wsUrl: url });
  showAgentStatus("Connecting…");
  if (els.agentStartBtn) els.agentStartBtn.disabled = true;
  await chrome.runtime.sendMessage({ type: "PN_AGENT_START", url });
});

els.agentStopBtn?.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "PN_AGENT_STOP" });
  setAgentConnected(false);
});

els.clearLogBtn.addEventListener("click", () => {
  els.log.innerHTML = "";
  els.stepLabel.textContent = "";
  setLatestActivity("", "");
  if (currentConversation) currentConversation.activities = [];
});

els.newChatBtn?.addEventListener("click", () => {
  startNewChat({ keepGoal: false });
});

els.clearConversationsBtn?.addEventListener("click", async () => {
  pastConversations = [];
  await persistConversations();
  renderConversations();
});

els.stopBtn.addEventListener("click", async () => {
  hideAskModal();
  await chrome.runtime.sendMessage({ type: "PN_STOP" });
  prependLog({
    kind: "status",
    title: "Stop requested",
    body: "Waiting for current step to finish…",
  });
});

els.runBtn.addEventListener("click", () => {
  runGoal();
});

els.goal.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    runGoal();
  }
});

els.askYes.addEventListener("click", () => sendUserAnswer("Yes"));
els.askNo.addEventListener("click", () => sendUserAnswer("No"));
els.askDone.addEventListener("click", () => sendUserAnswer("__DONE__"));
els.askSend.addEventListener("click", () => sendUserAnswer(els.askCustom.value));
els.askCustom.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendUserAnswer(els.askCustom.value);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.settingsModal.hidden) {
    closeSettingsModal();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== "PN_AGENT_EVENT") return;
  const event = message.event;
  if (!event) return;

  if (event.step) {
    els.stepLabel.textContent = `Step ${event.step}`;
  }

  if (event.kind === "agent_ws") {
    if (event.status === "connected") setAgentConnected(true);
    else if (event.status === "disconnected") setAgentConnected(false);
    else if (event.status === "error") showAgentStatus("Connection error", true);
    return;
  }

  if (event.kind === "ask") {
    const permission = Boolean(event.permission);
    prependLog({
      kind: "ask",
      title: permission
        ? `Permission #${event.step || ""}`
        : `Question #${event.step || ""}`,
      body: event.question || "",
    });
    showAskModal(event.question, permission);
    return;
  }

  if (event.kind === "status") {
    setStatus(event.status || "running");
    if (event.message) {
      prependLog({
        kind: "status",
        title: event.status || "status",
        body: event.message,
      });
    }
    if (
      (event.status === "done" || event.status === "fail") &&
      event.message &&
      !looksLikeMetaOnly(event.message)
    ) {
      showOutput(event.message, event.status);
    } else if (event.status === "done" || event.status === "fail") {
      showOutput(event.message || event.status, event.status);
    }
    return;
  }

  if (event.kind === "observe") {
    prependLog({
      kind: "observe",
      title: `Observe #${event.step}`,
      body: `${event.elementCount} elements · ${event.title || ""}\n${event.url || ""}`,
    });
    return;
  }

  if (event.kind === "action") {
    const action = event.action || {};
    const body =
      (action.type === "done" || action.type === "fail") && action.message
        ? action.message
        : formatAction(action);
    prependLog({
      kind: "action",
      title: `Action #${event.step}${action.type ? ` · ${action.type}` : ""}`,
      body,
    });
    if ((action.type === "done" || action.type === "fail") && action.message) {
      showOutput(action.message, action.type);
    }
    return;
  }

  if (event.kind === "result") {
    const result = event.result || {};
    const body =
      result.terminal && result.message
        ? result.message
        : formatAction(result);
    prependLog({
      kind: "result",
      title: `Result #${event.step}`,
      body,
      ok: result?.ok !== false,
    });
    if (result.terminal && result.message) {
      showOutput(result.message, result.status || "done");
    }
  }
});

loadSettings().catch((err) => {
  prependLog({ kind: "status", title: "Init error", body: String(err), ok: false });
});
