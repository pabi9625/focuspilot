// Renders the FocusPilot logo mark (docs/ui designs) to public/icon/{16,32,48,128}.png.
// Dependency-free: 4×4 supersampled rasterizer + PNG encoder. Run: node scripts/gen-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const PRIMARY = [0x2f, 0x5b, 0xea];
const WHITE = [0xff, 0xff, 0xff];
// Logo path in a 28×28 viewBox: rounded rect rx=8, polyline stroke-width 2.
const POINTS = [[8, 18], [13, 9], [16, 15], [18, 12], [21, 18]];

function inRoundedRect(x, y) {
  const r = 8;
  const cx = Math.min(Math.max(x, r), 28 - r);
  const cy = Math.min(Math.max(y, r), 28 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= 0 && y >= 0 && x <= 28 && y <= 28;
}

function distToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function onStroke(x, y, half) {
  for (let i = 0; i < POINTS.length - 1; i++) {
    if (distToSegment(x, y, POINTS[i], POINTS[i + 1]) <= half) return true;
  }
  return false;
}

function render(size) {
  const ss = 4;
  // Thicken the stroke slightly at tiny sizes so it stays visible.
  const half = size <= 16 ? 1.5 : size <= 32 ? 1.25 : 1;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let cover = 0, white = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = ((px + (sx + 0.5) / ss) / size) * 28;
          const y = ((py + (sy + 0.5) / ss) / size) * 28;
          if (inRoundedRect(x, y)) {
            cover++;
            if (onStroke(x, y, half)) white++;
          }
        }
      }
      const n = ss * ss;
      const a = cover / n;
      const w = cover ? white / cover : 0;
      const o = (py * size + px) * 4;
      for (let c = 0; c < 3; c++) rgba[o + c] = Math.round(PRIMARY[c] * (1 - w) + WHITE[c] * w);
      rgba[o + 3] = Math.round(a * 255);
    }
  }
  return png(size, rgba);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync('public/icon', { recursive: true });
for (const size of [16, 32, 48, 128]) writeFileSync(`public/icon/${size}.png`, render(size));
console.log('Wrote public/icon/{16,32,48,128}.png');
