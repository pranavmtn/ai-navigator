#!/usr/bin/env node
/**
 * tests/mouse-ref-actions.test.js — CDP real-mouse *_ref action tests.
 *
 * Run: node tests/mouse-ref-actions.test.js
 */

import assert from "node:assert/strict";

function mockChrome({ rectQueue, failCdp = false } = {}) {
  const state = {
    attached: new Set(),
    detached: [],
    sentMessages: [],
    cdpCommands: [],
  };

  const nextRect = () =>
    rectQueue.length > 1 ? rectQueue.shift() : rectQueue[0];

  const chromeApi = {
    tabs: {
      async get(tabId) {
        return { id: tabId, url: "https://example.com/", title: "Example" };
      },
      async update() {
        return {};
      },
      async sendMessage(_tabId, message) {
        state.sentMessages.push(message);
        if (message.type === "PN_PING") return { ok: true, snapshotId: "snap-1" };
        if (message.type === "PN_RESOLVE_REF_RECT") return nextRect();
        if (message.type === "PN_ACTION") {
          return { ok: true, target: { fieldKey: "e5" } };
        }
        return { ok: false, message: "unhandled" };
      },
      onUpdated: { addListener() {}, removeListener() {} },
    },
    windows: {
      async update() {
        return {};
      },
    },
    scripting: {
      async executeScript() {
        return [{ result: null }];
      },
    },
    debugger: {
      async attach({ tabId }) {
        if (failCdp) throw new Error("Cannot attach to this target");
        state.attached.add(tabId);
      },
      async detach({ tabId }) {
        state.attached.delete(tabId);
        state.detached.push(tabId);
      },
      async sendCommand(target, method, params) {
        state.cdpCommands.push({ tabId: target.tabId, method, params });
        return {};
      },
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
    },
    storage: {
      local: {
        async get() {
          return {};
        },
      },
    },
  };

  return { chromeApi, state };
}

async function loadHandler(chromeApi) {
  globalThis.chrome = chromeApi;
  // Cache-bust so each test gets a fresh module (and fresh `chrome` binding).
  const mod = await import(`../src/browser-agent/handlers/GatewayHandler.js?t=${Date.now()}-${Math.random()}`);
  return mod.GatewayHandler;
}

async function testMissingRefRejected() {
  const { chromeApi } = mockChrome({ rectQueue: [] });
  const GatewayHandler = await loadHandler(chromeApi);
  const handler = new GatewayHandler();
  handler._boundTabId = 1;

  await assert.rejects(
    () => handler._mouseRefAction("mouse_click_ref", "click", { snapshotId: "snap-1" }),
    (err) => err.code === "INVALID_PARAMS",
  );
}

async function testMissingSnapshotIdRejected() {
  const { chromeApi } = mockChrome({ rectQueue: [] });
  const GatewayHandler = await loadHandler(chromeApi);
  const handler = new GatewayHandler();
  handler._boundTabId = 1;

  await assert.rejects(
    () => handler._mouseRefAction("mouse_click_ref", "click", { ref: "e5" }),
    (err) => err.code === "STALE_SNAPSHOT",
  );
}

async function testDisabledElementRejected() {
  const rect = { ok: true, x: 10, y: 10, width: 20, height: 20, tag: "button", disabled: true, visible: true };
  const { chromeApi } = mockChrome({ rectQueue: [rect] });
  const GatewayHandler = await loadHandler(chromeApi);
  const handler = new GatewayHandler();
  handler._boundTabId = 1;

  await assert.rejects(
    () => handler._mouseRefAction("mouse_click_ref", "click", { ref: "e5", snapshotId: "snap-1" }),
    (err) => err.code === "ELEMENT_DISABLED",
  );
}

async function testSuccessfulClickUsesCdp() {
  const rect = { ok: true, x: 42, y: 84, width: 20, height: 20, tag: "button", disabled: false, visible: true };
  const { chromeApi, state } = mockChrome({ rectQueue: [rect] });
  const GatewayHandler = await loadHandler(chromeApi);
  const handler = new GatewayHandler();
  handler._boundTabId = 1;

  const result = await handler._mouseRefAction("mouse_click_ref", "click", {
    ref: "e5",
    snapshotId: "snap-1",
  });

  assert.equal(result.success, true);
  assert.equal(result.via, "chrome.debugger");
  assert.deepEqual(result.pointer, { x: 42, y: 84 });
  const pressed = state.cdpCommands.some((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed");
  const released = state.cdpCommands.some((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mouseReleased");
  assert.ok(pressed, "expected a mousePressed CDP command");
  assert.ok(released, "expected a mouseReleased CDP command");
  // Attach/detach must be balanced when no explicit debug session holds the tab.
  assert.equal(state.attached.size, 0, "debugger should be detached after the action");
}

async function testCdpFailureFallsBackToDom() {
  const rect = { ok: true, x: 42, y: 84, width: 20, height: 20, tag: "button", disabled: false, visible: true };
  const { chromeApi, state } = mockChrome({ rectQueue: [rect], failCdp: true });
  const GatewayHandler = await loadHandler(chromeApi);
  const handler = new GatewayHandler();
  handler._boundTabId = 1;

  // DOM fallback (_refAction) posts a PN_ACTION message to the content script.
  const result = await handler._mouseRefAction("mouse_click_ref", "click", {
    ref: "e5",
    snapshotId: "snap-1",
  });

  assert.equal(result.success, true);
  const domAction = state.sentMessages.find((m) => m.type === "PN_ACTION");
  assert.ok(domAction, "expected a DOM PN_ACTION fallback after CDP attach failure");
  assert.equal(domAction.action.type, "click");
}

async function run() {
  await testMissingRefRejected();
  await testMissingSnapshotIdRejected();
  await testDisabledElementRejected();
  await testSuccessfulClickUsesCdp();
  await testCdpFailureFallsBackToDom();
  console.log("mouse-ref-actions harness: OK");
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
