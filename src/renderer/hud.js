const els = {
  metaPill: document.getElementById('metaPill'),
  copiedPill: document.getElementById('copiedPill'),
  pinBtn: document.getElementById('pinBtn'),
  recaptureBtn: document.getElementById('recaptureBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  closeBtn: document.getElementById('closeBtn'),
  formatTabs: document.getElementById('formatTabs'),
  appendBtn: document.getElementById('appendBtn'),
  skeletonBox: document.getElementById('skeletonBox'),
  errorBox: document.getElementById('errorBox'),
  resultTextarea: document.getElementById('resultTextarea'),
  resultPreview: document.getElementById('resultPreview'),
  saveBtn: document.getElementById('saveBtn'),
  copyBtn: document.getElementById('copyBtn'),
};

const ICON_COPY = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.8"/><path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"/></svg>`;
const ICON_CHECK = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-6.5"/></svg>`;

let settings = {};
let currentResult = null;
let activeTab = 'markdown';
let editedBuffers = {};
let pinned = true;

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function resolveFormat(s) {
  if (s?.rememberLastFormat) {
    const last = s.lastUsedFormat;
    if (['markdown', 'tsv', 'preview', 'csv', 'plain'].includes(last)) {
      return last;
    }
  }
  return 'markdown';
}

function getActiveText() {
  if (activeTab === 'preview') return editedBuffers.markdown || '';
  return editedBuffers[activeTab] ?? editedBuffers.markdown ?? '';
}

function showLoading() {
  els.metaPill.textContent = 'Analizando…';
  els.metaPill.className = 'meta-pill';
  els.copiedPill.hidden = true;
  els.errorBox.hidden = true;
  els.resultTextarea.hidden = true;
  els.resultPreview.hidden = true;
  els.skeletonBox.hidden = false;
  els.saveBtn.disabled = true;
  els.copyBtn.disabled = true;
}

function showError(msg) {
  els.metaPill.textContent = 'No completado';
  els.metaPill.className = 'meta-pill error';
  els.copiedPill.hidden = true;
  els.skeletonBox.hidden = true;
  els.resultTextarea.hidden = true;
  els.resultPreview.hidden = true;
  els.errorBox.textContent = msg;
  els.errorBox.hidden = false;
}

function mergeResult(result) {
  const isAppending = Boolean(settings?.appendMode && currentResult && editedBuffers.markdown);
  if (!isAppending) {
    editedBuffers = {
      markdown: result.formats.markdown || '',
      tsv: result.formats.tsv || '',
      csv: result.formats.csv || '',
      plain: result.formats.plain || '',
      json: result.formats.json || '',
    };
  } else {
    editedBuffers = {
      markdown: `${editedBuffers.markdown}\n\n${result.formats.markdown || ''}`.trim(),
      tsv: `${editedBuffers.tsv}\n${result.formats.tsv || ''}`.trim(),
      csv: `${editedBuffers.csv}\n${result.formats.csv || ''}`.trim(),
      plain: `${editedBuffers.plain}\n\n${result.formats.plain || ''}`.trim(),
      json: result.formats.json || editedBuffers.json,
    };
  }
  currentResult = result;
}

function renderResult(autoCopied = false) {
  if (!currentResult) return;
  els.skeletonBox.hidden = true;
  els.errorBox.hidden = true;

  const meta = currentResult.isTable
    ? `Tabla ${currentResult.rows}×${currentResult.cols}`
    : 'Texto';
  const conf = currentResult.confidence ? ` · ${currentResult.confidence}%` : '';
  els.metaPill.textContent = `${meta}${conf}`;
  els.metaPill.className = 'meta-pill';

  els.copiedPill.hidden = !autoCopied;
  els.appendBtn.classList.toggle('active', Boolean(settings?.appendMode));

  els.formatTabs.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeTab);
  });

  if (activeTab === 'preview') {
    els.resultTextarea.hidden = true;
    els.resultPreview.innerHTML = renderMarkdownPreviewHtml(editedBuffers.markdown || '');
    els.resultPreview.hidden = false;
  } else {
    els.resultPreview.hidden = true;
    els.resultTextarea.value = editedBuffers[activeTab] ?? '';
    els.resultTextarea.hidden = false;
  }

  els.saveBtn.disabled = false;
  els.copyBtn.disabled = false;
  if (autoCopied) {
    els.copyBtn.classList.add('copied');
    els.copyBtn.innerHTML = `${ICON_CHECK} Copiado`;
    setTimeout(() => {
      els.copyBtn.classList.remove('copied');
      els.copyBtn.innerHTML = `${ICON_COPY} Copiar`;
    }, 1500);
  }
}

window.snaptext.onHudState(async (payload) => {
  if (payload?.settings) {
    settings = payload.settings;
    applyTheme(settings.theme);
    els.appendBtn.classList.toggle('active', Boolean(settings.appendMode));
  }
  if (typeof payload?.pinned === 'boolean') {
    pinned = payload.pinned;
    els.pinBtn.classList.toggle('active', pinned);
  }

  if (payload.status === 'loading') {
    showLoading();
    return;
  }

  if (payload.status === 'error') {
    showError(payload.error || 'Error al reconocer el texto.');
    return;
  }

  if (payload.status === 'result' && payload.result) {
    mergeResult(payload.result);
    if (!settings?.appendMode) {
      activeTab = resolveFormat(settings);
    }
    let copiedNow = Boolean(payload.autoCopied);
    if (settings?.autoCopy && settings?.appendMode) {
      await window.snaptext.copyText(getActiveText());
      copiedNow = true;
    }
    renderResult(copiedNow);
  }
});

window.snaptext.onSettingsUpdated((next) => {
  settings = next;
  applyTheme(next.theme);
  els.appendBtn.classList.toggle('active', Boolean(next.appendMode));
});

els.formatTabs.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-tab]');
  if (!btn) return;
  activeTab = btn.dataset.tab;
  if (settings?.rememberLastFormat) {
    const res = await window.snaptext.updateSettings({ lastUsedFormat: activeTab });
    if (res?.settings) settings = res.settings;
  }
  renderResult(false);
});

els.resultTextarea.addEventListener('input', () => {
  editedBuffers[activeTab] = els.resultTextarea.value;
});

els.appendBtn.addEventListener('click', async () => {
  const res = await window.snaptext.updateSettings({ appendMode: !settings?.appendMode });
  if (res?.settings) settings = res.settings;
  els.appendBtn.classList.toggle('active', Boolean(settings.appendMode));
});

els.copyBtn.addEventListener('click', async () => {
  await window.snaptext.copyText(getActiveText());
  els.copyBtn.classList.add('copied');
  els.copyBtn.innerHTML = `${ICON_CHECK} Copiado`;
  els.copiedPill.hidden = false;
  setTimeout(() => {
    els.copyBtn.classList.remove('copied');
    els.copyBtn.innerHTML = `${ICON_COPY} Copiar`;
  }, 1500);
});

els.saveBtn.addEventListener('click', () => {
  const fmt = activeTab === 'preview' ? 'markdown' : activeTab;
  window.snaptext.saveFile({ text: getActiveText(), format: fmt });
});

els.pinBtn.addEventListener('click', async () => {
  pinned = await window.snaptext.setPinned(!pinned);
  els.pinBtn.classList.toggle('active', pinned);
});

els.recaptureBtn.addEventListener('click', () => {
  window.snaptext.startCapture();
});

els.settingsBtn.addEventListener('click', () => {
  window.snaptext.openSettings();
});

els.closeBtn.addEventListener('click', () => {
  window.snaptext.closeHud();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    window.snaptext.closeHud();
  }
});

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMarkdownPreviewHtml(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }
    if (line.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      const header = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        body.push(lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()));
        i++;
      }
      out.push(
        `<table><thead><tr>${header.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${body
          .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      );
      continue;
    }
    out.push(`<p>${escapeHtml(line)}</p>`);
    i++;
  }
  return out.join('') || '<p>Sin contenido reconocido.</p>';
}
