/**
 * Handles Browser Gateway actions (open_url, click, type, screenshot, …)
 * using Chrome extension APIs.
 */

import { BaseHandler } from "../dispatcher/BaseHandler.js";
import { Logger } from "../Logger.js";
import { PROTOCOL_VERSION } from "../protocol/ProtocolVersion.js";
import { DebugSession } from "../debug/DebugSession.js";

const GATEWAY_ACTIONS = new Set([
  "open_url",
  "click",
  "type",
  "extract_dom",
  "screenshot",
  "execute_js",
  "reload",
  "close_tab",
  "navigate_back",
  "navigate_forward",
  "scroll",
  "set_viewport",
  "system.ping",
  // DOM-first / ref-based
  "read_page",
  "click_ref",
  "double_click_ref",
  "hover_ref",
  "type_ref",
  "clear_ref",
  "select_ref",
  "set_checked_ref",
  "press_key",
  "scroll_ref",
  "wait_for_page",
  "capture_proof",
  // Optional real-mouse CDP ref actions (opt-in; DOM *_ref stays default)
  "mouse_move_ref",
  "mouse_click_ref",
  "mouse_double_click_ref",
  "mouse_hover_ref",
  // Optional Chrome Debugger API (explicit QA technical debugging only)
  "start_debug_session",
  "get_console_logs",
  "get_network_logs",
  "get_javascript_errors",
  "capture_full_page",
  "stop_debug_session",
]);

/** Structured gateway failure (surface errorCode to the dispatcher). */
class GatewayActionError extends Error {
  constructor(code, message, extras = {}) {
    super(message);
    this.name = "GatewayActionError";
    this.code = code;
    this.retryable = extras.retryable;
    this.nextAction = extras.nextAction;
    Object.assign(this, extras);
  }
}

export class GatewayHandler extends BaseHandler {
  constructor() {
    super();
    /** @type {number|null} Tab opened by open_url — ONLY tab used for QA actions */
    this._boundTabId = null;
    /** @type {string} Hostname from the last open_url (e.g. storepro.io) */
    this._boundOriginHost = "";
    /** @type {string} First open_url in this session — used when history.back() has nowhere to go */
    this._sessionHomeUrl = "";
    /** Optional long-lived CDP debug session (not used for normal DOM-first actions) */
    this._debugSession = new DebugSession();
  }

  canHandle(action) {
    return GATEWAY_ACTIONS.has(action);
  }

  /** Exposed for side-panel overlay while remote QA runs. */
  get lastTabId() {
    return this._boundTabId;
  }

  async execute(command) {
    const action = command.action;
    const params = command.params || {};

    switch (action) {
      case "system.ping": {
        const stored = await chrome.storage.local.get(["browser_agent_id"]);
        return {
          message: "pong",
          agentType: "chrome_extension",
          agentId: stored.browser_agent_id || "",
          protocolVersion: PROTOCOL_VERSION,
          timestamp: new Date().toISOString(),
        };
      }

      case "open_url":
        return this._openUrl(params.url);

      case "screenshot":
        return this._screenshot(params);

      case "extract_dom":
        return this._extractDom(params.selector || "body");

      case "execute_js":
        return this._executeJs(params.script || "");

      case "click":
        return this._clickCdp(params);

      case "type":
        return this._pageAction("type", params);

      case "read_page":
        return this._readPage(params);

      case "click_ref":
        return this._refAction("click_ref", "click", params);

      case "double_click_ref":
        return this._refAction("double_click_ref", "doubleClick", params);

      case "hover_ref":
        return this._refAction("hover_ref", "hover", params);

      case "mouse_move_ref":
        return this._mouseRefAction("mouse_move_ref", "move", params);

      case "mouse_click_ref":
        return this._mouseRefAction("mouse_click_ref", "click", params);

      case "mouse_double_click_ref":
        return this._mouseRefAction("mouse_double_click_ref", "doubleClick", params);

      case "mouse_hover_ref":
        return this._mouseRefAction("mouse_hover_ref", "hover", params);

      case "type_ref":
        return this._refAction("type_ref", "type", params);

      case "clear_ref":
        return this._refAction("clear_ref", "clear", params);

      case "select_ref":
        return this._refAction("select_ref", "select", params);

      case "set_checked_ref":
        return this._refAction("set_checked_ref", "setChecked", params);

      case "press_key":
        return this._refAction("press_key", "pressKey", params);

      case "scroll_ref":
        return this._refAction("scroll_ref", "scroll", {
          ...params,
          ref: params.ref,
          direction: undefined,
        });

      case "wait_for_page":
        return this._waitForPage(params);

      case "capture_proof":
        return this._captureProof(params);

      case "start_debug_session":
        return this._startDebugSession(params);

      case "get_console_logs":
        return this._getConsoleLogs(params);

      case "get_network_logs":
        return this._getNetworkLogs(params);

      case "get_javascript_errors":
        return this._getJavascriptErrors(params);

      case "capture_full_page":
        return this._captureFullPageDebug(params);

      case "stop_debug_session":
        return this._stopDebugSession(params);

      case "reload": {
        const tab = await this._usableTab();
        await chrome.tabs.reload(tab.id);
        await this._waitTabComplete(tab.id, 35_000);
        const fresh = await chrome.tabs.get(tab.id);
        this._boundTabId = fresh.id;
        return { url: fresh.url, title: fresh.title || "" };
      }

      case "navigate_back":
        return this._historyNav("back");

      case "navigate_forward":
        return this._historyNav("forward");

      case "scroll":
        return this._scroll(params);

      case "set_viewport":
        return this._setViewport(params);

      case "close_tab": {
        const tab = await this._usableTab();
        try {
          if (this._debugSession.holds(tab.id)) {
            await this._debugSession.stop();
          }
        } catch (_) {
          /* ignore */
        }
        await chrome.tabs.remove(tab.id);
        if (this._boundTabId === tab.id) {
          this._boundTabId = null;
          this._boundOriginHost = "";
          this._sessionHomeUrl = "";
        }
        return { closed: true };
      }

      default:
        return { success: false, message: `Unhandled gateway action: ${action}` };
    }
  }

  _isHttpTab(tab) {
    const u = tab?.url || "";
    return Boolean(tab?.id && /^https?:/i.test(u));
  }

  _hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
    } catch (_) {
      return "";
    }
  }

  /**
   * Strict session tab lock: only the tab created/bound by open_url.
   * Never falls back to whatever tab the user happens to be viewing (e.g. ChatGPT).
   */
  async _usableTab() {
    if (this._boundTabId == null) {
      throw new GatewayActionError(
        "TAB_NOT_BOUND",
        "No QA tab bound. The gateway must open_url the target site first " +
          "(will not use other open tabs like ChatGPT).",
        { retryable: true, nextAction: "open_url" },
      );
    }
    try {
      const bound = await chrome.tabs.get(this._boundTabId);
      if (!this._isHttpTab(bound)) {
        throw new GatewayActionError(
          "TAB_NOT_BOUND",
          `Bound QA tab is not http(s): ${bound.url || "(empty)"}. ` +
            "Re-run open_url for the target site.",
          { retryable: true, nextAction: "open_url" },
        );
      }
      return bound;
    } catch (err) {
      if (err instanceof GatewayActionError) throw err;
      this._boundTabId = null;
      this._boundOriginHost = "";
      this._sessionHomeUrl = "";
      throw new GatewayActionError(
        "TAB_NOT_BOUND",
        `Bound QA tab is gone (${String(err?.message || err)}). ` +
          "Will not switch to another tab — re-run open_url.",
        { retryable: true, nextAction: "open_url" },
      );
    }
  }

  /**
   * Always use a dedicated QA tab. Never hijack the user's active tab
   * (that put ChatGPT into the tab history and made navigate_back leave the site).
   */
  async _openUrl(url) {
    if (!url) throw new Error("url required");
    if (/^chrome:|^chrome-extension:|^edge:|^about:/i.test(url)) {
      throw new Error(`Refusing to open restricted URL: ${url}`);
    }
    Logger.info("open_url", url);

    let tab = null;

    // Reuse ONLY our previously bound QA tab (same automation session).
    if (this._boundTabId != null) {
      try {
        const bound = await chrome.tabs.get(this._boundTabId);
        if (this._isHttpTab(bound) || bound?.id) {
          tab = await chrome.tabs.update(bound.id, { url, active: true });
        }
      } catch (_) {
        this._boundTabId = null;
      }
    }

    // Otherwise create a fresh tab — do NOT reuse ChatGPT / other user tabs.
    if (!tab) {
      tab = await chrome.tabs.create({ url, active: true });
    }

    this._boundTabId = tab.id;
    this._boundOriginHost = this._hostOf(url);
    // Remember the first site URL of the session as a safe "go home" target
    if (!this._sessionHomeUrl) {
      this._sessionHomeUrl = url;
    }
    await this._waitTabComplete(tab.id, 35_000);
    const fresh = await chrome.tabs.get(tab.id);
    if (!this._isHttpTab(fresh)) {
      throw new Error(`Navigation did not land on http(s) page: ${fresh.url || "(empty)"}`);
    }
    if (!this._sessionHomeUrl || !/^https?:/i.test(this._sessionHomeUrl)) {
      this._sessionHomeUrl = fresh.url || url;
    }
    Logger.info("QA tab bound", { tabId: fresh.id, url: fresh.url, origin: this._boundOriginHost });
    return { url: fresh.url, title: fresh.title || "", tabId: fresh.id };
  }

  _waitTabComplete(tabId, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        clearTimeout(timer);
        resolve();
      };
      const listener = (id, info) => {
        if (id === tabId && info.status === "complete") finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      chrome.tabs.onUpdated.addListener(listener);
      // If already complete
      chrome.tabs.get(tabId).then((t) => {
        if (t.status === "complete") finish();
      }).catch(finish);
    });
  }

  /**
   * Browser history back/forward for the bound http(s) tab.
   * When history is empty (same-page click, open_url-only session, etc.),
   * navigate_back falls back to the session home URL instead of failing.
   * @param {"back"|"forward"} direction
   */
  async _historyNav(direction) {
    const tab = await this._usableTab();
    const beforeUrl = tab.url || "";
    Logger.info(`navigate_${direction}`, { tabId: tab.id, from: beforeUrl });

    let historyError = "";
    try {
      if (direction === "back" && typeof chrome.tabs.goBack === "function") {
        await chrome.tabs.goBack(tab.id);
      } else if (direction === "forward" && typeof chrome.tabs.goForward === "function") {
        await chrome.tabs.goForward(tab.id);
      } else {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          args: [direction],
          func: (dir) => {
            if (dir === "back") history.back();
            else history.forward();
          },
        });
      }
    } catch (err) {
      historyError = String(err?.message || err);
      Logger.warn(`navigate_${direction} history API failed`, historyError);
    }

    await this._waitTabComplete(tab.id, 35_000);
    await new Promise((r) => setTimeout(r, 300));
    let fresh = await chrome.tabs.get(tab.id);
    let fallback = "";

    // No history entry (or goBack threw) — soft-recover to session home for "back"
    const noHistory =
      /cannot find a next page in history|no.*history|cannot go back/i.test(historyError) ||
      (direction === "back" && historyError);
    if (
      direction === "back" &&
      (noHistory || (fresh.url || "") === beforeUrl) &&
      this._sessionHomeUrl
    ) {
      const home = this._sessionHomeUrl;
      const alreadyHome =
        this._pathKey(fresh.url || "") === this._pathKey(home) &&
        this._hostOf(fresh.url || "") === this._hostOf(home);
      if (!alreadyHome) {
        Logger.info("navigate_back fallback → session home", home);
        fresh = await chrome.tabs.update(tab.id, { url: home, active: true });
        await this._waitTabComplete(tab.id, 35_000);
        fresh = await chrome.tabs.get(tab.id);
        fallback = "session_home";
      } else {
        // Already on home with nowhere to go — treat as success (noop)
        fallback = "already_home";
      }
    }

    // If history left the test site (e.g. tab previously was ChatGPT), snap back.
    const host = this._hostOf(fresh.url || "");
    if (
      this._boundOriginHost &&
      host &&
      host !== this._boundOriginHost &&
      !host.endsWith("." + this._boundOriginHost)
    ) {
      Logger.warn("navigate left QA origin — restoring", {
        got: fresh.url,
        expectedHost: this._boundOriginHost,
      });
      const restore = this._sessionHomeUrl || `https://${this._boundOriginHost}/`;
      fresh = await chrome.tabs.update(tab.id, {
        url: restore,
        active: true,
      });
      await this._waitTabComplete(tab.id, 35_000);
      fresh = await chrome.tabs.get(tab.id);
      fallback = fallback || "origin_restore";
    }

    this._boundTabId = fresh.id;
    return {
      direction,
      url: fresh.url || "",
      title: fresh.title || "",
      previousUrl: beforeUrl,
      changed: (fresh.url || "") !== beforeUrl,
      fallback: fallback || undefined,
      historyError: historyError || undefined,
    };
  }

  _pathKey(url) {
    try {
      const u = new URL(url);
      return (u.pathname || "/").replace(/\/+$/, "") || "/";
    } catch (_) {
      return "";
    }
  }

  /**
   * Attach Chrome DevTools Protocol debugger to the QA tab.
   * Shows the "extension is debugging this browser" banner — required for real mouse.
   * Long-lived debug sessions also use this; duplicate attaches are ignored.
   */
  async _debuggerAttach(tabId) {
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
      Logger.info("debugger attached", { tabId });
    } catch (err) {
      const msg = String(err?.message || err);
      if (/already attached/i.test(msg)) return;
      throw err;
    }
  }

  async _debuggerDetach(tabId) {
    // Keep attachment while an explicit QA debug session owns this tab.
    if (this._debugSession?.holds(tabId)) return;
    try {
      await chrome.debugger.detach({ tabId });
    } catch (_) {
      /* ignore */
    }
  }

  async _cdp(tabId, method, params = {}) {
    return chrome.debugger.sendCommand({ tabId }, method, params);
  }

  async _withDebugger(tabId, fn) {
    await this._debuggerAttach(tabId);
    try {
      return await fn();
    } finally {
      // Detach so screenshots / other APIs stay reliable — unless debug session holds it.
      await this._debuggerDetach(tabId);
    }
  }

  async _startDebugSession(params = {}) {
    const tab = await this._usableTab();
    try {
      return await this._debugSession.start(tab.id, {
        sessionKey: params.sessionKey || params.session_id || params.jobId || "",
        collectConsole: params.collectConsole !== false,
        collectNetwork: params.collectNetwork !== false,
        collectExceptions: params.collectExceptions !== false,
      });
    } catch (err) {
      throw new GatewayActionError(
        "DEBUG_ATTACH_FAILED",
        String(err?.message || err),
        { retryable: true }
      );
    }
  }

  async _stopDebugSession(_params = {}) {
    return this._debugSession.stop();
  }

  async _getConsoleLogs(params = {}) {
    try {
      return this._debugSession.getConsoleLogs(params.limit);
    } catch (err) {
      throw new GatewayActionError(
        err.code || "DEBUG_SESSION_INACTIVE",
        String(err?.message || err)
      );
    }
  }

  async _getNetworkLogs(params = {}) {
    try {
      return this._debugSession.getNetworkLogs(params.limit, {
        failedOnly: Boolean(params.failedOnly || params.failed_only),
      });
    } catch (err) {
      throw new GatewayActionError(
        err.code || "DEBUG_SESSION_INACTIVE",
        String(err?.message || err)
      );
    }
  }

  async _getJavascriptErrors(params = {}) {
    try {
      return this._debugSession.getJavascriptErrors(params.limit);
    } catch (err) {
      throw new GatewayActionError(
        err.code || "DEBUG_SESSION_INACTIVE",
        String(err?.message || err)
      );
    }
  }

  async _captureFullPageDebug(_params = {}) {
    try {
      return await this._debugSession.captureFullPage();
    } catch (err) {
      throw new GatewayActionError(
        err.code || "DEBUG_SESSION_INACTIVE",
        String(err?.message || err)
      );
    }
  }

  _sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Tween the real mouse cursor to (x, y) via CDP Input.dispatchMouseEvent.
   * Shared by click / double-click / hover / move-only ref actions.
   */
  async _cdpMouseMoveTo(tabId, x, y, fromX, fromY) {
    const steps = 8;
    // Start from nearby so the OS cursor visibly travels
    let cx = Math.max(0, fromX ?? x - 80);
    let cy = Math.max(0, fromY ?? y - 40);
    for (let i = 1; i <= steps; i++) {
      const px = cx + ((x - cx) * i) / steps;
      const py = cy + ((y - cy) * i) / steps;
      await this._cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: px,
        y: py,
      });
      await this._sleep(16);
    }
    await this._cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
    });
  }

  /**
   * Real mouse move + click via CDP Input.dispatchMouseEvent.
   */
  async _cdpMouseClick(tabId, x, y) {
    await this._cdpMouseMoveTo(tabId, x, y);
    await this._sleep(30);
    await this._cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await this._sleep(40);
    await this._cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
  }

  /**
   * Real mouse double-click via CDP — two press/release pairs, clickCount:2 on the second.
   */
  async _cdpMouseDoubleClick(tabId, x, y) {
    await this._cdpMouseMoveTo(tabId, x, y);
    await this._sleep(30);
    await this._cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await this._sleep(35);
    await this._cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await this._sleep(60);
    await this._cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 2,
    });
    await this._sleep(35);
    await this._cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 2,
    });
  }

  /**
   * Real mouse-wheel scroll via CDP.
   */
  async _cdpMouseWheel(tabId, x, y, deltaY, ticks = 1) {
    for (let i = 0; i < ticks; i++) {
      await this._cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x,
        y,
        deltaX: 0,
        deltaY,
      });
      await this._sleep(80);
    }
  }

  /**
   * Resolve element center in CSS viewport coords + metadata (no click).
   */
  async _locateElement(tabId, selector) {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [selector],
      func: (sel) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`Element not found: ${sel}`);
        try {
          el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        } catch (_) {
          /* ignore */
        }
        // Prefer same-tab navigation for QA
        try {
          if (el.tagName && el.tagName.toLowerCase() === "a") {
            el.setAttribute("target", "_self");
            el.removeAttribute("target");
          }
        } catch (_) {
          /* ignore */
        }
        const r = el.getBoundingClientRect();
        return {
          x: Math.max(1, Math.floor(r.left + r.width / 2)),
          y: Math.max(1, Math.floor(r.top + r.height / 2)),
          width: r.width,
          height: r.height,
          href: el.href || el.getAttribute("href") || "",
          text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 80),
          tag: el.tagName.toLowerCase(),
          viewportW: window.innerWidth,
          viewportH: window.innerHeight,
        };
      },
    });
    return result;
  }

  async _clickCdp(params) {
    const tab = await this._usableTab();
    const selector = params.selector;
    if (!selector) throw new Error("selector required for click");

    await chrome.tabs.update(tab.id, { active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {
      /* ignore */
    }

    // Locate after a brief settle (scrollIntoView runs inside)
    let loc = await this._locateElement(tab.id, selector);
    await this._sleep(150);
    // Re-measure after scrollIntoView
    loc = await this._locateElement(tab.id, selector);

    Logger.info("cdp click", { selector, x: loc.x, y: loc.y });

    try {
      await this._withDebugger(tab.id, async () => {
        await this._cdpMouseClick(tab.id, loc.x, loc.y);
      });
    } catch (err) {
      Logger.warn("CDP click failed — DOM fallback", String(err?.message || err));
      // Fallback to programmatic click if debugger denied
      return this._pageAction("click", params);
    }

    await this._sleep(400);
    const fresh = await chrome.tabs.get(tab.id);
    this._boundTabId = fresh.id;
    return {
      clicked: selector,
      tag: loc.tag,
      href: loc.href,
      text: loc.text,
      pointer: { x: loc.x, y: loc.y },
      url: fresh.url || "",
      title: fresh.title || "",
      via: "chrome.debugger",
    };
  }

  /**
   * Emulate a device viewport via CDP (responsive QA).
   * Presets: mobile, tablet, laptop, desktop, large_desktop.
   * Or pass width + height (+ optional mobile bool).
   */
  async _setViewport(params = {}) {
    const tab = await this._usableTab();
    const presets = {
      mobile: { width: 375, height: 812, mobile: true, deviceScaleFactor: 2 },
      tablet: { width: 768, height: 1024, mobile: true, deviceScaleFactor: 2 },
      laptop: { width: 1366, height: 768, mobile: false, deviceScaleFactor: 1 },
      desktop: { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 },
      large_desktop: { width: 1920, height: 1080, mobile: false, deviceScaleFactor: 1 },
      large: { width: 1920, height: 1080, mobile: false, deviceScaleFactor: 1 },
    };
    let preset = String(params.preset || params.name || "").trim().toLowerCase().replace(/\s+/g, "_");
    // Accept "large desktop" / "Large Desktop"
    if (!preset && params.text) {
      preset = String(params.text).trim().toLowerCase().replace(/\s+/g, "_");
    }

    let width = Number(params.width) || 0;
    let height = Number(params.height) || 0;
    let mobile = params.mobile;
    let dpr = Number(params.deviceScaleFactor) || 0;

    if (preset && presets[preset]) {
      ({ width, height, mobile, deviceScaleFactor: dpr } = presets[preset]);
    } else if (width >= 200 && height >= 200) {
      if (typeof mobile !== "boolean") mobile = width <= 820;
      if (!dpr) dpr = mobile ? 2 : 1;
    } else {
      throw new Error(
        "set_viewport requires preset (mobile|tablet|laptop|desktop|large_desktop) or width/height >= 200",
      );
    }

    await chrome.tabs.update(tab.id, { active: true });
    await this._withDebugger(tab.id, async () => {
      await this._cdp(tab.id, "Emulation.setDeviceMetricsOverride", {
        width: Math.round(width),
        height: Math.round(height),
        deviceScaleFactor: dpr,
        mobile: Boolean(mobile),
      });
    });

    await new Promise((r) => setTimeout(r, 350));
    const [{ result: metrics }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        hasHorizontalOverflow:
          document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      }),
    });

    Logger.info("set_viewport", { preset, width, height, mobile, metrics });
    return {
      preset: preset || "",
      width: Math.round(width),
      height: Math.round(height),
      mobile: Boolean(mobile),
      ...(metrics || {}),
    };
  }

  /**
   * Scroll via CDP mouse wheel (and scrollIntoView for selector targets).
   * For bottom/footer: use direct JS scroll + lazy-load passes — CDP wheel
   * often under-scrolls (e.g. stuck at y≈1300 on long marketing pages).
   */
  async _scroll(params = {}) {
    const tab = await this._usableTab();
    const to = String(params.to || "").toLowerCase();
    const selector = params.selector || "";
    const dy = Number(params.dy) || 0;

    await chrome.tabs.update(tab.id, { active: true });

    // Selector → scroll into view then nudge with wheel
    if (selector) {
      const loc = await this._locateElement(tab.id, selector);
      try {
        await this._withDebugger(tab.id, async () => {
          await this._cdpMouseWheel(tab.id, loc.x, loc.y, 120, 1);
        });
      } catch (_) {
        /* locate already scrolled into view */
      }
      await this._sleep(400);
      const [{ result: afterSel }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({
          y: window.scrollY,
          height: Math.max(
            document.body?.scrollHeight || 0,
            document.documentElement?.scrollHeight || 0,
          ),
        }),
      });
      return {
        scrolled: "selector",
        selector,
        y: afterSel?.y,
        height: afterSel?.height,
        via: "chrome.debugger",
        pointer: { x: loc.x, y: loc.y },
      };
    }

    // Bottom / footer: JS scrollIntoView + remeasure loop (lazy-loaded pages)
    if (to === "bottom" || to === "footer") {
      const after = await this._scrollToEnd(tab.id, to);
      return {
        scrolled: to,
        y: after?.y,
        height: after?.height,
        maxY: after?.maxY,
        via: "js-scroll",
        passes: after?.passes,
      };
    }

    const [{ result: metrics }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        w: window.innerWidth,
        h: window.innerHeight,
        y: window.scrollY,
        maxY: Math.max(
          0,
          document.documentElement.scrollHeight - window.innerHeight,
        ),
      }),
    });
    const x = Math.floor((metrics?.w || 800) / 2);
    const y = Math.floor((metrics?.h || 600) / 2);

    let delta = dy;
    let ticks = 1;
    let label = "dy";

    if (to === "top") {
      delta = -Math.max(800, metrics?.y || 800);
      ticks = Math.min(20, Math.ceil(Math.abs(delta) / 600) || 1);
      label = "top";
    } else if (!delta) {
      delta = Math.floor((metrics?.h || 600) * 0.85);
      label = "page";
    }

    Logger.info("cdp scroll", { to: label, delta, ticks });

    try {
      await this._withDebugger(tab.id, async () => {
        await this._cdp(tab.id, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x,
          y,
        });
        await this._cdpMouseWheel(tab.id, x, y, delta > 0 ? Math.abs(delta) : -Math.abs(delta), ticks);
      });
    } catch (err) {
      Logger.warn("CDP scroll failed — JS fallback", String(err?.message || err));
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [to, dy],
        func: (dest, deltaY) => {
          if (dest === "top") window.scrollTo({ top: 0, behavior: "auto" });
          else {
            window.scrollBy({
              top: deltaY || Math.floor(window.innerHeight * 0.8),
              behavior: "auto",
            });
          }
        },
      });
    }

    await this._sleep(500);
    const [{ result: after }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        y: window.scrollY,
        height: Math.max(
          document.body?.scrollHeight || 0,
          document.documentElement?.scrollHeight || 0,
        ),
      }),
    });
    return {
      scrolled: label,
      y: after?.y,
      height: after?.height,
      via: "chrome.debugger",
    };
  }

  /**
   * Scroll to page end / footer. Repeats because many sites grow scrollHeight
   * as sections lazy-load (CDP wheel alone often stops mid-page).
   */
  async _scrollToEnd(tabId, mode = "bottom") {
    const runPass = async () => {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        args: [mode],
        func: (dest) => {
          const docH = () =>
            Math.max(
              document.body?.scrollHeight || 0,
              document.documentElement?.scrollHeight || 0,
              document.body?.offsetHeight || 0,
              document.documentElement?.offsetHeight || 0,
            );
          const pickFooter = () =>
            document.querySelector("footer") ||
            document.querySelector('[role="contentinfo"]') ||
            document.querySelector('a[href*="privacy-policy"]') ||
            document.querySelector('a[href*="privacy"]') ||
            document.querySelector('a[href*="Privacy"]');

          if (dest === "footer") {
            const el = pickFooter();
            if (el) {
              try {
                el.scrollIntoView({ block: "end", inline: "nearest", behavior: "instant" });
              } catch (_) {
                el.scrollIntoView(false);
              }
            }
          }
          // Always also pin to absolute bottom (covers sticky headers / partial into-view)
          const top = Math.max(0, docH() - window.innerHeight);
          try {
            window.scrollTo({ top, left: 0, behavior: "instant" });
          } catch (_) {
            window.scrollTo(0, top);
          }
          const height = docH();
          const maxY = Math.max(0, height - window.innerHeight);
          return {
            y: window.scrollY || window.pageYOffset || 0,
            height,
            maxY,
            foundFooter: Boolean(pickFooter()),
          };
        },
      });
      return result || { y: 0, height: 0, maxY: 0 };
    };

    let last = await runPass();
    let passes = 1;
    for (let i = 0; i < 10; i++) {
      await this._sleep(400);
      const beforeH = last.height || 0;
      last = await runPass();
      passes += 1;
      const nearEnd = last.y >= (last.maxY || 0) - 40;
      const heightStable = Math.abs((last.height || 0) - beforeH) < 40;
      if (nearEnd && heightStable) break;
    }
    Logger.info("js scroll end", {
      mode,
      y: last.y,
      height: last.height,
      maxY: last.maxY,
      passes,
      foundFooter: last.foundFooter,
    });
    return { ...last, passes };
  }

  async _screenshot(params = {}) {
    const reason = String(params.reason || "").trim();
    const purpose = String(params.purpose || "").trim();
    const userRequested = Boolean(params.userRequested || params.explicitUserRequest);
    const isFinal =
      /final|proof|completion|failure/i.test(purpose) || purpose === "final_confirmation";
    let warning = null;
    if (!reason && !isFinal && !userRequested) {
      // Legacy callers may omit reason — warn but still capture for compatibility.
      warning =
        "Screenshot requested without a visual reason. Prefer read_page for observation " +
        "and capture_proof for final evidence. Pass params.reason for visual-only cases.";
      Logger.warn("screenshot without visual reason", { warning });
    }

    const tab = await this._usableTab();
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {
      /* ignore */
    }
    await chrome.tabs.update(tab.id, { active: true });

    let lastErr = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await new Promise((r) => setTimeout(r, 250 * attempt));
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        const b64 = (dataUrl || "").replace(/^data:image\/png;base64,/, "");
        if (!b64) throw new Error("empty screenshot payload");
        const out = { screenshot: b64, bytes: b64.length, attempt, mimeType: "image/png" };
        if (reason) out.reason = reason;
        if (purpose) out.purpose = purpose;
        if (warning) out.warning = warning;
        return out;
      } catch (err) {
        lastErr = err;
        Logger.warn("screenshot retry", {
          attempt,
          message: String(err && err.message ? err.message : err),
        });
      }
    }
    throw lastErr || new Error("screenshot failed");
  }

  async _extractDom(selector) {
    const tab = await this._usableTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [selector],
      func: (sel) => {
        const el = document.querySelector(sel) || document.body;
        return {
          html: (el?.innerHTML || "").slice(0, 8000),
          text: (el?.innerText || "").slice(0, 12000),
          selector: sel,
        };
      },
    });
    return result || { html: "", text: "", selector };
  }

  /**
   * MV3 extension CSP blocks eval/new Function inside injected scripts
   * (often returns undefined with no throw). Only static `func` bodies are reliable.
   */
  async _pageMeta() {
    const tab = await this._usableTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        title: document.title || "",
        url: location.href || "",
        heading: ((document.querySelector("h1") || {}).innerText || "").trim().slice(0, 160),
      }),
    });
    const fresh = await chrome.tabs.get(tab.id);
    const meta = result || {};
    return {
      result: JSON.stringify({
        title: meta.title || fresh.title || "",
        url: meta.url || fresh.url || "",
        heading: meta.heading || "",
      }),
    };
  }

  async _pageInventory() {
    const tab = await this._usableTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        function cssEscape(v) {
          try {
            return CSS.escape(v);
          } catch (_) {
            return String(v).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
          }
        }
        function isVisible(el) {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 1 && r.height < 1) return false;
          const st = window.getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
          return true;
        }
        function labelFor(el) {
          if (el.id) {
            const lab = document.querySelector('label[for="' + cssEscape(el.id) + '"]');
            if (lab) return (lab.innerText || "").trim().slice(0, 100);
          }
          const parent = el.closest("label");
          if (parent) return (parent.innerText || "").trim().slice(0, 100);
          return (
            el.getAttribute("aria-label") ||
            el.getAttribute("placeholder") ||
            el.getAttribute("title") ||
            el.name ||
            (el.innerText || "").trim().slice(0, 80) ||
            ""
          )
            .trim()
            .slice(0, 100);
        }
        function bestSelector(el) {
          if (el.id) return "#" + cssEscape(el.id);
          const name = el.getAttribute("name");
          const tag = el.tagName.toLowerCase();
          if (name) return tag + '[name="' + name.replace(/"/g, '\\"') + '"]';
          if (tag === "a") {
            const href = el.getAttribute("href") || "";
            if (href && href !== "#" && !href.startsWith("javascript:")) {
              return 'a[href="' + href.replace(/"/g, '\\"') + '"]';
            }
          }
          const typ = (el.getAttribute("type") || "").toLowerCase();
          if (typ && (tag === "input" || tag === "button")) {
            return tag + '[type="' + typ + '"]';
          }
          const cls =
            el.className && typeof el.className === "string"
              ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".")
              : "";
          if (cls) return tag + "." + cls.replace(/\./g, "\\.");
          return tag;
        }

        const formNodes = Array.prototype.slice.call(
          document.querySelectorAll("input, select, textarea, button, [role='button']"),
          0,
          80,
        );
        const fields = formNodes
          .map((el, idx) => {
            const tag = el.tagName.toLowerCase();
            const type = (el.getAttribute("type") || tag || "").toLowerCase();
            let options = [];
            if (tag === "select") {
              options = Array.prototype.slice.call(el.options || [], 0, 20).map((o) => ({
                value: o.value,
                label: (o.text || "").trim().slice(0, 60),
              }));
            }
            return {
              index: idx,
              kind: "field",
              tag,
              type,
              name: el.getAttribute("name") || "",
              id: el.id || "",
              label: labelFor(el),
              placeholder: el.getAttribute("placeholder") || "",
              selector: bestSelector(el),
              value: (el.value || "").toString().slice(0, 80),
              options,
              visible: isVisible(el),
            };
          })
          .filter((f) => f.visible && f.type !== "hidden");

        function swatchSelector(el, group) {
          if (el.id) return "#" + cssEscape(el.id);
          const value =
            el.getAttribute("data-value") ||
            el.getAttribute("data-attribute-value") ||
            el.value ||
            "";
          const valueAttr = el.hasAttribute("data-value")
            ? "data-value"
            : el.hasAttribute("data-attribute-value")
              ? "data-attribute-value"
              : el.name
                ? "value"
                : "";
          let prefix = "";
          if (group) {
            if (group.id) {
              prefix = "#" + cssEscape(group.id) + " ";
            } else {
              const attrName =
                group.getAttribute("data-attribute_name") ||
                group.getAttribute("data-attribute-name") ||
                "";
              if (attrName) {
                const groupAttr = group.hasAttribute("data-attribute_name")
                  ? "data-attribute_name"
                  : "data-attribute-name";
                prefix =
                  "[" +
                  groupAttr +
                  '="' +
                  attrName.replace(/"/g, '\\"') +
                  '"] ';
              }
            }
          }
          if (valueAttr === "value" && el.name && value) {
            return (
              prefix +
              '[name="' +
              el.name.replace(/"/g, '\\"') +
              '"][value="' +
              String(value).replace(/"/g, '\\"') +
              '"]'
            );
          }
          if (valueAttr && value) {
            return (
              prefix +
              "[" +
              valueAttr +
              '="' +
              String(value).replace(/"/g, '\\"') +
              '"]'
            );
          }
          return prefix + bestSelector(el);
        }

        const swatchNodes = Array.from(
          document.querySelectorAll(
            'form.variations_form .variable-item[data-value], ' +
              'form.variations_form [role="radio"], ' +
              "form.variations_form [data-attribute-value], " +
              'form.variations_form input[type="radio"][name^="attribute_"], ' +
              '.product [class*="swatch"][data-value], ' +
              '.product [class*="swatch"] [data-value], ' +
              '.product [role="radiogroup"] [role="radio"]',
          ),
        )
          .filter(isVisible)
          .slice(0, 100);
        const swatchGroupsMap = new Map();
        swatchNodes.forEach((el) => {
          const group = el.closest(
            '.variable-items-wrapper, [role="radiogroup"], [data-attribute_name], ' +
              '[data-attribute-name], .swatches, .swatch-wrapper, form.variations_form',
          );
          if (!group) return;
          if (!swatchGroupsMap.has(group)) {
            const name =
              group.getAttribute("data-attribute_name") ||
              group.getAttribute("data-attribute-name") ||
              el.getAttribute("name") ||
              "";
            let label = group.getAttribute("aria-label") || "";
            const row = group.closest('tr, .variations > div, [class*="attribute"]');
            if (!label && row) {
              const labelNode = row.querySelector('label, th, [class*="label"]');
              if (labelNode) label = (labelNode.innerText || "").trim().slice(0, 80);
            }
            swatchGroupsMap.set(group, {
              kind: "swatch_group",
              name,
              label: label || name,
              selector: bestSelector(group),
              options: [],
            });
          }
          const classes = typeof el.className === "string" ? el.className : "";
          const disabled = Boolean(
            el.disabled ||
              el.getAttribute("aria-disabled") === "true" ||
              /\b(disabled|out-of-stock|unavailable)\b/i.test(classes),
          );
          const selected = Boolean(
            el.checked ||
              el.getAttribute("aria-checked") === "true" ||
              /\b(selected|active|checked)\b/i.test(classes),
          );
          const value =
            el.getAttribute("data-value") ||
            el.getAttribute("data-attribute-value") ||
            el.value ||
            "";
          const label =
            el.getAttribute("aria-label") ||
            el.getAttribute("title") ||
            el.getAttribute("data-title") ||
            (el.innerText || el.textContent || "").trim() ||
            value;
          swatchGroupsMap.get(group).options.push({
            value: String(value).slice(0, 80),
            label: String(label).trim().slice(0, 80),
            selector: swatchSelector(el, group),
            disabled,
            selected,
          });
        });
        const swatches = Array.from(swatchGroupsMap.values())
          .filter((group) => group.options.length > 0)
          .slice(0, 20);

        const linkRoots = [
          document.querySelector('[class*="breadcrumb"]'),
          document.querySelector(".elementor-breadcrumb"),
          document.querySelector('[aria-label*="breadcrumb"]'),
          document.querySelector("nav"),
          document.querySelector("header"),
          document.body,
        ].filter(Boolean);

        const seen = new Set();
        const links = [];
        linkRoots.forEach((root) => {
          Array.prototype.slice.call(root.querySelectorAll("a[href]"), 0, 100).forEach((el) => {
            if (!isVisible(el)) return;
            const href = (el.href || el.getAttribute("href") || "").slice(0, 300);
            const text = (el.innerText || "").trim().replace(/\s+/g, " ").slice(0, 60);
            const key = href + "|" + text;
            if (seen.has(key)) return;
            seen.add(key);
            const inBreadcrumb = !!(
              el.closest('[class*="breadcrumb"]') ||
              el.closest(".elementor-breadcrumb") ||
              el.closest('[aria-label*="breadcrumb"]')
            );
            const inNav = !!(el.closest("nav") || el.closest("header") || el.closest('[class*="menu"]'));
            links.push({
              kind: "link",
              tag: "a",
              text,
              href,
              selector: bestSelector(el).slice(0, 200),
              productCandidate:
                !!el.closest(
                  '.product, li.product, [class*="product-card"], [class*="product-item"]',
                ) &&
                !el.closest(
                  '.add_to_cart_button, .added_to_cart, [class*="cart-button"]',
                ),
              inBreadcrumb,
              inNav,
              visible: true,
            });
          });
        });

        links.sort((a, b) => b.inBreadcrumb - a.inBreadcrumb || b.inNav - a.inNav);

        return {
          title: document.title || "",
          url: location.href,
          heading: ((document.querySelector("h1") || {}).innerText || "").trim().slice(0, 160),
          fieldCount: fields.length,
          linkCount: links.length,
          fields: fields.slice(0, 40),
          swatches,
          swatchGroupCount: swatches.length,
          links: links.slice(0, 50),
        };
      },
    });
    const inventory = result || {
      title: "",
      url: "",
      heading: "",
      fieldCount: 0,
      linkCount: 0,
      fields: [],
      links: [],
    };
    return { result: JSON.stringify(inventory) };
  }

  async _queryProp(selector, prop) {
    const tab = await this._usableTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [selector, prop],
      func: (sel, p) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        if (p === "href") return el.href || el.getAttribute("href") || "";
        if (p === "text" || p === "innerText") {
          return (el.innerText || el.textContent || "").trim().slice(0, 200);
        }
        if (p === "html") return (el.innerHTML || "").slice(0, 2000);
        if (p === "value") return ("value" in el ? el.value : "").toString().slice(0, 200);
        return null;
      },
    });
    return { result: result == null ? "" : String(result) };
  }

  async _findLinkByText(text, breadcrumbOnly) {
    const tab = await this._usableTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [text, Boolean(breadcrumbOnly)],
      func: (want, crumbOnly) => {
        const target = String(want || "").trim().toLowerCase();
        const anchors = Array.from(document.querySelectorAll("a[href]"));
        const match = anchors.find((a) => {
          const t = (a.innerText || "").trim().replace(/\s+/g, " ").toLowerCase();
          if (t !== target && !t.includes(target)) return false;
          if (!crumbOnly) return true;
          return !!(
            a.closest('[class*="breadcrumb"]') ||
            a.closest(".elementor-breadcrumb") ||
            a.closest('[aria-label*="breadcrumb"]')
          );
        });
        if (!match) return null;
        const href = match.href || match.getAttribute("href") || "";
        const attr = match.getAttribute("href") || "";
        return {
          text: (match.innerText || "").trim().replace(/\s+/g, " ").slice(0, 80),
          href,
          selector: attr
            ? 'a[href="' + attr.replace(/"/g, '\\"') + '"]'
            : "a",
          inBreadcrumb: !!(
            match.closest('[class*="breadcrumb"]') ||
            match.closest(".elementor-breadcrumb")
          ),
        };
      },
    });
    return { result: result ? JSON.stringify(result) : "" };
  }

  async _executeJs(script) {
    const raw = String(script || "").trim();
    const code = raw
      .replace(/^return\s+/i, "")
      .replace(/;+\s*$/, "")
      .trim();

    // Builtins (preferred — never uses eval)
    if (!code || code === "__PAGE_META__" || code === "({ title: document.title || '', url: location.href })") {
      return this._pageMeta();
    }
    if (code === "__RESPONSIVE_CHECK__" || code === "__VIEWPORT_AUDIT__") {
      const tab = await this._usableTab();
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const de = document.documentElement;
          const body = document.body;
          const scrollWidth = Math.max(de.scrollWidth, body ? body.scrollWidth : 0);
          const clientWidth = de.clientWidth;
          const overflow = scrollWidth > clientWidth + 2;
          return {
            url: location.href,
            title: document.title || "",
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            scrollWidth,
            clientWidth,
            hasHorizontalOverflow: overflow,
            overflowPx: overflow ? scrollWidth - clientWidth : 0,
          };
        },
      });
      return { result };
    }
    if (
      code === "__PAGE_INVENTORY__" ||
      (code.includes("linkCount") && code.includes("querySelectorAll") && code.length > 400)
    ) {
      return this._pageInventory();
    }

    // location / title
    if (/^(window\.)?location\.href$/i.test(code) || code === "location.href") {
      const tab = await this._usableTab();
      const fresh = await chrome.tabs.get(tab.id);
      const [{ result: loc }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => location.href,
      });
      return { result: loc || fresh.url || "" };
    }
    if (code === "document.title") {
      return this._pageMeta().then((r) => {
        try {
          return { result: JSON.parse(r.result).title || "" };
        } catch (_) {
          return { result: "" };
        }
      });
    }

    // document.querySelector('...').href / innerText
    const qsProp = code.match(
      /^document\.querySelector\((['"])(.*?)\1\)\s*(?:\?\.|\.)(href|innerText|textContent|value)\s*(?:\?\?|\|\|).*$/,
    ) || code.match(
      /^document\.querySelector\((['"])(.*?)\1\)\s*(?:\?\.|\.)(href|innerText|textContent|value)$/,
    );
    if (qsProp) {
      const prop = qsProp[3] === "textContent" ? "text" : qsProp[3];
      return this._queryProp(qsProp[2], prop);
    }

    // Helper: __LINK_BY_TEXT__:"Services" or __BREADCRUMB_LINK__:"Services"
    const linkByText = code.match(/^__((?:BREADCRUMB_)?LINK_BY_TEXT)__:(.+)$/i);
    if (linkByText) {
      return this._findLinkByText(linkByText[2].trim(), /BREADCRUMB/i.test(linkByText[1]));
    }

    // Object literal meta requests from connect/execute agents
    if (code.includes("document.title") && code.includes("location.href")) {
      return this._pageMeta();
    }

    // Last resort: static DOM probe summarizing breadcrumbs + location
    // (never eval — MV3 returns undefined)
    const tab = await this._usableTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [code.slice(0, 300)],
      func: (snippet) => {
        const crumbs = Array.from(
          document.querySelectorAll(
            '[class*="breadcrumb"] a[href], .elementor-breadcrumb a[href], [aria-label*="breadcrumb"] a[href]',
          ),
        ).map((a) => ({
          text: (a.innerText || "").trim().replace(/\s+/g, " ").slice(0, 60),
          href: a.href || "",
        }));
        return JSON.stringify({
          note: "eval blocked under MV3; returned page probe instead of running arbitrary JS",
          snippet: snippet,
          url: location.href,
          title: document.title || "",
          breadcrumbs: crumbs.slice(0, 20),
        });
      },
    });
    return { result: result || "" };
  }

  async _pageAction(kind, params) {
    const tab = await this._usableTab();
    const selector = params.selector;
    const text = params.text || "";
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [kind, selector, text, Boolean(params.clearFirst ?? true)],
      func: (k, sel, txt, clearFirst) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`Element not found: ${sel}`);

        try {
          el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        } catch (_) {
          /* ignore */
        }

        const fire = (type) => {
          el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
        };

        if (k === "click") {
          if (typeof el.focus === "function") el.focus();
          // Keep QA on one tab — don't open ChatGPT/other sites in a new tab
          try {
            if (el.tagName && el.tagName.toLowerCase() === "a") {
              el.setAttribute("target", "_self");
              el.removeAttribute("target");
            }
          } catch (_) {
            /* ignore */
          }

          const rect = el.getBoundingClientRect();
          const x = Math.max(1, Math.floor(rect.left + rect.width / 2));
          const y = Math.max(1, Math.floor(rect.top + rect.height / 2));

          // Visible pointer (not the OS cursor — Chrome extensions cannot move that
          // without the debugger API)
          let cur = document.getElementById("__qa_mouse_pointer__");
          if (!cur) {
            cur = document.createElement("div");
            cur.id = "__qa_mouse_pointer__";
            cur.style.cssText =
              "position:fixed;z-index:2147483647;width:18px;height:18px;border:2px solid #e11;" +
              "border-radius:50%;background:rgba(225,17,17,.35);pointer-events:none;" +
              "transform:translate(-50%,-50%);transition:top .2s ease,left .2s ease;";
            document.documentElement.appendChild(cur);
          }
          cur.style.left = `${x}px`;
          cur.style.top = `${y}px`;

          const opts = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: 1,
          };
          el.dispatchEvent(new MouseEvent("pointerover", opts));
          el.dispatchEvent(new MouseEvent("mouseover", opts));
          el.dispatchEvent(new MouseEvent("pointermove", opts));
          el.dispatchEvent(new MouseEvent("mousemove", opts));
          el.dispatchEvent(new MouseEvent("pointerdown", opts));
          el.dispatchEvent(new MouseEvent("mousedown", opts));
          el.dispatchEvent(new MouseEvent("pointerup", opts));
          el.dispatchEvent(new MouseEvent("mouseup", opts));
          el.dispatchEvent(new MouseEvent("click", opts));
          // Fallback for stubborn controls
          try {
            el.click();
          } catch (_) {
            /* ignore */
          }
          fire("change");

          const hrefBefore = el.href || el.getAttribute("href") || "";
          const linkText = (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 80);
          return {
            clicked: sel,
            tag: el.tagName.toLowerCase(),
            href: hrefBefore,
            text: linkText,
            pointer: { x, y },
          };
        }

        if (k === "type") {
          const tag = el.tagName.toLowerCase();
          if (typeof el.focus === "function") el.focus();

          // <select> — set value / match option text
          if (tag === "select") {
            const options = Array.from(el.options || []);
            let matched = options.find((o) => o.value === txt);
            if (!matched) {
              matched = options.find(
                (o) => (o.text || "").trim().toLowerCase() === String(txt).trim().toLowerCase(),
              );
            }
            if (!matched) {
              matched = options.find((o) =>
                (o.text || "").toLowerCase().includes(String(txt).trim().toLowerCase()),
              );
            }
            if (!matched) throw new Error(`No option matching "${txt}" on ${sel}`);
            el.value = matched.value;
            fire("input");
            fire("change");
            return { typed: true, tag: "select", value: el.value };
          }

          // checkbox / radio
          const typ = (el.getAttribute("type") || "").toLowerCase();
          if (typ === "checkbox" || typ === "radio") {
            const wantOn = !/^(0|false|no|off)$/i.test(String(txt).trim());
            if (el.checked !== wantOn) el.click();
            fire("change");
            return { typed: true, tag: typ, checked: el.checked };
          }

          // text-like inputs / textarea / contenteditable
          if (clearFirst && "value" in el) el.value = "";
          if ("value" in el) {
            el.value = (clearFirst ? "" : el.value || "") + txt;
            // Native setter helps some React-controlled inputs
            try {
              const proto =
                tag === "textarea"
                  ? window.HTMLTextAreaElement.prototype
                  : window.HTMLInputElement.prototype;
              const desc = Object.getOwnPropertyDescriptor(proto, "value");
              if (desc && desc.set) desc.set.call(el, el.value);
            } catch (_) {
              /* ignore */
            }
            fire("input");
            fire("change");
            fire("keyup");
          } else if (el.isContentEditable) {
            el.textContent = txt;
            fire("input");
          } else {
            el.textContent = txt;
          }
          return { typed: true, tag, value: ("value" in el ? el.value : "").toString().slice(0, 80) };
        }

        return {};
      },
    });

    const out = result || {};
    if (kind === "click") {
      // Give navigation a moment, then read URL from the tab API (no eval)
      await new Promise((r) => setTimeout(r, 400));
      try {
        const fresh = await chrome.tabs.get(tab.id);
        out.url = fresh.url || "";
        out.title = fresh.title || "";
        this._boundTabId = fresh.id;
      } catch (_) {
        /* ignore */
      }
    }
    return out;
  }

  /**
   * Ensure content/form_semantics.js + actions.js + content.js are available on the QA tab.
   */
  async _ensureContentScript(tabId) {
    const ping = async () => {
      try {
        const pong = await chrome.tabs.sendMessage(tabId, { type: "PN_PING" });
        return Boolean(pong?.ok);
      } catch (_) {
        return false;
      }
    };

    if (await ping()) return true;

    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/form_semantics.js", "content/actions.js", "content/content.js"],
      });
    } catch (err) {
      throw new GatewayActionError(
        "CONTENT_SCRIPT_UNAVAILABLE",
        `Cannot inject content scripts: ${String(err?.message || err)}. ` +
          "Restricted pages (chrome://, Web Store, PDF viewer) cannot be automated.",
        { retryable: false },
      );
    }

    await this._sleep(150);
    if (await ping()) return true;

    throw new GatewayActionError(
      "CONTENT_SCRIPT_UNAVAILABLE",
      "Content scripts injected but PN_PING failed. Reload the tab and retry.",
      { retryable: true, nextAction: "read_page" },
    );
  }

  async _sendToContent(tabId, message) {
    await this._ensureContentScript(tabId);
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      await this._ensureContentScript(tabId);
      return chrome.tabs.sendMessage(tabId, message);
    }
  }

  async _pageMetaLite(tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      return { url: tab.url || "", title: tab.title || "" };
    } catch (_) {
      return { url: "", title: "" };
    }
  }

  /**
   * Semantic page snapshot via shared content script (never screenshots).
   */
  async _readPage(_params = {}) {
    const tab = await this._usableTab();
    const res = await this._sendToContent(tab.id, { type: "PN_SNAPSHOT" });
    if (!res?.ok || !res.snapshot) {
      throw new GatewayActionError(
        "ACTION_FAILED",
        res?.message || "read_page failed to build snapshot",
        { retryable: true, nextAction: "read_page" },
      );
    }
    return {
      success: true,
      snapshot: res.snapshot,
    };
  }

  /**
   * Map gateway *_ref actions → PN_ACTION with snapshotId + ref.
   */
  async _refAction(gatewayAction, pageType, params = {}) {
    const tab = await this._usableTab();
    const ref = params.ref;
    const snapshotId = params.snapshotId;
    const needsRef = pageType !== "pressKey";
    if (needsRef && !ref) {
      throw new GatewayActionError("INVALID_PARAMS", "ref is required", {
        retryable: true,
        nextAction: "read_page",
      });
    }
    if (needsRef && !snapshotId) {
      throw new GatewayActionError(
        "STALE_SNAPSHOT",
        "snapshotId is required for ref actions. Call read_page first.",
        { retryable: true, nextAction: "read_page" },
      );
    }
    if (ref && !snapshotId) {
      throw new GatewayActionError(
        "STALE_SNAPSHOT",
        "snapshotId is required when ref is provided. Call read_page first.",
        { retryable: true, nextAction: "read_page" },
      );
    }

    const before = await this._pageMetaLite(tab.id);

    const action = {
      type: pageType,
      ref,
      snapshotId,
    };
    if (pageType === "type") {
      action.text = params.text ?? "";
      action.clearFirst = params.clearFirst !== false;
      action.pressEnter = Boolean(params.pressEnter);
    }
    if (pageType === "select") {
      action.value = params.value ?? params.text ?? "";
    }
    if (pageType === "setChecked") {
      action.checked = params.checked !== false && params.checked !== 0 && params.checked !== "false";
    }
    if (pageType === "pressKey") {
      action.key = params.key || "Enter";
    }
    if (pageType === "scroll") {
      // scroll by ref
      action.ref = ref;
    }

    const res = await this._sendToContent(tab.id, {
      type: "PN_ACTION",
      action,
      pace: {
        typeDelayMs: Number(params.typeDelayMs) || 40,
        clickDelayMs: Number(params.clickDelayMs) || 350,
        clearFirst: action.clearFirst,
      },
    });

    if (res && res.ok === false) {
      throw new GatewayActionError(
        res.code || "ACTION_FAILED",
        res.message || `${gatewayAction} failed`,
        {
          retryable: res.retryable !== false,
          nextAction: res.nextAction || "read_page",
          target: res.target,
          expectedValueLength: res.expectedValueLength,
          actualValueLength: res.actualValueLength,
          before: res.before,
          after: res.after,
          verification: res.verification,
        },
      );
    }

    // Allow navigation / SPA updates to settle briefly
    await this._sleep(350);
    const after = await this._pageMetaLite(tab.id);
    const navigationOccurred = Boolean(before.url && after.url && before.url !== after.url);

    const target = res?.target || {};
    const fieldLabel = target.fieldKey
      ? `${gatewayAction} ${target.fieldKey} [${target.accessibleName || ""}, ${target.tag || ""}${target.type ? "=" + target.type : target.role ? "=" + target.role : ""}]`
      : null;
    const label = fieldLabel || res?.message || gatewayAction;
    console.log(`[GatewayHandler] ${label}`);

    return {
      success: true,
      action: gatewayAction,
      snapshotId,
      ref,
      target: res?.target || undefined,
      before: res?.before || before,
      after: res?.after || after,
      verification: res?.verification || undefined,
      navigationOccurred,
      message: label,
      detail: res || {},
    };
  }

  /**
   * Resolve a ref's current viewport bounding box (scrolls into view first).
   * Used by mouse_*_ref actions to get real CDP coordinates for a ref.
   */
  async _resolveRefRect(tabId, ref, snapshotId) {
    const res = await this._sendToContent(tabId, {
      type: "PN_RESOLVE_REF_RECT",
      action: { ref, snapshotId },
    });
    if (!res || res.ok === false) {
      throw new GatewayActionError(
        res?.code || "ACTION_FAILED",
        res?.message || `Could not resolve rect for ${ref}`,
        {
          retryable: res?.retryable !== false,
          nextAction: res?.nextAction || "read_page",
        },
      );
    }
    return res;
  }

  /**
   * Real CDP mouse actions resolved by ref (not selector): move / click /
   * double-click / hover. Opt-in alternative to the DOM-event *_ref actions —
   * falls back to the DOM path if CDP attach/dispatch fails.
   */
  async _mouseRefAction(gatewayAction, mouseOp, params = {}) {
    const ref = params.ref;
    const snapshotId = params.snapshotId;
    if (!ref) {
      throw new GatewayActionError("INVALID_PARAMS", "ref is required", {
        retryable: true,
        nextAction: "read_page",
      });
    }
    if (!snapshotId) {
      throw new GatewayActionError(
        "STALE_SNAPSHOT",
        "snapshotId is required for ref actions. Call read_page first.",
        { retryable: true, nextAction: "read_page" },
      );
    }

    const tab = await this._usableTab();
    await chrome.tabs.update(tab.id, { active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {
      /* ignore */
    }

    // Resolve once, let scrollIntoView settle, then re-measure (page may have moved).
    let rect = await this._resolveRefRect(tab.id, ref, snapshotId);
    await this._sleep(150);
    rect = await this._resolveRefRect(tab.id, ref, snapshotId);

    if (rect.disabled) {
      throw new GatewayActionError(
        "ELEMENT_DISABLED",
        `Element ${ref} is disabled.`,
        { retryable: false },
      );
    }
    if (!rect.visible) {
      throw new GatewayActionError(
        "ELEMENT_NOT_VISIBLE",
        `Element ${ref} has no visible bounding box.`,
        { retryable: true, nextAction: "read_page" },
      );
    }

    Logger.info("cdp mouse ref action", { gatewayAction, ref, x: rect.x, y: rect.y });

    const domFallbackMap = {
      mouse_move_ref: () => this._refAction("hover_ref", "hover", params),
      mouse_hover_ref: () => this._refAction("hover_ref", "hover", params),
      mouse_click_ref: () => this._refAction("click_ref", "click", params),
      mouse_double_click_ref: () =>
        this._refAction("double_click_ref", "doubleClick", params),
    };

    try {
      await this._withDebugger(tab.id, async () => {
        if (mouseOp === "click") {
          await this._cdpMouseClick(tab.id, rect.x, rect.y);
        } else if (mouseOp === "doubleClick") {
          await this._cdpMouseDoubleClick(tab.id, rect.x, rect.y);
        } else {
          // "move" / "hover" — tween only, no press/release.
          await this._cdpMouseMoveTo(tab.id, rect.x, rect.y);
        }
      });
    } catch (err) {
      Logger.warn(
        `${gatewayAction} CDP failed — DOM fallback`,
        String(err?.message || err),
      );
      return domFallbackMap[gatewayAction]();
    }

    await this._sleep(mouseOp === "click" || mouseOp === "doubleClick" ? 400 : 100);
    const fresh = await chrome.tabs.get(tab.id);
    this._boundTabId = fresh.id;

    return {
      success: true,
      action: gatewayAction,
      ref,
      snapshotId,
      tag: rect.tag,
      pointer: { x: rect.x, y: rect.y },
      url: fresh.url || "",
      title: fresh.title || "",
      via: "chrome.debugger",
    };
  }

  async _waitForPage(params = {}) {
    const tab = await this._usableTab();
    const res = await this._sendToContent(tab.id, {
      type: "PN_WAIT_FOR_PAGE",
      params: {
        timeoutMs: Number(params.timeoutMs) || 10000,
        quietPeriodMs: Number(params.quietPeriodMs) || 500,
      },
    });
    if (!res?.ok && !res?.success) {
      throw new GatewayActionError(
        "PAGE_NOT_READY",
        res?.message || "wait_for_page failed",
        { retryable: true, nextAction: "wait_for_page" },
      );
    }
    return {
      success: true,
      readyState: res.readyState,
      url: res.url,
      title: res.title,
      quietForMs: res.quietForMs,
      timedOut: Boolean(res.timedOut),
      urlChanged: Boolean(res.urlChanged),
    };
  }

  async _sha256Base64(b64) {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch (_) {
      return "";
    }
  }

  async _captureVisiblePng(tab) {
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {
      /* ignore */
    }
    await chrome.tabs.update(tab.id, { active: true });
    let lastErr = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await this._sleep(200 * attempt);
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        const b64 = (dataUrl || "").replace(/^data:image\/png;base64,/, "");
        if (!b64) throw new Error("empty proof payload");
        return b64;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("captureVisibleTab failed");
  }

  async _captureFullPagePng(tab) {
    try {
      return await this._withDebugger(tab.id, async () => {
        const result = await this._cdp(tab.id, "Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: true,
          fromSurface: true,
        });
        if (!result?.data) throw new Error("CDP screenshot empty");
        return result.data;
      });
    } catch (err) {
      Logger.warn("full-page CDP proof failed; falling back to visible tab", {
        message: String(err?.message || err),
      });
      return this._captureVisiblePng(tab);
    }
  }

  /**
   * Final evidence screenshot — clears agent artifacts first; not for step loops.
   */
  async _captureProof(params = {}) {
    const tab = await this._usableTab();
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {
      /* ignore */
    }
    await chrome.tabs.update(tab.id, { active: true });

    try {
      await this._waitForPage({
        timeoutMs: Number(params.settleTimeoutMs) || 8000,
        quietPeriodMs: Number(params.quietPeriodMs) || 400,
      });
    } catch (_) {
      /* continue — still try to capture */
    }

    if (params.targetRef && params.snapshotId) {
      try {
        await this._sendToContent(tab.id, {
          type: "PN_ACTION",
          action: {
            type: "scroll",
            ref: params.targetRef,
            snapshotId: params.snapshotId,
          },
        });
        await this._sleep(250);
      } catch (_) {
        /* ignore scroll failures for proof */
      }
    }

    try {
      await this._sendToContent(tab.id, { type: "PN_CLEAR_AGENT_ARTIFACTS" });
    } catch (_) {
      /* ignore */
    }
    await this._sleep(180);

    let b64;
    try {
      b64 = params.fullPage
        ? await this._captureFullPagePng(tab)
        : await this._captureVisiblePng(tab);
    } catch (err) {
      throw new GatewayActionError(
        "PROOF_CAPTURE_FAILED",
        String(err?.message || err),
        { retryable: true },
      );
    }

    const fresh = await chrome.tabs.get(tab.id);
    const sha256 = await this._sha256Base64(b64);
    const proofId = `proof-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    let viewport = { width: 0, height: 0 };
    try {
      const [{ result: vp }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({ width: window.innerWidth, height: window.innerHeight }),
      });
      if (vp) viewport = vp;
    } catch (_) {
      /* ignore */
    }

    return {
      success: true,
      proof: {
        proofId,
        capturedAt: new Date().toISOString(),
        purpose: params.purpose || "final_confirmation",
        status: params.status || "",
        summary: params.summary || "",
        url: fresh.url || "",
        title: fresh.title || "",
        targetRef: params.targetRef || null,
        viewport,
        mimeType: "image/png",
        screenshot: b64,
        sha256,
        fullPage: Boolean(params.fullPage),
      },
    };
  }
}
