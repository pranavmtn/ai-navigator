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
  NAVIGATE_BACK: "navigate_back",
  NAVIGATE_FORWARD: "navigate_forward",
  SCROLL: "scroll",
  SET_VIEWPORT: "set_viewport",
  // DOM-first / ref-based (v1.4+)
  READ_PAGE: "read_page",
  CLICK_REF: "click_ref",
  DOUBLE_CLICK_REF: "double_click_ref",
  HOVER_REF: "hover_ref",
  TYPE_REF: "type_ref",
  CLEAR_REF: "clear_ref",
  SELECT_REF: "select_ref",
  SET_CHECKED_REF: "set_checked_ref",
  PRESS_KEY: "press_key",
  SCROLL_REF: "scroll_ref",
  WAIT_FOR_PAGE: "wait_for_page",
  CAPTURE_PROOF: "capture_proof",
  // Optional real-mouse CDP ref actions (opt-in; DOM *_ref stays default)
  MOUSE_MOVE_REF: "mouse_move_ref",
  MOUSE_CLICK_REF: "mouse_click_ref",
  MOUSE_DOUBLE_CLICK_REF: "mouse_double_click_ref",
  MOUSE_HOVER_REF: "mouse_hover_ref",
  // Optional Chrome Debugger API
  START_DEBUG_SESSION: "start_debug_session",
  GET_CONSOLE_LOGS: "get_console_logs",
  GET_NETWORK_LOGS: "get_network_logs",
  GET_JAVASCRIPT_ERRORS: "get_javascript_errors",
  CAPTURE_FULL_PAGE: "capture_full_page",
  STOP_DEBUG_SESSION: "stop_debug_session",
});

// Future placeholders — add actions as they are implemented
export const Cookies = Object.freeze({});
export const Console = Object.freeze({
  GET_LOGS: "get_console_logs",
});
export const Network = Object.freeze({
  GET_LOGS: "get_network_logs",
});
export const Javascript = Object.freeze({
  GET_ERRORS: "get_javascript_errors",
});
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
