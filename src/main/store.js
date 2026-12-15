import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export const DEFAULT_SETTINGS = {
  hotkey: 'Alt+Shift+S',
  ocrLanguage: 'spa+eng',
  defaultFormat: 'markdown',
  rememberLastFormat: false,
  lastUsedFormat: 'markdown',
  tableMode: 'auto',
  firstRowAsHeader: false,
  autoCopy: true,
  showHud: true,
  appendMode: false,
  startWithWindows: false,
  theme: 'auto',
};

export const MAX_HISTORY_ITEMS = 25;

export function resolveInitialFormat(settings) {
  if (settings?.rememberLastFormat) {
    const last = settings.lastUsedFormat;
    if (['markdown', 'tsv', 'preview', 'csv', 'plain'].includes(last)) {
      return last;
    }
  }
  return 'markdown';
}

function getDataDir() {
  return app.getPath('userData');
}

function getSettingsPath() {
  return path.join(getDataDir(), 'settings.json');
}

function getHistoryPath() {
  return path.join(getDataDir(), 'history.json');
}

export function isFirstLaunch() {
  return !fs.existsSync(getSettingsPath());
}

export function loadSettings() {
  try {
    const filePath = getSettingsPath();
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  const current = loadSettings();
  const next = { ...current, ...partial };
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(getSettingsPath(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function loadHistory() {
  try {
    const filePath = getHistoryPath();
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    const items = JSON.parse(raw);
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

export function addHistoryEntry(entry) {
  const items = loadHistory();
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    ...entry,
  };
  const next = [record, ...items].slice(0, MAX_HISTORY_ITEMS);
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(getHistoryPath(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function clearHistory() {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(getHistoryPath(), '[]', 'utf8');
  return [];
}

export function deleteHistoryEntry(id) {
  const items = loadHistory();
  const next = items.filter((i) => i.id !== id);
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(getHistoryPath(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}
