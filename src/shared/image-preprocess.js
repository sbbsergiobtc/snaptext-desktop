/**
 * Pure RGBA pixel processing pipeline for SnapMark.
 * Works identically in browser Canvas/OffscreenCanvas AND in Node (pngjs) for automated testing.
 *
 * Key capabilities:
 * 1. Spreadsheet Gridline Detection (detects faint Excel/Google Sheets row & column borders)
 * 2. Ink-Presence Cell Inspection (identifies which grid cells actually contain text vs. empty)
 * 3. Gridline Suppression & Contrast Enhancement (removes faint gray lines that confuse OCR)
 * 4. Smooth Bilinear/Bicubic Upscaling (3x–4x) for sharp small-font OCR (e.g. 10pt Excel cells)
 */

/**
 * Compute grayscale luminance array [0..255] from RGBA Uint8ClampedArray / Buffer.
 */
export function computeLuminance(rgba, width, height) {
  const lum = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    const a = rgba[p + 3] / 255;
    // Composite over white background if transparent
    const r = rgba[p] * a + 255 * (1 - a);
    const g = rgba[p + 1] * a + 255 * (1 - a);
    const b = rgba[p + 2] * a + 255 * (1 - a);
    lum[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return lum;
}

/**
 * Estimate dominant background luminance (supports both light-mode and dark-mode screenshots).
 */
export function estimateBackgroundLuminance(lum) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < lum.length; i++) hist[lum[i]]++;
  let bestVal = 255;
  let bestCount = 0;
  for (let v = 0; v < 256; v++) {
    if (hist[v] > bestCount) {
      bestCount = hist[v];
      bestVal = v;
    }
  }
  return bestVal;
}

/**
 * Group contiguous candidate line indices into single center positions.
 */
function collapseLineRuns(indices, maxGap = 2) {
  if (!indices.length) return [];
  const groups = [];
  let start = indices[0];
  let prev = indices[0];
  for (let i = 1; i < indices.length; i++) {
    if (indices[i] - prev <= maxGap) {
      prev = indices[i];
    } else {
      groups.push({ start, end: prev, center: Math.round((start + prev) / 2) });
      start = indices[i];
      prev = indices[i];
    }
  }
  groups.push({ start, end: prev, center: Math.round((start + prev) / 2) });
  return groups;
}

/**
 * Detect horizontal and vertical spreadsheet gridlines (Excel, Google Sheets, Notion, HTML tables).
 * Returns null if no reliable grid structure is detected.
 */
export function detectSpreadsheetGrid(rgba, width, height) {
  if (width < 40 || height < 24) return null;

  const lum = computeLuminance(rgba, width, height);
  const bgLum = estimateBackgroundLuminance(lum);
  const isDarkTheme = bgLum < 128;

  // For light mode (bg ~255), gridlines are ~160..244 (delta 10..95 darker than bg).
  // For dark mode (bg ~20..40), gridlines are lighter by 10..95.
  const isGridPixel = (v) => {
    const diff = isDarkTheme ? v - bgLum : bgLum - v;
    return diff >= 8 && diff <= 115;
  };

  const isInkPixel = (v) => {
    const diff = isDarkTheme ? v - bgLum : bgLum - v;
    return diff > 100;
  };

  // Scan horizontal lines: a gridline row has >= 55% grid-colored pixels AND very low ink disruption
  // and differs from the background.
  const hCandidates = [];
  for (let y = 0; y < height; y++) {
    let gridCount = 0;
    let nonBgCount = 0;
    let sumDiff = 0;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const v = lum[rowOff + x];
      const diff = Math.abs(v - bgLum);
      if (diff >= 8) {
        nonBgCount++;
        sumDiff += diff;
      }
      if (isGridPixel(v)) gridCount++;
    }
    const gridRatio = gridCount / width;
    const nonBgRatio = nonBgCount / width;
    const meanDiff = nonBgCount > 0 ? sumDiff / nonBgCount : 0;
    if (gridRatio >= 0.52 && nonBgRatio >= 0.58 && meanDiff <= 110) {
      hCandidates.push(y);
    }
  }

  // Scan vertical lines: a gridline column has >= 55% grid-colored pixels
  const vCandidates = [];
  for (let x = 0; x < width; x++) {
    let gridCount = 0;
    let nonBgCount = 0;
    let sumDiff = 0;
    for (let y = 0; y < height; y++) {
      const v = lum[y * width + x];
      const diff = Math.abs(v - bgLum);
      if (diff >= 8) {
        nonBgCount++;
        sumDiff += diff;
      }
      if (isGridPixel(v)) gridCount++;
    }
    const gridRatio = gridCount / height;
    const nonBgRatio = nonBgCount / height;
    const meanDiff = nonBgCount > 0 ? sumDiff / nonBgCount : 0;
    if (gridRatio >= 0.52 && nonBgRatio >= 0.58 && meanDiff <= 110) {
      vCandidates.push(x);
    }
  }

  const hLines = collapseLineRuns(hCandidates, 2);
  const vLines = collapseLineRuns(vCandidates, 2);

  // Need at least 1 internal horizontal line AND at least 1 internal vertical line to confirm a real grid
  const innerH = hLines.filter((l) => l.center > 3 && l.center < height - 4);
  const innerV = vLines.filter((l) => l.center > 3 && l.center < width - 4);

  if (innerH.length < 1 && innerV.length < 2) return null;
  if (innerH.length < 1 || innerV.length < 1) return null;

  // Build row intervals and column intervals from detected gridlines + image boundaries
  const buildSegments = (lines, totalSize, minSpan) => {
    const cuts = [0, ...lines.map((l) => l.center), totalSize];
    const unique = [];
    for (const c of cuts) {
      if (!unique.length || c - unique[unique.length - 1] >= 4) {
        unique.push(c);
      }
    }
    if (totalSize - unique[unique.length - 1] >= 4) {
      unique.push(totalSize);
    } else {
      unique[unique.length - 1] = totalSize;
    }

    const segments = [];
    for (let i = 0; i < unique.length - 1; i++) {
      const start = unique[i];
      const end = unique[i + 1];
      if (end - start >= minSpan) {
        segments.push({ start, end });
      }
    }
    return segments;
  };

  const rows = buildSegments(hLines, height, 10);
  const cols = buildSegments(vLines, width, 12);

  if (rows.length < 1 || cols.length < 2) return null;

  // Inspect each cell for actual ink pixels (excluding 2px inner padding so border remnants don't count)
  const cells = rows.map((row, rIdx) =>
    cols.map((col, cIdx) => {
      const padX = Math.min(3, Math.floor((col.end - col.start) / 6));
      const padY = Math.min(2, Math.floor((row.end - row.start) / 6));
      const x0 = Math.max(0, col.start + padX);
      const x1 = Math.min(width, col.end - padX);
      const y0 = Math.max(0, row.start + padY);
      const y1 = Math.min(height, row.end - padY);

      let inkCount = 0;
      for (let y = y0; y < y1; y++) {
        const off = y * width;
        for (let x = x0; x < x1; x++) {
          if (isInkPixel(lum[off + x])) inkCount++;
        }
      }

      return {
        row: rIdx,
        col: cIdx,
        x0: col.start,
        y0: row.start,
        x1: col.end,
        y1: row.end,
        inkCount,
        hasInk: inkCount >= 6,
      };
    })
  );

  // Trim completely empty outer columns and outer rows (common when dragging slightly past the table edge)
  const colHasAnyInk = cols.map((_, c) => cells.some((r) => r[c].hasInk));
  const rowHasAnyInk = rows.map((_, r) => cells[r].some((cell) => cell.hasInk));

  const firstRow = rowHasAnyInk.indexOf(true);
  const lastRow = rowHasAnyInk.lastIndexOf(true);
  const firstCol = colHasAnyInk.indexOf(true);
  const lastCol = colHasAnyInk.lastIndexOf(true);

  if (firstRow === -1 || firstCol === -1) return null;

  const trimmedRows = rows.slice(firstRow, lastRow + 1);
  const trimmedCols = cols.slice(firstCol, lastCol + 1);
  const trimmedCells = cells
    .slice(firstRow, lastRow + 1)
    .map((rowArr, r) =>
      rowArr.slice(firstCol, lastCol + 1).map((cell, c) => ({
        ...cell,
        row: r,
        col: c,
      }))
    );

  return {
    rows: trimmedRows,
    cols: trimmedCols,
    cells: trimmedCells,
    hLines,
    vLines,
    isDarkTheme,
    bgLum,
  };
}

/**
 * Produce a clean, OCR-optimized RGBA buffer:
 * - Inverts dark-mode images to crisp black-on-white
 * - Suppresses detected spreadsheet gridlines (replacing gridline pixels with pure white
 *   ONLY where they aren't dark text strokes)
 * - Applies gentle adaptive contrast boost so small fonts become razor-sharp
 * - Upscales by `scale` (default 3x) with bilinear interpolation + mild unsharp feel
 */
export function preprocessForOCR(rgba, width, height, options = {}) {
  const { scale = 3, grid = null, pad = 16 } = options;

  const lum = computeLuminance(rgba, width, height);
  const bgLum = grid?.bgLum ?? estimateBackgroundLuminance(lum);
  const isDarkTheme = grid?.isDarkTheme ?? bgLum < 128;

  // Step 1: Normalize to black-on-white grayscale (background-relative so thin gray UI text stays crisp)
  const clean = new Uint8Array(width * height);
  for (let i = 0; i < lum.length; i++) {
    const dist = isDarkTheme ? lum[i] - bgLum : bgLum - lum[i];
    let v;
    if (grid) {
      // Preserve separation between faint gridlines (dist <= 100) and dark ink so Step 2 can erase gridlines cleanly
      const inv = 255 - Math.max(0, dist);
      if (inv > 215) {
        v = 255;
      } else if (inv < 90) {
        v = Math.max(0, Math.round(inv * 0.65));
      } else {
        v = Math.round(((inv - 90) / (215 - 90)) * 197 + 58);
      }
    } else {
      // Non-grid text (UI, PDF, web): push background + light hover/selection tints (e.g. #CCE8FF) to white,
      // while pulling muted/gray text (e.g. #6E6E73) strongly toward black
      if (dist <= 38) {
        v = 255;
      } else {
        const norm = Math.min(1, (dist - 38) / 92);
        v = Math.round(255 * Math.pow(1 - norm, 1.55));
      }
    }
    clean[i] = v;
  }

  // Step 2: Erase detected gridlines cleanly (without touching dark text strokes)
  if (grid) {
    for (const hl of grid.hLines) {
      for (let y = Math.max(0, hl.start - 1); y <= Math.min(height - 1, hl.end + 1); y++) {
        const off = y * width;
        for (let x = 0; x < width; x++) {
          if (clean[off + x] > 110) clean[off + x] = 255;
        }
      }
    }
    for (const vl of grid.vLines) {
      for (let x = Math.max(0, vl.start - 1); x <= Math.min(width - 1, vl.end + 1); x++) {
        for (let y = 0; y < height; y++) {
          const idx = y * width + x;
          if (clean[idx] > 110) clean[idx] = 255;
        }
      }
    }
  }

  // Step 2b: Trim excessive blank whitespace for non-grid crops so empty space doesn't dilute OCR DPI/PSM
  let srcClean = clean;
  let srcW = width;
  let srcH = height;

  if (!grid) {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const off = y * width;
      for (let x = 0; x < width; x++) {
        if (clean[off + x] < 240) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const margin = 6;
      const cx0 = Math.max(0, minX - margin);
      const cy0 = Math.max(0, minY - margin);
      const cx1 = Math.min(width - 1, maxX + margin);
      const cy1 = Math.min(height - 1, maxY + margin);
      const cw = cx1 - cx0 + 1;
      const ch = cy1 - cy0 + 1;
      if (cw < width || ch < height) {
        const cropped = new Uint8Array(cw * ch);
        for (let y = 0; y < ch; y++) {
          const sOff = (cy0 + y) * width + cx0;
          cropped.set(clean.subarray(sOff, sOff + cw), y * cw);
        }
        srcClean = cropped;
        srcW = cw;
        srcH = ch;
      }
    }
  }

  const effectiveScale = !grid && srcH < 90 && srcW < 700 ? Math.max(scale, 4) : scale;

  // Step 3: Bilinear upscale + white padding border (Tesseract performs significantly better with quiet margin)
  const innerW = Math.round(srcW * effectiveScale);
  const innerH = Math.round(srcH * effectiveScale);
  const outW = innerW + pad * 2;
  const outH = innerH + pad * 2;
  const outRgba = new Uint8ClampedArray(outW * outH * 4);
  outRgba.fill(255);

  for (let oy = 0; oy < innerH; oy++) {
    const sy = oy / effectiveScale;
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;

    const dstRow = (oy + pad) * outW;
    const srcRow0 = y0 * srcW;
    const srcRow1 = y1 * srcW;

    for (let ox = 0; ox < innerW; ox++) {
      const sx = ox / effectiveScale;
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;

      const v00 = srcClean[srcRow0 + x0];
      const v10 = srcClean[srcRow0 + x1];
      const v01 = srcClean[srcRow1 + x0];
      const v11 = srcClean[srcRow1 + x1];

      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      let val = Math.round(top + (bot - top) * fy);

      // Gentle contrast snap for crisp character edges
      if (val > 225) val = 255;
      else if (val < 120) val = Math.max(0, Math.round(val * 0.8));

      const dst = (dstRow + ox + pad) * 4;
      outRgba[dst] = val;
      outRgba[dst + 1] = val;
      outRgba[dst + 2] = val;
      outRgba[dst + 3] = 255;
    }
  }

  return {
    rgba: outRgba,
    width: outW,
    height: outH,
    scale: effectiveScale,
    pad,
  };
}

/**
 * Extract a sub-region RGBA crop for a single cell (for targeted high-precision rescue OCR).
 */
export function cropRgbaRegion(rgba, srcWidth, srcHeight, x0, y0, x1, y1, inset = 2) {
  const cx0 = Math.max(0, Math.min(srcWidth - 1, Math.floor(x0 + inset)));
  const cy0 = Math.max(0, Math.min(srcHeight - 1, Math.floor(y0 + inset)));
  const cx1 = Math.max(cx0 + 1, Math.min(srcWidth, Math.ceil(x1 - inset)));
  const cy1 = Math.max(cy0 + 1, Math.min(srcHeight, Math.ceil(y1 - inset)));

  const w = cx1 - cx0;
  const h = cy1 - cy0;
  const out = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    const srcOff = ((cy0 + y) * srcWidth + cx0) * 4;
    const dstOff = y * w * 4;
    out.set(rgba.subarray(srcOff, srcOff + w * 4), dstOff);
  }

  return { rgba: out, width: w, height: h };
}
