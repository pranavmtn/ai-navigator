/**
 * Browser Agent Runtime — entry point.
 *
 * Exports the singleton but does NOT auto-start unless the user previously
 * clicked Connect (agentWantConnected=true). Disconnect clears that flag so
 * the service worker will not reconnect on wake.
 */

import { BrowserAgent } from "./BrowserAgent.js";
import { withGatewayToken } from "./gatewayAuth.js";

export const agent = new BrowserAgent();

/** Canonical production Gateway URL (extension Settings pre-fills this). */
export const DEFAULT_GATEWAY_WS_URL =
  "wss://sub-agent-system-production-e8c5.up.railway.app/ws";

/** Resolve WS URL + secret from storage, then connect. */
export async function startAgentFromStorage(overrideUrl) {
  const stored = await chrome.storage.local.get(["wsUrl", "gatewaySecret"]);
  let url = String(overrideUrl || stored.wsUrl || "").trim() || DEFAULT_GATEWAY_WS_URL;
  // Migrate old localhost defaults to Railway
  if (/localhost:8080|127\.0\.0\.1:8080/i.test(url)) {
    url = DEFAULT_GATEWAY_WS_URL;
    await chrome.storage.local.set({ wsUrl: url });
  }
  const secret = String(stored.gatewaySecret || "").trim();
  agent.setUrl(withGatewayToken(url, secret));
  await agent.start();
}

// Only auto-reconnect if the user left the agent Connected (not after Disconnect).
(async () => {
  try {
    const { agentWantConnected } = await chrome.storage.local.get(["agentWantConnected"]);
    if (agentWantConnected) {
      await startAgentFromStorage();
    }
  } catch (err) {
    console.warn("[BrowserAgent] auto-connect skipped:", err);
  }
})();
