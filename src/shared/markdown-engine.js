/**
 * SnapMark Spatial Layout & Markdown Engine
 *
 * Transforms OCR word bounding boxes (and optional detected spreadsheet grids) into:
 * - Clean GitHub-Flavored Markdown (tables with empty cells preserved, headings, lists, paragraphs)
 * - TSV (paste directly into Excel / Google Sheets!)
 * - CSV (RFC 4180 escaped)
 * - JSON (array of row arrays or objects)
 * - Plain text
 */

function escapeMarkdownCell(text) {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeCsvCell(text) {
  const s = String(text ?? '').trim();
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Clean minor OCR noise tokens (stray vertical bars from gridlines, isolated punctuation noise).
 */
export function cleanWordText(text) {
  if (!text) return '';
  const trimmed = text.trim();
  // Drop lone vertical bar artifacts from residual gridlines
  if (/^[|¦│┃]+$/.test(trimmed)) return '';
  return trimmed;
}

/**
 * Map OCR words (in upscaled+padded coordinates) into a detected pixel grid.
 * Returns a 2D array of strings [row][col].
 */
export function mapWordsToGrid(words, grid, { scale = 3, pad = 16 } = {}) {
  const numRows = grid.rows.length;
  const numCols = grid.cols.length;
  const buckets = Array.from({ length: numRows }, () =>
    Array.from({ length: numCols }, () => [])
  );

  for (const w of words || []) {
    const text = cleanWordText(w.text);
    if (!text) continue;

    // Convert upscaled+padded bbox back to original image coordinates
    const x0 = (w.bbox.x0 - pad) / scale;
    const x1 = (w.bbox.x1 - pad) / scale;
    const y0 = (w.bbox.y0 - pad) / scale;
    const y1 = (w.bbox.y1 - pad) / scale;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;

    // Find matching row & col
    let rIdx = grid.rows.findIndex((r) => cy >= r.start - 2 && cy <= r.end + 2);
    if (rIdx === -1) {
      // Nearest row fallback
      rIdx = findNearestSegment(grid.rows, cy);
    }

    let cIdx = grid.cols.findIndex((c) => cx >= c.start - 2 && cx <= c.end + 2);
    if (cIdx === -1) {
      cIdx = findNearestSegment(grid.cols, cx);
    }

    if (rIdx >= 0 && cIdx >= 0) {
      buckets[rIdx][cIdx].push({ text, x0, cy });
    }
  }

  return buckets.map((rowArr) =>
    rowArr.map((cellWords) => {
      if (!cellWords.length) return '';
      cellWords.sort((a, b) => a.x0 - b.x0);
      return cellWords.map((w) => w.text).join(' ').trim();
    })
  );
}

function findNearestSegment(segments, pos) {
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < segments.length; i++) {
    const mid = (segments[i].start + segments[i].end) / 2;
    const dist = Math.abs(pos - mid);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Group OCR words into visual lines when no pixel grid was found.
 */
function groupWordsIntoLines(words) {
  const clean = (words || [])
    .map((w) => ({
      text: cleanWordText(w.text),
      x0: w.bbox.x0,
      y0: w.bbox.y0,
      x1: w.bbox.x1,
      y1: w.bbox.y1,
      h: Math.max(1, w.bbox.y1 - w.bbox.y0),
      cy: (w.bbox.y0 + w.bbox.y1) / 2,
    }))
    .filter((w) => w.text.length > 0);

  if (!clean.length) return [];

  clean.sort((a, b) => a.cy - b.cy || a.x0 - b.x0);

  const lines = [];
  for (const word of clean) {
    let matched = null;
    for (const line of lines) {
      const tol = Math.max(line.avgHeight, word.h) * 0.55;
      if (Math.abs(word.cy - line.cy) <= tol) {
        matched = line;
        break;
      }
    }
    if (matched) {
      matched.words.push(word);
      const n = matched.words.length;
      matched.cy = matched.words.reduce((s, x) => s + x.cy, 0) / n;
      matched.y0 = Math.min(matched.y0, word.y0);
      matched.y1 = Math.max(matched.y1, word.y1);
      matched.avgHeight = matched.words.reduce((s, x) => s + x.h, 0) / n;
    } else {
      lines.push({
        words: [word],
        cy: word.cy,
        y0: word.y0,
        y1: word.y1,
        avgHeight: word.h,
      });
    }
  }

  for (const line of lines) {
    line.words.sort((a, b) => a.x0 - b.x0);
  }
  lines.sort((a, b) => a.cy - b.cy);
  return lines;
}

/**
 * Attempt borderless table detection from word bounding boxes using gap analysis & X-column clustering.
 * Returns a 2D array of cell strings if tabular structure is detected, otherwise null.
 */
export function detectBorderlessTable(words, { forceTable = false } = {}) {
  const lines = groupWordsIntoLines(words);
  if (lines.length < 2) return null;

  const avgH = lines.reduce((s, l) => s + l.avgHeight, 0) / lines.length;
  // Split each line into cell-chunks separated by horizontal gaps > 1.75 * avgHeight
  const gapThreshold = Math.max(14, avgH * 1.65);

  const lineChunks = lines.map((line) => {
    const chunks = [];
    let current = null;
    for (const w of line.words) {
      if (!current) {
        current = { text: w.text, x0: w.x0, x1: w.x1 };
      } else if (w.x0 - current.x1 > gapThreshold) {
        chunks.push(current);
        current = { text: w.text, x0: w.x0, x1: w.x1 };
      } else {
        current.text += ' ' + w.text;
        current.x1 = Math.max(current.x1, w.x1);
      }
    }
    if (current) chunks.push(current);
    return chunks;
  });

  const multiColLines = lineChunks.filter((c) => c.length >= 2).length;
  if (!forceTable && multiColLines / lines.length < 0.55) {
    return null;
  }

  // Cluster chunk X-intervals into columns (handles both left-aligned and right-aligned numbers!)
  const allChunks = lineChunks.flat().sort((a, b) => a.x0 - b.x0);
  const colBands = [];

  for (const chunk of allChunks) {
    let bestBand = null;
    let bestOverlap = -Infinity;

    for (const band of colBands) {
      // Check horizontal overlap or close proximity (handles right-aligned Excel numbers in wide columns!)
      const overlap = Math.min(band.x1, chunk.x1) - Math.max(band.x0, chunk.x0);
      const dist =
        overlap >= 0 ? 0 : Math.min(Math.abs(chunk.x0 - band.x1), Math.abs(band.x0 - chunk.x1));
      if (overlap >= -avgH * 0.6 && overlap > bestOverlap) {
        bestOverlap = overlap;
        bestBand = band;
      } else if (dist < avgH * 0.5 && bestBand === null) {
        bestBand = band;
      }
    }

    if (bestBand) {
      bestBand.x0 = Math.min(bestBand.x0, chunk.x0);
      bestBand.x1 = Math.max(bestBand.x1, chunk.x1);
    } else {
      colBands.push({ x0: chunk.x0, x1: chunk.x1 });
    }
  }

  colBands.sort((a, b) => a.x0 - b.x0);
  if (colBands.length < 2) return null;

  const matrix = lineChunks.map((chunks) => {
    const row = new Array(colBands.length).fill('');
    for (const chunk of chunks) {
      const cx = (chunk.x0 + chunk.x1) / 2;
      let colIdx = colBands.findIndex((b) => cx >= b.x0 - 4 && cx <= b.x1 + 4);
      if (colIdx === -1) {
        colIdx = findNearestSegment(
          colBands.map((b) => ({ start: b.x0, end: b.x1 })),
          cx
        );
      }
      if (colIdx >= 0) {
        row[colIdx] = row[colIdx] ? `${row[colIdx]} ${chunk.text}` : chunk.text;
      }
    }
    return row;
  });

  return matrix;
}

/**
 * Format a 2D table matrix into a crisp, padded GitHub-Flavored Markdown table.
 */
export function matrixToMarkdownTable(matrix, { firstRowAsHeader = false } = {}) {
  if (!matrix || !matrix.length) return '';

  const colCount = Math.max(...matrix.map((r) => r.length));
  const normalized = matrix.map((r) => {
    const row = [];
    for (let c = 0; c < colCount; c++) {
      row.push(escapeMarkdownCell(r[c] ?? ''));
    }
    return row;
  });

  let header;
  let body;

  // Heuristic: if user opted into firstRowAsHeader OR first row is purely non-numeric labels while subsequent rows have numbers
  const looksLikeHeader =
    firstRowAsHeader ||
    (normalized.length >= 2 &&
      normalized[0].every((cell) => cell.length > 0 && !/^\d+([.,]\d+)?$/.test(cell)) &&
      normalized.slice(1).some((row) => row.some((cell) => /^\d+([.,]\d+)?$/.test(cell))));

  if (looksLikeHeader) {
    header = normalized[0];
    body = normalized.slice(1);
  } else {
    header = Array.from({ length: colCount }, (_, i) => `Col ${i + 1}`);
    body = normalized;
  }

  // Compute column widths for clean aligned Markdown readability
  const allRows = [header, ...body];
  const widths = Array.from({ length: colCount }, (_, c) =>
    Math.max(3, ...allRows.map((r) => r[c].length))
  );

  // Detect numeric columns to right-align them nicely in Markdown (`---:`)
  const alignments = Array.from({ length: colCount }, (_, c) => {
    const nonEmpty = body.map((r) => r[c]).filter(Boolean);
    if (nonEmpty.length > 0 && nonEmpty.every((v) => /^[-+]?[\d.,€$%]+$/.test(v))) {
      return 'right';
    }
    return 'left';
  });

  const formatRow = (row) =>
    `| ${row
      .map((cell, c) =>
        alignments[c] === 'right' ? cell.padStart(widths[c], ' ') : cell.padEnd(widths[c], ' ')
      )
      .join(' | ')} |`;

  const separator = `| ${widths
    .map((w, c) => (alignments[c] === 'right' ? `${'-'.repeat(Math.max(2, w - 1))}:` : '-'.repeat(w)))
    .join(' | ')} |`;

  return [formatRow(header), separator, ...body.map(formatRow)].join('\n');
}

/**
 * Convert non-tabular OCR lines into clean structured Markdown (headings, bullet lists, numbered lists, paragraphs).
 */
export function wordsToMarkdownProse(words, fallbackText = '') {
  const lines = groupWordsIntoLines(words);
  if (!lines.length) {
    return (fallbackText || '').trim();
  }

  const heights = lines.map((l) => l.avgHeight).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] || 12;

  const blocks = [];
  let prevLine = null;

  for (const line of lines) {
    const text = line.words.map((w) => w.text).join(' ').trim();
    if (!text) continue;

    // Detect bullet list
    const bulletMatch = text.match(/^[•·▪▫◦‣⁃\-–—*]\s+(.+)$/);
    // Detect ordered list
    const numMatch = text.match(/^(\d+)[.)]\s+(.+)$/);
    // Detect heading by font height (> 1.32x median height and short line)
    const isHeading = line.avgHeight >= medianH * 1.32 && text.length <= 90 && !bulletMatch && !numMatch;

    const verticalGap = prevLine ? line.y0 - prevLine.y1 : 0;
    const isNewParagraph = prevLine && verticalGap > medianH * 0.75;

    if (isHeading) {
      const level = line.avgHeight >= medianH * 1.65 ? '#' : '##';
      blocks.push({ type: 'heading', text: `${level} ${text}` });
    } else if (bulletMatch) {
      blocks.push({ type: 'list', text: `- ${bulletMatch[1]}` });
    } else if (numMatch) {
      blocks.push({ type: 'list', text: `${numMatch[1]}. ${numMatch[2]}` });
    } else if (
      !isNewParagraph &&
      blocks.length > 0 &&
      blocks[blocks.length - 1].type === 'paragraph'
    ) {
      // Join wrapped lines smoothly inside the same paragraph
      const prev = blocks[blocks.length - 1].text;
      if (prev.endsWith('-')) {
        blocks[blocks.length - 1].text = prev.slice(0, -1) + text;
      } else {
        blocks[blocks.length - 1].text = `${prev} ${text}`;
      }
    } else {
      blocks.push({ type: 'paragraph', text });
    }

    prevLine = line;
  }

  // Format with clean blank lines between different block types, tight spacing inside lists
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const curr = blocks[i];
    const prev = blocks[i - 1];
    if (prev && !(prev.type === 'list' && curr.type === 'list')) {
      out.push('');
    }
    out.push(curr.text);
  }

  return out.join('\n').trim();
}

/**
 * Master formatter: builds ALL output formats at once so switching formats in the Apple HUD is instant!
 */
export function buildExtractionResult({
  matrix = null,
  words = [],
  rawText = '',
  tableMode = 'auto',
  firstRowAsHeader = false,
  confidence = 0,
  engine = 'local-ocr',
}) {
  let finalMatrix = matrix;

  if (tableMode === 'never') {
    finalMatrix = null;
  } else if (!finalMatrix && words.length > 0) {
    finalMatrix = detectBorderlessTable(words, { forceTable: tableMode === 'always' });
  }

  const isTable = Boolean(finalMatrix && finalMatrix.length > 0 && finalMatrix[0].length >= 2);

  let markdown = '';
  let tsv = '';
  let csv = '';
  let json = '';
  let plain = '';

  if (isTable) {
    markdown = matrixToMarkdownTable(finalMatrix, { firstRowAsHeader });
    tsv = finalMatrix.map((row) => row.map((c) => String(c ?? '').trim()).join('\t')).join('\n');
    csv = finalMatrix.map((row) => row.map((c) => escapeCsvCell(c)).join(',')).join('\n');
    json = JSON.stringify(finalMatrix, null, 2);
    plain = finalMatrix
      .map((row) => row.filter((c) => String(c ?? '').trim().length > 0).join('  '))
      .join('\n');
  } else {
    markdown = wordsToMarkdownProse(words, rawText);
    plain = (rawText || markdown).trim();
    const lines = plain.split(/\r?\n/).filter(Boolean);
    tsv = lines.join('\n');
    csv = lines.map((l) => escapeCsvCell(l)).join('\n');
    json = JSON.stringify({ text: plain, lines }, null, 2);
  }

  return {
    isTable,
    rows: isTable ? finalMatrix.length : 0,
    cols: isTable ? finalMatrix[0].length : 0,
    matrix: isTable ? finalMatrix : null,
    confidence: Math.round(confidence || 0),
    engine,
    formats: {
      markdown,
      tsv,
      plain,
      csv,
      json,
    },
  };
}
