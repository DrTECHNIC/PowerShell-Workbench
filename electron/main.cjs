const { app, BrowserWindow, Menu, ipcMain, dialog, clipboard } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { randomUUID } = require("crypto");
const { pathToFileURL } = require("url");
const { spawn, execFileSync, execFile } = require("child_process");
const { parseScriptFile } = require("./psParser.cjs");

const PROJECT_NAME = "PS Workbench";

function getProjectRoot() {
  if (app.isPackaged) {
    return path.dirname(app.getPath("exe"));
  }
  return path.resolve(__dirname, "..");
}

let mainWindow = null;
let psProcess = null;
let shellInfo = {
  shellName: "Windows PowerShell",
  shellExe: "powershell.exe",
  version: "5.1",
  cwd: getProjectRoot(),
  projectRoot: getProjectRoot(),
  projectName: PROJECT_NAME,
  encoding: "UTF-8",
};
let shellReady = false;
let session = null;
let configWriteBlocked = false;

function stripAnsi(str) {
  return str.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}

function getBundledScriptsDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "scripts");
  }
  return path.join(__dirname, "..", "scripts");
}

function detectPowerShell() {
  const projectRoot = getProjectRoot();
  const candidates = [
    { exe: "pwsh.exe", label: "PowerShell" },
    { exe: "powershell.exe", label: "Windows PowerShell" },
  ];

  for (const c of candidates) {
    try {
      const version = execFileSync(
        c.exe,
        ["-NoLogo", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"],
        { encoding: "utf8", timeout: 4000, windowsHide: true },
      ).trim();
      if (version) {
        return {
          shellName: c.label,
          shellExe: c.exe,
          version,
          cwd: projectRoot,
          projectRoot,
          projectName: PROJECT_NAME,
          encoding: "UTF-8",
        };
      }
    } catch (_) {
      // Try next candidate
    }
  }

  return {
    ...shellInfo,
    cwd: projectRoot,
    projectRoot,
    projectName: PROJECT_NAME,
  };
}

function validateScriptPath(filePath) {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== ".ps1") {
    throw new Error("Укажите абсолютный путь к .ps1-файлу.");
  }
  if (!fs.statSync(filePath).isFile()) throw new Error("Скрипт не является файлом.");
}

async function getScriptStatus(filePath) {
  try {
    validateScriptPath(filePath);
    if (process.platform !== "win32") return { ok: true, blocked: false };
    try {
      const zone = await fs.promises.readFile(filePath + ":Zone.Identifier", "utf8");
      const zoneId = /^ZoneId\s*=\s*(\d+)/im.exec(zone);
      return { ok: true, blocked: !zoneId || Number(zoneId[1]) >= 3 };
    } catch (err) {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return { ok: true, blocked: false };
      throw err;
    }
  } catch (err) {
    return { ok: false, error: err.message, blocked: false };
  }
}

async function unblockScript(filePath) {
  const status = await getScriptStatus(filePath);
  if (!status.ok || !status.blocked) return status;
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "warning", title: "Разблокировка PowerShell-скрипта",
    message: "Разблокировать выбранный скрипт?", detail: filePath + "\nРазблокируйте файл только если доверяете его источнику.",
    buttons: ["Разблокировать", "Отмена"], defaultId: 1, cancelId: 1, noLink: true,
  });
  if (confirmation.response !== 0) return { ok: false, blocked: true, error: "Разблокировка отменена." };
  return new Promise((resolve) => {
    execFile(shellInfo.shellExe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference = 'Stop'; Unblock-File -LiteralPath $env:PSW_UNBLOCK_TARGET"], {
      env: { ...process.env, PSW_UNBLOCK_TARGET: filePath }, timeout: 8000, windowsHide: true,
    }, async (err) => {
      if (err) return resolve({ ok: false, blocked: true, error: err.message });
      const result = await getScriptStatus(filePath);
      resolve(result.blocked ? { ok: false, blocked: true, error: "Файл остался заблокированным." } : result);
    });
  });
}

async function checkRunScript(filePath) {
  if (filePath === undefined) return null; // Ручная команда терминала.
  const status = await getScriptStatus(filePath);
  if (!status.ok) return status.error;
  if (status.blocked) return "Скрипт заблокирован Windows. Откройте настройки, раздел «Сценарии», и нажмите на иконку замка слева от глазика. Разблокируйте файл только если доверяете его источнику.";
  const parsed = await parseScriptFile(filePath, shellInfo.shellExe);
  return parsed.ok ? null : parsed.error || "Не удалось проверить скрипт.";
}

async function loadBundledScripts() {
  const dir = getBundledScriptsDir();
  if (!fs.existsSync(dir)) return [];

  const helloPath = path.join(dir, "hello.ps1");
  const entries = fs.existsSync(helloPath)
    ? ["hello.ps1"]
    : fs
        .readdirSync(dir)
        .filter((name) => name.toLowerCase().endsWith(".ps1") && name.toLowerCase() !== "script-template.ps1")
        .sort((a, b) => a.localeCompare(b));

  const fullPaths = entries.map((name) => path.join(dir, name));

  const items = [];
  for (let i = 0; i < entries.length; i++) {
    const fileName = entries[i];
    const fullPath = fullPaths[i];
    const parsed = await parseScriptFile(fullPath, shellInfo.shellExe);
    const baseName = fileName.replace(/\.ps1$/i, "");
    const title = parsed.title || baseName;

    items.push({
      id: `bundled-${baseName.toLowerCase()}`,
      file: fileName,
      title,
      shortTitle: title,
      description: parsed.description || fullPath,
      kind: parsed.inferredKind || "rename",
      icon: baseName.toLowerCase() === "hello" ? "terminal" : "file",
      sourcePath: fullPath,
      groupId: undefined,
      group: "",
      hidden: false,
      defaultParameterSet: parsed.defaultParameterSet,
      flags: parsed.ok ? parsed.flags : [],
    });
  }

  return items;
}

function sendTerminalEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("terminal:event", payload);
  }
}

function getShellWorkingDirectory() {
  try { if (fs.statSync(shellInfo.cwd).isDirectory()) return shellInfo.cwd; } catch (_) { /* Non-filesystem PowerShell location. */ }
  return shellInfo.projectRoot;
}

function startPowerShellSession() {
  stopPowerShellProcessOnly();
  shellReady = false;
  const child = spawn(shellInfo.shellExe, ["-NoLogo", "-NoExit", "-NoProfile", "-Command", "-"], {
    cwd: getShellWorkingDirectory(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  psProcess = child;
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
        current.ready = shellReady = true;
        clearTimeout(current.timer);
        sendTerminalEvent({ type: "info", info: shellInfo });
        continue;
      }
      if (current.pending && line.startsWith(current.pending + "|")) {
        const parts = line.slice(current.pending.length + 1).split("|");
        const code = Number.parseInt(parts.shift(), 10);
        shellInfo.cwd = parts.join("|").trim() || shellInfo.cwd;
        current.pending = null;
        sendTerminalEvent({ type: "done", exitCode: Number.isFinite(code) ? code : 1, cwd: shellInfo.cwd });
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
  psProcess = null;
  shellReady = false;
  if (!current) return;
  clearTimeout(current.timer);
  const child = current.child;
  if (child.exitCode !== null || !child.pid) return;
  if (process.platform === "win32") {
    execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, (err) => {
      if (err && child.exitCode === null) child.kill();
    });
  } else child.kill();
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

function getConfigPath() {
  return path.join(app.getPath("userData"), "ps-workbench-config.json");
}

function isConfigValid(config) {
  const record = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const optional = (value, validate) => value === undefined || validate(value);
  const string = value => typeof value === "string";
  const boolean = value => typeof value === "boolean";
  const strings = value => Array.isArray(value) && value.every(string);
  if (!record(config)) return false;
  if (!optional(config.schemaVersion, v => Number.isInteger(v) && v >= 1 && v <= 4)) return false;
  if (!optional(config.promptMode, v => ["name", "path"].includes(v))) return false;
  if (!optional(config.showManualInput, boolean)) return false;
  if (!optional(config.colors, v => record(v) && Object.values(v).every(c => string(c) && /^#[0-9a-f]{6}$/i.test(c)))) return false;
  if (!optional(config.collapsedGroups, v => record(v) && Object.values(v).every(boolean))) return false;
  if (!optional(config.scripts, Array.isArray)) return false;
  for (const script of config.scripts || []) {
    if (!record(script) || !["id", "file", "title", "shortTitle", "description", "sourcePath"].every(k => string(script[k]))) return false;
    if (!["rename", "inspect"].includes(script.kind) || !Array.isArray(script.flags)) return false;
    if (!["group", "groupId", "icon", "defaultParameterSet"].every(k => optional(script[k], string)) || !optional(script.hidden, boolean)) return false;
    for (const flag of script.flags) {
      if (!record(flag) || !["id", "name", "label", "description"].every(k => string(flag[k]))) return false;
      if (!/^-[\p{L}_][\p{L}\p{N}_-]*$/u.test(flag.name) || !["toggle", "text", "number", "select", "path"].includes(flag.type)) return false;
      if (!["mandatory", "isBoolParam", "isPrimaryPath"].every(k => optional(flag[k], boolean))) return false;
      if (!["min", "max"].every(k => optional(flag[k], Number.isFinite))) return false;
      if (!optional(flag.defaultValue, v => string(v) || boolean(v))) return false;
      if (!["options", "parameterSets", "mandatoryInSets"].every(k => optional(flag[k], strings))) return false;
    }
  }
  return true;
}

function allowedSender(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  const url = event.senderFrame.url;
  if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL === "http://localhost:5173") return new URL(url).origin === "http://localhost:5173";
  return url === pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).href;
}

function handle(channel, listener) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!allowedSender(event)) throw new Error("Недопустимый источник IPC-запроса.");
    return listener(event, ...args);
  });
}

function on(channel, listener) {
  ipcMain.on(channel, (event, ...args) => {
    if (allowedSender(event)) listener(event, ...args);
  });
}

async function openExternalPowerShell(command, scriptPath) {
  if (process.platform !== "win32") return { ok: false, error: "Функция доступна только в Windows." };
  if (typeof command !== "string" || !command.trim() || /[\x00-\x1f\x7f]/.test(command)) return { ok: false, error: "Команда должна быть одной строкой без управляющих символов." };
  const error = await checkRunScript(scriptPath);
  if (error) return { ok: false, error };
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
  return new Promise((resolve) => {
    execFile(shellInfo.shellExe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference = 'Stop'; Start-Process -FilePath $env:PSW_SHELL -ArgumentList @('-NoLogo','-NoProfile','-NoExit','-EncodedCommand',$env:PSW_BOOTSTRAP) -WorkingDirectory $env:PSW_CWD"], {
      env: { ...process.env, PSW_SHELL: shellInfo.shellExe, PSW_BOOTSTRAP: argument, PSW_CWD: getShellWorkingDirectory() },
      timeout: 10000, windowsHide: true,
    }, (err) => resolve(err ? { ok: false, error: err.message } : { ok: true }));
  });
}

function createWindow() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "build", "icon.ico")
    : path.join(__dirname, "..", "build", "icon.ico");
  mainWindow = new BrowserWindow({
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 680,
    frame: false,
    backgroundColor: "#0b0e13",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("context-menu", (_event, { isEditable, editFlags }) => {
    if (!isEditable) return;
    Menu.buildFromTemplate([
      { role: "cut", label: "Вырезать", enabled: editFlags.canCut },
      { role: "copy", label: "Копировать", enabled: editFlags.canCopy },
      { role: "paste", label: "Вставить", enabled: editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", label: "Выделить всё", enabled: editFlags.canSelectAll },
    ]).popup({ window: mainWindow });
  });
  mainWindow.webContents.on("will-navigate", event => event.preventDefault());
  mainWindow.webContents.on("will-attach-webview", event => event.preventDefault());
  mainWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const devUrl = !app.isPackaged && process.env.VITE_DEV_SERVER_URL === "http://localhost:5173" ? process.env.VITE_DEV_SERVER_URL : null;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  shellInfo = detectPowerShell();
  createWindow();
  startPowerShellSession();

  on("window:minimize", () => mainWindow?.minimize());
  on("window:maximize", () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });
  on("window:close", () => mainWindow?.close());

  handle("dialog:pickTarget", async (_event, mode) => {
    if (!mainWindow) return null;
    if (!["file", "directory"].includes(mode)) throw new Error("Неизвестный режим выбора пути.");
    const isFile = mode === "file";
    const result = await dialog.showOpenDialog(mainWindow, {
      title: isFile ? "Выберите файл" : "Выберите директорию",
      defaultPath: shellInfo.projectRoot,
      properties: isFile ? ["openFile"] : ["openDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  handle("dialog:pickSaveOrOpenFile", async (_event, title) => {
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: typeof title === "string" ? title.slice(0, 300) : "Выберите файл",
      defaultPath: shellInfo.projectRoot,
      filters: [
        { name: "Текстовые файлы", extensions: ["txt", "log"] },
        { name: "Все файлы", extensions: ["*"] },
      ],
    });
    if (result.canceled || !result.filePath) return null;
    return result.filePath;
  });

  handle("dialog:pickScriptFile", async () => {
    if (!mainWindow) return null;
    const scriptsDir = getBundledScriptsDir();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Выберите PowerShell-скрипт (.ps1)",
      defaultPath: fs.existsSync(scriptsDir) ? scriptsDir : shellInfo.projectRoot,
      properties: ["openFile"],
      filters: [
        { name: "PowerShell Scripts", extensions: ["ps1"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  handle("scripts:parse", async (_event, scriptPath) => {
    try { validateScriptPath(scriptPath); } catch (err) { return { ok: false, error: err.message, flags: [] }; }
    return parseScriptFile(scriptPath, shellInfo.shellExe);
  });
  handle("scripts:bundled", () => loadBundledScripts());
  handle("clipboard:copy", (_event, text) => {
    if (typeof text !== "string" || text.length > 1000000) return false;
    try { clipboard.writeText(text); return true; } catch (_) { return false; }
  });
  handle("scripts:status", (_event, scriptPath) => getScriptStatus(scriptPath));
  handle("scripts:unblock", (_event, scriptPath) => unblockScript(scriptPath));

  handle("terminal:info", async () => shellInfo);

  handle("terminal:completePath", async (_event, payload) => {
    const token = payload && typeof payload.token === "string" ? payload.token : "";
    const isFirstToken = Boolean(payload && payload.isFirstToken);
    return completeFileSystemPath(token, isFirstToken);
  });

  let runRequested = false;
  let requestGeneration = 0;
  handle("terminal:run", async (_event, command, scriptPath) => {
    if (typeof command !== "string" || !command.trim() || command.length > 100000) return { ok: false, error: "Пустая или слишком длинная команда." };
    if (runRequested || session?.pending) return { ok: false, error: "PowerShell уже выполняет команду." };
    runRequested = true;
    const generation = ++requestGeneration;
    try {
      const error = await checkRunScript(scriptPath);
      if (error) return { ok: false, error };
      if (generation !== requestGeneration) return { ok: false, error: "Выполнение отменено." };
      const current = await waitForShell();
      if (generation !== requestGeneration) return { ok: false, error: "Выполнение отменено." };
      const marker = "__PSW_DONE_" + randomUUID();
      const b64 = Buffer.from(command, "utf8").toString("base64");
      current.pending = marker;
      const line = "$global:LASTEXITCODE = 0; $__pswCode = 0; $__pswPreviousError = $Error[0]; try { $__pswCmd = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64 + "')); Invoke-Expression $__pswCmd; if (-not $? -or ($Error.Count -gt 0 -and $Error[0] -ne $__pswPreviousError)) { $__pswCode = 1 } elseif ($global:LASTEXITCODE -ne 0) { $__pswCode = $global:LASTEXITCODE } } catch { [Console]::Error.WriteLine($_.Exception.Message); $__pswCode = 1 }; try { [IO.Directory]::SetCurrentDirectory((Get-Location).ProviderPath) } catch {}; [Console]::WriteLine(); [Console]::WriteLine('" + marker + "|' + $__pswCode + '|' + (Get-Location).Path)\n";
      current.child.stdin.write(line);
      return { ok: true };
    } catch (err) {
      if (generation === requestGeneration) stopPowerShellProcessOnly();
      return { ok: false, error: err.message };
    } finally { if (generation === requestGeneration) runRequested = false; }
  });
  handle("terminal:openExternal", (_event, command, scriptPath) => openExternalPowerShell(command, scriptPath));
  handle("terminal:stop", async () => {
    ++requestGeneration;
    runRequested = false;
    stopPowerShellProcessOnly();
    sendTerminalEvent({ type: "stderr", text: "Выполнение прервано пользователем. Сессия PowerShell перезапущена." });
    sendTerminalEvent({ type: "done", exitCode: 130, cwd: shellInfo.cwd });
    startPowerShellSession();
  });

  handle("store:load", async () => {
    const configPath = getConfigPath();
    if (!fs.existsSync(configPath)) return { config: null };
    try {
      const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (!isConfigValid(config)) throw new Error("Неизвестная или некорректная структура конфигурации.");
      return { config };
    } catch (err) {
      const backup = configPath + ".invalid-" + Date.now();
      try {
        fs.renameSync(configPath, backup);
        return { config: null, warning: "Не удалось загрузить конфигурацию: " + err.message + ". Исходный файл сохранён: " + backup };
      } catch (backupErr) {
        configWriteBlocked = true;
        return { config: null, warning: "Не удалось загрузить и сохранить резервную копию конфигурации. Запись отключена: " + backupErr.message };
      }
    }
  });
  handle("store:save", async (_event, config) => {
    if (configWriteBlocked) return { ok: false, error: "Запись конфигурации отключена до перезапуска приложения." };
    if (!isConfigValid(config)) return { ok: false, error: "Недопустимая конфигурация." };
    const configPath = getConfigPath();
    const temp = configPath + "." + randomUUID() + ".tmp";
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(config, null, 2), { encoding: "utf8", flag: "wx" });
      fs.renameSync(temp, configPath);
      return { ok: true };
    } catch (err) {
      try { fs.rmSync(temp, { force: true }); } catch (_) { /* Preserve the original error. */ }
      return { ok: false, error: err.message };
    }
  });
});

app.on("window-all-closed", () => {
  stopPowerShellProcessOnly();
  if (process.platform !== "darwin") {
    app.quit();
  }
});
