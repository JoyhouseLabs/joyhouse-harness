# Tauri 托管运行时契约

原 `deepseek-harness-desktop` 历史已导入 `apps/desktop`，但 JoyHouse 根仓库是现在唯一的产品事实源。本文件记录 Tauri 与 DSH 的实际边界，而不是未来迁移设想。

## 发行 tuple

每个 JoyHouse 桌面版本拥有一组不可拆分的兼容输入：

```text
desktop version
├── DSH runtime package version
├── runtime Release tag + tag commit
├── current-platform runtime asset SHA-256
├── upstream source repository + commit (audit input)
├── @joyhouse/dsh-workbench version + tarball SHA-256
├── managed joyhouse profile schema + ordered bundles
└── JoyHouse gateway contract + control-plane/gateway base URLs
```

`scripts/stage-desktop-resources.mjs` 把已批准的 tuple 投影为桌面资源。Rust 启动链读取并验证该 manifest，不能从 npm 版本、GitHub 最新 Release 或本地任意 core 猜测兼容关系。

## 当前实现

| 区域 | 已实现契约 |
| --- | --- |
| `config/product.rs` | 定位内嵌资源，校验 schema/source/runtime/release/plugin/gateway，拒绝路径穿越、非法生产 URL 并验证 tarball SHA-256 |
| `service/product.rs` | 互斥、幂等地创建/修复托管 profile，安装验证后的 tarball，校验 bundle 顺序、包版本和构建入口 |
| `service/download` | 对 JoyHouse 使用 manifest 中精确 Release URL 与 digest，不查询 newest/latest |
| `service/core/source.rs` | `joyhouse` profile 强制使用应用管理 core；兼容/自建 profile 保留显式 local core 行为 |
| `service/profile` | 默认 profile 为 `joyhouse`，`joyhouse` 与官方 `web` 都受保护，用户 profile 继续使用官方 Web 模板 |
| `service/workflow` | spawn 前完成产品校验与自愈；版本或文件不一致时明确失败，不静默运行混合 tuple |
| `service/gateway.rs` | 在 Rust 侧创建/轮询支付会话，把短期轮询凭证留在进程内，并把模型 token 直接写入 DSH credential service |
| `bridge/gateway.rs` | 只向受信任的 JoyHouse iframe 暴露公开状态、开始结账和同步三项窄命令；不返回任何 token |
| `service/update` | 桌面自更新只接受编译期 `JOYHOUSE_RELEASE_REPO`，未配置时关闭，不继承旧桌面仓库 |

旧用户首次进入产品版本时，只创建并选择新的托管 profile；原 `web` profile 和用户自建 profile 保留。迁移完成标记为一次性设置，避免每次启动覆盖用户后续选择。

## 托管 profile 安装顺序

1. 校验应用与 product manifest 的版本契约；
2. 安装并验证当前平台固定 DSH runtime；
3. 创建 `$DSH_HOME/profiles/joyhouse` scaffold；
4. 把已验证的 JoyHouse tarball stage 到 AppData；
5. 使用内嵌 pnpm 在该 profile 的独立 store 中安装产品包；
6. 校验 package version、`lib/index.js`、`lib/client.js`、`cordis.patch.yml` 与 bundle 顺序；
7. 仅在全部通过后启动 `dsh --profile joyhouse`。

生产安装不把 Loader row 粘贴到用户 patch。该 row 由包内 `dsh.bundle.patch` 拥有，使安装、检查和未来回滚能以产品包为原子边界。

## Stable 与兼容模式

- `joyhouse`：产品托管，固定 app core，启动时可自愈；
- `web`：官方兼容 profile，不含 JoyHouse bundle；
- 用户 profile：不在桌面升级时重写，可显式使用本地 core；
- 开发期源码：只作为审计和兼容开发输入，不从 submodule 直接运行 stable 产品。

## 完成度

已由自动化覆盖：

- clean install 的托管 profile 构建与选择；
- 精确 runtime 与产品资源的版本/摘要校验；
- product profile 漂移后的修复；
- 非法 tarball 名称、缺失入口与摘要不一致的拒绝；
- offline 条件下使用已验证 tuple，不访问 `latest`；
- `web` 和用户 profile 不被产品迁移重写；
- 支付会话 pending/active 状态、一次性轮询凭证、模型凭证写入及公开状态脱敏；
- 本地 mock 的支付激活、鉴权与 OpenAI Chat Completions JSON/SSE 链路。

仍未完成、不能假装已经具备：

- 含签名与 channel 的远端 release manifest；
- runtime、产品 tarball、profile selection 和 receipt 的跨进程原子回滚；
- 独立 Tauri identifier 的 AppData 迁移；
- 可部署的 JoyHouse Cloud 身份服务、真实支付 webhook、订阅/结算和模型网关；
- Market 安装授权。

桌面端的 entitlement 激活契约和本地端到端 mock 已完成，但它们不等于生产控制面。
生产服务上线前不能把 mock 地址写入发行包。源码回滚以 revert 整个升级提交为单位；
桌面 Stable 发布必须保留上一组已验证安装包与 tuple。
