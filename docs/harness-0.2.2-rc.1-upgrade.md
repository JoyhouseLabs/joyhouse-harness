# Harness 0.2.2-rc.1 候选升级记录

日期：2026-11-11。此次把 Joyhouse Life OS 的源码对照、运行时和插件开发依赖由 `0.1.1-rc.2` 推进到 `0.2.2-rc.1`。这是候选版本升级，不是已完成桌面人工验收或签名发布。

## 后续：切换到 Joyhouse 自有运行包

2026-11-11 已发布 [dsh-0.2.2-rc.1-430095507731](https://github.com/JoyhouseLabs/joyhouse-harness-runtime/releases/tag/dsh-0.2.2-rc.1-430095507731)，打包 commit `fc62f2288fc0599d8722febc905b91c47e12d403`。Linux x64、Windows x64、macOS arm64/x64 的 CLI、FFI、PTY 和认证 Web 启动测试全部通过；[发布流水线](https://github.com/JoyhouseLabs/joyhouse-harness-runtime/actions/runs/43009550773)成功。Windows 探针退出与跨平台换行问题已修复，没有跳过失败校验。

产品 `upstream.json`、随包清单、默认下载与发行查询来源已同步改为 Joyhouse 仓库；清单不再接受第三方发行来源。四个平台资产的 GitHub SHA-256 与发布清单、构建报告一致。压缩包文件名保留既有 `deepseek-harness-pkg-*.zip` 协议，但发布者已变更。

启动和安装除了比较版本，还检查运行包内的 `joyhouse-runtime-build.json`：打包 commit、官方源码 commit、平台和测试状态必须匹配。同为 `0.2.2-rc.1` 的旧第三方包也会触发迁移；安装失败不会以旧包冒充完成升级。

本地产品 `pnpm check` 通过（47 项 Node 测试、10 项桌面测试）；Rust 196 项通过、1 项原有 ignored，仍过滤两个受端口权限影响的测试。四平台 CI 验证的是官方运行包；现有用户资料与完整 Life OS 桌面交互的本机升级验收仍需在可启动桌面的环境完成。以下原始升级记录中的第三方版本信息仅用于历史追溯。

## 固定版本

- 官方源码：[dsh-v0.2.2-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.1)，commit `66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db`；上游 submodule 无源码修改。
- 桌面运行包：[dsh-0.2.2-rc.1-42351650673](https://github.com/dsh-tauri/deepseek-harness-pkg/releases/tag/dsh-0.2.2-rc.1-42351650673)，commit `cd35f56b4dbfc9b7985884d297e25f05ac4015de`。这是 dsh-tauri 打包仓库，并非 DeepSeek 官方发行仓库。
- 四平台 SHA-256 见 `upstream.json`；实际下载的 macOS arm64 包校验通过，独立执行 `--version` 为 `0.2.2-rc.1`。
- Node 最低 `24.9.0`；桌面捆绑下载版本 `24.21.0`。PATH 选择和三种 CLI shim 同步更新。
- Workbench `0.4.0`、Knowledge `0.3.1`、Creator `0.2.1`；独立打包，profile、资源摘要与 lockfile 一起更新。

## 兼容适配

1. 去掉已退役的 `dsh-client-runtime` / invariant 伴随插件，改用 Cordis Context 和 ui-renderer 声明。SDK 发布包遗漏的类型依赖显式放在根开发依赖中，仍使用发布的精确版本和 `skipLibCheck: false`。pin 脚本同步根开发依赖及共享 UI 包。
2. 产品模块通过官方 keyed `main` 和 `ctx.layout.selectPanel` 导航。持久 `shell.overlay` 宿主将同一个 React portal 容器移动到自有主区挂载点或隐藏停放点；主路由卸载不再丢失草稿。删掉旧 sidebar 几何测量适配。
3. 三个侧栏入口继承新版原生 Settings 的行内 padding、paint inset、label gap 和圆角变量，保留统一 16/18px 图标与竖排。
4. Creator RPC 改用新版 Peer owner 检查，同时要求 loopback 监听且未配置远程 authority；拒绝非 owner 和无 Peer 请求。模型调用继续使用 `ctx.llm`。
5. 桌面捕获当前持有子进程的官方 loopback 启动 URL，交换本机会话 Cookie。iframe 使用登录 URL，诊断信息保留干净 service URL。健康检查、托管网关凭证 RPC 不继承代理、不跟随外部重定向。认证状态留在内存、退出清除；日志中的启动 token 脱敏。
6. 托管网关按新的 `credentials/describe` / `credentials/set` 和 `{ args: ... }` Remote 格式通信，读取直接返回的凭证状态映射。

## 验证与边界

- `pnpm check`：构建、严格类型、上游边界、插件 factory、资源摘要和 53 项 JavaScript 测试通过。
- DOM 回归用打包后的 Workbench 和真实 React/jsdom 验证：原生 main 卸载/重挂载、模块切换、返回聊天、专注/Escape、非产品原生路由接管后，textarea 节点、未保存文本与 scrollTop 保留。它不等于实际浏览器视觉验收。
- `cargo check` 通过；Rust 非端口测试 194 通过、1 项原有 ignored。完整 Rust 测试中两个端口用例因当前环境 `listen/bind EPERM` 失败，随后显式过滤这两个用例复跑其余测试，未修改或放宽原测试。
- 独立临时 DSH_HOME 中，`joyhouse` 和 `web` 均尝试启动；产品 bundle 能解析，但 webserver 被 `listen EPERM` 阻止，依赖该服务的插件未完成激活。因此认证交换、完整桌面渲染、真实模型请求、原生文件/同步桥接和已有用户数据升级仍待端到端验收。
- Headless Chromium 同样被系统 Mach 权限拒绝启动。没有修改现有用户 DSH_HOME、AppData、模型凭证、资料库或正式安装的应用，也没有发布 stable 安装包。

## 在本机终端完成启动验收

### 已有安装的版本切换修复

后续用户实际启动发现 `PRODUCT_RUNTIME_MISMATCH`：历史 `installed=true` 使前端跳过安装流程，旧版核心仍在 AppData。现改为每次启动进行本地就绪检查（依赖文件 + 产品固定版本），不匹配时先安装再启动；同版本直接启动，安装记录丢失则沿用原自愈流程。版本无法读取时也不能凭旧 commit 记录跳过修复。没有取消严格版本校验。

新增四项启动回归测试，覆盖已安装旧版升级、同版本免安装、安装记录恢复，以及下载失败后不启动并可重试。桌面 10 项测试和 TypeScript 检查通过；Rust 194 项通过，仍显式过滤当前环境无法绑定端口的两项用例。用户已观察到进入新版核心下载步骤，尚未确认完整启动。

```bash
# 在仓库根目录
pnpm desktop:prepare
pnpm desktop:dev
```

确认开发版启动到最新受管运行时，登录不会显示 401；依次检查原生聊天/设置、工作台/资料中心/创作者切换、未保存草稿、专注退出、浅深色和侧栏收合。模型请求需使用自己的已配置模型执行一次。开发版默认 `.dsh.dev`；若其中有重要数据，先关闭应用并备份，再做真实升级验收。Stable 推进及跨平台签名打包仍按 `docs/upstream-update.md`。
