import type { Flag, ScriptItem } from "./types";

export function buildInitialValuesForFlags(flags: Flag[]): Record<string, string | boolean> {
  return Object.fromEntries(
    flags.map(flag => [flag.id, flag.type === "toggle" && !flag.isBoolParam ? false : ""]),
  );
}

function quotePsString(val: string): string {
  return "'" + val.replace(/['\u2018-\u201b]/g, "$&$&") + "'";
}

export function normalizePathText(text: string): string {
  const path = text.trim();
  if (/[\r\n]/.test(path)) return "";
  if (/^"[^"]*"$/.test(path)) return path.slice(1, -1);
  if (/^'.*'$/.test(path)) return path.slice(1, -1).replace(/''/g, "'");
  return path;
}

export function getExclusiveSwitchSet(flag: Flag, defaultSet?: string): string | null {
  if (flag.type !== "toggle") return null;
  const sets = flag.parameterSets ?? [];
  if (sets.length === 1 && sets[0] !== defaultSet) {
    return sets[0];
  }
  return null;
}

export function isCompatibleWithSet(paramSets: string[] | undefined, activeSet: string): boolean {
  if (!activeSet || !paramSets || paramSets.length === 0) return true;
  return paramSets.includes(activeSet);
}

export function buildCommand(
  active: ScriptItem | null | undefined,
  values: Record<string, Record<string, string | boolean>>,
  activeParameterSet: string,
) {
  if (!active) return { text: "", error: "" };
  const scriptPath = active.sourcePath || ".\\scripts\\" + active.file;
  if (/[\x00-\x1f\x7f]/.test(scriptPath)) return { text: "", error: "Недопустимый символ в пути к скрипту." };
  const barePath = /^(?:[A-Za-z]:[\\/]|\\\\|\.\.?[\\/])[\p{L}\p{N}\p{M}_.:\\/-]+$/u.test(scriptPath);
  const parts = [barePath ? scriptPath : "& " + quotePsString(scriptPath)];
  const activeVals = values[active.id] ?? {};
  for (const flag of active.flags) {
    if (!isCompatibleWithSet(flag.parameterSets, activeParameterSet)) continue;
    if (!/^-[\p{L}_][\p{L}\p{N}_-]*$/u.test(flag.name)) return { text: "", error: "Неподдерживаемое имя параметра: " + flag.name };
    const value = activeVals[flag.id];
    if (flag.type === "toggle") {
      if (flag.isBoolParam) {
        if (value === "true" || value === "false") parts.push(flag.name + ":$" + value);
        else if (flag.mandatory || flag.mandatoryInSets?.includes(activeParameterSet)) return { text: "", error: "Выберите значение обязательного параметра " + flag.name };
      } else if (value === true) parts.push(flag.name);
    } else if (typeof value === "string" && value !== "") {
      if (/[\x00-\x1f\x7f]/.test(value)) return { text: "", error: "Недопустимый управляющий символ: " + flag.name };
      if (flag.type === "number") {
        const number = value.trim();
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(number) || !Number.isFinite(Number(number))) return { text: "", error: "Некорректное число: " + flag.name };
        parts.push(flag.name + " " + number);
      } else parts.push(flag.name + " " + quotePsString(value));
    }
  }
  return { text: parts.join(" "), error: "" };
}
