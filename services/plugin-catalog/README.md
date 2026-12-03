# Joyhouse 插件目录与只读包服务

M0 中用于验证插件发布制品、官方索引和实际安装的 TypeScript 原型。**生产分发已转入 Joyhouse 的云端服务（不在此仓库）**，2026-11-12 上线：`https://app.joyhouse.chat/plugins/index.json`（cloud 域名同路径也可访问）。本目录保留资格测试原型；以下“尚未部署”等描述属于此前原型阶段，不代表当前云端发布状态。没有发布写接口、私有插件授权或安装权限管理。

## 已实现

- 从公开资料中心 v0.5.0 Release 读取预构建包，先验证大小和 SHA-256，再只读检查 manifest、入口、Cordis patch、许可、双语信息及精确 runtime peers。加载制品不会执行插件或 lifecycle scripts。
- `catalog.ts` / `handler.ts`：下载目录与 GET/HEAD API，公开元数据不包含个人数据或 private 产品包。支持 ETag/304，未知路径返回 404，写操作返回 405。
- `registry.ts`：自有的只读 npm 协议服务，提供固定版本 metadata、内容摘要寻址的 `.tgz`、SHA-512 integrity 和官方 format-1 安装索引。**不向 npmjs 发布、不代理未知包、不复制官方安装器**。
- 官方 Harness 读取索引后，仍通过原生插件管理器安装和加载。服务只分发审核过的资料中心制品，不授予资料、模型或工具使用权限。

两个入口有不同用途：`catalog:build` 仍输出下载目录与空安装索引，因为尚无已部署的安装服务；`createRegistry` 则针对明确的服务 origin 生成一个可安装条目与包响应。不要把 CI 的临时 loopback 地址写入产品配置。

## 构建与检查

按仓库 frozen lock 安装开发依赖后执行：

```sh
pnpm catalog:check
```

包含严格 TS 类型检查与 7 项测试：制品篡改、private/未编译包、runtime 不匹配、索引格式、限定路径、只读请求、响应摘要和发布快照不可变性。

从 [v0.5.0 Release](https://github.com/JoyhouseLabs/joyhouse-dsh-knowledge/releases/tag/v0.5.0) 下载 `joyhouse-dsh-knowledge-0.5.0.tgz`，然后：

```sh
pnpm catalog:build /absolute/path/joyhouse-dsh-knowledge-0.5.0.tgz /absolute/path/catalog-preview
```

审核制品：204,743 字节，SHA-256 `1446bf2917e25329cf8779625818539de025e085b42ff8b393a4c22dd4f1c3f8`。摘要校验不是签名透明日志或可重复构建证明；正式签名、发布审计和存储不可变性仍由后续发布服务负责。

## 只读 npm 协议

`loadKnowledgeArtifact` 验证制品后，可把 `createRegistry(..., { origin: 'https://实际服务域名' }).fetch` 挂到可信 HTTP 控制面。这里是集成接口说明，尚无可公开使用的部署地址。

| 路径 | 用途 |
| --- | --- |
| `/plugins/index.json` | 官方 format-1 索引，固定 `@joyhouse/dsh-knowledge@0.5.0` 与 Harness `0.2.2-rc.1` |
| `/registry/@joyhouse%2Fdsh-knowledge` | npm packument；也接受未编码的包名路径 |
| `/registry/@joyhouse%2Fdsh-knowledge/0.5.0` | 固定版本 manifest |
| `/registry/artifacts/<SHA-256>.tgz` | 同源、不可变的已验证制品 |

生产 origin 必须为 HTTPS 根地址，不能含凭据、查询或片段。仅测试可显式允许 `127.0.0.1` HTTP。所有其他包返回 404，服务不是通用 npm 镜像。官方基础依赖仍来自原有来源。

官方 format-1 不接受 tarball source；本实现将同一预构建包通过 npm 协议提供，索引声明 `source.type: npm` 和自有 registry。Git 源不含编译目录，因此没有把它伪装成可直接安装的来源。

## 原版 Harness 集成资格验证

GitHub Actions：`.github/workflows/plugin-registry.yml`。脚本 `scripts/qualify-plugin-registry.mjs` 使用精确官方 CLI `0.2.2-rc.1`、全新临时 `DSH_HOME` 和合成资料库，依次验证：

1. 官方索引解析并生成安装目标；实际请求自有 metadata 与 tarball。
2. 安装固定版本，确认 profile composition；启动原版 Web，通过官方认证交换访问插件 RPC，匿名请求被拒绝。
3. 写入合成笔记；卸载后确认包和 profile 注册均已移除，笔记摘要不变。
4. 重装同一版本并再次启动、访问插件，确认笔记保留。

安装和卸载都禁用 lifecycle scripts；生成的报告不包含用户资料、认证 URL 或 Cookie。本机监听端口受环境限制，真实 HTTP 集成以 CI 报告为准。

同版本重装不是跨版本回滚证明。尚未覆盖：公网部署、发现页 UI 点击、macOS/Windows 桌面安装、版本升级/降级、私有团队权限、签名、国内 OSS/CDN、离线设备回执与云节点执行。不得根据这项验证宣称完整市场或迁移已经上线。

7 项本地检查及审核发布包构建也已通过；静态输出仍为 `verifiedDownloads=1`、`officialInstallEntries=0`。
