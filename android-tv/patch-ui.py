# -*- coding: utf-8 -*-
"""把 tv-host.css 的进度条改成波形，并打开逐字扫光。只改 CSS，不动 JS/DOM。"""
import io, re, math

CSS = 'D:/一起听DP/GPT/android-tv/node-project/public/tv-host.css'
s = io.open(CSS, encoding='utf-8').read()
orig = s

# ---------- 1. 生成波形 mask（100 根竖条，固定种子 + 正弦包络） ----------
N, W_total, H = 100, 1000, 100
bar_w, gap = 6, 4
seed = 20261027
v = 0.55
paths = []
for i in range(N):
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    rnd = seed / 0x7fffffff
    env = 0.52 + 0.30 * math.sin(i * 0.33) + 0.16 * math.sin(i * 0.11 + 2.1)
    j = 0.55 + rnd * 0.62
    v = v * 0.42 + env * j * 0.58
    h = max(16, min(100, v * 132))
    x = i * (bar_w + gap)
    y = H - h
    paths.append("M%d %0.1fV%dH%dV100z" % (x, y, H, x + bar_w))

svg = ("<svg xmlns='http://www.w3.org/2000/svg' width='%d' height='%d' viewBox='0 0 %d %d'>"
       "<path d='%s' fill='#fff'/></svg>") % (W_total, H, W_total, H, "".join(paths))
encoded = (svg.replace('%', '%25').replace('#', '%23')
           .replace('<', '%3C').replace('>', '%3E')
           .replace('"', "'").replace('\n', ''))

# ---------- 2. 替换 .track / .progress-fill ----------
track_old = """.track {
  flex: 1;
  margin: 0 7px;
  height: 5px;
  border-radius: 999px;
  background: var(--track);
  overflow: visible;
  position: relative;
}"""

track_new = """.track {
  flex: 1;
  margin: 0 7px;
  height: 46px;
  border-radius: 0;
  background: rgba(255, 255, 255, .18);
  overflow: visible;
  position: relative;
  cursor: pointer;
  -webkit-mask-image: url("data:image/svg+xml,%s");
  mask-image: url("data:image/svg+xml,%s");
  -webkit-mask-size: 100%% 100%%;
  mask-size: 100%% 100%%;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
}""" % (encoded, encoded)

if track_old in s:
    s = s.replace(track_old, track_new, 1)
    print('track -> waveform ok')
else:
    print('!! track block not found')

fill_old = """.progress-fill {
  display: block;
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: #fff;
  position: relative;
  transition: width 300ms linear;
  box-shadow: 0 0 12px rgba(255, 255, 255, .55);
}"""

fill_new = """.progress-fill {
  display: block;
  height: 100%;
  width: 0%;
  border-radius: 0;
  background: #fff;
  position: relative;
  transition: width 300ms linear;
  box-shadow: none;
}"""

if fill_old in s:
    s = s.replace(fill_old, fill_new, 1)
    print('progress-fill ok')
else:
    print('!! progress-fill block not found')

# 旧的白点播放头在 mask 下会被裁成碎片，收掉
s = re.sub(r'\.progress-fill::after \{[^}]*\}', '.progress-fill::after { content: none; display: none; }', s, count=1)

# ---------- 3. 打开逐字扫光 ----------
base_old = """.lm-line.current .lm-base {
  color: var(--lm-strong, var(--lm-text));
  text-shadow: none !important;
}
.lm-line.current .lm-fill {
  display: none;
}"""

base_new = """.lm-line.current {
  position: relative;
}
/* 未唱部分压暗，亮部交给 .lm-fill（JS 用 clip-path 推进前沿） */
.lm-line.current .lm-base {
  color: rgba(255, 255, 255, .34);
  text-shadow: none !important;
}
.lm-line.current .lm-fill {
  display: block;
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  color: #fff;
  pointer-events: none;
  text-shadow: 0 0 26px rgba(250, 45, 85, .30);
}"""

if base_old in s:
    s = s.replace(base_old, base_new, 1)
    print('lyric sweep ok')
else:
    print('!! lm-base/lm-fill block not found')

if s != orig:
    io.open(CSS, 'w', encoding='utf-8').write(s)
    print('written', len(s))
else:
    print('NO CHANGE')
