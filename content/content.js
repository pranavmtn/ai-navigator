/**
 * Content script: builds semantic DOM/a11y snapshots with refs and executes agent actions.
 */
(function () {
  "use strict";

  if (window.__PN_LOADED) return;
  window.__PN_LOADED = true;

  const A = () => window.__PN_ACTIONS;
  /** @type {Map<string, Element>} */
  let refMap = new Map();
  /** @type {string} */
  let currentSnapshotId = "";

  const INTERACTIVE_SELECTOR = [
    "a[href]",
    "button",
    "input",
    "textarea",
    "select",
    "summary",
    "img",
    "[role='button']",
    "[role='link']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='checkbox']",
    "[role='radio']",
    "[role='switch']",
    "[role='textbox']",
    "[role='combobox']",
    "[role='option']",
    "[role='img']",
    "[role='searchbox']",
    "[role='slider']",
    "[contenteditable='true']",
    "[onclick]",
  ].join(",");

  const ARTIFACT_IDS = new Set([
    "__pn_highlight",
    "__pn_working_overlay",
    "__qa_mouse_pointer__",
    "__pn_debug_marker",
  ]);

  function newSnapshotId() {
    return `snapshot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function inViewport(el) {
    const rect = el.getBoundingClientRect();
    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth
    );
  }

  function isArtifact(el) {
    if (!(el instanceof Element)) return true;
    if (ARTIFACT_IDS.has(el.id)) return true;
    if (el.closest("#__pn_highlight, #__pn_working_overlay, #__qa_mouse_pointer__")) return true;
    if (el.hasAttribute("data-pn-artifact")) return true;
    return false;
  }

  function elementPriority(el) {
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    let score = 0;
    if (inViewport(el)) score += 100;
    if (["input", "textarea", "select", "button"].includes(tag)) score += 40;
    if (["checkbox", "radio", "email", "password", "text", "submit"].includes(type)) score += 20;
    if (["textbox", "combobox", "switch", "checkbox", "radio", "tab", "menuitem"].includes(role)) {
      score += 25;
    }
    if (el.closest('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
      score += 50;
    }
    if (el.closest('nav, [role="navigation"], form, main, [role="main"]')) score += 15;
    if (tag === "a") score += 10;
    if (tag === "img") score += 5;
    return score;
  }

  function collectElements() {
    const actions = A();
    const nodes = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
    const seen = new Set();
    const collected = [];

    for (const el of nodes) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (isArtifact(el)) continue;
      if (!actions.isVisible(el)) continue;
      if (el.tagName === "INPUT" && el.type === "hidden") continue;
      if (el.tagName === "IMG") {
        const rect = el.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 40) continue;
        const src = el.currentSrc || el.src || "";
        if (!src || src.startsWith("data:image/svg")) continue;
      }
      collected.push(el);
    }

    collected.sort((a, b) => elementPriority(b) - elementPriority(a));
    return collected.slice(0, 140);
  }

  function collectHeadings() {
    const out = [];
    document.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((el) => {
      if (isArtifact(el)) return;
      if (!A().isVisible(el)) return;
      const text = (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160);
      if (!text) return;
      out.push({
        level: Number(el.tagName.slice(1)),
        text,
        inViewport: inViewport(el),
      });
    });
    return out.slice(0, 40);
  }

  function collectLandmarks() {
    const sel =
      "main, nav, form, header, footer, aside, [role='main'], [role='navigation'], [role='form'], [role='banner'], [role='contentinfo'], [role='complementary'], [role='search']";
    const out = [];
    document.querySelectorAll(sel).forEach((el) => {
      if (isArtifact(el)) return;
      if (!A().isVisible(el)) return;
      const role =
        el.getAttribute("role") ||
        ({
          MAIN: "main",
          NAV: "navigation",
          FORM: "form",
          HEADER: "banner",
          FOOTER: "contentinfo",
          ASIDE: "complementary",
        }[el.tagName] || el.tagName.toLowerCase());
      const name =
        A().getLabel(el) ||
        (el.getAttribute("aria-label") || "").trim() ||
        (el.id || "").trim();
      out.push({
        role,
        name: name.slice(0, 120) || undefined,
        tag: el.tagName.toLowerCase(),
        inViewport: inViewport(el),
      });
    });
    return out.slice(0, 30);
  }

  function collectMessages() {
    const sel = [
      '[role="alert"]',
      '[role="status"]',
      '[role="dialog"]',
      '[role="alertdialog"]',
      "[aria-live]",
      ".error",
      ".errors",
      ".woocommerce-error",
      ".woocommerce-message",
      ".woocommerce-info",
      ".validation-error",
      ".field-error",
      "[class*='error-message']",
      "[class*='form-error']",
      "dialog",
    ].join(",");
    const out = [];
    const seen = new Set();
    document.querySelectorAll(sel).forEach((el) => {
      if (isArtifact(el) || seen.has(el)) return;
      seen.add(el);
      if (!A().isVisible(el)) return;
      const text = (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 240);
      if (!text) return;
      out.push({
        role: el.getAttribute("role") || el.tagName.toLowerCase(),
        text,
        inViewport: inViewport(el),
      });
    });
    return out.slice(0, 25);
  }

  function readStates(el, tag, type, role) {
    const ariaDisabled = el.getAttribute("aria-disabled");
    const ariaChecked = el.getAttribute("aria-checked");
    const ariaSelected = el.getAttribute("aria-selected");
    const ariaExpanded = el.getAttribute("aria-expanded");
    const ariaPressed = el.getAttribute("aria-pressed");
    const ariaInvalid = el.getAttribute("aria-invalid");
    const ariaRequired = el.getAttribute("aria-required");
    const ariaReadonly = el.getAttribute("aria-readonly");

    return {
      disabled: Boolean(el.disabled) || ariaDisabled === "true",
      checked:
        type === "checkbox" || type === "radio" || role === "checkbox" || role === "radio" || role === "switch"
          ? Boolean(el.checked) || ariaChecked === "true"
          : ariaChecked === "true",
      selected: ariaSelected === "true" || (tag === "option" && Boolean(el.selected)),
      expanded: ariaExpanded === "true",
      pressed: ariaPressed === "true",
      required: Boolean(el.required) || ariaRequired === "true",
      invalid: ariaInvalid === "true" || el.classList?.contains("error") || el.classList?.contains("invalid"),
      readonly: Boolean(el.readOnly) || ariaReadonly === "true",
    };
  }

  function bestImageUrl(el) {
    if (!(el instanceof Element)) return "";
    if (el.tagName === "IMG") {
      return el.currentSrc || el.src || el.getAttribute("data-src") || "";
    }
    const img = el.querySelector?.("img");
    if (img) return img.currentSrc || img.src || "";
    const bg = window.getComputedStyle(el).backgroundImage;
    const m = bg && bg.match(/url\(["']?(.*?)["']?\)/);
    return m?.[1] || "";
  }

  function FS() {
    return window.__PN_FORM_SEMANTICS || null;
  }

  /** @type {WeakMap<Element, {fieldKey:string, formKey:string, formRef:string}>} */
  let elementMeta = new WeakMap();
  /** @type {Map<string, Element>} */
  let formRefMap = new Map();

  function buildSnapshot() {
    const actions = A();
    const fs = FS();
    refMap = new Map();
    formRefMap = new Map();
    elementMeta = new WeakMap();
    currentSnapshotId = newSnapshotId();

    // --- Forms first (stable formKey / formRef) ---
    const forms = [];
    const formKeyCount = new Map();
    const formEls = Array.from(document.querySelectorAll("form")).filter(
      (f) => !isArtifact(f) && actions.isVisible(f)
    );

    formEls.forEach((form, fi) => {
      const formRef = `f${fi + 1}`;
      formRefMap.set(formRef, form);
      const accName = fs ? fs.formAccessibleName(form) : actions.getLabel(form) || form.id || "";
      // Probe field labels for kind inference
      const probe = Array.from(form.querySelectorAll("input, textarea, select, button"))
        .slice(0, 20)
        .map((el) => {
          const d = fs ? fs.describeLabels(el) : { accessibleName: actions.getLabel(el) };
          return `${d.accessibleName || ""} ${el.name || ""} ${el.id || ""} ${el.type || ""}`;
        })
        .join(" ");
      const kind = fs ? fs.inferFormKind(form, `${accName} ${probe}`) : "form";
      let formKey = fs ? fs.buildFormKey(form, kind, fi) : `form-${fi + 1}`;
      const n = (formKeyCount.get(formKey) || 0) + 1;
      formKeyCount.set(formKey, n);
      if (n > 1) formKey = `${formKey}-${n}`;

      forms.push({
        formEl: form,
        formKey,
        formRef,
        kind,
        accessibleName: accName,
        action: String(form.getAttribute("action") || form.action || "").slice(0, 300),
        method: String(form.method || form.getAttribute("method") || "get").toLowerCase(),
        inViewport: inViewport(form),
        fields: [],
        submitControls: [],
      });
    });

    const formByEl = new Map(forms.map((f) => [f.formEl, f]));

    const elements = collectElements();
    const items = [];
    const usedFieldKeys = new Map();

    elements.forEach((el, i) => {
      const ref = `e${i + 1}`;
      refMap.set(ref, el);

      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") || el.type || "").toLowerCase();
      const role = fs ? fs.controlRole(el) : el.getAttribute("role") || "";
      const labels = fs ? fs.describeLabels(el) : { accessibleName: actions.getLabel(el), label: actions.getLabel(el), placeholder: el.getAttribute("placeholder") || "", idAttr: el.id || "", nameAttr: el.getAttribute("name") || "" };
      const name = labels.accessibleName || actions.getLabel(el);
      const text = actions.getVisibleText(el);
      const rect = el.getBoundingClientRect();
      const href = tag === "a" && el.href ? String(el.href).slice(0, 300) : "";
      const src =
        tag === "img" || role === "img"
          ? String(bestImageUrl(el) || "").slice(0, 400)
          : "";

      const formEl = el.closest("form");
      const formInfo = formEl ? formByEl.get(formEl) : null;
      const formKey = formInfo?.formKey || "page";
      const formRef = formInfo?.formRef || undefined;
      const purpose = fs ? fs.inferPurpose(el, labels) : slugPurpose(name, type, tag);
      let fieldKey = fs
        ? fs.buildFieldKey(formKey, purpose, labels, type)
        : `${formKey}.${purpose}`;
      const fkCount = (usedFieldKeys.get(fieldKey) || 0) + 1;
      usedFieldKeys.set(fieldKey, fkCount);
      if (fkCount > 1) fieldKey = `${fieldKey}-${fkCount}`;

      elementMeta.set(el, { fieldKey, formKey, formRef: formRef || "" });

      if (formInfo) {
        if (purpose === "submit" || purpose === "subscribe" || purpose === "search-submit") {
          formInfo.submitControls.push(fieldKey);
        } else if (["input", "textarea", "select"].includes(tag) || el.isContentEditable) {
          formInfo.fields.push(fieldKey);
        }
      }

      const state = fs ? fs.readControlState(el) : readStates(el, tag, type, role);
      const value = state.value !== undefined ? state.value : "";
      const item = {
        ref,
        fieldKey,
        formKey,
        formRef,
        tag,
        role: role || undefined,
        type: type || undefined,
        accessibleName: name || undefined,
        label: labels.label || name || undefined,
        placeholder: labels.placeholder || undefined,
        idAttr: labels.idAttr || undefined,
        nameAttr: labels.nameAttr || undefined,
        autocomplete: state.autocomplete,
        // Back-compat for planners that still read `name`
        name: name || undefined,
        text: text || undefined,
        value,
        valueLength: state.valueLength ?? String(value || "").length,
        isFilled: Boolean(state.isFilled),
        required: Boolean(state.required ?? state.states?.required),
        disabled: Boolean(state.disabled ?? state.states?.disabled),
        readonly: Boolean(state.readonly ?? state.states?.readonly),
        invalid: Boolean(state.invalid ?? state.states?.invalid),
        validationMessage: state.validationMessage || "",
        checked: Boolean(state.checked ?? state.states?.checked),
        selected: Boolean(state.selected ?? state.states?.selected),
        selectedValue: state.selectedValue,
        selectedText: state.selectedText,
        href: href || undefined,
        src: src || undefined,
        inViewport: inViewport(el),
        bbox: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        states: fs
          ? {
              disabled: Boolean(state.disabled),
              checked: Boolean(state.checked),
              selected: Boolean(state.selected),
              required: Boolean(state.required),
              invalid: Boolean(state.invalid),
              readonly: Boolean(state.readonly),
            }
          : readStates(el, tag, type, role),
        options: state.options,
      };

      [
        "role",
        "type",
        "accessibleName",
        "label",
        "placeholder",
        "idAttr",
        "nameAttr",
        "autocomplete",
        "name",
        "text",
        "href",
        "src",
        "formRef",
        "selectedValue",
        "selectedText",
        "options",
      ].forEach((k) => {
        if (item[k] === undefined || item[k] === "" || (Array.isArray(item[k]) && !item[k].length)) {
          delete item[k];
        }
      });

      items.push(item);
    });

    const bodyText = (document.body?.innerText || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 6000);

    const formsOut = forms.map((f) => ({
      formKey: f.formKey,
      ref: f.formRef,
      kind: f.kind,
      accessibleName: f.accessibleName || undefined,
      action: f.action || undefined,
      method: f.method,
      inViewport: f.inViewport,
      fields: f.fields,
      submitControls: f.submitControls,
    }));

    return {
      snapshotId: currentSnapshotId,
      capturedAt: new Date().toISOString(),
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      scrollY: Math.round(window.scrollY),
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      document: {
        scrollWidth: document.documentElement?.scrollWidth || 0,
        scrollHeight: document.documentElement?.scrollHeight || 0,
      },
      bodyText,
      headings: collectHeadings(),
      landmarks: collectLandmarks(),
      messages: collectMessages(),
      forms: formsOut,
      elements: items,
    };
  }

  function slugPurpose(name, type, tag) {
    const blob = `${name} ${type} ${tag}`.toLowerCase();
    if (/email/.test(blob) || type === "email") return "email";
    if (/phone|tel/.test(blob) || type === "tel") return "phone";
    if (/message|comment/.test(blob) || tag === "textarea") return "message";
    if (/name/.test(blob)) return "name";
    if (type === "checkbox") return "checkbox";
    if (tag === "button" || type === "submit") return "submit";
    return "field";
  }

  function getByRef(ref) {
    return refMap.get(ref) || null;
  }

  function staleSnapshotError() {
    return {
      ok: false,
      code: "STALE_SNAPSHOT",
      message: "The page snapshot changed. Call read_page again before acting.",
      retryable: true,
      nextAction: "read_page",
    };
  }

  function unknownRefError(ref) {
    return {
      ok: false,
      code: "UNKNOWN_REF",
      message: `Element ${ref} does not exist in snapshot ${currentSnapshotId || "(none)"}.`,
      retryable: true,
      nextAction: "read_page",
    };
  }

  function assertSnapshotId(action) {
    const sid = action?.snapshotId;
    // Local side-panel agent historically omits snapshotId — allow when current map is live.
    if (!sid) return null;
    if (!currentSnapshotId || sid !== currentSnapshotId) {
      return staleSnapshotError();
    }
    return null;
  }

  /**
   * Resolve a ref's current viewport bounding box for CDP real-mouse actions.
   * Scrolls into view first so the returned coordinates are actionable.
   */
  function resolveRefRect(action) {
    const stale = assertSnapshotId(action);
    if (stale) return stale;

    const el = getByRef(action?.ref);
    if (!el) return unknownRefError(action?.ref || "(missing)");

    try {
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    } catch (_) {
      /* ignore */
    }

    const disabled = Boolean(el.disabled || el.getAttribute("aria-disabled") === "true");
    const rect = el.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0;

    return {
      ok: true,
      x: Math.max(1, Math.floor(rect.left + rect.width / 2)),
      y: Math.max(1, Math.floor(rect.top + rect.height / 2)),
      width: rect.width,
      height: rect.height,
      tag: el.tagName.toLowerCase(),
      disabled,
      visible,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
    };
  }

  function resolveMedia(ref) {
    const el = getByRef(ref);
    if (!el) return { ok: false, code: "UNKNOWN_REF", message: `unknown or stale ref ${ref}` };

    let target = el;
    if (el.tagName !== "IMG") {
      const nested = el.querySelector("img");
      if (nested) target = nested;
    }

    const url = bestImageUrl(target);
    if (!url) return { ok: false, message: `no image URL on ${ref}` };

    const actions = A();
    actions.highlightElement(target);

    let filename = "";
    const alt = (target.getAttribute?.("alt") || actions.getLabel(target) || "image")
      .replace(/\s+/g, "_")
      .slice(0, 60);
    try {
      const u = new URL(url, location.href);
      const last = u.pathname.split("/").filter(Boolean).pop() || alt;
      filename = last.includes(".") ? last : `${alt || "image"}.jpg`;
    } catch (_) {
      filename = `${alt || "image"}.jpg`;
    }

    let absolute = url;
    try {
      absolute = new URL(url, location.href).href;
    } catch (_) {
      /* keep */
    }

    return { ok: true, url: absolute, filename };
  }

  function detectLoadingIndicators() {
    const selectors = [
      '[aria-busy="true"]',
      ".loading",
      ".is-loading",
      ".spinner",
      "[class*='spinner']",
      "[class*='loading']",
      "progress",
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && A().isVisible(el)) return true;
    }
    return false;
  }

  /**
   * Wait until readyState + DOM quiet period (MutationObserver).
   */
  function waitForPage(params = {}) {
    const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 10000, 500), 60000);
    const quietPeriodMs = Math.min(Math.max(Number(params.quietPeriodMs) || 500, 100), 5000);
    const startUrl = location.href;
    const started = Date.now();

    return new Promise((resolve) => {
      let lastMutation = Date.now();
      let observer = null;
      let finished = false;

      const finish = (extra = {}) => {
        if (finished) return;
        finished = true;
        try {
          observer?.disconnect();
        } catch (_) {
          /* ignore */
        }
        clearInterval(poll);
        clearTimeout(timer);
        resolve({
          ok: true,
          success: true,
          readyState: document.readyState,
          url: location.href,
          title: document.title,
          quietForMs: quietPeriodMs,
          urlChanged: location.href !== startUrl,
          timedOut: Boolean(extra.timedOut),
          ...extra,
        });
      };

      try {
        observer = new MutationObserver(() => {
          lastMutation = Date.now();
        });
        observer.observe(document.documentElement || document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
      } catch (_) {
        /* ignore */
      }

      const timer = setTimeout(() => {
        finish({ timedOut: true, message: "wait_for_page timed out" });
      }, timeoutMs);

      const poll = setInterval(() => {
        const ready = document.readyState === "complete" || document.readyState === "interactive";
        const quiet = Date.now() - lastMutation >= quietPeriodMs;
        const loading = detectLoadingIndicators();
        if (ready && quiet && !loading) {
          finish({ timedOut: false });
        }
        if (Date.now() - started > timeoutMs) {
          finish({ timedOut: true });
        }
      }, 100);
    });
  }

  async function executeAction(action, pace = {}) {
    const actions = A();
    if (!action || typeof action !== "object") {
      return { ok: false, code: "ACTION_FAILED", message: "invalid action" };
    }

    const { type } = action;

    if (type === "done" || type === "fail") {
      return { ok: true, message: action.message || type, terminal: true, status: type };
    }

    if (type === "wait") {
      return actions.wait(action.ms ?? 1500);
    }

    if (type === "wait_for_page") {
      return waitForPage(action);
    }

    if (type === "scroll") {
      const stale = assertSnapshotId(action);
      if (stale && action.ref) return stale;
      const target = action.direction || action.ref;
      if (action.ref && !getByRef(action.ref)) return unknownRefError(action.ref);
      return actions.scrollAction(target, getByRef, pace);
    }

    if (type === "pressKey") {
      const stale = assertSnapshotId(action);
      if (stale && action.ref) return stale;
      const el = action.ref ? getByRef(action.ref) : document.activeElement;
      if (action.ref && !el) return unknownRefError(action.ref);
      return actions.pressKey(el, action.key || "Enter", pace);
    }

    if (
      type === "navigate" ||
      type === "back" ||
      type === "forward" ||
      type === "reload" ||
      type === "download"
    ) {
      return { ok: false, message: `${type} must be handled by the background agent` };
    }

    const stale = assertSnapshotId(action);
    if (stale) return stale;

    const el = getByRef(action.ref);
    if (!el) {
      return unknownRefError(action.ref || "(missing)");
    }

    if (el.disabled || el.getAttribute("aria-disabled") === "true") {
      return {
        ok: false,
        code: "ELEMENT_DISABLED",
        message: `Element ${action.ref} is disabled.`,
        retryable: false,
      };
    }

    const meta = elementMeta.get(el) || {};
    const actionMeta = {
      fieldKey: meta.fieldKey,
      formKey: meta.formKey,
      formRef: meta.formRef,
    };

    if (type === "click") return actions.click(el, pace, actionMeta);
    if (type === "doubleClick") return actions.doubleClick(el, pace, actionMeta);
    if (type === "hover") return actions.hover(el, pace, actionMeta);
    if (type === "clear") return actions.clearField(el, pace, actionMeta);
    if (type === "type") {
      return actions.type(el, action.text ?? "", Boolean(action.pressEnter), {
        ...pace,
        clearFirst: action.clearFirst !== false,
      }, actionMeta);
    }
    if (type === "select") return actions.selectOption(el, action.value, pace, actionMeta);
    if (type === "setChecked") {
      return actions.setChecked(el, action.checked !== false && action.checked !== 0, pace, actionMeta);
    }

    return { ok: false, code: "ACTION_FAILED", message: `unknown action type ${type}` };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return;

    if (message.type === "PN_PING") {
      sendResponse({ ok: true, snapshotId: currentSnapshotId || null });
      return;
    }

    if (message.type === "PN_SNAPSHOT") {
      try {
        const snapshot = buildSnapshot();
        sendResponse({ ok: true, snapshot });
      } catch (err) {
        sendResponse({ ok: false, message: String(err?.message || err) });
      }
      return;
    }

    if (message.type === "PN_RESOLVE_MEDIA") {
      try {
        sendResponse(resolveMedia(message.ref));
      } catch (err) {
        sendResponse({ ok: false, message: String(err?.message || err) });
      }
      return;
    }

    if (message.type === "PN_WORKING_OVERLAY") {
      try {
        const actions = A();
        const result = actions.setWorkingOverlay(Boolean(message.on));
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, message: String(err?.message || err) });
      }
      return;
    }

    if (message.type === "PN_CLEAR_AGENT_ARTIFACTS") {
      try {
        sendResponse(A().clearAgentArtifacts());
      } catch (err) {
        sendResponse({ ok: false, message: String(err?.message || err) });
      }
      return;
    }

    if (message.type === "PN_WAIT_FOR_PAGE") {
      waitForPage(message.params || {})
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, message: String(err?.message || err) }));
      return true;
    }

    if (message.type === "PN_ACTION") {
      executeAction(message.action, message.pace || {})
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, message: String(err?.message || err) }));
      return true;
    }

    if (message.type === "PN_RESOLVE_REF_RECT") {
      try {
        sendResponse(resolveRefRect(message.action || {}));
      } catch (err) {
        sendResponse({ ok: false, message: String(err?.message || err) });
      }
      return;
    }
  });
})();
