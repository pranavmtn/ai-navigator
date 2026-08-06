/**
 * Receives command objects, validates, routes to the correct handler,
 * catches errors, and returns a structured result.
 */

import { CommandRegistry } from "./CommandRegistry.js";
import { Logger } from "../Logger.js";
import { Errors } from "../protocol/Errors.js";
import * as MessageFactory from "../protocol/MessageFactory.js";
import * as Validators from "../protocol/Validators.js";

const PREFIX = "[Dispatcher]";

export class CommandDispatcher {
  /**
   * @param {CommandRegistry} registry
   */
  constructor(registry) {
    this._registry = registry;
  }

  /**
   * Dispatch a command to the appropriate handler.
   * @param {object} command - { id, type, action, params }
   * @returns {Promise<object>}
   */
  async dispatch(command) {
    const validation = Validators.validateCommand(command);
    if (!validation.valid) {
      const cid = command?.id || command?.commandId || "unknown";
      return MessageFactory.createError(cid, validation.error.code, validation.error.message);
    }

    const handler = this._registry.resolve(command.action);
    if (!handler) {
      return MessageFactory.createError(
        command.id || command.commandId,
        Errors.UNKNOWN_ACTION,
        `No handler for action: ${command.action}`,
      );
    }

    Logger.info(`${PREFIX} Executing ${command.action}`);
    const t0 = performance.now();
    try {
      const result = await handler.execute(command);
      const ms = Math.round(performance.now() - t0);
      Logger.info(`${PREFIX} Completed ${command.action} in ${ms}ms`);

      // Structured failure from handlers (e.g. STALE_SNAPSHOT) without throwing
      if (result && result.success === false && result.code) {
        return MessageFactory.createError(
          command.id || command.commandId,
          result.code,
          result.message || result.code,
          {
            retryable: result.retryable,
            nextAction: result.nextAction,
            data: result,
          },
        );
      }

      return MessageFactory.createResult(command.id || command.commandId, true, result);
    } catch (err) {
      Logger.error(`${PREFIX} Failed ${command.action}:`, err);
      const code = err?.code || Errors.HANDLER_FAILED;
      return MessageFactory.createError(
        command.id || command.commandId,
        code,
        err?.message || String(err),
        {
          retryable: err?.retryable,
          nextAction: err?.nextAction,
        },
      );
    }
  }
}
