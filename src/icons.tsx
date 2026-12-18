import type { ReactNode } from "react";
import type { ScriptItem } from "./types";

export const SCRIPT_ICON_COLUMNS = 5;
export const SCRIPT_ICON_OPTIONS: Array<{ id: string; label: string }> = [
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

export function getScriptIconName(script: ScriptItem, idx = 0): string {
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

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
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
