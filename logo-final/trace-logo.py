"""把一张黑白 LOGO 位图精确描摹成 SVG 路径（不重新设计）。
用法: python trace-logo.py <源图> <输出svg> [epsilon]
"""
import sys
import cv2
import numpy as np

src = sys.argv[1]
out = sys.argv[2]
eps = float(sys.argv[3]) if len(sys.argv) > 3 else 0.8

img = cv2.imread(src, cv2.IMREAD_GRAYSCALE)
if img is None:
    raise SystemExit("读不到图: " + src)
h, w = img.shape

# 去 JPEG 噪点，Otsu 二值化，黑形变 255
img = cv2.medianBlur(img, 3)
_, bw = cv2.threshold(img, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

contours, hierarchy = cv2.findContours(bw, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)

# 过滤极小噪点
keep = []
for i, c in enumerate(contours):
    area = cv2.contourArea(c)
    if area >= 12:
        keep.append(c)

side = max(w, h)
dy = (side - h) / 2.0
dx = (side - w) / 2.0

parts = []
total_pts = 0
for c in keep:
    ap = c.reshape(-1, 2).astype(np.float64)
    # 用 approxPolyDP 简化，保留形状
    apx = cv2.approxPolyDP(c, eps, True).reshape(-1, 2).astype(np.float64)
    if len(apx) < 3:
        continue
    total_pts += len(apx)
    seg = []
    for j, (x, y) in enumerate(apx):
        cmd = "M" if j == 0 else "L"
        seg.append(f"{cmd}{x + dx:.1f} {y + dy:.1f}")
    seg.append("Z")
    parts.append("".join(seg))

d = "".join(parts)
svg = (
    f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {side} {side}" '
    f'width="{side}" height="{side}">\n'
    f'  <path fill="#000000" fill-rule="evenodd" d="{d}"/>\n</svg>\n'
)
with open(out, "w", encoding="utf-8") as f:
    f.write(svg)

print(f"contours={len(keep)} points={total_pts} viewBox={side} eps={eps} out={out}")
