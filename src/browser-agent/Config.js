/**
 * Browser Agent configuration constants.
 * All timings in milliseconds.
 *
 * Protocol-level constants (version, capabilities, actions) live in ./protocol/.
 */
export const Config = Object.freeze({
  /** WebSocket server URL — Browser Gateway default */
  WS_URL: "ws://localhost:8080/ws",

  /** Heartbeat ping interval */
  HEARTBEAT_INTERVAL_MS: 20_000,

  /** Max time to wait for heartbeat_ack before forcing reconnect */
  HEARTBEAT_TIMEOUT_MS: 60_000,

  /** Exponential backoff delays for reconnection attempts */
  RECONNECT_DELAYS: [1000, 2000, 5000, 10000, 30000],

  /**
   * Developer debug mode — mirrors gateway DEBUG_BROWSER_AGENT.
   * Prints every protocol message + timings.
   */
  DEBUG_BROWSER_AGENT: true,
});
