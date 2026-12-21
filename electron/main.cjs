"use strict";
const { app, BrowserWindow, Menu, ipcMain, dialog, clipboard, utilityProcess } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { createClient } = require("./service-client.cjs");
const { createBypassConsent } = require("./bypass-consent.cjs");

const serviceRoot = path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, ".."), "services");
const { terminateShell } = require(path.join(serviceRoot, "terminate.cjs"));

function getProjectRoot() {
  if (app.isPackaged) {
    return path.dirname(app.getPath("exe"));
  }
  return path.resolve(__dirname, "..");
}

let mainWindow = null;

function getBundledScriptsDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "scripts");
  }
  return path.join(__dirname, "..", "scripts");
}

function sendTerminalEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("terminal:event", payload);
  }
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

function connect(name, options, listeners = {}) {
  return createClient({
    name, options, ...listeners,
    launch: () => utilityProcess.fork(path.join(serviceRoot, name, "index.cjs"), [], {
      serviceName: "PS Workbench / " + name,
    }),
  });
}

app.whenReady().then(() => {
  const projectRoot = getProjectRoot();
  const settings = connect("settings", { userData: app.getPath("userData") });
  const scripts = connect("scripts", { projectRoot, scriptsDir: getBundledScriptsDir() });
  let shellPid = null;
  let generation = 0;
  let checking = false;
  const bypassConsent = createBypassConsent();
  const terminalOptions = { projectRoot, executionPolicyBypass: false };
  let changingPolicy = false;
  const terminal = connect("terminal", terminalOptions, {
    onEvent(event) {
      if (event.type === "shellPid") shellPid = event.pid;
      else sendTerminalEvent(event);
    },
    onFailure(err) {
      ++generation;
      checking = false;
      void terminateShell(shellPid);
      shellPid = null;
      sendTerminalEvent({ type: "error", message: err.message + " Следующая команда откроет новую сессию." });
    },
  });

  let closing = false;
  app.on("before-quit", event => {
    if (closing) return;
    event.preventDefault();
    closing = true;
    ++generation;
    Promise.allSettled([terminal.close(), scripts.close(), settings.close()]).then(async () => {
      if (shellPid) await terminateShell(shellPid);
      app.quit();
    });
  });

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
      defaultPath: projectRoot,
      properties: isFile ? ["openFile"] : ["openDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  handle("dialog:pickSaveOrOpenFile", async (_event, title) => {
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: typeof title === "string" ? title.slice(0, 300) : "Выберите файл",
      defaultPath: projectRoot,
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
      defaultPath: fs.existsSync(scriptsDir) ? scriptsDir : projectRoot,
      properties: ["openFile"],
      filters: [
        { name: "PowerShell Scripts", extensions: ["ps1"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  handle("clipboard:copy", (_event, text) => {
    if (typeof text !== "string" || text.length > 1000000) return false;
    try { clipboard.writeText(text); return true; } catch (_) { return false; }
  });
  handle("store:load", () => settings.call("load"));
  handle("store:save", (_event, config) => settings.call("save", config));
  handle("scripts:parse", (_event, filePath) => scripts.call("parse", filePath));
  handle("scripts:bundled", () => scripts.call("bundled"));
  handle("scripts:status", (_event, filePath) => scripts.call("status", filePath));
  handle("scripts:unblock", async (_event, filePath) => {
    const status = await scripts.call("status", filePath);
    if (!status.ok || !status.blocked) return status;
    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: "warning", title: "Разблокировка PowerShell-скрипта",
      message: "Разблокировать выбранный скрипт?", detail: filePath + "\nРазблокируйте файл только если доверяете его источнику.",
      buttons: ["Разблокировать", "Отмена"], defaultId: 1, cancelId: 1, noLink: true,
    });
    if (confirmation.response !== 0) return { ok: false, blocked: true, error: "Разблокировка отменена." };
    return scripts.call("unblock", filePath);
  });

  async function changeExecutionPolicy(enabled) {
    if (changingPolicy || checking) return { ok: false, error: "Дождитесь завершения текущей команды." };
    changingPolicy = true;
    try {
      const result = await terminal.call("setExecutionPolicyBypass", enabled);
      if (result.ok) terminalOptions.executionPolicyBypass = enabled;
      return result;
    } finally {
      changingPolicy = false;
    }
  }

  handle("terminal:bypass:begin", () => bypassConsent.begin());
  handle("terminal:bypass:cancel", (_event, token) => bypassConsent.cancel(token));
  handle("terminal:bypass:confirm", (_event, token, acknowledged) => {
    if (!bypassConsent.confirm(token, acknowledged)) {
      return { ok: false, error: "Прочитайте предупреждение, дождитесь окончания отсчёта и подтвердите выбор." };
    }
    return changeExecutionPolicy(true);
  });
  handle("terminal:bypass:disable", () => changeExecutionPolicy(false));

  handle("terminal:info", () => terminal.call("info"));
  handle("terminal:completePath", (_event, payload) =>
    terminal.call("completePath", typeof payload?.token === "string" ? payload.token : "", !!payload?.isFirstToken));

  handle("terminal:run", async (_event, command, scriptPath) => {
    if (changingPolicy) return { ok: false, error: "Меняется политика выполнения PowerShell." };
    if (checking) return { ok: false, error: "PowerShell уже выполняет команду." };
    checking = true;
    const request = ++generation;
    try {
      if (scriptPath !== undefined) {
        const error = await scripts.call("check", scriptPath);
        if (error !== null) return { ok: false, error: error || "Ошибка проверки сценария." };
      }
      if (request !== generation) return { ok: false, error: "Выполнение отменено." };
      return await terminal.call("run", command);
    } finally {
      if (request === generation) checking = false;
    }
  });
  handle("terminal:openExternal", async (_event, command, scriptPath) => {
    if (changingPolicy) return { ok: false, error: "Меняется политика выполнения PowerShell." };
    const error = await scripts.call("check", scriptPath);
    if (error !== null) return { ok: false, error: error || "Ошибка проверки сценария." };
    if (changingPolicy) return { ok: false, error: "Меняется политика выполнения PowerShell." };
    return terminal.call("openExternal", command);
  });
  handle("terminal:stop", () => {
    if (changingPolicy) throw new Error("Меняется политика выполнения PowerShell.");
    ++generation;
    checking = false;
    return terminal.call("stop");
  });

  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
