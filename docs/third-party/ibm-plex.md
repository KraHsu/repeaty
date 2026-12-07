# IBM Plex 字体依赖归属

Repeaty 本地打包 IBM Plex 英文三件套（`IBM Plex Serif`、`IBM Plex Sans`、`IBM Plex Mono`）的 `latin` 与 `latin-ext` WOFF2 子集用于离线渲染；中文字形不打包进应用体积，优先调用用户设备已安装的 `IBM Plex Sans SC`，未安装时回退至系统原生字体。

完整版权与 SIL Open Font License 1.1 文本保存在 [public/licenses/ibm-plex.txt](../../public/licenses/ibm-plex.txt)，构建时复制为 `licenses/ibm-plex.txt`，随静态网页与桌面前端产物一并分发。

| 安装包                       | 版本  | 许可证      | 打包字重（WOFF2）                                      |
| ---------------------------- | ----- | ----------- | ------------------------------------------------------ |
| `@fontsource/ibm-plex-sans`  | 5.3.0 | SIL OFL 1.1 | `400` / `500` / `600` / `700` 常规，`400` / `700` 斜体 |
| `@fontsource/ibm-plex-serif` | 5.3.0 | SIL OFL 1.1 | `400` / `500` / `600` / `700` 常规，`400` 斜体         |
| `@fontsource/ibm-plex-mono`  | 5.3.1 | SIL OFL 1.1 | `400` / `500` / `600` / `700` 常规，`400` 斜体         |

更新字体包版本时，应同步核对 `node_modules/@fontsource/ibm-plex-*/LICENSE` 与 `public/licenses/ibm-plex.txt`。
