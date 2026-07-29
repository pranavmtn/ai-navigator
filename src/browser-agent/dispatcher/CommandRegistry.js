/**
 * Maps action prefixes to handler instances.
 * Handlers are matched by prefix (e.g. "tabs.*" → TabsHandler).
 */
export class CommandRegistry {
  constructor() {
    /** @type {Array<import('./BaseHandler.js').BaseHandler>} */
    this._handlers = [];
  }

  /**
   * Register a handler instance.
   * @param {import('./BaseHandler.js').BaseHandler} handler
   */
  register(handler) {
    this._handlers.push(handler);
  }

  /**
   * Find the handler that can handle the given action.
   * @param {string} action
   * @returns {import('./BaseHandler.js').BaseHandler | null}
   */
  resolve(action) {
    for (const handler of this._handlers) {
      if (handler.canHandle(action)) return handler;
    }
    return null;
  }
}
