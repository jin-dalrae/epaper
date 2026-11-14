// Build the e-ink cover image from the author's photo.
// Usage: node tools/makecover.js
//   reads assets/cover-src.jpg (via ffmpeg to raw RGB)
//   writes out/cover.img (800x480 1bpp MSB-first, black=1, 48000 bytes)
//   writes out/cover-preview.png (RGB preview with title-band mockup)
"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "assets", "cover-src.jpg");
const RAW = path.join(ROOT, "assets", "cover.rgb");
const OUT_DIR = path.join(ROOT, "out");
const OUT_PNG = path.join(OUT_DIR, "cover-preview.png");

const SW = 629, SH = 839;               // source dims (sips/ffmpeg)
const CROP = { x: 63, y: 0, w: 503, h: 839 }; // full-height portrait -> 3:5
const DW = 480, DH = 800;               // badge screen, portrait
const CONTRAST = 1.12, LIFT = 8;        // pop for e-ink
const BAND_TOP = 660;                   // title band starts here (preview only)

function crc32(buf) {
  let t = crc32.t;
  if (!t) {
    t = crc32.t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function writePNG(w, h, rgb, file) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.subarray(y * w * 3, (y + 1) * w * 3))
      .copy(raw, y * (w * 3 + 1) + 1);
  }
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", (() => { const b = Buffer.alloc(13); b.writeUInt32BE(w); b.writeUInt32BE(h, 4); b[8] = 8; b[9] = 2; return b; })()),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  fs.writeFileSync(file, png);
}

function main() {
  execFileSync("ffmpeg", ["-v", "error", "-i", SRC, "-f", "rawvideo", "-pix_fmt", "rgb24", RAW, "-y"]);
  const src = fs.readFileSync(RAW);
  if (src.length !== SW * SH * 3) throw new Error(`unexpected raw size ${src.length}`);

  // grayscale crop
  const cw = CROP.w, ch = CROP.h;
  const gray = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const i = ((CROP.y + y) * SW + (CROP.x + x)) * 3;
      gray[y * cw + x] = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
    }

  // bilinear resize to 800x480
  const lum = new Float32Array(DW * DH);
  for (let y = 0; y < DH; y++) {
    const sy = (y + 0.5) * ch / DH - 0.5;
    const y0 = Math.max(0, Math.min(ch - 2, Math.floor(sy))), fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < DW; x++) {
      const sx = (x + 0.5) * cw / DW - 0.5;
      const x0 = Math.max(0, Math.min(cw - 2, Math.floor(sx))), fx = Math.max(0, Math.min(1, sx - x0));
      const a = gray[y0 * cw + x0], b = gray[y0 * cw + x0 + 1];
      const c = gray[(y0 + 1) * cw + x0], d = gray[(y0 + 1) * cw + x0 + 1];
      let v = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
      lum[y * DW + x] = Math.max(0, Math.min(255, (v - 128) * CONTRAST + 128 + LIFT));
    }
  }

  // Atkinson dither
  const out = new Uint8Array(DW * DH);
  const buf = Float32Array.from(lum);
  const diffuse = (x, y, e) => {
    if (x < 0 || x >= DW || y < 0 || y >= DH) return;
    buf[y * DW + x] += e;
  };
  for (let y = 0; y < DH; y++)
    for (let x = 0; x < DW; x++) {
      const i = y * DW + x;
      const old = buf[i], nw = old < 128 ? 0 : 255;
      out[i] = nw === 0 ? 1 : 0; // black ink = 1
      const e = (old - nw) / 8;
      diffuse(x + 1, y, e); diffuse(x + 2, y, e);
      diffuse(x - 1, y + 1, e); diffuse(x, y + 1, e); diffuse(x + 1, y + 1, e);
      diffuse(x, y + 2, e);
    }

  // Transpose portrait bits -> 10 landscape strips (800x48, MSB-first).
  // Physical (X,Y) shows logical (lx,ly) with X=799-ly, Y=lx, so
  // strip s row r col X reads logical (lx=Y, ly=799-X).
  // Strips render through the fast unrotated path at ~5KB RAM each.
  function transpose(src, w, h) { // portrait w*h -> landscape h*w
    const dst = new Uint8Array(w * h);
    for (let ly = 0; ly < h; ly++)
      for (let lx = 0; lx < w; lx++)
        dst[lx * h + (h - 1 - ly)] = src[ly * w + lx];
    return dst;
  }
  const land = transpose(out, DW, DH); // 800x480, row-major
  // verify mapping directly: physical(X,Y) must equal logical(lx=Y, ly=799-X)
  for (let Y = 0; Y < 480; Y++)
    for (let X = 0; X < 800; X++)
      if (land[Y * 800 + X] !== out[(799 - X) * DW + Y])
        throw new Error("transpose mismatch at " + X + "," + Y);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (let s = 0; s < 10; s++) {
    const strip = Buffer.alloc(4800);
    for (let r = 0; r < 48; r++)
      for (let xb = 0; xb < 100; xb++) {
        let byte = 0;
        for (let b = 0; b < 8; b++)
          byte |= land[(s * 48 + r) * 800 + xb * 8 + b] << (7 - b);
        strip[r * 100 + xb] = byte;
      }
    fs.writeFileSync(path.join(OUT_DIR, "cover" + s), strip);
  }

  // preview PNG: dither + mock title band
  const rgb = new Uint8Array(DW * DH * 3);
  for (let i = 0; i < DW * DH; i++) {
    const v = out[i] ? 0 : 255;
    rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = v;
  }
  for (let y = BAND_TOP; y < DH; y++)
    for (let x = 0; x < DW; x++) {
      const i = (y * DW + x) * 3;
      rgb[i] = rgb[i + 1] = rgb[i + 2] = 255;
    }
  for (let x = 0; x < DW; x++) { // red rule
    const i = (BAND_TOP * DW + x) * 3;
    rgb[i] = 200; rgb[i + 1] = 0; rgb[i + 2] = 0;
  }
  writePNG(DW, DH, rgb, OUT_PNG);
  console.log(`cover0..9: 10x4800 bytes -> ${OUT_DIR} (transpose verified)`);
  console.log(`preview -> ${OUT_PNG}`);
}
if (require.main === module) main();
