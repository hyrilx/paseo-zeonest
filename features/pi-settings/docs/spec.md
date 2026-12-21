---
feature: pi-settings
status: active
sdkBaseline: 0.22.1
updated: 2026-12-21
---

# Pi 设置 规格契约

## 领域术语与边界

### 核心术语

- **配置范围（Scope）**：
  - **全局范围（Global）**：`scope = {}`，落点为宿主偏好覆盖后的有效 `<agentDir>`（默认 `$PI_CODING_AGENT_DIR` 或 `~/.pi/agent`）。
  - **项目范围（Project）**：`scope = { workspaceId }`，由服务端反查 Paseo 未归档工作区真实目录并锁定 `<workspaceDir>/.pi`，严禁客户端直传磁盘路径。
- **二阶段变更计划（Change Plan）**：所有配置、技能与托管包修改均经历 `prepare*`（只读预检、SHA-256 修订核验、生成 unified diff 与 20 分钟单次 `UUID token`，待决池上限 `8` 个）→ `commitChanges`（持跨进程锁二次复核修订、同目录原子落盘、失败逆序回滚）或 `discardChanges`。
- **双层凭据模型**：
  - **托管凭据**：OAuth 订阅与内置供应商 API Key（含 `llama.cpp` 路由地址与可选密钥），隔离存储于全局 `<agentDir>/auth.json` 且服务端零明文回传。
  - **自定义配置凭据**：用户在 `models.json` / `mcp.json` 编辑的自定义端点密钥或 `${ENV_VAR}` 字面量，原文传输辅以前端遮罩与粘贴明文告警。
- **三类插件资源与筛选备份（`packageBackups`）**：插件按 `Pi 内置扩展`（`builtin:*`）、`独立扩展`（非包归属 `extensions/` 与 `settings.extensions`，源码只读）和 `托管包`（`<base>/{npm,git}`，聚合包内 `extensions/skills/prompts/themes` 计数与 `relativePath` 明细）三分展示防同名 `index.js` 刷屏；因 Pi 原生停用整包需将四类资源筛选置为空数组 `[]`，停用前须按 `SHA-256("<settingsRealPath>\0<source>")` 备份原包声明至 `packageBackups` 以便重启用无损还原。

### 职责范围（Scope）

- 在侧边栏与全局命令中心提供五分区（`常规 | 模型 | 技能 | 插件 | MCP`）面板，按全局/项目范围管理 Pi `settings.json`、`models.json`（仅全局）、`mcp.json`、`SKILL.md` 技能及 `npm`/`git` 托管包；支持运行时目录自动加载、`enabledModels` 失效规则清理、上游 `/models` 发现、`skills.sh` 检索、MCP 多来源智能粘贴、分段式 Code Mode 规则、连通性探测及托管凭据管理。
- 通过 Paseo 原生宿主设置 `zeonest-pi-settings` 独立维护当前宿主的插件自身偏好（`agentDir`、`piExecutable`、`confirmDiff`），与 Pi 业务面板严格分离、互不混杂。

### 非目标（Non-Goals）

- 不允许在项目级读写 `models.json`、`auth.json`、`models-store.json` 或发起 OAuth、内置 API Key、模型连通性与 MCP 探测。
- 不修改非技能类代码文件（拒绝写入 `extension`、`prompt`、`theme` 源码），不篡改 Pi 项目信任状态（`projectTrusted`）。
- 不引入 `agegr/pi-web` 自有的 `Agents` 子代理 Profile/调度运行时与会话工作台，不代管 `mcp-auth.json`（MCP OAuth 登录交由宿主 Pi CLI/TUI），不直接调用独立 `skills` CLI 维护技能 lock。
- 不修改 Paseo daemon 启动 Pi 会话时的进程环境变量，保存后不自动重启 daemon 或中断运行中的会话；不将 `@earendil-works/pi-coding-agent` 打包进插件 bundle，不在包暂存或探测阶段执行第三方 npm 生命周期脚本或本地 Git hooks。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`（受壳开关控制）**：注册主屏幕 `pi-settings-page`、侧边栏顶部项 `pi-settings-sidebar`（收口于壳折叠卷轴区）及全局命令 `pi-settings-open`。
- **`client/settings.tsx`（关闭态仍始终可用）**：导出原生配置页 `pi-settings-settings`，复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`）管理 3 项宿主偏好，仅调用 `readPreferences` 读取 `defaultAgentDir` 默认路径提示，不嵌套外层 `ScrollView` 且绝不混入 Pi 业务配置。
- **`server/settings.ts`（现行单入口与已拍板 L1 拆分防雷契约）**：现行在壳读取开关前同步调用 `registerSettings(piHostPreferences)` 并注册全部 22 个 RPC（含前端零引用的历史孤儿 `zeonest.pi-settings.subscriptions`）；`PiSettingsService` 闭包惰性实例化，插件 teardown 时置 `closed = true` 并调用 `service.dispose()` 清理 `60s` 过期定时器、暂存目录与在途子进程。
  - **已确认 L1 按 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 拆分的 5 条防雷硬约束**：① `server/settings.ts` 仅保留唯一一次 `registerSettings(piHostPreferences)`（单向桥接异步偏好读取器，缺失时严禁静默回退磁盘旧偏好）及关闭态配置页所需的 `readPreferences`（须改为纯默认路径计算，**严禁在 `settings.ts` 实例化 `PiSettingsService` 触发后台 `60s` 定时器或磁盘 IO**）；② 主页面专属的 **20 个业务 RPC（含独立分页的 `listWorkspaces`）**全部迁入 `server/rpc.ts` 同步声明，在未启用、启动失败或 cleanup 后（含分页 `await` 返回后）立即拒绝调用；③ `PiSettingsService` 惰性单例严格归属 `server/index.ts` 激活世代并由其 cleanup 唯一调用 `dispose()`；④ 移除孤儿 `subscriptionCatalog` RPC 时**必须保留 `shared/contracts.ts` 的 `catalogSchema` 与 `SubscriptionCatalog` 类型**（供 `runtimeCatalog`、`subscriptions.ts`、`management.ts` 复用），并同步更新 `registration.test.ts`（`22 → 1 + 20`）与 `subscriptions.test.ts`（迁移 `listSubscriptions` 调用点）。

### 状态与持久化矩阵

| 存储项 | 允许范围 | 格式、权限与边界契约 |
| --- | --- | --- |
| `zeonest-pi-settings`（Paseo 宿主设置） | 当前 Paseo 宿主（`scope: "host"`, `v1`） | `{}` 解析为 `{ agentDir: "", piExecutable: "pi", confirmDiff: true }`；多宿主隔离，不写 `~/.pi/agent` |
| `settings.json` | 全局 `<agentDir>/` + 项目 `.pi/` | JSON/JSONC（`<= 1 MiB` 合法 UTF-8 无 NUL），`jsonc-parser` 局部补丁；全局强制 `0o600` |
| `models.json` | **严格仅限全局** `<agentDir>/` | JSON/JSONC，强制 `0o600`；项目级写入请求在前后端双层抛错拦截 |
| `mcp.json` | 全局 `<agentDir>/` + 项目 `.pi/` | **严格标准 JSON**（禁注释/BOM/尾逗号）；全局必含互斥的 `command` 或 `url`，项目级仅允许状态/暴露规则覆盖 |
| `auth.json` / `models-store.json` | **严格仅限全局** `<agentDir>/` | 绝不进快照文档；仅由独立 Node IPC worker 加载宿主 Pi SDK `1.5.0+` `ModelRuntime` 读写并 `flush()` + `settleCredentialWrites()` |
| `<agentDir>/zeonest-pi-settings.json` | 全局 `<agentDir>/` | 强制 `0o600`；宿主设置可用时**仅在启停托管包时与 `settings.json` 同事务原子读写 `packageBackups`** |
| `SKILL.md` 技能文件 | 全局 + 项目已发现白名单 | YAML `maxAliasCount: 50` 局部更新 `disable-model-invocation` 或正文，默认原生 `<Markdown>` 渲染并可切原文 |
| `{npm,git}/` 托管包目录 | 全局 `<agentDir>/` + 项目 `.pi/` | 先在 `tmpdir()/zeonest-pi-stage-*` 隔离执行 `pi` CLI，确认 diff 后原子晋升替换目标树 |

### 界面与交互约束

- **布局与信息架构**：宽屏采用单行五标签顶栏（右侧不截断的范围选择器/原始 JSON/刷新）+ 左侧 `268px` 分组列表（内聚搜索、分段筛选与整组批量启停，各分区查找/本地引用/粘贴导入统一收口于单一「添加」入口，不设独立「概览」子页）+ 右侧详情 + 底部固定保存栏；compact 切换为列表/详情两级返回导航（`Pane.backIcon` 同步展示供应商图标）。跨分区切换保留草稿，单次总 diff 上限 `2,000,000` 字符；运行时供应商目录打开即无弹窗自动加载（SDK 不可用时优雅降级不阻断自定义编辑）。
- **警告限高、图标对齐与防泄密**：顶部 `ConfigWarnings` 默认折叠为单行（总数 + 首条截断摘要），展开后限高滚动（compact `160` / 宽屏 `220`）且切换范围时自动收起，操作失败错误横幅独立展示；供应商图标经 `ProviderBadgeIcon` 归一化别名并以固定尺寸容器回退语义化 Lucide 图标（本地运行时 `Server` / 网关 `Globe` / 其余 `Cpu`）防对齐塌陷；同行输入框与按钮等高，`SectionCard` 内禁双重水平内边距或嵌套定高滚动；自定义密钥默认 `secureTextEntry`，`DiffModal` 默认折叠完整 diff。

### 公开测试接缝（Test Seams）

- **服务端事务与隔离 Worker 接缝**：通过 `PiSettingsService`、`contributeSettings` 与假 Pi SDK 包目录在临时文件系统中测试 `prepare → commit` 原子事务、`packageBackups` 筛选还原、并发 revision 冲突、软链拦截、包暂存回滚及 IPC 订阅 worker 状态机。
- **真实宿主 Pi CLI 可选契约接缝**：显式注入 `ZEONEST_PI_CLI` 时，通过 `inspect-cli.test.ts`、`package-cli.test.ts` 与 `subscriptions.test.ts` 对接真实 Pi CLI / SDK（含 `1.7.0+` `aube-bin-shim v2` 与 `dist/bundle/cli.js`）及本地 mock HTTP 服务验证无回归（默认 `npm test` 自动跳过以保离线确定性）。
- **客户端双屏与纯协议转换接缝**：通过 `PiSettingsPage`、`PiPluginPreferences`（`kit/client`）及 `shared/{config,mcp-import,management}` 测试跨分区草稿保留、警告折叠限高、失效模型规则清理、插件三分法、Diff 弹窗、供应商图标映射与 MCP 粘贴转义。

## 核心不变量

- **全局与项目范围硬隔离**：项目范围仅接受宿主未归档工作区的 `workspaceId`，`models.json`、`auth.json`、OAuth 订阅、内置 API Key、模型连通测试与 MCP 探测严格锁定全局 `<agentDir>`；任何项目级写 `models.json` 的请求必须拒绝（验证：[service.test.ts](../tests/service.test.ts)、[config.test.ts](../tests/config.test.ts)、[registration.test.ts](../tests/registration.test.ts)）。
- **符号链接边界与防 TOCTOU 二次复核**：读写任何配置、技能或晋升包目录前，必须经 `realpath` 校验目标位于有效 `<agentDir>` 或 `<workspaceDir>/.pi` 内，拒绝悬空软链及逃逸出授权根的 `.pi`、配置文件或包内软链，并在落盘与目录晋升前执行 `revalidate` 二次复核真实路径未漂移（验证：[service.test.ts](../tests/service.test.ts)、[config.test.ts](../tests/config.test.ts)）。
- **资源哈希白名单与非技能代码只读**：`readResource` 与 `prepareResource` 仅接受当前范围 `discover()` 已枚举的 SHA-256 资源 ID，且严格只允许修改 `kind === "skill"` 文件，严禁写入扩展、提示词或主题代码（验证：[service.test.ts](../tests/service.test.ts)、[config.test.ts](../tests/config.test.ts)）。
- **无损局部补丁、`enabledModels` 全集语义与 Diff 确认门禁**：结构化编辑必须保留原 JSONC 注释、换行缩进与未知字段；`enabledModels` 清理失效规则后若为空须移除字段以保持 Pi“默认启用全部可用模型”语义；`prepare*` 严禁修改正式文件，且只要当前已生效 `confirmDiff === true`（含当次关闭 `confirmDiff` 的提交），未传 `confirmed: true` 一律拒绝落盘（验证：[config.test.ts](../tests/config.test.ts)、[management.test.ts](../tests/management.test.ts)、[service.test.ts](../tests/service.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **字节哈希乐观锁、同目录原子写入与逆序回滚**：修订号统一基于原始字节 SHA-256（包目录基于受限目录树内容哈希，不依赖 `mtime`）；`commitChanges` 按真实路径排序加跨进程排他锁（遇锁失败不抢占），持锁复核全部目标与守卫 revision 后以同目录 `.zeonest-write-*` + `rename`（全局强制 `0o600`）原子替换，中途失败立即逆序回滚已写文件与包目录（验证：[service.test.ts](../tests/service.test.ts)）。
- **插件三分法防刷屏与托管包筛选规则无损备份恢复**：插件列表必须隔离内置扩展、独立扩展与托管包（包内四类资源归拢至包详情）；停用托管包时必须在同一原子事务内按 `SHA-256("<settingsRealPath>\0<source>")` 将原筛选规则写入 `packageBackups`，重启用时校验包源一致后完整恢复（验证：[service.test.ts](../tests/service.test.ts)、[config.test.ts](../tests/config.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **`auth.json` 零明文回传与凭据类型互斥**：`auth.json` 绝不进入快照文档或向前端回传任何 token / API Key 明文（仅回传布尔连接态与来源元数据），前端密钥框保持空白单向提交；worker 写删凭据时强制保护 OAuth 与内置 API Key 互斥，禁止跨类型覆盖或误删（验证：[subscriptions.test.ts](../tests/subscriptions.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **宿主 Pi SDK 垫片/Bundle 兼容寻根与隔离 Worker 强杀兜底**：SDK 解析必须支持解引用 `# aube-bin-shim v2 target=` 垫片并向上至多 4 层父目录匹配 `@earendil-works/pi-coding-agent`（`>=1.5.0 <3.0.0`，兼容 `manifest.bin.pi`、`dist/cli.js` 与 `1.7.0+` `dist/bundle/cli.js`），仅由 `shell: false` 独立 Node 子进程按需导入 `dist/index.js`（`projectTrusted: false`、清空 `NODE_OPTIONS`），超时或取消 750ms 后强杀进程组，OAuth 链接仅放行无账密 `https:` URL（验证：[subscriptions.test.ts](../tests/subscriptions.test.ts)）。
- **外部 CLI 探测沙箱与网络禁重定向护栏**：模型连通测试必须先核验目标存在于 `--list-models` 并附带 8 项 `--no-*` 隔离标志；MCP 探测必须使用仅含单台已保存服务器的空临时 `agentDir`；托管包暂存双重强制 `--ignore-scripts` 与 `GIT_TERMINAL_PROMPT=0`；上游 `/models`、`skills.sh` 与包元数据请求一律 `redirect: "error"` 且限流 `2 MiB`（验证：[service.test.ts](../tests/service.test.ts)、[management.test.ts](../tests/management.test.ts)、[inspect-cli.test.ts](../tests/inspect-cli.test.ts)、[package-cli.test.ts](../tests/package-cli.test.ts)）。
- **第三方 MCP 粘贴默认安全转义与明文告警**：多来源 MCP 粘贴导入（URL、CLI `mcp add`、Claude/Cursor/VS Code/Zed/Pi JSON）默认必须转义非 Pi 字面量中的 `$` 与 `!command` 动态执行片段、将 `sse` 转为 `streamable-http` 并提示，同时标记疑似明文密钥引导改为 `${ENV_VAR}`（验证：[mcp-import.test.ts](../tests/mcp-import.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **供应商图标原型安全映射与配置警告默认折叠限高**：供应商图标解析必须归一化大小写并用 `Object.hasOwn` 拦截原型键，对未知/本地/网关端点提供固定尺寸语义图标回退；顶部配置警告必须默认单行折叠、展开限高滚动且切换范围自动收起（验证：[provider-icon.test.ts](../tests/provider-icon.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **宿主偏好自治、同步注册、无项目/空目录工作区守卫与卸载后拒绝调用**：宿主配置页复用 `kit/client` 严格检查 `save()` 布尔返回值、支持 `{}` 默认值且与主面板零混杂；`server/settings.ts` 同步完成设置与 RPC 注册，teardown 后立即拒绝一切后续 RPC，过滤已归档及无有效目录（`workspaceDirectory: ""` 且 `projectRootPath: null`）工作区，同时兼容 `0.22.1` 无项目有效目录工作区（验证：[ui.test.tsx](../tests/ui.test.tsx)、[registration.test.ts](../tests/registration.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 采用 `jsonc-parser` 局部文本补丁 + 字节 SHA-256 `prepare → commit` 同目录原子写入，并在 `packageBackups` 备份停用包筛选规则 | 否决 `JSON.parse` 全量覆写、`mtime` 判重及 `pi-web` 直接清空包筛选数组：全量覆写抹除注释与未知字段，`mtime` 易漏判并发冲突，不备份包声明会导致重启用永久丢失子资源筛选 | 无（核心数据安全底线） |
| 2026-11-16 | 顶部 `ConfigWarnings` 默认单行折叠、展开限高滚动，错误横幅独立展示 | 否决逐条平铺全部配置警告：多包/多路径告警时会把首屏业务表单彻底挤出视口 | 无 |
| 2026-11-20 | 用独立 Node IPC 子进程按需加载宿主 Pi SDK `ModelRuntime`（后续兼容 `1.7.0+` `aube-bin-shim v2` 与 `dist/bundle/cli.js`）托管 `auth.json`，`models.json`/`mcp.json` 原文回传 + 前端遮罩 | 否决内嵌 Pi SDK（体积大且与宿主版本/OAuth 协议脱节）、否决硬编码 `1.5.2`/`dist/cli.js`（在 `1.7.0` 垫片与 bundle 布局下崩溃）、否决对 `models.json`/`mcp.json` 服务端脱敏（阻断原始 JSON 与 `${ENV_VAR}` 编辑） | 待 Pi CLI 提供官方无副作用 JSON 凭据子命令后重评 worker |
| 2026-12-04 | 对拍 `pi-web` 五分区列表/详情架构、插件三分法与 MCP 默认字面量转义；同时将宿主偏好迁入 `defineSettings("zeonest-pi-settings")` + `kit/client` 并与主面板彻底分离 | 否决搬入 `pi-web` 的 `Agents` 子代理运行时、`mcp-auth.json` 登录与独立 `skills` CLI（越过原生配置边界）；否决平铺包内扩展（十余个 `index.js` 刷屏）；否决不转义粘贴外部 MCP（`!command` 有命令执行风险）；否决把宿主偏好混入主面板或写入 `~/.pi/agent/`（多宿主互污且违背子功能设置页一致性红线） | Pi 原生内置通用 `Agents` 配置文件标准后再评估是否支持只读/表单编辑 |
| 2026-12-04 | 现行 22 个 RPC 均留在 `server/settings.ts` 同步注册并惰性实例化 `PiSettingsService` | 首版曾将整张 `PiSettingsPage` 直接挂作 `client/settings.tsx` 配置页以支持关闭态访问，职责剥离后沿袭了单文件同步注册，导致未启用态下 20 个业务 RPC 仍可调用且残留零引用的 `subscriptions` RPC | 已于 2026-12-10 拍板排期 L1 收敛：按上文 5 条防雷约束保留 `readPreferences`（零 `PiSettingsService` 实例），将 20 个业务 RPC 拆入 `server/rpc.ts` + `server/index.ts` 加启用守卫并移除 `subscriptions` RPC |
| 2026-12-05 | 用 `resolveProviderIcon` 别名/前缀映射 + `Object.hasOwn` 防护 + 固定尺寸 `ProviderBadgeIcon` 桥接 Paseo 原生 `ProviderIcon` | 否决拉取远程 favicon 或裸传 Pi 供应商 ID 给 `ProviderIcon`：远程图标有隐私与离线空白问题，Pi 与 Paseo 供应商 ID 命名大量不一致且缺少固定尺寸回退会导致宽窄屏列表塌陷 | Paseo SDK 扩充内置 `ProviderIcon` 目录时同步增补映射 |
| 2026-12-21 | **[0.22.1 宿主能力边界]** 维持项目范围严禁客户端直传路径的安全底线；服务端虽已兼容 `projectId: null` 与空目录守卫，但受限于 Paseo `0.22.1` 插件服务端默认未开启 `CLIENT_CAPS.projectlessWorkspaces`，`listWorkspaces` 与 `workspaces.ref` 当前仅返回有项目工作区 | 否决为绕过宿主限制允许客户端直传磁盘路径写 `.pi/` 配置（破坏项目范围授权与防任意目录写盘红线） | 待上游 Paseo 插件服务端开启 `projectless_workspaces` 后自动支持无项目工作区 |
