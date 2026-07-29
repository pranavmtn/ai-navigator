/**
 * Lifecycle event constants emitted by the agent runtime.
 */
export const Events = Object.freeze({
  CONNECTED: "connected",
  DISCONNECTED: "disconnected",
  REGISTERED: "registered",
  HEARTBEAT: "heartbeat",
  COMMAND_RECEIVED: "command_received",
  COMMAND_EXECUTE: "command_execute",
  COMMAND_RESULT: "command_result",
  COMMAND_COMPLETED: "command_completed",
  ERROR: "error",
});
