# 第三方声明

本仓库包含以下第三方组件（按随包分发的位置列出）。

## Apple Music-like Lyrics（AMLL）core 0.5.2

- 来源：<https://github.com/amll-dev/applemusic-like-lyrics>，npm 包 `@applemusic-like-lyrics/core@0.5.2`
- 位置：`lan/public/vendor/amll/`（`amll-core.bundle.mjs`、`style.css`、`NOTICE.md`、`versions.json`）
- 许可证：GNU Affero General Public License v3 only（`AGPL-3.0-only`），全文见根目录 `LICENSE-AGPL-3.0.txt` 与 `lan/public/vendor/amll/LICENSE-AGPL-3.0.txt`
- 用途：影院页「流光歌词」的逐字渲染（`LyricPlayer` DOM 模式）。
- 修改：打包前按与 YAQMC 相同的方案打了三处补丁——从未成为当前行的歌词行先用 opacity 渲染，首次激活时才创建逐字 mask 动画。修改源码即构建脚本 `electron-app/scripts/build-amll-vendor.mjs`；对应源码 = 上游 npm 包 + 该脚本。
- 打包进 `amll-core.bundle.mjs` 的依赖：

| 包 | 版本 | 许可证 |
| --- | --- | --- |
| `@pixi/app` `@pixi/core` `@pixi/display` `@pixi/filter-blur` `@pixi/filter-color-matrix` `@pixi/sprite` | 7.4.3 | MIT |
| `@pixi/filter-bulge-pinch` | 5.1.1 | MIT |
| `gl-matrix` | 4.0.0-beta.2 | MIT |
| `bezier-easing` | 3.0.0 | MIT |
| `@ungap/structured-clone` | 1.3.3 | ISC |
| `punycode.js`（pixi 传递依赖） | 1.4.1 | MIT |

## YAQMC（改编参考）

- 来源：<https://github.com/YAQMC/YAQMC>，许可证 GPL-3.0-or-later
- 说明：桌面歌词浮窗（`lan/public/desktop-lyrics.*`）的样式、布局、逐字进度与跳动效果、悬停控件、锁定/解锁小窗、窗口几何与全屏让位策略，以及影院页歌词视图的 AMLL 接入参数，均按 YAQMC 的实现移植并改写为原生 JS（未使用其 React 壳）。YAQMC 源码未直接复制进本仓库，仅保留为改写依据与上述本地修改方案。

## 其他

- 字体等资源的授权见 `README.md`「第三方资源授权」。
