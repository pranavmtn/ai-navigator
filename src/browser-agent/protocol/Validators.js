/**
 * Message validators. Return { valid: true } or { valid: false, error: { code, message } }.
 */

import { PROTOCOL_VERSION } from "./ProtocolVersion.js";
import { ALL_ACTIONS } from "./Actions.js";
import { Errors } from "./Errors.js";

function ok() {
  return { valid: true };
}
function fail(code, message) {
  return { valid: false, error: { code, message } };
}

/**
 * Validate an incoming command message.
 */
export function validateCommand(msg) {
  if (!msg || typeof msg !== "object") return fail(Errors.INVALID_COMMAND, "Message must be an object");
  const id = msg.id || msg.commandId;
  if (!id) return fail(Errors.INVALID_COMMAND, "Missing command id");
  if (!msg.action) return fail(Errors.INVALID_COMMAND, "Missing action field");
  if (!ALL_ACTIONS.has(msg.action)) return fail(Errors.UNKNOWN_ACTION, `Unknown action: ${msg.action}`);
  if (msg.params !== undefined && typeof msg.params !== "object") return fail(Errors.INVALID_PARAMS, "params must be an object");
  // Normalise for handlers
  msg.id = id;
  msg.commandId = id;
  return ok();
}

/**
 * Validate a result/response message.
 */
export function validateResponse(msg) {
  if (!msg || typeof msg !== "object") return fail(Errors.INVALID_COMMAND, "Response must be an object");
  if (!msg.id) return fail(Errors.INVALID_COMMAND, "Missing response id");
  if (typeof msg.success !== "boolean") return fail(Errors.INVALID_COMMAND, "Missing success field");
  return ok();
}

/**
 * Validate a registration message.
 */
export function validateRegistration(msg) {
  if (!msg || typeof msg !== "object") return fail(Errors.INVALID_COMMAND, "Message must be an object");
  if (msg.type !== "register") return fail(Errors.INVALID_COMMAND, "type must be 'register'");
  if (!msg.agent || !msg.agent.agentId) return fail(Errors.INVALID_COMMAND, "Missing agent.agentId");
  return ok();
}

/**
 * Validate a heartbeat message.
 */
export function validateHeartbeat(msg) {
  if (!msg || typeof msg !== "object") return fail(Errors.INVALID_COMMAND, "Message must be an object");
  if (msg.type !== "heartbeat" && msg.type !== "heartbeat_ack") return fail(Errors.INVALID_COMMAND, "type must be heartbeat or heartbeat_ack");
  return ok();
}
