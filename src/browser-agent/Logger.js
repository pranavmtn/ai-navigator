/**
 * Prefixed logger for the Browser Agent subsystem.
 * Set DEBUG_BROWSER_AGENT=true in Config (or chrome.storage) for protocol dumps.
 */

const PREFIX = "[BrowserAgent]";

let _debug = false;

export const Logger = {
  setDebug(enabled) {
    _debug = Boolean(enabled);
  },

  isDebug() {
    return _debug;
  },

  info(...args) {
    console.log(PREFIX, ...args);
  },

  warn(...args) {
    console.warn(PREFIX, ...args);
  },

  error(...args) {
    console.error(PREFIX, ...args);
  },

  debug(...args) {
    if (_debug) {
      console.debug(PREFIX, "[DEBUG]", ...args);
    }
  },

  /** Lifecycle helpers required by the QA gateway integration. */
  connected(url) {
    console.log(PREFIX, "WebSocket Connected", url || "");
  },

  registered(info) {
    console.log(PREFIX, "Agent Registered", info?.agentId || info);
  },

  heartbeatSent() {
    console.log(PREFIX, "Heartbeat Sent");
  },

  commandReceived(action, commandId) {
    console.log(PREFIX, "Command Received", action, commandId || "");
  },

  commandExecuted(action, ms) {
    console.log(PREFIX, "Command Executed", action, ms != null ? `${ms}ms` : "");
  },

  responseSent(commandId) {
    console.log(PREFIX, "Response Sent", commandId || "");
  },

  closed(code, reason) {
    console.log(PREFIX, "WebSocket Closed", code ?? "", reason || "");
  },

  protocolIn(raw) {
    if (_debug) console.debug(PREFIX, "Incoming JSON", raw);
  },

  protocolOut(raw) {
    if (_debug) console.debug(PREFIX, "Outgoing JSON", raw);
  },
};
