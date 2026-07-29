/**
 * Base class for all command handlers.
 * Every handler must extend this and implement canHandle() and execute().
 */
export class BaseHandler {
  /**
   * Return true if this handler owns the given action string.
   * @param {string} action - e.g. "tabs.list"
   * @returns {boolean}
   */
  canHandle(action) {
    return false;
  }

  /**
   * Execute the command and return a result object.
   * @param {object} command - { id, action, params }
   * @returns {Promise<{success: boolean, data?: any, message?: string}>}
   */
  async execute(command) {
    return { success: false, message: "Not implemented" };
  }
}
