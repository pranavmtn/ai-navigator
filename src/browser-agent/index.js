/**
 * Browser Agent Runtime — entry point.
 *
 * Exports the singleton but does NOT auto-start.
 * Call `agent.start()` when a backend server is available.
 *
 *   import { agent } from "./src/browser-agent/index.js";
 *   agent.events.on("command_received", (cmd) => { ... });
 *   agent.start(); // connect when ready
 */

import { BrowserAgent } from "./BrowserAgent.js";

export const agent = new BrowserAgent();

// Auto-connect to Browser Gateway when the service worker loads.
// Gateway default: ws://localhost:8080/ws
agent.start();
