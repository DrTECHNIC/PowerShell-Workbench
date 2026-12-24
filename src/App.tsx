import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { Flag, PromptMode, ScriptItem, ShellInfo, ThemeColors } from "./types";
import { BypassWarning } from "./BypassWarning";
import { type SidebarBlock, type DropTarget, isLegacyDefaultScript, normalizeGroups, applySidebarDrop, applySidebarGroupDrop } from "./sidebar";
import { SCRIPT_ICON_COLUMNS, SCRIPT_ICON_OPTIONS, getScriptIconName, Icon } from "./icons";
import { buildCommand, buildInitialValuesForFlags, normalizePathText, getExclusiveSwitchSet, isCompatibleWithSet } from "./command";
import { type TabCompletionSession, extractTokenAtCursor, parseAnsiSegments } from "./terminal";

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

type PointerDragState = {
  dragKind: "script" | "group";
  id: string;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  active: boolean;
};

function isProtectedHello(script: ScriptItem | null | undefined): boolean {
  if (!script) return false;
  return script.id === "bundled-hello";
}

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

const NOTICE_DURATION_MS = 10_000;

type Notice = {
  id: number;
  kind: "success" | "warning" | "danger";
  message: string;
  source?: "form" | "validation";
};

function WorkbenchNotice({ notice, dismiss }: { notice: Notice; dismiss: (id: number) => void }) {
  const { id, kind, message } = notice;
  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(id), NOTICE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [id, dismiss]);

  return (
    <div className={`workbench-notice ${kind}`} role={kind === "danger" ? "alert" : "status"}>
      <div className="notice-content">
        <strong>{colorLabels[kind]}</strong>
        <div>{message}</div>
      </div>
      <button type="button" aria-label="Закрыть уведомление" onClick={() => dismiss(id)}>
        <Icon name="clear" size={16} />
      </button>
    </div>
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
  const [bypassWarning, setBypassWarning] = useState<{ token: string; waitMs: number } | null>(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [scriptFormOpen, setScriptFormOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"scripts" | "terminal" | "colors">(
    "scripts",
  );
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formPath, setFormPath] = useState("");
  const [formIcon, setFormIcon] = useState<string>("file");
  const [formDescription, setFormDescription] = useState("");
  const [isParsing, setIsParsing] = useState(false);
  const [blockedPaths, setBlockedPaths] = useState<Record<string, boolean>>({});
  const [parseError, setParseError] = useState("");

  const [notices, setNotices] = useState<Notice[]>([]);
  const nextNoticeId = useRef(1);
  const dismissNotice = useCallback((id: number) => {
    setNotices(current => current.filter(notice => notice.id !== id));
  }, []);

  const notify = useCallback((kind: Notice["kind"], message: string, source?: Notice["source"]) => {
    const id = nextNoticeId.current++;
    setNotices(current => {
      const remaining = current.filter(notice => {
        if (source) return notice.source !== source;
        return notice.source !== undefined || notice.kind !== kind || notice.message !== message;
      });
      if (!message) return remaining.length === current.length ? current : remaining;
      return [{ id, kind, message, source }, ...remaining];
    });
  }, []);

  const formError = notices.some(notice => notice.source === "form");
  function setFormError(message: string) {
    notify("danger", message, "form");
  }

  const nextEntryId = useRef(1);
  const runRequestRef = useRef(0);
  const terminalScrollRef = useRef<HTMLDivElement | null>(null);
  const followTerminalOutputRef = useRef(true);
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
        void api.getShellInfo().then(info => {
          if (!cancelled) setShellInfo(info);
        }).catch(err => {
          if (!cancelled) notify("danger", String(err));
        });

        try {
          const loaded = await api.loadConfig();
          const saved = loaded.config;
          if (!cancelled && loaded.warning) notify("warning", loaded.warning);
          const bundled = await api.getBundledScripts().catch(err => {
            if (!saved?.scripts?.length || saved.schemaVersion !== CONFIG_SCHEMA_VERSION) throw err;
            if (!cancelled) notify("warning", "Не удалось обновить встроенные сценарии. " + String(err));
            return [];
          });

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
          if (!cancelled) notify("danger", "Не удалось загрузить конфигурацию: " + String(err));
          return;
        }
      }
      if (!cancelled) setConfigLoaded(true);
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [api, notify]);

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
    }).then((res) => {
      if (!res.ok) notify("danger", res.error || "Не удалось сохранить настройки.");
    }).catch((err) => notify("danger", String(err)));
  }, [api, appScripts, colors, promptMode, showManualInput, collapsedGroups, configLoaded, notify]);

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
        notify("danger", event.message);
        setIsRunning(false);
        return;
      }
      if (event.type === "done") {
        setShellInfo((prev) => ({ ...prev, cwd: event.cwd || prev.cwd }));
        if (event.executionPolicyBlocked) {
          const message = "PowerShell заблокировал выполнение сценария. Если доверяете файлу, включите ExecutionPolicy Bypass в настройках, в разделе «Терминал». Групповые политики Windows сохраняют приоритет.";
          setEntries((prev) => [
            ...prev,
            { id: nextEntryId.current++, kind: "system", text: message },
          ]);
          notify("danger", message);
        } else if (event.exitCode !== 0 && event.exitCode !== 130) {
          notify("danger", `Команда завершилась с кодом ${event.exitCode}.`);
        }
        setIsRunning(false);
      }
    });
    return unsubscribe;
  }, [api, notify]);

  // Follow new output only while the user is at the bottom of the terminal.
  useLayoutEffect(() => {
    const el = terminalScrollRef.current;
    if (el && followTerminalOutputRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries, isRunning]);

  // Auto-refresh flags when switching to a script with a real file path
  useEffect(() => {
    setParseError("");
    if (!api || !active || !active.sourcePath) return;
    let cancelled = false;
    void api.parseScript(active.sourcePath).then((res) => {
      if (cancelled) return;
      if (!res.ok) { setParseError(res.error || "Не удалось прочитать параметры."); return; }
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
          const value = existing[f.id] ?? nextDefaults[f.id];
          merged[f.id] = f.type === "select" && (typeof value !== "string" || !f.options?.includes(value))
            ? ""
            : value;
        }
        return { ...prev, [active.id]: merged };
      });
    }).catch((err) => { if (!cancelled) setParseError(String(err)); });
    return () => {
      cancelled = true;
    };
  }, [api, active?.id, active?.sourcePath]);

  // Real-time command generation for selected script (empty when no script is selected)
  const commandState = useMemo(
    () => buildCommand(active, values, activeParameterSet),
    [active, values, activeParameterSet],
  );
  // Скрытие уведомления не отменяет проверку перед запуском.
  useEffect(() => {
    notify(parseError ? "danger" : "warning", parseError || commandState.error, "validation");
  }, [active?.id, parseError, commandState.error, notify]);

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
    followTerminalOutputRef.current = true;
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

    followTerminalOutputRef.current = true;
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
      notify("danger", res.error || "Не удалось выполнить команду.");
    } catch (err) {
      if (request !== runRequestRef.current) return;
      notify("danger", String(err));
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

      const matches = await api.completePath(token, isFirstToken).catch(err => {
        notify("danger", String(err));
        return [];
      });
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
        notify("danger", String(err));
        setIsRunning(false);
      }
      return;
    }
    if (!active || !command || parseError) return;
    if (api && !active.sourcePath) { setParseError("Файл скрипта не найден."); return; }
    await executeInTerminal(command, active.sourcePath || undefined, displayCommand);
  }

  async function handleOpenPowerShell() {
    if (!api || !active?.sourcePath || !command || parseError) return;
    try {
      const result = await api.openPowerShell(command, active.sourcePath);
      if (!result.ok) notify("danger", result.error || "Не удалось открыть PowerShell.");
    } catch (err) {
      notify("danger", String(err));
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

  async function requestBypass() {
    if (!api || isRunning || policyBusy) return;
    setPolicyBusy(true);
    try {
      if (shellInfo.executionPolicyBypass) {
        const result = await api.disableBypass();
        if (!result.ok || !result.info) throw new Error(result.error || "Не удалось отключить Bypass.");
        setShellInfo(result.info);
        notify("success", "ExecutionPolicy Bypass отключён.");
      } else {
        setBypassWarning(await api.beginBypass());
      }
    } catch (err) {
      notify("danger", String(err));
    } finally {
      setPolicyBusy(false);
    }
  }

  function cancelBypassWarning() {
    if (!api || !bypassWarning) return;
    const token = bypassWarning.token;
    setBypassWarning(null);
    void api.cancelBypass(token).catch(err => notify("danger", String(err)));
  }

  async function confirmBypassWarning(acknowledged: boolean) {
    if (!api || !bypassWarning || !acknowledged || policyBusy) return;
    const token = bypassWarning.token;
    setPolicyBusy(true);
    setBypassWarning(null);
    try {
      const result = await api.confirmBypass(token, acknowledged);
      if (!result.ok || !result.info) throw new Error(result.error || "Не удалось включить Bypass.");
      setShellInfo(result.info);
      notify("warning", "ExecutionPolicy Bypass включён до выхода из приложения.");
    } catch (err) {
      notify("danger", String(err));
    } finally {
      setPolicyBusy(false);
    }
  }

  // Settings: script CRUD
  function resetScriptForm() {
    setScriptFormOpen(false);
    setIsDraggingScriptFile(false);
    setEditingScriptId(null);
    setFormTitle("");
    setFormPath("");
    setFormIcon("file");
    setFormDescription("");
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
    setFormDescription(script.description);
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
      setAppScripts((current) =>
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
                sourcePath: cleanPath,
                defaultParameterSet: parsedDefaultSet,
                flags: api ? parsedFlags : item.flags,
              }
            : item,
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
        hidden: false,
        sourcePath: cleanPath,
        defaultParameterSet: parsedDefaultSet,
        flags: parsedFlags,
      };
      setAppScripts((current) => [...current, newScript]);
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
    let parsed: Awaited<ReturnType<typeof api.parseScript>>;
    try {
      parsed = await api.parseScript(script.sourcePath);
    } catch (err) {
      notify("danger", String(err));
      return;
    }
    if (!parsed.ok) {
      notify("danger", parsed.error || "Не удалось прочитать параметры.");
      return;
    }
    if (script.id === activeId) setParseError("");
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
      if (result.ok && !result.blocked) {
        notify("success", "Скрипт разблокирован: " + script.title);
      } else {
        notify("danger", result.error || "Не удалось разблокировать скрипт.");
      }
      if (result.ok) setBlockedPaths(prev => ({ ...prev, [script.sourcePath]: result.blocked }));
    } catch (err) { notify("danger", String(err)); }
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
                {shellInfo.shellName} {shellInfo.version}{shellInfo.executionPolicyBypass && <span className="bypass-status" title="Запрошен ExecutionPolicy Bypass"> · Bypass</span>}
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

            <div
              className="terminal-body"
              ref={terminalScrollRef}
              onScroll={(event) => {
                const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
                followTerminalOutputRef.current = scrollHeight - scrollTop - clientHeight <= 2;
              }}
              onWheel={(event) => {
                if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) {
                  followTerminalOutputRef.current = false;
                }
              }}
            >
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

            <div className="terminal-status">
              <button className="utility-btn open-powershell-btn" type="button"
                disabled={!api || !active?.sourcePath || !command || Boolean(parseError) || isRunning}
                onClick={() => void handleOpenPowerShell()}>
                <Icon name="terminal" size={14} /> Открыть в PowerShell
              </button>
              <button
                className={`run-button status-run-button ${isRunning ? "running" : ""}`}
                onClick={handleRunButton}
                disabled={!isRunning && (!command || Boolean(parseError))}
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
                        <option value="" aria-label="Пустое значение" />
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
            inert={scriptFormOpen || Boolean(bypassWarning)}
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
                    <section className="terminal-input-section" aria-labelledby="execution-policy-title">
                      <div className="settings-title-row">
                        <div>
                          <h3 id="execution-policy-title">Политика выполнения сценариев</h3>
                          <p>По умолчанию используется политика PowerShell. Bypass можно включить до закрытия приложения.</p>
                        </div>
                      </div>
                      <div className="bypass-setting">
                        <div>
                          <strong>ExecutionPolicy Bypass</strong>
                          <small className={shellInfo.executionPolicyBypass ? "bypass-status" : ""}>
                            {shellInfo.executionPolicyBypass ? "Включён для новых сессий" : "Выключен"}
                          </small>
                        </div>
                        <button type="button" className="bypass-action" aria-pressed={Boolean(shellInfo.executionPolicyBypass)}
                          disabled={!api || isRunning || policyBusy}
                          onClick={() => void requestBypass()}>
                          {shellInfo.executionPolicyBypass ? "Отключить" : "Включить"}
                        </button>
                      </div>
                      {isRunning && <p className="bypass-setting-hint">Дождитесь завершения выполнения команды.</p>}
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

                <label htmlFor="scriptTitle">Название</label>
                <div className="settings-path-input">
                  <input
                    id="scriptTitle"
                    value={formTitle}
                    onChange={(event) => setFormTitle(event.target.value)}
                    placeholder="Привет, Мир!"
                  />
                </div>

                <label htmlFor="scriptPath" className="field-top-gap">
                  Абсолютный путь к .ps1 файлу
                </label>
                <div className="settings-path-row">
                  <div className={`settings-path-input ${formError ? "invalid" : ""}`}>
                    <input
                      id="scriptPath"
                      aria-invalid={formError}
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
      {bypassWarning && (
        <BypassWarning key={bypassWarning.token} waitMs={bypassWarning.waitMs}
          onCancel={cancelBypassWarning} onConfirm={value => void confirmBypassWarning(value)} />
      )}
      <div className="notice-stack">
        {notices.map(notice => (
          <WorkbenchNotice key={notice.id} notice={notice} dismiss={dismissNotice} />
        ))}
      </div>
    </main>
  );
}
