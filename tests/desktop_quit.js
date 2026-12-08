"use strict";
// Closing the real desktop app stops its background service: at once when nothing runs there, after asking when a task
// does, and never held up by a page or service that does not answer. No Electron, daemon or model API.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const root = path.join(__dirname, "..", "desktop");
const source = fs.readFileSync(path.join(root, "main.js"), "utf8");
const ADDRESS = "http://127.0.0.1:8124/?token=test-only";
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

// replies: what /api/shutdown answers in turn (a status, or an Error for a service that cannot be reached)
function harness({ replies = [], answer = 0, flush = async () => true, minimized = false } = {}) {
  const h = { events: [], shutdowns: [], dialogs: [], timers: [], replies: [...replies], minimized };
  const renderer = vm.createContext({
    keepDraft() { h.events.push("keep"); },
    saveDrafts() { h.events.push("save"); },
    window: { freehandStorage: { flush() { h.events.push("flush"); return flush(); } } },
  });
  class FakeWindow extends EventEmitter {
    constructor() {
      super();
      h.window = this;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.executeJavaScript = async (script) => vm.runInContext(script, renderer);
    }
    async loadURL() {}
    isMinimized() { return h.minimized; }
    restore() { h.minimized = false; h.events.push("restore"); }
    isFullScreen() { return false; }
    getNormalBounds() { return { x: 0, y: 0, width: 1280, height: 860 }; }
  }
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, getPath: () => "/unused", requestSingleInstanceLock: () => true,
    whenReady: () => new Promise(() => {}),           // the test launches the app itself
    quit() { h.events.push("quit"); },
  });
  const context = vm.createContext({
    __dirname: root, URL, AbortSignal, process: { env: { FREEHAND_BIN: "/fake/freehand" }, platform: "darwin" },
    setTimeout(fn, ms) { h.timers.push({ fn, ms }); return h.timers.length; }, clearTimeout() {}, setInterval() {},
    async fetch(url, options) {
      assert.equal(new URL(url).origin, new URL(ADDRESS).origin);
      assert.equal(new URL(url).pathname, "/api/shutdown", "closing the app only asks the service to end");
      assert.equal(options.headers.Authorization, "Bearer test-only");
      const body = JSON.parse(options.body);
      h.shutdowns.push(body);
      h.events.push(body.stop ? "stop" : "shutdown");
      const reply = h.replies.length ? h.replies.shift() : 200;
      if (reply instanceof Error) throw reply;
      return { ok: reply === 200, status: reply,
        json: async () => (reply === 200 ? { ok: true } : { error: "Something is running here.", code: "error" }) };
    },
    require(name) {
      if (name === "electron") return {
        app, BrowserWindow: FakeWindow, ipcMain: { on() {}, handle() {} },
        dialog: { async showMessageBox(parent, options) {
          h.dialogs.push({ parent, options });
          h.events.push("ask");
          return { response: answer };
        } },
      };
      if (name === "node:fs") return { readFileSync: () => "{}", mkdirSync() {}, writeFileSync() {} };
      if (name === "node:os") return { homedir: () => "/home" };
      if (name === "node:path") return path;
      if (name === "./package.json") return { freehandDevelopment: true };
      if (name === "./notice") return { createNotices: () => ({}) };
      if (name === "./portable") return { portableData: () => null };
      if (name === "./recovery") return { read: () => ({}), ack() {} };
      if (name === "node:child_process") return { spawn() {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        queueMicrotask(() => {
          child.stdout.emit("data", JSON.stringify({ url: ADDRESS, stale: false }) + "\n");
          child.emit("exit", 0);
        });
        return child;
      } };
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  vm.runInContext(source, context, { timeout: 1000 });
  h.launch = () => context.launchWithRecovery();
  h.close = () => {                                   // the window's close button, or app.quit() closing it
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    h.window.emit("close", event);
    return event;
  };
  return h;
}

async function check() {
  {
    const h = harness();
    await h.launch();
    assert.equal(h.close().prevented, true, "the window stays until the service is dealt with");
    assert.equal(h.close().prevented, true);
    await settle();
    assert.deepEqual(h.events, ["keep", "save", "flush", "shutdown", "quit"], "nothing runs: it ends at once");
    assert.deepEqual(h.shutdowns, [{}], "a second click while the first is dealt with asks nothing more");
    assert.equal(h.dialogs.length, 0);
    assert.equal(h.close().prevented, false, "app.quit() then closes the window");
  }

  {
    const h = harness({ replies: [409, 200], answer: 0 });
    await h.launch();
    h.close();
    await settle();
    assert.deepEqual(h.events, ["keep", "save", "flush", "shutdown", "ask", "stop", "quit"]);
    assert.deepEqual(h.shutdowns, [{}, { stop: true }], "a running task is stopped only once the person agreed");
    const [{ parent, options }] = h.dialogs;
    assert.equal(parent, h.window);
    assert.deepEqual(Array.from(options.buttons), ["Stop and Quit", "Cancel"]);
    assert.equal(options.cancelId, 1);
    assert.match(options.detail, /conversations are kept/);
    assert.equal(h.close().prevented, false);
  }

  {
    const h = harness({ replies: [409, 409], answer: 1, minimized: true });
    await h.launch();
    h.close();                                        // from the taskbar, while minimized: shown again to ask
    await settle();
    assert.deepEqual(h.events, ["keep", "save", "flush", "shutdown", "restore", "ask"],
      "Cancel: the task and the window stay");
    assert.equal(h.close().prevented, true, "closing again asks again");
    await settle();
    assert.deepEqual(h.shutdowns, [{}, {}]);
    assert.equal(h.dialogs.length, 2);
    assert.ok(!h.events.includes("quit"));
  }

  {
    const h = harness({ replies: [new TypeError("fetch failed")], flush: () => new Promise(() => {}) });
    await h.launch();
    h.close();
    await settle();
    assert.deepEqual(h.events, ["keep", "save", "flush"], "the page's last save is waited for");
    const wait = h.timers.find((timer) => timer.ms === 3000);
    assert.ok(wait, "but only for a few seconds");
    wait.fn();
    await settle();
    assert.deepEqual(h.events, ["keep", "save", "flush", "shutdown", "quit"], "a service out of reach: quit anyway");
    assert.equal(h.dialogs.length, 0);
  }
}
check().then(() => console.log("ok")).catch((error) => { console.error(error); process.exitCode = 1; });
