import { BaseHandler } from "../dispatcher/BaseHandler.js";
import { Storage } from "../protocol/Actions.js";

const ACTIONS = Object.values(Storage);

export class StorageHandler extends BaseHandler {
  canHandle(action) {
    return ACTIONS.includes(action);
  }

  async execute(command) {
    return { success: true, message: "Not implemented" };
  }
}
