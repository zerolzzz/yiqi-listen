import assert from "node:assert/strict";
import { test } from "node:test";
import { qrMatrix, qrSvg } from "../qr-code.mjs";

test("局域网地址生成离线二维码矩阵和 SVG", () => {
  const address = "http://192.168.1.100:3000/";
  const matrix = qrMatrix(address);
  const size = matrix.length;
  // 版本号随地址长度变化：边长必须是 4×版本+17（21、25、29…177），不再写死某一版
  assert.ok(size >= 21 && size <= 177, `矩阵边长 ${size} 超出范围`);
  assert.equal((size - 17) % 4, 0, `矩阵边长 ${size} 不是合法版本`);
  assert.ok(matrix.every((row) => row.length === size && row.every((cell) => typeof cell === "boolean")));
  assert.equal(matrix[0][0], true);
  assert.equal(matrix[6][6], true);
  assert.equal(matrix[0][size - 1], true);
  assert.equal(matrix[size - 1][0], true);
  const svg = qrSvg(address);
  assert.match(svg, new RegExp(`^<svg[^>]+viewBox="0 0 ${size + 8} ${size + 8}"`));
  assert.match(svg, /aria-label="局域网连接二维码"/);
  assert.ok(svg.length > 1_000, `SVG 只有 ${svg.length} 字节`);
});

test("二维码拒绝超过固定离线容量的地址", () => {
  assert.throws(() => qrMatrix(`http://192.168.1.1/${"x".repeat(110)}`), /地址过长/);
});
