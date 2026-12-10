---
feature: pi-settings
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# Pi 设置 规格契约

## 领域术语与边界

### 核心术语

- **配置范围（Scope）**：
  - **全局范围（Global）**：`scope = {}`，落点为宿主偏好覆盖后的有效 `<agentDir>`（默认 `$PI_CODING_AGENT_DIR` 或 `~/.pi/agent`）。
  - **项目范围（Project）**：`scope = { workspaceId }`，由服务端反查 Paseo 未归档工作区真实目录并锁定 `<workspaceDir>/.pi`，严禁客户端直传磁盘路径。
- **二阶段变更计划（Change Plan）**：所有配置、技能与托管包修改均经历 `prepare*`（只读预检、SHA-256 修订核验、生成 unified diff 与 20 分钟单次 `UUID token`，待决池上限 `8` 个）→ `commitChanges`（持跨进程锁二次复核修订、同目录原子落盘、失败逆序回滚）或 `discardChanges`。
- **双层凭据模型**：
  - **托管凭据**：OAuth 订阅与内置供应商 API Key，隔离存储于全局 `<agentDir>/auth.json` 且服务端零明文回传。
  - **自定义配置凭据**：用户在 `models.json` / `mcp.json` 编辑的自定义端点密钥或 `${ENV_VAR}` 字面量，原文传输辅以前端遮罩与粘贴明文告警。
- **三类插件资源**：`Pi 内置扩展`、`独立扩展`（`extensions/` 与 `settings.extensions`，仅限只读预览）与 `托管包`（`<base>/{npm,git}` 下经隔离暂存安装、支持整包启停筛选规则的 Pi 包）。

### 职责范围（Scope）

- 在侧边栏与全局命令中心提供图形化面板，按全局/项目范围管理 Pi `settings.json`、`models.json`（仅全局）、`mcp.json`、`SKILL.md` 技能及 `npm`/`git` 托管包；支持 MCP 多来源智能粘贴导入、分段式 Code Mode 暴露规则、上游 `/models` 发现、连通性测试及 OAuth / 内置 API Key 凭据管理。
- 通过 Paseo 原生宿主设置 `zeonest-pi-settings` 维护各宿主独立的插件偏好（`agentDir`、`piExecutable`、`confirmDiff`）。

### 非目标（Non-Goals）

- 不允许在项目级读写 `models.json`、`auth.json`、`models-store.json` 或发起 OAuth、内置 API Key、模型连通性与 MCP 探测。
- 不修改非技能类代码文件（拒绝写入 `extension`、`prompt`、`theme` 源码）。
- 不修改 Paseo daemon 启动 Pi 会话时的进程环境变量，保存后不自动重启 daemon 或中断运行中的 Pi 会话。
- 不将 `@earendil-works/pi-coding-agent` 打包进插件 bundle，不在包暂存或探测阶段执行第三方 npm 生命周期脚本或本地 Git hooks。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`（受壳开关控制）**：注册主屏幕 `pi-settings-page`、侧边栏顶部项 `pi-settings-sidebar`（收口于壳折叠卷轴区）及全局命令 `pi-settings-open`。
- **`client/settings.tsx`（始终可用）**：导出原生配置页 `pi-settings-settings`，复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`）管理宿主偏好，仅调用 `readPreferences` 获取默认目录提示。
- **`server/settings.ts`（无 `server/index.ts` 与 `server/rpc.ts`）**：在壳读取开关前同步调用 `registerSettings(piHostPreferences)` 并声明全部 22 个 RPC（含历史保留的 `zeonest.pi-settings.subscriptions`）。`PiSettingsService` 采用闭包惰性单例，首次 RPC 调用前零磁盘 IO、零定时器与子进程；插件 teardown 时置 `closed = true` 并调用 `service.dispose()` 清理 `60s` 过期计划定时器与在途订阅 worker。*（现行边界与已确认收敛方向：服务端目前未校验子功能 `enabled` 开关，关闭态下 22 个 RPC 仍可响应；已确认后续 L1 收敛时仅将 `readPreferences` 留在 `server/settings.ts`，把主页面专属的 20 个业务 RPC 按 ADR-0002 拆入 `server/rpc.ts` + `server/index.ts` 增加未启用拒绝守卫，并清理前端零引用的 `subscriptions` RPC。）*

### 状态与持久化矩阵

| 存储项 | 允许范围 | 格式、权限与边界契约 |
| --- | --- | --- |
| `zeonest-pi-settings`（Paseo 宿主设置） | 当前 Paseo 宿主（`scope: "host"`, `v1`） | `{}` 解析为 `{ agentDir: "", piExecutable: "pi", confirmDiff: true }`；多宿主隔离，不写 `~/.pi/agent` |
| `settings.json` | 全局 `<agentDir>/` + 项目 `.pi/` | JSON/JSONC（`<= 1 MiB` 合法 UTF-8 无 NUL），`jsonc-parser` 局部补丁；全局强制 `0o600` |
| `models.json` | **严格仅限全局** `<agentDir>/` | JSON/JSONC，强制 `0o600`；项目级写入请求在前后端双层抛错拦截 |
| `mcp.json` | 全局 `<agentDir>/` + 项目 `.pi/` | **严格标准 JSON**（禁注释/BOM/尾逗号）；全局必含互斥的 `command` 或 `url`，项目级允许纯状态/暴露规则覆盖条目 |
| `auth.json` / `models-store.json` | **严格仅限全局** `<agentDir>/` | 绝不进快照文档；仅由独立 Node IPC worker 加载宿主 Pi SDK `1.5.0+` `ModelRuntime` 读写并 `flush()` + `settleCredentialWrites()` |
| `<agentDir>/zeonest-pi-settings.json` | 全局 `<agentDir>/` | 强制 `0o600`；宿主设置可用时**仅在停用托管包时按需读写 `packageBackups`** |
| `SKILL.md` 技能文件 | 全局 + 项目已发现白名单 | YAML `maxAliasCount: 50` 局部更新 `disable-model-invocation` 或正文 |
| `{npm,git}/` 托管包目录 | 全局 `<agentDir>/` + 项目 `.pi/` | 先在 `tmpdir()/zeonest-pi-stage-*` 隔离执行 `pi` CLI，确认 diff 后原子晋升替换目标树 |

### 界面与交互约束

- 宽屏采用顶栏范围切换 + 左侧分组导航 + 右侧详情 + 底部固定操作栏；compact 切换为列表/详情两级返回导航；跨分区切换保留未保存草稿，单次总 diff 文本上限 `2,000,000` 字符。
- 供应商图标经 `ProviderBadgeIcon` 映射 Paseo 原生 `ProviderIcon`（未知/网关/本地端点固定尺寸回退 Lucide 图标防塌陷）；配置告警默认折叠限高；自定义密钥字段默认 `secureTextEntry`，`DiffModal` 默认折叠完整 diff 防屏幕共享泄密。

### 公开测试接缝（Test Seams）

- **服务端事务与隔离 Worker 接缝**：通过 `PiSettingsService`、`contributeSettings` 与假 Pi SDK 包目录在临时文件系统中测试 `prepare → commit` 原子事务、并发 revision 冲突、软链拦截、包暂存回滚及 IPC 订阅 worker 状态机。
- **真实宿主 Pi CLI 可选契约接缝**：当显式注入环境变量 `ZEONEST_PI_CLI` 时，通过 `inspect-cli.test.ts`、`package-cli.test.ts` 与 `subscriptions.test.ts` 对接真实 Pi CLI / SDK 与本地 mock HTTP 服务验证无回归（默认 `npm test` 自动跳过以保持离线确定性）。
- **客户端双屏与纯协议转换接缝**：通过 `PiSettingsPage`、`PiPluginPreferences`（`kit/client`）及 `shared/{config,mcp-import,management}` 测试跨分区草稿保留、Diff 确认弹窗、供应商图标映射与第三方 MCP 粘贴转义。

## 核心不变量

- **全局与项目范围硬隔离**：项目范围仅接受宿主未归档工作区的 `workspaceId`，`models.json`、`auth.json`、OAuth 订阅、内置 API Key、模型连通测试与 MCP 探测严格锁定全局 `<agentDir>`；任何项目级写 `models.json` 的请求必须拒绝（验证：[service.test.ts](../tests/service.test.ts)、[config.test.ts](../tests/config.test.ts)、[registration.test.ts](../tests/registration.test.ts)）。
- **符号链接边界与防 TOCTOU 二次复核**：读写任何配置、技能或晋升包目录前，必须经 `realpath` 校验目标位于有效 `<agentDir>` 或 `<workspaceDir>/.pi` 内，拒绝悬空软链及逃逸出授权根的 `.pi`、配置文件或包内软链，并在实际落盘与目录晋升前执行 `revalidate` 复核真实路径未漂移（验证：[service.test.ts](../tests/service.test.ts)、[config.test.ts](../tests/config.test.ts)）。
- **资源哈希白名单与非技能代码只读**：`readResource` 与 `prepareResource` 仅接受当前范围 `discover()` 已枚举的 SHA-256 资源 ID，且严格只允许修改 `kind === "skill"` 文件，严禁写入扩展、提示词或主题代码（验证：[service.test.ts](../tests/service.test.ts)、[config.test.ts](../tests/config.test.ts)）。
- **无损局部补丁与 Diff 确认门禁**：结构化表单编辑必须保留原 JSONC 注释、换行缩进与未触碰的未知字段；`prepare*` 阶段严禁修改正式文件，且只要当前已生效 `confirmDiff === true`（含当次把 `confirmDiff` 改为 `false` 的提交），未传 `confirmed: true` 一律拒绝落盘（验证：[config.test.ts](../tests/config.test.ts)、[service.test.ts](../tests/service.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **字节哈希乐观锁、同目录原子写入与逆序回滚**：修订号统一基于原始字节 SHA-256（包目录基于受限目录树内容哈希，不依赖 `mtime`）；`commitChanges` 按真实路径排序获取跨进程排他锁（遇锁失败不抢占），持锁后二次核验全部编辑目标与守卫文件 revision，以同目录 `.zeonest-write-*` 临时文件 + `rename`（全局强制 `0o600`）原子替换，多步提交中途失败立即逆序回滚已写文件与包备份（验证：[service.test.ts](../tests/service.test.ts)）。
- **`auth.json` 零明文回传与凭据类型互斥**：`auth.json` 绝不进入快照文档或向前端回传任何 token / API Key 明文（仅回传布尔连接态与来源元数据），前端密钥框保持空白单向提交；worker 写删凭据时强制保护 OAuth 与内置 API Key 互斥，禁止跨类型覆盖或误删（验证：[subscriptions.test.ts](../tests/subscriptions.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **隔离 Worker 凭据托管与强杀兜底**：订阅 worker 必须以 `shell: false` 独立 `spawn` Node 进程校验并按需加载宿主 Pi SDK（`projectTrusted: false`，清空 `NODE_OPTIONS`），超时或取消 750ms 后强杀进程组并清理临时目录，OAuth 授权链接仅放行无账密 `https:` URL（验证：[subscriptions.test.ts](../tests/subscriptions.test.ts)）。
- **外部 CLI 探测沙箱与网络禁重定向护栏**：模型连通测试必须先核验目标存在于 `--list-models` 并附带 8 项 `--no-*` 隔离标志；MCP 探测必须使用仅含单台已保存服务器的空临时 `agentDir`；托管包暂存双重强制 `--ignore-scripts` 与 `GIT_TERMINAL_PROMPT=0`；上游 `/models` 与包元数据请求一律 `redirect: "error"` 且限流 `2 MiB`（验证：[service.test.ts](../tests/service.test.ts)、[management.test.ts](../tests/management.test.ts)、[inspect-cli.test.ts](../tests/inspect-cli.test.ts)、[package-cli.test.ts](../tests/package-cli.test.ts)）。
- **第三方 MCP 粘贴转义与明文告警**：多来源 MCP 粘贴导入必须默认转义非 Pi 语法的 `$` 与 `!command` 动态执行片段，并自动标记疑似明文密钥引导改为环境变量引用（验证：[mcp-import.test.ts](../tests/mcp-import.test.ts)）。
- **供应商图标稳定映射与宿主偏好冲突保护**：供应商图标支持大小写/别名归一化及未知端点固定尺寸回退；宿主配置页复用 `kit/client` 严格检查 `save()` 布尔返回值、保护未保存 revision 冲突且支持从 `{}` 解析默认值（验证：[provider-icon.test.ts](../tests/provider-icon.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **同步注册与卸载后拒绝调用**：`server/settings.ts` 同步完成 `registerSettings` 与 22 个 RPC 声明，执行 teardown 后立即拒绝一切后续 RPC 请求并过滤已归档工作区（验证：[registration.test.ts](../tests/registration.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 采用 `jsonc-parser` 局部文本补丁 + 基于字节 SHA-256 的 `prepare → commit` 二阶段同目录原子写入与逆序回滚 | 否决 `JSON.parse` 后全量序列化覆写或用 `mtime` 判重：全量覆写会抹除用户 JSONC 注释与未知字段，`mtime` 在毫秒级并发写下易漏判冲突 | 无（核心数据安全底线） |
| 2026-11-20 | 用独立 Node IPC 子进程按需加载宿主 Pi SDK `ModelRuntime` 托管 `auth.json`，而对 `models.json` / `mcp.json` 保持原文回传 + 前端遮罩 | 否决将 Pi SDK 打包进插件 bundle（体积大且易与宿主本地 Pi 版本及 OAuth 协议脱节）；否决对 `models.json` / `mcp.json` 服务端占位符脱敏（会阻断原始 JSON 编辑与 `${ENV_VAR}` 校对并诱发占位符误写回磁盘） | 待 Pi CLI 提供官方无副作用 JSON 凭据子命令后重评 worker |
| 2026-12-04 | 将宿主路径与 diff 开关迁入 Paseo 原生 `defineSettings("zeonest-pi-settings")`，磁盘 `<agentDir>/zeonest-pi-settings.json` 仅按需存 `packageBackups` | 否决把插件偏好全写进 `~/.pi/agent/`：会导致日常宿主与独立预览宿主互相污染目录覆盖设置，且仅浏览即在用户目录残留文件 | 无 |
| 2026-12-04 | 全部 22 个 RPC 留在 `server/settings.ts` 同步注册并惰性实例化 `PiSettingsService`（保留旧 `subscriptions` RPC） | 否决启动即扫描磁盘（避免未打开功能时的后台 IO）；主页面专属的 20 个业务 RPC 未按 ADR-0002 拆入 `server/rpc.ts` 加启用守卫属首版“纯配置服务”演进遗留 | 已于 2026-12-10 拍板确认排期 L1 收敛：将主页面 20 个业务 RPC 拆入 `server/rpc.ts` + `server/index.ts` 增加未启用拒绝守卫，并移除未引用的 `subscriptions` RPC |
| 2026-12-05 | 用静态映射表 + 固定尺寸 `ProviderBadgeIcon` 桥接 Paseo 原生 `ProviderIcon` | 否决拉取远程 favicon 或裸用 `ProviderIcon`：远程图标有隐私与离线空白问题，未知供应商缺少固定尺寸回退会导致宽窄屏对齐塌陷 | Paseo SDK 扩充内置 `ProviderIcon` 目录时同步增补映射 |
