import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  desktopCapturer,
  screen,
  ipcMain,
  clipboard,
  dialog,
  Notification,
  nativeImage,
} from 'electron';
import {
  isFirstLaunch,
  loadSettings,
  saveSettings,
  loadHistory,
  addHistoryEntry,
  clearHistory,
  deleteHistoryEntry,
  resolveInitialFormat,
} from './store.js';
import {
  runOcrOnPngBuffer,
  prewarmWorker,
  terminateWorker,
} from './ocr-service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..', '..');

function assetPath(rel) {
  return path.join(APP_ROOT, 'assets', rel);
}

function rendererPath(file) {
  return path.join(APP_ROOT, 'src', 'renderer', file);
}

function tessdataPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'tessdata');
  }
  return path.join(APP_ROOT, 'assets', 'tessdata');
}

const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');

let tray = null;
let overlayWindow = null;
let hudWindow = null;
let settingsWindow = null;
let pendingCapture = null;
let isCapturing = false;
let hudPinned = true;
let activeHotkey = null;
let settings = null;

// Single instance enforcement
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    openSettingsWindow();
  });
}

function getTrayIcon() {
  const icon = nativeImage.createFromPath(assetPath('icon-32.png'));
  return icon.isEmpty() ? nativeImage.createFromPath(assetPath('icon.ico')) : icon;
}

function getWindowIcon() {
  const ico = assetPath('icon.ico');
  return fs.existsSync(ico) ? ico : assetPath('icon-128.png');
}

function registerHotkey(accelerator) {
  if (activeHotkey) {
    try {
      globalShortcut.unregister(activeHotkey);
    } catch {
      // ignore
    }
    activeHotkey = null;
  }

  if (!accelerator) return { ok: true };
  try {
    const ok = globalShortcut.register(accelerator, () => {
      startScreenCapture();
    });
    if (!ok) {
      return {
        ok: false,
        error: `Windows o otra aplicación ya tiene reservado el atajo "${accelerator}". Prueba otra combinación.`,
      };
    }
    activeHotkey = accelerator;
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || `Atajo no válido: ${accelerator}`,
    };
  }
}

function applyLoginItem(enabled) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args: ['--autostart'],
    });
  } catch {
    // ignore in unsigned dev environments if unsupported
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const hotkeyLabel = settings?.hotkey || 'Alt+Shift+S';
  const menu = Menu.buildFromTemplate([
    {
      label: `Capturar pantalla (${hotkeyLabel})`,
      click: () => startScreenCapture(),
    },
    {
      label: 'Pegar recorte del portapapeles',
      click: () => captureFromClipboard(),
    },
    {
      label: 'Mostrar último resultado',
      enabled: Boolean(hudWindow && !hudWindow.isDestroyed()),
      click: () => {
        if (hudWindow && !hudWindow.isDestroyed()) {
          hudWindow.show();
          hudWindow.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Preferencias e historial…',
      click: () => openSettingsWindow(),
    },
    {
      label: 'Iniciar con Windows',
      type: 'checkbox',
      checked: Boolean(settings?.startWithWindows),
      click: (item) => {
        settings = saveSettings({ startWithWindows: item.checked });
        applyLoginItem(settings.startWithWindows);
        broadcastSettings();
        rebuildTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: 'Salir de SnapText',
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`SnapText Desktop · Pulsa ${hotkeyLabel} para capturar`);
}

function broadcastSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('settings:updated', settings);
  }
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.webContents.send('settings:updated', settings);
  }
}

function broadcastHistory(items) {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('history:updated', items);
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 860,
    height: 640,
    minWidth: 700,
    minHeight: 500,
    title: 'SnapText · Preferencias',
    icon: getWindowIcon(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  settingsWindow.loadFile(rendererPath('settings.html'));
  settingsWindow.once('ready-to-show', () => {
    settingsWindow.show();
  });
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function ensureHudWindow(anchorRect = null, targetDisplay = null) {
  const display = targetDisplay || screen.getPrimaryDisplay();
  const work = display.workArea;
  const hudW = 520;
  const hudH = 420;

  let x = Math.round(work.x + (work.width - hudW) / 2);
  let y = Math.round(work.y + (work.height - hudH) / 2);

  if (anchorRect) {
    x = anchorRect.x + display.bounds.x;
    y = anchorRect.y + anchorRect.height + display.bounds.y + 14;
    if (y + hudH > work.y + work.height - 10) {
      y = Math.max(work.y + 10, anchorRect.y + display.bounds.y - hudH - 14);
    }
    x = Math.max(work.x + 10, Math.min(work.x + work.width - hudW - 10, x));
    y = Math.max(work.y + 10, Math.min(work.y + work.height - hudH - 10, y));
  }

  if (hudWindow && !hudWindow.isDestroyed()) {
    if (anchorRect) {
      hudWindow.setBounds({ x, y, width: hudW, height: hudH });
    }
    hudWindow.setAlwaysOnTop(hudPinned, 'floating');
    hudWindow.show();
    hudWindow.focus();
    return hudWindow;
  }

  hudWindow = new BrowserWindow({
    width: hudW,
    height: hudH,
    minWidth: 420,
    minHeight: 320,
    x,
    y,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: hudPinned,
    resizable: true,
    skipTaskbar: false,
    title: 'SnapText',
    icon: getWindowIcon(),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  hudWindow.setAlwaysOnTop(hudPinned, 'floating');
  hudWindow.loadFile(rendererPath('hud.html'));
  hudWindow.on('closed', () => {
    hudWindow = null;
    rebuildTrayMenu();
  });

  rebuildTrayMenu();
  return hudWindow;
}

function sendHudState(payload) {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  if (hudWindow.webContents.isLoading()) {
    hudWindow.webContents.once('did-finish-load', () => {
      if (hudWindow && !hudWindow.isDestroyed()) {
        hudWindow.webContents.send('hud:state', payload);
      }
    });
  } else {
    hudWindow.webContents.send('hud:state', payload);
  }
}

async function startScreenCapture() {
  if (isCapturing) return;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.focus();
    return;
  }

  isCapturing = true;
  try {
    // Temporarily hide HUD/Settings if open so the frozen screenshot is clean
    const hudWasVisible = Boolean(hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible());
    if (hudWasVisible) {
      hudWindow.hide();
      await new Promise((r) => setTimeout(r, 110));
    }

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const physW = Math.max(1, Math.round(display.bounds.width * display.scaleFactor));
    const physH = Math.max(1, Math.round(display.bounds.height * display.scaleFactor));

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: physW, height: physH },
    });

    const source =
      sources.find((s) => s.display_id === String(display.id)) || sources[0];

    if (!source || source.thumbnail.isEmpty()) {
      throw new Error('No se pudo capturar la pantalla actual.');
    }

    pendingCapture = {
      nativeImage: source.thumbnail,
      display,
    };

    overlayWindow = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: false,
      resizable: true,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreenable: true,
      fullscreen: true,
      enableLargerThanScreen: true,
      backgroundColor: '#000000',
      show: false,
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlayWindow.loadFile(rendererPath('overlay.html'));

    overlayWindow.webContents.once('did-finish-load', () => {
      if (!overlayWindow || overlayWindow.isDestroyed()) return;
      overlayWindow.webContents.send('overlay:init', {
        imageDataUrl: source.thumbnail.toDataURL(),
        width: display.bounds.width,
        height: display.bounds.height,
        hotkey: settings.hotkey,
      });
      overlayWindow.setBounds(display.bounds);
      overlayWindow.setAlwaysOnTop(true, 'screen-saver');
      overlayWindow.show();
      overlayWindow.focus();
    });

    overlayWindow.on('closed', () => {
      overlayWindow = null;
      isCapturing = false;
    });
  } catch (err) {
    isCapturing = false;
    pendingCapture = null;
    new Notification({
      title: 'SnapText',
      body: err?.message || 'No se pudo iniciar la captura de pantalla.',
    }).show();
  }
}

async function processPngBuffer(pngBuffer, anchorRect = null, display = null, sourceTitle = 'Captura de escritorio') {
  settings = loadSettings();

  if (settings.showHud) {
    ensureHudWindow(anchorRect, display);
    sendHudState({
      status: 'loading',
      settings,
      pinned: hudPinned,
    });
  }

  try {
    const result = await runOcrOnPngBuffer(pngBuffer, settings, tessdataPath());
    const targetFmt = resolveInitialFormat(settings);
    const copyFmt = targetFmt === 'preview' ? 'markdown' : targetFmt;
    const textToCopy = result.formats[copyFmt] || result.formats.markdown || result.formats.plain;

    let autoCopied = false;
    if (settings.autoCopy && textToCopy && !settings.appendMode) {
      clipboard.writeText(textToCopy);
      autoCopied = true;
    }

    if (textToCopy && textToCopy.trim().length > 0) {
      const nextHistory = addHistoryEntry({
        markdown: result.formats.markdown,
        tsv: result.formats.tsv,
        plain: result.formats.plain,
        csv: result.formats.csv,
        json: result.formats.json,
        isTable: result.isTable,
        rows: result.rows,
        cols: result.cols,
        confidence: result.confidence,
        sourceTitle,
      });
      broadcastHistory(nextHistory);
    }

    if (settings.showHud) {
      ensureHudWindow(anchorRect, display);
      sendHudState({
        status: 'result',
        result,
        autoCopied,
        settings,
        pinned: hudPinned,
      });
    } else {
      const label = result.isTable
        ? `Tabla ${result.rows}×${result.cols} copiada al portapapeles`
        : 'Texto copiado al portapapeles';
      new Notification({
        title: 'SnapText',
        body: textToCopy.trim() ? label : 'No se detectó texto en el área seleccionada.',
      }).show();
    }
  } catch (err) {
    if (settings.showHud) {
      ensureHudWindow(anchorRect, display);
      sendHudState({
        status: 'error',
        error: err?.message || 'Error al reconocer el texto.',
        settings,
        pinned: hudPinned,
      });
    } else {
      new Notification({
        title: 'SnapText · Error',
        body: err?.message || 'Error al reconocer el texto.',
      }).show();
    }
  }
}

async function captureFromClipboard() {
  const img = clipboard.readImage();
  if (!img || img.isEmpty()) {
    return {
      ok: false,
      error: 'No hay ninguna imagen en el portapapeles. Haz primero un recorte (Win + Shift + S).',
    };
  }
  await processPngBuffer(img.toPNG(), null, screen.getPrimaryDisplay(), 'Recorte del portapapeles');
  return { ok: true };
}

function registerIpcHandlers() {
  ipcMain.on('overlay:cancel', () => {
    pendingCapture = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.close();
    }
    isCapturing = false;
  });

  ipcMain.on('overlay:submit', async (_event, rect) => {
    const capture = pendingCapture;
    pendingCapture = null;

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.close();
    }
    isCapturing = false;

    if (!capture || !rect || rect.width < 10 || rect.height < 10) return;

    const { nativeImage: fullImg, display } = capture;
    const imgSize = fullImg.getSize();
    const vpW = Math.max(1, Number(rect.viewportWidth) || display.bounds.width);
    const vpH = Math.max(1, Number(rect.viewportHeight) || display.bounds.height);
    const scaleX = imgSize.width / vpW;
    const scaleY = imgSize.height / vpH;

    const cropRect = {
      x: Math.max(0, Math.min(imgSize.width - 1, Math.round(rect.x * scaleX))),
      y: Math.max(0, Math.min(imgSize.height - 1, Math.round(rect.y * scaleY))),
      width: Math.max(1, Math.round(rect.width * scaleX)),
      height: Math.max(1, Math.round(rect.height * scaleY)),
    };
    cropRect.width = Math.min(cropRect.width, imgSize.width - cropRect.x);
    cropRect.height = Math.min(cropRect.height, imgSize.height - cropRect.y);

    const anchorRect = {
      x: Math.round(rect.x * (display.bounds.width / vpW)),
      y: Math.round(rect.y * (display.bounds.height / vpH)),
      width: Math.round(rect.width * (display.bounds.width / vpW)),
      height: Math.round(rect.height * (display.bounds.height / vpH)),
    };

    const cropped = fullImg.crop(cropRect);
    await processPngBuffer(cropped.toPNG(), anchorRect, display, 'Captura de pantalla');
  });

  ipcMain.handle('app:copy-text', (_e, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  ipcMain.handle('app:save-file', async (_e, { text, format }) => {
    const extMap = {
      markdown: { name: 'Markdown', ext: 'md' },
      tsv: { name: 'Excel TSV', ext: 'tsv' },
      csv: { name: 'CSV', ext: 'csv' },
      plain: { name: 'Texto plano', ext: 'txt' },
      json: { name: 'JSON', ext: 'json' },
    };
    const meta = extMap[format] || extMap.markdown;
    const parentWin = hudWindow && !hudWindow.isDestroyed() ? hudWindow : settingsWindow;
    const res = await dialog.showSaveDialog(parentWin, {
      title: 'Guardar extracción de SnapText',
      defaultPath: `snaptext-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${meta.ext}`,
      filters: [{ name: meta.name, extensions: [meta.ext] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, String(text ?? ''), 'utf8');
    return { saved: true, filePath: res.filePath };
  });

  ipcMain.handle('app:start-capture', () => {
    setTimeout(() => startScreenCapture(), 80);
    return true;
  });

  ipcMain.handle('app:open-settings', () => {
    openSettingsWindow();
    return true;
  });

  ipcMain.on('hud:close', () => {
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.hide();
    }
  });

  ipcMain.handle('hud:set-pinned', (_e, pinned) => {
    hudPinned = Boolean(pinned);
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.setAlwaysOnTop(hudPinned, 'floating');
    }
    return hudPinned;
  });

  ipcMain.handle('settings:get', () => {
    settings = loadSettings();
    return settings;
  });

  ipcMain.handle('settings:update', (_e, partial) => {
    const prevHotkey = settings.hotkey;
    if (partial?.hotkey && partial.hotkey !== prevHotkey) {
      const reg = registerHotkey(partial.hotkey);
      if (!reg.ok) {
        // Restore previous hotkey if new one is invalid/reserved
        registerHotkey(prevHotkey);
        return { ok: false, error: reg.error, settings };
      }
    }

    settings = saveSettings(partial);

    if (Object.prototype.hasOwnProperty.call(partial, 'startWithWindows')) {
      applyLoginItem(settings.startWithWindows);
    }

    broadcastSettings();
    rebuildTrayMenu();
    return { ok: true, settings };
  });

  ipcMain.handle('hotkey:set-paused', (_e, paused) => {
    if (paused) {
      if (activeHotkey) {
        try {
          globalShortcut.unregister(activeHotkey);
        } catch {
          // ignore
        }
        activeHotkey = null;
      }
    } else {
      registerHotkey(settings.hotkey);
    }
    return true;
  });

  ipcMain.handle('history:get', () => loadHistory());
  ipcMain.handle('history:clear', () => {
    const empty = clearHistory();
    broadcastHistory(empty);
    return empty;
  });
  ipcMain.handle('history:delete', (_e, id) => {
    const next = deleteHistoryEntry(id);
    broadcastHistory(next);
    return next;
  });

  ipcMain.handle('app:capture-clipboard', () => captureFromClipboard());
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.snaptext.desktop');
  Menu.setApplicationMenu(null);

  const firstRun = isFirstLaunch();
  settings = loadSettings();
  if (firstRun) {
    saveSettings(settings);
  }

  tray = new Tray(getTrayIcon());
  tray.on('click', () => {
    tray.popUpContextMenu();
  });
  tray.on('double-click', () => {
    startScreenCapture();
  });

  registerIpcHandlers();
  const reg = registerHotkey(settings.hotkey);
  if (!reg.ok) {
    // Fallback to F8 if Alt+Shift+S was reserved on this machine
    const fallback = registerHotkey('F8');
    if (fallback.ok) {
      settings = saveSettings({ hotkey: 'F8' });
    }
  }
  rebuildTrayMenu();

  // Keep running silently in tray even when all windows are closed
  app.on('window-all-closed', (e) => {
    e?.preventDefault?.();
  });

  // Prewarm offline OCR worker quietly in the background
  setTimeout(() => prewarmWorker(settings.ocrLanguage, tessdataPath()), 700);

  // Open main window directly on manual launch; stay silent in tray only when auto-started by Windows
  const isAutoStart = process.argv.includes('--autostart');
  if (!isAutoStart) {
    openSettingsWindow();
  }
});

app.on('will-quit', async () => {
  globalShortcut.unregisterAll();
  await terminateWorker();
});
