# JoyHouse profile overlay

`cordis.patch.yml` 是尚未通过 bundle 安装 `@joyhouse/dsh-workbench` 时使用的直接 Loader overlay。它保留官方 Web UI，同时把默认模型切换到 `joyhouse` provider，并增加 JoyHouse 首启与工作台入口。

接入必须同时满足：

1. 使用 `upstream.json` 锁定的 DSH runtime；
2. 构建产品包，使 `lib/index.js` 与 `lib/client.js` 存在；
3. 让所选 profile 的依赖图可以解析 `@joyhouse/dsh-workbench`；
4. 应用 overlay 并启动标准 Web profile；
5. 验证 JoyHouse 付费首启、footer 入口、官方聊天和工具调用都能工作。

生产发行应优先把产品包作为 bundle dependency 安装。包内 `cordis.patch.yml` 拥有等价配置，使 Host、Client 与 profile 组合使用同一个产品版本。支付和 entitlement 访问由桌面 Rust 宿主完成，浏览器插件只读取公开状态。
