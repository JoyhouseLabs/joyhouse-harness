# Joyhouse Life OS 资料同步

> 2026-11-12 起，生产环境改用 Joyhouse 云端的 PostgreSQL 服务（入口 `https://app.joyhouse.chat/library`）。本目录保留这份 SQLite 实现和协议测试作参考，不再是生产部署源。配套的网页资料中心源码在 `packages/joyhouse-library-web/src`。

独立的 Node + SQLite 服务，默认仅监听 `127.0.0.1:4410`。桌面默认本地保存；只有用户为当前资料库导入连接文件后，才上传 Markdown 和图片。标签与链接保存在 Markdown 中，在各端重新建立索引，不同步缓存、模型凭据、隐藏文件、Agent 配置或工具权限。

## 本地启动

使用 Node 22.19+（推荐项目使用的 Node 24），无需安装额外依赖。以下命令从仓库根目录运行；连接文件和数据库放在仓库外。

```sh
export JOYHOUSE_SYNC_DB="$HOME/.joyhouse-library-cloud/library.sqlite"
export JOYHOUSE_SYNC_PUBLIC_URL="http://127.0.0.1:4410"

# 同一 account + vault，多设备分别签发，便于分别撤销。
node services/library-sync/cli.mjs provision my-account personal laptop "$HOME/laptop.joyhouse-connection.json"
node services/library-sync/cli.mjs provision my-account personal desktop "$HOME/desktop.joyhouse-connection.json"
node services/library-sync/cli.mjs serve
```

在新版 Joyhouse Life OS 的「资料中心 → 云同步」导入对应连接文件。导入前提示会上传当前资料库；连接文件包含服务器地址、账号、云库和设备密钥，是敏感文件，请勿提交到 Git。另一台真实设备必须使用共同可达的 HTTPS 地址，不能用 `127.0.0.1`。

第一次连接会合并两端现有资料；同名不同内容保留冲突副本。开启后桌面运行期间每 30 秒重试；编辑区获得焦点时暂缓自动同步，可以点击「立即同步」。桌面关闭后不会运行。网络失败不会回滚本地保存；再次同步扫描相对基线的改动，因此无需内存任务队列。单次同步最长 120 秒，逐文件保存进度，下轮继续。

同步执行期间暂时锁定资料中心操作，以免远端文件替换与编辑器保存交错。已有脏草稿先保存，结束后重读当前笔记；恢复历史保存为 `.restored-<摘要>` 副本，不覆盖当前内容。`.conflict-<摘要>` 冲突副本会在下轮同步到其他设备。原路径删除会进入本地 `.trash`，云端保留删除记录和旧版本。

## 协议 v1

请求头 `Authorization: Bearer <设备 token>`，所有响应 `Cache-Control: no-store`，不提供重定向或公开附件链接。

| 请求 | 含义 |
| --- | --- |
| `GET /healthz` | 非敏感健康状态 |
| `GET /v1/vaults/:id/manifest` | 当前各路径 `{path,rev,hash}`，包含 hash=null 的删除记录 |
| `POST /v1/vaults/:id/commit` | `{path,baseRev,dataBase64}`；baseRev=0 表示新文件，dataBase64=null 表示删除 |
| `GET /v1/vaults/:id/version?path=...&rev=...` | 指定版本内容和 SHA-256 |
| `GET /v1/vaults/:id/history?path=...&before=...` | 最新 100 个版本；path 可空，before 为分页游标 |

写入在 SQLite 事务里比较当前 revision，冲突返回 409；已接受的相同内容重试不产生新版本。401 是凭据失效，413 是大小／额度限制，429 是速率限制。文件名使用保守的跨平台规则，不接受隐藏路径、软链接、路径穿越、大小写冲突或目录／文件路径重叠。历史保留上传成功的版本，不代表每次键盘输入都有云端备份。

## 验证

```sh
node --test scripts/library-sync.test.mjs
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --offline service::vault::sync

# 仅允许以 smoke- 开头的独立测试库，写入并删除一个探针文件。
node scripts/smoke-library-sync.mjs /secure/smoke.joyhouse-connection.json
```

自动测试覆盖完整 HTTP 路由处理器（进程内）、SQLite 持久化、账号隔离、撤销、版本分页、上传 CAS、删除、额度，以及 Rust 同步引擎的双文件夹编辑、离线、冲突和恢复。系统文件选择器和两台真实桌面的完整验收尚未完成；本地沙箱内直接执行 Rust HTTPS 验收会被网络限制阻止。
