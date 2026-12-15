const frozenScreen = document.getElementById('frozenScreen');
const dimBackdrop = document.getElementById('dimBackdrop');
const selectionBox = document.getElementById('selectionBox');
const dimsLabel = document.getElementById('dimsLabel');

let isDragging = false;
let origin = null;
let rect = null;

window.snaptext.onOverlayInit((payload) => {
  if (payload?.imageDataUrl) {
    frozenScreen.src = payload.imageDataUrl;
  }
});

function paintBox() {
  if (!rect) return;
  selectionBox.style.left = `${rect.x}px`;
  selectionBox.style.top = `${rect.y}px`;
  selectionBox.style.width = `${rect.width}px`;
  selectionBox.style.height = `${rect.height}px`;
  dimsLabel.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
}

window.addEventListener('mousedown', (e) => {
  if (e.button === 2) {
    window.snaptext.cancelSelection();
    return;
  }
  if (e.button !== 0) return;

  isDragging = true;
  origin = { x: e.clientX, y: e.clientY };
  rect = { x: origin.x, y: origin.y, width: 0, height: 0 };
  dimBackdrop.style.display = 'none';
  paintBox();
  selectionBox.classList.add('visible');
});

window.addEventListener('mousemove', (e) => {
  if (!isDragging || !origin) return;
  const x = Math.min(origin.x, e.clientX);
  const y = Math.min(origin.y, e.clientY);
  const width = Math.abs(e.clientX - origin.x);
  const height = Math.abs(e.clientY - origin.y);
  rect = { x, y, width, height };
  paintBox();
});

window.addEventListener('mouseup', (e) => {
  if (!isDragging) return;
  isDragging = false;
  const finalRect = rect;
  origin = null;
  rect = null;

  if (!finalRect || finalRect.width < 10 || finalRect.height < 10) {
    selectionBox.classList.remove('visible');
    dimBackdrop.style.display = '';
    return;
  }

  const imgRect = frozenScreen.getBoundingClientRect();
  window.snaptext.submitSelection({
    ...finalRect,
    viewportWidth: imgRect.width || window.innerWidth,
    viewportHeight: imgRect.height || window.innerHeight,
  });
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    window.snaptext.cancelSelection();
  }
});

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.snaptext.cancelSelection();
});
