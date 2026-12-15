/**
 * Packs assets/icon-{16,32,48,256}.png into a standard multi-resolution Windows .ico file
 * using PNG payloads inside ICONDIR / ICONDIRENTRY headers.
 */

import fs from 'node:fs';
import path from 'node:path';

const SIZES = [16, 32, 48, 256];
const images = SIZES.map((size) => {
  const buf = fs.readFileSync(path.resolve(`assets/icon-${size}.png`));
  return { size, buf };
});

const headerSize = 6;
const entrySize = 16;
let offset = headerSize + entrySize * images.length;

const dirBuf = Buffer.alloc(headerSize + entrySize * images.length);
dirBuf.writeUInt16LE(0, 0); // reserved
dirBuf.writeUInt16LE(1, 2); // type = 1 (ICO)
dirBuf.writeUInt16LE(images.length, 4);

for (let i = 0; i < images.length; i++) {
  const { size, buf } = images[i];
  const off = headerSize + i * entrySize;
  const dim = size >= 256 ? 0 : size; // 0 means 256 in ICO spec
  dirBuf.writeUInt8(dim, off + 0); // width
  dirBuf.writeUInt8(dim, off + 1); // height
  dirBuf.writeUInt8(0, off + 2); // color palette
  dirBuf.writeUInt8(0, off + 3); // reserved
  dirBuf.writeUInt16LE(1, off + 4); // color planes
  dirBuf.writeUInt16LE(32, off + 6); // bits per pixel
  dirBuf.writeUInt32LE(buf.length, off + 8); // size in bytes
  dirBuf.writeUInt32LE(offset, off + 12); // image offset
  offset += buf.length;
}

const out = Buffer.concat([dirBuf, ...images.map((im) => im.buf)]);
fs.writeFileSync(path.resolve('assets/icon.ico'), out);
console.log(`Generated assets/icon.ico (${out.length} bytes, ${images.length} sizes)`);
