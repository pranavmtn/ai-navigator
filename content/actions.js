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

  function resolveAriaLabelledBy(el) {
    const ids = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/).filter(Boolean);
    if (!ids.length) return "";
    const parts = [];
    for (const id of ids) {
      const node = document.getElementById(id);
      if (!node) continue;
      const t = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
      if (t) parts.push(t);
    }
    return parts.join(" ").trim();
  }

  function getLabel(el) {
    const fs = FS();
    if (fs?.describeLabels) {
      const d = fs.describeLabels(el);
      if (d.accessibleName) return d.accessibleName;
    }
    if (!(el instanceof Element)) return "";

    if (el.id) {
      try {
        const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lab) {
          const t = (lab.innerText || lab.textContent || "").replace(/\s+/g, " ").trim();
          if (t) return t.slice(0, 160);
        }
      } catch (_) {
        /* ignore */
      }
    }

    const wrapped = el.closest("label");
    if (wrapped) {
      const clone = wrapped.cloneNode(true);
      clone.querySelectorAll("input, select, textarea, button").forEach((n) => n.remove());
      const t = (clone.innerText || clone.textContent || "").replace(/\s+/g, " ").trim();
      if (t) return t.slice(0, 160);
    }

    const labelledBy = resolveAriaLabelledBy(el);
    if (labelledBy) return labelledBy.slice(0, 160);

    const aria = (el.getAttribute("aria-label") || "").trim();
    if (aria) return aria.slice(0, 160);

    if (el.tagName === "IMG") {
      const alt = (el.getAttribute("alt") || "").trim();
      if (alt) return alt.slice(0, 160);
    }
    const nestedImg = el.querySelector?.("img[alt]");
    if (nestedImg) {
      const alt = (nestedImg.getAttribute("alt") || "").trim();
      if (alt) return alt.slice(0, 160);
    }

    const title = (el.getAttribute("title") || "").trim();
    if (title) return title.slice(0, 160);

    const placeholder = (el.getAttribute("placeholder") || "").trim();
    if (placeholder) return placeholder.slice(0, 160);

    const visible = getVisibleText(el);
    if (visible) return visible.slice(0, 160);

    const name = (el.getAttribute("name") || "").trim();
    if (name) return name.slice(0, 160);

    const id = (el.id || "").trim();
    if (id) return id.slice(0, 160);

    return "";
  }

  /** Remove agent overlays / pointers / highlights so proof screenshots stay clean. */
  function clearAgentArtifacts() {
    clearHighlight();
    setWorkingOverlay(false);
    const ids = [
      "__qa_mouse_pointer__",
      "__pn_highlight",
      "__pn_working_overlay",
      "__pn_debug_marker",
    ];
    for (const id of ids) {
      document.getElementById(id)?.remove();
    }
    document.querySelectorAll("[data-pn-artifact], .__pn_artifact").forEach((n) => n.remove());
    return { ok: true, message: "agent artifacts cleared" };
  }

  function getVisibleText(el) {
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    return text.slice(0, 120);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function FS() {
    return window.__PN_FORM_SEMANTICS || null;
  }

  function setNativeValue(el, value) {
    const fs = FS();
    if (fs?.setNativeValue) {
      fs.setNativeValue(el, value);
      return;
    }
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : el.tagName === "SELECT"
          ? window.HTMLSelectElement.prototype
          : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  }

  function dispatchInputEvents(el, { blur = false } = {}) {
    const fs = FS();
    if (fs?.dispatchValueEvents) {
      fs.dispatchValueEvents(el, { blur });
      return;
    }
    el.dispatchEvent(new Event("focus", { bubbles: true }));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (blur) el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  function fieldSnapshot(el) {
    const fs = FS();
    if (!fs) {
      const type = (el.getAttribute("type") || el.type || "").toLowerCase();
      const raw = type === "password" ? (el.value || "") : String(el.value ?? "");
      return {
        value: type === "password" ? (raw ? "••••••" : "") : raw,
        valueLength: raw.length,
        isFilled: Boolean(String(raw).trim()) || Boolean(el.checked),
        checked: Boolean(el.checked),
        invalid: el.getAttribute("aria-invalid") === "true",
        validationMessage: String(el.validationMessage || ""),
      };
    }
    return fs.readControlState(el);
  }

  function buildTarget(el, extras = {}) {
    const fs = FS();
    const labels = fs ? fs.describeLabels(el) : { accessibleName: getLabel(el) };
    const meta = fs
      ? fs.targetMeta(el, extras.fieldKey, extras.formKey, labels)
      : {
          accessibleName: labels.accessibleName || getLabel(el),
          role: (el.getAttribute("role") || "").toLowerCase() || undefined,
          tag: el.tagName.toLowerCase(),
          type: (el.getAttribute("type") || el.type || "") || undefined,
        };
    return { ...meta, ...extras };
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

  async function doubleClick(el, pace = {}, meta = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    const target = buildTarget(el, meta);
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    el.focus({ preventScroll: true });
    el.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window })
    );
    await sleep(200);
    return {
      ok: true,
      success: true,
      action: "double_click_ref",
      target,
      message: `double-clicked ${target.fieldKey || target.accessibleName || "control"}`,
    };
  }

  async function hover(el, pace = {}, meta = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    const target = buildTarget(el, meta);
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
    return {
      ok: true,
      success: true,
      action: "hover_ref",
      target,
      message: `hovered ${target.fieldKey || target.accessibleName || "control"}`,
    };
  }

  async function clearField(el, pace = {}, meta = {}) {
    const fs = FS();
    const target = buildTarget(el, meta);
    if (fs) {
      const mismatch = fs.actionControlMismatch("type", el, target);
      // clear is only for typeable controls
      if (mismatch) return mismatch;
    }
    const before = fieldSnapshot(el);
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
      dispatchInputEvents(el, { blur: true });
    }
    await sleep(200);
    const after = fieldSnapshot(el);
    return {
      ok: true,
      success: true,
      action: "clear_ref",
      target,
      before: { value: before.value, isFilled: before.isFilled },
      after: {
        value: after.value,
        isFilled: after.isFilled,
        invalid: after.invalid,
        validationMessage: after.validationMessage,
      },
      verification: { matchedRequestedValue: !after.isFilled },
      message: `cleared ${target.fieldKey || target.accessibleName || "field"}`,
    };
  }

  async function type(el, text, pressEnter = false, pace = {}, meta = {}) {
    const fs = FS();
    const target = buildTarget(el, meta);
    if (fs) {
      const mismatch = fs.actionControlMismatch("type", el, target);
      if (mismatch) return mismatch;
    }

    const typeDelay = Number(pace.typeDelayMs) || 60;
    const clickDelay = Number(pace.clickDelayMs) || 500;
    const clearFirst = pace.clearFirst !== false && pace.clearFirst !== 0;
    const desired = String(text ?? "");
    const before = fieldSnapshot(el);

    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(clickDelay);
    el.focus({ preventScroll: true });
    el.dispatchEvent(new Event("focus", { bubbles: true }));

    const current = el.isContentEditable
      ? (el.textContent || "")
      : String(el.value ?? "");

    if (clearFirst && current === desired) {
      if (pressEnter) pressKeyOn(el, "Enter");
      const after = fieldSnapshot(el);
      return {
        ok: true,
        success: true,
        skipped: true,
        action: "type_ref",
        target,
        before: { value: before.value, isFilled: before.isFilled },
        after: {
          value: after.value,
          isFilled: after.isFilled,
          invalid: after.invalid,
          validationMessage: after.validationMessage,
        },
        verification: { matchedRequestedValue: true },
        message: `already has desired value on ${target.fieldKey || "field"}`,
      };
    }

    if (el.isContentEditable) {
      if (clearFirst) {
        el.textContent = "";
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: "", inputType: "deleteContent" })
        );
      }
      for (const ch of desired) {
        el.textContent = (el.textContent || "") + ch;
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" })
        );
        await sleep(typeDelay);
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    } else {
      let built = clearFirst ? "" : current;
      if (clearFirst) {
        setNativeValue(el, "");
        dispatchInputEvents(el);
      }
      for (const ch of desired) {
        built += ch;
        setNativeValue(el, built);
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" })
        );
        await sleep(typeDelay);
      }
      dispatchInputEvents(el, { blur: true });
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

    const actualRaw = el.isContentEditable
      ? String(el.textContent || "")
      : String(el.value ?? "");
    const matched = fs
      ? fs.valuesMatch(desired, actualRaw, el)
      : actualRaw === desired;
    const after = fieldSnapshot(el);
    const label = target.fieldKey
      ? `type_ref ${target.fieldKey} [${target.accessibleName || ""}, ${target.tag}=${target.type || target.role}]`
      : `typed ${desired.length} chars`;

    if (!matched) {
      return {
        ok: false,
        success: false,
        code: "FIELD_VALUE_NOT_APPLIED",
        retryable: true,
        action: "type_ref",
        target,
        expectedValueLength: desired.length,
        actualValueLength: actualRaw.length,
        before: { value: before.value, isFilled: before.isFilled },
        after: {
          value: after.value,
          isFilled: after.isFilled,
          invalid: after.invalid,
          validationMessage: after.validationMessage,
        },
        verification: { matchedRequestedValue: false },
        nextAction: "read_page",
        message: `Value was not applied to ${target.fieldKey || target.accessibleName || "field"}.`,
      };
    }

    return {
      ok: true,
      success: true,
      action: "type_ref",
      target,
      before: { value: before.value, isFilled: before.isFilled },
      after: {
        value: after.value,
        isFilled: after.isFilled,
        invalid: after.invalid,
        validationMessage: after.validationMessage,
      },
      verification: { matchedRequestedValue: true },
      message: label,
    };
  }

  async function selectOption(el, valueOrLabel, pace = {}, meta = {}) {
    const fs = FS();
    const target = buildTarget(el, meta);
    if (fs) {
      const mismatch = fs.actionControlMismatch("select", el, target);
      if (mismatch) return mismatch;
    }
    const delay = Number(pace.clickDelayMs) || 500;
    const before = fieldSnapshot(el);
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    if (!(el instanceof HTMLSelectElement)) {
      return {
        ok: false,
        success: false,
        code: "ACTION_CONTROL_TYPE_MISMATCH",
        message: "select_ref cannot be used on a non-select control.",
        retryable: true,
        target,
      };
    }
    const want = String(valueOrLabel ?? "");
    let matched = false;
    for (const opt of Array.from(el.options)) {
      if (opt.value === want || opt.text.trim() === want || opt.label === want) {
        if (el.value === opt.value) {
          const after = fieldSnapshot(el);
          return {
            ok: true,
            success: true,
            skipped: true,
            action: "select_ref",
            target,
            before: { value: before.value, isFilled: before.isFilled, selectedValue: before.selectedValue },
            after: {
              value: after.value,
              isFilled: after.isFilled,
              selectedValue: after.selectedValue,
              selectedText: after.selectedText,
            },
            verification: { matchedRequestedValue: true },
            message: `already selected ${el.value}`,
          };
        }
        setNativeValue(el, opt.value);
        matched = true;
        break;
      }
    }
    if (!matched) {
      return {
        ok: false,
        success: false,
        code: "ACTION_FAILED",
        message: `no option matching "${want}"`,
        target,
        retryable: true,
      };
    }
    dispatchInputEvents(el, { blur: true });
    await sleep(250);
    const after = fieldSnapshot(el);
    const okValue = el.value === want || after.selectedText === want || after.selectedValue === want;
    return {
      ok: okValue,
      success: okValue,
      action: "select_ref",
      target,
      before: { value: before.value, selectedValue: before.selectedValue },
      after: {
        value: after.value,
        selectedValue: after.selectedValue,
        selectedText: after.selectedText,
        isFilled: after.isFilled,
      },
      verification: { matchedRequestedValue: okValue },
      message: `selected ${after.selectedValue} on ${target.fieldKey || "field"}`,
      code: okValue ? undefined : "FIELD_VALUE_NOT_APPLIED",
    };
  }

  async function setChecked(el, checked, pace = {}, meta = {}) {
    const fs = FS();
    const target = buildTarget(el, meta);
    if (fs) {
      const mismatch = fs.actionControlMismatch("setChecked", el, target);
      if (mismatch) return mismatch;
    }
    const desired = Boolean(checked);
    const before = fieldSnapshot(el);
    const delay = Number(pace.clickDelayMs) || 400;
    highlightElement(el);
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    await sleep(delay);
    el.focus({ preventScroll: true });

    if (Boolean(el.checked) !== desired) {
      // Prefer setting checked + events for React/Vue; fall back to click toggle
      try {
        const proto = window.HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, "checked");
        if (desc?.set) desc.set.call(el, desired);
        else el.checked = desired;
      } catch (_) {
        el.checked = desired;
      }
      el.dispatchEvent(new Event("click", { bubbles: true }));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      if (Boolean(el.checked) !== desired) {
        // last resort
        el.click();
      }
    }
    await sleep(200);
    const after = fieldSnapshot(el);
    const stateChanged = Boolean(before.checked) !== Boolean(after.checked);
    const ok = Boolean(after.checked) === desired;
    return {
      ok,
      success: ok,
      action: "set_checked_ref",
      target: {
        ...target,
        role: target.role || "checkbox",
        type: target.type || "checkbox",
      },
      before: { checked: Boolean(before.checked) },
      after: { checked: Boolean(after.checked) },
      verification: {
        stateChanged: stateChanged || ok,
        expectedChecked: desired,
      },
      code: ok ? undefined : "FIELD_VALUE_NOT_APPLIED",
      retryable: !ok,
      nextAction: ok ? undefined : "read_page",
      message: ok
        ? `set_checked_ref ${target.fieldKey || "field"} [${target.accessibleName || ""}, checkbox]`
        : `checkbox state not applied on ${target.fieldKey || "field"}`,
    };
  }

  async function click(el, pace = {}, meta = {}) {
    const delay = Number(pace.clickDelayMs) || 500;
    const target = buildTarget(el, meta);
    const before = fieldSnapshot(el);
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

    const after = fieldSnapshot(el);
    const isCheck = FS()?.isCheckboxLike?.(el) || (el.type === "checkbox" || el.type === "radio");
    if (isCheck) {
      return {
        ok: true,
        success: true,
        action: "click_ref",
        target,
        before: { checked: Boolean(before.checked) },
        after: { checked: Boolean(after.checked) },
        verification: {
          stateChanged: Boolean(before.checked) !== Boolean(after.checked),
          expectedChecked: Boolean(after.checked),
        },
        message: `click_ref ${target.fieldKey || target.accessibleName || "control"} [${target.accessibleName || ""}, ${target.type || target.role}]`,
      };
    }
    return {
      ok: true,
      success: true,
      action: "click_ref",
      target,
      message: `click_ref ${target.fieldKey || target.accessibleName || "control"} [${target.accessibleName || ""}, ${target.tag}${target.type ? "=" + target.type : ""}]`,
    };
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
    clearAgentArtifacts,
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
    setChecked,
    scrollAction,
    pressKey,
    wait,
    buildTarget,
    fieldSnapshot,
  };
})();
