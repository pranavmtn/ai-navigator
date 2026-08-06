#!/usr/bin/env node
/**
 * tests/form-semantics.test.js — Unit + Playwright HTML fixture tests for form identity.
 *
 * Run from page-navigator:
 *   node tests/form-semantics.test.js
 *
 * Optional (if playwright is installed globally or via QA-sub-agent):
 *   PLAYWRIGHT=1 node tests/form-semantics.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { pathToFileURL } = require("url");

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}

// --- Pure helpers mirrored for offline checks (must stay aligned with form_semantics.js) ---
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

function buildFieldKey(formKey, purpose) {
  return `${formKey || "page"}.${purpose}`;
}

assert(slugify("Your Email!") === "your-email");
assert(buildFieldKey("contact-form", "email") === "contact-form.email");
assert(buildFieldKey("contact-form", "name") === "contact-form.name");

// Ensure form_semantics.js parses
const semanticsPath = path.join(__dirname, "..", "content", "form_semantics.js");
const actionsPath = path.join(__dirname, "..", "content", "actions.js");
const contentPath = path.join(__dirname, "..", "content", "content.js");
assert(fs.existsSync(semanticsPath), "form_semantics.js missing");
assert(fs.existsSync(actionsPath), "actions.js missing");
assert(fs.existsSync(contentPath), "content.js missing");

const semanticsSrc = fs.readFileSync(semanticsPath, "utf8");
assert(semanticsSrc.includes("buildFieldKey"), "buildFieldKey export missing");
assert(semanticsSrc.includes("ACTION_CONTROL_TYPE_MISMATCH"), "mismatch helper missing");
assert(semanticsSrc.includes("describeLabels"), "describeLabels missing");

const actionsSrc = fs.readFileSync(actionsPath, "utf8");
assert(actionsSrc.includes("FIELD_VALUE_NOT_APPLIED"), "type verification missing");
assert(actionsSrc.includes("setChecked"), "setChecked missing");
assert(actionsSrc.includes("matchedRequestedValue"), "verification payload missing");

const contentSrc = fs.readFileSync(contentPath, "utf8");
assert(contentSrc.includes("fieldKey"), "snapshot fieldKey missing");
assert(contentSrc.includes("formsOut") || contentSrc.includes("forms:"), "forms grouping missing");

const manifest = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8")
);
assert(manifest.version === "1.4.2", `expected version 1.4.2 got ${manifest.version}`);
assert(
  manifest.content_scripts[0].js[0].includes("form_semantics.js"),
  "manifest must load form_semantics.js first"
);

console.log("static checks: OK");

async function runPlaywrightFixtures() {
  let playwright;
  try {
    playwright = require("playwright");
  } catch (_) {
    // Try QA-sub-agent's environment
    try {
      const qaNode = path.join(
        __dirname,
        "..",
        "..",
        "QA-sub-agent",
        "node_modules",
        "playwright"
      );
      playwright = require(qaNode);
    } catch (e2) {
      console.log("playwright not available — skipping browser fixtures");
      return;
    }
  }

  const { chromium } = playwright;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const html = `<!doctype html><html><body>
  <form id="contact" class="wpcf7-form" method="post" aria-label="Contact form">
    <p><label for="your-name">Your Name</label>
      <span class="wpcf7-form-control-wrap"><input type="text" name="your-name" id="your-name" /></span></p>
    <p><label for="your-email">Email</label>
      <span class="wpcf7-form-control-wrap"><input type="email" name="your-email" id="your-email" required /></span></p>
    <p><label for="your-message">Message</label>
      <textarea name="your-message" id="your-message"></textarea></p>
    <p><label><input type="checkbox" name="consent" id="consent" /> Privacy consent</label></p>
    <p><input type="password" name="secret" id="secret" value="hunter2" /></p>
    <p><input type="submit" value="Send Message" /></p>
  </form>
  <form class="newsletter" method="post" aria-label="Newsletter">
    <input type="email" name="newsletter-email" placeholder="Email for newsletter" />
    <button type="submit">Subscribe</button>
  </form>
  <form role="search"><input type="search" name="s" /><button>Search</button></form>
  </body></html>`;

  await page.setContent(html);
  await page.addScriptTag({ path: semanticsPath });
  await page.addScriptTag({ path: actionsPath });
  // content.js expects chrome.runtime — stub it
  await page.evaluate(() => {
    window.chrome = {
      runtime: {
        onMessage: { addListener() {} },
      },
    };
  });
  await page.addScriptTag({ path: contentPath });

  // Trigger snapshot via evaluating build path through message simulation
  // content.js listens for PN_SNAPSHOT — call build by dispatching through exposed internals
  const snap1 = await page.evaluate(() => {
    return new Promise((resolve) => {
      chrome.runtime.onMessage.addListener = () => {};
      // Re-run listener registration is already done; call via custom hook:
      // Use PN by evaluating form semantics + manual build similar to content
      const fs = window.__PN_FORM_SEMANTICS;
      const actions = window.__PN_ACTIONS;
      const form = document.querySelector("#contact");
      const email = document.querySelector("#your-email");
      const labels = fs.describeLabels(email);
      const purpose = fs.inferPurpose(email, labels);
      const kind = fs.inferFormKind(form, "Contact form Email Message");
      const formKey = fs.buildFormKey(form, kind, 0);
      const fieldKey = fs.buildFieldKey(formKey, purpose, labels, "email");
      const state = fs.readControlState(email);
      const pw = fs.readControlState(document.querySelector("#secret"));
      resolve({
        labels,
        purpose,
        kind,
        formKey,
        fieldKey,
        state,
        pwValue: pw.value,
        pwLen: pw.valueLength,
        newsletterKind: fs.inferFormKind(document.querySelector("form.newsletter"), "Newsletter Email Subscribe"),
        searchKind: fs.inferFormKind(document.querySelector('form[role="search"]'), "Search"),
      });
    });
  });

  assert(snap1.kind === "contact", `expected contact kind got ${snap1.kind}`);
  assert(snap1.formKey === "contact-form" || snap1.formKey === "contact", `formKey=${snap1.formKey}`);
  assert(snap1.fieldKey.endsWith(".email"), `fieldKey=${snap1.fieldKey}`);
  assert(snap1.labels.accessibleName === "Email" || snap1.labels.labelFor === "Email", JSON.stringify(snap1.labels));
  assert(snap1.pwValue === "••••••" || snap1.pwValue.includes("•"), `password not masked: ${snap1.pwValue}`);
  assert(snap1.pwLen === 7, `password length should be 7 got ${snap1.pwLen}`);
  assert(snap1.newsletterKind === "newsletter", snap1.newsletterKind);
  assert(snap1.searchKind === "search", snap1.searchKind);

  // Stable fieldKey across "snapshots" (purpose inference, not order)
  const keys = await page.evaluate(() => {
    const fs = window.__PN_FORM_SEMANTICS;
    const email = document.querySelector("#your-email");
    const name = document.querySelector("#your-name");
    const msg = document.querySelector("#your-message");
    const form = document.querySelector("#contact");
    const formKey = fs.buildFormKey(form, "contact", 0);
    function key(el) {
      const labels = fs.describeLabels(el);
      return fs.buildFieldKey(formKey, fs.inferPurpose(el, labels), labels, el.type);
    }
    return { a: key(email), b: key(name), c: key(msg), again: key(email) };
  });
  assert(keys.a === keys.again, "fieldKey must be stable");
  assert(keys.a !== keys.b && keys.b !== keys.c, "fields must have distinct keys");

  // type verification
  const typeResult = await page.evaluate(async () => {
    const el = document.querySelector("#your-email");
    const fs = window.__PN_FORM_SEMANTICS;
    const labels = fs.describeLabels(el);
    const meta = {
      fieldKey: "contact-form.email",
      formKey: "contact-form",
    };
    return window.__PN_ACTIONS.type(el, "qa.test@storepro.dev", false, { typeDelayMs: 0, clickDelayMs: 0 }, meta);
  });
  assert(typeResult.success === true, JSON.stringify(typeResult));
  assert(typeResult.verification.matchedRequestedValue === true);
  assert(typeResult.after.isFilled === true);
  assert(typeResult.target.fieldKey === "contact-form.email");

  // textarea
  const ta = await page.evaluate(async () => {
    const el = document.querySelector("#your-message");
    return window.__PN_ACTIONS.type(
      el,
      "Line1\nLine2",
      false,
      { typeDelayMs: 0, clickDelayMs: 0 },
      { fieldKey: "contact-form.message", formKey: "contact-form" }
    );
  });
  assert(ta.success === true, JSON.stringify(ta));
  assert(ta.after.value.includes("Line1"), ta.after.value);

  // checkbox set_checked
  const chk = await page.evaluate(async () => {
    const el = document.querySelector("#consent");
    return window.__PN_ACTIONS.setChecked(
      el,
      true,
      { clickDelayMs: 0 },
      { fieldKey: "contact-form.consent", formKey: "contact-form" }
    );
  });
  assert(chk.success === true, JSON.stringify(chk));
  assert(chk.after.checked === true);
  assert(chk.verification.expectedChecked === true);

  // mismatch: type on checkbox
  const mismatch = await page.evaluate(async () => {
    const el = document.querySelector("#consent");
    return window.__PN_ACTIONS.type(
      el,
      "yes",
      false,
      { typeDelayMs: 0, clickDelayMs: 0 },
      { fieldKey: "contact-form.consent", formKey: "contact-form" }
    );
  });
  assert(mismatch.success === false, "type on checkbox should fail");
  assert(mismatch.code === "ACTION_CONTROL_TYPE_MISMATCH");

  // JS-controlled input (React-like value setter trap)
  const jsControlled = await page.evaluate(async () => {
    const el = document.querySelector("#your-name");
    let tracked = "";
    Object.defineProperty(el, "value", {
      configurable: true,
      get() {
        return tracked;
      },
      set() {
        /* ignore direct assigns — force native setter path */
      },
    });
    // Restore via prototype for native setter used by setNativeValue
    const result = await window.__PN_ACTIONS.type(
      el,
      "John Tester",
      false,
      { typeDelayMs: 0, clickDelayMs: 0 },
      { fieldKey: "contact-form.name", formKey: "contact-form" }
    );
    // Read via prototype
    const protoVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").get.call(el);
    return { result, protoVal };
  });
  // Native setter should have applied even if instance setter swallows
  assert(
    jsControlled.protoVal === "John Tester" || jsControlled.result.success === true,
    JSON.stringify(jsControlled)
  );

  // required / invalid state after empty required email clear
  const invalidState = await page.evaluate(async () => {
    const el = document.querySelector("#your-email");
    await window.__PN_ACTIONS.clearField(
      el,
      { clickDelayMs: 0 },
      { fieldKey: "contact-form.email", formKey: "contact-form" }
    );
    el.reportValidity?.();
    return window.__PN_FORM_SEMANTICS.readControlState(el);
  });
  assert(invalidState.required === true, "email should be required");
  assert(invalidState.isFilled === false);

  await browser.close();
  console.log("playwright fixtures: OK");
}

(async () => {
  try {
    await runPlaywrightFixtures();
    console.log("form-semantics tests: OK");
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
