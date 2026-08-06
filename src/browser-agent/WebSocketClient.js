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
    this._clearReconnectTimer();
    this._discardSocket("reconnect");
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
    const old = this._ws;
    this._ws = null;
    if (old) {
      try {
        old.close(1000, "Client shutdown");
      } catch (_) {
        /* ignore */
      }
    }
    this._events.emit("disconnected");
  }

  forceReconnect() {
    if (this._intentionalClose) return;
    Logger.warn("Forcing reconnect…");
    this._clearReconnectTimer();
    this._discardSocket("Force reconnect");
    this._scheduleReconnect();
  }

  /** Close current socket without treating it as a live disconnect/reconnect. */
  _discardSocket(reason) {
    const old = this._ws;
    this._ws = null;
    if (!old) return;
    try {
      old.close(1000, reason);
    } catch (_) {
      /* ignore */
    }
  }

  _openSocket() {
    if (this._intentionalClose) return;
    let ws;
    try {
      ws = new WebSocket(this._url);
      this._ws = ws;
    } catch (err) {
      Logger.error("WebSocket constructor error:", err);
      this._events.emit("error", err);
      if (!this._intentionalClose) this._scheduleReconnect();
      return;
    }

    ws.addEventListener("open", () => {
      if (this._ws !== ws) return;
      Logger.connected(this._url);
      this._reconnectAttempt = 0;
      this._events.emit("connected");
      this._drainQueue();
    });

    ws.addEventListener("message", (event) => {
      if (this._ws !== ws) return;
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

    ws.addEventListener("close", (event) => {
      // Ignore closes from discarded / superseded sockets
      if (this._ws !== ws) return;
      this._ws = null;
      Logger.closed(event.code, event.reason);
      this._events.emit("disconnected");
      if (!this._intentionalClose) {
        this._scheduleReconnect();
      }
    });

    ws.addEventListener("error", (err) => {
      if (this._ws !== ws) return;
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
    if (this._intentionalClose) return;
    this._clearReconnectTimer();
    const delays = Config.RECONNECT_DELAYS;
    const delay = delays[Math.min(this._reconnectAttempt, delays.length - 1)];
    this._reconnectAttempt++;
    Logger.info(`Reconnecting in ${delay}ms (attempt ${this._reconnectAttempt})…`);
    this._reconnectTimer = setTimeout(() => {
      if (this._intentionalClose) return;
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
