# 自定义用量监控

配置多个自定义网关的接口、密钥、用量公式与重置规则，直接接入 Paseo 原生用量面板展示。

## 核心能力

- **多策略管理**：在同一配置页中创建、编辑、启停、排序、克隆、导入导出多条自定义网关用量监控策略，每条策略独立注册为一条 Paseo 原生 `UsageSource`（ID 为 `custom-usage.<策略ID>`）。
- **自定义名称与矢量图标**：内置 20 个单色矢量 SVG 图标（`assets/usage-icons/*.svg`，自动适配明暗主题），与策略名称一同展示在 Paseo 原生用量卡片及侧边栏摘要中。
- **灵活的网关请求配置**：
  - 支持 `GET` / `POST`、Bearer Token / 自定义请求头 / URL Query 参数 / 无鉴权、自定义请求头列表与超时设置（1–18 秒）。
  - 支持在 URL、请求头与请求体中使用动态模板变量：`{{today}}`、`{{tomorrow}}`、`{{monthStart}}`、`{{monthEnd}}`、`{{timestamp}}`、`{{key}}`。
  - 支持可选「附加第二请求（`res2`）」，便于联合请求两个接口（如 OpenAI 兼容中转的 `subscription` + `usage`）。
- **安全表达式公式引擎**：
  - 纯 TypeScript 递归下降解析求值，不使用 `eval` 或 `new Function`，阻止原型链访问。
  - 支持嵌套字段、数组索引、可选链（`?.`）、空值回退（`??`）、四则与比较运算、三元条件及常用函数：`pct`、`num`、`round`、`floor`、`ceil`、`abs`、`min`、`max`、`clamp`、`sum`、`len`、`find`、`coalesce`、`format`、`str`、`lower`、`upper`、`now`。
  - 进度条窗口支持四种计算模式：「已用量 ÷ 总额度」「剩余量 ÷ 总额度」「直接读取百分比」「自定义百分比公式」，同时支持数值余额（`usd` / `credits` / `requests` / `tokens`）与附加明细行。
- **丰富的重置算法**：
  - 不自动重置、每日定点、每周定点、每月定点（月末自动按当月最大天数夹逼）、固定滚动窗口（如 5 小时/24 小时，自动计算 `durationSeconds` 供 Paseo 原生 Pace 预测）、响应字段解析（ISO 时间 / Unix 秒 / Unix 毫秒 / 剩余秒数）以及自定义重置公式。
  - 支持 `UTC`、`local`、IANA 时区（如 `Asia/Shanghai`）及固定偏移（如 `UTC+8`）。
- **配置体验优化**：
  - **8 套内置常用网关模板**：OpenRouter、NewAPI/OneAPI 令牌、NewAPI/OneAPI 账户、DeepSeek、SiliconFlow 硅基流动、Moonshot/Kimi、OpenAI 兼容双接口中转及空白自定义模板。
  - **在线连接测试 & 样例 JSON 离线调试**：发送真实请求或粘贴样例 JSON，实时渲染 Paseo 原生样式用量卡片预览与计算诊断。
  - **响应字段拾取器**：自动拍平响应 JSON 路径与数值，支持搜索与「仅看数值」，点按一键复制或直接填入当前激活的公式输入框。
  - **脱敏导入导出**：导出自动剥离 API Key 与常见敏感请求头，导入自动去重策略 ID。

## 生效方式与数据访问

- **默认关闭**：新增功能默认关闭；关闭状态下仍可进入配置页编辑、离线调试与测试连接，且不会向 Paseo 原生用量面板暴露任何账户。
- **即时生效 vs 需重载插件**：
  - 修改接口地址、API Key、自定义请求头、公式、重置规则、附加请求或单条策略启停开关，保存后将于下次刷新用量时**立即生效**。
  - 因 Paseo 0.22.1 仍在插件启动时固定 `UsageSource` 目录与图标，新增/删除策略、修改策略名称、图标或刷新模式后，配置页顶部会列出待同步项，请在「功能集」点击「重新加载」生效。
- **凭据与文件存储**：
  - 策略与 API Key 保存在宿主本地 `$PASEO_HOME/zeonest/custom-usage-monitor/strategies.json`（默认 `~/.paseo/zeonest/custom-usage-monitor/strategies.json`），目录权限 `0700`、文件权限 `0600`，通过临时文件原子替换写入。
  - API Key 绝不写入 Paseo 公共设置文档、绝不放入 `UsageAccount.input`、绝不输出到日志，并在错误提示中自动脱敏。
- **网络访问**：仅在用户手动点击「测试连接」或功能启用后 Paseo 执行用量刷新时，向用户配置的网关接口发起 HTTP/HTTPS 请求；遵循 Paseo 宿主的全局「检查用量」开关。

## 验证

```bash
npm test -- custom-usage-monitor
npm run check
npm pack --dry-run --ignore-scripts
```
