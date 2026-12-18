"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { parseScriptFile } = require("./psParser.cjs");
const { detectPowerShell } = require("../powershell.cjs");
const { serve } = require("../ipc.cjs");

let scriptsDir;
let shellExe;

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
  return new Promise((resolve) => {
    execFile(shellExe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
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
  const status = await getScriptStatus(filePath);
  if (!status.ok) return status.error;
  if (status.blocked) return "Скрипт заблокирован Windows. Откройте настройки, раздел «Сценарии», и нажмите на иконку замка слева от глазика. Разблокируйте файл только если доверяете его источнику.";
  const parsed = await parseScriptFile(filePath, shellExe);
  return parsed.ok ? null : parsed.error || "Не удалось проверить скрипт.";
}

async function loadBundledScripts() {
  const dir = scriptsDir;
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
    const parsed = await parseScriptFile(fullPath, shellExe);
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

function createScripts(options) {
  scriptsDir = options.scriptsDir;
  shellExe = detectPowerShell(options.projectRoot).shellExe;
  return {
    methods: {
      parse(filePath) {
        try { validateScriptPath(filePath); }
        catch (err) { return { ok: false, error: err.message, flags: [] }; }
        return parseScriptFile(filePath, shellExe);
      },
      status: getScriptStatus,
      check: checkRunScript,
      unblock: unblockScript,
      bundled: loadBundledScripts,
    },
  };
}

if (require.main === module) serve(createScripts);
