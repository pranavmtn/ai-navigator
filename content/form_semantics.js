/**
 * form_semantics.js — Stable field/form identity + control-state helpers for DOM-first QA.
 * Attached to window.__PN_FORM_SEMANTICS for content/actions scripts.
 */
(function () {
  "use strict";

  const PURPOSE_PATTERNS = [
    ["email", /\b(e[-_]?mail|emailaddress|your[-_]?email|user[-_]?email)\b/i],
    ["phone", /\b(phone|telephone|tel|mobile|cell)\b/i],
    ["first_name", /\b(first[-_ ]?name|given[-_ ]?name|fname)\b/i],
    ["last_name", /\b(last[-_ ]?name|surname|family[-_ ]?name|lname)\b/i],
    ["full_name", /\b(full[-_ ]?name|your[-_ ]?name|display[-_ ]?name|^name$|contact[-_ ]?name)\b/i],
    ["company", /\b(company|organization|organisation|business)\b/i],
    ["subject", /\b(subject|topic)\b/i],
    ["message", /\b(message|comment|enquiry|inquiry|description|details|body)\b/i],
    ["consent", /\b(consent|privacy|terms|agree|gdpr|opt[-_ ]?in|accept)\b/i],
    ["password", /\b(password|passwd|passcode)\b/i],
    ["username", /\b(user[-_ ]?name|login|user[-_ ]?id)\b/i],
    ["search", /\b(search|query|s)\b/i],
    ["quantity", /\b(qty|quantity)\b/i],
    ["submit", /\b(submit|send|send[-_ ]?message|subscribe|sign[-_ ]?up)\b/i],
  ];

  function slugify(text, fallback = "field") {
    const slug = String(text || "")
      .toLowerCase()
      .replace(/['"]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/-{2,}/g, "-")
      .slice(0, 48);
    return slug || fallback;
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

  function nearbyLegend(el) {
    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector(":scope > legend");
      if (legend) {
        const t = (legend.innerText || legend.textContent || "").replace(/\s+/g, " ").trim();
        if (t) return t.slice(0, 160);
      }
    }
    // CF7 / Elementor / WPForms often put text in a preceding sibling or .wpcf7-form-control-wrap
    const wrap =
      el.closest(".wpcf7-form-control-wrap, .gfield, .elementor-field-group, .wpforms-field, .ff-el-group, .form-group, .form-row, p") ||
      el.parentElement;
    if (wrap) {
      const labelish = wrap.querySelector("label, .gfield_label, .elementor-field-label, .wpforms-field-label, .ff-el-input--label");
      if (labelish && !labelish.contains(el)) {
        const t = (labelish.innerText || labelish.textContent || "").replace(/\s+/g, " ").trim();
        if (t) return t.slice(0, 160);
      }
      // Previous element sibling text (common CF7 pattern: <label>Email</label><span><input>)
      let prev = wrap.previousElementSibling;
      if (prev && /LABEL|P|SPAN|DIV/.test(prev.tagName)) {
        const clone = prev.cloneNode(true);
        clone.querySelectorAll?.("input,select,textarea,button")?.forEach((n) => n.remove());
        const t = (clone.innerText || clone.textContent || "").replace(/\s+/g, " ").trim();
        if (t && t.length < 80) return t.slice(0, 160);
      }
    }
    return "";
  }

  /**
   * Rich accessible-name extraction for form plugins + ordinary HTML.
   */
  function describeLabels(el) {
    const out = {
      labelFor: "",
      wrappingLabel: "",
      ariaLabelledBy: "",
      ariaLabel: "",
      placeholder: "",
      legend: "",
      nameAttr: "",
      idAttr: "",
      accessibleName: "",
      label: "",
    };

    if (!(el instanceof Element)) return out;

    out.idAttr = (el.id || "").trim();
    out.nameAttr = (el.getAttribute("name") || "").trim();
    out.placeholder = (el.getAttribute("placeholder") || "").trim();
    out.ariaLabel = (el.getAttribute("aria-label") || "").trim();
    out.ariaLabelledBy = resolveAriaLabelledBy(el);
    out.legend = nearbyLegend(el);

    if (out.idAttr) {
      try {
        const lab = document.querySelector(`label[for="${CSS.escape(out.idAttr)}"]`);
        if (lab) {
          out.labelFor = (lab.innerText || lab.textContent || "").replace(/\s+/g, " ").trim();
        }
      } catch (_) {
        /* ignore */
      }
    }

    const wrapped = el.closest("label");
    if (wrapped) {
      const clone = wrapped.cloneNode(true);
      clone.querySelectorAll("input, select, textarea, button").forEach((n) => n.remove());
      out.wrappingLabel = (clone.innerText || clone.textContent || "").replace(/\s+/g, " ").trim();
    }

    const candidates = [
      out.labelFor,
      out.wrappingLabel,
      out.ariaLabelledBy,
      out.ariaLabel,
      out.placeholder,
      out.legend,
      out.nameAttr,
      out.idAttr,
    ].filter(Boolean);

    out.accessibleName = (candidates[0] || "").slice(0, 160);
    out.label = (out.labelFor || out.wrappingLabel || out.accessibleName || "").slice(0, 160);
    return out;
  }

  function controlRole(el) {
    const explicit = (el.getAttribute("role") || "").trim().toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    if (tag === "button") return "button";
    if (tag === "a") return "link";
    if (tag === "input") {
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "submit" || type === "button" || type === "reset" || type === "image") return "button";
      if (type === "search") return "searchbox";
      if (type === "range") return "slider";
      return "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return tag;
  }

  function inferPurpose(el, labels) {
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    const role = controlRole(el);
    const tag = el.tagName.toLowerCase();
    const blob = [
      labels.accessibleName,
      labels.label,
      labels.placeholder,
      labels.nameAttr,
      labels.idAttr,
      labels.legend,
      type,
      role,
      tag,
      el.className || "",
    ]
      .join(" ")
      .toLowerCase();

    if (type === "email") return "email";
    if (type === "tel") return "phone";
    if (type === "password") return "password";
    if (type === "search") return "search";
    if (type === "checkbox" || role === "checkbox") {
      if (PURPOSE_PATTERNS.find(([p, re]) => p === "consent" && re.test(blob))) return "consent";
      return "checkbox";
    }
    if (type === "radio" || role === "radio") return "radio";
    if (type === "submit" || type === "button" || tag === "button" || role === "button") {
      if (/search/.test(blob)) return "search-submit";
      if (/subscribe|newsletter|sign[- ]?up/.test(blob)) return "subscribe";
      return "submit";
    }
    if (tag === "textarea") return "message";

    for (const [purpose, re] of PURPOSE_PATTERNS) {
      if (re.test(blob)) return purpose;
    }
    if (labels.nameAttr) return slugify(labels.nameAttr, "field");
    if (labels.idAttr) return slugify(labels.idAttr, "field");
    return slugify(labels.accessibleName || type || tag, "field");
  }

  function inferFormKind(form, labelsBlob) {
    const blob = String(labelsBlob || "").toLowerCase();
    const action = String(form.getAttribute("action") || form.action || "").toLowerCase();
    const id = String(form.id || "").toLowerCase();
    const name = String(form.getAttribute("name") || "").toLowerCase();
    const cls = String(form.className || "").toLowerCase();
    const role = (form.getAttribute("role") || "").toLowerCase();
    const combined = `${blob} ${action} ${id} ${name} ${cls} ${role}`;

    if (
      role === "search" ||
      /\bsearch\b/.test(combined) ||
      /woocommerce-product-search|search-form|wp-block-search/.test(combined)
    ) {
      return "search";
    }
    if (
      /\b(log[- ]?in|sign[- ]?in|password|username|account)\b/.test(combined) &&
      /password/.test(combined)
    ) {
      return "login";
    }
    if (
      /\b(newsletter|subscribe|mailing[- ]?list|mailchimp|klaviyo|mc4wp)\b/.test(combined) ||
      /newsletter|subscribe/.test(id + name + cls)
    ) {
      return "newsletter";
    }
    // Footer Gravity Forms / signup often sit in footer
    if (form.closest("footer, [role='contentinfo']") && /\b(email|subscribe|sign[- ]?up)\b/.test(combined)) {
      return "footer-signup";
    }
    if (
      /\b(contact|enquiry|inquiry|get[- ]?in[- ]?touch|wpcf7|wpforms|elementor-form|fluentform|gform)\b/.test(
        combined
      ) ||
      form.classList?.contains("wpcf7-form") ||
      form.classList?.contains("wpforms-form") ||
      form.classList?.contains("elementor-form") ||
      form.id?.startsWith?.("gform_")
    ) {
      return "contact";
    }
    // Heuristic: forms with message/textarea + email look like contact
    if (/\b(message|comment|enquiry|inquiry)\b/.test(combined) && /\bemail\b/.test(combined)) {
      return "contact";
    }
    return "form";
  }

  function formAccessibleName(form) {
    const labelled = describeLabels(form);
    if (labelled.accessibleName) return labelled.accessibleName;
    const heading = form.querySelector("h1, h2, h3, h4, legend, .elementor-heading-title");
    if (heading) {
      const t = (heading.innerText || "").replace(/\s+/g, " ").trim();
      if (t) return t.slice(0, 160);
    }
    return (form.getAttribute("name") || form.id || "form").slice(0, 160);
  }

  function buildFormKey(form, kind, index) {
    const id = slugify(form.id || "", "");
    const name = slugify(form.getAttribute("name") || "", "");
    const actionPath = (() => {
      try {
        const u = new URL(form.action || location.href, location.href);
        return slugify(u.pathname.split("/").filter(Boolean).slice(-2).join("-"), "");
      } catch (_) {
        return "";
      }
    })();
    if (kind === "contact") return id || name || "contact-form";
    if (kind === "newsletter") return id || name || "newsletter-form";
    if (kind === "search") return id || name || "search-form";
    if (kind === "login") return id || name || "login-form";
    if (kind === "footer-signup") return id || name || "footer-signup-form";
    return id || name || actionPath || `form-${index + 1}`;
  }

  function buildFieldKey(formKey, purpose, labels, type) {
    const stable =
      purpose ||
      slugify(labels.nameAttr || labels.idAttr || labels.accessibleName || type || "field", "field");
    return `${formKey || "page"}.${stable}`;
  }

  function readRawValue(el) {
    if (!(el instanceof Element)) return "";
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    if (type === "password") return el.value ? "••••••" : "";
    if (el.isContentEditable) return String(el.textContent || "");
    if (el.tagName === "SELECT" || el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      return String(el.value ?? "");
    }
    return "";
  }

  function readControlState(el) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    const role = controlRole(el);
    const isPassword = type === "password";
    const raw = isPassword ? (el.value || "") : readRawValue(el);
    const displayValue = isPassword ? (raw ? "••••••" : "") : raw;
    const checked =
      type === "checkbox" || type === "radio" || role === "checkbox" || role === "radio" || role === "switch"
        ? Boolean(el.checked)
        : false;

    let selectedValue = "";
    let selectedText = "";
    let options = undefined;
    if (tag === "select") {
      selectedValue = String(el.value ?? "");
      const opt = el.selectedOptions?.[0];
      selectedText = opt ? String(opt.text || "").trim() : "";
      options = Array.from(el.options || [])
        .slice(0, 40)
        .map((o) => ({ value: o.value, label: String(o.text || "").trim() }));
    }

    let validationMessage = "";
    try {
      validationMessage = String(el.validationMessage || "");
    } catch (_) {
      validationMessage = "";
    }

    const invalid =
      el.getAttribute("aria-invalid") === "true" ||
      el.classList?.contains("error") ||
      el.classList?.contains("invalid") ||
      el.classList?.contains("wpcf7-not-valid") ||
      (typeof el.checkValidity === "function" && el.value !== "" && !el.checkValidity());

    const isFilled =
      type === "checkbox" || type === "radio"
        ? checked
        : tag === "select"
          ? Boolean(selectedValue)
          : Boolean(String(raw || "").trim());

    return {
      value: displayValue,
      valueLength: isPassword ? (raw ? raw.length : 0) : String(raw || "").length,
      isFilled,
      required: Boolean(el.required) || el.getAttribute("aria-required") === "true",
      disabled: Boolean(el.disabled) || el.getAttribute("aria-disabled") === "true",
      readonly: Boolean(el.readOnly) || el.getAttribute("aria-readonly") === "true",
      invalid: Boolean(invalid),
      validationMessage: validationMessage.slice(0, 200),
      checked,
      selected: el.getAttribute("aria-selected") === "true" || (tag === "option" && Boolean(el.selected)),
      selectedValue: tag === "select" ? selectedValue : undefined,
      selectedText: tag === "select" ? selectedText : undefined,
      options,
      autocomplete: (el.getAttribute("autocomplete") || "").trim() || undefined,
      role,
      tag,
      type: type || undefined,
    };
  }

  function targetMeta(el, fieldKey, formKey, labels) {
    const state = readControlState(el);
    return {
      fieldKey: fieldKey || undefined,
      formKey: formKey || undefined,
      accessibleName: (labels?.accessibleName || "").slice(0, 160) || undefined,
      role: state.role,
      tag: state.tag,
      type: state.type,
    };
  }

  function isTypeableControl(el) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    const role = controlRole(el);
    if (el.isContentEditable) return true;
    if (tag === "textarea") return true;
    if (tag === "select") return false;
    if (tag !== "input") return false;
    if (["checkbox", "radio", "submit", "button", "reset", "image", "file", "hidden", "range", "color"].includes(type)) {
      return false;
    }
    if (role === "checkbox" || role === "radio" || role === "switch" || role === "button") return false;
    return true;
  }

  function isCheckboxLike(el) {
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    const role = controlRole(el);
    return type === "checkbox" || role === "checkbox" || role === "switch";
  }

  function isSelectControl(el) {
    return el.tagName.toLowerCase() === "select" || controlRole(el) === "listbox";
  }

  function actionControlMismatch(actionType, el, meta) {
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    const role = controlRole(el);
    if (actionType === "type" || actionType === "type_ref") {
      if (!isTypeableControl(el)) {
        return {
          ok: false,
          success: false,
          code: "ACTION_CONTROL_TYPE_MISMATCH",
          message: `type_ref cannot be used on a ${type || role || el.tagName.toLowerCase()}.`,
          retryable: true,
          target: meta,
          nextAction: "read_page",
        };
      }
    }
    if (actionType === "select" || actionType === "select_ref") {
      if (!isSelectControl(el)) {
        return {
          ok: false,
          success: false,
          code: "ACTION_CONTROL_TYPE_MISMATCH",
          message: `select_ref cannot be used on a ${type || role || el.tagName.toLowerCase()}.`,
          retryable: true,
          target: meta,
          nextAction: "read_page",
        };
      }
    }
    if (actionType === "setChecked" || actionType === "set_checked_ref") {
      if (!isCheckboxLike(el) && type !== "radio" && role !== "radio") {
        return {
          ok: false,
          success: false,
          code: "ACTION_CONTROL_TYPE_MISMATCH",
          message: `set_checked_ref cannot be used on a ${type || role || el.tagName.toLowerCase()}.`,
          retryable: true,
          target: meta,
          nextAction: "read_page",
        };
      }
    }
    return null;
  }

  function valuesMatch(expected, actual, el) {
    const type = (el.getAttribute("type") || el.type || "").toLowerCase();
    if (type === "password") {
      return String(actual || "").length === String(expected || "").length && String(expected || "").length > 0
        ? String(el.value || "") === String(expected || "")
        : String(el.value || "") === String(expected || "");
    }
    // Normalize whitespace for textareas
    const a = String(expected ?? "").replace(/\r\n/g, "\n");
    const b = String(actual ?? "").replace(/\r\n/g, "\n");
    return a === b;
  }

  function setNativeValue(el, value) {
    const tag = el.tagName;
    const proto =
      tag === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : tag === "SELECT"
          ? window.HTMLSelectElement.prototype
          : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  }

  function dispatchValueEvents(el, { blur = false } = {}) {
    el.dispatchEvent(new Event("focus", { bubbles: true }));
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (blur) {
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    }
  }

  window.__PN_FORM_SEMANTICS = {
    slugify,
    describeLabels,
    controlRole,
    inferPurpose,
    inferFormKind,
    formAccessibleName,
    buildFormKey,
    buildFieldKey,
    readRawValue,
    readControlState,
    targetMeta,
    isTypeableControl,
    isCheckboxLike,
    isSelectControl,
    actionControlMismatch,
    valuesMatch,
    setNativeValue,
    dispatchValueEvents,
  };
})();
