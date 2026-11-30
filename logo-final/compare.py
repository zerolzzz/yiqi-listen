"""对比渲染结果与原图的像素重合度。"""
import sys
import cv2
import numpy as np

src, rnd = sys.argv[1], sys.argv[2]
orig = cv2.imread(src, cv2.IMREAD_GRAYSCALE)
h, w = orig.shape
_, obw = cv2.threshold(orig, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

r = cv2.imread(rnd, cv2.IMREAD_UNCHANGED)
if r.shape[2] == 4:
    fg = (r[:, :, 3] > 128).astype(np.uint8) * 255
else:
    g = cv2.cvtColor(r, cv2.COLOR_BGR2GRAY)
    fg = ((g < 128).astype(np.uint8)) * 255
side = r.shape[0]
dy = (side - h) // 2
dx = (side - w) // 2
fg = fg[dy:dy + h, dx:dx + w]

inter = np.logical_and(obw > 0, fg > 0).sum()
union = np.logical_or(obw > 0, fg > 0).sum()
print(f"orig={w}x{h} 前景像素={int((obw>0).sum())} 渲染前景={int((fg>0).sum())}")
print(f"IoU={inter/union:.4f}  差异像素占比={1-inter/union:.4%}")
