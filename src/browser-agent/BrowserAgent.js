/**
 * Top-level Browser Agent orchestrator (Chrome Extension / AI Navigator).

 * Speaks the QA Browser Gateway protocol on ws://localhost:8080/ws.
 */

import { Config } from "./Config.js";
import { Logger } from "./Logger.js";
import { EventBus } from "./EventBus.js";
import { WebSocketClient } from "./WebSocketClient.js";
import { getAgentInfo } from "./AgentRegistry.js";
import { Events } from "./protocol/Events.js";
import * as MessageFactory from "./protocol/MessageFactory.js";
import { CommandDispatcher } from "./dispatcher/CommandDispatcher.js";
import { CommandRegistry } from "./dispatcher/CommandRegistry.js";
import { TabsHandler } from "./handlers/TabsHandler.js";
import { DomHandler } from "./handlers/DomHandler.js";
import { ScreenshotHandler } from "./handlers/ScreenshotHandler.js";
import { StorageHandler } from "./handlers/StorageHandler.js";
import { SystemHandler } from "./handlers/SystemHandler.js";
import { GatewayHandler } from "./handlers/GatewayHandler.js";

export class BrowserAgent {
  constructor() {
    this.events = new EventBus();
    Logger.setDebug(Config.DEBUG_BROWSER_AGENT);

    this._ws = new WebSocketClient(Config.WS_URL, this.events);
    this._ws.onMessage = (msg) => this._handleMessage(msg);

    this._heartbeatInterval = null;
    this._heartbeatTimeout = null;
    this._registered = false;
    this._agentId = null;
    this._gatewayHandler = new GatewayHandler();

    const registry = new CommandRegistry();
    registry.register(this._gatewayHandler); // gateway open_url / click / …
    registry.register(new TabsHandler());
    registry.register(new DomHandler());
    registry.register(new ScreenshotHandler());
    registry.register(new StorageHandler());
    registry.register(new SystemHandler());
    this._dispatcher = new CommandDispatcher(registry);

    this.events.on("connected", () => this._onConnected());
    this.events.on("disconnected", () => this._onDisconnected());
  }

  /** Last http(s) tab touched by a gateway command (for UI overlay). */
  get lastGatewayTabId() {
    return this._gatewayHandler?.lastTabId ?? null;
  }

  setUrl(url) {
    this._ws.setUrl(url);
  }

  async start() {
    Logger.info("Starting…");
    this._ws.connect();
  }

  stop() {
    Logger.info("Stopping…");
    this._clearHeartbeat();
    try {
      this._gatewayHandler?._debugSession?.stop?.();
    } catch (_) {
      /* ignore */
    }
    this._ws.close();
  }

  send(type, data = {}) {
    this._ws.send({ type, ...data });
  }

  async _onConnected() {
    Logger.connected(Config.WS_URL);
    Logger.info("Registering agent…");
    const agentInfo = await getAgentInfo();
    this._agentId = agentInfo.agentId;
    this._ws.send(MessageFactory.createRegister(agentInfo));
    this._registered = true;
    this.events.emit(Events.REGISTERED, agentInfo);
    Logger.registered(agentInfo);
    this._startHeartbeat();
  }

  _onDisconnected() {
    this._registered = false;
    this._clearHeartbeat();
    try {
      // Detach debugger when the QA WebSocket job ends / drops.
      this._gatewayHandler?._debugSession?.stop?.();
    } catch (_) {
      /* ignore */
    }
  }

  _startHeartbeat() {
    this._clearHeartbeat();
    this._heartbeatInterval = setInterval(() => {
      this._sendHeartbeat();
    }, Config.HEARTBEAT_INTERVAL_MS);
  }

  _sendHeartbeat() {
    if (!this._ws.isConnected) return;
    Logger.heartbeatSent();
    this._ws.send(MessageFactory.createHeartbeat(this._agentId));
    // Always clear the previous ack wait — otherwise stacked timeouts force
    // reconnect every ~60s even when later heartbeats were acknowledged.
    if (this._heartbeatTimeout !== null) {
      clearTimeout(this._heartbeatTimeout);
      this._heartbeatTimeout = null;
    }
    this._heartbeatTimeout = setTimeout(() => {
      this._heartbeatTimeout = null;
      Logger.warn("Heartbeat ack timeout — forcing reconnect");
      this._ws.forceReconnect();
    }, Config.HEARTBEAT_TIMEOUT_MS);
  }

  _clearHeartbeat() {
    if (this._heartbeatInterval !== null) {
      clearInterval(this._heartbeatInterval);
      this._heartbeatInterval = null;
    }
    if (this._heartbeatTimeout !== null) {
      clearTimeout(this._heartbeatTimeout);
      this._heartbeatTimeout = null;
    }
  }

  /**
   * Normalise gateway wire frames into dispatcher command objects.
   * Gateway sends: { commandId, action, params, sessionId, jobId }
   * Legacy sends:  { type: "command", id, action, params }
   */
  _normalizeCommand(msg) {
    if (!msg || typeof msg !== "object") return null;

    if (msg.commandId && msg.action) {
      return {
        id: msg.commandId,
        commandId: msg.commandId,
        action: msg.action,
        params: msg.params || {},
        sessionId: msg.sessionId,
        jobId: msg.jobId,
      };
    }

    if (msg.type === "command" && (msg.id || msg.commandId)) {
      return {
        id: msg.id || msg.commandId,
        commandId: msg.id || msg.commandId,
        action: msg.action,
        params: msg.params || {},
      };
    }

    return null;
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;

    Logger.protocolIn(msg);

    // Heartbeat ack (optional from gateway)
    if (msg.type === "heartbeat_ack" || msg.event === "heartbeat_ack") {
      if (this._heartbeatTimeout !== null) {
        clearTimeout(this._heartbeatTimeout);
        this._heartbeatTimeout = null;
      }
      Logger.debug("Heartbeat ack ←");
      return;
    }

    const command = this._normalizeCommand(msg);
    if (!command) {
      Logger.debug("Unhandled message:", msg.event || msg.type || msg);
      return;
    }

    Logger.commandReceived(command.action, command.commandId);
    this.events.emit(Events.COMMAND_RECEIVED, command);

    // Immediate ack so the gateway knows the extension is alive
    this._ws.send({
      event: "command:ack",
      commandId: command.commandId,
      action: command.action,
    });

    if (command.action === "system.ping") {
      Logger.info("Received system.ping");
    }

    const t0 = performance.now();
    this._dispatcher.dispatch(command).then((result) => {
      const ms = Math.round(performance.now() - t0);
      Logger.commandExecuted(command.action, ms);
      if (command.action === "system.ping") {
        Logger.info("Sending pong");
      }
      Logger.protocolOut(result);
      this._ws.send(result);
      Logger.responseSent(command.commandId);
      this.events.emit(Events.COMMAND_COMPLETED, result);
    }).catch((err) => {
      Logger.error("Dispatch failed:", err);
      this._ws.send({
        event: "command:error",
        commandId: command.commandId,
        errorCode: "INTERNAL",
        message: String(err?.message || err),
      });
    });
  }
}
