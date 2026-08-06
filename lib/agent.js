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

/**
 * High-risk UI copy: form submit, checkout, place order, pay, delete, etc.
 * Search / navigate / download / reload are NOT included.
 */
const HIGH_RISK_LABEL =
  /\b(submit|place\s*order|buy\s*now|checkout|check\s*out|pay\s*now|confirm\s*(order|purchase|payment|booking)|complete\s*(purchase|order|payment)|order\s*now|purchase\s*now|proceed\s*to\s*(checkout|payment)|make\s*payment|send\s*payment|delete\s*(account|order)|unsubscribe|transfer\s*funds|confirm\s*&?\s*pay)\b/i;

const LOW_RISK_LABEL =
  /\b(search|find|go|next|previous|filter|sort|download|reload|refresh|login|sign\s*in|log\s*in|continue\s*shopping|view|open|learn\s*more|read\s*more)\b/i;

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
    files: ["content/form_semantics.js", "content/actions.js", "content/content.js"],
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
 * Goals that only need observation / a reply — no browsing.
 * @param {string} goal
 */
function isObservationalGoal(goal) {
  const g = String(goal || "").trim().toLowerCase();
  if (!g) return false;

  // Strong see/observe intent wins even if wording is odd
  if (
    /\b(can you see|do you see|are you (able to )?see|what do you see|see (the |this |my )?((current|web|this) )?page|look at (this|the) page|describe (this|the) page|what('s| is) on (the |this )?screen|is (this|the) page visible)\b/i.test(
      g
    )
  ) {
    return true;
  }

  // Explicit multi-step action verbs → not observational
  if (
    /\b(go to|navigate|click|type|fill|submit|download|search for|scroll|buy|login|sign[\s-]?in|sign[\s-]?up|register|delete|remove|upload|add to cart)\b/i.test(
      g
    )
  ) {
    return false;
  }

  // Short question with no clear action → conversational
  if (g.includes("?") && g.length <= 140) return true;
  return false;
}

/**
 * True only when the user gave a real next task (not bare Yes/No).
 * @param {string} answer
 */
function isConcreteTask(answer) {
  const a = String(answer || "").trim();
  if (!a) return false;
  if (a === "__DONE__") return false;
  if (
    /^(yes|no|y|n|ok|okay|sure|thanks|thank you|nope|nah|fine|good|great|cool|continue|go ahead)$/i.test(
      a
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Build a confirmation question from a snapshot (no model call).
 * @param {object|null} snapshot
 */
function buildSeePageQuestion(snapshot) {
  if (!snapshot) {
    return "I couldn't read this tab. Open a normal website, then type what you want me to do.";
  }
  const title = snapshot.title || "untitled";
  const url = snapshot.url || "";
  const excerpt = String(snapshot.bodyText || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  const bits = [`Yes — I can see this page.`, `Title: ${title}.`];
  if (url) bits.push(`URL: ${url}.`);
  if (excerpt) bits.push(`Snippet: “${excerpt}${excerpt.length >= 160 ? "…" : ""}”`);
  bits.push(
    "I will not click or download anything until you give a specific task. Type what you want next, or press Done."
  );
  return bits.join(" ");
}

/**
 * Handle ask action: emit question, wait for user answer, record in history.
 * @returns {Promise<"continue"|"stopped">}
 */
async function handleAsk({ action, step, history, emit, shouldStop, waitForUserAnswer }) {
  const question = action.question || "What should I do next?";
  const permission =
    Boolean(action.permission) || looksLikePermissionQuestion(question);
  emit({ kind: "ask", step, question, permission });
  emit({
    kind: "status",
    status: "asking",
    message: permission
      ? "Waiting for your permission (submit / place order)…"
      : "Waiting for your answer…",
    step,
  });

  if (!waitForUserAnswer) {
    history.push({
      action,
      result: { ok: false, message: "Ask UI not available" },
    });
    return "continue";
  }

  const answer = await waitForUserAnswer();
  if (shouldStop?.() || answer === "__STOPPED__") {
    history.push({
      action,
      result: { ok: false, message: "Stopped while waiting for answer" },
    });
    return "stopped";
  }

  history.push({
    action,
    result: { ok: true, answer, message: `User answered: ${answer}`, permission },
  });
  emit({
    kind: "result",
    step,
    result: { ok: true, answer, message: `User answered: ${answer}`, permission },
  });
  emit({
    kind: "status",
    status: "running",
    message: `Got answer: ${answer}`,
    step,
  });
  return "continue";
}

/**
 * @param {object|null} snapshot
 * @param {string} ref
 */
function findSnapshotElement(snapshot, ref) {
  if (!ref || !snapshot?.elements) return null;
  return snapshot.elements.find((e) => e.ref === ref) || null;
}

/**
 * @param {object|null} el
 */
function elementLabelBlob(el) {
  if (!el) return "";
  // Do NOT include el.type here — type=submit would mark every search button as high-risk
  return [el.name, el.text, el.value, el.role]
    .filter(Boolean)
    .join(" ");
}

/**
 * True only for irreversible / money / form-submit style controls.
 * Search, navigate, download, reload, normal clicks do NOT qualify.
 * @param {object} action
 * @param {object|null} snapshot
 */
function needsHighRiskPermission(action, snapshot) {
  if (!action) return false;
  const type = action.type;

  if (type === "click" || type === "doubleClick") {
    const el = findSnapshotElement(snapshot, action.ref);
    if (!el) return false;
    const blob = elementLabelBlob(el);
    // Search / download / login etc. never need consent
    if (LOW_RISK_LABEL.test(blob)) return false;
    if (HIGH_RISK_LABEL.test(blob)) return true;
    // Bare type=submit with no friendly label (e.g. icon-only) — ask once
    if (String(el.type || "").toLowerCase() === "submit") return true;
    return false;
  }

  // Enter can submit a checkout form; skip for obvious search fields
  if (type === "pressKey" && /^(enter|return)$/i.test(String(action.key || ""))) {
    const el = findSnapshotElement(snapshot, action.ref);
    const blob = elementLabelBlob(el);
    if (LOW_RISK_LABEL.test(blob)) return false;
    if (HIGH_RISK_LABEL.test(blob)) return true;
    return false;
  }

  if (type === "type" && action.pressEnter) {
    const el = findSnapshotElement(snapshot, action.ref);
    const blob = elementLabelBlob(el);
    if (LOW_RISK_LABEL.test(blob)) return false;
    if (HIGH_RISK_LABEL.test(blob)) return true;
    return false;
  }

  return false;
}

/**
 * Human-readable description of a high-risk action (for permission prompts).
 * @param {object} action
 * @param {object|null} snapshot
 */
function describeActionForPermission(action, snapshot) {
  const type = action?.type || "action";
  const ref = action?.ref || "";
  const el = findSnapshotElement(snapshot, ref);
  let label = "";
  if (el) {
    label =
      el.name ||
      el.text ||
      el.value ||
      `${el.tag || "element"}${el.type ? `[${el.type}]` : ""}`;
    label = String(label).replace(/\s+/g, " ").trim().slice(0, 80);
  }

  switch (type) {
    case "click":
      return `click ${label ? `“${label}”` : "a submit/order control"}${ref ? ` (${ref})` : ""}`;
    case "doubleClick":
      return `double-click ${label ? `“${label}”` : "a submit/order control"}${ref ? ` (${ref})` : ""}`;
    case "type": {
      const text = String(action.text || "").slice(0, 40);
      return `type “${text}” and submit with Enter on ${label ? `“${label}”` : "a field"}${ref ? ` (${ref})` : ""}`;
    }
    case "pressKey":
      return `press ${action.key || "Enter"} on ${label ? `“${label}”` : "a field"}${ref ? ` (${ref})` : ""} (may submit a form)`;
    default:
      return type;
  }
}

function isPermissionApproval(answer) {
  const a = String(answer || "").trim().toLowerCase();
  // Match "Yes", "Yes, allow", "allow", "go ahead", etc.
  return /^(yes|y|ok|okay|sure|approve|allow|confirm|go ahead|proceed|do it)([\s,!.-]|$)/i.test(
    a
  );
}

function isPermissionDenial(answer) {
  const a = String(answer || "").trim().toLowerCase();
  return /^(no|n|nope|nah|deny|cancel|stop|don't|do not)([\s,!.-]|$)/i.test(a);
}

function looksLikePermissionQuestion(question) {
  return /permission|place\s*order|submit\s*(the\s*)?(form|order)|checkout|may i (click|submit|place|buy|confirm|pay)/i.test(
    String(question || "")
  );
}

/**
 * Update the active goal from an ask answer, without replacing it with bare Yes/No on permission prompts.
 * @param {Array} history
 * @param {string} currentGoal
 */
function goalAfterAskAnswer(history, currentGoal) {
  const last = history[history.length - 1];
  const ans = String(last?.result?.answer || "").trim();
  if (!ans || ans === "__DONE__") return currentGoal;

  const permission =
    Boolean(last?.action?.permission) ||
    Boolean(last?.result?.permission) ||
    looksLikePermissionQuestion(last?.action?.question);

  if (permission) {
    if (isPermissionApproval(ans) || isPermissionDenial(ans)) return currentGoal;
    return ans; // new instruction instead of approving/denying
  }
  return ans;
}

/**
 * Last history entry already approved this exact high-risk action.
 * @param {Array} history
 * @param {object} action
 */
function wasJustApproved(history, action) {
  if (!history?.length) return false;
  const last = history[history.length - 1];
  if (last?.action?.type !== "ask" || !last?.result?.ok) return false;
  if (!isPermissionApproval(last.result.answer)) return false;
  const pending = last.action.pendingAction;
  if (!pending) return false;
  return actionSignature(pending) === actionSignature(action);
}

/**
 * Ask only before form submit / place-order style actions.
 * @returns {Promise<"approved"|"denied"|"stopped">}
 */
async function requirePermission({
  action,
  snapshot,
  step,
  history,
  emit,
  shouldStop,
  waitForUserAnswer,
}) {
  if (!needsHighRiskPermission(action, snapshot)) {
    return "approved";
  }
  if (wasJustApproved(history, action)) {
    return "approved";
  }

  const detail = describeActionForPermission(action, snapshot);
  const question =
    `Permission required: May I ${detail}?\n\n` +
    `This looks like submitting a form or placing an order on a live site. ` +
    `Click Yes to allow this one step, or No to skip it.`;

  const askAction = {
    type: "ask",
    permission: true,
    pendingAction: action,
    question,
  };
  emit({ kind: "action", step, action: askAction });

  const outcome = await handleAsk({
    action: askAction,
    step,
    history,
    emit,
    shouldStop,
    waitForUserAnswer,
  });
  if (outcome === "stopped") return "stopped";

  const last = history[history.length - 1];
  const ans = String(last?.result?.answer || "").trim();
  if (ans === "__DONE__") return "stopped";
  if (isPermissionDenial(ans)) {
    emit({
      kind: "status",
      status: "running",
      message: "Permission denied — submit/order step was skipped.",
      step,
    });
    return "denied";
  }
  if (isPermissionApproval(ans)) {
    emit({
      kind: "status",
      status: "running",
      message: "Permission granted — continuing…",
      step,
    });
    return "approved";
  }
  emit({
    kind: "status",
    status: "running",
    message: "No clear Yes — skipping that submit/order step.",
    step,
  });
  return "denied";
}

/**
 * Capture a clean final proof screenshot for done/fail (not sent to the model).
 * @param {number} tabId
 * @param {{status:string, message:string}} terminal
 */
async function captureFinalProof(tabId, terminal) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || /^(chrome|chrome-extension|edge|about|devtools):/i.test(tab.url)) {
      return null;
    }
    await ensureContentScript(tabId);
    try {
      await sendToTab(tabId, { type: "PN_CLEAR_AGENT_ARTIFACTS" });
    } catch (_) {
      /* ignore */
    }
    try {
      await sendToTab(tabId, {
        type: "PN_WAIT_FOR_PAGE",
        params: { timeoutMs: 5000, quietPeriodMs: 350 },
      });
    } catch (_) {
      /* ignore */
    }
    await sleep(150);

    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {
      /* ignore */
    }
    await chrome.tabs.update(tabId, { active: true });
    await sleep(200);

    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const b64 = (dataUrl || "").replace(/^data:image\/png;base64,/, "");
    if (!b64) return null;

    const fresh = await chrome.tabs.get(tabId);
    return {
      capturedAt: new Date().toISOString(),
      purpose: "final_confirmation",
      status: terminal.status,
      summary: terminal.message || "",
      url: fresh.url || "",
      title: fresh.title || "",
      screenshot: b64,
      mimeType: "image/png",
    };
  } catch (err) {
    console.warn("[PN] final proof capture failed", err);
    return null;
  }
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
  waitForUserAnswer,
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
  const observational = isObservationalGoal(goal);

  // Always allow start — if the tab is restricted we will navigate from the goal
  // (e.g. "go to wikipedia...") using aliases or the model — unless it's observe-only.
  if (!restricted) {
    await ensureContentScript(tabId);
  } else if (!observational) {
    emit({
      kind: "status",
      status: "running",
      message: "Current tab is not a webpage — will open a site from your goal…",
    });
  } else {
    emit({
      kind: "status",
      status: "thinking",
      message: "Observe-only request on a non-webpage tab…",
    });
  }

  const history = [];
  let finalStatus = "done";
  let finalMessage = "";
  let stagnantSteps = 0;
  // Effective instruction grows when the user answers ask prompts
  let activeGoal = goal.trim();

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

    const stillObservational =
      observational && !history.some((h) => h?.result?.answer);

    // Hard short-circuit: never call the model to click/browse for "can you see this page?"
    if (stillObservational) {
      let snapshot = null;

      if (pageRestricted) {
        emit({
          kind: "status",
          status: "observing",
          message: `Step ${step}: checking tab…`,
          step,
        });
        emit({
          kind: "observe",
          step,
          elementCount: 0,
          url: tab.url || "",
          title: tab.title || "",
        });
      } else {
        await ensureContentScript(tabId);
        emit({
          kind: "status",
          status: "observing",
          message: `Step ${step}: looking at the page (no clicks)…`,
          step,
        });

        let snapRes;
        try {
          snapRes = await sendToTab(tabId, { type: "PN_SNAPSHOT" });
        } catch (_) {
          await ensureContentScript(tabId);
          snapRes = await sendToTab(tabId, { type: "PN_SNAPSHOT" });
        }

        if (snapRes?.ok) {
          snapshot = snapRes.snapshot;
          emit({
            kind: "observe",
            step,
            elementCount: snapshot?.elements?.length ?? 0,
            url: snapshot?.url,
            title: snapshot?.title,
          });
        } else {
          emit({
            kind: "observe",
            step,
            elementCount: 0,
            url: tab.url || "",
            title: tab.title || "",
          });
        }
      }

      const askAction = {
        type: "ask",
        question: pageRestricted
          ? "I can't see a normal webpage on this tab. Open a website, then tell me what you need — I won't take any action until you say so."
          : buildSeePageQuestion(snapshot),
      };
      emit({ kind: "action", step, action: askAction });

      const outcome = await handleAsk({
        action: askAction,
        step,
        history,
        emit,
        shouldStop,
        waitForUserAnswer,
      });
      if (outcome === "stopped") {
        finalStatus = "stopped";
        finalMessage = "Stopped by user";
        emit({ kind: "status", status: "stopped", message: finalMessage, step });
        break;
      }
      const last = history[history.length - 1];
      const ans = String(last?.result?.answer || "").trim();

      // Bare Yes/No/Done after "can you see…" must NOT start browsing/downloads
      if (!isConcreteTask(ans)) {
        finalStatus = "done";
        finalMessage =
          "I can see the page. No actions were taken. Send a specific task when you want me to do something (e.g. “download the logo” or “click Contact”).";
        emit({ kind: "status", status: "done", message: finalMessage, step });
        break;
      }

      activeGoal = ans;
      continue;
    }

    if (pageRestricted) {
      const alreadyNavigated = history.some((h) => h.action?.type === "navigate" && h.result?.ok);
      const guessed = guessStartUrl(activeGoal);

      // Auto-open known sites from natural language ("go to wikipedia") — never for observe-only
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
        message: `Step ${step}: deciding…`,
        step,
      });

      const synthetic = {
        url: tab.url || "about:blank",
        title: tab.title || "",
        bodyText:
          "No DOM available on this tab. Use navigate with a full https URL (e.g. https://en.wikipedia.org), or ask the user what to open.",
        elements: [],
        scrollY: 0,
        viewport: { w: 0, h: 0 },
      };

      let action = await decideNextAction({
        apiKey,
        model: model || DEFAULT_MODEL,
        goal: activeGoal,
        snapshot: synthetic,
        history,
        extraWarning:
          "You must navigate to an http(s) URL before other page actions, or ask the user.",
      });

      emit({ kind: "action", step, action });

      if (action.type === "ask") {
        const outcome = await handleAsk({
          action,
          step,
          history,
          emit,
          shouldStop,
          waitForUserAnswer,
        });
        if (outcome === "stopped") {
          finalStatus = "stopped";
          finalMessage = "Stopped by user";
          emit({ kind: "status", status: "stopped", message: finalMessage, step });
          break;
        }
        activeGoal = goalAfterAskAnswer(history, activeGoal);
        continue;
      }

      if (action.type === "done" || action.type === "fail") {
        finalStatus = action.type;
        finalMessage = action.message || action.type;
        const proof = await captureFinalProof(tabId, {
          status: finalStatus,
          message: finalMessage,
        });
        history.push({
          action,
          result: { ok: true, message: finalMessage, terminal: true, proof: proof || undefined },
        });
        if (proof) {
          emit({
            kind: "status",
            status: "running",
            message: "Final proof captured",
            step,
          });
        }
        emit({ kind: "status", status: finalStatus, message: finalMessage, step });
        break;
      }

      if (action.type !== "navigate") {
        if (guessed) {
          action = { type: "navigate", url: guessed };
        } else {
          // Ask instead of hard-fail when we cannot navigate
          const askAction = {
            type: "ask",
            question:
              "I can't control this tab yet. Open a normal website, or tell me a URL / site to open (e.g. wikipedia).",
          };
          emit({ kind: "action", step, action: askAction });
          const outcome = await handleAsk({
            action: askAction,
            step,
            history,
            emit,
            shouldStop,
            waitForUserAnswer,
          });
          if (outcome === "stopped") {
            finalStatus = "stopped";
            finalMessage = "Stopped by user";
            emit({ kind: "status", status: "stopped", message: finalMessage, step });
            break;
          }
          activeGoal = goalAfterAskAnswer(history, activeGoal);
          continue;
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
    const doneSigs = (history || [])
      .filter((h) => h?.result?.ok)
      .map((h) => actionSignature(h.action))
      .filter(Boolean);
    const uniqueDone = [...new Set(doneSigs)];
    let extraWarning =
      "Do exactly what the latest user instruction asks. Do not explore or click unless required. Ask if unsure." +
      (uniqueDone.length
        ? ` Already succeeded (do NOT repeat): ${uniqueDone.join(" | ")}.`
        : "");
    for (let attempt = 0; attempt < 3; attempt++) {
      action = await decideNextAction({
        apiKey,
        model: model || DEFAULT_MODEL,
        goal: activeGoal,
        snapshot: snapRes.snapshot,
        history,
        extraWarning,
      });

      const sig = actionSignature(action);
      const repeats = successfulRepeatCount(history, sig);
      const immediate = isImmediateRepeat(history, sig);
      const softRepeatable = action.type === "scroll" || action.type === "wait";
      const neverBlock = action.type === "ask" || action.type === "done" || action.type === "fail";

      let blocked = false;
      if (!neverBlock) {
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
        extraWarning =
          `BLOCKED: ${sig} already succeeded. You MUST pick a DIFFERENT ref/action, ` +
          `or return {"type":"ask","question":"..."}, or {"type":"done"|"fail","message":"..."} with findings. ` +
          `Never re-click the same control. Already done: ${uniqueDone.join(" | ") || "(none)"}.`;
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

    // Model kept looping on a done action — ask the user instead of a dead-end fail
    if (!action) {
      const tried = uniqueDone.slice(-5).join("; ") || "several clicks";
      action = {
        type: "ask",
        question:
          `I got stuck repeating actions (${tried}). ` +
          `What should I do next? (e.g. click a specific breadcrumb label, scroll, or tell me to stop and report what I see)`,
      };
      emit({
        kind: "status",
        status: "asking",
        message: `Step ${step}: stuck on repeats — asking you…`,
        step,
      });
    }

    emit({ kind: "action", step, action });

    if (action.type === "ask") {
      const outcome = await handleAsk({
        action,
        step,
        history,
        emit,
        shouldStop,
        waitForUserAnswer,
      });
      if (outcome === "stopped") {
        finalStatus = "stopped";
        finalMessage = "Stopped by user";
        emit({ kind: "status", status: "stopped", message: finalMessage, step });
        break;
      }
      activeGoal = goalAfterAskAnswer(history, activeGoal);
      continue;
    }

    if (action.type === "done" || action.type === "fail") {
      finalStatus = action.type;
      finalMessage = action.message || action.type;
      emit({
        kind: "status",
        status: "running",
        message: "Capturing final proof…",
        step,
      });
      const proof = await captureFinalProof(tabId, {
        status: finalStatus,
        message: finalMessage,
      });
      history.push({
        action,
        result: { ok: true, message: finalMessage, terminal: true, proof: proof || undefined },
      });
      emit({
        kind: "result",
        step,
        result: {
          ok: true,
          message: finalMessage,
          terminal: true,
          status: action.type,
          proof: proof || undefined,
        },
      });
      if (proof) {
        emit({
          kind: "status",
          status: "running",
          message: "Final proof captured",
          step,
        });
      }
      emit({ kind: "status", status: finalStatus, message: finalMessage, step });
      break;
    }

    // Only ask before form submit / place-order style actions
    if (needsHighRiskPermission(action, snapRes.snapshot)) {
      const perm = await requirePermission({
        action,
        snapshot: snapRes.snapshot,
        step,
        history,
        emit,
        shouldStop,
        waitForUserAnswer,
      });
      if (perm === "stopped") {
        finalStatus = "stopped";
        finalMessage = "Stopped by user";
        emit({ kind: "status", status: "stopped", message: finalMessage, step });
        break;
      }
      if (perm === "denied") {
        activeGoal = goalAfterAskAnswer(history, activeGoal);
        continue;
      }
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
        const actionWithSnap = {
          ...action,
          snapshotId: action.snapshotId || snapRes.snapshot?.snapshotId,
        };
        result = await sendToTab(tabId, {
          type: "PN_ACTION",
          action: actionWithSnap,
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

  let proof = null;
  if (finalStatus === "done" || finalStatus === "fail") {
    // Prefer proof already attached on the terminal history entry
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i]?.result?.proof) {
        proof = history[i].result.proof;
        break;
      }
    }
    if (!proof) {
      proof = await captureFinalProof(tabId, {
        status: finalStatus,
        message: finalMessage,
      });
      if (proof) {
        emit({
          kind: "status",
          status: "running",
          message: "Final proof captured",
        });
      }
    }
  }

  return { status: finalStatus, message: finalMessage, history, proof: proof || undefined };
}
