/**
 * DOM action helpers for AI Page Navigator.
 * Attached to window.__PN_ACTIONS for use by content.js.
 */
(function () {
  "use strict";

  const HIGHLIGHT_ID = "__pn_highlight";
  const WORKING_OVERLAY_ID = "__pn_working_overlay";

  function clearHighlight() {
    const el = document.getElementById(HIGHLIGHT_ID);
    if (el) el.remove();
  }

  function setWorkingOverlay(on) {
    let el = document.getElementById(WORKING_OVERLAY_ID);
    if (!on) {
      if (el) el.remove();
      return { ok: true, message: "overlay cleared" };
    }
    if (!el) {
      el = document.createElement("div");
      el.id = WORKING_OVERLAY_ID;
      Object.assign(el.style, {
        position: "fixed",
        inset: "0",
        zIndex: "2147483645",
        pointerEvents: "none",
        background: "rgba(250, 204, 21, 0.16)",
        transition: "opacity 0.2s ease",
      });
      document.documentElement.appendChild(el);
    }
    return { ok: true, message: "overlay shown" };
  }

  function highlightElement(el) {
    clearHighlight();
    if (!el || !(el instanceof Element)) return;
    const rect = el.getBoundingClientRect();
    const box = document.createElement("div");
    box.id = HIGHLIGHT_ID;
    Object.assign(box.style, {
      position: "fixed",
      left: `${Math.max(0, rect.left - 2)}px`,
      top: `${Math.max(0, rect.top - 2)}px`,
      width: `${Math.max(0, rect.width + 4)}px`,
      height: `${Math.max(0, rect.height + 4)}px`,
      border: "2px solid #0e7490",
      borderRadius: "4px",
      background: "rgba(14, 116, 144, 0.18)",
      pointerEvents: "none",
      zIndex: "2147483646",
      boxSizing: "border-box",
      transition: "opacity 0.35s ease",
    });
    document.documentElement.appendChild(box);
    setTimeout(() => {
      if (box.parentNode) box.style.opacity = "0";
    }, 1800);
    setTimeout(() => {
      if (box.parentNode) box.remove();
    }, 2200);
  }

  function isVisible(el) {
    if (!(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0"
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function getLabel(el) {
    if (el.id) {
      const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lab) return (lab.innerText || lab.textContent || "").trim();
    }
    const wrapped = el.closest("label");
    if (wrapped) {
      const clone = wrapped.cloneNode(true);
      clone.querySelectorAll("input, select, textarea, button").forEach((n) => n.remove());
      const t = (clone.innerText || clone.textContent || "").trim();
      if (t) return t;
    }
    return (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      el.getAttribute("name") ||
      ""
    ).trim();
  }

  function getVisibleText(el) {
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    return text.slice(0, 120);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function setNativeValue(el, value) {
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  }

  function dispatchInputEvents(el) {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function pressKeyOn(el, key) {
    const code =
      key === "Enter"
        ? "Enter"
        : key === "Tab"
          ? "Tab"
          : key === "Escape"
            ? "Escape"
            : key;
    const opts = { key, code, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", opts));
    el.dispatchEvent(new KeyboardEvent("keypress", opts));
    el.dispatchEvent(new KeyboardEvent("keyup", opts));
  }

  async function click(el, pace = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    el.focus({ preventScroll: true });
    el.dispatchEvent(
      new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window })
    );
    el.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window })
    );
    await sleep(80);
    el.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window })
    );
    el.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, view: window })
    );
    if (typeof el.click === "function") el.click();
    await sleep(Math.max(200, delay / 2));
    return { ok: true, message: "clicked" };
  }

  async function doubleClick(el, pace = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    el.focus({ preventScroll: true });
    el.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window })
    );
    await sleep(200);
    return { ok: true, message: "double-clicked" };
  }

  async function hover(el, pace = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    el.dispatchEvent(
      new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window })
    );
    el.dispatchEvent(
      new MouseEvent("mouseenter", { bubbles: true, cancelable: true, view: window })
    );
    el.dispatchEvent(
      new MouseEvent("mousemove", { bubbles: true, cancelable: true, view: window })
    );
    await sleep(400);
    return { ok: true, message: "hovered" };
  }

  async function clearField(el, pace = {}) {
    const delay = Number(pace.clickDelayMs) || 400;
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    el.focus({ preventScroll: true });
    if (el.isContentEditable) {
      el.textContent = "";
      el.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: "", inputType: "deleteContent" })
      );
    } else {
      setNativeValue(el, "");
      dispatchInputEvents(el);
    }
    await sleep(200);
    return { ok: true, message: "cleared" };
  }

  async function type(el, text, pressEnter = false, pace = {}) {
    const typeDelay = Number(pace.typeDelayMs) || 60;
    const clickDelay = Number(pace.clickDelayMs) || 500;
    const desired = String(text ?? "");

    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(clickDelay);
    el.focus({ preventScroll: true });

    const current = el.isContentEditable
      ? (el.textContent || "")
      : String(el.value ?? "");

    if (current === desired) {
      if (pressEnter) pressKeyOn(el, "Enter");
      return {
        ok: true,
        skipped: true,
        message: "already has desired value; skipped retype",
      };
    }

    if (el.isContentEditable) {
      el.textContent = "";
      el.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: "", inputType: "deleteContent" })
      );
      for (const ch of desired) {
        el.textContent = (el.textContent || "") + ch;
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" })
        );
        await sleep(typeDelay);
      }
    } else {
      setNativeValue(el, "");
      dispatchInputEvents(el);
      let built = "";
      for (const ch of desired) {
        built += ch;
        setNativeValue(el, built);
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" })
        );
        await sleep(typeDelay);
      }
      dispatchInputEvents(el);
    }

    if (pressEnter) {
      pressKeyOn(el, "Enter");
      if (el.form && typeof el.form.requestSubmit === "function") {
        try {
          el.form.requestSubmit();
        } catch (_) {
          /* ignore */
        }
      }
    }
    await sleep(250);
    return { ok: true, message: `typed ${desired.length} chars slowly` };
  }

  async function selectOption(el, valueOrLabel, pace = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    if (!(el instanceof HTMLSelectElement)) {
      return { ok: false, message: "element is not a select" };
    }
    const target = String(valueOrLabel ?? "");
    let matched = false;
    for (const opt of Array.from(el.options)) {
      if (opt.value === target || opt.text.trim() === target || opt.label === target) {
        if (el.value === opt.value) {
          return { ok: true, skipped: true, message: `already selected ${el.value}` };
        }
        el.value = opt.value;
        matched = true;
        break;
      }
    }
    if (!matched) {
      return { ok: false, message: `no option matching "${target}"` };
    }
    dispatchInputEvents(el);
    await sleep(250);
    return { ok: true, message: `selected ${el.value}` };
  }

  async function scrollAction(directionOrRef, getByRef, pace = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    if (directionOrRef === "up" || directionOrRef === "down") {
      const delta =
        directionOrRef === "down" ? window.innerHeight * 0.75 : -window.innerHeight * 0.75;
      window.scrollBy({ top: delta, behavior: "smooth" });
      await sleep(delay + 400);
      return { ok: true, message: `scrolled ${directionOrRef}` };
    }
    if (typeof getByRef === "function") {
      const el = getByRef(directionOrRef);
      if (!el) return { ok: false, message: `unknown ref ${directionOrRef}` };
      highlightElement(el);
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      await sleep(delay + 400);
      return { ok: true, message: `scrolled to ${directionOrRef}` };
    }
    return { ok: false, message: "invalid scroll target" };
  }

  async function pressKey(el, key, pace = {}) {
    const delay = Number(pace.clickDelayMs) || 400;
    const target = el || document.activeElement || document.body;
    highlightElement(target instanceof Element ? target : null);
    await sleep(delay);
    target.focus?.({ preventScroll: true });
    pressKeyOn(target, key);
    await sleep(200);
    return { ok: true, message: `pressed ${key}` };
  }

  async function wait(ms) {
    const clamped = Math.min(Math.max(Number(ms) || 1000, 300), 10000);
    await sleep(clamped);
    return { ok: true, message: `waited ${clamped}ms` };
  }

  window.__PN_ACTIONS = {
    clearHighlight,
    highlightElement,
    setWorkingOverlay,
    isVisible,
    getLabel,
    getVisibleText,
    sleep,
    click,
    doubleClick,
    hover,
    clearField,
    type,
    selectOption,
    scrollAction,
    pressKey,
    wait,
  };
})();
