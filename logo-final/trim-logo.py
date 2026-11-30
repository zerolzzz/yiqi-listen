"""把复刻好的 logo.svg 裁掉画布留白，生成「图形刚好填满」的紧凑版。

原 logo.svg：viewBox 0 0 634 634，但图形内容只占 81% x 72%，导致
<img width:22px> 实际只有 ~17.8 x 15.8px，视觉上比文字小一号。
裁边后 viewBox 贴住内容，尺寸即所见，小尺寸场景（顶栏、favicon 容器）才准。
"""
import re
import sys
from pathlib import Path

SRC = Path("lan/public/cinema-assets")

# 400x400 渲染下测得的 alpha bbox：(34, 56, 358, 344)
# 换算到 634 画布：x*634/400 ...，再留 2.5% 呼吸位
PAD = 0.025
X0, Y0, X1, Y1 = (v * 634 / 400 for v in (34, 56, 358, 344))
W, H = X1 - X0, Y1 - Y0
PX, PY = W * PAD, H * PAD
VB = (X0 - PX, Y0 - PY, W + PX * 2, H + PY * 2)
print("content bbox in 634:", (round(X0, 1), round(Y0, 1), round(W, 1), round(H, 1)))
print("trimmed viewBox:", tuple(round(v, 1) for v in VB))


def build(src_name: str, out_name: str) -> None:
    text = (SRC / src_name).read_text("utf-8")
    vb = "%.1f %.1f %.1f %.1f" % VB
    text = re.sub(r'viewBox="[^"]*"', f'viewBox="{vb}"', text, count=1)
    text = re.sub(r'width="[^"]*"\s+height="[^"]*"',
                  'width="%.1f" height="%.1f"' % (VB[2], VB[3]), text, count=1)
    (SRC / out_name).write_text(text, encoding="utf-8")
    print("written", out_name, len(text), "bytes")


build("logo.svg", "logo-mark.svg")
build("logo-paper.svg", "logo-mark-paper.svg")
