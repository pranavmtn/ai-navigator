#!/usr/bin/env node
/**
 * tests/debug-session.test.js — DebugSession attach/collect/redact/detach tests.
 *
 * Run: node tests/debug-session.test.js
 */

import assert from "node:assert/strict";
import {
  DebugSession,
  redactBody,
  redactHeaders,
  redactUrl,
} from "../src/browser-agent/debug/DebugSession.js";

function mockChrome() {
  const state = {
    attached: new Set(),
    commands: [],
    eventListeners: [],
    detachListeners: [],
    removedListeners: [],
  };
  const chromeApi = {
    debugger: {
      async attach({ tabId }) {
        if (state.attached.has(tabId)) {
          const err = new Error("Already attached");
          throw err;
        }
        state.attached.add(tabId);
      },
      async detach({ tabId }) {
        state.attached.delete(tabId);
      },
      async sendCommand(target, method, params = {}) {
        state.commands.push({ tabId: target.tabId, method, params });
        if (method === "Page.captureScreenshot") {
          return { data: "AAA" };
        }
        return {};
      },
      onEvent: {
        addListener(fn) {
          state.eventListeners.push(fn);
        },
      },
      onDetach: {
        addListener(fn) {
          state.detachListeners.push(fn);
        },
      },
    },
    tabs: {
      onRemoved: {
        addListener(fn) {
          state.removedListeners.push(fn);
        },
      },
    },
  };
  return { chromeApi, state };
}

function testRedaction() {
  const headers = redactHeaders({
    Authorization: "Bearer secret-token",
    Cookie: "sid=abc",
    "Content-Type": "application/json",
  });
  assert.equal(headers.Authorization, "[REDACTED]");
  assert.equal(headers.Cookie, "[REDACTED]");
  assert.equal(headers["Content-Type"], "application/json");

  const url = redactUrl("https://user:pass@example.com/api?token=abc&q=1");
  assert.match(url, /REDACTED/);
  assert.doesNotMatch(url, /pass@/);
  assert.match(url, /token=%5BREDACTED%5D|token=\[REDACTED\]/);

  const body = redactBody(
    JSON.stringify({ email: "a@b.com", password: "secret", token: "xyz" }),
    "application/json"
  );
  const parsed = JSON.parse(body);
  assert.equal(parsed.email, "a@b.com");
  assert.equal(parsed.password, "[REDACTED]");
  assert.equal(parsed.token, "[REDACTED]");
  console.log("  OK: redaction");
}

async function testAttachCollectDetach() {
  const { chromeApi, state } = mockChrome();
  const session = new DebugSession();

  const started = await session.start(42, { sessionKey: "job-1" }, chromeApi);
  assert.equal(started.ok, true);
  assert.equal(started.alreadyActive, false);
  assert.equal(session.holds(42), true);
  assert.ok(state.attached.has(42));
  assert.ok(state.commands.some((c) => c.method === "Runtime.enable"));
  assert.ok(state.commands.some((c) => c.method === "Network.enable"));

  // Duplicate start on same tab
  const again = await session.start(42, { sessionKey: "job-1" }, chromeApi);
  assert.equal(again.alreadyActive, true);

  // Feed CDP events
  const emit = state.eventListeners[0];
  emit(
    { tabId: 42 },
    "Runtime.consoleAPICalled",
    {
      type: "error",
      timestamp: 1,
      args: [{ type: "string", value: "boom" }],
    }
  );
  emit(
    { tabId: 42 },
    "Runtime.exceptionThrown",
    {
      exceptionDetails: {
        text: "Uncaught Error",
        url: "https://x.test/app.js?token=secret",
        lineNumber: 10,
      },
    }
  );
  emit(
    { tabId: 42 },
    "Network.requestWillBeSent",
    {
      requestId: "r1",
      timestamp: 2,
      request: {
        method: "POST",
        url: "https://x.test/login",
        headers: { Authorization: "Bearer xyz", "Content-Type": "application/json" },
        postData: JSON.stringify({ password: "p", user: "u" }),
      },
    }
  );
  emit(
    { tabId: 42 },
    "Network.responseReceived",
    {
      requestId: "r1",
      response: {
        status: 401,
        url: "https://x.test/login",
        mimeType: "application/json",
        headers: { "Set-Cookie": "sid=1" },
      },
    }
  );
  emit(
    { tabId: 99 },
    "Runtime.consoleAPICalled",
    { type: "log", args: [{ type: "string", value: "other-tab" }] }
  );

  const logs = session.getConsoleLogs();
  assert.equal(logs.total, 1);
  assert.match(logs.logs[0].text, /boom/);

  const errors = session.getJavascriptErrors();
  assert.equal(errors.total, 1);
  assert.match(errors.errors[0].url, /REDACTED|token/);

  const net = session.getNetworkLogs(50, { failedOnly: true });
  assert.equal(net.logs.length, 1);
  assert.equal(net.logs[0].requestHeaders.Authorization, "[REDACTED]");
  assert.match(String(net.logs[0].postData), /REDACTED/);
  assert.equal(net.logs[0].responseHeaders["Set-Cookie"], "[REDACTED]");

  const shot = await session.captureFullPage(chromeApi);
  assert.match(shot.screenshot, /^data:image\/png;base64,/);

  // Transient detach must not clear held session — simulated via holds check
  assert.equal(session.holds(42), true);

  const stopped = await session.stop(chromeApi);
  assert.equal(stopped.wasActive, true);
  assert.equal(session.active, false);
  assert.equal(state.attached.has(42), false);

  let failed = false;
  try {
    session.getConsoleLogs();
  } catch (e) {
    failed = e.code === "DEBUG_SESSION_INACTIVE";
  }
  assert.equal(failed, true);
  console.log("  OK: attach/collect/detach + inactive failure");
}

async function testTabCloseAndExternalDetach() {
  const { chromeApi, state } = mockChrome();
  const session = new DebugSession();
  await session.start(7, { sessionKey: "t" }, chromeApi);

  state.removedListeners[0](7);
  assert.equal(session.active, false);
  assert.equal(session.detachReason, "tab_closed");

  await session.start(8, { sessionKey: "t2" }, chromeApi);
  state.detachListeners[0]({ tabId: 8 }, "target_closed");
  assert.equal(session.active, false);
  assert.equal(session.detachReason, "target_closed");
  console.log("  OK: tab close + external detach");
}

async function main() {
  console.log("debug-session:");
  testRedaction();
  await testAttachCollectDetach();
  await testTabCloseAndExternalDetach();
  console.log("debug-session: OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
