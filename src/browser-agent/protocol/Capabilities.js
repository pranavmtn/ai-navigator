/**
 * Capability identifiers advertised during registration.
 */
export const Capabilities = Object.freeze({
  TABS: "tabs",
  DOM: "dom",
  SCREENSHOT: "screenshot",
  STORAGE: "storage",
  COOKIES: "cookies",
  CONSOLE: "console",
  NETWORK: "network",
  JAVASCRIPT: "javascript",
  FORMS: "forms",
  DOWNLOADS: "downloads",
  // DOM-first automation (v1.4+)
  SEMANTIC_PAGE_SNAPSHOT: "semantic_page_snapshot",
  REF_ACTIONS: "ref_actions",
  FINAL_PROOF: "final_proof",
  DOM_FIRST_AUTOMATION: "dom_first_automation",
  MOUSE_REF_ACTIONS: "mouse_ref_actions",
  // Optional Chrome Debugger API (explicit technical debugging)
  DEBUGGER_API: "debugger_api",
  CONSOLE_INSPECTION: "console_inspection",
  NETWORK_INSPECTION: "network_inspection",
  FULL_PAGE_CAPTURE: "full_page_capture",
});
