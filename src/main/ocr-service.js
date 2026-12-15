import path from 'node:path';
import { PNG } from 'pngjs';
import { createWorker, PSM } from 'tesseract.js';
import {
  detectSpreadsheetGrid,
  preprocessForOCR,
  cropRgbaRegion,
} from '../shared/image-preprocess.js';
import {
  mapWordsToGrid,
  buildExtractionResult,
  cleanWordText,
} from '../shared/markdown-engine.js';

let cachedWorker = null;
let cachedLang = null;
let workerInitPromise = null;

function resolveTessdataDir() {
  // Works both in packaged Electron (app.asar.unpacked) and standalone Node test scripts
  if (process.resourcesPath && !process.defaultApp && !process.argv[1]?.endsWith('.mjs')) {
    return path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'tessdata');
  }
  return path.resolve('assets', 'tessdata');
}

function rgbaToPngBuffer(rgba, width, height) {
  const out = new PNG({ width, height });
  out.data = Buffer.from(rgba);
  return PNG.sync.write(out);
}

function extractWordsFromTesseractData(data) {
  if (Array.isArray(data?.words) && data.words.length > 0) {
    return data.words;
  }
  const words = [];
  for (const block of data?.blocks || []) {
    for (const para of block?.paragraphs || []) {
      for (const line of para?.lines || []) {
        for (const word of line?.words || []) {
          if (word?.text && word?.bbox) {
            words.push(word);
          }
        }
      }
    }
  }
  return words;
}

async function getWorker(lang, tessdataDir = resolveTessdataDir()) {
  if (cachedWorker && cachedLang === lang) {
    return cachedWorker;
  }
  if (workerInitPromise) {
    await workerInitPromise;
    if (cachedWorker && cachedLang === lang) return cachedWorker;
  }

  workerInitPromise = (async () => {
    if (cachedWorker) {
      try {
        await cachedWorker.terminate();
      } catch {
        // ignore termination error
      }
      cachedWorker = null;
      cachedLang = null;
    }

    const worker = await createWorker(lang, 1, {
      langPath: tessdataDir,
      cacheMethod: 'none',
    });
    cachedWorker = worker;
    cachedLang = lang;
    return worker;
  })();

  try {
    return await workerInitPromise;
  } finally {
    workerInitPromise = null;
  }
}

export async function prewarmWorker(lang = 'spa+eng', tessdataDir) {
  try {
    await getWorker(lang, tessdataDir);
  } catch {
    // non-fatal prewarm failure
  }
}

export async function terminateWorker() {
  if (cachedWorker) {
    try {
      await cachedWorker.terminate();
    } catch {
      // ignore
    }
    cachedWorker = null;
    cachedLang = null;
  }
}

export async function runOcrOnPngBuffer(pngBuffer, settings = {}, tessdataDir) {
  const png = PNG.sync.read(pngBuffer);
  const { data: rgba, width, height } = png;

  const lang = settings.ocrLanguage || 'spa+eng';
  const tableMode = settings.tableMode || 'auto';
  const firstRowAsHeader = Boolean(settings.firstRowAsHeader);

  const grid = tableMode === 'never' ? null : detectSpreadsheetGrid(rgba, width, height);

  const scale = !grid && height < 90 && width < 700 ? 4 : width < 900 ? 3 : 2;
  const pad = 20;
  const pre = preprocessForOCR(rgba, width, height, { scale, grid, pad });
  const prePng = rgbaToPngBuffer(pre.rgba, pre.width, pre.height);

  const worker = await getWorker(lang, tessdataDir);
  await worker.setParameters({
    tessedit_pageseg_mode: grid ? PSM.SPARSE_TEXT : PSM.AUTO,
    preserve_interword_spaces: '1',
  });

  const rec = await worker.recognize(prePng, {}, { blocks: true, text: true });
  const words = extractWordsFromTesseractData(rec.data);

  let matrix = null;
  if (grid) {
    matrix = mapWordsToGrid(words, grid, { scale, pad });

    const cellsToRescue = [];
    for (let r = 0; r < grid.cells.length; r++) {
      for (let c = 0; c < grid.cells[r].length; c++) {
        if (grid.cells[r][c].hasInk && !matrix[r][c]) {
          cellsToRescue.push(grid.cells[r][c]);
        }
      }
    }

    if (cellsToRescue.length > 0 && cellsToRescue.length <= 40) {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
      });
      for (const cell of cellsToRescue) {
        const sub = cropRgbaRegion(rgba, width, height, cell.x0, cell.y0, cell.x1, cell.y1, 2);
        const subPre = preprocessForOCR(sub.rgba, sub.width, sub.height, {
          scale: 4,
          grid: null,
          pad: 24,
        });
        const subPng = rgbaToPngBuffer(subPre.rgba, subPre.width, subPre.height);
        const subRec = await worker.recognize(subPng, {}, { text: true });
        const rescued = cleanWordText((subRec.data?.text || '').replace(/\s+/g, ' '));
        if (rescued) {
          matrix[cell.row][cell.col] = rescued;
        }
      }
    }
  }

  const result = buildExtractionResult({
    matrix,
    words,
    rawText: rec.data?.text || '',
    tableMode,
    firstRowAsHeader,
    confidence: rec.data?.confidence || 0,
    engine: 'local-ocr',
  });

  return {
    ...result,
    dimensions: { width, height },
    gridDetected: Boolean(grid),
  };
}
