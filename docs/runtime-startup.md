# 本地启动与国内运行包下载

## 本机开发：无需 GitHub 运行包 ZIP

```bash
# 在仓库根目录
pnpm desktop:dev
```

这会检查并复用 `runtime/node_modules` 中固定版本的官方 `@deepseek-ai/dsh`，启动完整的 Joyhouse Life OS（包括工作台、资料中心、创作者）。已有依赖通过检查后不会重新安装。缺少依赖或锁不匹配时执行 `npm ci --omit=dev --include=optional`；这一步需要 npm 网络或本地 npm 缓存，而不是 GitHub 的大 ZIP。首次安装使用 `runtime/runtime.json` 固定的 npm 版本，目前为 11.19.0；Node 至少 24.9。

```bash
pnpm runtime:check    # 只检查，不安装：锁/版本、CLI、FFI、PTY
pnpm runtime:prepare  # 缺失时安装依赖，再检查
pnpm runtime:prepare --force  # 原生模块等损坏时重装依赖
```

准备脚本会设置仅 debug 构建接受的 `JOYHOUSE_DEV_RUNTIME_DIR`。安装器仍管理 AppData；不能覆盖仓库依赖，也不会把本地 npm 安装冒充为通过发布流水线的运行包。调试数据仍使用原有 `.dsh.dev`。不要同时启动两个使用相同数据目录的开发窗口；关闭旧窗口后重新运行。

需要测试压缩包安装流程时使用 `pnpm desktop:dev:packaged`（确保未手工设置 `JOYHOUSE_DEV_RUNTIME_DIR`）。正式安装器仍通过固定发行、平台 SHA-256 和构建记录校验。

### 网页提示 authentication required

Harness 0.2 的网页需要使用当前进程输出的认证入口。不要把日志中的普通 `http://127.0.0.1:端口` 当作首次登录链接；在桌面菜单中使用「在浏览器中打开」或复制服务地址，由宿主提供当前认证链接。链接含本机访问令牌，不要分享；重启后应重新获取。

开发版外壳和 Vite/HMR 统一使用 `127.0.0.1`，与 Harness iframe 保持同站点，以兼容官方 `SameSite=Strict` Cookie。更新此配置后必须 Ctrl+C 停止旧开发进程并重新执行 `pnpm desktop:dev`，仅刷新旧的 `localhost` 窗口不会更新外壳来源。正式安装版 WebView 来源不同，需单独验证，不能用开发版检查替代。

### 编译报磁盘空间不足

`No space left on device (os error 28)` 表示编译产物无法写入。先用 Ctrl+C 停止开发构建，再清理本项目可重新生成的 Rust 缓存：

```bash
cargo clean --manifest-path apps/desktop/src-tauri/Cargo.toml
pnpm desktop:dev
```

清理不会删除官方 npm 核心、插件源码、个人笔记或会话数据。下一次 Rust 编译会重新生成依赖产物，耗时更长。开发配置默认关闭完整调试符号和增量缓存以减少磁盘占用，仍保留 debug assertions 与本地运行模式。需要原生断点调试时可临时使用 `CARGO_PROFILE_DEV_DEBUG=2 pnpm desktop:dev`，并预留更多空间。正式发布配置不受影响。

## 配置 OSS / CDN 下载目录

支持自有 HTTPS OSS 地址或 CDN 域名。配置的是**目录**，不带版本、文件名、签名参数或访问密钥。以下地址仅为格式示例，不是已上线服务：

```bash
JOYHOUSE_RUNTIME_DOWNLOAD_BASE_URL='https://downloads.example.com/harness' \
  pnpm desktop:dev:packaged
```

同一个变量也可在桌面构建时传入，作为双击启动安装版的默认地址；运行时环境变量优先，空字符串可禁用构建默认镜像。构建入口仍使用仓库现有桌面发布流程。

下载次序：配置的 OSS/CDN → Joyhouse GitHub Release → 现有 GitHub 转发源。每个来源都校验桌面产品清单固定的 SHA-256；传输失败或内容不匹配会回退，所有来源失败则停止，不解压错误内容。HTTPS 重定向也接受来源检查；自定义镜像只放行配置的 origin 和目录前缀，建议使用直接提供对象的最终域名。

当前发行目录结构：

```text
harness/
  dsh-0.2.2-rc.1-430095507731/
    deepseek-harness-pkg-macos-arm64.zip
    deepseek-harness-pkg-macos-x64.zip
    deepseek-harness-pkg-windows.zip
    deepseek-harness-pkg-linux.zip
```

部署时将 [自有 Release](https://github.com/JoyhouseLabs/joyhouse-harness-runtime/releases/tag/dsh-0.2.2-rc.1-430095507731) 的原始 ZIP 按此结构上传到对象存储，并使用 `upstream.json` 的四个平台 digest 核对上传前和实际下载后的字节。不要重新压缩、更名或覆盖旧版本目录。对象应通过 HTTPS 允许匿名读取；写入凭证仅留在上传环境，不能放进桌面客户端。服务端需保留 Content-Length，支持 Range 时可改善单次下载中的中断重试。

该设置只更换运行包下载位置，Node/pnpm 保留原有下载规则，模型 API 和个人资料同步地址不变。镜像不提供新的版本清单，不依赖 GitHub API 进行正常首次安装。核心面板查询历史发行仍使用 GitHub API。

当前仅完成配置能力；OSS Bucket、域名和实际资产分发需要部署并实测后才算上线。
