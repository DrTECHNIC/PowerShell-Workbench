"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { serve } = require("../ipc.cjs");
const { detectPowerShell } = require("../powershell.cjs");
const { terminateShell } = require("../terminate.cjs");

let shellInfo;
let session = null;
let sendTerminalEvent;
const stoppingShells = new Set();

function reportShell(pid) {
  sendTerminalEvent({ type: "shellPid", pid });
}

function stripAnsi(str) {
  return str.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}

function getShellWorkingDirectory() {
  try { if (fs.statSync(shellInfo.cwd).isDirectory()) return shellInfo.cwd; } catch (_) { /* Non-filesystem PowerShell location. */ }
  return shellInfo.projectRoot;
}

function getExecutionPolicyArgs() {
  return shellInfo.executionPolicyBypass === true ? ["-ExecutionPolicy", "Bypass"] : [];
}

function startPowerShellSession() {
  stopPowerShellProcessOnly();
  const child = spawn(shellInfo.shellExe, ["-NoLogo", "-NoExit", "-NoProfile", ...getExecutionPolicyArgs(), "-Command", "-"], {
    cwd: getShellWorkingDirectory(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  reportShell(child.pid);
  const current = { child, ready: false, pending: null, buffer: "", stderr: "", init: "__PSW_READY_" + randomUUID(), timer: null };
  session = current;
  const fail = (message) => {
    if (session !== current) return;
    stopPowerShellProcessOnly();
    sendTerminalEvent({ type: "error", message });
  };
  current.timer = setTimeout(() => fail("PowerShell не сообщил о готовности."), 10000);
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    if (session !== current) return;
    current.buffer += chunk;
    const lines = current.buffer.split(/\r?\n/);
    current.buffer = lines.pop() || "";
    for (const rawLine of lines) {
      const line = stripAnsi(rawLine);
      if (line.startsWith(current.init + "|")) {
        shellInfo.cwd = line.slice(current.init.length + 1).trim() || shellInfo.cwd;
        current.ready = true;
        clearTimeout(current.timer);
        sendTerminalEvent({ type: "info", info: shellInfo });
        continue;
      }
      if (current.pending && line.startsWith(current.pending + "|")) {
        const parts = line.slice(current.pending.length + 1).split("|");
        const code = Number.parseInt(parts.shift(), 10);
        const executionPolicyBlocked = parts.shift() === "1" && !shellInfo.executionPolicyBypass;
        shellInfo.cwd = parts.join("|").trim() || shellInfo.cwd;
        current.pending = null;
        sendTerminalEvent({ type: "done", exitCode: Number.isFinite(code) ? code : 1, cwd: shellInfo.cwd, executionPolicyBlocked });
      } else if (current.ready) {
        sendTerminalEvent({ type: "stdout", text: rawLine });
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    if (session !== current) return;
    current.stderr += chunk;
    const lines = current.stderr.split(/\r?\n/);
    current.stderr = lines.pop() || "";
    for (const line of lines) if (line) sendTerminalEvent({ type: "stderr", text: stripAnsi(line) });
  });
  child.on("error", (err) => fail("Ошибка запуска PowerShell: " + err.message));
  child.stdin.on("error", (err) => fail("Ошибка записи в PowerShell: " + err.message));
  child.on("close", (code) => {
    if (session !== current) return;
    if (current.buffer) sendTerminalEvent({ type: "stdout", text: current.buffer });
    if (current.stderr) sendTerminalEvent({ type: "stderr", text: stripAnsi(current.stderr) });
    fail("Сессия PowerShell завершилась (код " + String(code) + "). Следующая команда запустит новую сессию.");
  });
  child.stdin.write("[Console]::InputEncoding = [Text.Encoding]::UTF8; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; $ProgressPreference = 'SilentlyContinue'; if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }; Write-Output \"" + current.init + "|$((Get-Location).Path)\"\n");
  return current;
}

function stopPowerShellProcessOnly() {
  const current = session;
  session = null;

  if (!current) return;
  reportShell(null);
  clearTimeout(current.timer);
  const child = current.child;
  if (child.exitCode !== null || !child.pid) return;
  const stopping = terminateShell(child.pid);
  stoppingShells.add(stopping);
  stopping.finally(() => stoppingShells.delete(stopping));
}

async function waitForShell() {
  const current = session || startPowerShellSession();
  const deadline = Date.now() + 10000;
  while (session === current && !current.ready && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (session !== current || !current.ready) throw new Error("PowerShell не готов к выполнению команд.");
  return current;
}

function completeFileSystemPath(rawToken, isFirstToken) {
  const token = String(rawToken ?? "");
  let quoteChar = "";
  let unquoted = token;

  if (token.startsWith('"') || token.startsWith("'")) {
    quoteChar = token[0];
    unquoted = token.slice(1);
    if (unquoted.endsWith(quoteChar)) {
      unquoted = unquoted.slice(0, -1);
    }
  }

  const lastBackslash = unquoted.lastIndexOf("\\");
  const lastSlash = unquoted.lastIndexOf("/");
  const lastSepIdx = Math.max(lastBackslash, lastSlash);
  const sep = lastSlash > lastBackslash ? "/" : "\\";

  if (unquoted === "~") {
    return [`~${sep}`];
  }

  const dirPart = lastSepIdx >= 0 ? unquoted.slice(0, lastSepIdx + 1) : "";
  const prefix = lastSepIdx >= 0 ? unquoted.slice(lastSepIdx + 1) : unquoted;
  const baseCwd = shellInfo.cwd || shellInfo.projectRoot;

  let searchDir = baseCwd;
  if (dirPart) {
    let dirForResolve = dirPart;
    if (dirForResolve.startsWith("~\\") || dirForResolve.startsWith("~/")) {
      dirForResolve = path.join(os.homedir(), dirForResolve.slice(2));
    }
    searchDir = path.resolve(baseCwd, dirForResolve);
  }

  let entries;
  try {
    entries = fs.readdirSync(searchDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }

  const lowerPrefix = prefix.toLowerCase();
  const matched = entries
    .filter((entry) => entry.name.toLowerCase().startsWith(lowerPrefix))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  const results = [];
  for (const entry of matched) {
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(path.join(searchDir, entry.name)).isDirectory();
      } catch (_) {
        isDir = false;
      }
    }

    let completedRaw;
    if (dirPart) {
      completedRaw = `${dirPart}${entry.name}${isDir ? sep : ""}`;
    } else if (isFirstToken && !isDir) {
      completedRaw = `.${sep}${entry.name}`;
    } else {
      completedRaw = `${entry.name}${isDir ? sep : ""}`;
    }

    const needsQuotes =
      Boolean(quoteChar) || /[\s'"`$&#;(){}\[\],|<>@]/.test(completedRaw);
    if (needsQuotes) {
      const escaped = completedRaw.replace(/['\u2018-\u201b]/g, "$&$&");
      results.push("'" + escaped + "'");
    } else {
      results.push(completedRaw);
    }
  }

  return results;
}

async function openExternalPowerShell(command) {
  if (process.platform !== "win32") return { ok: false, error: "Функция доступна только в Windows." };
  if (typeof command !== "string" || !command.trim() || /[\x00-\x1f\x7f]/.test(command)) return { ok: false, error: "Команда должна быть одной строкой без управляющих символов." };
  // WriteConsoleInputW operates on the new console, not on the foreground window.
  const nativeCode = [
    'using System; using System.Runtime.InteropServices;',
    'public static class PSWConsoleInput {',
    '[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct KeyEvent { public int Down; public ushort Repeat, VirtualKey, Scan; public char Character; public uint Control; }',
    '[StructLayout(LayoutKind.Explicit, CharSet=CharSet.Unicode)] struct InputRecord { [FieldOffset(0)] public ushort Type; [FieldOffset(4)] public KeyEvent Key; }',
    '[DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);',
    '[DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] static extern bool WriteConsoleInputW(IntPtr handle, InputRecord[] records, uint count, out uint written);',
    '[DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);',
    'public static void Put(string text) {',
    'IntPtr handle = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);',
    'if (handle == new IntPtr(-1)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());',
    'try { InputRecord[] records = new InputRecord[text.Length * 2]; int i = 0; foreach (char ch in text) { InputRecord record = new InputRecord { Type = 1, Key = new KeyEvent { Down = 1, Repeat = 1, VirtualKey = 0xE7, Character = ch } };',
    'InputRecord up = record; up.Key.Down = 0; records[i++] = record; records[i++] = up; } uint written; if (!WriteConsoleInputW(handle, records, (uint)records.Length, out written) || written != records.Length) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); } finally { CloseHandle(handle); }',
    '} }',
  ].join("\n");
  const encoded = Buffer.from(command, "utf8").toString("base64");
  const bootstrap = "$__pswText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encoded + "')); try { $ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition @'\n" + nativeCode + "\n'@\n; [PSWConsoleInput]::Put($__pswText) } catch { Write-Warning $_.Exception.Message; Write-Host ('Команда для ручного ввода: ' + $__pswText) } finally { $ErrorActionPreference = 'Continue'; Remove-Variable __pswText -ErrorAction SilentlyContinue }";
  const argument = Buffer.from(bootstrap, "utf16le").toString("base64");
  if (argument.length > 28000) return { ok: false, error: "Команда слишком длинная для запуска внешней консоли." };
  const externalPolicyArgs = getExecutionPolicyArgs().map(arg => "'" + arg + "',").join("");
  return new Promise((resolve) => {
    execFile(shellInfo.shellExe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference = 'Stop'; Start-Process -FilePath $env:PSW_SHELL -ArgumentList @('-NoLogo','-NoProfile','-NoExit'," + externalPolicyArgs + "'-EncodedCommand',$env:PSW_BOOTSTRAP) -WorkingDirectory $env:PSW_CWD"], {
      env: { ...process.env, PSW_SHELL: shellInfo.shellExe, PSW_BOOTSTRAP: argument, PSW_CWD: getShellWorkingDirectory() },
      timeout: 10000, windowsHide: true,
    }, (err) => resolve(err ? { ok: false, error: err.message } : { ok: true }));
  });
}

let runRequested = false;
let requestGeneration = 0;
async function run(command) {
  if (typeof command !== "string" || !command.trim() || command.length > 100000) return { ok: false, error: "Пустая или слишком длинная команда." };
  if (runRequested || session?.pending) return { ok: false, error: "PowerShell уже выполняет команду." };
  runRequested = true;
  const generation = ++requestGeneration;
  try {
    const current = await waitForShell();
    if (generation !== requestGeneration) return { ok: false, error: "Выполнение отменено." };
    const marker = "__PSW_DONE_" + randomUUID();
    const b64 = Buffer.from(command, "utf8").toString("base64");
    current.pending = marker;
    const line = [
      "$global:LASTEXITCODE = 0; $__pswCode = 0; $__pswPolicyBlocked = 0; $__pswCommandError = $null; $__pswPreviousError = $Error[0];",
      "try { $__pswCmd = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64 + "')); Invoke-Expression $__pswCmd;",
      "if (-not $? -or ($Error.Count -gt 0 -and $Error[0] -ne $__pswPreviousError)) { $__pswCode = 1; if ($Error.Count -gt 0 -and $Error[0] -ne $__pswPreviousError) { $__pswCommandError = $Error[0] } }",
      "elseif ($global:LASTEXITCODE -ne 0) { $__pswCode = $global:LASTEXITCODE } }",
      "catch { $__pswCommandError = $_; [Console]::Error.WriteLine($_.Exception.Message); $__pswCode = 1 };",
      "if ($null -ne $__pswCommandError -and $__pswCommandError.Exception -is [System.Management.Automation.PSSecurityException] -and $__pswCommandError.FullyQualifiedErrorId -match '^UnauthorizedAccess(?:,|$)') { $__pswPolicyBlocked = 1 };",
      "try { [IO.Directory]::SetCurrentDirectory((Get-Location).ProviderPath) } catch {};",
      "[Console]::WriteLine(); [Console]::WriteLine('" + marker + "|' + $__pswCode + '|' + $__pswPolicyBlocked + '|' + (Get-Location).Path)",
    ].join(" ") + "\n";
    current.child.stdin.write(line);
    return { ok: true };
  } catch (err) {
    if (generation === requestGeneration) stopPowerShellProcessOnly();
    return { ok: false, error: err.message };
  } finally { if (generation === requestGeneration) runRequested = false; }
}

function stop() {
  ++requestGeneration;
  runRequested = false;
  stopPowerShellProcessOnly();
  sendTerminalEvent({ type: "stderr", text: "Выполнение прервано пользователем. Сессия PowerShell перезапущена." });
  sendTerminalEvent({ type: "done", exitCode: 130, cwd: shellInfo.cwd });
  startPowerShellSession();
}

async function setExecutionPolicyBypass(enabled) {
  if (typeof enabled !== "boolean") return { ok: false, error: "Недопустимый режим выполнения." };
  if (runRequested || session?.pending) return { ok: false, error: "Дождитесь завершения текущей команды." };
  if (shellInfo.executionPolicyBypass !== enabled) {
    stopPowerShellProcessOnly();
    await Promise.all(stoppingShells);
    shellInfo.executionPolicyBypass = enabled;
    sendTerminalEvent({ type: "info", info: shellInfo });
  }
  return { ok: true, info: shellInfo };
}

function createTerminal({ projectRoot, executionPolicyBypass }, emit) {
  shellInfo = { ...detectPowerShell(projectRoot), executionPolicyBypass: executionPolicyBypass === true };
  sendTerminalEvent = emit;
  startPowerShellSession();
  return {
    methods: {
      info: () => shellInfo,
      setExecutionPolicyBypass,
      run,
      stop,
      completePath: completeFileSystemPath,
      openExternal: openExternalPowerShell,
    },
    async close() {
      ++requestGeneration;
      stopPowerShellProcessOnly();
      await Promise.all(stoppingShells);
    },
  };
}

if (require.main === module) serve(createTerminal);
