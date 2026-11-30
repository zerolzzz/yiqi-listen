"""从描摹出的轮廓生成不同填充色的 SVG（形状完全一致，只换颜色）。"""
import re
import sys

src = sys.argv[1] if len(sys.argv) > 1 else "traced-fine.svg"
svg = open(src, encoding="utf-8").read()

d = re.search(r'd="([^"]+)"', svg).group(1)
view = re.search(r'viewBox="([^"]+)"', svg).group(1)

variants = {
    # 深色主题：白色图形
    "logo.svg": ("#FFFFFF", "一起听 · 深色主题白标（描摹自用户提供的 LOGO）"),
    # 纸白主题：近黑图形
    "logo-paper.svg": ("#111111", "一起听 · 纸白主题黑标（描摹自用户提供的 LOGO）"),
    # 单色浅米（logo-mono 原用途）
    "logo-mono.svg": ("#EDE7DC", "一起听 · 单色浅标（描摹自用户提供的 LOGO）"),
}

for name, (color, note) in variants.items():
    out = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" '
        f'viewBox="{view}" role="img" aria-label="一起听">\n'
        f'  <!-- {note} -->\n'
        f'  <path fill="{color}" fill-rule="evenodd" d="{d}"/>\n'
        f'</svg>\n'
    )
    open(name, "w", encoding="utf-8").write(out)
    print("wrote", name, len(out))
