"""用复刻的猫头标识重做默认封面：去掉底部两行文字，只留图形。

旧封面是 v6 的「声源 + 三道声波」标识 + 两行说明文字，用户要求换成新 LOGO
且不再显示「一起听 · 局域网点歌房」这类文字。
"""
import re
from pathlib import Path

ASSETS = Path("lan/public/cinema-assets")

# 猫头在 634 画布里的内容 bbox（由 trim-logo 测得）
CX, CY = 53.9 + 513.5 / 2, 88.8 + 456.5 / 2   # 310.65, 317.05
W = 513.5

def extract_paths(svg_text: str) -> str:
    """取出所有 <path .../> 元素（原样，不含注释）。"""
    return "\n    ".join(re.findall(r"<path\b[^>]*/>", svg_text))


def build(theme: str) -> None:
    if theme == "ink":
        src, out = "logo.svg", "cover-default.svg"
        bg, border, ring, ink = "#0A0A0A", "#2A2A2A", "#FFFFFF", "#FFFFFF"
        ring_op = ".13"
    else:
        src, out = "logo-paper.svg", "cover-default-paper.svg"
        bg, border, ring, ink = "#F2F1EE", "#D9D7D1", "#111111", "#111111"
        ring_op = ".15"

    body = extract_paths((ASSETS / src).read_text("utf-8"))
    body = body.replace('fill="#FFFFFF"', f'fill="{ink}"')

    # 猫头占画布宽 57%（342px）：太小会在方形封面里显空
    s = 342 / W
    label = "夜黑" if theme == "ink" else "纸白"

    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <!-- 默认封面 · {label}：纯底 + 极细同心圆 + 中央猫头标识。
       不用任何文字（用户要求去掉「一起听 · 局域网点歌房」等说明）。 -->
  <defs>
    <clipPath id="cv"><rect width="600" height="600" rx="16"/></clipPath>
  </defs>
  <g clip-path="url(#cv)">
    <rect width="600" height="600" fill="{bg}"/>
    <g fill="none" stroke="{ring}" stroke-width="1" opacity="{ring_op}">
      <circle cx="300" cy="300" r="218"/>
      <circle cx="300" cy="300" r="242"/>
      <circle cx="300" cy="300" r="266"/>
    </g>
    <g transform="translate(300,300) scale({s:.5f}) translate({-CX:.2f},{-CY:.2f})">
    {body}
    </g>
    <rect x="20" y="20" width="560" height="560" rx="12" fill="none" stroke="{border}" stroke-width="1"/>
  </g>
</svg>
"""
    (ASSETS / out).write_text(svg, encoding="utf-8")
    print("written", out, len(svg), "bytes")


build("ink")
build("paper")
