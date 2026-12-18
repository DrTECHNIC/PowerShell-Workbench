"use strict";
const { execFileSync } = require("node:child_process");
const PROJECT_NAME = "PS Workbench";

function detectPowerShell(projectRoot) {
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
    shellName: "Windows PowerShell",
    shellExe: "powershell.exe",
    version: "5.1",
    encoding: "UTF-8",
    cwd: projectRoot,
    projectRoot,
    projectName: PROJECT_NAME,
  };
}

module.exports = { detectPowerShell };
