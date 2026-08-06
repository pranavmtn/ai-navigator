/**
 * Lightweight harness for DOM-first planner step normalisation expectations.
 * Run: node tests/dom-first-normalize.test.js  (from QA-sub-agent after mirroring logic)
 *
 * This file lives in the extension repo as documentation of the expected
 * action set. The Python _normalize_steps in browser_gateway_test_planner_agent.py
 * is the source of truth for remote plans.
 */

const ALLOWED = new Set([
  "type",
  "click",
  "fill_form",
  "add_to_cart",
  "execute_js",
  "screenshot",
  "navigate_back",
  "navigate_forward",
  "reload",
  "open_url",
  "scroll",
  "set_viewport",
  "read_page",
  "click_ref",
  "double_click_ref",
  "hover_ref",
  "type_ref",
  "clear_ref",
  "select_ref",
  "set_checked_ref",
  "press_key",
  "scroll_ref",
  "wait_for_page",
  "capture_proof",
  "mouse_move_ref",
  "mouse_click_ref",
  "mouse_double_click_ref",
  "mouse_hover_ref",
  "start_debug_session",
  "get_console_logs",
  "get_network_logs",
  "get_javascript_errors",
  "capture_full_page",
  "stop_debug_session",
]);

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

assert(ALLOWED.has("read_page"), "read_page must be allowed");
assert(ALLOWED.has("capture_proof"), "capture_proof must be allowed");
assert(ALLOWED.has("click_ref"), "click_ref must be allowed");
assert(ALLOWED.has("set_checked_ref"), "set_checked_ref must be allowed");
assert(ALLOWED.has("screenshot"), "legacy screenshot must remain");

const samplePlan = [
  { action: "read_page", reason: "observe" },
  {
    action: "type_ref",
    snapshotId: "snapshot-1",
    ref: "e3",
    text: "a@b.com",
  },
  { action: "click_ref", snapshotId: "snapshot-1", ref: "e9" },
  { action: "wait_for_page" },
  { action: "read_page", reason: "verify" },
  {
    action: "capture_proof",
    purpose: "final_confirmation",
    status: "passed",
    summary: "ok",
  },
];

for (const step of samplePlan) {
  assert(ALLOWED.has(step.action), `unexpected action ${step.action}`);
}

const midScreenshots = samplePlan.filter((s) => s.action === "screenshot");
assert(midScreenshots.length === 0, "normal plan must not use mid-run screenshots");
assert(
  samplePlan.filter((s) => s.action === "capture_proof").length === 1,
  "exactly one capture_proof expected",
);

console.log("dom-first normalize harness: OK");
