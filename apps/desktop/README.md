# JoyHouse Desktop

本目录是 JoyHouse 的 Tauri 2 桌面应用。它由旧 `deepseek-harness-desktop` 历史导入，因此保留原作者的 Git 历史、许可证与平台兼容实现；产品构建、运行时 pin 和发布事实源已迁移到仓库根目录。

请从根目录运行：

```bash
corepack pnpm desktop:dev
corepack pnpm check
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

架构、上游升级和发布边界见根目录 [README](../../README.md)、[Tauri 托管契约](../../docs/tauri-integration.md) 与 [上游升级作业手册](../../docs/upstream-update.md)。不要在此目录恢复独立 lockfile、`.github` 工作流或未锁定的 DSH 更新逻辑。

资料中心默认本地保存；可导入每设备连接文件，按资料库启用云同步、冲突副本和云端历史恢复。服务需独立部署，详见 [同步服务](../../services/library-sync/README.md)。
