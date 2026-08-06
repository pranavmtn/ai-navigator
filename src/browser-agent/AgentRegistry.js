/**
 * Manages agent identity persistence.
 * The agentId is generated once and stored in chrome.storage.local.
 */

import { PROTOCOL_VERSION } from "./protocol/ProtocolVersion.js";
import { Capabilities } from "./protocol/Capabilities.js";

const STORAGE_KEY = "browser_agent_id";

/**
 * Retrieve the existing agentId or create and persist a new one.
 * @returns {Promise<string>}
 */
export async function getOrCreateAgentId() {
  const data = await chrome.storage.local.get([STORAGE_KEY]);
  if (data[STORAGE_KEY]) {
    return data[STORAGE_KEY];
  }
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ [STORAGE_KEY]: id });
  return id;
}

/**
 * Build the full agent info payload used during registration.
 * @returns {Promise<object>}
 */
export async function getAgentInfo() {
  const agentId = await getOrCreateAgentId();
  const manifest = chrome.runtime.getManifest();
  const stored = await chrome.storage.local.get(["agentLabel"]);
  const label = String(stored.agentLabel || "").trim();
  // Do NOT fall back to navigator.platform (shows as "MacIntel"/"Win32" in QA UI).
  // Unnamed agents use a clear placeholder until the user sets Agent display name.
  const hostname = label || "Unnamed Chrome";
  return {
    agentId,
    agentType: "chrome_extension",
    hostname,
    label: hostname,
    displayName: hostname,
    browser: "chrome",
    browserVersion: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] || "",
    version: manifest.version || "unknown",
    extensionVersion: manifest.version || "unknown",
    platform: navigator.platform || navigator.userAgent,
    capabilities: [
      Capabilities.TABS,
      Capabilities.DOM,
      Capabilities.SCREENSHOT,
      Capabilities.STORAGE,
      "screenshots",
      "dom_extraction",
      "js_execution",
      Capabilities.SEMANTIC_PAGE_SNAPSHOT,
      Capabilities.REF_ACTIONS,
      Capabilities.FINAL_PROOF,
      Capabilities.DOM_FIRST_AUTOMATION,
      Capabilities.MOUSE_REF_ACTIONS,
      Capabilities.DEBUGGER_API,
      Capabilities.CONSOLE_INSPECTION,
      Capabilities.NETWORK_INSPECTION,
      Capabilities.FULL_PAGE_CAPTURE,
    ],
    protocolVersion: PROTOCOL_VERSION,
  };
}
