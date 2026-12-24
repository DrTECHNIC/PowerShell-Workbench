"use strict";
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const electron = require("electron");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "PS Workbench "));
try {
  const args = [...process.argv.slice(2), path.join(__dirname, "electron.cjs")];
  const run = spawnSync(electron, args, {
    env: { ...process.env, PSW_TEST_DIR: dir },
    // Node выводит текст в консоль Windows независимо от её кодовой страницы.
    stdio: ["inherit", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 120000,
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error) throw run.error;
  if (run.status !== 0 || !fs.existsSync(path.join(dir, "passed"))) {
    throw new Error("Проверка Electron не завершилась успешно.");
  }
} finally {
  // Chromium может записывать кеш даже после события will-quit.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

console.log("Тест Electron пройден. Проверены скрытые полосы прокрутки, сохранение позиции при выводе терминала, подтверждение Bypass, подсказка при отказе выполнения, смена политики, перезапуск сервисов и выполнение сценариев.");
