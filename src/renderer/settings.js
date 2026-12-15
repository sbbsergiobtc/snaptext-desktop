const PRESETS = [
  { value: 'Alt+Shift+S', label: 'Alt + Shift + S', sub: 'Recomendado' },
  { value: 'Ctrl+Shift+X', label: 'Ctrl + Shift + X', sub: 'Disponible' },
  { value: 'F8', label: 'Tecla F8', sub: 'Disponible' },
  { value: 'F9', label: 'Tecla F9', sub: 'Disponible' },
];

const els = {
  captureNowBtn: document.getElementById('captureNowBtn'),
  pasteClipboardBtn: document.getElementById('pasteClipboardBtn'),
  hotkeyPresets: document.getElementById('hotkeyPresets'),
  hotkeyError: document.getElementById('hotkeyError'),
  startWithWindows: document.getElementById('startWithWindows'),
  autoCopy: document.getElementById('autoCopy'),
  showHud: document.getElementById('showHud'),
  appendMode: document.getElementById('appendMode'),
  ocrLanguage: document.getElementById('ocrLanguage'),
  rememberLastFormat: document.getElementById('rememberLastFormat'),
  tableMode: document.getElementById('tableMode'),
  firstRowAsHeader: document.getElementById('firstRowAsHeader'),
  themeSegmented: document.getElementById('themeSegmented'),
  historyList: document.getElementById('historyList'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  saveIndicator: document.getElementById('saveIndicator'),
};

let settings = null;
let isRecording = false;
let flashTimer = null;

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function renderHotkeys() {
  const isPreset = PRESETS.some((p) => p.value === settings.hotkey);
  const customActive = !isPreset && !isRecording;

  const cards = PRESETS.map((p) => {
    const active = !isRecording && settings.hotkey === p.value;
    return `
      <button type="button" class="preset-chip ${active ? 'active' : ''}" data-hotkey="${p.value}">
        <span class="preset-name">${p.label}</span>
        <span class="preset-sub">${p.sub}</span>
      </button>
    `;
  }).join('');

  const customTitle = isRecording ? 'Pulsa una tecla…' : 'Nuevo Atajo';
  const customSub = isRecording
    ? 'Esc para cancelar'
    : customActive
      ? `Activo: ${settings.hotkey}`
      : 'Personalizar…';

  const customCard = `
    <button type="button" class="preset-chip ${customActive ? 'active' : ''} ${isRecording ? 'recording' : ''}" data-custom-hotkey="true">
      <span class="preset-name">${customTitle}</span>
      <span class="preset-sub">${customSub}</span>
    </button>
  `;

  els.hotkeyPresets.innerHTML = cards + customCard;
}

function syncUI() {
  if (!settings) return;
  applyTheme(settings.theme);
  els.startWithWindows.checked = Boolean(settings.startWithWindows);
  els.autoCopy.checked = Boolean(settings.autoCopy);
  els.showHud.checked = Boolean(settings.showHud);
  els.appendMode.checked = Boolean(settings.appendMode);
  els.rememberLastFormat.checked = Boolean(settings.rememberLastFormat);
  els.firstRowAsHeader.checked = Boolean(settings.firstRowAsHeader);
  els.ocrLanguage.value = settings.ocrLanguage || 'spa+eng';
  els.tableMode.value = settings.tableMode || 'auto';

  els.themeSegmented.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.themeVal === (settings.theme || 'auto'));
  });

  renderHotkeys();
}

async function update(partial) {
  els.hotkeyError.hidden = true;
  const res = await window.snaptext.updateSettings(partial);
  if (res && !res.ok) {
    els.hotkeyError.textContent = res.error || 'No se pudo asignar este atajo.';
    els.hotkeyError.hidden = false;
    if (res.settings) settings = res.settings;
    syncUI();
    return false;
  }
  if (res?.settings) {
    settings = res.settings;
  }
  syncUI();
  els.saveIndicator.textContent = 'Preferencias guardadas';
  els.saveIndicator.classList.add('saved');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    els.saveIndicator.textContent = 'Activo en segundo plano (bandeja de Windows)';
    els.saveIndicator.classList.remove('saved');
  }, 1600);
  return true;
}

function renderHistory(items) {
  els.clearHistoryBtn.hidden = !items?.length;
  if (!items || !items.length) {
    els.historyList.innerHTML = `
      <div class="history-empty">
        Todavía no has capturado nada. Pulsa <strong>${escapeHtml(settings?.hotkey || 'Alt+Shift+S')}</strong> en cualquier programa para empezar.
      </div>
    `;
    return;
  }

  els.historyList.innerHTML = items
    .map((item) => {
      const text = item.markdown || item.plain || '';
      const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
      const tag = item.isTable ? `Tabla ${item.rows}×${item.cols}` : 'Texto';
      return `
        <div class="history-item">
          <div class="history-main">
            <div class="history-meta">
              <span class="history-tag">${escapeHtml(tag)}</span>
              <span>${formatRelative(item.createdAt)}</span>
            </div>
            <div class="history-snippet" title="${escapeHtml(text)}">${escapeHtml(firstLine)}</div>
          </div>
          <div class="history-actions">
            <button type="button" class="mini-btn" data-copy-id="${escapeHtml(item.id)}">Copiar</button>
            <button type="button" class="mini-btn" data-del-id="${escapeHtml(item.id)}" title="Eliminar">×</button>
          </div>
        </div>
      `;
    })
    .join('');

  els.historyList.querySelectorAll('[data-copy-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = items.find((i) => i.id === btn.dataset.copyId);
      if (!target) return;
      await window.snaptext.copyText(target.markdown || target.plain || '');
      btn.classList.add('copied');
      btn.textContent = 'Copiado';
      setTimeout(() => {
        btn.classList.remove('copied');
        btn.textContent = 'Copiar';
      }, 1300);
    });
  });

  els.historyList.querySelectorAll('[data-del-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = await window.snaptext.deleteHistoryItem(btn.dataset.delId);
      renderHistory(next);
    });
  });
}

function buildAcceleratorFromEvent(e) {
  const modifierOnly = ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key);
  if (modifierOnly) return null;

  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  let keyName = '';
  if (e.code?.startsWith('Key')) {
    keyName = e.code.slice(3).toUpperCase();
  } else if (e.code?.startsWith('Digit')) {
    keyName = e.code.slice(5);
  } else if (/^F\d{1,2}$/.test(e.key)) {
    keyName = e.key.toUpperCase();
  } else if (e.code === 'Space') {
    keyName = 'Space';
  } else if (e.key === 'PrintScreen') {
    keyName = 'PrintScreen';
  } else if (e.key.length === 1) {
    keyName = e.key.toUpperCase();
  } else {
    keyName = e.key;
  }

  // Require at least one modifier unless it's a Function key (F1..F12) or PrintScreen
  if (parts.length === 0 && !/^F\d{1,2}$/.test(keyName) && keyName !== 'PrintScreen') {
    return { error: 'Usa una tecla de función (F1–F12) o combina Ctrl / Alt / Shift + una tecla para evitar conflictos al escribir.' };
  }

  parts.push(keyName);
  return { accelerator: parts.join('+') };
}

async function setRecording(val) {
  isRecording = val;
  await window.snaptext.setHotkeyPaused(val);
  renderHotkeys();
}

els.hotkeyPresets.addEventListener('click', async (e) => {
  const custom = e.target.closest('[data-custom-hotkey]');
  if (custom) {
    await setRecording(!isRecording);
    return;
  }
  const btn = e.target.closest('[data-hotkey]');
  if (!btn) return;
  if (isRecording) await setRecording(false);
  await update({ hotkey: btn.dataset.hotkey });
});

window.addEventListener(
  'keydown',
  async (e) => {
    if (isRecording) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        await setRecording(false);
        return;
      }
      const parsed = buildAcceleratorFromEvent(e);
      if (!parsed) return; // Wait until non-modifier key is pressed
      await setRecording(false);
      if (parsed.error) {
        els.hotkeyError.textContent = parsed.error;
        els.hotkeyError.hidden = false;
        return;
      }
      await update({ hotkey: parsed.accelerator });
      return;
    }

    // Ctrl+V inside Settings triggers clipboard OCR
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      const res = await window.snaptext.captureClipboard();
      if (res && !res.ok && res.error) {
        els.hotkeyError.textContent = res.error;
        els.hotkeyError.hidden = false;
      }
    }
  },
  true
);

['startWithWindows', 'autoCopy', 'showHud', 'appendMode', 'rememberLastFormat', 'firstRowAsHeader'].forEach((id) => {
  els[id].addEventListener('change', () => update({ [id]: els[id].checked }));
});

['ocrLanguage', 'tableMode'].forEach((id) => {
  els[id].addEventListener('change', () => update({ [id]: els[id].value }));
});

els.themeSegmented.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-theme-val]');
  if (!btn) return;
  update({ theme: btn.dataset.themeVal });
});

els.captureNowBtn.addEventListener('click', () => {
  window.snaptext.startCapture();
});

els.pasteClipboardBtn.addEventListener('click', async () => {
  els.hotkeyError.hidden = true;
  const res = await window.snaptext.captureClipboard();
  if (res && !res.ok && res.error) {
    els.hotkeyError.textContent = res.error;
    els.hotkeyError.hidden = false;
  }
});

els.clearHistoryBtn.addEventListener('click', async () => {
  const empty = await window.snaptext.clearHistory();
  renderHistory(empty);
});

document.querySelectorAll('[data-nav]').forEach((link) => {
  link.addEventListener('click', () => {
    document.querySelectorAll('[data-nav]').forEach((l) => l.classList.remove('active'));
    link.classList.add('active');
  });
});

window.snaptext.onSettingsUpdated((next) => {
  settings = next;
  syncUI();
});

window.snaptext.onHistoryUpdated((items) => {
  renderHistory(items);
});

function formatRelative(ts) {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return 'Ahora';
  if (diff < 3600) return `Hace ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `Hace ${Math.floor(diff / 3600)} h`;
  return new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function init() {
  settings = await window.snaptext.getSettings();
  syncUI();
  const items = await window.snaptext.getHistory();
  renderHistory(items);
}

init();
