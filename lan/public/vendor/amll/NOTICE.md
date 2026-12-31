# AMLL vendor（lan/public/vendor/amll）

本目录是随「一起听」分发的第三方歌词渲染器打包产物，由 `electron-app/scripts/build-amll-vendor.mjs` 生成。

## 来源与许可证

- 上游项目：Apple Music-like Lyrics — <https://github.com/amll-dev/applemusic-like-lyrics>
- 组件：`@applemusic-like-lyrics/core` 0.5.2（npm 官方包，未改上游源码仓库）
- 许可证：GNU Affero General Public License v3 only（`AGPL-3.0-only`），全文见同目录 `LICENSE-AGPL-3.0.txt`

## 本地修改（对应源码）

与 YAQMC（<https://github.com/YAQMC/YAQMC>，GPL-3.0-or-later）的 `scripts/patch-dependencies.mjs` 相同的修改，
只作用于 `amll-core.mjs` / `amll-core.cjs`（构建时在 esbuild 打包前打补丁，标记 `/* yaqmc-patch: amll-inactive-line-opacity */`）：

1. `generateWebAnimationBasedMaskImage()`：从未激活的行（`!this.isEnabled && !this.maskAnimated`）直接用
   `--dark-mask-alpha` 的 opacity 绘制逐字元素并提前返回，不再为它们创建渐变 mask 与 Web Animation。
2. `enable()`：首次激活时才置 `maskAnimated = true`、恢复 opacity 并生成 mask 动画。
3. `disposeElements()`：重置 `maskAnimated = false`。

修改的源码即 `electron-app/scripts/build-amll-vendor.mjs`；对应源码 = 上游 npm 包 `@applemusic-like-lyrics/core@0.5.2` + 该脚本。

## 打包进 `amll-core.bundle.mjs` 的依赖

| 包 | 版本 | 许可证 |
| --- | --- | --- |
| `@applemusic-like-lyrics/core` | 0.5.2 | AGPL-3.0-only |
| `@pixi/app` | 7.4.3 | MIT |
| `@pixi/core` | 7.4.3 | MIT |
| `@pixi/display` | 7.4.3 | MIT |
| `@pixi/filter-blur` | 7.4.3 | MIT |
| `@pixi/filter-bulge-pinch` | 5.1.1 | MIT |
| `@pixi/filter-color-matrix` | 7.4.3 | MIT |
| `@pixi/sprite` | 7.4.3 | MIT |
| `@ungap/structured-clone` | 1.3.3 | ISC |
| `bezier-easing` | 3.0.0 | MIT |
| `gl-matrix` | 4.0.0-beta.2 | MIT |

（`esbuild` 0.25.12 仅用于构建，不进入产物。）

## 重新构建

```powershell
node electron-app/scripts/build-amll-vendor.mjs --install
```

依赖装在 `%TEMP%\yiqi-amll-build`（可用 `--work` 指定），产物写入本目录。
