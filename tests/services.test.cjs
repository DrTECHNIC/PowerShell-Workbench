const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createClient } = require("../electron/service-client.cjs");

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
