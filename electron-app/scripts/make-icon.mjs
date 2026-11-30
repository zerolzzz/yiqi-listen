/**
 * 一起听 图标生成（零 npm 依赖，只用 Node 内置模块）
 *
 * 输入：../lan/public/cinema-assets/logo.svg
 *   120×120 viewBox；一个白色圆点 + 三道白色右凸弧（stroke-width=7, round linecap）。
 * 输出：
 *   build/icon.png —— 256×256 RGBA PNG
 *   build/icon.ico —— 真实有效的 ICO，含 16/24/32/48/64/128/256 七个
 *                     PNG-in-ICO 条目（ICONDIR + ICONDIRENTRY 头按规范写入，
 *                     256 项 width/height 写 0）。
 *
 * 做法：读 SVG → 正则取 path/circle/stroke-width → 按 SVG F.6.5 弧参数换算成
 * 圆心与起止角 → 3×3 超采样光栅化到 256×256 → 手写 PNG（zlib.deflateSync +
 * 自算 CRC32）→ 降采样出小尺寸 → 拼 ICO。不依赖 sharp / canvas / Pillow。
 */

"use strict";

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SVG_CANDIDATES = [
  path.join(ROOT, "..", "lan", "public", "cinema-assets", "logo.svg"),
  path.join(ROOT, "..", "design", "cinema-ui-v5", "assets", "mark-on-dark.svg"),
];
const OUT_DIR = path.join(ROOT, "build");
const SIZE = 256;
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const SS = 3; // 每像素 3×3 超采样
const VIEWBOX = 120;
const CONTENT = 200; // 图形占 200×200，四周留 28px
const SCALE = CONTENT / VIEWBOX;
const OFFSET = (SIZE - CONTENT) / 2;
const TAU = Math.PI * 2;

/* ---------------- 1. 读并解析 SVG ---------------- */

function parseSvg() {
  let text = "";
  let used = "";
  for (const file of SVG_CANDIDATES) {
    try {
      text = fs.readFileSync(file, "utf8");
      used = file;
      break;
    } catch {}
  }
  if (!text) throw new Error(`未找到 logo.svg：${SVG_CANDIDATES.join(" , ")}`);

  const strokeMatch = text.match(/stroke-width\s*=\s*"([\d.]+)"/);
  const strokeWidth = strokeMatch ? Number(strokeMatch[1]) : 7;

  const circles = [];
  const circleRe = /<circle\b([^>]*)\/>/g;
  for (const match of text.matchAll(circleRe)) {
    const attrs = match[1];
    const num = (name) => {
      const hit = attrs.match(new RegExp(`${name}\\s*=\\s*"([-\\d.]+)"`));
      return hit ? Number(hit[1]) : 0;
    };
    circles.push({ cx: num("cx"), cy: num("cy"), r: num("r") });
  }

  // 本 SVG 的弧都是 "M x y a rx ry 0 largeArc sweep dx dy"
  const arcs = [];
  const pathRe = /<path\b[^>]*\bd\s*=\s*"([^"]+)"[^>]*\/?>/g;
  for (const match of text.matchAll(pathRe)) {
    const d = match[1].trim();
    const hit = d.match(
      /^M\s*([-\d.]+)[ ,]+([-\d.]+)\s*a\s*([-\d.]+)[ ,]+([-\d.]+)[ ,]+([-\d.]+)[ ,]+([01])[ ,]+([01])[ ,]+([-\d.]+)[ ,]+([-\d.]+)\s*$/i
    );
    if (!hit) continue;
    arcs.push({
      x1: Number(hit[1]),
      y1: Number(hit[2]),
      rx: Number(hit[3]),
      ry: Number(hit[4]),
      phi: (Number(hit[5]) * Math.PI) / 180,
      largeArc: Number(hit[6]) === 1,
      sweep: Number(hit[7]) === 1,
      x2: Number(hit[1]) + Number(hit[8]),
      y2: Number(hit[2]) + Number(hit[9]),
    });
  }

  // mark-on-dark.svg 带 translate(-11,0)，这里归一化掉，保持与 logo.svg 一致
  const translate = text.match(/transform\s*=\s*"translate\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)"/);
  const dx = translate ? Number(translate[1]) : 0;
  const dy = translate ? Number(translate[2]) : 0;
  if (dx || dy) {
    for (const c of circles) {
      c.cx += dx;
      c.cy += dy;
    }
    for (const a of arcs) {
      a.x1 += dx;
      a.x2 += dx;
      a.y1 += dy;
      a.y2 += dy;
    }
  }

  if (!circles.length && !arcs.length) throw new Error(`SVG 中没有可识别的图形：${used}`);
  return { used, strokeWidth, circles, arcs };
}

/** SVG F.6.5：端点 + 椭圆弧参数 → 圆心、起止角、角增量（屏幕坐标 y 向下）。 */
function arcGeometry(a) {
  const cosPhi = Math.cos(a.phi);
  const sinPhi = Math.sin(a.phi);
  let rx = Math.abs(a.rx);
  let ry = Math.abs(a.ry);
  if (rx === 0 || ry === 0) return null;

  const dx2 = (a.x1 - a.x2) / 2;
  const dy2 = (a.y1 - a.y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
    lambda = 1;
  }
  const coefBase = Math.sqrt(Math.max(0, (1 - lambda) / Math.max(lambda, 1e-12)));
  const sign = a.largeArc === a.sweep ? -1 : 1;
  const coef = sign * coefBase;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (a.x1 + a.x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (a.y1 + a.y2) / 2;

  const angle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
    return Math.acos(Math.min(1, Math.max(-1, dot / len))) * (ux * vy - uy * vx < 0 ? -1 : 1);
  };
  const theta1 = Math.atan2((y1p - cyp) / ry, (x1p - cxp) / rx);
  const theta2 = Math.atan2((-y1p - cyp) / ry, (-x1p - cxp) / rx);
  let delta = theta2 - theta1;
  if (a.sweep && delta < 0) delta += TAU;
  if (!a.sweep && delta > 0) delta -= TAU;

  return {
    cx,
    cy,
    rx,
    ry,
    cosPhi,
    sinPhi,
    theta1,
    delta,
    angle,
    x1: a.x1,
    y1: a.y1,
    x2: a.x2,
    y2: a.y2,
  };
}

/* ---------------- 2. 光栅化 ---------------- */

function normalizeAngle(t, start) {
  let v = t - start;
  while (v < 0) v += TAU;
  while (v >= TAU) v -= TAU;
  return v;
}

/** 判断某个 SVG 坐标点是否落在白色图形内。 */
function shapeAlpha(sx, sy, geom, halfStroke) {
  let hit = false;

  for (const c of geom.circles) {
    if (Math.hypot(sx - c.cx, sy - c.cy) <= c.r) return 1;
  }

  for (const g of geom.arcs) {
    // 旋转到椭圆局部坐标
    const dx = sx - g.cx;
    const dy = sy - g.cy;
    const lx = g.cosPhi * dx + g.sinPhi * dy;
    const ly = -g.sinPhi * dx + g.cosPhi * dy;
    const r = Math.hypot(lx / g.rx, ly / g.ry);
    const theta = Math.atan2(ly / g.ry, lx / g.rx);
    const band = Math.abs(r - 1) * Math.min(g.rx, g.ry);
    if (band <= halfStroke && normalizeAngle(theta, g.theta1) <= g.delta + 1e-6) {
      hit = true;
      break;
    }
    // round linecap：两个端点各补一个半笔画圆（直接用 SVG 原始端点坐标）
    if (Math.hypot(sx - g.x1, sy - g.y1) <= halfStroke ||
        Math.hypot(sx - g.x2, sy - g.y2) <= halfStroke) {
      hit = true;
      break;
    }
  }
  return hit ? 1 : 0;
}

/** 深色圆角底：径向渐变 + 圆角，边缘留给超采样做抗锯齿。 */
function backgroundColor(x, y) {
  const radius = 54;
  // 圆角判定（像素中心到最近圆角圆心的距离）
  const cx = Math.min(Math.max(x, radius), SIZE - radius);
  const cy = Math.min(Math.max(y, radius), SIZE - radius);
  const inside = Math.hypot(x - cx, y - cy) <= radius;
  if (!inside) return [0, 0, 0, 0];

  // 以 (0.40, 0.46) 为中心的柔和高光
  const nx = (x - SIZE * 0.4) / SIZE;
  const ny = (y - SIZE * 0.46) / SIZE;
  const d = Math.min(1, Math.hypot(nx, ny) / 0.78);
  const t = d * d * (3 - 2 * d);
  const r = Math.round(31 - 19 * t);
  const g = Math.round(39 - 25 * t);
  const b = Math.round(58 - 40 * t);
  return [r, g, b, 255];
}

function render256(geom) {
  const halfStroke = geom.strokeWidth / 2;
  const rgba = Buffer.alloc(SIZE * SIZE * 4, 0);
  const samples = SS * SS;
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      let white = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          const bg = backgroundColor(px, py);
          ar += bg[0] * bg[3];
          ag += bg[1] * bg[3];
          ab += bg[2] * bg[3];
          aa += bg[3];
          const svgX = (px - OFFSET) / SCALE;
          const svgY = (py - OFFSET) / SCALE;
          white += shapeAlpha(svgX, svgY, geom, halfStroke) * bg[3];
        }
      }
      const alpha = aa / (samples * 255);
      const idx = (y * SIZE + x) * 4;
      if (alpha <= 0) continue;
      const baseR = ar / aa;
      const baseG = ag / aa;
      const baseB = ab / aa;
      const cover = white / aa; // 白色图形覆盖率 0..1
      rgba[idx] = Math.round(baseR + (255 - baseR) * cover);
      rgba[idx + 1] = Math.round(baseG + (255 - baseG) * cover);
      rgba[idx + 2] = Math.round(baseB + (255 - baseB) * cover);
      rgba[idx + 3] = Math.round(alpha * 255);
    }
  }
  return rgba;
}

/* ---------------- 3. 手写 PNG ---------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter: none
    rgba.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 从 256×256 RGBA 做 box-filter 降采样（含 alpha 预乘，避免黑边）。 */
function downscale(src, srcSize, dstSize) {
  const dst = Buffer.alloc(dstSize * dstSize * 4);
  const ratio = srcSize / dstSize;
  for (let y = 0; y < dstSize; y += 1) {
    for (let x = 0; x < dstSize; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      const y0 = Math.floor(y * ratio);
      const y1 = Math.min(srcSize, Math.ceil((y + 1) * ratio));
      const x0 = Math.floor(x * ratio);
      const x1 = Math.min(srcSize, Math.ceil((x + 1) * ratio));
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const i = (sy * srcSize + sx) * 4;
          const alpha = src[i + 3] / 255;
          r += src[i] * alpha;
          g += src[i + 1] * alpha;
          b += src[i + 2] * alpha;
          a += src[i + 3];
          count += 1;
        }
      }
      const idx = (y * dstSize + x) * 4;
      const alphaSum = a / 255 || 1;
      dst[idx] = Math.round(r / alphaSum);
      dst[idx + 1] = Math.round(g / alphaSum);
      dst[idx + 2] = Math.round(b / alphaSum);
      dst[idx + 3] = Math.round(a / count);
    }
  }
  return dst;
}

/* ---------------- 4. 拼 ICO ---------------- */

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // idReserved
  header.writeUInt16LE(1, 2); // idType = icon
  header.writeUInt16LE(images.length, 4); // idCount

  const dir = Buffer.alloc(16 * images.length);
  const payloads = [];
  let offset = header.length + dir.length;
  images.forEach((image, index) => {
    const at = index * 16;
    dir[at] = image.size >= 256 ? 0 : image.size; // bWidth，0 表示 256
    dir[at + 1] = image.size >= 256 ? 0 : image.size; // bHeight
    dir[at + 2] = 0; // bColorCount
    dir[at + 3] = 0; // bReserved
    dir.writeUInt16LE(1, at + 4); // wPlanes
    dir.writeUInt16LE(32, at + 6); // wBitCount
    dir.writeUInt32LE(image.png.length, at + 8); // dwBytesInRes
    dir.writeUInt32LE(offset, at + 12); // dwImageOffset
    offset += image.png.length;
    payloads.push(image.png);
  });
  return Buffer.concat([header, dir, ...payloads]);
}

/* ---------------- 5. 主流程 ---------------- */

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const svg = parseSvg();
  const geom = {
    circles: svg.circles,
    arcs: svg.arcs.map(arcGeometry).filter(Boolean),
    strokeWidth: svg.strokeWidth,
  };
  console.log(`[icon] SVG      : ${svg.used}`);
  console.log(`[icon] circles  : ${geom.circles.length}, arcs: ${geom.arcs.length}, stroke: ${geom.strokeWidth}`);
  geom.arcs.forEach((a, i) => {
    console.log(
      `[icon] arc[${i}] center=(${a.cx.toFixed(2)}, ${a.cy.toFixed(2)}) r=${a.rx.toFixed(2)} theta1=${((a.theta1 * 180) / Math.PI).toFixed(1)}° delta=${((a.delta * 180) / Math.PI).toFixed(1)}°`
    );
  });

  const rgba256 = render256(geom);
  const png256 = encodePng(SIZE, rgba256);
  fs.writeFileSync(path.join(OUT_DIR, "icon.png"), png256);
  console.log(`[icon] icon.png : ${png256.length} bytes (${SIZE}×${SIZE})`);

  const images = ICO_SIZES.map((size) => {
    const rgba = size === SIZE ? rgba256 : downscale(rgba256, SIZE, size);
    return { size, png: encodePng(size, rgba) };
  });
  const ico = buildIco(images);
  fs.writeFileSync(path.join(OUT_DIR, "icon.ico"), ico);
  console.log(`[icon] icon.ico : ${ico.length} bytes, entries=${images.length} [${ICO_SIZES.join(",")}]`);
  console.log(
    `[icon] ICO head : reserved=${ico.readUInt16LE(0)} type=${ico.readUInt16LE(2)} count=${ico.readUInt16LE(4)}`
  );
  const last = 16 * (images.length - 1);
  console.log(
    `[icon] 256 entry: w=${ico[6 + last]} h=${ico[7 + last]} planes=${ico.readUInt16LE(6 + last + 4)} bpp=${ico.readUInt16LE(6 + last + 6)} bytes=${ico.readUInt32LE(6 + last + 8)} offset=${ico.readUInt32LE(6 + last + 12)}`
  );
}

main();
