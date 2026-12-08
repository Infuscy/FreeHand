"use strict";
// Portable mode through the real main.js, without Electron: a data folder beside the executable holds the CLI's home
// and the app's own data.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), vm = require("node:vm");
const root = path.join(__dirname, "..", "desktop");
const source = fs.readFileSync(path.join(root, "main.js"), "utf8");
const { portableData } = require("../desktop/portable");

function launch(execPath, { packaged = true, env = {}, mkdirSync = fs.mkdirSync } = {}) {
  const calls = [];
  const app = {
    isPackaged: packaged, getPath: () => "/unused", quit() {},
    setPath(name, value) { calls.push(["setPath", name, value]); },
    requestSingleInstanceLock() { calls.push(["lock"]); return false; },
    exit(code) { calls.push(["exit", code]); },
  };
  const dialog = { showErrorBox(title, text) { calls.push(["error", title, text]); } };
  const context = vm.createContext({
    __dirname: root, URL, process: { env: { ...env }, platform: "win32", execPath },
    require(name) {
      if (name === "electron") return { app, dialog, BrowserWindow: class {}, ipcMain: { on() {}, handle() {} } };
      if (name === "node:fs") return { ...fs, mkdirSync };
      if (name === "node:path" || name === "node:os") return require(name);
      if (name === "node:child_process") return { spawn() { throw new Error("Must not start a service"); } };
      if (name === "./package.json" || name === "./recovery") return {};
      if (name === "./notice") return { createNotices: () => ({}) };
      if (name === "./portable") return { portableData };
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  vm.runInContext(source, context, { timeout: 1000 });
  return { calls, env: context.process.env };
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "freehand-portable-"));
try {
  const exe = path.join(folder, "Freehand.exe"), data = path.join(folder, "data");

  // Without a data folder the app keeps to ~/.freehand (or FREEHAND_HOME) and the system's user-data folder.
  assert.equal(portableData(exe), null);
  let run = launch(exe, { env: { FREEHAND_HOME: "/chosen" } });
  assert.deepEqual(run.calls, [["lock"]]);
  assert.equal(run.env.FREEHAND_HOME, "/chosen");
  fs.writeFileSync(data, "");
  assert.equal(portableData(exe), null, "a file called data is not a data folder");
  fs.rmSync(data);

  // With one, everything is kept there, even when FREEHAND_HOME names another folder: the service inherits the
  // variable, and Electron's folder moves before the single-instance lock, which is taken per user-data folder.
  fs.mkdirSync(data);
  const expected = { data, home: path.join(data, "freehand"), userData: path.join(data, "desktop") };
  assert.deepEqual(portableData(exe), expected);
  run = launch(exe, { env: { FREEHAND_HOME: "/chosen" } });
  assert.equal(run.env.FREEHAND_HOME, expected.home);
  assert.deepEqual(run.calls, [["setPath", "userData", expected.userData], ["lock"]]);
  assert.ok(fs.statSync(expected.home).isDirectory() && fs.statSync(expected.userData).isDirectory());

  // Running from source is never portable.
  run = launch(exe, { packaged: false });
  assert.deepEqual(run.calls, [["lock"]]);
  assert.equal(run.env.FREEHAND_HOME, undefined);

  // A data folder that cannot be written to is reported, and the app quits instead of starting a service.
  run = launch(exe, { mkdirSync() { throw new Error("EPERM: operation not permitted, mkdir"); } });
  const error = run.calls.find(([kind]) => kind === "error");
  assert.ok(error && error[2].startsWith(data) && error[2].includes("EPERM"), JSON.stringify(run.calls));
  assert.deepEqual(run.calls.at(-1), ["exit", 1]);
  assert.ok(!run.calls.some(([kind]) => kind === "lock"));
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
console.log("ok");
