# Third-Party Notices / 第三方组件声明

Hesi 本身以 [MIT License](./LICENSE) 发布。本文件列出仓库中**随源码分发**的
第三方组件，以及通过 npm 安装的运行时依赖。它们各自遵循其原始许可证。

> 说明：`vendor/` 下的第三方连接器与专家库、`node/` 下的便携 Node 运行时、
> `tray/traybin/` 下的托盘原生二进制**不包含在本开源仓库中**，因此不在此列出。

## 1. 随仓库分发的第三方文件（Vendored）

| 组件 | 位置 | 版本 | 许可证 | 版权 |
| --- | --- | --- | --- | --- |
| Mermaid | `public/vendor/mermaid/mermaid.min.js` | 见文件头部 | MIT | Copyright (c) 2014-2022 Knut Sveidqvist |

Mermaid 的 MIT 许可证文本：

```
MIT License

Copyright (c) 2014-2022 Knut Sveidqvist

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

前端构建产物 `public/bundle.js`、`public/lazy-chunks/` 中打包了下列 npm 依赖
（xterm、MCP SDK 等的浏览器部分），它们的许可证随对应 npm 包分发。

## 2. npm 依赖（未随仓库分发，由 `npm install` 安装）

下表为 `package.json` 直接依赖及其许可证（完整传递依赖见 `package-lock.json`
与各包的 `node_modules/<pkg>/LICENSE`）。

### 运行时依赖

| 包 | 版本 | 许可证 |
| --- | --- | --- |
| `@deepseek-ai/dsh` | 0.1.0-rc.6 | MIT |
| `@modelcontextprotocol/sdk` | 1.30.0 | MIT |
| `@xterm/addon-fit` | 0.11.0 | MIT |
| `@xterm/addon-search` | 0.16.0 | MIT |
| `@xterm/addon-web-links` | 0.12.0 | MIT |
| `@xterm/addon-webgl` | 0.19.0 | MIT |
| `@xterm/xterm` | 6.0.0 | MIT |
| `compression` | 1.8.1 | MIT |
| `cors` | 2.8.6 | MIT |
| `dotenv` | 16.6.1 | BSD-2-Clause |
| `express` | 4.22.2 | MIT |
| `helmet` | 8.3.0 | MIT |
| `multer` | 2.2.0 | MIT |
| `pdf-parse` | 1.1.4 | MIT |
| `strip-ansi` | 6.0.1 | MIT |
| `uuid` | 14.0.1 | MIT |
| `ws` | 8.21.3 | MIT |

### 可选依赖

| 包 | 版本 | 许可证 | 备注 |
| --- | --- | --- | --- |
| `edge-tts-universal` | 1.4.0 | **AGPL-3.0** | 可选 TTS 功能；不安装不影响其他功能。若再分发含该依赖的安装包，请遵守 AGPL-3.0。 |
| `node-pty` (`@lydell/node-pty`) | 1.2.0-beta.15 | MIT | 终端 PTY |
| `playwright` | 1.62.1 | Apache-2.0 | 浏览器自动化 |

### 开发依赖

| 包 | 版本 | 许可证 |
| --- | --- | --- |
| `@open-wc/testing` | 5.0.0 | MIT |
| `esbuild` | 0.28.2 | MIT |
| `eslint` | 10.8.1 | MIT |
| `globals` | 17.11.0 | MIT |
| `husky` | 9.1.7 | MIT |
| `lint-staged` | 15.5.2 | MIT |
| `prettier` | 3.9.6 | MIT |

### 子包

| 子包 | 许可证 |
| --- | --- |
| `agents-src/ohmyopenagent` | MIT |
| `kb-bridge` | MIT |
| `local-agent` | MIT |
| `tray` | MIT |
| `plugins/netforge-plugin` | MIT |

## 3. 说明

- 本文件随依赖升级可能滞后；如与 `package-lock.json` 或上游包许可证不一致，
  以上游包为准。
- 如果你再分发本项目的构建产物或安装包，请附带本文件及上述许可证文本。
