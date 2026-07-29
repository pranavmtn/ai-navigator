import { BaseHandler } from "../dispatcher/BaseHandler.js";
import { Tabs } from "../protocol/Actions.js";

const ACTIONS = Object.values(Tabs);

export class TabsHandler extends BaseHandler {
  canHandle(action) {
    return ACTIONS.includes(action);
  }

  async execute(command) {
    return { success: true, message: "Not implemented" };
  }
}
