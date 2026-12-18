"use strict";
const { execFile } = require("node:child_process");

async function terminateShell(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    const stopped = await new Promise(resolve => {
      execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 5000 }, err => resolve(!err));
    });
    if (stopped) return;
  }
  try { process.kill(pid); }
  catch (err) { if (err.code !== "ESRCH") console.error(err.message); }
}

module.exports = { terminateShell };
