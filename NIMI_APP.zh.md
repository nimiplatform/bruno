# Bruno

Bruno 是一款本地优先、原生适配 Git 协作的 API 客户端，支持探索、调试与测试 HTTP、GraphQL、gRPC 和 WebSocket 接口。所有集合均以纯文本 `.bru` 或 OpenCollection YAML 文件保存在本地文件夹中，方便版本管理与团队协作。

## 快速上手

1. 打开 Bruno，在侧边栏或工作区中新建或打开本地 API 集合。
2. 新建 HTTP、GraphQL、gRPC 或 WebSocket 请求，填写目标 URL 并直接发送，无浏览器 CORS 限制。
3. 点击顶部工具栏或集合栏中的 **AI Assistant**（星标图标），即可通过自然语言、cURL 或 OpenAPI 片段生成请求、编写 Bruno `test()` 与 `expect()` 断言脚本、解释 HTTP 响应与错误，或将响应体转换为 TypeScript、Zod 或 JSON Schema。
4. 点击 **Apply to Request** 将生成结果应用到当前请求，或审阅脚本差异并保存到本地 `.bru` 文件。

## AI 配置与登录说明

- 本地集合管理、接口请求、环境变量、脚本执行与 Git 工作流均可直接使用，无需登录 Nimi。
- **AI Assistant** 使用 Nimi Runtime 的 `assistant` 模型槽位。若在未连接或未选择模型时发送 AI 提示，Nimi Center 将按需打开，方便你连接并指定模型。

## 数据与存储

- **集合与环境变量**：以纯文本 `.bru` / YAML 文件保存在你选择的本地目录中。
- **应用状态**：偏好设置、Cookie、请求历史与本地 SQLite 搜索索引保存在 Nimi 分配的 Electron 配置目录中。
- **网络与隐私**：接口请求直接从本机发往你填写的目标地址；此 Nimi 适配版本已移除 PostHog 遥测，且默认在发送 AI 提示前对敏感变量与响应值进行脱敏。

## 限制

- 仅支持桌面端 `native` 载体，以提供完整的本地文件系统访问、Git 操作与无 CORS 限制的接口请求能力。
- 使用 AI 助手需在 Nimi Center 为 `assistant` 槽位配置可用的文本生成模型。

## 帮助与源码

- 适配仓库：https://github.com/nimiplatform/bruno
- 问题反馈：[Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- 上游项目：https://github.com/usebruno/bruno
