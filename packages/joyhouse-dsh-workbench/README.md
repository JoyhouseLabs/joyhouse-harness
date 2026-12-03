# @joyhouse/dsh-workbench

JoyHouse 在 DeepSeek Harness 中的产品包。一个版本同时提供：

- Host face：保留产品组合与 invariant 生命周期；
- Client face：通过官方 `settings.section` 注册可选托管模型设置，并通过
  `sidebar.footer.action` 注册 JoyHouse 工作台；
- bundle face：把 Host 与 Client row 作为 profile dependency 原子组合。

保留官方默认模型和个人 API Key 配置。用户主动选择托管服务并完成 JoyHouse 支付后，
Tauri 宿主确认权益并把模型 token 单向写入 DSH 凭证服务；Client 只接收
`configuration-required`、`needs-checkout`、`pending` 或 `active` 状态，不能读取
checkout 轮询密钥或模型 token。Agent 工作区继续复用官方会话、工具、审批和
workspace surfaces；Research 与 Growth 明确标记为规划中。

浏览器代码不直接访问 JoyHouse 控制面、不安装包、不执行 shell，也不保存长期凭证。
产品不注册首启拦截步骤。个人 API Key 直接使用官方模型输入页；未配置网关不阻塞本地使用。岛屿入口仅打开网页，不表示设备已配对。

该包必须从发布依赖独立构建，不能 import 或 link `upstream/deepseek-harness` 的 workspace 文件。桌面构建会把 `npm pack` 风格的确定性 tarball 和 SHA-256 写入产品资源。

资料中心已经拆为独立的 `@joyhouse/dsh-knowledge` 插件。工作台仅通过窗口内 `joyhouse:knowledge:open` 事件打开它，不打包 Markdown 渲染或文件读写实现。
