import fs from 'node:fs';
import path from 'node:path';
import { runOcrOnPngBuffer, terminateWorker } from '../src/main/ocr-service.js';

const pngBuffer = fs.readFileSync(path.resolve('assets/sample-excel.png'));
const tessdataDir = path.resolve('assets/tessdata');

const res = await runOcrOnPngBuffer(
  pngBuffer,
  {
    ocrLanguage: 'spa+eng',
    tableMode: 'auto',
    firstRowAsHeader: false,
  },
  tessdataDir
);

console.log(`Grid detected: ${res.gridDetected}, Size: ${res.rows}x${res.cols}, Confidence: ${res.confidence}%`);
console.log('\n=== MARKDOWN ===\n' + res.formats.markdown);
console.log('\n=== TSV ===\n' + res.formats.tsv);

await terminateWorker();

if (!res.formats.markdown.includes('846791386') || !res.formats.markdown.includes('SOBRANTE')) {
  console.error('OCR verification failed!');
  process.exit(1);
}
