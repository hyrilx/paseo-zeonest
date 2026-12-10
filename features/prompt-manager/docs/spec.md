---
feature: prompt-manager
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# Prompt 管理器 规格契约

## 领域术语与边界

### 核心术语

- **四类动态占位符（`PlaceholderDefinition`）与字面量转义**：模板通过 `{{key}}`（`key` 限 `1..80` 字符，禁含 `{}`、换行或以 `?`、`/` 开头）声明单遍替换变量，`\{{` 转义输出字面量 `{{`；四类定义通过 `convertPlaceholderType` 互转时保留 `key`、`label`、`description` 并重置目标类型专有默认值：
  - **填空（`text`）**：含默认值 `defaultValue`、输入提示 `placeholder` 与 `multiline` 开关；应用时留空直接输出空串 `""`，绝不残留原始 `{{key}}`。
  - **多选 / 单选（`select`）**：统一由 `type: "select"` + `multiple: boolean` 建模（UI 按 `multiple` 展示「多选 / 单选」），支持预置选项、`allowCustom` 自填与 `separator`（默认 `、`）；**凡最终有效项数 `<= 1`（含单选模式、多选仅选 1 项或仅输入 1 项自填文本）一律自动省略间隔符**，多项时按预置定义顺序拼接后再追加保序去重的自填项。
  - **勾选（`checkbox`）**：按布尔开关分别展开为 `checkedText` 或 `uncheckedText` 双分支文本。
  - **可选行（`optional-line`）**：支持行首/行内 `{{?key}}`、同行配对 `{{?key}}...{{/?key}}` 或将普通 `{{key}}` 显式配置为 `optional-line`（若同一模板已由 `{{?key}}` 推断该键且未显式改为其他类型，后续同名 `{{key}}` 亦作为可选行控制器）；关闭时整行连同换行符一并剔除。
- **跨行激活判定（`isPlaceholderActive`）**：子占位符按每次出现的行控制链（`occurrenceConditions`）判定激活态——仅当所有出现行均归属已关闭可选行时才置灰跳过（`所属可选行已省略`），跨无条件行或其他保留行共享的同名子占位符仍保持激活。
- **未引用配置保留（`unusedPlaceholders`）**：从正文暂时删去引用的已配置占位符不静默丢弃，归入 `unusedPlaceholders` 警告卡并随保存一并持久化，支持一键重插回光标/末尾或显式移除。
- **单宿主弹窗仲裁（`activeHostId`）与捕获目标输入框（`capturedComposer`）**：`PromptLibrary` 维护已挂载弹窗宿主队列（`sidebar:<hostId>` 与 `screen:<hostId>`），仅队首 `activeHostId` 渲染打开态 `PromptApplyModal` 防双弹窗叠加；命令触发瞬间同步捕获聚焦 `PluginComposer`，供无侧边栏回退跳转管理页后跨导航沿用，并在关闭、销毁或普通入口重开时立即清空。
- **零水平偏移同步高亮层（Backdrop Faux-Bold Highlight）**：Web 端在透明文字 `<TextInput>` 下方叠放同字体度量与内边距的只读背板，对已识别 token 采用水平 `textShadow` 描边伪加粗（`0.6~0.75px`）与明暗自适应 8 色色板着色，保持与底层 `<textarea>` 严格 `0.00px` 字宽一致。

### 职责范围（Scope）

- 在侧边栏独立页（`prompt-manager-hub`）提供 Prompt 模板增删改查、全文/标签检索、示例模板导入、光标感知占位符插入、双向光标/卡片定位联动与 `revision` 乐观锁冲突恢复。
- 通过全局动作 `prompt.insert`（默认快捷键 `Mod+Alt+P`）与命令中心在任意上下文唤起引导弹窗，按占位符同色分段实时预览展开结果，直接写入聚焦 Composer（`agent` / `draft` / `new-workspace`）并恢复焦点，同时提供手动复制与双级失败防丢稿兜底。
- 通过原生宿主设置 `prompt-manager-preferences`（`scope: "host"`, `v1`）管理 9 项排版与交互偏好，功能关闭态仍可预先配置，保存后客户端实时生效免重载。

### 非目标（Non-Goals）

- **不自动提交或发送消息**：仅向目标 Composer 写入草稿（`insertText`）并聚焦，绝不代用户触发发送。
- **不做递归模板求值或动态脚本**：严格单遍扫描原始模板，用户输入或默认值中的 `{{...}}` 按纯文本原样输出，不支持条件表达式、循环块语法或外部网络请求。
- **不做跨宿主同步或跨进程文件锁**：模板仅存于当前宿主本地 `prompts.json`，依托单 daemon 插件 worker 进程内写队列串行化与 UUID `revision` 乐观锁控制并发。
- **不在可编辑 `<textarea>` 内嵌交互子节点**：不在输入框内部挂载可点击富文本胶囊 DOM；触屏点选配置需求统一隔离至 compact 只读「标注点选」视图。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts` + `client/runtime.tsx`（受壳开关控制，半途注册异常或卸载时逆序执行原生 cleanup 并 `library.dispose()`）**：
  - **主屏幕 `prompt-manager-hub`**：以 `props.host.id` 作组件 `key` 隔离宿主切换，挂载编辑工作台与屏幕级 `PromptApplyModal` 宿主（`screen:<hostId>`）。
  - **侧边栏项 `prompt-manager-sidebar`**：渲染 `SidebarRow` 并常驻挂载 `PromptApplyModal` 宿主（`sidebar:<hostId>`），依托 [ADR-0004](../../../docs/adr/0004-sidebar-header-modal-drawer-and-keepalive.md) 壳折叠卷轴隐藏容器保活挂载，确保抽屉收起态仍可原地开窗。
  - **插入动作 `prompt.insert`（快捷键 `Mod+Alt+P`）+ 关联命令 `prompt-manager-insert`**：无 `addAction` 宿主回退 `onSelect` 命令；触发时同步捕获 `context.composers?.({ focused: true })[0]`，若当前无已挂载弹窗宿主（如 compact 侧边栏卸载）则携带 `modal=apply&ts=...` 回退 `openScreen` 至管理页并以 `preserveCapturedComposer: true` 自动开窗。
  - **管理命令 `prompt-manager-open`**：全局命令中心直达 `prompt-manager-hub`。
- **`client/settings.tsx` + `server/settings.ts`**：遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)，`server/settings.ts` 在读取业务开关前同步调用 `registerSettings(promptManagerPreferences)` 且零 `PromptStore` 实例化；客户端配置页 `prompt-manager-settings` 复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），不嵌套外层 `ScrollView` 或重复顶层标题，`PromptManagerHub` 通过 `useSettings` 实时订阅生效。
- **`server/rpc.ts` + `server/index.ts`**：遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/rpc.ts` 同步预注册 3 个业务 RPC；`server/index.ts` 仅在启用后创建 `PromptStore` 并在 cleanup 时按实例引用归零。`access()` 与绑定当次实例的 `guard()` 贯穿每次异步目录校验、读取、建目录与 `rename` 前后（未启用/已停止直抛状态错误，其余存储异常包装中文操作前缀）。

### 状态、存储与容量契约

| 存储 / 契约项 | 位置或作用域 | 容量、权限与并发一致性语义 |
| --- | --- | --- |
| `PromptStore` 文件协议 | `${PASEO_HOME ?? "~/.paseo"}/zeonest/prompt-manager/prompts.json`（`v1`） | 单文件 `<= 16 MiB`；`lstat` 核验目录，`0o700` 递归建目录；`O_RDONLY \| O_NOFOLLOW \| O_NONBLOCK` 读常规文件（`ENOENT` 返 `[]`，JSON/schema 损坏直接抛错拒覆写）；同目录 `.prompts-<uuid>.tmp`（`wx`, `0o600`）+ `fsync` + `guard()` + `rename` 原子替换，`finally` 清理残留 `.tmp` |
| 模板与字段容量上限 | `shared/contracts.ts` + `PromptStore` | 单宿主上限 `500` 条（满额仅阻断新建，允许更新既有项）；`id <= 128`、名称 `1..120`、简介 `<= 500`、正文 `<= 32,768`、标签 `<= 16×32` 保序去重、占位符 `<= 100`（`label <= 120`、`description <= 300`、`placeholder <= 200`、长文本 `<= 4,096`、选项 `<= 100×500`、间隔符 `<= 40`） |
| 串行写队列与乐观锁 | 模块级 `writes: Map<filePath, Promise>` + UUID `revision` | 同进程跨重启用按 `filePath` 串行化 `save`/`remove`（`list` 无锁直读）；按 `updatedAt desc, name asc` 排序且 `updatedAt` 单调不退 |
| 业务 RPC 契约 | `zeonest.prompt-manager.{list,save,delete}` | `save` 返回 `saved(prompt)` 或 `conflict(current: PromptRecord \| null)`（驱动采用最新 / 当前覆盖 / 另存为新模板）；`delete` 返回 `deleted`、`not-found` 或 `conflict(current)` |
| `prompt-manager-preferences` | Paseo 原生宿主设置（`scope: "host"`, `v1`） | `{}` 解析为完整默认值：`wideEditorLayout: "split"`, `editorFontSize: "standard"`, `highlightPlaceholdersInEditor: true`, `insertAtCursor: true`, `cursorSyncPlaceholder: true`, `compactPlaceholderInteraction: "modal"`, `compactAnnotateMode: true`, `showCollapsedSummary: true`, `showLocateButton: true` |
| `PromptApplyModal` 目标解析 | 客户端内存态（`PromptLibrary` + `useComposers`） | 目标优先级 `useComposers({ focused: true })[0] ?? modalState.capturedComposer`；`insertText` 成功后先关窗卸载模态焦点锁，再于 `useEffect` 等一帧 `requestAnimationFrame` 执行 `composer.focus()`；关窗、销毁或普通入口开窗立即置 `capturedComposer = null` |

### 界面与交互约束

- **宽屏三区工作台与双向定位联动**：宽屏默认采用「可折叠模板列表（`264px`，首屏加载有记录时自动选中首条）+ 左正文（占满列高独立滚动）+ 右占位符检查器（独立滚动，`<= 3` 项时默认展开首项）」；光标移入 `{{...}}` 浮现顶部彩色上下文条并经 `lastCursorHitKeyRef` 去重后自动展开、滚动右侧对应卡片；卡片「定位到正文」（`×N`）循环聚焦选中各处出现位置（存在开标签时跳过 `{{/?key}}`）。
- **Web 零偏移高亮与纯函数折行增高**：三档排版预设（紧凑 `13.5/22/400`、标准 `15/26/500`、较大 `16.5/29/500`）跨背板与输入框严格同步；Web 背板通过 DOM ref 注入 `caretColor`、监听 `scroll` 同步 `scrollTop` 并按 `offsetWidth - clientWidth` 补偿滚动条宽度（原生移动端或关闭高亮时回退普通 `TextInput`）。compact 与宽屏 `stacked` 单列模式采用纯函数 `estimateAutoGrowTemplateHeight` 按中西文宽度估算高度，严禁用 `onContentSizeChange` 动态累加。
- **Compact 窄屏专属双视图与聚焦配置弹窗**：**仅在 `layout.compact` 下提供「编辑 / 标注点选」分段切换**（编辑态将 4 个快捷插入按钮拆为独立次行防 `390px` 裁切；标注态渲染行号、可选行左强调条与可点击彩色胶囊）；窄屏点击胶囊或下方卡片默认弹出 `placeholder-config-modal` 聚焦配置（点「定位正文」自动关窗并切回编辑态选中对应 token）。
- **明暗色板统一、应用弹窗双容器与双级防丢稿兜底**：按 `surface0` 亮度自适应切换明暗 8 色占位符色板与 4 类语义类型徽章，贯穿正文高亮、折叠摘要（含缺项 `warning` 提示）与应用预览。桌面宽屏使用原生透明 `Modal`（选择器 `580px` / 左配置+右颜色图例预览双栏 `980px`）突破 Paseo UI `Modal` `520px` 上限，compact 使用 Paseo 底部抽屉 `Modal`（底栏状态与按钮上下分行）；无占位符模板提供「直接插入 / 直接复制」，写入或聚焦失败一级回退 `copyText`，双失败二级保持开窗并渲染只读可选中 `TextInput`。

### 公开测试接缝（Test Seams）

- **纯模板分析与分段渲染接缝**：通过 `shared/template.ts` 验证四类语法发现、跨行激活判定、单项省略间隔符、单遍防递归渲染、CRLF 偏移定位、光标智能插入及折叠摘要生成。
- **真实临时目录存储与同步 RPC 接缝**：通过 `PromptStore`、`server/rpc.ts` 与 `server/index.ts` 在真实临时文件系统验证原子写入、同进程并发写串行化、乐观锁冲突、半途停用中止清理 `.tmp`、损坏文件保护与启停拒绝语义。
- **客户端运行时与配置积木接缝**：通过 `startPromptManager`、`PromptManagerSettings` 与内存编译宿主桩验证原地弹窗、compact 回退跳转与 `capturedComposer` 释放、卸窗后 `focus` 时序、双级剪贴板兜底、宽窄屏编辑器联动及 9 项实时偏好（Web 像素级 `textShadow` 零漂移与滚动条补偿在独立预览宿主实测）。

## 核心不变量

- **未启用、已停止与跨异步换代写前守卫**：`server/rpc.ts` 同步声明全部 3 个业务 RPC，在未启用、`server/index.ts` 或 `rpc.ts` cleanup 后必须立即拒绝调用；异步读写中途发生停用或实例换代时，`guard()` 必须在 `rename` 覆盖正式文件前中止并在 `finally` 删除 `.tmp` 临时文件（验证：[server.test.ts](../tests/server.test.ts)）。
- **同目录原子落盘、串行写队列与损坏文件零覆盖**：`prompts.json` 读取须经 `O_NOFOLLOW` 核验常规文件与 `16 MiB` 上限，写入须按 `filePath` 同进程串行化并以 `0o700` 目录 + `0o600` 排他 `.tmp` + `fsync` + `rename` 原子替换；遇到损坏 JSON 或 schema 不合法时读写均须直接报错，严禁静默清空或覆写原文件（验证：[server.test.ts](../tests/server.test.ts)）。
- **UUID `revision` 乐观并发锁与标签保序去重**：更新既有模板或携带 `expectedRevision` 删除时，若修订号不匹配（含新建请求误带非空 `expectedRevision` 或目标已被远端删除），必须返回 `status: "conflict"` 及最新快照而不覆写磁盘；保存时标签必须修剪空白并保序去重（验证：[server.test.ts](../tests/server.test.ts)）。
- **单遍非递归渲染与 `\{{` 字面量转义**：模板渲染必须单遍扫描原始模板，严禁将用户填入文本中的 `{{...}}` 二次递归展开；`\{{` 在预览与最终渲染中均须还原为字面量 `{{`（验证：[template.test.ts](../tests/template.test.ts)）。
- **填空置空、勾选双分支与 `select` 单项省略间隔符**：填空留空必须输出空串 `""`；勾选按布尔值精确展开双分支文本；`select` 无论单选或多选模式，只要最终有效选中/自填项数为 `1` 必须省略 `separator`（`0` 项为空串，`>= 2` 项才按预置优先顺序拼接间隔符）（验证：[template.test.ts](../tests/template.test.ts)）。
- **可选行三形态无痕剔除与跨行共享子占位符保活**：`{{?key}}`、`{{?key}}...{{/?key}}` 与配置为 `optional-line` 的 `{{key}}` 关闭时必须整行剔除且不留多余空行；仅当子占位符全部出现行均归属已关闭可选行时才标记非激活跳过，跨其他保留行共享的子占位符必须保持激活（验证：[template.test.ts](../tests/template.test.ts)、[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **类型互转无损元信息与折叠摘要缺项告警**：`convertPlaceholderType` 切换四类占位符时必须保留原 `key`、`label` 与 `description`；`summarizePlaceholderConfig` 对未设选项的 `select` 与未设勾选文案的 `checkbox` 必须输出 `warning` 摘要芯片（验证：[template.test.ts](../tests/template.test.ts)）。
- **精确 UTF-16 偏移消歧与光标感知智能插入**：`findTemplateTokenRanges` 必须兼容 CRLF 并保持切片与原串一致，`findTokenAtOffset` 在紧贴 token 边界须优先命中严格内部区间；`insertTokenAtSelection` 开启光标插入时在选区原地替换，插入 `optional-line` 须按行首非空原地转换或自动换行选中默认占位文案，关闭时统一追加至末尾（验证：[template.test.ts](../tests/template.test.ts)、[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **分段高亮预览与纯文本输出字节级一致**：`renderPrompt` 必须直接由 `renderPromptSegments` 拼接生成，确保应用弹窗各占位符同色高亮预览与最终写入 Composer 或剪贴板的文本完全一致（验证：[template.test.ts](../tests/template.test.ts)、[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **宽屏双栏光标联动与 Compact 窄屏标注聚焦弹窗**：Web 端开启高亮时渲染同步背板 token，宽屏移动光标命中占位符自动展开右侧对应配置卡并支持定位回正文；compact 窄屏渲染「编辑 / 标注点选」双视图，点击标注胶囊打开聚焦配置弹窗并支持一键定位回编辑态（验证：[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **单宿主原地弹窗、Compact 回退目标保活与关闭即焚**：存在已挂载侧边栏或管理页宿主时，`Mod+Alt+P` 与命令中心必须原地开窗不触发页面跳转；无宿主挂载回退 `openScreen(modal=apply)` 时必须保留命令触发瞬间捕获的 `capturedComposer`，并在关窗、`dispose()` 或从管理页普通入口开窗时立即清空防跨次泄漏；客户端卸载必须逆序释放全部 6 项宿主贡献（验证：[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **先关窗后聚焦时序与双级剪贴板防丢稿兜底**：直插 Composer（`agent` / `draft` / `new-workspace`）时必须在 `insertText` 成功后先关闭弹窗释放模态焦点锁，再于卸载提交后调用 `composer.focus()`（并保留次级手动「复制」按钮）；无聚焦 Composer 时平滑回退为剪贴板复制；`insertText` 或 `focus` 抛错自动回退 `copyText` 并弹警告，若写入与剪贴板双双失败必须保持弹窗开启并展示只读可选中结果框（验证：[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **宿主偏好 `{}` 默认值完备、关闭态可配与免重载实时联动**：`prompt-manager-preferences` 必须将 `{}` 解析为全部 9 项推荐默认值，独立于业务开关同步注册并经 `kit/client` 托管保存与无效态重置；宽屏双栏/单列、字号、Web 背板高亮、光标插入/联动、窄屏标注点选与弹窗/原地配置、折叠摘要及定位按钮必须实时响应偏好切换（验证：[settings.test.tsx](../tests/settings.test.tsx)、[runtime.test.tsx](../tests/runtime.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-25 | 采用行首 `{{?key}}`（兼容同行 `{{?key}}...{{/?key}}` 与类型切换）控制整行去留，单遍扫描并通过 `renderPromptSegments` 统一驱动预览与输出 | 否决跨多行块级 DSL、递归模板展开与双套渲染实现：多行块语法易与代码花括号冲突，递归展开会篡改用户粘贴的 `{{...}}` 字面量，双套渲染易致高亮预览与实际输出脱节 | 无（模板引擎安全与简洁底线） |
| 2026-11-25 | 宽屏应用弹窗采用 React Native 透明 `Modal`（`980px` 左配置 + 右同色高亮预览双栏），compact 保持 Paseo 原生底部抽屉 `Modal` | 否决桌面端统一使用 `@getpaseo/plugin/client/ui` `Modal`：其实测硬编码 `maxWidth: 520px` 且早期设固定高易致底栏悬空留白，无法承载双栏实时对照 | 待 Paseo 原生 UI `Modal` 支持桌面端自定义宽度上限后重评 |
| 2026-11-29 | 将 `PromptApplyModal` 随 `PromptSidebarItem` 常驻挂载并由壳侧边栏折叠卷轴隐藏容器保活，仅在无挂载宿主时回退 `openScreen(modal=apply)` | 否决抽屉收起时卸载侧边栏子项或一律跳转管理页开窗：卸载子项会使收起态快捷键原地弹窗失效，强制跳页会打断当前会话并令原输入框失焦 | 待 Paseo SDK 提供全局独立浮层挂载槽（Overlay Root Contribution）后重评 |
| 2026-12-01 | 用户拍板宽屏采用「可折叠列表 + 左正文 + 右配置」独立滚动双栏与光标自动联动，**仅在 compact 窄屏提供「编辑 / 标注点选」双视图与聚焦配置弹窗** | 否决 `<textarea>` 内嵌可点击胶囊（底层不支持交互子节点）、否决宽屏也加「标注点选」切换（并排双栏下属冗余模态）、否决全平台强制弹窗配置，以及否决 RNW `onContentSizeChange` 自增高（实机叠加 `scrollHeight` 触发 React #185 死循环，改用纯函数折行估算） | 无 |
| 2026-12-01 | Web 正文高亮采用「透明文字 `<TextInput>` + 同度量背板 + 水平 `textShadow` 伪加粗 + `caretColor` DOM 注入 + `scrollTop`/滚动条宽度同步」 | 否决背板 token 设 `fontWeight: "700"` 或强设 `monospace`：RNW 后置样式类会覆盖 `fontFamily` 回 `system-ui` 比例字体，真粗体改变中西文字宽会导致折行与原生光标严重错位 | 无 |
| 2026-12-04 | 将 9 项排版与交互开关纳入 `defineSettings("prompt-manager-preferences")` 并迁入无状态 `kit/client`，关闭态可配、保存即生效 | 否决修改编辑器偏好后强制整插件重载，亦否决各功能手写 `useSettings` 草稿/冲突状态机或嵌套双层 `ScrollView` | 无 |
| 2026-12-05 | 双源解析目标 Composer（`useComposers` 优先 + 命令触发捕获兜底），**`insertText` 后先关窗再于卸载后 `rAF` 调用 `composer.focus()`** | 否决仅靠弹窗内 `useComposers`（compact 跳页后失焦变空）、否决有 Composer 时移除「复制」次按钮，以及否决关窗前 `await composer.focus()`（实机 `<NativeModal>` 焦点锁阻断底层输入框聚焦导致 1.5s 超时误触发回退） | 无 |
| 2026-12-08 | 升级 Paseo `0.20.0` 接入原生 `addAction("prompt.insert")` + `Mod+Alt+P` 默认快捷键与动作关联命令中心项（无 `addAction` 时向下兼容回退 `onSelect`） | 否决硬编码浏览器全局 `keydown` 监听或占用常见系统热键：`addAction` + `addKeybinding` 原生接入宿主 `Settings → Shortcuts` 支持用户自由改键与冲突检测 | 无 |
