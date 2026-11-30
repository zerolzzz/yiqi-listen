// Small offline QR encoder for LAN URLs.
// 说明：电视大屏上二维码离得远，模块越少越好扫。这里按地址长度自动选最小版本
// （v2–v5 都是单块纠错、只在 SIZE-7 处有一个定位图案，代码结构通用）。
// 各版本 L 级容量：v2=34 数据码字/10 纠错，v3=55/15，v4=80/20，v5=108/26。
const VERSIONS = [
  { version: 2, dataCodewords: 34, eccCodewords: 10 },
  { version: 3, dataCodewords: 55, eccCodewords: 15 },
  { version: 4, dataCodewords: 80, eccCodewords: 20 },
  { version: 5, dataCodewords: 108, eccCodewords: 26 },
];
const FORMAT_GENERATOR = 0x537;
const FORMAT_MASK = 0x5412;

// 按 UTF-8 字节长度挑最小版本；放不下返回 null（v5 的 106 字节是上限）
function pickVersion(byteLength) {
  for (const spec of VERSIONS) {
    const capacityBits = spec.dataCodewords * 8;
    if (4 + 8 + byteLength * 8 <= capacityBits) {
      return { ...spec, size: 21 + (spec.version - 1) * 4 };
    }
  }
  return null;
}

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
let value = 1;
for (let index = 0; index < 255; index += 1) {
  EXP[index] = value;
  LOG[value] = index;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
for (let index = 255; index < EXP.length; index += 1) EXP[index] = EXP[index - 255];

function multiply(left, right) {
  if (!left || !right) return 0;
  return EXP[LOG[left] + LOG[right]];
}

function polynomialMultiply(left, right) {
  const result = new Uint8Array(left.length + right.length - 1);
  for (let i = 0; i < left.length; i += 1) {
    for (let j = 0; j < right.length; j += 1) result[i + j] ^= multiply(left[i], right[j]);
  }
  return [...result];
}

function errorCorrection(data, eccCodewords) {
  let generator = [1];
  for (let degree = 0; degree < eccCodewords; degree += 1) generator = polynomialMultiply(generator, [1, EXP[degree]]);
  const remainder = new Uint8Array(eccCodewords);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[eccCodewords - 1] = 0;
    for (let index = 0; index < eccCodewords; index += 1) remainder[index] ^= multiply(generator[index + 1], factor);
  }
  return [...remainder];
}

function appendBits(bits, valueToAppend, length) {
  for (let shift = length - 1; shift >= 0; shift -= 1) bits.push((valueToAppend >>> shift) & 1);
}

function dataCodewords(text, spec) {
  const bytes = [...new TextEncoder().encode(String(text))];
  if (!spec) throw new Error("二维码连接地址过长");
  const bits = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, 8);
  for (const byte of bytes) appendBits(bits, byte, 8);
  const capacity = spec.dataCodewords * 8;
  for (let index = 0; index < Math.min(4, capacity - bits.length); index += 1) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const result = [];
  for (let index = 0; index < bits.length; index += 8) {
    let byte = 0;
    for (let offset = 0; offset < 8; offset += 1) byte = (byte << 1) | bits[index + offset];
    result.push(byte);
  }
  for (let pad = 0; result.length < spec.dataCodewords; pad += 1) result.push(pad % 2 ? 0x11 : 0xec);
  return result;
}

function formatBits(mask) {
  const data = (0b01 << 3) | mask; // Error correction level L.
  let remainder = data << 10;
  const bitLength = (number) => number ? 32 - Math.clz32(number) : 0;
  while (bitLength(remainder) >= bitLength(FORMAT_GENERATOR)) {
    remainder ^= FORMAT_GENERATOR << (bitLength(remainder) - bitLength(FORMAT_GENERATOR));
  }
  return ((data << 10) | remainder) ^ FORMAT_MASK;
}

function maskBit(mask, row, column) {
  switch (mask) {
    case 0: return (row + column) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return column % 3 === 0;
    case 3: return (row + column) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0;
    case 5: return (row * column) % 2 + (row * column) % 3 === 0;
    case 6: return ((row * column) % 2 + (row * column) % 3) % 2 === 0;
    default: return ((row * column) % 3 + (row + column) % 2) % 2 === 0;
  }
}

function createBaseMatrix(mask, SIZE) {
  const matrix = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  const set = (row, column, dark) => {
    if (row >= 0 && row < SIZE && column >= 0 && column < SIZE) matrix[row][column] = Boolean(dark);
  };
  const finder = (top, left) => {
    for (let row = -1; row <= 7; row += 1) {
      for (let column = -1; column <= 7; column += 1) {
        const inside = row >= 0 && row <= 6 && column >= 0 && column <= 6;
        const dark = inside && (row === 0 || row === 6 || column === 0 || column === 6
          || (row >= 2 && row <= 4 && column >= 2 && column <= 4));
        set(top + row, left + column, dark);
      }
    }
  };
  finder(0, 0);
  finder(0, SIZE - 7);
  finder(SIZE - 7, 0);
  for (let index = 8; index < SIZE - 8; index += 1) {
    if (matrix[6][index] == null) set(6, index, index % 2 === 0);
    if (matrix[index][6] == null) set(index, 6, index % 2 === 0);
  }
  // v2–v5 的唯一校正图案固定在 (SIZE-7, SIZE-7)
  const align = SIZE - 7;
  for (let row = -2; row <= 2; row += 1) {
    for (let column = -2; column <= 2; column += 1) {
      set(align + row, align + column, Math.max(Math.abs(row), Math.abs(column)) !== 1);
    }
  }
  const format = formatBits(mask);
  for (let index = 0; index < 15; index += 1) {
    const dark = ((format >>> index) & 1) !== 0;
    if (index < 6) set(index, 8, dark);
    else if (index < 8) set(index + 1, 8, dark);
    else set(SIZE - 15 + index, 8, dark);
    if (index < 8) set(8, SIZE - index - 1, dark);
    else if (index < 9) set(8, 15 - index, dark);
    else set(8, 14 - index, dark);
  }
  set(SIZE - 8, 8, true);
  return matrix;
}

function placeData(codewords, mask, SIZE) {
  const matrix = createBaseMatrix(mask, SIZE);
  const bits = [];
  for (const byte of codewords) appendBits(bits, byte, 8);
  let bitIndex = 0;
  let upwards = true;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < SIZE; step += 1) {
      const row = upwards ? SIZE - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const column = right - offset;
        if (matrix[row][column] != null) continue;
        const raw = bits[bitIndex] || 0;
        matrix[row][column] = Boolean(raw ^ (maskBit(mask, row, column) ? 1 : 0));
        bitIndex += 1;
      }
    }
    upwards = !upwards;
  }
  return matrix;
}

function penalty(matrix) {
  let score = 0;
  const SIZE = matrix.length;
  const linePenalty = (line) => {
    let value = 0;
    let run = 1;
    for (let index = 1; index < line.length; index += 1) {
      if (line[index] === line[index - 1]) run += 1;
      else { if (run >= 5) value += 3 + run - 5; run = 1; }
    }
    if (run >= 5) value += 3 + run - 5;
    const signature = line.map((item) => item ? "1" : "0").join("");
    for (let index = 0; index <= signature.length - 11; index += 1) {
      const part = signature.slice(index, index + 11);
      if (part === "10111010000" || part === "00001011101") value += 40;
    }
    return value;
  };
  for (let row = 0; row < SIZE; row += 1) score += linePenalty(matrix[row]);
  for (let column = 0; column < SIZE; column += 1) score += linePenalty(matrix.map((row) => row[column]));
  for (let row = 0; row < SIZE - 1; row += 1) {
    for (let column = 0; column < SIZE - 1; column += 1) {
      const dark = matrix[row][column];
      if (matrix[row][column + 1] === dark && matrix[row + 1][column] === dark && matrix[row + 1][column + 1] === dark) score += 3;
    }
  }
  const darkCount = matrix.flat().filter(Boolean).length;
  score += Math.floor(Math.abs(darkCount * 20 - SIZE * SIZE * 10) / (SIZE * SIZE)) * 10;
  return score;
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(String(text))];
  const spec = pickVersion(bytes.length);
  const data = dataCodewords(text, spec);
  const codewords = [...data, ...errorCorrection(data, spec.eccCodewords)];
  let best = null;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const matrix = placeData(codewords, mask, spec.size);
    const score = penalty(matrix);
    if (score < bestPenalty) { best = matrix; bestPenalty = score; }
  }
  return best;
}

export function qrVersion(text) {
  return pickVersion([...new TextEncoder().encode(String(text))].length);
}

export function qrSvg(text) {
  const matrix = qrMatrix(text);
  const SIZE = matrix.length;
  const quiet = 4;
  const extent = SIZE + quiet * 2;
  const cells = [];
  for (let row = 0; row < SIZE; row += 1) {
    for (let column = 0; column < SIZE; column += 1) {
      if (matrix[row][column]) cells.push(`M${column + quiet} ${row + quiet}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${extent} ${extent}" shape-rendering="crispEdges" role="img" aria-label="局域网连接二维码"><rect width="100%" height="100%" rx="3" fill="#fff"/><path d="${cells.join("")}" fill="#24233f"/></svg>`;
}
