const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("psWorkbench", {
  minimizeWindow: () => ipcRenderer.send("window:minimize"),
  maximizeWindow: () => ipcRenderer.send("window:maximize"),
  closeWindow: () => ipcRenderer.send("window:close"),

  pickTarget: (mode) => ipcRenderer.invoke("dialog:pickTarget", mode),
  pickSaveOrOpenFile: (title) => ipcRenderer.invoke("dialog:pickSaveOrOpenFile", title),
  pickScriptFile: () => ipcRenderer.invoke("dialog:pickScriptFile"),

  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === "function") {
        return webUtils.getPathForFile(file);
      }
    } catch (_) {
      // ignore
    }
    return file && file.path ? file.path : "";
  },

  copyText: (text) => ipcRenderer.invoke("clipboard:copy", text),

  parseScript: (scriptPath) => ipcRenderer.invoke("scripts:parse", scriptPath),
  getBundledScripts: () => ipcRenderer.invoke("scripts:bundled"),
  getScriptStatus: (scriptPath) => ipcRenderer.invoke("scripts:status", scriptPath),
  unblockScript: (scriptPath) => ipcRenderer.invoke("scripts:unblock", scriptPath),
  getShellInfo: () => ipcRenderer.invoke("terminal:info"),
  beginBypass: () => ipcRenderer.invoke("terminal:bypass:begin"),
  cancelBypass: token => ipcRenderer.invoke("terminal:bypass:cancel", token),
  confirmBypass: (token, acknowledged) => ipcRenderer.invoke("terminal:bypass:confirm", token, acknowledged),
  disableBypass: () => ipcRenderer.invoke("terminal:bypass:disable"),
  completePath: (token, isFirstToken) =>
    ipcRenderer.invoke("terminal:completePath", { token, isFirstToken }),
  runCommand: (command, scriptPath) => ipcRenderer.invoke("terminal:run", command, scriptPath),
  openPowerShell: (command, scriptPath) => ipcRenderer.invoke("terminal:openExternal", command, scriptPath),
  stopCommand: () => ipcRenderer.invoke("terminal:stop"),

  onTerminalEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("terminal:event", handler);
    return () => ipcRenderer.removeListener("terminal:event", handler);
  },

  loadConfig: () => ipcRenderer.invoke("store:load"),
  saveConfig: (config) => ipcRenderer.invoke("store:save", config),
});
