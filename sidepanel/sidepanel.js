/**
 * Side panel UI for AI Page Navigator.
 */

const els = {
  apiKey: document.getElementById("apiKey"),
  model: document.getElementById("model"),
  speed: document.getElementById("speed"),
  saveSettings: document.getElementById("saveSettings"),
  settingsMsg: document.getElementById("settingsMsg"),
  settingsToggle: document.getElementById("settingsToggle"),
  goal: document.getElementById("goal"),
  runBtn: document.getElementById("runBtn"),
  stopBtn: document.getElementById("stopBtn"),
  clearLogBtn: document.getElementById("clearLogBtn"),
  log: document.getElementById("log"),
  statusBadge: document.getElementById("statusBadge"),
  stepLabel: document.getElementById("stepLabel"),
};

let running = false;

function setRunning(isRunning) {
  running = isRunning;
  els.runBtn.disabled = isRunning;
  els.stopBtn.disabled = !isRunning;
  els.goal.disabled = isRunning;
}

function setStatus(status, message) {
  const label = status || "idle";
  els.statusBadge.textContent = label;
  els.statusBadge.className = `badge ${label}`;
  if (message) {
    // keep badge short; message goes to log via events
  }
}

function showSettingsMsg(text, isError = false) {
  els.settingsMsg.hidden = !text;
  els.settingsMsg.textContent = text || "";
  els.settingsMsg.className = isError ? "hint error" : "hint";
}

function appendLog({ kind, title, body, ok }) {
  const li = document.createElement("li");
  li.className = ok === false ? "err" : kind === "status" ? "info" : "ok";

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
  els.log.appendChild(li);
  els.log.scrollTop = els.log.scrollHeight;
}

function formatAction(action) {
  try {
    return JSON.stringify(action);
  } catch (_) {
    return String(action);
  }
}

async function loadSettings() {
  const data = await chrome.storage.local.get(["apiKey", "model", "speed", "goal"]);
  if (data.apiKey) els.apiKey.value = data.apiKey;
  if (data.model) els.model.value = data.model;
  if (data.speed) els.speed.value = data.speed;
  if (data.goal) els.goal.value = data.goal;

  const state = await chrome.runtime.sendMessage({ type: "PN_GET_STATE" }).catch(() => null);
  if (state?.running) {
    setRunning(true);
    setStatus("running");
  }
}

els.settingsToggle.addEventListener("click", () => {
  const expanded = els.settingsToggle.getAttribute("aria-expanded") === "true";
  els.settingsToggle.setAttribute("aria-expanded", expanded ? "false" : "true");
});

els.saveSettings.addEventListener("click", async () => {
  const apiKey = els.apiKey.value.trim();
  const model = els.model.value;
  const speed = els.speed.value || "slow";
  await chrome.storage.local.set({ apiKey, model, speed });
  showSettingsMsg(apiKey ? "Settings saved." : "Saved (API key empty).", !apiKey);
});

els.clearLogBtn.addEventListener("click", () => {
  els.log.innerHTML = "";
  els.stepLabel.textContent = "";
});

els.stopBtn.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "PN_STOP" });
  appendLog({ kind: "status", title: "Stop requested", body: "Waiting for current step to finish…" });
});

els.runBtn.addEventListener("click", async () => {
  const goal = els.goal.value.trim();
  if (!goal) {
    appendLog({ kind: "status", title: "Missing goal", body: "Describe what you want done on the page.", ok: false });
    return;
  }

  await chrome.storage.local.set({ goal });
  els.log.innerHTML = "";
  setRunning(true);
  setStatus("running", "Starting…");
  appendLog({ kind: "status", title: "Started", body: goal });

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
      appendLog({
        kind: "status",
        title: "Error",
        body: response?.message || "Agent failed",
        ok: false,
      });
    } else {
      const status = response.result?.status || "done";
      setStatus(status);
      appendLog({
        kind: "status",
        title: `Finished: ${status}`,
        body: response.result?.message || status,
        ok: status === "done",
      });
    }
  } catch (err) {
    setStatus("error");
    appendLog({
      kind: "status",
      title: "Error",
      body: String(err?.message || err),
      ok: false,
    });
  } finally {
    setRunning(false);
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== "PN_AGENT_EVENT") return;
  const event = message.event;
  if (!event) return;

  if (event.step) {
    els.stepLabel.textContent = `Step ${event.step}`;
  }

  if (event.kind === "status") {
    setStatus(event.status || "running");
    if (event.message) {
      appendLog({ kind: "status", title: event.status || "status", body: event.message });
    }
    return;
  }

  if (event.kind === "observe") {
    appendLog({
      kind: "observe",
      title: `Observe #${event.step}`,
      body: `${event.elementCount} elements · ${event.title || ""}\n${event.url || ""}`,
    });
    return;
  }

  if (event.kind === "action") {
    appendLog({
      kind: "action",
      title: `Action #${event.step}`,
      body: formatAction(event.action),
    });
    return;
  }

  if (event.kind === "result") {
    appendLog({
      kind: "result",
      title: `Result #${event.step}`,
      body: formatAction(event.result),
      ok: event.result?.ok !== false,
    });
  }
});

loadSettings().catch((err) => {
  appendLog({ kind: "status", title: "Init error", body: String(err), ok: false });
});
