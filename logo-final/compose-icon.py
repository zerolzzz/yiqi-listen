"""合成应用图标：浅色圆角底 + 黑色 LOGO，输出 PNG 与多尺寸 ICO。"""
from PIL import Image, ImageDraw

SRC = "build/logo-1024.png"
BG = (242, 238, 228, 255)   # 米白底，和纸白主题一致
SIZE = 512
RADIUS = 112
INNER = 0.86                # LOGO 占画布比例

logo = Image.open(SRC).convert("RGBA")

# 带底版
canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(canvas)
draw.rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=RADIUS, fill=BG)

inner = int(SIZE * INNER)
mark = logo.resize((inner, inner), Image.LANCZOS)
off = (SIZE - inner) // 2
canvas.alpha_composite(mark, (off, off))
canvas.save("build/icon-512.png")
print("icon-512.png", canvas.size)

# 透明版（界面/其他场景备用）
logo.resize((512, 512), Image.LANCZOS).save("build/logo-512-transparent.png")

# ICO：每个尺寸单独高质量缩放
sizes = [16, 24, 32, 48, 64, 128, 256]
frames = []
for s in sizes:
    frames.append(canvas.resize((s, s), Image.LANCZOS))
frames[-1].save("build/icon.ico", format="ICO", sizes=[(s, s) for s in sizes],
                append_images=frames[:-1])
print("icon.ico sizes", sizes)

# 手机端 / favicon 用 256
canvas.resize((256, 256), Image.LANCZOS).save("build/yiqi-icon-256.png")
print("yiqi-icon-256.png")
