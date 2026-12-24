"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, utilityProcess } = require("electron");

const dir = process.env.PSW_TEST_DIR;
if (!dir) throw new Error("Запустите проверку через npm run test:electron.");
app.setPath("userData", dir);
delete process.env.VITE_DEV_SERVER_URL;
const children = new Map();
const fork = utilityProcess.fork.bind(utilityProcess);
utilityProcess.fork = (file, ...args) => {
  const child = fork(file, ...args);
  const name = path.basename(path.dirname(file));
  children.set(name, child);
  child.once("exit", () => children.delete(name));
  return child;
};

async function crash(name) {
  const child = children.get(name);
  const exited = once(child, "exit");
  assert.ok(child.kill());
  await exited;
}

async function until(check) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error("Истекло время ожидания " + check);
}

async function verify() {
  const wc = BrowserWindow.getAllWindows()[0].webContents;
  if (wc.isLoading()) await once(wc, "did-finish-load");
  const js = code => wc.executeJavaScript(code);
  const call = (method, ...args) => js("window.psWorkbench." + method + "(..." + JSON.stringify(args) + ")");
  await until(() => children.size === 3 && fs.existsSync(path.join(dir, "ps-workbench-config.json")));
  assert.equal(new Set([...children.values()].map(child => child.pid)).size, 3);
  const config = (await call("loadConfig")).config;
  assert.equal(config.schemaVersion, 4);
  assert.equal((await call("getShellInfo")).executionPolicyBypass, false);
  await js("window.policyEvents = []; window.psWorkbench.onTerminalEvent(e => window.policyEvents.push(e)); true");
  const policyError = "[System.Management.Automation.ErrorRecord]::new([System.Management.Automation.PSSecurityException]::new('test-policy'), 'UnauthorizedAccess', [System.Management.Automation.ErrorCategory]::SecurityError, 'test.ps1')";
  const hintCount = () => js("Array.from(document.querySelectorAll('.terminal-line.system')).filter(e => e.textContent.includes('ExecutionPolicy Bypass')).length");
  const verifyPolicyResult = async (command, code, blocked, hints, scriptPath) => {
    await js("policyEvents.length = 0");
    assert.equal((await call("runCommand", command, ...(scriptPath ? [scriptPath] : []))).ok, true);
    await until(() => js("policyEvents.some(e => e.type === 'done')"));
    const event = await js("policyEvents.find(e => e.type === 'done')");
    assert.equal(event.exitCode, code);
    assert.equal(event.executionPolicyBlocked, blocked);
    await until(async () => (await hintCount()) === hints);
  };
  await verifyPolicyResult("throw (" + policyError + ")", 1, true, 1);
  await verifyPolicyResult("Write-Error -ErrorRecord (" + policyError + ")", 1, true, 2);
  await verifyPolicyResult("Write-Error 'ordinary error'", 1, false, 2);
  await verifyPolicyResult("Write-Output 'ordinary result'", 0, false, 2);
  assert.equal((await call("getShellInfo")).executionPolicyBypass, false);
  let expectedHints = 2;
  if (process.platform === "win32") {
    const blockedScript = path.join(dir, "blocked-test.ps1");
    fs.writeFileSync(blockedScript, "Write-Output 'must-not-run'");
    // Limit this test to the disposable PowerShell session, not system or user policy.
    await js("policyEvents.length = 0");
    assert.equal((await call("runCommand", "Set-ExecutionPolicy -Scope Process -ExecutionPolicy Restricted -Force; Get-ExecutionPolicy")).ok, true);
    await until(() => js("policyEvents.some(e => e.type === 'done')"));
    if (await js("policyEvents.some(e => e.type === 'stdout' && e.text === 'Restricted')")) {
      const command = "& '" + blockedScript.replaceAll("'", "''") + "'";
      await verifyPolicyResult(command, 1, true, ++expectedHints, blockedScript);
      assert.equal(await js("policyEvents.some(e => e.type === 'stdout' && e.text === 'must-not-run')"), false);
    }
  }

  await js('document.querySelector("button[aria-label=Настройки]").click()');
  await js('Array.from(document.querySelectorAll(".settings-nav button")).find(b => b.textContent.includes("Терминал")).click()');
  const warning = ".bypass-warning";
  const confirm = warning + " .bypass-action";
  const checkbox = warning + " input[type=checkbox]";
  const click = selector => js("document.querySelector(" + JSON.stringify(selector) + ").click()");
  const visible = selector => js("Boolean(document.querySelector(" + JSON.stringify(selector) + "))");
  const disabled = selector => js("document.querySelector(" + JSON.stringify(selector) + ").disabled");
  await click(".bypass-setting .bypass-action");
  await until(() => visible(warning + "[open]"));
  assert.equal(await disabled(confirm), true);
  await click(checkbox);
  assert.equal(await disabled(confirm), true);
  await click(warning + " .modal-close");
  await until(async () => !(await visible(warning)));
  assert.equal((await call("getShellInfo")).executionPolicyBypass, false);

  await click(".bypass-setting .bypass-action");
  await until(() => visible(warning + "[open]"));
  await delay(3200);
  assert.equal(await disabled(confirm), true);
  await click(checkbox);
  await until(async () => !(await disabled(confirm)));
  await click(warning + " .modal-close");
  await until(async () => !(await visible(warning)));
  assert.equal((await call("getShellInfo")).executionPolicyBypass, false);
  await click(".bypass-setting .bypass-action");
  await until(() => visible(warning + "[open]"));
  assert.equal(await disabled(confirm), true);
  assert.equal(await js("document.querySelector(" + JSON.stringify(checkbox) + ").checked"), false);
  await click(checkbox);
  await until(async () => !(await disabled(confirm)));
  await click(confirm);
  await until(async () => (await call("getShellInfo")).executionPolicyBypass === true);
  await until(async () => !(await disabled(".bypass-setting .bypass-action")));
  await crash("terminal");
  assert.equal((await call("getShellInfo")).executionPolicyBypass, true);
  await verifyPolicyResult("throw (" + policyError + ")", 1, false, expectedHints);
  await js("policyEvents.length = 0");
  assert.equal((await call("runCommand", "Write-Output 'bypass-ready'")).ok, true);
  await until(() => js("policyEvents.some(e => e.type === 'done' && e.exitCode === 0)"));
  assert.equal(await js("policyEvents.some(e => e.type === 'stdout' && e.text === 'bypass-ready')"), true);
  const terminal = children.get("terminal");
  const script = path.join(dir, "Тест списка.ps1");
  fs.writeFileSync(script, "param([ValidateSet('A','B')][string]$Mode = 'B')\nWrite-Output ('result=' + $Mode)");
  await crash("scripts");
  assert.deepEqual((await call("parseScript", script)).flags[0].options, ["A", "B"]);
  assert.equal(children.get("terminal"), terminal);
  await crash("settings");
  assert.deepEqual((await call("loadConfig")).config, config);

  await js("window.events = []; window.psWorkbench.onTerminalEvent(e => window.events.push(e)); true");
  const output = text => js("events.some(e => e.type === 'stdout' && e.text === " + JSON.stringify(text) + ")");
  const done = code => js("events.some(e => e.type === 'done' && e.exitCode === " + code + ")");
  const run = async (...args) => {
    const result = await call("runCommand", ...args);
    assert.ok(result.ok, result.error);
  };
  const quoted = file => "'" + file.replaceAll("'", "''") + "'";
  assert.equal((await call("runCommand", "Write-Output 'forbidden'", script + ".missing.ps1")).ok, false);
  await run("& " + quoted(script), script);
  await until(() => done(0));
  assert.ok(await output("result=B"));
  assert.equal(await output("forbidden"), false);
  await click(".bypass-setting .bypass-action");
  await until(async () => (await call("getShellInfo")).executionPolicyBypass === false);
  await until(async () => !(await disabled(".bypass-setting .bypass-action")));
  await click('button[aria-label="Закрыть настройки"]');

  await run("Start-Sleep -Seconds 60");
  assert.equal((await call("runCommand", "Write-Output 'busy'")).ok, false);
  await call("stopCommand");
  await until(() => done(130));
  const marker = path.join(dir, "count.txt");
  await run("Add-Content -LiteralPath " + quoted(marker) + " -Value 'once'; Start-Sleep -Seconds 60");
  await until(() => fs.existsSync(marker) && fs.statSync(marker).size > 0);
  await crash("terminal");
  await until(() => js("events.some(e => e.type === 'error' && e.message.includes('terminal'))"));
  assert.deepEqual((await call("loadConfig")).config, config);
  await js("events.length = 0");
  await run("Write-Output 'recovered'");
  await until(() => done(0));
  assert.ok(await output("recovered"));
  assert.equal(fs.readFileSync(marker, "utf8").trim(), "once");
  assert.equal(await js("events.some(e => e.type === 'shellPid')"), false);
}

require("../electron/main.cjs");
let passed = false;
app.on("will-quit", () => {
  if (children.size) console.error("При выходе остались активные сервисы", [...children.keys()]);
  else if (passed) fs.writeFileSync(path.join(dir, "passed"), "");
});
app.whenReady().then(verify).then(() => {
  passed = true;
}).catch(err => console.error(err)).finally(() => app.quit());
