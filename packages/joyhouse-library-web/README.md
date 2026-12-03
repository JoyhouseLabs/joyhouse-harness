# Joyhouse Cloud 网页资料中心

同源、零外部依赖的简体中文网页客户端。由 `services/library-sync/web.mjs` 提供，直接访问 `https://cloud.joyhouse.chat`。

支持微信扫码登录、旧资料库显式绑定、资料库切换、桌面连接文件下载与设备撤销；保留设备文件登录。支持分类／全文搜索、基础 Markdown 与库内图片预览、版本历史、恢复副本、退出。桌面同步协议保持独立，网页不开放任意编辑。

使用 DOM 文本节点渲染笔记，禁用原始 HTML 与外部图片加载。适配窄屏和系统深色模式；凭据不进入 URL、localStorage 或 sessionStorage。详细权限与部署约定见 `services/library-sync/README.md`。

不需要前端构建。发布时必须携带整个 `src/`，静态资源路由为 `/web/app.mjs`、`/web/preview.mjs`、`/web/styles.css`。
