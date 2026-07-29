/**
 * Handles Browser Gateway actions (open_url, click, type, screenshot, …)
 * using Chrome extension APIs.
 */

import { BaseHandler } from "../dispatcher/BaseHandler.js";
import { Logger } from "../Logger.js";
import { PROTOCOL_VERSION } from "../protocol/ProtocolVersion.js";

const GATEWAY_ACTIONS = new Set([
  "open_url",
  "click",
  "type",
  "extract_dom",
  "screenshot",
  "execute_js",
  "reload",
  "close_tab",
  "system.ping",
]);

export class GatewayHandler extends BaseHandler {
  canHandle(action) {
    return GATEWAY_ACTIONS.has(action);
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
        return this._screenshot();

      case "extract_dom":
        return this._extractDom(params.selector || "body");

      case "execute_js":
        return this._executeJs(params.script || "");

      case "click":
        return this._pageAction("click", params);

      case "type":
        return this._pageAction("type", params);

      case "reload": {
        const tab = await this._usableTab();
        await chrome.tabs.reload(tab.id);
        return { url: tab.url };
      }

      case "close_tab": {
        const tab = await this._usableTab();
        await chrome.tabs.remove(tab.id);
        return { closed: true };
      }

      default:
        return { success: false, message: `Unhandled gateway action: ${action}` };
    }
  }

  /** Prefer a normal http(s) tab; skip chrome:// and the side panel. */
  async _usableTab() {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const httpTab = tabs.find(
      (t) => t.id && t.url && /^https?:/i.test(t.url),
    );
    if (httpTab) return httpTab;
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active?.id) return active;
    throw new Error("No usable browser tab");
  }

  async _openUrl(url) {
    if (!url) throw new Error("url required");
    Logger.info("open_url", url);

    // Always open/navigate a real tab — never the side panel / chrome:// pages
    let tab;
    try {
      const existing = await this._usableTab();
      if (existing?.id && /^https?:/i.test(existing.url || "")) {
        tab = await chrome.tabs.update(existing.id, { url, active: true });
      } else {
        tab = await chrome.tabs.create({ url, active: true });
      }
    } catch (_) {
      tab = await chrome.tabs.create({ url, active: true });
    }

    // Wait until the tab finishes loading (max ~35s)
    await this._waitTabComplete(tab.id, 35_000);
    const fresh = await chrome.tabs.get(tab.id);
    return { url: fresh.url, title: fresh.title || "" };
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

  async _screenshot() {
    const tab = await this._usableTab();
    await chrome.tabs.update(tab.id, { active: true });
    await new Promise((r) => setTimeout(r, 200));
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const b64 = (dataUrl || "").replace(/^data:image\/png;base64,/, "");
    return { screenshot: b64 };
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

  async _executeJs(script) {
    const tab = await this._usableTab();
    // Avoid eval() — blocked/unreliable under MV3 isolated worlds (returns undefined).
    // Wrap as an expression so both IIFEs and bare expressions work.
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [script],
      func: (code) => {
        const value = new Function(`"use strict"; return (${code});`)();
        if (typeof value === "string") return value;
        try {
          return JSON.stringify(value);
        } catch (_) {
          return String(value);
        }
      },
    });
    return { result: result ?? "" };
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
        if (k === "click") {
          el.click();
          return { clicked: sel };
        }
        if (k === "type") {
          el.focus();
          if (clearFirst && "value" in el) el.value = "";
          if ("value" in el) {
            el.value = (el.value || "") + txt;
            el.dispatchEvent(new Event("input", { bubbles: true }));
          } else {
            el.textContent = txt;
          }
          return { typed: true };
        }
        return {};
      },
    });
    return result || {};
  }
}
