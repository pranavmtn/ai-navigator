/**
 * All known actions grouped by domain.
 */

export const Tabs = Object.freeze({
  LIST: "tabs.list",
  ACTIVE: "tabs.active",
  OPEN: "tabs.open",
  CLOSE: "tabs.close",
  RELOAD: "tabs.reload",
  FOCUS: "tabs.focus",
});

export const Dom = Object.freeze({
  EXTRACT: "dom.extract",
  QUERY: "dom.query",
  HTML: "dom.html",
  CLICK: "dom.click",
  TYPE: "dom.type",
  EXISTS: "dom.exists",
  WAIT: "dom.wait",
});

export const Screenshot = Object.freeze({
  CAPTURE: "screenshot.capture",
});

export const Storage = Object.freeze({
  GET: "storage.get",
  SET: "storage.set",
});

export const System = Object.freeze({
  PING: "system.ping",
});

/** Gateway protocol actions (from QA Browser Gateway). */
export const Gateway = Object.freeze({
  OPEN_URL: "open_url",
  CLICK: "click",
  TYPE: "type",
  EXTRACT_DOM: "extract_dom",
  SCREENSHOT: "screenshot",
  EXECUTE_JS: "execute_js",
  RELOAD: "reload",
  CLOSE_TAB: "close_tab",
});

// Future placeholders — add actions as they are implemented
export const Cookies = Object.freeze({});
export const Console = Object.freeze({});
export const Network = Object.freeze({});
export const Javascript = Object.freeze({});
export const Forms = Object.freeze({});
export const Downloads = Object.freeze({});

/** Flat set of all currently defined action strings. */
export const ALL_ACTIONS = Object.freeze(
  new Set([
    ...Object.values(Tabs),
    ...Object.values(Dom),
    ...Object.values(Screenshot),
    ...Object.values(Storage),
    ...Object.values(System),
    ...Object.values(Gateway),
  ])
);
