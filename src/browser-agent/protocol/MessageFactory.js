/**
 * Factory functions for protocol messages.
 *
 * Speaks the Browser Gateway wire format used by QA-sub-agent:
 *   register  → { event: "agent:register", data: {...} }
 *   heartbeat → { event: "agent:heartbeat", data: {...} }
 *   result    → { event: "command:result", commandId, data }
 *   error     → { event: "command:error", commandId, errorCode, message }
 */

import { PROTOCOL_VERSION } from "./ProtocolVersion.js";

function stamp() {
  return {
    protocolVersion: PROTOCOL_VERSION,
    timestamp: new Date().toISOString(),
  };
}

/**
 * @param {object} agentInfo
 */
export function createRegister(agentInfo) {
  return {
    event: "agent:register",
    ...stamp(),
    data: {
      agentId: agentInfo.agentId,
      agentType: agentInfo.agentType || "chrome_extension",
      hostname: agentInfo.hostname || "chrome-extension",
      label: agentInfo.label || agentInfo.displayName || agentInfo.hostname || "",
      displayName: agentInfo.displayName || agentInfo.label || agentInfo.hostname || "",
      browser: agentInfo.browser || "chrome",
      browserVersion: agentInfo.browserVersion || agentInfo.version || "",
      extensionVersion: agentInfo.extensionVersion || agentInfo.version || "",
      protocolVersion: agentInfo.protocolVersion || PROTOCOL_VERSION,
      platform: agentInfo.platform || "",
      capabilities: agentInfo.capabilities || [],
    },
  };
}

export function createHeartbeat(agentId) {
  return {
    event: "agent:heartbeat",
    ...stamp(),
    data: { agentId },
  };
}

/**
 * @param {string} commandId
 * @param {boolean} success
 * @param {object} [data]
 */
export function createResult(commandId, success, data = {}) {
  if (!success) {
    return createError(commandId, "HANDLER_FAILED", data?.message || "failed");
  }
  return {
    event: "command:result",
    commandId,
    data,
    ...stamp(),
  };
}

/**
 * @param {string} commandId
 * @param {string} code
 * @param {string} message
 * @param {object} [extra]
 */
export function createError(commandId, code, message, extra = {}) {
  return {
    event: "command:error",
    commandId,
    errorCode: code,
    message,
    ...extra,
    ...stamp(),
  };
}

// Legacy helpers kept for internal tests
export function createHeartbeatAck() {
  return { event: "heartbeat_ack", ...stamp() };
}

export function createCommand(id, action, params = {}) {
  return {
    commandId: id,
    action,
    params,
    ...stamp(),
  };
}
