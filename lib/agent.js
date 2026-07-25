/**
 * Observe → decide → act agent loop with slow pacing, repeat guards,
 * and browser-level navigation actions.
 */
import {
  decideNextAction,
  DEFAULT_MODEL,
  actionSignature,
  isBrowserAction,
  normalizeUrl,
  guessStartUrl,
  sanitizeFilename,
} from "./openai.js";

export const MAX_STEPS = 30;

export const SPEED_PRESETS = {
  slow: { stepDelayMs: 2200, typeDelayMs: 90, clickDelayMs: 700 },
  normal: { stepDelayMs: 1400, typeDelayMs: 45, clickDelayMs: 400 },
  careful: { stepDelayMs: 3000, typeDelayMs: 120, clickDelayMs: 900 },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensure content script is present on the tab (inject if needed).
 * @param {number} tabId
 */
export async function ensureContentScript(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: "PN_PING" });
    if (pong?.ok) return;
  } catch (_) {
    /* not injected yet */
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/actions.js", "content/content.js"],
  });

  await sleep(120);
}

/**
 * @param {number} tabId
 * @param {object} message
 */
async function sendToTab(tabId, message) {
  return chrome.tabs.sendMessage(tabId, message);
}

/**
 * Wait until the tab finishes loading after a navigation-like change.
 * @param {number} tabId
 * @param {number} timeoutMs
 */
function waitForTabLoad(tabId, timeoutMs = 45000) {
  return new Promise((resolve) => {
    let seenLoading = false;
    let done = false;

    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(fallbackTimer);
      clearInterval(poll);
      chrome.tabs.onUpdated.removeListener(listener);
    };

    const finish = (message) => {
      if (done) return;
      done = true;
      cleanup();
      resolve({ ok: true, message });
    };

    const timer = setTimeout(() => finish("load wait timed out; continuing"), timeoutMs);

    // If bfcache / same-document nav never emits "loading", accept complete after a short wait
    const fallbackTimer = setTimeout(async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === "complete") finish("page ready");
      } catch (_) {
        finish("tab unavailable");
      }
    }, 2800);

    function listener(id, info) {
      if (id !== tabId) return;
      if (info.status === "loading") seenLoading = true;
      if (info.status === "complete" && seenLoading) {
        setTimeout(() => finish("page loaded"), 500);
      }
    }

    chrome.tabs.onUpdated.addListener(listener);

    const poll = setInterval(async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === "complete" && seenLoading) {
          finish("page loaded");
        }
      } catch (_) {
        finish("tab unavailable");
      }
    }, 300);

    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.status === "loading") seenLoading = true;
      })
      .catch(() => {});
  });
}

/**
 * Resolve media URL from a page ref, then download to the user's device.
 * @param {number} tabId
 * @param {object} action
 */
async function executeDownload(tabId, action) {
  let url = action.url || "";
  let filename = action.filename || "";

  if (action.ref) {
    await ensureContentScript(tabId);
    const media = await sendToTab(tabId, { type: "PN_RESOLVE_MEDIA", ref: action.ref });
    if (!media?.ok) {
      return { ok: false, message: media?.message || "Could not resolve image from ref" };
    }
    url = media.url;
    if (!filename && media.filename) filename = media.filename;
  }

  if (!url) {
    return { ok: false, message: "download requires ref or url" };
  }

  if (/^https?:\/\//i.test(url)) {
    try {
      url = normalizeUrl(url);
    } catch (err) {
      return { ok: false, message: String(err?.message || err) };
    }
  } else if (!/^(data:|blob:)/i.test(url)) {
    return { ok: false, message: "Unsupported download URL scheme" };
  }

  if (!filename) {
    try {
      const path = new URL(url).pathname;
      const last = path.split("/").filter(Boolean).pop() || "image";
      filename = last.includes(".") ? last : `${last}.jpg`;
    } catch (_) {
      filename = "image.jpg";
    }
  }

  filename = sanitizeFilename(filename);
  if (!/\.[a-z0-9]{2,5}$/i.test(filename)) {
    filename = `${filename}.jpg`;
  }

  try {
    const downloadId = await chrome.downloads.download({
      url,
      filename: `PageNavigator/${filename}`,
      saveAs: false,
      conflictAction: "uniquify",
    });
    return {
      ok: true,
      message: `Downloaded to Downloads/PageNavigator/${filename} (id ${downloadId})`,
      downloadId,
      filename,
    };
  } catch (err) {
    return { ok: false, message: String(err?.message || err) };
  }
}

/**
 * Execute navigate / back / forward / reload / download in the service worker.
 * @param {number} tabId
 * @param {object} action
 */
async function executeBrowserAction(tabId, action) {
  if (action.type === "download") {
    return executeDownload(tabId, action);
  }

  if (action.type === "navigate") {
    const url = normalizeUrl(action.url);
    const loadPromise = waitForTabLoad(tabId);
    await chrome.tabs.update(tabId, { url });
    const load = await loadPromise;
    await sleep(800);
    await ensureContentScript(tabId);
    return { ok: true, message: `navigated to ${url} (${load.message})` };
  }

  if (action.type === "back") {
    const loadPromise = waitForTabLoad(tabId);
    try {
      await chrome.tabs.goBack(tabId);
    } catch (err) {
      return { ok: false, message: String(err?.message || err) };
    }
    const load = await loadPromise;
    await sleep(600);
    await ensureContentScript(tabId);
    return { ok: true, message: `went back (${load.message})` };
  }

  if (action.type === "forward") {
    const loadPromise = waitForTabLoad(tabId);
    try {
      await chrome.tabs.goForward(tabId);
    } catch (err) {
      return { ok: false, message: String(err?.message || err) };
    }
    const load = await loadPromise;
    await sleep(600);
    await ensureContentScript(tabId);
    return { ok: true, message: `went forward (${load.message})` };
  }

  if (action.type === "reload") {
    const loadPromise = waitForTabLoad(tabId);
    await chrome.tabs.reload(tabId);
    const load = await loadPromise;
    await sleep(600);
    await ensureContentScript(tabId);
    return { ok: true, message: `reloaded (${load.message})` };
  }

  return { ok: false, message: `unknown browser action ${action.type}` };
}

/**
 * @param {Array} history
 * @param {string} sig
 */
function successfulRepeatCount(history, sig) {
  return (history || []).filter(
    (h) => h?.result?.ok && actionSignature(h.action) === sig
  ).length;
}

/**
 * @param {Array} history
 * @param {string} sig
 */
function isImmediateRepeat(history, sig) {
  if (!history?.length) return false;
  const last = history[history.length - 1];
  return last?.result?.ok && actionSignature(last.action) === sig;
}

/**
 * @param {object} options
 */
export async function runAgent({
  tabId,
  goal,
  apiKey,
  model,
  speed = "slow",
  shouldStop,
  onEvent,
}) {
  const emit = (event) => {
    try {
      onEvent?.(event);
    } catch (_) {
      /* ignore UI errors */
    }
  };

  if (!goal?.trim()) {
    throw new Error("Goal is required");
  }

  const pace = SPEED_PRESETS[speed] || SPEED_PRESETS.slow;

  let tab = await chrome.tabs.get(tabId);
  const restricted =
    !tab.url || /^(chrome|chrome-extension|edge|about|devtools):/i.test(tab.url);

  // Always allow start — if the tab is restricted we will navigate from the goal
  // (e.g. "go to wikipedia...") using aliases or the model.
  if (!restricted) {
    await ensureContentScript(tabId);
  } else {
    emit({
      kind: "status",
      status: "running",
      message: "Current tab is not a webpage — will open a site from your goal…",
    });
  }

  const history = [];
  let finalStatus = "done";
  let finalMessage = "";
  let stagnantSteps = 0;

  for (let step = 1; step <= MAX_STEPS; step++) {
    if (shouldStop?.()) {
      finalStatus = "stopped";
      finalMessage = "Stopped by user";
      emit({ kind: "status", status: "stopped", message: finalMessage, step });
      break;
    }

    tab = await chrome.tabs.get(tabId);
    const pageRestricted =
      !tab.url || /^(chrome|chrome-extension|edge|about|devtools):/i.test(tab.url);

    if (pageRestricted) {
      const alreadyNavigated = history.some((h) => h.action?.type === "navigate" && h.result?.ok);
      const guessed = guessStartUrl(goal);

      // Auto-open known sites from natural language ("go to wikipedia")
      if (!alreadyNavigated && guessed) {
        const action = { type: "navigate", url: guessed };
        emit({ kind: "action", step, action });
        emit({
          kind: "status",
          status: "running",
          message: `Step ${step}: opening ${guessed}…`,
          step,
        });
        await sleep(pace.clickDelayMs);
        const result = await executeBrowserAction(tabId, action);
        history.push({ action, result });
        emit({ kind: "result", step, result });
        await sleep(pace.stepDelayMs);
        continue;
      }

      emit({
        kind: "status",
        status: "thinking",
        message: `Step ${step}: deciding navigation…`,
        step,
      });

      const synthetic = {
        url: tab.url || "about:blank",
        title: tab.title || "",
        bodyText:
          "No DOM available on this tab. Use navigate with a full https URL (e.g. https://en.wikipedia.org).",
        elements: [],
        scrollY: 0,
        viewport: { w: 0, h: 0 },
      };

      let action = await decideNextAction({
        apiKey,
        model: model || DEFAULT_MODEL,
        goal: goal.trim(),
        snapshot: synthetic,
        history,
        extraWarning:
          "You must navigate to an http(s) URL before other page actions. Map site names like wikipedia → https://en.wikipedia.org.",
      });

      emit({ kind: "action", step, action });

      if (action.type === "done" || action.type === "fail") {
        finalStatus = action.type;
        finalMessage = action.message || action.type;
        history.push({
          action,
          result: { ok: true, message: finalMessage, terminal: true },
        });
        emit({ kind: "status", status: finalStatus, message: finalMessage, step });
        break;
      }

      if (action.type !== "navigate") {
        if (guessed) {
          action = { type: "navigate", url: guessed };
        } else {
          finalStatus = "fail";
          finalMessage =
            "Could not open a website from your goal. Try: go to https://en.wikipedia.org and …";
          emit({ kind: "result", step, result: { ok: false, message: finalMessage } });
          emit({ kind: "status", status: "fail", message: finalMessage, step });
          break;
        }
      }

      emit({
        kind: "status",
        status: "running",
        message: `Step ${step}: navigate (slow mode)…`,
        step,
      });
      await sleep(pace.clickDelayMs);

      const result = await executeBrowserAction(tabId, action);
      history.push({ action, result });
      emit({ kind: "result", step, result });
      await sleep(pace.stepDelayMs);
      continue;
    }

    await ensureContentScript(tabId);

    emit({
      kind: "status",
      status: "observing",
      message: `Step ${step}: observing page…`,
      step,
    });

    let snapRes;
    try {
      snapRes = await sendToTab(tabId, { type: "PN_SNAPSHOT" });
    } catch (_) {
      await ensureContentScript(tabId);
      snapRes = await sendToTab(tabId, { type: "PN_SNAPSHOT" });
    }

    if (!snapRes?.ok) {
      throw new Error(snapRes?.message || "Failed to capture page snapshot");
    }

    emit({
      kind: "observe",
      step,
      elementCount: snapRes.snapshot?.elements?.length ?? 0,
      url: snapRes.snapshot?.url,
      title: snapRes.snapshot?.title,
    });

    if (shouldStop?.()) {
      finalStatus = "stopped";
      finalMessage = "Stopped by user";
      emit({ kind: "status", status: "stopped", message: finalMessage, step });
      break;
    }

    emit({
      kind: "status",
      status: "thinking",
      message: `Step ${step}: deciding action…`,
      step,
    });

    let action = null;
    let extraWarning = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      action = await decideNextAction({
        apiKey,
        model: model || DEFAULT_MODEL,
        goal: goal.trim(),
        snapshot: snapRes.snapshot,
        history,
        extraWarning,
      });

      const sig = actionSignature(action);
      const repeats = successfulRepeatCount(history, sig);
      const immediate = isImmediateRepeat(history, sig);
      const softRepeatable = action.type === "scroll" || action.type === "wait";

      let blocked = false;
      if (action.type !== "done" && action.type !== "fail") {
        if (softRepeatable) {
          const last3 = history.slice(-3);
          blocked =
            last3.length === 3 &&
            last3.every((h) => h?.result?.ok && actionSignature(h.action) === sig);
        } else {
          blocked = immediate || repeats >= 1;
        }
      }

      if (blocked) {
        extraWarning = `You already successfully ran ${sig}. Do NOT repeat it. Choose a different next step, or return done if the goal is finished.`;
        emit({
          kind: "status",
          status: "thinking",
          message: `Step ${step}: blocked repeat, rethinking…`,
          step,
        });
        action = null;
        continue;
      }
      break;
    }

    if (!action) {
      finalStatus = "fail";
      finalMessage = "Agent kept proposing repeated actions";
      emit({ kind: "status", status: "fail", message: finalMessage, step });
      break;
    }

    emit({ kind: "action", step, action });

    if (action.type === "done" || action.type === "fail") {
      finalStatus = action.type;
      finalMessage = action.message || action.type;
      history.push({
        action,
        result: { ok: true, message: finalMessage, terminal: true },
      });
      emit({
        kind: "result",
        step,
        result: { ok: true, message: finalMessage, terminal: true, status: action.type },
      });
      emit({ kind: "status", status: finalStatus, message: finalMessage, step });
      break;
    }

    emit({
      kind: "status",
      status: "running",
      message: `Step ${step}: ${action.type} (slow mode)…`,
      step,
    });

    await sleep(Math.min(pace.clickDelayMs, 900));

    let result;
    if (isBrowserAction(action)) {
      result = await executeBrowserAction(tabId, action);
    } else {
      try {
        result = await sendToTab(tabId, {
          type: "PN_ACTION",
          action,
          pace: {
            typeDelayMs: pace.typeDelayMs,
            clickDelayMs: pace.clickDelayMs,
          },
        });
      } catch (err) {
        result = { ok: false, message: String(err?.message || err) };
      }
    }

    history.push({ action, result });
    emit({ kind: "result", step, result });

    if (!result?.ok) {
      stagnantSteps += 1;
      emit({
        kind: "status",
        status: "running",
        message: `Step ${step} failed: ${result?.message || "unknown"}`,
        step,
      });
    } else {
      stagnantSteps = 0;
    }

    if (stagnantSteps >= 5) {
      finalStatus = "fail";
      finalMessage = "Too many failed steps in a row";
      emit({ kind: "status", status: "fail", message: finalMessage, step });
      break;
    }

    const settle =
      action.type === "wait"
        ? 200
        : isBrowserAction(action)
          ? pace.stepDelayMs + 400
          : pace.stepDelayMs;
    await sleep(settle);

    if (step === MAX_STEPS) {
      finalStatus = "fail";
      finalMessage = `Reached max steps (${MAX_STEPS}) without completing the goal`;
      emit({ kind: "status", status: "fail", message: finalMessage, step });
    }
  }

  return { status: finalStatus, message: finalMessage, history };
}
