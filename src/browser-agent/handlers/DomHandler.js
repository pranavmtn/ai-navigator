import { BaseHandler } from "../dispatcher/BaseHandler.js";
import { Dom } from "../protocol/Actions.js";

const ACTIONS = Object.values(Dom);

export class DomHandler extends BaseHandler {
  canHandle(action) {
    return ACTIONS.includes(action);
  }

  async execute(command) {
    return { success: true, message: "Not implemented" };
  }
}
