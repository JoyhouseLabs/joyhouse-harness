# Joyhouse Life OS × DeepSeek Harness

Joyhouse Life OS 的桌面产品仓库。它把 DeepSeek Harness（DSH）作为经过验证、精确锁定的智能体引擎，同时由 JoyHouse 自己拥有桌面品牌、工作台 UI、产品 profile 和发布节奏。

**这是一个公开快照**：内容取自 Joyhouse 内部工作仓库的提交 `567dd38`（`main`，2026-11-13），不带提交历史，也不含内部的部署记录、迁移记录和工作说明。上游 DeepSeek Harness 以只读 submodule 锁定，许可见 `apps/desktop/LICENSE`；Joyhouse 自己编写的部分尚未声明许可证，声明之前仅供参考，不授权使用。

本仓库是最新 Island 集成的唯一产品主线，见 [集成计划](docs/island-integration.md)。开发提交不等于已发布安装包。

[插件目录与只读包服务](services/plugin-catalog/README.md) 已提供发布包校验、双语元数据及官方 Harness 安装所用的 npm 协议；原版安装、鉴权及卸载重装保留笔记已通过 Linux CI，未部署公网插件市场或产品安装入口。

核心原则是“组合，不 fork”：官方会话、工具、审批、设置与工作区继续随 DSH 演进；JoyHouse UI 通过标准 Client slot 进入同一个 React 应用，不复制上游 Web UI，也不维护第二份会话状态。

## 已实现

- 上游源码以只读 submodule 锁定到精确 commit；
- 运行时锁定到官方 Release 的 tag、commit 及四个平台 SHA-256，不查询未验证的 `latest`；
- `@joyhouse/dsh-workbench`、`@joyhouse/dsh-knowledge` 与 `@joyhouse/dsh-creator` 分别提供独立 Host、Client、bundle 入口和版本；
- 桌面端内嵌可复现的产品 tarball 和 `product-manifest.json`，启动前校验摘要；
- 首次启动创建托管 `joyhouse` profile，并按顺序组合官方 base、Web UI、JoyHouse 工作台、资料中心与创作者；
- 托管 profile 强制使用应用管理的固定 DSH core，缺失或漂移时自动修复，修复失败则在 spawn 前停止；
- 首启沿用 Harness 官方模型配置，可直接填写自己的 API Key；无需订阅或配置 JoyHouse 网关；
- 保留 Harness 默认模型与用户选择；JoyHouse 托管模型移到可选设置，激活后需主动选择模型；
- 支付、权益轮询和网关凭证写入均留在 Tauri 宿主，iframe 只接收不含密钥的公开状态；
- 原 `web` profile 保留为官方兼容路径，用户自建 profile 不被重写；
- 桌面窗口、图标、About 与工作台已切换为 JoyHouse 品牌；
- 桌面自更新不再指向导入历史中的旧仓库：未显式配置 JoyHouse 发布仓库时安全关闭。

## 架构

```text
JoyHouse Desktop (Tauri)
├── 原生生命周期、安装、校验与恢复
├── JoyHouse 控制面（创建支付、确认权益）
├── DSH 凭证写入（网页不可读）
└── 固定版本 DSH Runtime
    └── managed profile: joyhouse
        ├── @deepseek-ai/dsh-base
        ├── @deepseek-ai/dsh-web-app
        ├── @joyhouse/dsh-workbench    工作台与可选托管模型
        ├── @joyhouse/dsh-knowledge    资料中心、工作日志、图片
        └── @joyhouse/dsh-creator      创作者身份、参考分析、选题与稿件

JoyHouse Model Gateway
└── 校验桌面 token 与套餐 → 注入服务端 DeepSeek 凭证 → 转发 OpenAI 兼容请求
```

目录边界：

```text
apps/desktop/                         Tauri 2 桌面应用
packages/joyhouse-dsh-workbench/      JoyHouse 工作台插件
packages/joyhouse-dsh-knowledge/      独立资料中心插件
packages/joyhouse-dsh-creator/        独立 TypeScript 创作者插件
packages/joyhouse-ui/                 共享模块导航与内容区契约（构建时内联）
integration/                          托管 profile 的声明输入
upstream/deepseek-harness/            只读上游 submodule
upstream.json                         已批准的源码/运行时兼容元组
scripts/                              构建、制品和漂移门禁
docs/upstream-update.md               上游升级作业手册
docs/tauri-integration.md             桌面托管契约与完成度
docs/gateway.md                       付费控制面与模型网关协议
```

浏览器端不持有支付凭证、长期授权或 Runtime token，也不能直接执行 shell、写 profile 或安装插件。这类能力只能通过 Host 插件或 Tauri 后端暴露的窄接口进入。

## 开发

要求 Node.js `>=24.9.0`，使用仓库声明的 pnpm 10.28.2。

```bash
git submodule update --init --recursive
corepack pnpm install --frozen-lockfile
corepack pnpm check
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

本地启动无需网关变量：

```bash
corepack pnpm desktop:dev
```

开发启动默认复用 `runtime/node_modules` 中固定版本的官方 npm 核心，缺少依赖才执行 `npm ci`，不再下载 GitHub ZIP。可先运行 `pnpm runtime:check` 检查本机 CLI 与原生模块；首次准备使用 `pnpm runtime:prepare`。这仍会加载全部 Joyhouse 插件。安装包路径的测试改用 `pnpm desktop:dev:packaged`。国内 OSS 下载源配置见 [运行时启动与镜像](docs/runtime-startup.md)。

工作台、资料中心和创作者默认在右侧内容区打开，保留左侧导航；页头「专注模式」可占满应用内容窗口，「退出专注」恢复侧栏。Esc 先退出专注，再返回对话；也可点击「返回对话」或选择其他会话。切换模块保留当前窗口内的表单、编辑与滚动状态，创作者仍需「保存」才写入数据库，重启不会保留未保存表单。

资料中心通过左侧独立入口打开，支持带格式工具栏的 Markdown 编辑、预览、今日工作日志、图片粘贴与可选云同步。资料中心 0.5.0 也可作为独立插件安装到原版 Harness 0.2.2-rc.1；原版提供本地资料功能，原生选目录与云同步仍由 Joyhouse Desktop 增强。资料同步服务的说明见 [服务说明](services/library-sync/README.md)。已有资料目录保持不变，详见 [资料中心说明](packages/joyhouse-dsh-knowledge/README.md)。

自媒体功能通过侧栏「创作者」打开，支持多个身份、参考文本导入、风格分析、选题、小红书文案／文章／视频脚本生成、版本记录及 Markdown 导出。生成复用已配置的 Harness 模型，资料默认只保存在本机；详见 [创作者插件说明](packages/joyhouse-dsh-creator/README.md)。改动插件后先执行 `pnpm desktop:prepare`，再启动开发版加载新资源。

首次启动在官方模型配置中填写自己的 API Key；之后可通过「设置 → 模型」调整提供方和模型。Harness 在本机运行，模型请求发往你选择的服务；这不代表 DeepSeek 模型权重在本机运行。

JoyHouse 工作台有「打开岛屿（可选）」入口，在系统浏览器访问岛屿。设备配对、任务收发和居民 Agent 尚未在此产品中接通，见 [集成计划](docs/island-integration.md)。

需要测试托管模型时才配置网关，进入「设置 → JoyHouse 托管模型（可选）」；具体协议和 mock 步骤见 [网关文档](docs/gateway.md)。mock 不访问真实 DeepSeek。

## 跟踪上游

一次升级必须把以下内容作为同一个 PR 和同一个可回滚提交审查：

1. DSH 源码 commit；
2. DSH runtime 精确版本；
3. 官方 runtime Release tag 与 tag commit；
4. Linux、macOS arm64、macOS x64、Windows 制品摘要；
5. JoyHouse peer graph、lockfile、内嵌产品资源和兼容测试。

升级命令不再接受单独的 `--runtime <version>`，而是要求一份已人工核对的完整 runtime Release JSON：

```bash
git -C upstream/deepseek-harness fetch origin
corepack pnpm upstream:pin -- \
  --commit <40-character-source-sha> \
  --runtime-release /absolute/path/to/reviewed-runtime-release.json
corepack pnpm install
corepack pnpm check
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

完整流程、JSON 格式、评审清单与回滚规则见 [上游升级作业手册](docs/upstream-update.md)。

## Profile、网关与 UI 边界

JoyHouse 使用官方 `settings.section` 添加可选托管模型设置，并通过
`sidebar.footer.action` 增加工作台、资料中心和创作者。首启模型输入、会话、工具、审批、插件与工作区继续由 Harness 提供。

产品组合不覆盖 `agent-default-model`。`joyhouse` provider 作为可选线路保留；没有配置网关时不影响其他模型。若用户在旧版本中手动保存过 JoyHouse 模型选择，升级不会擅自覆盖用户设置，请在模型选择器切回已配置的提供方。

未来若要拥有更完整的产品外框，可以通过 profile 组合接管 `root/layout`，但仍应承载官方 feature slots，而不是复制它们。Tauri 自己的 React 页面只负责安装、启动、恢复、更新和原生设置；运行后的产品内容继续放在 DSH Client 插件里。

## 发布边界

桌面自更新仓库在 Rust 编译期通过 `JOYHOUSE_RELEASE_REPO` 指定：

```bash
JOYHOUSE_RELEASE_REPO=https://github.com/<owner>/<joyhouse-repo> \
  corepack pnpm --filter @joyhouse/desktop tauri build
```

该值必须是 `https://github.com/owner/repo`。未配置时检查更新返回 `UPDATE_DISABLED`，不会退回旧桌面仓库或任意默认地址。

当前仍保留导入桌面的 Tauri identifier `io.github.hairyf.deepseek-harness-desktop`，目的是让已迁移用户继续读取原 AppData。发布新的独立安装轨道前，应设计一次显式的数据目录迁移，再在单独版本中更换 identifier。

根仓库只保留生效的 CI；从旧桌面导入、位于 `apps/desktop/.github` 的历史工作流已移除。签名、公证与目标 JoyHouse Release 仓库确定后，再从根目录建立新的发布工作流。

## 下一阶段

- 部署 JoyHouse 控制面与网关，并把生产 URL 固化进签名构建；
- 接入真实支付回调、订阅续费、撤销、用量计量和结算；
- 完成身份、已授权 Market 清单和权限变更确认闭环；
- 建立签名 channel manifest、整组 tuple receipt 与失败更新的原子回滚。
