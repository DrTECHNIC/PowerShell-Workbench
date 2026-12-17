import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { Flag, PromptMode, ScriptItem, ShellInfo, ThemeColors } from "./types";

const CONFIG_SCHEMA_VERSION = 4;

const fallbackWebScripts: ScriptItem[] = [
  {
    id: "bundled-hello",
    file: "hello.ps1",
    title: "Привет, Мир!",
    shortTitle: "Привет, Мир!",
    description:
      'Выводит на экран "Hello, World!" с настройкой регистра, количества повторений и цвета текста.',
    kind: "rename",
    icon: "terminal",
    sourcePath: "",
    groupId: undefined,
    group: "",
    hidden: false,
    defaultParameterSet: "Normal",
    flags: [
      {
        id: "uppercase",
        name: "-UpperCase",
        label: "UpperCase",
        description: "Вывод только в верхнем регистре.",
        type: "toggle",
        defaultValue: false,
        parameterSets: ["Upper"],
      },
      {
        id: "lowercase",
        name: "-LowerCase",
        label: "LowerCase",
        description: "Вывод только в нижнем регистре.",
        type: "toggle",
        defaultValue: false,
        parameterSets: ["Lower"],
      },
      {
        id: "count",
        name: "-Count",
        label: "Count",
        description: "Количество выводимых сообщений.",
        type: "number",
        defaultValue: "1",
        placeholder: "Введите число",
        parameterSets: [],
      },
      {
        id: "color",
        name: "-Color",
        label: "Color",
        description: "Цвет выводимого текста в HEX-формате.",
        type: "text",
        defaultValue: "#FFFFFF",
        placeholder: "Введите значение",
        parameterSets: [],
      },
    ],
  },
];

const defaultColors: ThemeColors = {
  background: "#0b0e13",
  surface: "#10141a",
  raised: "#171c23",
  border: "#242a34",
  text: "#e8edf5",
  muted: "#7f8998",
  accent: "#176bdf",
  success: "#34c587",
  warning: "#f1c65a",
  danger: "#d73542",
  terminal: "#080a0d",
};

const colorLabels: Record<keyof ThemeColors, string> = {
  background: "Основной фон",
  surface: "Панели",
  raised: "Поля и элементы",
  border: "Границы",
  text: "Основной текст",
  muted: "Вторичный текст",
  accent: "Акцент",
  success: "Успех",
  warning: "Предупреждение",
  danger: "Ошибка",
  terminal: "Фон терминала",
};

type TerminalEntry = {
  id: number;
  kind: "command" | "stdout" | "stderr" | "system";
  promptSuffix?: string;
  text: string;
};

type AnsiSegment = {
  text: string;
  color?: string;
};

type SidebarBlock =
  | { kind: "script"; script: ScriptItem }
  | { kind: "group"; groupId: string; name: string; items: ScriptItem[] };

type DropTarget =
  | { kind: "on-script"; targetScriptId: string }
  | { kind: "before-script"; targetScriptId: string; intoGroupId?: string }
  | { kind: "after-script"; targetScriptId: string; intoGroupId?: string }
  | { kind: "on-group"; targetGroupId: string }
  | { kind: "before-group"; targetGroupId: string }
  | { kind: "after-group"; targetGroupId: string }
  | { kind: "end" };

type PointerDragState = {
  dragKind: "script" | "group";
  id: string;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  active: boolean;
};

type TabCompletionSession = {
  beforeToken: string;
  afterToken: string;
  matches: string[];
  index: number;
  expectedValue: string;
};

function extractTokenAtCursor(
  input: string,
  cursorPos: number,
): { tokenStart: number; tokenEnd: number; token: string; isFirstToken: boolean } {
  const safeCursor = Math.max(0, Math.min(cursorPos, input.length));
  const before = input.slice(0, safeCursor);

  let quote: '"' | "'" | null = null;
  let inToken = false;
  let tokenStart = safeCursor;
  let completedTokens = 0;

  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        completedTokens += 1;
        inToken = false;
      }
      continue;
    }

    if (!inToken) {
      inToken = true;
      tokenStart = i;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }

  if (!inToken) {
    tokenStart = safeCursor;
  }

  let tokenEnd = safeCursor;
  if (quote && input[safeCursor] === quote) {
    tokenEnd = safeCursor + 1;
  }

  return {
    tokenStart,
    tokenEnd,
    token: before.slice(tokenStart),
    isFirstToken: completedTokens === 0,
  };
}

function isProtectedHello(script: ScriptItem | null | undefined): boolean {
  if (!script) return false;
  return script.id === "bundled-hello";
}

function parseAnsiSegments(input: string): AnsiSegment[] {
  const segments: AnsiSegment[] = [];
  const regex = /\x1B\[([0-9;]*)m|\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
  let lastIndex = 0;
  let currentColor: string | undefined;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: input.slice(lastIndex, match.index), color: currentColor });
    }
    const sgr = match[1];
    if (sgr !== undefined) {
      if (sgr === "" || sgr === "0" || sgr === "39") {
        currentColor = undefined;
      } else {
        const rgbMatch = sgr.match(/(?:^|;)38;2;(\d+);(\d+);(\d+)(?:;|$)/);
        if (rgbMatch) {
          currentColor = `rgb(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]})`;
        }
      }
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ text: input.slice(lastIndex), color: currentColor });
  }
  return segments;
}

// Text, number, and path inputs start empty so scripts run with clean command lines
// and fall back to their native PowerShell default values unless the user enters a value.
function buildInitialValuesForFlags(flags: Flag[]): Record<string, string | boolean> {
  return Object.fromEntries(
    flags.map((flag) => {
      if (flag.type === "toggle") return [flag.id, flag.isBoolParam ? "" : false];
      if (flag.type === "select") {
        const def =
          typeof flag.defaultValue === "string" && flag.defaultValue
            ? flag.defaultValue
            : flag.options?.[0] ?? "";
        return [flag.id, def];
      }
      return [flag.id, ""];
    }),
  );
}

function quotePsString(val: string): string {
  return "'" + val.replace(/['\u2018-\u201b]/g, "$&$&") + "'";
}

function normalizePathText(text: string): string {
  const path = text.trim();
  if (/[\r\n]/.test(path)) return "";
  if (/^"[^"]*"$/.test(path)) return path.slice(1, -1);
  if (/^'.*'$/.test(path)) return path.slice(1, -1).replace(/''/g, "'");
  return path;
}

function getExclusiveSwitchSet(flag: Flag, defaultSet?: string): string | null {
  if (flag.type !== "toggle") return null;
  const sets = flag.parameterSets ?? [];
  if (sets.length === 1 && sets[0] !== defaultSet) {
    return sets[0];
  }
  return null;
}

function isCompatibleWithSet(paramSets: string[] | undefined, activeSet: string): boolean {
  if (!activeSet || !paramSets || paramSets.length === 0) return true;
  return paramSets.includes(activeSet);
}

function isLegacyDefaultScript(script: ScriptItem): boolean {
  return (
    /^script[1-4]$/i.test(script.id) ||
    /^bundled-(renamebyalphabet|renamebydate|renamebyname|fileinfo|hello)$/i.test(script.id)
  );
}

// Enforces group invariants:
// 1. Migrate legacy string-only group names into stable groupIds.
// 2. Permanently dissolve any group that has fewer than 2 visible scripts (clearing BOTH visible and hidden members).
// 3. Keep members of the same groupId contiguous in the array.
function normalizeGroups(scripts: ScriptItem[]): ScriptItem[] {
  // 1. Assign groupId for legacy entries that only had a non-empty `group` name
  const legacyNameToId = new Map<string, string>();
  let normalized = scripts.map((s) => {
    if (s.groupId) return s;
    const trimmedName = s.group?.trim();
    if (!trimmedName) {
      return { ...s, groupId: undefined, group: "" };
    }
    let gid = legacyNameToId.get(trimmedName);
    if (!gid) {
      gid = `group-legacy-${trimmedName.toLowerCase().replace(/\s+/g, "-")}`;
      legacyNameToId.set(trimmedName, gid);
    }
    return { ...s, groupId: gid, group: trimmedName };
  });

  // 2. Count visible members per groupId
  const visibleCounts = new Map<string, number>();
  for (const s of normalized) {
    if (s.groupId && !s.hidden) {
      visibleCounts.set(s.groupId, (visibleCounts.get(s.groupId) ?? 0) + 1);
    }
  }

  // Permanently dissolve any group with < 2 visible scripts
  normalized = normalized.map((s) => {
    if (!s.groupId) return s;
    if ((visibleCounts.get(s.groupId) ?? 0) < 2) {
      return { ...s, groupId: undefined, group: "" };
    }
    return s;
  });

  // 3. Keep members of each surviving groupId contiguous at first occurrence
  const result: ScriptItem[] = [];
  const emittedGroups = new Set<string>();
  for (const s of normalized) {
    if (!s.groupId) {
      result.push(s);
    } else if (!emittedGroups.has(s.groupId)) {
      emittedGroups.add(s.groupId);
      for (const member of normalized) {
        if (member.groupId === s.groupId) {
          result.push(member);
        }
      }
    }
  }

  return result;
}

function applySidebarDrop(
  scripts: ScriptItem[],
  draggedId: string,
  drop: DropTarget,
): { nextScripts: ScriptItem[]; createdGroupId?: string } {
  const dragged = scripts.find((s) => s.id === draggedId);
  if (!dragged) return { nextScripts: scripts };

  // Remove dragged from current position
  const rest = scripts.filter((s) => s.id !== draggedId);

  if (drop.kind === "on-script") {
    const targetIdx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (targetIdx === -1) return { nextScripts: scripts };
    const target = rest[targetIdx];

    if (target.groupId) {
      // Join target's existing group right after target
      const updatedDragged: ScriptItem = {
        ...dragged,
        groupId: target.groupId,
        group: target.group ?? "",
      };
      const next = [...rest];
      next.splice(targetIdx + 1, 0, updatedDragged);
      return { nextScripts: normalizeGroups(next) };
    } else {
      // Create a brand-new unnamed group containing [target, dragged]
      const newGroupId = `group-${Date.now()}`;
      const updatedTarget: ScriptItem = { ...target, groupId: newGroupId, group: "" };
      const updatedDragged: ScriptItem = { ...dragged, groupId: newGroupId, group: "" };
      const next = [...rest];
      next[targetIdx] = updatedTarget;
      next.splice(targetIdx + 1, 0, updatedDragged);
      return { nextScripts: normalizeGroups(next), createdGroupId: newGroupId };
    }
  }

  if (drop.kind === "on-group") {
    const groupMembers = rest.filter((s) => s.groupId === drop.targetGroupId);
    if (groupMembers.length === 0) return { nextScripts: scripts };
    const groupName = groupMembers[0].group ?? "";
    let lastIdx = -1;
    rest.forEach((s, i) => {
      if (s.groupId === drop.targetGroupId) lastIdx = i;
    });
    const updatedDragged: ScriptItem = {
      ...dragged,
      groupId: drop.targetGroupId,
      group: groupName,
    };
    const next = [...rest];
    next.splice(lastIdx + 1, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  if (drop.kind === "before-group") {
    const firstIdx = rest.findIndex((s) => s.groupId === drop.targetGroupId);
    if (firstIdx === -1) return { nextScripts: scripts };
    const updatedDragged: ScriptItem = { ...dragged, groupId: undefined, group: "" };
    const next = [...rest];
    next.splice(firstIdx, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  if (drop.kind === "after-group") {
    let lastIdx = -1;
    rest.forEach((s, i) => {
      if (s.groupId === drop.targetGroupId) lastIdx = i;
    });
    if (lastIdx === -1) return { nextScripts: scripts };
    const updatedDragged: ScriptItem = { ...dragged, groupId: undefined, group: "" };
    const next = [...rest];
    next.splice(lastIdx + 1, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  if (drop.kind === "before-script" || drop.kind === "after-script") {
    const targetIdx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (targetIdx === -1) return { nextScripts: scripts };

    let nextGroupId: string | undefined = undefined;
    let nextGroupName = "";
    if (drop.intoGroupId) {
      const sample = rest.find((s) => s.groupId === drop.intoGroupId);
      if (sample) {
        nextGroupId = drop.intoGroupId;
        nextGroupName = sample.group ?? "";
      }
    }

    const updatedDragged: ScriptItem = {
      ...dragged,
      groupId: nextGroupId,
      group: nextGroupName,
    };
    const next = [...rest];
    const insertAt = drop.kind === "before-script" ? targetIdx : targetIdx + 1;
    next.splice(insertAt, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  // drop.kind === "end"
  const updatedDragged: ScriptItem = { ...dragged, groupId: undefined, group: "" };
  return { nextScripts: normalizeGroups([...rest, updatedDragged]) };
}

function applySidebarGroupDrop(
  scripts: ScriptItem[],
  draggedGroupId: string,
  drop: DropTarget,
): ScriptItem[] {
  const groupMembers = scripts.filter((s) => s.groupId === draggedGroupId);
  if (groupMembers.length === 0) return scripts;

  const rest = scripts.filter((s) => s.groupId !== draggedGroupId);

  if (drop.kind === "before-script") {
    const idx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (idx === -1) return scripts;
    const next = [...rest];
    next.splice(idx, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "after-script") {
    const idx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (idx === -1) return scripts;
    const next = [...rest];
    next.splice(idx + 1, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "before-group") {
    const idx = rest.findIndex((s) => s.groupId === drop.targetGroupId);
    if (idx === -1) return scripts;
    const next = [...rest];
    next.splice(idx, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "after-group") {
    let lastIdx = -1;
    rest.forEach((s, i) => {
      if (s.groupId === drop.targetGroupId) lastIdx = i;
    });
    if (lastIdx === -1) return scripts;
    const next = [...rest];
    next.splice(lastIdx + 1, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "end") {
    return normalizeGroups([...rest, ...groupMembers]);
  }

  return scripts;
}

const SCRIPT_ICON_COLUMNS = 5;
const SCRIPT_ICON_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "terminal", label: "Терминал" },
  { id: "file", label: "Файл" },
  { id: "folder", label: "Папка" },
  { id: "hash", label: "Нумерация" },
  { id: "search", label: "Поиск и анализ" },
  { id: "calendar", label: "Дата и время" },
  { id: "code", label: "Код" },
  { id: "wrench", label: "Инструмент" },
  { id: "sliders", label: "Параметры" },
  { id: "zap", label: "Быстрое действие" },
  { id: "database", label: "Данные" },
  { id: "image", label: "Изображения" },
  { id: "globe", label: "Сеть" },
  { id: "shield", label: "Безопасность" },
  { id: "clock", label: "Время" },
  { id: "abc", label: "Алфавит (Abc)" },
  { id: "numbers", label: "Числа (123)" },
  { id: "sort", label: "Сортировка" },
  { id: "filter", label: "Фильтр" },
  { id: "compare", label: "Сравнение" },
  { id: "archive", label: "Архив" },
  { id: "tag", label: "Метка" },
  { id: "document", label: "Текстовый документ" },
  { id: "table", label: "Таблица" },
  { id: "chart", label: "Статистика" },
  { id: "download", label: "Скачивание" },
  { id: "upload", label: "Отправка" },
  { id: "sync", label: "Синхронизация" },
  { id: "cloud", label: "Облачное хранилище" },
  { id: "link", label: "Ссылка" },
  { id: "monitor", label: "Компьютер" },
  { id: "cpu", label: "Процессор" },
  { id: "server", label: "Сервер" },
  { id: "drive", label: "Диск" },
  { id: "network", label: "Локальная сеть" },
  { id: "key", label: "Ключ" },
  { id: "user", label: "Пользователь" },
  { id: "checklist", label: "Список задач" },
  { id: "music", label: "Аудио" },
  { id: "video", label: "Видео" },
];

function stripDefaultHints(text: string): string {
  if (!text) return "";
  let s = String(text);
  s = s.replace(
    /[,;]\s*(?:по\s+умолчанию|по\s+умолч\.?|default)(?=$|[\s.,;:!?)—–-])[^)]*(?=\))/gi,
    "",
  );
  s = s.replace(
    /(?<=\()\s*(?:по\s+умолчанию|по\s+умолч\.?|default)(?=$|[\s.,;:!?)—–-])[^,;)]*[,;]\s*/gi,
    "",
  );
  s = s.replace(
    /\s*\(\s*(?:по\s+умолчанию|по\s+умолч\.?|default)(?=$|[\s.,;:!?)—–-])[^)]*\)/gi,
    "",
  );
  s = s.replace(
    /(?:^|[.!?]\s+|\s*[,;:—–-]\s*)(?:по\s+умолчанию|по\s+умолч\.?|default)(?=$|[\s.,;:!?)—–-])[^.!?\n]*(?:[.!?]|$)/gi,
    (match) => {
      if (match.startsWith(".")) return ".";
      if (match.startsWith("!")) return "!";
      if (match.startsWith("?")) return "?";
      return "";
    },
  );
  s = s.replace(/(?:по\s+умолчанию|по\s+умолч\.?)(?=$|[\s.,;:!?)—–-])/gi, "");
  s = s.replace(/\(\s*\)/g, "");
  s = s.replace(/\s+([.,;:!?])/g, "$1");
  s = s.replace(/\.{2,}/g, ".");
  s = s.replace(/\s{2,}/g, " ");
  return s.trim();
}

function getScriptIconName(script: ScriptItem, idx = 0): string {
  if (script.icon && SCRIPT_ICON_OPTIONS.some((opt) => opt.id === script.icon)) {
    return script.icon;
  }
  if (/^hello\.ps1$/i.test(script.file)) return "terminal";
  if (script.kind === "inspect") return "file";
  if (/date/i.test(script.file)) return "calendar";
  if (/name|num/i.test(script.file)) return "hash";
  return idx % 3 === 0 ? "search" : idx % 3 === 1 ? "calendar" : "hash";
}

const ICON_PATHS: Record<string, ReactNode> = {
  terminal: (
    <>
      <path d="m4 6 4 4-4 4" />
      <path d="M10 15h6" />
    </>
  ),
  folder: <path d="M3 6.5h6l1.5 2H21v9.5H3z" />,
  file: (
    <>
      <path d="M6 2.5h8l4 4V21H6z" />
      <path d="M14 2.5v4h4" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 4 4" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M7 2v6M17 2v6M3 10h18" />
    </>
  ),
  hash: <path d="M9 3 7 21M17 3l-2 18M4 9h16M3 15h16" />,
  copy: (
    <>
      <rect x="8" y="8" width="11" height="12" rx="2" />
      <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3" />
    </>
  ),
  play: <path d="m8 5 10 7-10 7z" fill="currentColor" stroke="none" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />,
  chevron: <path d="m9 18 6-6-6-6" />,
  check: <path d="m5 12 4 4L19 6" />,
  clear: <path d="m7 7 10 10M17 7 7 17" />,
  edit: (
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
    </>
  ),
  refresh: (
    <>
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </>
  ),
  lock: (
    <>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
  unlock: (
    <>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 7.46-2" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M9.9 4.2A10.9 10.9 0 0 1 12 4c6.5 0 10 8 10 8a17.5 17.5 0 0 1-3.2 4.3" />
      <path d="M6.6 6.6C4.1 8.3 2 12 2 12s3.5 8 10 8a9.8 9.8 0 0 0 4.5-1.1" />
      <path d="m2 2 20 20" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19 12a7 7 0 0 0-.1-1l2-1.6-2-3.4-2.5 1A8 8 0 0 0 14 5.6L13.6 3h-4L9 5.6A8 8 0 0 0 6.7 7L4.2 6 2.3 9.4 4.4 11a7 7 0 0 0 0 2l-2 1.6L4.2 18l2.5-1A8 8 0 0 0 9 18.4l.5 2.6h4l.5-2.6a8 8 0 0 0 2.3-1.4l2.5 1 1.9-3.4-2-1.6a7 7 0 0 0 .2-1Z" />
    </>
  ),
  code: (
    <>
      <path d="m8 7-5 5 5 5" />
      <path d="m16 7 5 5-5 5" />
      <path d="m14 4-4 16" />
    </>
  ),
  wrench: (
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" />
  ),
  sliders: (
    <>
      <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
      <path d="M2 14h4M10 8h4M18 16h4" />
    </>
  ),
  zap: <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" />,
  database: (
    <>
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
      <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m21 15-5-5-8 8" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a13 13 0 0 1 0 18 13 13 0 0 1 0-18Z" />
    </>
  ),
  shield: <path d="M12 3 4 6.5v5.5c0 4.5 3.4 8.2 8 9.5 4.6-1.3 8-5 8-9.5V6.5L12 3Z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 6.5V12l3.5 2" />
    </>
  ),
  abc: (
    <path d="M1.3 17 4.5 7l3.2 10M2.4 13.6h4.2M10.1 7v10m0-3.5c0-4.7 5.2-4.7 5.2 0s-5.2 4.7-5.2 0ZM22.5 11c-2-2.2-4.8-.5-4.8 2.5s2.8 4.7 4.8 2.5" />
  ),
  numbers: (
    <path d="m1.7 9 2.4-2v10m-2.3 0h4.6M9 9.4C9.4 6 14.5 6 14.5 9.4c0 2.2-3.1 4.6-5.5 7.6h5.6M17.3 7h5l-3.5 4.2c5.4-.7 5 7.5-.6 5.6l-1.1-.6" />
  ),
  sort: <path d="M6 4v16m-3-3 3 3 3-3M11 5h10M11 10h7M11 15h4" />,
  filter: <path d="M2.5 4h19L14 12.5V19l-4 2v-8.5z" />,
  compare: <path d="M3 7h18l-4-4M21 17H3l4 4" />,
  archive: (
    <>
      <rect x="2.5" y="3.5" width="19" height="4.5" rx="1" />
      <path d="M4.5 8v11a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V8M10 12h4" />
    </>
  ),
  tag: (
    <>
      <path d="M3 3h8l10 10-8 8L3 11z" />
      <circle cx="7.5" cy="7.5" r="1.2" />
    </>
  ),
  document: <path d="M5 2.5h14v19H5zM8.5 7h7m-7 4.5h7m-7 4.5h4" />,
  table: (
    <>
      <rect x="2.5" y="4" width="19" height="16" rx="2" />
      <path d="M3 9h18M3 14.5h18M9 9v11" />
    </>
  ),
  chart: <path d="M3 3v17h18M8 16v-6m5 6V4m5 12V8" />,
  download: <path d="M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4" />,
  upload: <path d="M12 15V3m-5 5 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4" />,
  sync: <path d="M21 4v6h-6M3 20v-6h6M4 8a9 9 0 0 1 17 2M20 16a9 9 0 0 1-17-2" />,
  cloud: <path d="M6.5 19a4.5 4.5 0 0 1-.7-8.95A6.5 6.5 0 0 1 18.5 9.5 4.8 4.8 0 0 1 17 19z" />,
  link: <path d="m10 8 3.5-3.5a4.3 4.3 0 0 1 6 6L16 14m-8-4-3.5 3.5a4.3 4.3 0 0 0 6 6L14 16M9 15l6-6" />,
  monitor: (
    <>
      <rect x="2" y="3.5" width="20" height="13" rx="2" />
      <path d="M12 16.5v4m-5 0h10" />
    </>
  ),
  cpu: (
    <>
      <rect x="5" y="5" width="14" height="14" rx="2" />
      <path d="M9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
    </>
  ),
  server: (
    <>
      <rect x="3" y="3.5" width="18" height="7" rx="1.5" />
      <rect x="3" y="13.5" width="18" height="7" rx="1.5" />
      <path d="M6.5 7H7m-.5 10H7M14 7h3m-3 10h3" />
    </>
  ),
  drive: (
    <>
      <rect x="2" y="12" width="20" height="8" rx="2" />
      <path d="m2.2 13.2 3.1-8A2 2 0 0 1 7.1 4h9.8a2 2 0 0 1 1.8 1.2l3.1 8M6 16h.1m3.4 0h.1" />
    </>
  ),
  network: <path d="M9 2.5h6v5H9zM2 16.5h6v5H2zm14 0h6v5h-6zM12 8v4M5 16v-4h14v4" />,
  key: (
    <>
      <circle cx="16" cy="8" r="5.5" />
      <path d="m12 12-9 9m2-2 2.5 2.5m1-6L11 18" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="7" r="4" />
      <path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
    </>
  ),
  checklist: <path d="m2.5 5 1.7 1.7L7.5 3M11 5h10M2.5 12l1.7 1.7L7.5 10M11 12h10M2.5 19l1.7 1.7L7.5 17M11 19h10" />,
  music: (
    <>
      <path d="M9 18V6l12-3v12" />
      <ellipse cx="6" cy="18" rx="3" ry="2.7" />
      <ellipse cx="18" cy="15" rx="3" ry="2.7" />
    </>
  ),
  video: (
    <>
      <rect x="2" y="5" width="13.5" height="14" rx="2" />
      <path d="m15.5 10 6-4v12l-6-4" />
    </>
  ),
  minimize: <path d="M6 12h12" />,
  maximize: <rect x="6" y="6" width="12" height="12" />,
};

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const iconSize = name === "abc" || name === "numbers" ? size + 5 : size;
  return (
    <svg
      width={iconSize}
      height={iconSize}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

export default function App() {
  const api = window.psWorkbench;
  const isElectron = Boolean(api);

  const [appScripts, setAppScripts] = useState<ScriptItem[]>(fallbackWebScripts);
  // Start with NO script selected so the app launches with a clean terminal
  const [activeId, setActiveId] = useState<string>("");
  const [values, setValues] = useState<Record<string, Record<string, string | boolean>>>(() =>
    Object.fromEntries(
      fallbackWebScripts.map((s) => [s.id, buildInitialValuesForFlags(s.flags)]),
    ),
  );
  const [colors, setColors] = useState<ThemeColors>(defaultColors);
  const [promptMode, setPromptMode] = useState<PromptMode>("name");
  const [showManualInput, setShowManualInput] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [configLoaded, setConfigLoaded] = useState(false);

  // Terminal state
  const [shellInfo, setShellInfo] = useState<ShellInfo>({
    shellName: "Windows PowerShell",
    shellExe: "powershell.exe",
    version: "5.1",
    cwd: "C:\\PS-Workbench",
    projectRoot: "C:\\PS-Workbench",
    projectName: "PS Workbench",
    encoding: "UTF-8",
  });
  const [showBanner, setShowBanner] = useState(true);
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [manualInput, setManualInput] = useState("");
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  // File drag & drop state
  const [isDraggingScriptFile, setIsDraggingScriptFile] = useState(false);
  const [draggingFlagId, setDraggingFlagId] = useState<string | null>(null);

  // Sidebar LMB drag-and-drop state
  const [dragState, setDragState] = useState<PointerDragState | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renamingGroupValue, setRenamingGroupValue] = useState("");

  // Settings modal state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scriptFormOpen, setScriptFormOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"scripts" | "terminal" | "colors">(
    "scripts",
  );
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formPath, setFormPath] = useState("");
  const [formIcon, setFormIcon] = useState<string>("file");
  const [formGroupId, setFormGroupId] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formHidden, setFormHidden] = useState(false);
  const [formError, setFormError] = useState("");
  const [isParsing, setIsParsing] = useState(false);
  const [unblockNotice, setUnblockNotice] = useState("");
  const [blockedPaths, setBlockedPaths] = useState<Record<string, boolean>>({});
  const [configNotice, setConfigNotice] = useState("");
  const [parseNotice, setParseNotice] = useState("");

  const nextEntryId = useRef(1);
  const runRequestRef = useRef(0);
  const terminalScrollRef = useRef<HTMLDivElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const manualFormRef = useRef<HTMLFormElement | null>(null);
  const historyIndexRef = useRef<number>(-1);
  const historyDraftRef = useRef<string>("");
  const tabSessionRef = useRef<TabCompletionSession | null>(null);
  const scriptListRef = useRef<HTMLElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const dragStateRef = useRef<PointerDragState | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const appScriptsRef = useRef<ScriptItem[]>(appScripts);

  dragStateRef.current = dragState;
  dropTargetRef.current = dropTarget;
  appScriptsRef.current = appScripts;

  const visibleScripts = useMemo(
    () => appScripts.filter((script) => !script.hidden),
    [appScripts],
  );

  // Existing valid groups (2+ visible scripts) for dropdown in Settings
  const existingGroups = useMemo(() => {
    const map = new Map<string, { groupId: string; name: string; count: number }>();
    for (const s of visibleScripts) {
      if (!s.groupId) continue;
      const prev = map.get(s.groupId);
      if (prev) {
        prev.count += 1;
      } else {
        map.set(s.groupId, { groupId: s.groupId, name: s.group ?? "", count: 1 });
      }
    }
    return Array.from(map.values()).filter((g) => g.count >= 2);
  }, [visibleScripts]);

  // Ordered sidebar blocks preserving script & group ordering
  const sidebarBlocks = useMemo<SidebarBlock[]>(() => {
    const blocks: SidebarBlock[] = [];
    const seenGroups = new Set<string>();

    for (const script of visibleScripts) {
      if (!script.groupId) {
        blocks.push({ kind: "script", script });
      } else if (!seenGroups.has(script.groupId)) {
        seenGroups.add(script.groupId);
        const members = visibleScripts.filter((s) => s.groupId === script.groupId);
        if (members.length >= 2) {
          blocks.push({
            kind: "group",
            groupId: script.groupId,
            name: members[0].group ?? "",
            items: members,
          });
        } else {
          for (const m of members) {
            blocks.push({ kind: "script", script: m });
          }
        }
      }
    }
    return blocks;
  }, [visibleScripts]);

  const active = useMemo(() => {
    if (!activeId) return null;
    return visibleScripts.find((s) => s.id === activeId) ?? null;
  }, [visibleScripts, activeId]);

  // If the currently selected script gets hidden or deleted, return to clean terminal
  useEffect(() => {
    if (activeId && !visibleScripts.some((s) => s.id === activeId)) {
      setActiveId("");
    }
  }, [visibleScripts, activeId]);

  // Suffix after "PS " so we never duplicate "PS", reflecting live cwd after cd
  const promptSuffix = useMemo(() => {
    const currentCwd = shellInfo.cwd || shellInfo.projectRoot;
    if (promptMode === "path") {
      return currentCwd;
    }
    const displayName =
      (shellInfo.projectName || "PS Workbench").trim().replace(/^PS\s+/i, "") || "Workbench";
    const root = (shellInfo.projectRoot || "").replace(/[\\/]+$/, "");
    const cleanCwd = (currentCwd || "").replace(/[\\/]+$/, "");

    if (root && cleanCwd.toLowerCase() === root.toLowerCase()) {
      return displayName;
    }
    if (root && cleanCwd.toLowerCase().startsWith(`${root.toLowerCase()}\\`)) {
      return `${displayName}${cleanCwd.slice(root.length)}`;
    }
    return cleanCwd || displayName;
  }, [promptMode, shellInfo.projectRoot, shellInfo.projectName, shellInfo.cwd]);

  const activeParameterSet = useMemo(() => {
    if (!active) return "";
    const activeVals = values[active.id] ?? {};
    for (const flag of active.flags) {
      const exclusiveSet = getExclusiveSwitchSet(flag, active.defaultParameterSet);
      if (exclusiveSet && (activeVals[flag.id] === true || activeVals[flag.id] === "true" || activeVals[flag.id] === "false")) {
        return exclusiveSet;
      }
    }
    return active.defaultParameterSet || "";
  }, [active, values]);

  // Load persisted config OR bundled hello.ps1 + shell info on mount.
  // Always keep activeId = "" on startup (clean terminal without pre-selected script).
  useEffect(() => {
    let cancelled = false;
    async function init() {
      if (api) {
        try {
          const info = await api.getShellInfo();
          if (!cancelled && info) setShellInfo(info);
        } catch {
          // ignore
        }

        try {
          const loaded = await api.loadConfig();
          const saved = loaded.config;
          if (!cancelled && loaded.warning) setConfigNotice(loaded.warning);
          const bundled = await api.getBundledScripts();

          if (!cancelled) {
            if (saved?.colors) {
              setColors({ ...defaultColors, ...saved.colors });
            }
            setShowManualInput(saved?.showManualInput === true);
            if (saved?.promptMode === "name" || saved?.promptMode === "path") {
              setPromptMode(saved.promptMode);
            }
            if (saved?.collapsedGroups && typeof saved.collapsedGroups === "object") {
              setCollapsedGroups(saved.collapsedGroups);
            }


            const needsMigration = !saved || (saved.schemaVersion ?? 1) < CONFIG_SCHEMA_VERSION;
            let resolvedScripts: ScriptItem[] = [];

            if (saved && Array.isArray(saved.scripts) && saved.scripts.length > 0) {
              if (needsMigration) {
                const userCustom = saved.scripts.filter((s) => !isLegacyDefaultScript(s));
                const refreshedCustom: ScriptItem[] = [];
                for (const item of userCustom) {
                  if (item.sourcePath) {
                    const parsed = await api.parseScript(item.sourcePath);
                    if (parsed.ok) {
                      refreshedCustom.push({
                        ...item,
                        defaultParameterSet: parsed.defaultParameterSet,
                        flags: parsed.flags,
                      });
                      continue;
                    }
                  }
                  refreshedCustom.push(item);
                }
                // Preserve hello's hidden/group metadata if it existed
                const prevHello = saved.scripts.find((s) => s.id === "bundled-hello");
                const mergedBundled = bundled.map((b) =>
                  b.id === "bundled-hello" && prevHello
                    ? {
                        ...b,
                        hidden: Boolean(prevHello.hidden),
                        groupId: prevHello.groupId,
                        group: prevHello.group ?? "",
                      }
                    : b,
                );
                resolvedScripts = normalizeGroups([...mergedBundled, ...refreshedCustom]);
              } else {
                // Ensure bundled-hello always exists and has fresh parsed flags
                const hasHello = saved.scripts.some((s) => s.id === "bundled-hello");
                const helloBundled = bundled.find((b) => b.id === "bundled-hello");
                let merged = saved.scripts.map((s) =>
                  s.id === "bundled-hello" && helloBundled
                    ? {
                        ...helloBundled,
                        hidden: Boolean(s.hidden),
                        groupId: s.groupId,
                        group: s.group ?? "",
                      }
                    : s,
                );
                if (!hasHello && helloBundled) {
                  merged = [helloBundled, ...merged];
                }
                resolvedScripts = normalizeGroups(merged);
              }
            } else {
              resolvedScripts = normalizeGroups(
                bundled.length > 0 ? bundled : fallbackWebScripts,
              );
            }

            if (resolvedScripts.length > 0) {
              setAppScripts(resolvedScripts);
              setValues(
                Object.fromEntries(
                  resolvedScripts.map((s) => [s.id, buildInitialValuesForFlags(s.flags)]),
                ),
              );
            }
          }
        } catch (err) {
          if (!cancelled) setConfigNotice("Не удалось загрузить конфигурацию: " + String(err));
          return;
        }
      }
      if (!cancelled) setConfigLoaded(true);
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [api]);

  // Persist config (intentionally does NOT persist activeId so startup is always clean)
  useEffect(() => {
    if (!configLoaded || !api) return;
    void api.saveConfig({
      schemaVersion: CONFIG_SCHEMA_VERSION,
      scripts: appScripts,
      colors,
      promptMode,
      showManualInput,
      collapsedGroups,
    }).then((res) => { if (!res.ok) setConfigNotice(prev => prev || res.error || "Не удалось сохранить настройки."); }).catch((err) => setConfigNotice(String(err)));
  }, [api, appScripts, colors, promptMode, showManualInput, collapsedGroups, configLoaded]);

  // Subscribe to embedded PowerShell events
  useEffect(() => {
    if (!api) return;
    const unsubscribe = api.onTerminalEvent((event) => {
      if (event.type === "info") {
        setShellInfo(event.info);
        return;
      }
      if (event.type === "stdout") {
        setEntries((prev) => [
          ...prev,
          { id: nextEntryId.current++, kind: "stdout", text: event.text },
        ]);
        return;
      }
      if (event.type === "stderr") {
        setEntries((prev) => [
          ...prev,
          { id: nextEntryId.current++, kind: "stderr", text: event.text },
        ]);
        return;
      }
      if (event.type === "error") {
        setEntries((prev) => [
          ...prev,
          { id: nextEntryId.current++, kind: "stderr", text: event.message },
        ]);
        setIsRunning(false);
        return;
      }
      if (event.type === "done") {
        setShellInfo((prev) => ({ ...prev, cwd: event.cwd || prev.cwd }));
        if (event.exitCode !== 0 && event.exitCode !== 130) setEntries((prev) => [...prev, { id: nextEntryId.current++, kind: "system", text: `Команда завершилась с кодом ${event.exitCode}.` }]);
        setIsRunning(false);
      }
    });
    return unsubscribe;
  }, [api]);

  // Auto-scroll terminal to bottom
  useEffect(() => {
    const el = terminalScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries, isRunning]);

  // Auto-refresh flags when switching to a script with a real file path
  useEffect(() => {
    setParseNotice("");
    if (!api || !active || !active.sourcePath) return;
    let cancelled = false;
    void api.parseScript(active.sourcePath).then((res) => {
      if (cancelled) return;
      if (!res.ok) { setParseNotice(res.error || "Не удалось прочитать параметры."); return; }
      setAppScripts((prev) =>
        prev.map((item) => {
          if (item.id !== active.id) return item;
          const nextItem: ScriptItem = {
            ...item,
            kind: res.inferredKind ?? item.kind,
            defaultParameterSet: res.defaultParameterSet,
            flags: res.flags,
          };
          if (JSON.stringify(item) === JSON.stringify(nextItem)) return item;
          return nextItem;
        }),
      );
      setValues((prev) => {
        const existing = prev[active.id] ?? {};
        const nextDefaults = buildInitialValuesForFlags(res.flags);
        const merged: Record<string, string | boolean> = {};
        for (const f of res.flags) {
          merged[f.id] = existing[f.id] !== undefined ? existing[f.id] : nextDefaults[f.id];
        }
        return { ...prev, [active.id]: merged };
      });
    }).catch((err) => { if (!cancelled) setParseNotice(String(err)); });
    return () => {
      cancelled = true;
    };
  }, [api, active?.id, active?.sourcePath]);

  // Real-time command generation for selected script (empty when no script is selected)
  const commandState = useMemo(() => {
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
  }, [active, values, activeParameterSet]);
  const command = commandState.text;
  const displayCommand = command.replace(/^& /, "");

  // Refresh download-zone information on opening Settings and when scripts change.
  useEffect(() => {
    if (!api || !settingsOpen) return;
    let cancelled = false;
    void Promise.all(appScripts.filter(s => s.sourcePath).map(async s => {
      try { const result = await api.getScriptStatus(s.sourcePath); return [s.sourcePath, result.ok && result.blocked] as const; }
      catch { return [s.sourcePath, false] as const; }
    })).then(results => { if (!cancelled) setBlockedPaths(Object.fromEntries(results)); });
    return () => { cancelled = true; };
  }, [api, settingsOpen, appScripts]);

  // Automatically route keyboard typing into manual command input when focus is not in an editable field
  useEffect(() => {
    function handleGlobalKeyDown(event: KeyboardEvent) {
      if (!showManualInput || settingsOpen || renamingGroupId || isRunning) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName?.toLowerCase();
      const isEditable =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        Boolean(activeEl?.isContentEditable);
      if (isEditable) return;

      const inputEl = manualInputRef.current;
      if (!inputEl) return;

      if (event.key.length === 1) {
        event.preventDefault();
        historyIndexRef.current = -1;
        tabSessionRef.current = null;
        inputEl.focus();
        setManualInput((prev) => prev + event.key);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        historyIndexRef.current = -1;
        tabSessionRef.current = null;
        inputEl.focus();
        setManualInput((prev) => prev.slice(0, -1));
      } else if (event.key === "Enter" && manualInput.trim().length > 0 && tag !== "button") {
        event.preventDefault();
        manualFormRef.current?.requestSubmit();
      }
    }

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [showManualInput, settingsOpen, renamingGroupId, isRunning, manualInput]);

  // Sidebar LMB Drag & Drop hit-testing and mouse listeners (for both scripts and groups)
  const computeDropTarget = useCallback(
    (
      clientX: number,
      clientY: number,
      dragKind: "script" | "group",
      draggedId: string,
    ): DropTarget | null => {
      const container = scriptListRef.current;
      if (!container) return null;
      const cRect = container.getBoundingClientRect();
      if (
        clientX < cRect.left - 36 ||
        clientX > cRect.right + 36 ||
        clientY < cRect.top - 24 ||
        clientY > cRect.bottom + 36
      ) {
        return null;
      }

      // Group dragging: reorder among top-level blocks (scripts and other groups)
      if (dragKind === "group") {
        const topBlocks = Array.from(
          container.querySelectorAll<HTMLElement>("[data-drag-top-block]"),
        );
        for (const bEl of topBlocks) {
          const rect = bEl.getBoundingClientRect();
          const kind = bEl.dataset.dragTopKind;
          const id = bEl.dataset.dragTopId!;

          if (clientY >= rect.top && clientY <= rect.bottom) {
            if (kind === "group" && id === draggedId) return null;
            const isUpperHalf = clientY < rect.top + rect.height / 2;
            if (kind === "group") {
              return isUpperHalf
                ? { kind: "before-group", targetGroupId: id }
                : { kind: "after-group", targetGroupId: id };
            }
            return isUpperHalf
              ? { kind: "before-script", targetScriptId: id }
              : { kind: "after-script", targetScriptId: id };
          }

          if (clientY < rect.top) {
            if (kind === "group" && id === draggedId) return null;
            return kind === "group"
              ? { kind: "before-group", targetGroupId: id }
              : { kind: "before-script", targetScriptId: id };
          }
        }
        return { kind: "end" };
      }

      const scriptsById = new Map(appScriptsRef.current.map((s) => [s.id, s]));

      // 1. Check group headers
      const groupHeaders = Array.from(
        container.querySelectorAll<HTMLElement>("[data-drag-group-header]"),
      );
      for (const headerEl of groupHeaders) {
        const rect = headerEl.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const targetGroupId = headerEl.dataset.dragGroupHeader!;
          const isCollapsed = headerEl.dataset.groupCollapsed === "true";
          const ratio = (clientY - rect.top) / Math.max(rect.height, 1);
          if (ratio < 0.25) {
            return { kind: "before-group", targetGroupId };
          }
          if (isCollapsed && ratio > 0.78) {
            return { kind: "after-group", targetGroupId };
          }
          return { kind: "on-group", targetGroupId };
        }
      }

      // 2. Check script cards
      const scriptEls = Array.from(
        container.querySelectorAll<HTMLElement>("[data-drag-script-id]"),
      );
      for (const el of scriptEls) {
        const rect = el.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const targetScriptId = el.dataset.dragScriptId!;
          if (targetScriptId === draggedId) return null;

          const targetScript = scriptsById.get(targetScriptId);
          const intoGroupId = targetScript?.groupId;
          const ratio = (clientY - rect.top) / Math.max(rect.height, 1);

          if (ratio < 0.26) {
            return { kind: "before-script", targetScriptId, intoGroupId };
          }
          if (ratio > 0.74) {
            return { kind: "after-script", targetScriptId, intoGroupId };
          }
          return { kind: "on-script", targetScriptId };
        }
      }

      // 3. Pointer is in a gap between cards / groups, or above/below the list
      const groupEls = Array.from(
        container.querySelectorAll<HTMLElement>("[data-drag-group-box]"),
      );
      for (const gEl of groupEls) {
        const gRect = gEl.getBoundingClientRect();
        if (clientY >= gRect.top && clientY <= gRect.bottom) {
          const groupId = gEl.dataset.dragGroupBox!;
          const innerCards = Array.from(
            gEl.querySelectorAll<HTMLElement>("[data-drag-script-id]"),
          );
          for (let i = 0; i < innerCards.length; i++) {
            const r = innerCards[i].getBoundingClientRect();
            if (clientY < r.top) {
              const tid = innerCards[i].dataset.dragScriptId!;
              if (tid === draggedId) return null;
              return { kind: "before-script", targetScriptId: tid, intoGroupId: groupId };
            }
          }
          return { kind: "after-group", targetGroupId: groupId };
        }
      }

      // Otherwise check top-level blocks
      const topBlocks = Array.from(
        container.querySelectorAll<HTMLElement>("[data-drag-top-block]"),
      );
      for (const bEl of topBlocks) {
        const bRect = bEl.getBoundingClientRect();
        if (clientY < bRect.top) {
          const kind = bEl.dataset.dragTopKind;
          const id = bEl.dataset.dragTopId!;
          if (kind === "group") {
            return { kind: "before-group", targetGroupId: id };
          }
          if (id === draggedId) return null;
          return { kind: "before-script", targetScriptId: id };
        }
      }

      return { kind: "end" };
    },
    [],
  );

  useEffect(() => {
    if (!dragState) return;

    function handleMouseMove(event: MouseEvent) {
      const curr = dragStateRef.current;
      if (!curr) return;
      const dx = event.clientX - curr.startX;
      const dy = event.clientY - curr.startY;
      const becameActive = curr.active || Math.hypot(dx, dy) >= 5;

      const updated: PointerDragState = {
        ...curr,
        currentX: event.clientX,
        currentY: event.clientY,
        active: becameActive,
      };
      setDragState(updated);

      if (becameActive) {
        const nextDrop = computeDropTarget(
          event.clientX,
          event.clientY,
          curr.dragKind,
          curr.id,
        );
        setDropTarget(nextDrop);
      }
    }

    function handleMouseUp() {
      const curr = dragStateRef.current;
      const target = dropTargetRef.current;

      if (curr?.active) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);

        if (target) {
          if (curr.dragKind === "group") {
            setAppScripts(applySidebarGroupDrop(appScriptsRef.current, curr.id, target));
          } else {
            const { nextScripts, createdGroupId } = applySidebarDrop(
              appScriptsRef.current,
              curr.id,
              target,
            );
            setAppScripts(nextScripts);
            if (createdGroupId) {
              setCollapsedGroups((prev) => ({ ...prev, [createdGroupId]: false }));
            }
          }
        }
      }

      setDragState(null);
      setDropTarget(null);
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [Boolean(dragState), computeDropTarget]);

  function handleScriptMouseDown(event: ReactMouseEvent, scriptId: string) {
    if (event.button !== 0) return;
    setDragState({
      dragKind: "script",
      id: scriptId,
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      active: false,
    });
  }

  function handleGroupMouseDown(event: ReactMouseEvent, groupId: string) {
    if (event.button !== 0) return;
    if (renamingGroupId === groupId) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input") || target?.closest(".group-rename-btn")) return;
    setDragState({
      dragKind: "group",
      id: groupId,
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      active: false,
    });
  }

  function updateValue(flag: Flag, value: string | boolean) {
    if (!active) return;
    setValues((current) => {
      const nextForScript = { ...(current[active.id] ?? {}), [flag.id]: value };
      const exclusiveSet = getExclusiveSwitchSet(flag, active.defaultParameterSet);
      if (exclusiveSet && (value === true || value === "true" || value === "false")) {
        for (const other of active.flags) {
          if (other.id === flag.id) continue;
          const otherSet = getExclusiveSwitchSet(other, active.defaultParameterSet);
          if (otherSet && otherSet !== exclusiveSet) {
            nextForScript[other.id] = other.isBoolParam ? "" : false;
          }
        }
      }
      return { ...current, [active.id]: nextForScript };
    });
  }

  async function copyCommand() {
    if (!command) return;
    let ok = false;
    if (api) {
      ok = await api.copyText(command);
    }
    if (!ok && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(command);
        ok = true;
      } catch {
        // ignore
      }
    }
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

  function clearTerminal() {
    setEntries([]);
    setShowBanner(false);
  }

  async function executeInTerminal(cmdText: string, scriptPath?: string, displayText?: string) {
    const trimmed = cmdText.trim();
    if (!trimmed) return;

    if (/^(cls|clear|clear-host)$/i.test(trimmed)) {
      clearTerminal();
      return;
    }

    setEntries((prev) => [
      ...prev,
      { id: nextEntryId.current++, kind: "command", promptSuffix, text: displayText ?? trimmed },
    ]);

    if (!api) {
      setEntries((prev) => [
        ...prev,
        {
          id: nextEntryId.current++,
          kind: "system",
          text: "Запущено в браузерном предпросмотре. Для реального PowerShell запустите приложение через Electron (npm run dev).",
        },
      ]);
      return;
    }

    const request = ++runRequestRef.current;
    setIsRunning(true);
    try {
      const res = await api.runCommand(trimmed, scriptPath);
      if (request !== runRequestRef.current || res.ok) return;
      setEntries((prev) => [...prev, { id: nextEntryId.current++, kind: "system", text: res.error || "Не удалось выполнить команду" }]);
    } catch (err) {
      if (request !== runRequestRef.current) return;
      setEntries((prev) => [...prev, { id: nextEntryId.current++, kind: "stderr", text: String(err) }]);
    }
    setIsRunning(false);
  }

  function setManualInputAndCaret(nextValue: string, caretPos?: number) {
    setManualInput(nextValue);
    const pos = caretPos ?? nextValue.length;
    window.requestAnimationFrame(() => {
      const el = manualInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  }

  async function handleManualKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (isRunning) return;

    if (event.key === "ArrowUp") {
      event.preventDefault();
      tabSessionRef.current = null;
      if (commandHistory.length === 0) return;

      if (historyIndexRef.current === -1) {
        historyDraftRef.current = manualInput;
        historyIndexRef.current = commandHistory.length - 1;
      } else if (historyIndexRef.current > 0) {
        historyIndexRef.current -= 1;
      }

      const recalled = commandHistory[historyIndexRef.current];
      if (recalled !== undefined) {
        setManualInputAndCaret(recalled);
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      tabSessionRef.current = null;
      if (historyIndexRef.current === -1) return;

      if (historyIndexRef.current < commandHistory.length - 1) {
        historyIndexRef.current += 1;
        const recalled = commandHistory[historyIndexRef.current];
        if (recalled !== undefined) {
          setManualInputAndCaret(recalled);
        }
      } else {
        historyIndexRef.current = -1;
        setManualInputAndCaret(historyDraftRef.current);
      }
      return;
    }

    if (event.key === "Tab") {
      event.preventDefault();
      historyIndexRef.current = -1;
      if (!api) return;

      const existing = tabSessionRef.current;
      if (existing && existing.expectedValue === manualInput && existing.matches.length > 0) {
        const step = event.shiftKey ? -1 : 1;
        const nextIdx =
          (existing.index + step + existing.matches.length) % existing.matches.length;
        const nextMatch = existing.matches[nextIdx];
        const nextValue = existing.beforeToken + nextMatch + existing.afterToken;
        existing.index = nextIdx;
        existing.expectedValue = nextValue;
        setManualInputAndCaret(nextValue, existing.beforeToken.length + nextMatch.length);
        return;
      }

      const inputEl = manualInputRef.current;
      const cursorPos = inputEl?.selectionStart ?? manualInput.length;
      const { tokenStart, tokenEnd, token, isFirstToken } = extractTokenAtCursor(
        manualInput,
        cursorPos,
      );

      const matches = await api.completePath(token, isFirstToken);
      if (!matches || matches.length === 0) {
        tabSessionRef.current = null;
        return;
      }

      const initialIdx = event.shiftKey ? matches.length - 1 : 0;
      const chosen = matches[initialIdx];
      const beforeToken = manualInput.slice(0, tokenStart);
      const afterToken = manualInput.slice(tokenEnd);
      const nextValue = beforeToken + chosen + afterToken;

      if (matches.length > 1) {
        tabSessionRef.current = {
          beforeToken,
          afterToken,
          matches,
          index: initialIdx,
          expectedValue: nextValue,
        };
      } else {
        // Single match (e.g. a folder): clear session so pressing Tab again drills into it
        tabSessionRef.current = null;
      }

      setManualInputAndCaret(nextValue, beforeToken.length + chosen.length);
      return;
    }

    if (event.key !== "Shift") {
      tabSessionRef.current = null;
    }
  }

  // "Выполнить" runs ONLY the program-built script command
  async function handleRunButton() {
    if (isRunning && api) {
      ++runRequestRef.current;
      try { await api.stopCommand(); }
      catch (err) {
        setEntries(prev => [...prev, { id: nextEntryId.current++, kind: "stderr", text: String(err) }]);
        setIsRunning(false);
      }
      return;
    }
    if (!active || !command || parseNotice) return;
    if (api && !active.sourcePath) { setParseNotice("Файл скрипта не найден."); return; }
    await executeInTerminal(command, active.sourcePath || undefined, displayCommand);
  }

  async function handleOpenPowerShell() {
    if (!api || !active?.sourcePath || !command || parseNotice) return;
    try {
      const result = await api.openPowerShell(command, active.sourcePath);
      if (!result.ok) setEntries(prev => [...prev, { id: nextEntryId.current++, kind: "system", text: result.error || "Не удалось открыть PowerShell." }]);
    } catch (err) {
      setEntries(prev => [...prev, { id: nextEntryId.current++, kind: "stderr", text: String(err) }]);
    }
  }

  async function handleBrowsePathFlag(flag: Flag) {
    if (!api || !active) return;
    let picked: string | null = null;
    if (flag.isPrimaryPath) {
      picked = await api.pickTarget(active.kind === "inspect" ? "file" : "directory");
    } else if (flag.pathKind === "saveFile") {
      picked =
        activeParameterSet === "Rollback"
          ? await api.pickTarget("file")
          : await api.pickSaveOrOpenFile(`Выберите файл для ${flag.name}`);
    } else {
      picked = await api.pickTarget(flag.pathKind === "file" ? "file" : "directory");
    }
    if (picked) updateValue(flag, picked);
  }

  function resolveTransferredPath(data: DataTransfer): string {
    const file = data.files[0];
    if (file) {
      return api
        ? api.getPathForFile(file)
        : (file as File & { path?: string }).path || file.name;
    }
    return normalizePathText(data.getData("text/plain"));
  }

  function pastePath(event: ClipboardEvent<HTMLInputElement>, flag: Flag) {
    const data = event.clipboardData;
    const path = resolveTransferredPath(data);
    if (!data.files.length && path === data.getData("text/plain")) return;
    event.preventDefault();
    if (!path) return;
    const input = event.currentTarget;
    input.setRangeText(path, input.selectionStart ?? 0, input.selectionEnd ?? 0, "end");
    updateValue(flag, input.value);
  }

  function toggleGroupCollapse(groupId: string) {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  }

  function startRenameGroup(groupId: string, currentName: string) {
    setRenamingGroupId(groupId);
    setRenamingGroupValue(currentName);
  }

  function commitRenameGroup(groupId: string) {
    const nextName = renamingGroupValue.trim();
    setAppScripts((current) =>
      current.map((s) => (s.groupId === groupId ? { ...s, group: nextName } : s)),
    );
    setRenamingGroupId(null);
    setRenamingGroupValue("");
  }

  function toggleScriptHidden(scriptId: string) {
    setAppScripts((current) =>
      normalizeGroups(
        current.map((item) =>
          item.id === scriptId ? { ...item, hidden: !item.hidden } : item,
        ),
      ),
    );
  }

  useEffect(() => {
    if (!settingsOpen || !scriptFormOpen) return;
    const dialog = document.getElementById("script-editor-dialog");
    dialog?.focus();
    return () => { document.getElementById("add-script-trigger")?.focus(); };
  }, [settingsOpen, scriptFormOpen]);

  // Settings: script CRUD
  function resetScriptForm() {
    setScriptFormOpen(false);
    setIsDraggingScriptFile(false);
    setEditingScriptId(null);
    setFormTitle("");
    setFormPath("");
    setFormIcon("file");
    setFormGroupId("");
    setFormDescription("");
    setFormHidden(false);
    setFormError("");
  }

  function moveIconSelection(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    const offsets: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -SCRIPT_ICON_COLUMNS,
      ArrowDown: SCRIPT_ICON_COLUMNS,
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    const count = SCRIPT_ICON_OPTIONS.length;
    const next = (index + offset + count) % count;
    const buttons = event.currentTarget.parentElement?.querySelectorAll("button");
    buttons?.[next]?.focus();
    setFormIcon(SCRIPT_ICON_OPTIONS[next].id);
  }

  function startEditScript(script: ScriptItem) {
    if (isProtectedHello(script)) return;
    setScriptFormOpen(true);
    setEditingScriptId(script.id);
    setFormTitle(script.title);
    setFormPath(script.sourcePath);
    setFormIcon(getScriptIconName(script));
    setFormGroupId(script.groupId ?? "");
    setFormDescription(script.description);
    setFormHidden(Boolean(script.hidden));
    setFormError("");
  }

  async function handlePickScriptFile() {
    if (!api) return;
    const picked = await api.pickScriptFile();
    if (picked) {
      setFormPath(picked);
      setFormError("");
      if (!formTitle.trim()) {
        const baseName = picked.split(/[\\/]/).pop()?.replace(/\.ps1$/i, "") ?? "";
        setFormTitle(baseName);
      }
    }
  }

  function handleScriptFileDrop(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDraggingScriptFile(false);
    const resolved = resolveTransferredPath(event.dataTransfer);
    if (resolved) {
      setFormPath(resolved);
      setFormError("");
      if (!formTitle.trim()) {
        const baseName = resolved.split(/[\\/]/).pop()?.replace(/\.ps1$/i, "") ?? "";
        setFormTitle(baseName);
      }
    }
  }

  async function handleSaveScript() {
    if (isParsing) return;
    if (editingScriptId === "bundled-hello") return;

    const cleanPath = formPath.trim().replace(/^"|"$/g, "");
    const isAbsolute =
      /^[A-Za-z]:[\\/]/.test(cleanPath) ||
      cleanPath.startsWith("\\\\") ||
      cleanPath.startsWith("/");
    if (!isAbsolute || !cleanPath.toLowerCase().endsWith(".ps1")) {
      setFormError("Укажите абсолютный путь к файлу с расширением .ps1");
      return;
    }

    const fileName = cleanPath.split(/[\\/]/).pop() || "script.ps1";
    const baseName = fileName.replace(/\.ps1$/i, "");

    setIsParsing(true);
    let parsedFlags: Flag[] = [];
    let parsedDefaultSet: string | undefined;
    let parsedTitle = "";
    let parsedDesc = "";
    let inferredKind: "rename" | "inspect" | undefined;

    if (api) {
      let parsed: Awaited<ReturnType<typeof api.parseScript>>;
      try { parsed = await api.parseScript(cleanPath); }
      catch (err) {
        setIsParsing(false);
        setFormError(String(err));
        return;
      }
      if (!parsed.ok) {
        setIsParsing(false);
        setFormError(parsed.error || "Не удалось прочитать скрипт");
        return;
      }
      parsedFlags = parsed.flags;
      parsedDefaultSet = parsed.defaultParameterSet;
      parsedTitle = parsed.title || "";
      parsedDesc = parsed.description || "";
      inferredKind = parsed.inferredKind;
    }
    setIsParsing(false);

    const finalTitle = formTitle.trim() || parsedTitle || baseName;
    const resolvedKind: "rename" | "inspect" = inferredKind ?? "rename";

    if (editingScriptId) {
      const selectedGroup = existingGroups.find((g) => g.groupId === formGroupId);
      const resolvedGroupId = selectedGroup ? selectedGroup.groupId : undefined;
      const resolvedGroupName = selectedGroup ? selectedGroup.name : "";

      setAppScripts((current) =>
        normalizeGroups(
          current.map((item) =>
            item.id === editingScriptId
              ? {
                  ...item,
                  file: fileName,
                  title: finalTitle,
                  shortTitle: finalTitle,
                  description: formDescription.trim() || parsedDesc || cleanPath,
                  kind: api ? resolvedKind : item.kind,
                  icon: formIcon,
                  groupId: resolvedGroupId,
                  group: resolvedGroupName,
                  hidden: formHidden,
                  sourcePath: cleanPath,
                  defaultParameterSet: parsedDefaultSet,
                  flags: api ? parsedFlags : item.flags,
                }
              : item,
          ),
        ),
      );
      if (api) {
        setValues((current) => ({
          ...current,
          [editingScriptId]: buildInitialValuesForFlags(parsedFlags),
        }));
      }
    } else {
      const id = `script-${Date.now()}`;
      const newScript: ScriptItem = {
        id,
        file: fileName,
        title: finalTitle,
        shortTitle: finalTitle,
        description: formDescription.trim() || parsedDesc || cleanPath,
        kind: resolvedKind,
        icon: formIcon,
        groupId: undefined,
        group: "",
        hidden: formHidden,
        sourcePath: cleanPath,
        defaultParameterSet: parsedDefaultSet,
        flags: parsedFlags,
      };
      setAppScripts((current) => normalizeGroups([...current, newScript]));
      setValues((current) => ({
        ...current,
        [id]: buildInitialValuesForFlags(parsedFlags),
      }));
    }

    resetScriptForm();
  }

  function handleDeleteScript(scriptId: string) {
    if (scriptId === "bundled-hello") return;
    setAppScripts((current) => normalizeGroups(current.filter((item) => item.id !== scriptId)));
    if (editingScriptId === scriptId) {
      resetScriptForm();
    }
  }

  async function handleReparseScript(script: ScriptItem) {
    if (!api || !script.sourcePath) return;
    const parsed = await api.parseScript(script.sourcePath);
    if (!parsed.ok) { setUnblockNotice(parsed.error || "Не удалось прочитать параметры."); return; }
    if (script.id === activeId) setParseNotice("");
    setAppScripts((current) =>
      current.map((item) =>
        item.id === script.id
          ? {
              ...item,
              kind: parsed.inferredKind ?? item.kind,
              defaultParameterSet: parsed.defaultParameterSet,
              flags: parsed.flags,
            }
          : item,
      ),
    );
    setValues((current) => ({
      ...current,
      [script.id]: buildInitialValuesForFlags(parsed.flags),
    }));
  }

  async function handleUnblockScript(script: ScriptItem) {
    if (!api || !script.sourcePath) return;
    try {
      const result = await api.unblockScript(script.sourcePath);
      setUnblockNotice(result.ok && !result.blocked ? "Скрипт разблокирован: " + script.title : result.error || "Не удалось разблокировать скрипт.");
      if (result.ok) setBlockedPaths(prev => ({ ...prev, [script.sourcePath]: result.blocked }));
    } catch (err) { setUnblockNotice(String(err)); }
  }

  const themeStyle = {
    "--color-bg": colors.background,
    "--color-surface": colors.surface,
    "--color-raised": colors.raised,
    "--color-border": colors.border,
    "--color-text": colors.text,
    "--color-muted": colors.muted,
    "--color-accent": colors.accent,
    "--color-success": colors.success,
    "--color-warning": colors.warning,
    "--color-danger": colors.danger,
    "--color-terminal": colors.terminal,
  } as CSSProperties;

  const projectRootDisplay = shellInfo.projectRoot || "C:\\PS-Workbench";
  const phantomHelloPath = `${projectRootDisplay.replace(/[\\/]+$/, "")}\\scripts\\hello.ps1`;

  const draggedScript =
    dragState?.active && dragState.dragKind === "script"
      ? appScripts.find((s) => s.id === dragState.id) ?? null
      : null;

  const draggedGroup =
    dragState?.active && dragState.dragKind === "group"
      ? sidebarBlocks.find(
          (b): b is Extract<SidebarBlock, { kind: "group" }> =>
            b.kind === "group" && b.groupId === dragState.id,
        ) ?? null
      : null;

  function renderScriptCard(script: ScriptItem, idx: number, isTopLevel: boolean) {
    const isBeingDragged = Boolean(
      dragState?.active && dragState.dragKind === "script" && dragState.id === script.id,
    );
    const isGroupTarget =
      dropTarget?.kind === "on-script" && dropTarget.targetScriptId === script.id;
    const showLineBefore =
      dropTarget?.kind === "before-script" && dropTarget.targetScriptId === script.id;
    const showLineAfter =
      dropTarget?.kind === "after-script" && dropTarget.targetScriptId === script.id;

    return (
      <div
        key={script.id}
        className="script-card-slot"
        data-drag-top-block={isTopLevel ? "true" : undefined}
        data-drag-top-kind={isTopLevel ? "script" : undefined}
        data-drag-top-id={isTopLevel ? script.id : undefined}
      >
        {showLineBefore && <div className="drop-line" />}
        <button
          type="button"
          data-drag-script-id={script.id}
          className={`script-card ${active?.id === script.id ? "active" : ""} ${isBeingDragged ? "dragging-source" : ""} ${isGroupTarget ? "drop-group-target" : ""}`}
          onMouseDown={(event) => handleScriptMouseDown(event, script.id)}
          onClick={() => {
            if (suppressNextClickRef.current) return;
            setActiveId(script.id);
          }}
        >
          <span className={`script-icon ${script.kind}`}>
            <Icon name={getScriptIconName(script, idx)} size={18} />
          </span>
          <span className="script-copy">
            <strong>{script.shortTitle}</strong>
            <small>{script.file}</small>
          </span>
          {isGroupTarget ? (
            <span className="drop-group-pill">В группу</span>
          ) : (
            <Icon name="chevron" size={15} />
          )}
        </button>
        {showLineAfter && <div className="drop-line" />}
      </div>
    );
  }

  return (
    <main className={`app-shell ${dragState?.active ? "is-dragging-script" : ""}`} style={themeStyle}>
      <header className="titlebar">
        <div className="brand-mark">
          <Icon name="terminal" size={17} />
        </div>
        <div className="brand">
          PS <strong>Workbench</strong>
        </div>
        <div className="window-actions">
          <button aria-label="Свернуть" onClick={() => api?.minimizeWindow()}>
            <Icon name="minimize" size={15} />
          </button>
          <button aria-label="Развернуть" onClick={() => api?.maximizeWindow()}>
            <Icon name="maximize" size={14} />
          </button>
          <button className="close-window" aria-label="Закрыть" onClick={() => api?.closeWindow()}>
            <Icon name="clear" size={15} />
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="side-heading">
            <span>Сценарии</span>
            <span className="count">{visibleScripts.length}</span>
          </div>
          <nav
            className="script-list"
            ref={scriptListRef}
            aria-label="Выбор сценария"
          >
            {sidebarBlocks.map((block, blockIdx) => {
              if (block.kind === "script") {
                return renderScriptCard(block.script, blockIdx, true);
              }

              const isCollapsed = Boolean(collapsedGroups[block.groupId]);
              const showLineBeforeGroup =
                dropTarget?.kind === "before-group" &&
                dropTarget.targetGroupId === block.groupId;
              const showLineAfterGroup =
                dropTarget?.kind === "after-group" &&
                dropTarget.targetGroupId === block.groupId;
              const isOnGroup =
                dropTarget?.kind === "on-group" && dropTarget.targetGroupId === block.groupId;
              const isGroupBeingDragged = Boolean(
                dragState?.active &&
                  dragState.dragKind === "group" &&
                  dragState.id === block.groupId,
              );
              const isRenaming = renamingGroupId === block.groupId;

              return (
                <div
                  key={block.groupId}
                  className="script-group-wrapper"
                  data-drag-top-block="true"
                  data-drag-top-kind="group"
                  data-drag-top-id={block.groupId}
                >
                  {showLineBeforeGroup && <div className="drop-line" />}
                  <div
                    className={`script-group ${isOnGroup ? "drop-group-target" : ""} ${isGroupBeingDragged ? "dragging-source" : ""}`}
                    data-drag-group-box={block.groupId}
                  >
                    <div
                      className={`script-group-header ${isCollapsed ? "collapsed" : ""}`}
                      data-drag-group-header={block.groupId}
                      data-group-collapsed={isCollapsed ? "true" : "false"}
                      onMouseDown={(event) => handleGroupMouseDown(event, block.groupId)}
                    >
                      <button
                        type="button"
                        className="group-toggle-btn"
                        onClick={() => {
                          if (suppressNextClickRef.current) return;
                          toggleGroupCollapse(block.groupId);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startRenameGroup(block.groupId, block.name);
                        }}
                        aria-expanded={!isCollapsed}
                      >
                        <span className="group-chevron">
                          <Icon name="chevron" size={13} />
                        </span>
                        {isRenaming ? null : (
                          <span className={`group-title ${!block.name ? "unnamed" : ""}`}>
                            {block.name || "Без названия"}
                          </span>
                        )}
                      </button>

                      {isRenaming ? (
                        <input
                          className="group-rename-input"
                          autoFocus
                          value={renamingGroupValue}
                          placeholder="Название группы"
                          onChange={(e) => setRenamingGroupValue(e.target.value)}
                          onBlur={() => commitRenameGroup(block.groupId)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRenameGroup(block.groupId);
                            if (e.key === "Escape") {
                              setRenamingGroupId(null);
                              setRenamingGroupValue("");
                            }
                          }}
                        />
                      ) : (
                        <>
                          <button
                            type="button"
                            className="group-rename-btn"
                            title="Переименовать группу"
                            onClick={(e) => {
                              e.stopPropagation();
                              startRenameGroup(block.groupId, block.name);
                            }}
                          >
                            <Icon name="edit" size={11} />
                          </button>
                          <span className="group-count">{block.items.length}</span>
                        </>
                      )}
                    </div>

                    {!isCollapsed && (
                      <div className="script-group-items">
                        {block.items.map((script, idx) => renderScriptCard(script, idx, false))}
                      </div>
                    )}
                  </div>
                  {showLineAfterGroup && <div className="drop-line" />}
                </div>
              );
            })}

            {dropTarget?.kind === "end" && <div className="drop-line" />}
          </nav>

          <div className="side-footer">
            <span className={`status-dot ${isRunning ? "busy" : ""}`} />
            <div>
              <strong>
                {shellInfo.shellName} {shellInfo.version}
              </strong>
              <small>
                {isRunning
                  ? "Выполняется..."
                  : isElectron
                    ? "Готов к работе"
                    : "Предпросмотр (Web)"}
              </small>
            </div>
            <button
              aria-label="Настройки"
              onClick={() => {
                resetScriptForm();
                setSettingsOpen(true);
              }}
            >
              <Icon name="settings" size={18} />
            </button>
          </div>
        </aside>

        <section className="main-panel">
          <div className="content-head">
            {active ? (
              <div>
                <div className="eyebrow">
                  {active.group?.trim()
                    ? `Сценарий · ${active.group.trim()}`
                    : "Активный сценарий"}
                </div>
                <h1>{active.title}</h1>
                <p>{stripDefaultHints(active.description)}</p>
              </div>
            ) : (
              <div>
                <div className="eyebrow">PS Workbench</div>
                <h1>Терминал PowerShell</h1>
                <p>Выберите сценарий в левой панели или введите команду вручную.</p>
              </div>
            )}
          </div>

          <div className="terminal-card">
            <div className="terminal-toolbar">
              <div className="terminal-title">
                <span className="pwsh-icon">&gt;_</span>
                <span>{shellInfo.shellName}</span>
                <small>{shellInfo.shellExe.replace(/\.exe$/i, "")}</small>
              </div>
              <div className="terminal-tools">
                <button
                  onClick={copyCommand}
                  className={copied ? "copied" : ""}
                  disabled={!command}
                >
                  <Icon name={copied ? "check" : "copy"} size={15} />{" "}
                  {copied ? "Скопировано" : "Копировать"}
                </button>
                <button onClick={clearTerminal} aria-label="Очистить терминал">
                  <Icon name="clear" size={15} /> Очистить
                </button>
              </div>
            </div>

            <div className="terminal-body" ref={terminalScrollRef}>
              {showBanner && (
                <div className="terminal-banner">
                  <div className="terminal-meta">Windows PowerShell 5.1</div>
                  <div className="terminal-meta">
                    (C) Корпорация Майкрософт (Microsoft Corporation). Все права защищены.
                  </div>
                </div>
              )}

              {entries.map((entry) => {
                if (entry.kind === "command") {
                  return (
                    <div className="history-command" key={entry.id}>
                      <span className="prompt">PS</span>
                      {" "}
                      <span className="prompt-path">
                        {entry.promptSuffix ?? promptSuffix}&gt;
                      </span>
                      {entry.text ? (
                        <>
                          {" "}
                          <code>{entry.text}</code>
                        </>
                      ) : null}
                    </div>
                  );
                }
                if (entry.kind === "stdout") {
                  const segs = parseAnsiSegments(entry.text);
                  return (
                    <div className="terminal-line stdout" key={entry.id}>
                      {segs.length === 0
                        ? "\u00A0"
                        : segs.map((seg, i) =>
                            seg.color ? (
                              <span key={i} style={{ color: seg.color }}>
                                {seg.text}
                              </span>
                            ) : (
                              <span key={i}>{seg.text}</span>
                            ),
                          )}
                    </div>
                  );
                }
                return (
                  <div className={`terminal-line ${entry.kind}`} key={entry.id}>
                    {entry.text}
                  </div>
                );
              })}

              {!isRunning && (
                <div className="command-line">
                  <span className="prompt">PS</span>
                  {" "}
                  <span className="prompt-path">{promptSuffix}&gt;</span>
                  {" "}
                  {displayCommand ? <code>{displayCommand}</code> : null}
                  <span className="cursor" />
                </div>
              )}
            </div>

            {showManualInput && (
            <form
              ref={manualFormRef}
              className="terminal-manual-bar"
              onClick={() => manualInputRef.current?.focus()}
              onSubmit={(event) => {
                event.preventDefault();
                if (isRunning) return;
                const cmd = manualInput.trim();
                setManualInput("");
                historyIndexRef.current = -1;
                historyDraftRef.current = "";
                tabSessionRef.current = null;
                if (cmd) {
                  setCommandHistory((prev) => {
                    if (prev[prev.length - 1] === cmd) return prev;
                    return [...prev, cmd].slice(-200);
                  });
                  void executeInTerminal(cmd);
                }
              }}
            >
              <span className="prompt">PS&gt;</span>
              <input
                ref={manualInputRef}
                value={manualInput}
                onChange={(event) => {
                  historyIndexRef.current = -1;
                  tabSessionRef.current = null;
                  setManualInput(event.target.value);
                }}
                onKeyDown={(event) => void handleManualKeyDown(event)}
                placeholder="Ввести команды PowerShell и нажать Enter..."
                disabled={isRunning}
              />
            </form>
            )}

            {(configNotice || parseNotice || commandState.error) && (
              <div className="workbench-notice" role="status">{[configNotice, parseNotice, commandState.error].filter(Boolean).join("\n")}</div>
            )}
            <div className="terminal-status">
              <button className="utility-btn open-powershell-btn" type="button"
                disabled={!api || !active?.sourcePath || !command || Boolean(parseNotice) || isRunning}
                onClick={() => void handleOpenPowerShell()}>
                <Icon name="terminal" size={14} /> Открыть в PowerShell
              </button>
              <button
                className={`run-button status-run-button ${isRunning ? "running" : ""}`}
                onClick={handleRunButton}
                disabled={!isRunning && (!command || Boolean(parseNotice))}
              >
                <Icon name={isRunning ? "stop" : "play"} size={14} />{" "}
                {isRunning ? "Остановить" : "Выполнить"}
              </button>
            </div>
          </div>
        </section>

        <aside className="parameters">
          <div className="parameters-head">
            <div>
              <h2>Параметры</h2>
              <span>{active ? `${active.flags.length} доступно` : "0 доступно"}</span>
            </div>
            {active && active.flags.length > 0 && (
              <button
                onClick={() =>
                  setValues((current) => ({
                    ...current,
                    [active.id]: buildInitialValuesForFlags(active.flags),
                  }))
                }
              >
                Сбросить
              </button>
            )}
          </div>
          <div className="parameter-scroll">
            {!active && (
              <div className="empty-flags">
                <p>Выберите сценарий в левой панели, чтобы настроить его параметры.</p>
              </div>
            )}
            {active && active.flags.length === 0 && (
              <div className="empty-flags">
                <p>
                  {active.sourcePath
                    ? "В блоке param(...) этого скрипта параметров не обнаружено."
                    : "Укажите путь к файлу .ps1 в Настройках — параметры загрузятся автоматически."}
                </p>
              </div>
            )}
            {active?.flags.map((flag) => {
              const value = values[active.id]?.[flag.id] ?? (flag.type === "toggle" && !flag.isBoolParam ? false : "");
              const exclusiveSet = getExclusiveSwitchSet(flag, active.defaultParameterSet);
              const compatible =
                exclusiveSet !== null || isCompatibleWithSet(flag.parameterSets, activeParameterSet);
              const isMandatoryNow =
                flag.mandatory ||
                (Boolean(activeParameterSet) &&
                  Boolean(flag.mandatoryInSets?.includes(activeParameterSet)));

              if (flag.type === "toggle" && flag.isBoolParam) {
                return (
                  <label className={"field-group " + (!compatible ? "param-disabled" : "")} key={flag.id}>
                    <span className="field-label"><strong>{flag.name}{isMandatoryNow ? <em className="req-star"> *</em> : null}</strong></span>
                    <small>{stripDefaultHints(flag.description)}</small>
                    <div className="select-wrap">
                      <select disabled={!compatible} value={typeof value === "string" ? value : ""} onChange={(event) => updateValue(flag, event.target.value)}>
                        <option value="">По умолчанию</option>
                        <option value="true">$true</option>
                        <option value="false">$false</option>
                      </select>
                    </div>
                  </label>
                );
              }
              if (flag.type === "toggle") {
                return (
                  <label
                    className={`toggle-row ${!compatible ? "param-disabled" : ""}`}
                    key={flag.id}
                  >
                    <span>
                      <strong>
                        {flag.name}{isMandatoryNow ? <em className="req-star"> *</em> : null}
                      </strong>
                      <small>{stripDefaultHints(flag.description)}</small>
                    </span>
                    <input
                      type="checkbox"
                      disabled={!compatible}
                      checked={Boolean(value)}
                      onChange={(event) => updateValue(flag, event.target.checked)}
                    />
                    <span className="toggle-ui">
                      <i />
                    </span>
                  </label>
                );
              }

              if (flag.type === "path") {
                const effectivePlaceholder = "C:\\path\\to\\target";
                const pathIcon =
                  (flag.isPrimaryPath ? active.kind === "rename" : flag.pathKind === "directory")
                    ? "folder" : "file";

                return (
                  <div
                    className={`field-group ${!compatible ? "param-disabled" : ""}`}
                    key={flag.id}
                    onDragOver={
                      compatible
                        ? (e) => {
                            e.preventDefault();
                            setDraggingFlagId(flag.id);
                          }
                        : undefined
                    }
                    onDragLeave={() => setDraggingFlagId(null)}
                    onDrop={
                      compatible
                        ? (e) => {
                            e.preventDefault();
                            setDraggingFlagId(null);
                            const dropped = resolveTransferredPath(e.dataTransfer);
                            if (dropped) updateValue(flag, dropped);
                          }
                        : undefined
                    }
                  >
                    <span className="field-label">
                      <strong>
                        {flag.name}
                        {isMandatoryNow ? <em className="req-star"> *</em> : null}
                      </strong>
                    </span>
                    <small>{stripDefaultHints(flag.description)}</small>
                    <div
                      className={`flag-file-row ${draggingFlagId === flag.id ? "drag-over" : ""}`}
                    >
                      <input
                        type="text"
                        disabled={!compatible}
                        value={String(value)}
                        placeholder={effectivePlaceholder}
                        onPaste={(event) => pastePath(event, flag)}
                        onChange={(event) => updateValue(flag, event.target.value)}
                      />
                      {String(value) && compatible && (
                        <button
                          type="button"
                          className="flag-clear-btn"
                          title="Очистить путь"
                          onClick={() => updateValue(flag, "")}
                        >
                          <Icon name="clear" size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!compatible}
                        title={pathIcon === "folder" ? "Выбрать директорию" : "Выбрать файл"}
                        onClick={() => void handleBrowsePathFlag(flag)}
                      >
                        <Icon name={pathIcon} size={14} />
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <label
                  className={`field-group ${!compatible ? "param-disabled" : ""}`}
                  key={flag.id}
                >
                  <span className="field-label">
                    <strong>
                      {flag.name}
                      {isMandatoryNow ? <em className="req-star"> *</em> : null}
                    </strong>
                  </span>
                  <small>{stripDefaultHints(flag.description)}</small>
                  {flag.type === "select" ? (
                    <div className="select-wrap">
                      <select
                        disabled={!compatible}
                        value={String(value)}
                        onChange={(event) => updateValue(flag, event.target.value)}
                      >
                        {flag.options?.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <input
                      type={flag.type}
                      disabled={!compatible}
                      value={String(value)}
                      min={flag.min}
                      max={flag.max}
                      placeholder={flag.placeholder}
                      onChange={(event) => updateValue(flag, event.target.value)}
                    />
                  )}
                </label>
              );
            })}
          </div>
        </aside>
      </div>

      {draggedScript && dragState && (
        <div
          className="drag-ghost"
          style={{
            left: dragState.currentX + 12,
            top: dragState.currentY - 18,
          }}
        >
          <span className={`script-icon ${draggedScript.kind}`}>
            <Icon name={getScriptIconName(draggedScript)} size={16} />
          </span>
          <span className="script-copy">
            <strong>{draggedScript.shortTitle}</strong>
            <small>{draggedScript.file}</small>
          </span>
        </div>
      )}

      {draggedGroup && dragState && (
        <div
          className="drag-ghost"
          style={{
            left: dragState.currentX + 12,
            top: dragState.currentY - 18,
          }}
        >
          <span className="script-icon rename">
            <Icon name="folder" size={16} />
          </span>
          <span className="script-copy">
            <strong>{draggedGroup.name || "Без названия"}</strong>
            <small>Группа · {draggedGroup.items.length}</small>
          </span>
        </div>
      )}

      {settingsOpen && (
        <div className="modal-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <section
            className="settings-modal"
            inert={scriptFormOpen}
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="settings-header">
              <div>
                <span className="settings-kicker">PS Workbench</span>
                <h2 id="settings-title">Настройки</h2>
              </div>
              <button
                className="modal-close"
                onClick={() => setSettingsOpen(false)}
                aria-label="Закрыть настройки"
              >
                <Icon name="clear" size={18} />
              </button>
            </header>

            <div className="settings-layout">
              <nav className="settings-nav" aria-label="Разделы настроек">
                <button
                  className={settingsSection === "scripts" ? "active" : ""}
                  onClick={() => setSettingsSection("scripts")}
                >
                  <Icon name="file" size={17} />
                  <span>
                    <strong>Сценарии</strong>
                    <small>Подключение .ps1</small>
                  </span>
                </button>
                <button
                  className={settingsSection === "terminal" ? "active" : ""}
                  onClick={() => setSettingsSection("terminal")}
                >
                  <Icon name="terminal" size={17} />
                  <span>
                    <strong>Терминал</strong>
                    <small>Приветствие и путь</small>
                  </span>
                </button>
                <button
                  className={settingsSection === "colors" ? "active" : ""}
                  onClick={() => setSettingsSection("colors")}
                >
                  <span className="palette-icon" />
                  <span>
                    <strong>Цвета</strong>
                    <small>Палитра интерфейса</small>
                  </span>
                </button>
              </nav>

              <div className={`settings-content ${settingsSection === "scripts" ? "settings-scripts-content" : ""}`}>
                {settingsSection === "scripts" ? (
                  <>
                    <div className="settings-title-row">
                      <div>
                        <h3>Подключённые сценарии</h3>
                      </div>
                      <span className="settings-count">{appScripts.length}</span>
                    </div>

                    {unblockNotice && <div className="unblock-notice">{unblockNotice}</div>}

                    <div className="connected-scripts-scroll">
                    <div className="connected-scripts">
                      {appScripts.map((script) => {
                        const locked = isProtectedHello(script);
                        return (
                          <div
                            className={`connected-script ${editingScriptId === script.id ? "editing" : ""} ${script.hidden ? "is-hidden" : ""}`}
                            key={script.id}
                          >
                            <span className="connected-file-icon">
                              <Icon name={getScriptIconName(script)} size={17} />
                            </span>
                            <div className="connected-script-info">
                              <div className="connected-script-title-line">
                                <strong>{script.title}</strong>
                                {locked && <span className="builtin-tag">Встроен</span>}
                                {script.groupId && (
                                  <span className="group-tag">
                                    {script.group?.trim() || "Без названия"}
                                  </span>
                                )}
                                {script.hidden && <span className="hidden-tag">Скрыт</span>}
                              </div>
                              <small>
                                {script.sourcePath || `Не задан путь (${script.file})`}
                              </small>
                            </div>
                            <div className="script-row-actions">
                              {blockedPaths[script.sourcePath] && (
                                <button className="script-unlock-action" title="Разблокировать скрипт (Unblock-File)" aria-label="Разблокировать скрипт" onClick={() => void handleUnblockScript(script)}>
                                  <span className="lock-idle"><Icon name="lock" size={14} /></span>
                                  <span className="lock-hover"><Icon name="unlock" size={14} /></span>
                                </button>
                              )}
                              <button
                                title={script.hidden ? "Показать в списке" : "Скрыть из списка"}
                                onClick={() => toggleScriptHidden(script.id)}
                              >
                                <Icon name={script.hidden ? "eyeOff" : "eye"} size={14} />
                              </button>
                              {!locked && (
                                <>
                                  {script.sourcePath && (
                                    <button
                                      title="Перечитать флаги из файла"
                                      onClick={() => void handleReparseScript(script)}
                                    >
                                      <Icon name="refresh" size={14} />
                                    </button>
                                  )}
                                  <button
                                    title="Редактировать"
                                    onClick={() => startEditScript(script)}
                                  >
                                    <Icon name="edit" size={14} />
                                  </button>
                                  <button
                                    className="danger-action"
                                    title="Удалить"
                                    onClick={() => handleDeleteScript(script.id)}
                                  >
                                    <Icon name="trash" size={14} />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    </div>
                    <div className="settings-scripts-footer">
                      <button id="add-script-trigger" className="add-script-button" type="button" onClick={() => { resetScriptForm(); setScriptFormOpen(true); }}>
                        Добавить
                      </button>
                    </div>
                  </>
                ) : settingsSection === "terminal" ? (
                  <>
                    <div className="settings-title-row">
                      <div>
                        <h3>Приветственное сообщение терминала</h3>
                        <p>
                          Выберите текст, который отображается в строке приглашения терминала{" "}
                          <code>PS {"{Приветственное сообщение}"}&gt;</code>.
                        </p>
                      </div>
                    </div>

                    <div className="prompt-options">
                      <button
                        type="button"
                        className={`prompt-option-card ${promptMode === "name" ? "active" : ""}`}
                        aria-pressed={promptMode === "name"}
                        onClick={() => setPromptMode("name")}
                      >
                        <span className="radio-dot" />
                        <div>
                          <strong>Название проекта</strong>
                          <small>Отображает название приложения</small>
                          <code>
                            PS{" "}
                            {(shellInfo.projectName || "PS Workbench").replace(/^PS\s+/i, "")}&gt;
                          </code>
                        </div>
                      </button>

                      <button
                        type="button"
                        className={`prompt-option-card ${promptMode === "path" ? "active" : ""}`}
                        aria-pressed={promptMode === "path"}
                        onClick={() => setPromptMode("path")}
                      >
                        <span className="radio-dot" />
                        <div>
                          <strong>Абсолютный путь к корню проекта</strong>
                          <small>Показывает полное расположение программы</small>
                          <code>PS {projectRootDisplay}&gt;</code>
                        </div>
                      </button>
                    </div>

                    <section className="terminal-input-section" aria-labelledby="terminal-input-title">
                      <div className="settings-title-row">
                        <div>
                          <h3 id="terminal-input-title">Строка ввода команд</h3>
                          <p>Выберите, будет ли отображаться строка ручного ввода команд в нижней части терминала.</p>
                        </div>
                      </div>

                      <div className="prompt-options" role="group" aria-labelledby="terminal-input-title">
                        <button
                          type="button"
                          className={"prompt-option-card" + (!showManualInput ? " active" : "")}
                          aria-pressed={!showManualInput}
                          onClick={() => setShowManualInput(false)}
                        >
                          <span className="radio-dot" aria-hidden="true" />
                          <div>
                            <strong>Скрыть строку ввода</strong>
                            <small>Оставляет только вывод терминала и кнопки запуска сценариев.</small>
                          </div>
                        </button>

                        <button
                          type="button"
                          className={"prompt-option-card" + (showManualInput ? " active" : "")}
                          aria-pressed={showManualInput}
                          onClick={() => setShowManualInput(true)}
                        >
                          <span className="radio-dot" aria-hidden="true" />
                          <div>
                            <strong>Показывать строку ввода</strong>
                            <small>Позволяет вводить команды PowerShell вручную.</small>
                            <code>PS&gt; Ввести команды PowerShell...</code>
                          </div>
                        </button>
                      </div>
                    </section>
                  </>
                ) : (
                  <>
                    <div className="settings-title-row">
                      <div>
                        <h3>Цвета интерфейса</h3>
                        <p>Настройте каждый семантический цвет приложения.</p>
                      </div>
                      <button className="reset-colors" onClick={() => setColors(defaultColors)}>
                        Сбросить цвета
                      </button>
                    </div>
                    <div className="color-grid">
                      {(Object.keys(colors) as Array<keyof ThemeColors>).map((key) => (
                        <label className="color-setting" key={key}>
                          <span>{colorLabels[key]}</span>
                          <div>
                            <input
                              type="color"
                              value={colors[key]}
                              onChange={(event) =>
                                setColors((current) => ({
                                  ...current,
                                  [key]: event.target.value,
                                }))
                              }
                            />
                            <code>{colors[key].toUpperCase()}</code>
                          </div>
                        </label>
                      ))}
                    </div>
                    <div className="palette-preview">
                      <div className="gradient-bar gradient-bw" title="От чёрного до белого" />
                      <div
                        className="gradient-bar gradient-rgb"
                        title="От красного к зелёному, к синему и к красному"
                      />
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
      {settingsOpen && scriptFormOpen && (
        <div className="modal-backdrop script-editor-backdrop" onMouseDown={() => { if (!isParsing) resetScriptForm(); }}>
          <section className="script-editor-modal" id="script-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="script-editor-title" tabIndex={-1}
            onMouseDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !isParsing) { event.stopPropagation(); resetScriptForm(); }
              if (event.key !== "Tab") return;
              const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex='0']"));
              const first = controls[0], last = controls[controls.length - 1];
              if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) { event.preventDefault(); last?.focus(); }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }}>
            <header className="settings-header">
              <h2 id="script-editor-title">{editingScriptId ? "Редактировать сценарий" : "Добавить сценарий"}</h2>
              <button className="modal-close" aria-label="Закрыть окно сценария" disabled={isParsing} onClick={resetScriptForm}><Icon name="clear" size={18} /></button>
            </header>
            <div className="script-editor-content">
            <div
              className={`add-script-card ${isDraggingScriptFile ? "drag-over" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingScriptFile(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setIsDraggingScriptFile(false);
              }}
              onDrop={handleScriptFileDrop}
            >
              <div className="script-fields">
                <div className="add-script-heading">
                  <Icon name={formIcon} size={19} />
                  <div>
                    <strong>
                      Файл сценария
                    </strong>
                    <small>
                      Укажите путь вручную, через «Обзор» или перетащите .ps1 сюда
                    </small>
                  </div>
                </div>

                <div className={editingScriptId ? "form-grid-2" : "form-grid-1"}>
                  <div>
                    <label htmlFor="scriptTitle">Название</label>
                    <div className="settings-path-input">
                      <input
                        id="scriptTitle"
                        value={formTitle}
                        onChange={(event) => setFormTitle(event.target.value)}
                        placeholder="Привет, Мир!"
                      />
                    </div>
                  </div>
                  {editingScriptId && (
                    <div>
                      <label htmlFor="scriptGroup">Группа</label>
                      <div className="settings-select-wrap">
                        <select
                          id="scriptGroup"
                          value={formGroupId}
                          onChange={(event) => setFormGroupId(event.target.value)}
                        >
                          <option value="">Без группы</option>
                          {existingGroups.map((g, idx) => (
                            <option key={g.groupId} value={g.groupId}>
                              {g.name || `Без названия #${idx + 1}`}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>

                <label htmlFor="scriptPath" className="field-top-gap">
                  Абсолютный путь к .ps1 файлу
                </label>
                <div className="settings-path-row">
                  <div className={`settings-path-input ${formError ? "invalid" : ""}`}>
                    <input
                      id="scriptPath"
                      value={formPath}
                      onChange={(event) => {
                        setFormPath(event.target.value);
                        setFormError("");
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void handleSaveScript();
                      }}
                      placeholder={phantomHelloPath}
                    />
                  </div>
                  <button
                    type="button"
                    className="settings-browse-btn"
                    onClick={() => void handlePickScriptFile()}
                  >
                    Обзор
                  </button>
                </div>

                <label htmlFor="scriptDesc" className="field-top-gap">
                  Описание
                </label>
                <div className="settings-path-input">
                  <input
                    id="scriptDesc"
                    value={formDescription}
                    onChange={(event) => setFormDescription(event.target.value)}
                    placeholder='Выводит на экран "Hello, World!"'
                  />
                </div>

                <label className="inline-checkbox field-top-gap">
                  <input
                    type="checkbox"
                    checked={formHidden}
                    onChange={(event) => setFormHidden(event.target.checked)}
                  />
                  <span>Скрыть сценарий из боковой панели</span>
                </label>

                {formError && <span className="path-error">{formError}</span>}
              </div>

              <div className="icon-picker-section">
                <span id="icon-picker-label">Иконка</span>
                <div
                  className="icon-picker-grid"
                  style={{ gridTemplateColumns: `repeat(${SCRIPT_ICON_COLUMNS}, 1fr)` }}
                  role="radiogroup"
                  aria-labelledby="icon-picker-label"
                >
                  {SCRIPT_ICON_OPTIONS.map((opt, index) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={formIcon === opt.id}
                      tabIndex={formIcon === opt.id ? 0 : -1}
                      aria-label={opt.label}
                      title={opt.label}
                      onKeyDown={(event) => moveIconSelection(event, index)}
                      className={`icon-picker-btn ${formIcon === opt.id ? "active" : ""}`}
                      onClick={() => setFormIcon(opt.id)}
                    >
                      <Icon name={opt.id} size={18} />
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-actions">
                <button
                  className="add-script-button"
                  onClick={() => void handleSaveScript()}
                  disabled={isParsing}
                >
                  {isParsing
                    ? "Чтение флагов..."
                    : editingScriptId
                      ? "Сохранить изменения"
                      : "+ Добавить в программу"}
                </button>
                <button className="cancel-edit-button" onClick={resetScriptForm} disabled={isParsing}>
                  Отмена
                </button>
              </div>
            </div>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
