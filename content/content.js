/**
 * Content script: builds DOM snapshots with refs and executes agent actions.
 */
(function () {
  "use strict";

  if (window.__PN_LOADED) return;
  window.__PN_LOADED = true;

  const A = () => window.__PN_ACTIONS;
  /** @type {Map<string, Element>} */
  let refMap = new Map();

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
    "[contenteditable='true']",
    "[onclick]",
  ].join(",");

  function inViewport(el) {
    const rect = el.getBoundingClientRect();
    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth
    );
  }

  function collectElements() {
    const actions = A();
    const nodes = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
    const seen = new Set();
    const collected = [];

    // Prefer larger meaningful images first by sorting imgs separately later
    for (const el of nodes) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.id === "__pn_highlight" || el.id === "__pn_working_overlay") continue;
      if (el.closest("#__pn_highlight") || el.closest("#__pn_working_overlay")) continue;
      if (!actions.isVisible(el)) continue;
      if (el.tagName === "INPUT" && el.type === "hidden") continue;
      if (el.tagName === "IMG") {
        const rect = el.getBoundingClientRect();
        // Skip tiny icons/tracking pixels
        if (rect.width < 40 || rect.height < 40) continue;
        const src = el.currentSrc || el.src || "";
        if (!src || src.startsWith("data:image/svg")) continue;
      }
      collected.push(el);
      if (collected.length >= 160) break;
    }
    return collected;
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

  function buildSnapshot() {
    const actions = A();
    refMap = new Map();
    const elements = collectElements();
    const items = [];

    elements.forEach((el, i) => {
      const ref = `e${i + 1}`;
      refMap.set(ref, el);

      const tag = el.tagName.toLowerCase();
      const type = el.getAttribute("type") || undefined;
      const role = el.getAttribute("role") || undefined;
      const name = actions.getLabel(el);
      const text = actions.getVisibleText(el);
      const rect = el.getBoundingClientRect();
      const href =
        tag === "a" && el.href ? String(el.href).slice(0, 300) : undefined;
      const src =
        tag === "img" || role === "img"
          ? String(bestImageUrl(el) || "").slice(0, 400)
          : undefined;

      let value;
      if (tag === "input" || tag === "textarea" || tag === "select") {
        if (type === "password") {
          value = el.value ? "••••••" : "";
        } else if (type === "checkbox" || type === "radio") {
          value = el.checked ? "checked" : "unchecked";
        } else {
          value = String(el.value ?? "").slice(0, 200);
        }
      }

      const item = {
        ref,
        tag,
        type,
        role,
        name: name || (tag === "img" ? el.getAttribute("alt") || undefined : undefined),
        text: text || undefined,
        href,
        src,
        w: tag === "img" ? Math.round(rect.width) : undefined,
        h: tag === "img" ? Math.round(rect.height) : undefined,
        value,
        disabled: Boolean(el.disabled),
        checked:
          type === "checkbox" || type === "radio" || role === "checkbox"
            ? Boolean(el.checked)
            : undefined,
        inViewport: inViewport(el),
        options:
          tag === "select"
            ? Array.from(el.options)
                .slice(0, 30)
                .map((o) => ({ value: o.value, label: o.text.trim() }))
            : undefined,
        bbox: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
      };

      Object.keys(item).forEach((k) => {
        if (item[k] === undefined) delete item[k];
      });
      items.push(item);
    });

    const bodyText = (document.body?.innerText || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 6000);

    return {
      url: location.href,
      title: document.title,
      scrollY: Math.round(window.scrollY),
      viewport: { w: window.innerWidth, h: window.innerHeight },
      bodyText,
      elements: items,
    };
  }

  function getByRef(ref) {
    return refMap.get(ref) || null;
  }

  function resolveMedia(ref) {
    const el = getByRef(ref);
    if (!el) return { ok: false, message: `unknown or stale ref ${ref}` };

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

    // Resolve relative URLs
    let absolute = url;
    try {
      absolute = new URL(url, location.href).href;
    } catch (_) {
      /* keep */
    }

    return { ok: true, url: absolute, filename };
  }

  async function executeAction(action, pace = {}) {
    const actions = A();
    if (!action || typeof action !== "object") {
      return { ok: false, message: "invalid action" };
    }

    const { type } = action;

    if (type === "done" || type === "fail") {
      return { ok: true, message: action.message || type, terminal: true, status: type };
    }

    if (type === "wait") {
      return actions.wait(action.ms ?? 1500);
    }

    if (type === "scroll") {
      const target = action.direction || action.ref;
      return actions.scrollAction(target, getByRef, pace);
    }

    if (type === "pressKey") {
      const el = action.ref ? getByRef(action.ref) : document.activeElement;
      if (action.ref && !el) return { ok: false, message: `unknown ref ${action.ref}` };
      return actions.pressKey(el, action.key || "Enter", pace);
    }

    // Browser-level actions are handled by the service worker
    if (
      type === "navigate" ||
      type === "back" ||
      type === "forward" ||
      type === "reload" ||
      type === "download"
    ) {
      return { ok: false, message: `${type} must be handled by the background agent` };
    }

    const el = getByRef(action.ref);
    if (!el) {
      return { ok: false, message: `unknown or stale ref ${action.ref}` };
    }

    if (type === "click") return actions.click(el, pace);
    if (type === "doubleClick") return actions.doubleClick(el, pace);
    if (type === "hover") return actions.hover(el, pace);
    if (type === "clear") return actions.clearField(el, pace);
    if (type === "type") {
      return actions.type(el, action.text ?? "", Boolean(action.pressEnter), pace);
    }
    if (type === "select") return actions.selectOption(el, action.value, pace);

    return { ok: false, message: `unknown action type ${type}` };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return;

    if (message.type === "PN_PING") {
      sendResponse({ ok: true });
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

    if (message.type === "PN_ACTION") {
      executeAction(message.action, message.pace || {})
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, message: String(err?.message || err) }));
      return true;
    }
  });
})();
