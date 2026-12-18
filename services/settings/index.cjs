"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { serve } = require("../ipc.cjs");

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

function createSettings({ userData }) {
  const configPath = path.join(userData, "ps-workbench-config.json");
  let loaded = false;
  let configWriteBlocked = false;

  function load() {
    loaded = true;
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
  }

  function save(config) {
    // После перезапуска сервиса первым запросом может быть сохранение.
    if (!loaded && fs.existsSync(configPath)) {
      const { warning } = load();
      if (warning) return { ok: false, error: warning };
    }
    if (configWriteBlocked) return { ok: false, error: "Запись конфигурации отключена до перезапуска приложения." };
    if (!isConfigValid(config)) return { ok: false, error: "Недопустимая конфигурация." };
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
  }

  return { methods: { load, save } };
}

if (require.main === module) serve(createSettings);
module.exports = { createSettings, isConfigValid };
