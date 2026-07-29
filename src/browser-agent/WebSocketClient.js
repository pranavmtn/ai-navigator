/**
 * Low-level WebSocket client with auto-reconnect and message queuing.
 */

import { Config } from "./Config.js";
import { Logger } from "./Logger.js";

export class WebSocketClient {
  /**
   * @param {string} url
   * @param {import("./EventBus.js").EventBus} events
   */
  constructor(url, events) {
    this._url = url;
    this._events = events;
    this._ws = null;
    this._queue = [];
    this._reconnectAttempt = 0;
    this._reconnectTimer = null;
    this._intentionalClose = false;
    this.onMessage = null;
  }

  get isConnected() {
    return this._ws?.readyState === WebSocket.OPEN;
  }

  setUrl(url) {
    this._url = url;
  }

  connect() {
    this._intentionalClose = false;
    this._openSocket();
  }

  send(data) {
    const raw = typeof data === "string" ? data : JSON.stringify(data);
    Logger.protocolOut(typeof data === "string" ? data : data);
    if (this.isConnected) {
      this._ws.send(raw);
    } else {
      this._queue.push(raw);
    }
  }

  close() {
    this._intentionalClose = true;
    this._clearReconnectTimer();
    if (this._ws) {
      this._ws.close(1000, "Client shutdown");
      this._ws = null;
    }
  }

  forceReconnect() {
    Logger.warn("Forcing reconnect…");
    if (this._ws) {
      this._ws.close(4000, "Force reconnect");
      this._ws = null;
    }
    this._scheduleReconnect();
  }

  _openSocket() {
    try {
      this._ws = new WebSocket(this._url);
    } catch (err) {
      Logger.error("WebSocket constructor error:", err);
      this._events.emit("error", err);
      this._scheduleReconnect();
      return;
    }

    this._ws.addEventListener("open", () => {
      Logger.connected(this._url);
      this._reconnectAttempt = 0;
      this._events.emit("connected");
      this._drainQueue();
    });

    this._ws.addEventListener("message", (event) => {
      Logger.protocolIn(event.data);
      if (this.onMessage) {
        try {
          const parsed = JSON.parse(event.data);
          this.onMessage(parsed);
        } catch (err) {
          Logger.error("Failed to parse incoming message:", err);
        }
      }
    });

    this._ws.addEventListener("close", (event) => {
      Logger.closed(event.code, event.reason);
      this._ws = null;
      this._events.emit("disconnected");
      if (!this._intentionalClose) {
        this._scheduleReconnect();
      }
    });

    this._ws.addEventListener("error", (err) => {
      Logger.error("WebSocket error:", err);
      this._events.emit("error", err);
    });
  }

  _drainQueue() {
    while (this._queue.length > 0 && this.isConnected) {
      this._ws.send(this._queue.shift());
    }
  }

  _scheduleReconnect() {
    this._clearReconnectTimer();
    const delays = Config.RECONNECT_DELAYS;
    const delay = delays[Math.min(this._reconnectAttempt, delays.length - 1)];
    this._reconnectAttempt++;
    Logger.info(`Reconnecting in ${delay}ms (attempt ${this._reconnectAttempt})…`);
    this._reconnectTimer = setTimeout(() => {
      this._openSocket();
    }, delay);
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }
}
