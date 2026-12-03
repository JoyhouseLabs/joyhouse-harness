# JoyHouse 付费控制面与模型网关

托管模型是可选扩展，通过「设置 → JoyHouse 托管模型（可选）」进入。默认沿用 Harness 官方模型配置，个人 API Key 由其凭证服务管理，不要求 JoyHouse 订阅或网关。选择托管服务后，网关使用服务端持有的上游凭证转发 OpenAI Chat Completions 兼容请求。

本仓库包含桌面客户端、协议与开发 mock；没有已经部署可用的生产控制面或模型网关。

## 数据流与信任边界

```text
DSH Client optional settings (iframe)
  │ 仅 status / checkout / sync，不含任何密钥
  ▼
JoyHouse Desktop (Tauri/Rust)
  ├─ POST /v1/desktop/checkouts ───────────────► JoyHouse Control Plane
  ├─ 系统浏览器打开 checkoutUrl ──────────────► Payment / Account UI
  ├─ GET checkout + 一次性 pollToken ─────────► Entitlement
  └─ gatewayToken ─► DSH credentials.set

DSH llm-pi-ai
  └─ Bearer gatewayToken ─► JoyHouse Model Gateway
                              ├─ 校验 token、套餐、模型、限额
                              ├─ 记录计量
                              └─ 使用服务端上游凭证转发到 DeepSeek
```

iframe 只能看到 provider、公开账户显示名、套餐和到期时间。`pollToken` 只保存在
桌面进程内存中，关闭应用后丢弃；`gatewayToken` 从控制面响应直接写入 DSH 的本地
凭证服务，不经过 iframe、桌面设置或日志。

## 构建配置

开发环境可以在启动时覆盖 URL；正式安装包必须在打包时固化生产 URL：

```bash
JOYHOUSE_CONTROL_PLANE_URL=https://account.joyhouse.example \
JOYHOUSE_GATEWAY_BASE_URL=https://gateway.joyhouse.example/v1 \
  corepack pnpm build
```

两个 URL 均允许带基础路径，但不允许 userinfo、query 或 fragment。生产只接受
HTTPS；HTTP 仅允许 `127.0.0.1`、`localhost` 和 IPv6 loopback。缺少任意 URL 时
可选设置显示服务未配置；仅 JoyHouse provider 使用不可达的 fail-closed 地址，不覆盖 Harness 默认模型。

## 控制面协议 v1

所有响应使用 JSON，禁止缓存。字段名为 camelCase。

### 创建支付会话

`POST {controlPlaneBase}/v1/desktop/checkouts`

请求：

```json
{
  "contractVersion": 1,
  "product": "joyhouse-desktop",
  "appVersion": "0.1.0",
  "provider": "joyhouse",
  "models": ["deepseek-chat", "deepseek-reasoner"]
}
```

成功响应：

```json
{
  "checkoutId": "opaque-public-id",
  "checkoutUrl": "https://account.joyhouse.example/checkout/opaque-public-id",
  "pollToken": "one-time-high-entropy-secret"
}
```

`checkoutUrl` 只能使用 HTTPS。`checkoutId` 会出现在浏览器 URL 中，因此绝不能
单独授权状态读取；`pollToken` 至少使用 256 位随机熵、短时有效，并且不能进入
支付 URL、重定向、分析事件或服务日志。创建接口需要限流和滥用防护。

### 查询并领取权益

`GET {controlPlaneBase}/v1/desktop/checkouts/{checkoutId}`

请求头：

```text
Authorization: Bearer <pollToken>
```

未支付：

```json
{ "status": "pending" }
```

支付完成：

```json
{
  "status": "active",
  "gatewayToken": "opaque-model-token",
  "account": { "displayName": "JoyHouse User" },
  "entitlement": {
    "plan": "Pro",
    "expiresAt": "2026-12-31T23:59:59Z"
  }
}
```

取消或过期返回 `{ "status": "cancelled" }` 或 `{ "status": "expired" }`。控制面
应把 `gatewayToken` 设计为可撤销、仅限 JoyHouse 模型网关和允许模型的 opaque
token；数据库只保存 token 哈希。支付 webhook 是权益事实来源，浏览器跳转不能
直接把状态标记为 active。

## 模型网关协议

DSH 请求：

```text
POST {gatewayBaseUrl}/chat/completions
Authorization: Bearer <gatewayToken>
Content-Type: application/json
```

网关需要兼容 OpenAI Chat Completions 的普通 JSON 与 SSE streaming，至少支持
`deepseek-chat` 和 `deepseek-reasoner`。每个请求必须重新校验 token 与当前套餐，
再执行模型白名单、速率限制、额度预占、上游转发、实际 token 计量和审计。上游
DeepSeek Key 只存在于网关服务端，不得返回桌面端。

建议错误语义：无效或撤销 token 返回 `401`，套餐无效/余额不足返回 `402`，限流
返回 `429`。网关应透传请求关联 id，但必须清除上游密钥、内部主机名和敏感响应头。

## 本地端到端测试

仓库自带的 mock 同时实现支付控制面和最小 Chat Completions 网关，不会真实扣款，
也不会访问 DeepSeek：

```bash
# 终端 1
corepack pnpm gateway:mock

# 终端 2
JOYHOUSE_CONTROL_PLANE_URL=http://127.0.0.1:4400 \
JOYHOUSE_GATEWAY_BASE_URL=http://127.0.0.1:4400/v1 \
  corepack pnpm desktop:dev
```

进入可选托管模型设置，打开模拟支付页并点击“完成模拟支付”。桌面设置最多约 3 秒后显示已激活；在模型选择器中主动选择 JoyHouse Gateway，再新建对话应返回“JoyHouse 本地网关链路已连通”。如需重新测试，停止桌面开发
进程并删除 debug 数据中的该测试凭证，或在官方模型设置中取消对应凭证。

mock 只用于 loopback 开发，不包含真实身份、支付 webhook、数据库、计费或上游
DeepSeek 转发，不得部署为生产服务。
