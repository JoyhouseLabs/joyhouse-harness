# Joyhouse 精选插件入口

Workbench 0.4.5 / Desktop Core 0.1.3。个人和企业托管档案在 Workbench 前挂载官方 `@deepseek-ai/dsh-experimental-plugin-market-bundle`，Workbench 的产品默认配置提供 `https://app.joyhouse.chat/plugins/index.json`。没有修改 Harness 源码，没有自动安装任何社区插件。

完整重启桌面后在「插件 → 发现」浏览，选择版本并通过官方确认安装。既有用户 profile/settings 的 indexes 覆盖产品默认，移除/更换索引不会被每次启动重写；原生插件管理仍负责安装、授权、重启和卸载。

社区包和必需依赖托管、版本/许可证/摘要、实际功能限制以及安装验证记录在 Joyhouse 的云端仓库，不在此公开。安装后模型服务另配；同时安装 Office 和专门 PPT 插件时，关闭 Office 的 enablePptTools，保留 Word/Excel。

验证：个人 pnpm check 通过（74 项脚本、16 项前端）；原生 product 相关 7 项测试通过。使用准确官方 0.2.2-rc.1 CLI 的独立 profile --dump-config 确认默认索引与原生市场行，追加用户 patch 后只保留用户索引。没有实际桌面视觉/点击或真实生图验收。
