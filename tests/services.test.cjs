const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createClient } = require("../electron/service-client.cjs");
const vm = require("node:vm");
const { createBypassConsent } = require("../electron/bypass-consent.cjs");

function fixture(t, name = "settings") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "PS Workbench "));
  const children = [];
  const client = createClient({
    name,
    options: { userData: dir, projectRoot: dir, scriptsDir: dir },
    launch() {
      const child = fork(path.resolve(__dirname, "../services", name, "index.cjs"), [], {
        stdio: ["ignore", "ignore", "inherit", "ipc"], serialization: "advanced",
      });
      child.postMessage = packet => child.send(packet);
      children.push(child);
      return child;
    },
  });
  t.after(async () => {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { ...client, dir, children };
}

test("Настройки сохраняются после аварийной остановки сервиса", async t => {
  const settings = fixture(t);
  const config = { schemaVersion: 4, showManualInput: true, scripts: [] };
  const [saved, loaded] = await Promise.all([settings.call("save", config), settings.call("load")]);
  assert.equal(saved.ok, true);
  assert.deepEqual(loaded.config, config);
  const [child] = settings.children;
  const exited = once(child, "exit");
  child.kill();
  await exited;
  assert.equal(settings.children.length, 1);
  assert.deepEqual((await settings.call("load")).config, config);
  assert.equal(settings.children.length, 2);
  assert.equal((await settings.call("save", { schemaVersion: 999 })).ok, false);
  assert.deepEqual((await settings.call("load")).config, config);
  await settings.close();
  await assert.rejects(settings.call("load"), /остановлен/);
});

test("Повреждённый файл остаётся в резервной копии, даже если первый запрос — запись", async t => {
  const settings = fixture(t);
  const file = "ps-workbench-config.json";
  fs.writeFileSync(path.join(settings.dir, file), "{");
  assert.equal((await settings.call("save", {})).ok, false);
  const [backup] = fs.readdirSync(settings.dir);
  assert.ok(backup.startsWith(file + ".invalid-"));
  assert.equal(fs.readFileSync(path.join(settings.dir, backup), "utf8"), "{");
  assert.equal((await settings.call("save", {})).ok, true);
});

test("У сервисов разные процессы и независимые списки операций", async t => {
  const settings = fixture(t);
  const scripts = fixture(t, "scripts");
  const [list, loaded] = await Promise.all([scripts.call("bundled"), settings.call("load")]);
  assert.deepEqual(list, []);
  assert.equal(loaded.config, null);
  assert.notEqual(settings.children[0].pid, scripts.children[0].pid);
  await assert.rejects(scripts.call("constructor"), /Неизвестная операция/);
  await assert.rejects(settings.call("run", "exit"), /Неизвестная операция/);
  assert.equal((await scripts.call("parse", "test.ps1")).ok, false);
  assert.ok(await scripts.call("check", path.join(scripts.dir, "missing.ps1")));
  await scripts.close();
  assert.equal((await settings.call("save", {})).ok, true);
});

test("При тайм-ауте запросы отклоняются без повтора, запоздалые ответы игнорируются", async () => {
  const workers = [];
  const sent = [];
  const client = createClient({
    name: "terminal", timeout: 100,
    launch() {
      const worker = new EventEmitter();
      workers.push(worker);
      worker.kill = () => worker.emit("exit", 1);
      worker.postMessage = packet => {
        if (packet.type === "init") worker.emit("message", { v: 1, type: "ready" });
        if (packet.type === "close") worker.emit("exit", 0);
        if (packet.type === "request") sent.push(packet);
      };
      queueMicrotask(() => worker.emit("message", { v: 1, type: "online" }));
      return worker;
    },
  });
  await Promise.all(["run", "info"].map(method => assert.rejects(client.call(method), /вовремя/)));
  const next = client.call("info");
  await Promise.resolve();
  const reply = { v: 1, type: "reply", id: sent.at(-1).id };
  workers[0].emit("message", { ...reply, value: "old" });
  workers[1].emit("message", { ...reply, value: "new" });
  assert.equal(await next, "new");
  assert.deepEqual(sent.map(packet => packet.method), ["run", "info", "info"]);
  await client.close();
});

test("Bypass требует 10 секунд, ознакомление и действующее подтверждение", () => {
  let now = 0;
  const consent = createBypassConsent(() => now);
  const first = consent.begin();
  assert.equal(first.waitMs, 10000);
  now = 9999;
  assert.equal(consent.confirm(first.token, true), false);
  now = 10000;
  assert.equal(consent.confirm(first.token, false), false);
  assert.equal(consent.confirm(first.token, "true"), false);
  assert.equal(consent.confirm(first.token, true), true);
  assert.equal(consent.confirm(first.token, true), false);
  const second = consent.begin();
  now += 10000;
  consent.cancel(second.token);
  assert.equal(consent.confirm(second.token, true), false);
  const third = consent.begin();
  const fourth = consent.begin();
  now += 10000;
  assert.equal(consent.confirm(third.token, true), false);
  assert.equal(consent.confirm(fourth.token, true), true);
});

test("Настройка меняет аргументы запуска PowerShell только после подтверждения режима", async () => {
  const starts = [];
  const external = [];
  const stopped = [];
  const code = fs.readFileSync(path.resolve(__dirname, "../services/terminal/index.cjs"), "utf8");
  const spawn = (_exe, args) => {
    const child = new EventEmitter();
    child.pid = starts.length + 100;
    child.exitCode = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.setEncoding = child.stderr.setEncoding = () => {};
    child.stdin = new EventEmitter();
    child.stdin.write = () => true;
    starts.push({ args: [...args], pid: child.pid });
    return child;
  };
  const requireStub = name => {
    if (name === "node:child_process") return { spawn, execFile: (_exe, args, _options, callback) => {
      external.push(args.at(-1)); callback(null);
    }};
    if (name === "../powershell.cjs") return { detectPowerShell: dir => ({ cwd: dir, projectRoot: dir, shellExe: "test" }) };
    if (name === "../terminate.cjs") return { terminateShell: async pid => { stopped.push(pid); } };
    if (name === "../ipc.cjs") return {};
    return require(name);
  };
  const context = vm.createContext({ require: requireStub, module: {}, process: { platform: "win32", env: {} }, Buffer, setTimeout, clearTimeout });
  const terminal = vm.runInContext(code + '\ncreateTerminal({ projectRoot: "." }, () => {})', context);
  try {
    assert.equal(starts[0].args.includes("-ExecutionPolicy"), false);
    await terminal.methods.openExternal("Write-Output test");
    assert.equal(external[0].includes("'-ExecutionPolicy','Bypass'"), false);
    assert.equal((await terminal.methods.setExecutionPolicyBypass("true")).ok, false);
    assert.equal((await terminal.methods.setExecutionPolicyBypass(true)).ok, true);
    assert.deepEqual(stopped, [100]);
    vm.runInContext("startPowerShellSession()", context);
    assert.deepEqual(starts[1].args.slice(-4), ["-ExecutionPolicy", "Bypass", "-Command", "-"]);
    await terminal.methods.openExternal("Write-Output test");
    assert.equal(external[1].includes("'-ExecutionPolicy','Bypass'"), true);
    vm.runInContext("session.pending = 'running'", context);
    assert.equal((await terminal.methods.setExecutionPolicyBypass(false)).ok, false);
    vm.runInContext("session.pending = null", context);
    assert.equal((await terminal.methods.setExecutionPolicyBypass(false)).ok, true);
    vm.runInContext("startPowerShellSession()", context);
    assert.equal(starts[2].args.includes("-ExecutionPolicy"), false);
  } finally { await terminal.close(); }
});
