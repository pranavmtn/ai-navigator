import { BaseHandler } from "../dispatcher/BaseHandler.js";
import { Screenshot } from "../protocol/Actions.js";

const ACTIONS = Object.values(Screenshot);

export class ScreenshotHandler extends BaseHandler {
  canHandle(action) {
    return ACTIONS.includes(action);
  }

  async execute(command) {
    return { success: true, message: "Not implemented" };
  }
}
