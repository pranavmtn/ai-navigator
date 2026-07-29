import { BaseHandler } from "../dispatcher/BaseHandler.js";
import { System } from "../protocol/Actions.js";
import { PROTOCOL_VERSION } from "../protocol/ProtocolVersion.js";
import { Logger } from "../Logger.js";

const ACTIONS = Object.values(System);

export class SystemHandler extends BaseHandler {
  canHandle(action) {
    return ACTIONS.includes(action);
  }

  async execute(command) {
    switch (command.action) {
      case System.PING: {
        Logger.info("Received system.ping");
        const stored = await chrome.storage.local.get(["browser_agent_id"]);
        const payload = {
          message: "pong",
          agentType: "chrome_extension",
          agentId: stored.browser_agent_id || "",
          timestamp: new Date().toISOString(),
          agentTime: new Date().toISOString(),
          protocolVersion: PROTOCOL_VERSION,
        };
        Logger.info("Sending pong");
        return payload;
      }

      default:
        return { success: false, message: "Unknown system action" };
    }
  }
}
