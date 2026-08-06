/**
 * DebugSession — optional Chrome Debugger API session for QA technical inspection.
 *
 * DOM-first refs remain the default for navigation/click/type.
 * This module attaches CDP only when the gateway explicitly starts a debug session.
 */

import { Logger } from "../Logger.js";

const MAX_CONSOLE = 500;
const MAX_NETWORK = 500;
const MAX_ERRORS = 200;

const SENSITIVE_HEADER_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-access-token|x-csrf-token|x-session-token|api-key|apikey)$/i;

const SENSITIVE_QUERY_RE =
  /(?:^|[?&])(password|passwd|pwd|secret|token|access_token|refresh_token|id_token|api[_-]?key|auth|authorization|session|jwt)=/i;

const SENSITIVE_JSON_KEY_RE =
  /^(password|passwd|pwd|secret|token|access_token|refresh_token|id_token|api[_-]?key|authorization|auth|cookie|session|credit_card|card_number|cvv|ssn)$/i;

const REDACTED = "[REDACTED]";

/**
 * @param {Record<string, string>|Array<{name:string,value:string}>|undefined} headers
 * @returns {Record<string, string>}
 */
export function redactHeaders(headers) {
  const out = {};
  if (!headers) return out;
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (!h || !h.name) continue;
      out[h.name] = SENSITIVE_HEADER_RE.test(h.name) ? REDACTED : String(h.value ?? "");
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SENSITIVE_HEADER_RE.test(k) ? REDACTED : String(v ?? "");
  }
  return out;
}

/** @param {string} url */
export function redactUrl(url) {
  const raw = String(url || "");
  if (!raw) return raw;
  try {
    const u = new URL(raw);
    if (u.username) u.username = REDACTED;
    if (u.password) u.password = REDACTED;
    if (u.search && SENSITIVE_QUERY_RE.test(u.search)) {
      const params = new URLSearchParams(u.search);
      for (const key of [...params.keys()]) {
        if (SENSITIVE_JSON_KEY_RE.test(key) || /token|secret|password|auth|key/i.test(key)) {
          params.set(key, REDACTED);
        }
      }
      u.search = params.toString() ? `?${params.toString()}` : "";
    }
    return u.toString();
  } catch (_) {
    return raw.replace(SENSITIVE_QUERY_RE, (m) => m.replace(/=.*/, `=${REDACTED}`));
  }
}

/** @param {string} body @param {string} [contentType] */
export function redactBody(body, contentType = "") {
  const raw = String(body || "");
  if (!raw) return raw;
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("application/json") || raw.trim().startsWith("{") || raw.trim().startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      return JSON.stringify(redactJson(parsed));
    } catch (_) {
      /* fall through */
    }
  }
  if (ct.includes("application/x-www-form-urlencoded") || raw.includes("=")) {
    try {
      const params = new URLSearchParams(raw);
      let changed = false;
      for (const key of [...params.keys()]) {
        if (SENSITIVE_JSON_KEY_RE.test(key) || /token|secret|password|auth|key/i.test(key)) {
          params.set(key, REDACTED);
          changed = true;
        }
      }
      if (changed) return params.toString();
    } catch (_) {
      /* ignore */
    }
  }
  // Heuristic: long opaque tokens
  return raw.replace(
    /(password|token|authorization|api[_-]?key)\s*[:=]\s*["']?[^&"'}\s]+/gi,
    (_, k) => `${k}=${REDACTED}`
  );
}

function redactJson(value) {
  if (Array.isArray(value)) return value.map(redactJson);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_JSON_KEY_RE.test(k) || /password|token|secret|cookie|authorization/i.test(k)) {
        out[k] = REDACTED;
      } else {
        out[k] = redactJson(v);
      }
    }
    return out;
  }
  return value;
}

function argText(arg) {
  if (!arg || typeof arg !== "object") return String(arg ?? "");
  if (arg.type === "string") return String(arg.value ?? "");
  if (arg.type === "number" || arg.type === "boolean") return String(arg.value);
  if (arg.type === "undefined") return "undefined";
  if (arg.subtype === "null") return "null";
  if (arg.description) return String(arg.description).slice(0, 500);
  return JSON.stringify(arg).slice(0, 500);
}

/**
 * Manages one optional QA debugger attachment on the bound tab.
 */
export class DebugSession {
  constructor() {
    /** @type {boolean} */
    this.active = false;
    /** @type {number|null} */
    this.tabId = null;
    /** @type {string} */
    this.sessionKey = "";
    /** @type {string} */
    this.startedAt = "";
    /** @type {object[]} */
    this.consoleLogs = [];
    /** @type {object[]} */
    this.networkLogs = [];
    /** @type {object[]} */
    this.jsErrors = [];
    /** @type {Map<string, object>} */
    this._pendingRequests = new Map();
    /** @type {string} */
    this.detachReason = "";
    /** @type {boolean} */
    this._listenersBound = false;
  }

  /** True when a long-lived debug session owns the debugger on this tab. */
  holds(tabId) {
    return this.active && this.tabId === tabId;
  }

  ensureListeners(chromeApi = chrome) {
    if (this._listenersBound) return;
    this._listenersBound = true;
    chromeApi.debugger.onEvent.addListener((source, method, params) => {
      this.handleEvent(source, method, params);
    });
    chromeApi.debugger.onDetach.addListener((source, reason) => {
      this.handleDetach(source, reason);
    });
    chromeApi.tabs.onRemoved.addListener((tabId) => {
      this.handleTabRemoved(tabId);
    });
  }

  /**
   * @param {number} tabId
   * @param {{ sessionKey?: string, collectConsole?: boolean, collectNetwork?: boolean, collectExceptions?: boolean }} opts
   * @param {typeof chrome} [chromeApi]
   */
  async start(tabId, opts = {}, chromeApi = chrome) {
    this.ensureListeners(chromeApi);
    const sessionKey = String(opts.sessionKey || `debug-${Date.now()}`);
    const collectConsole = opts.collectConsole !== false;
    const collectNetwork = opts.collectNetwork !== false;
    const collectExceptions = opts.collectExceptions !== false;

    if (this.active && this.tabId === tabId) {
      return {
        ok: true,
        alreadyActive: true,
        tabId,
        sessionKey: this.sessionKey,
        debuggerApi: true,
      };
    }

    if (this.active && this.tabId != null && this.tabId !== tabId) {
      await this.stop(chromeApi);
    }

    try {
      await chromeApi.debugger.attach({ tabId }, "1.3");
    } catch (err) {
      const msg = String(err?.message || err);
      if (!/already attached/i.test(msg)) {
        throw err;
      }
    }

    this.active = true;
    this.tabId = tabId;
    this.sessionKey = sessionKey;
    this.startedAt = new Date().toISOString();
    this.detachReason = "";
    this.consoleLogs = [];
    this.networkLogs = [];
    this.jsErrors = [];
    this._pendingRequests.clear();

    const target = { tabId };
    if (collectConsole || collectExceptions) {
      await chromeApi.debugger.sendCommand(target, "Runtime.enable");
    }
    if (collectNetwork) {
      await chromeApi.debugger.sendCommand(target, "Network.enable", {
        maxResourceBufferSize: 1_000_000,
        maxPostDataSize: 32_768,
      });
    }
    try {
      await chromeApi.debugger.sendCommand(target, "Log.enable");
    } catch (_) {
      /* optional */
    }
    try {
      await chromeApi.debugger.sendCommand(target, "Page.enable");
    } catch (_) {
      /* optional */
    }

    Logger.info("debug session started", { tabId, sessionKey });
    return {
      ok: true,
      alreadyActive: false,
      tabId,
      sessionKey,
      debuggerApi: true,
      collectConsole,
      collectNetwork,
      collectExceptions,
      startedAt: this.startedAt,
    };
  }

  async stop(chromeApi = chrome) {
    const tabId = this.tabId;
    const wasActive = this.active;
    const sessionKey = this.sessionKey;
    this.active = false;
    this.tabId = null;
    this._pendingRequests.clear();

    if (tabId != null) {
      try {
        await chromeApi.debugger.detach({ tabId });
      } catch (_) {
        /* already detached / tab closed */
      }
    }

    Logger.info("debug session stopped", { tabId, sessionKey, wasActive });
    return {
      ok: true,
      wasActive,
      tabId,
      sessionKey,
      stoppedAt: new Date().toISOString(),
      counts: {
        console: this.consoleLogs.length,
        network: this.networkLogs.length,
        jsErrors: this.jsErrors.length,
      },
    };
  }

  handleDetach(source, reason) {
    if (!this.active) return;
    if (source?.tabId !== this.tabId) return;
    this.active = false;
    this.detachReason = String(reason || "detached");
    this.tabId = null;
    this._pendingRequests.clear();
    Logger.info("debug session detached externally", { reason: this.detachReason });
  }

  handleTabRemoved(tabId) {
    if (!this.active || this.tabId !== tabId) return;
    this.active = false;
    this.detachReason = "tab_closed";
    this.tabId = null;
    this._pendingRequests.clear();
    Logger.info("debug session cleared — tab closed", { tabId });
  }

  handleEvent(source, method, params) {
    if (!this.active) return;
    if (source?.tabId !== this.tabId) return;

    if (method === "Runtime.consoleAPICalled") {
      this._push(this.consoleLogs, MAX_CONSOLE, {
        type: params?.type || "log",
        timestamp: params?.timestamp || Date.now(),
        text: (params?.args || []).map(argText).join(" ").slice(0, 2000),
        stackTrace: params?.stackTrace?.callFrames?.[0]
          ? `${params.stackTrace.callFrames[0].url}:${params.stackTrace.callFrames[0].lineNumber}`
          : undefined,
      });
      return;
    }

    if (method === "Log.entryAdded") {
      const entry = params?.entry || {};
      this._push(this.consoleLogs, MAX_CONSOLE, {
        type: entry.level || "log",
        timestamp: entry.timestamp || Date.now(),
        text: String(entry.text || "").slice(0, 2000),
        source: entry.source,
        url: redactUrl(entry.url || ""),
      });
      return;
    }

    if (method === "Runtime.exceptionThrown") {
      const details = params?.exceptionDetails || {};
      const ex = details.exception || {};
      this._push(this.jsErrors, MAX_ERRORS, {
        timestamp: details.timestamp || Date.now(),
        text: String(details.text || ex.description || ex.value || "exception").slice(0, 2000),
        url: redactUrl(details.url || ""),
        lineNumber: details.lineNumber,
        columnNumber: details.columnNumber,
      });
      return;
    }

    if (method === "Network.requestWillBeSent") {
      const req = params?.request || {};
      const requestId = params?.requestId;
      const entry = {
        requestId,
        timestamp: params?.timestamp || Date.now(),
        method: req.method || "GET",
        url: redactUrl(req.url || ""),
        requestHeaders: redactHeaders(req.headers),
        postData: req.postData
          ? redactBody(req.postData, req.headers?.["Content-Type"] || req.headers?.["content-type"] || "")
          : undefined,
        status: null,
        mimeType: "",
        failed: false,
        errorText: "",
        type: params?.type || "",
      };
      if (requestId) this._pendingRequests.set(requestId, entry);
      this._push(this.networkLogs, MAX_NETWORK, entry);
      return;
    }

    if (method === "Network.responseReceived") {
      const requestId = params?.requestId;
      const response = params?.response || {};
      const entry = requestId ? this._pendingRequests.get(requestId) : null;
      if (entry) {
        entry.status = response.status;
        entry.mimeType = response.mimeType || "";
        entry.responseHeaders = redactHeaders(response.headers);
        entry.url = redactUrl(response.url || entry.url || "");
      }
      return;
    }

    if (method === "Network.loadingFailed") {
      const requestId = params?.requestId;
      const entry = requestId ? this._pendingRequests.get(requestId) : null;
      if (entry) {
        entry.failed = true;
        entry.errorText = String(params?.errorText || "failed").slice(0, 400);
      } else {
        this._push(this.networkLogs, MAX_NETWORK, {
          requestId,
          timestamp: params?.timestamp || Date.now(),
          method: "",
          url: "",
          failed: true,
          errorText: String(params?.errorText || "failed").slice(0, 400),
          status: null,
        });
      }
    }
  }

  _push(arr, max, item) {
    arr.push(item);
    if (arr.length > max) arr.splice(0, arr.length - max);
  }

  getConsoleLogs(limit = 200) {
    this._requireActive();
    const n = Math.max(1, Math.min(Number(limit) || 200, MAX_CONSOLE));
    return {
      sessionKey: this.sessionKey,
      tabId: this.tabId,
      logs: this.consoleLogs.slice(-n),
      total: this.consoleLogs.length,
    };
  }

  getNetworkLogs(limit = 200, { failedOnly = false } = {}) {
    this._requireActive();
    let logs = this.networkLogs;
    if (failedOnly) {
      logs = logs.filter((l) => l.failed || (l.status != null && l.status >= 400));
    }
    const n = Math.max(1, Math.min(Number(limit) || 200, MAX_NETWORK));
    // Strip bulky postData copies for list responses beyond a short preview
    const slim = logs.slice(-n).map((l) => ({
      ...l,
      postData: l.postData ? String(l.postData).slice(0, 500) : undefined,
    }));
    return {
      sessionKey: this.sessionKey,
      tabId: this.tabId,
      logs: slim,
      total: this.networkLogs.length,
      failedOnly: Boolean(failedOnly),
    };
  }

  getJavascriptErrors(limit = 100) {
    this._requireActive();
    const n = Math.max(1, Math.min(Number(limit) || 100, MAX_ERRORS));
    return {
      sessionKey: this.sessionKey,
      tabId: this.tabId,
      errors: this.jsErrors.slice(-n),
      total: this.jsErrors.length,
    };
  }

  async captureFullPage(chromeApi = chrome) {
    this._requireActive();
    const tabId = this.tabId;
    const target = { tabId };
    // Prefer beyond-viewport capture when supported.
    let result;
    try {
      result = await chromeApi.debugger.sendCommand(target, "Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: true,
      });
    } catch (_) {
      result = await chromeApi.debugger.sendCommand(target, "Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
      });
    }
    const data = result?.data || "";
    return {
      sessionKey: this.sessionKey,
      tabId,
      format: "png",
      fullPage: true,
      screenshot: data ? `data:image/png;base64,${data}` : "",
      via: "chrome.debugger",
    };
  }

  _requireActive() {
    if (!this.active) {
      const err = new Error("Debug session is not active. Call start_debug_session first.");
      err.code = "DEBUG_SESSION_INACTIVE";
      throw err;
    }
  }
}
