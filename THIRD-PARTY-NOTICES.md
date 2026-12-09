# 第三方代码与许可声明（Third-party notices）

本文件收录本项目直接借鉴/改编的第三方代码与其许可原文。项目自身许可见 `LICENSE`（MIT）。

---

## Animation Handbook

- 项目主页：<https://github.com/matinmonshizadeh/animation-handbook>
- 许可：MIT License，`Copyright (c) 2026 Matin Monshizadeh`
- 使用方式：**仅借鉴动效思路与 CSS 手法，并按本项目（原生 DOM + 无构建 + 现有主题变量）重写**，
  没有复制其演示页的 DOM 结构、页面文案或演示脚本（`assets/js/demo-page.js` 完全未使用）。

### 借鉴的具体动效

| 借鉴的动效 | 参考文件 URL | 在本项目中的落点 |
| --- | --- | --- |
| `flip-card-3d` | <https://github.com/matinmonshizadeh/animation-handbook/tree/main/animations/06-3d-advanced/flip-card-3d> | 练习卡片 3D 翻面：`public/css/app.css`（`.pr-card` / `.pr-inner` / `.pr-face` 段）、`public/js/practice.js`（`flip()` / `applyFaces()`） |
| `toast-notification` | <https://github.com/matinmonshizadeh/animation-handbook/tree/main/animations/04-micro-interactions/toast-notification> | 全局提示条进出场：`public/css/app.css`（`#toast` / `.toast.show` 段），逻辑仍由 `public/js/util.js` 的 `toast()` 驱动（未改动） |
| `badge-pulse` | <https://github.com/matinmonshizadeh/animation-handbook/tree/main/animations/04-micro-interactions/badge-pulse> | 曲库数量角标「新增」脉冲：`public/css/app-polish.css`（`@keyframes jpls-badge-pulse`）、`public/js/library.js`（`pulseCount()`） |
| `button-press-scale` | <https://github.com/matinmonshizadeh/animation-handbook/tree/main/animations/04-micro-interactions/button-press-scale> | 主按钮 / 工具栏按钮按下缩放：`public/css/app-polish.css`（第 12 节 press-scale 块） |
| `segmented-control` | <https://github.com/matinmonshizadeh/animation-handbook/tree/main/animations/04-micro-interactions/segmented-control> | 语种 / 视图分段控件的滑动指示块：`public/css/app-polish.css`（`.seg.jpls .jpls-thumb` 段）、`public/js/polish.js`（`syncSeg()`） |

### 许可原文（MIT）

```
MIT License

Copyright (c) 2026 Matin Monshizadeh

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```