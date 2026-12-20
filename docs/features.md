# 子功能接入

## 最小接入信息

在 `features/<id>/feature.json` 提供六项展示信息：

```json
{
  "id": "prompt-tools",
  "name": "提示词工具",
  "description": "在侧边栏管理个人常用提示词模板，支持快速检索与一键插入当前对话框。",
  "version": "0.1.0",
  "tags": ["效率工具", "通用", "侧边栏"],
  "author": "你的名字"
}
```

ID 使用小写 kebab-case，和目录名一致，不能使用保留的 `zeonest`。版本使用 SemVer，表示子功能版本，与插件整体版本无关；它是展示信息，不参与装载或依赖解析。名称、描述、作者非空，描述与标签均受构建期强校验。同时每个功能必须包含 `features/<id>/README.md`（构建期强制校验）与 `features/<id>/docs/spec.md`（`npm run docs:check` 强制校验）。

功能集的卡片以 `name` 作为标题，`description` 放在标题下方，标签以可点击筛选胶囊展示；页面顶部同时提供按「生态 / 领域 / 入口」分组的标签筛选条，点击标签执行精确匹配（不占用搜索框，可与搜索词和运行状态叠加筛选）。宽屏并排展示两张卡片，窄屏为单列；只有提供配置页的功能才显示「配置」。

### 简介与标签规范

为保持「功能集」页面与根 `README.md` 目录风格统一、筛选精准，`feature.json` 中的 `description` 和 `tags` 须遵守以下规范（由 `tools/features.mjs` 中的 `validateMetadata` 在 `npm run build`、`npm run check`、`npm run docs:features` 与 `npm run feature:new` 中强制校验）：

1. **简介描述（`description`）**
   - **视角与结构**：站在用户视角说明“在哪用、解决什么问题、有什么主要亮点”，推荐句式：`[入口/场景] + [核心动作与用途]，[1～2 个主要亮点]。`
   - **格式与长度**：单行纯文本，不含换行或首尾空白，长度 **20～80 字符**（推荐 **35～58 字**，宽屏双列卡片约 2～3 行），句末统一以中文句号 `。` 结尾。
   - **避免黑话与边缘细节**：不要直接裸用未经解释的内部字段或参考项目名；必要的技术/上游扩展名应配合中文语境说明；降级/回退等边缘实现细节放功能 `README.md`，不在简介末尾堆砌括号说明。中英文之间留半角空格，品牌大小写统一（`Pi`、`Antigravity`、`Paseo`、`Markdown`、`Prompt`、`MCP`）。
2. **三维度受控标签（`tags`）**
   - 每个功能必须提供 **2～3 个**受控标签，且严格按 **`[领域, 生态, 入口?]`** 顺序排列（`领域` 必选 1 个、`生态` 必选 1 个、`入口` 可选 0～1 个取主入口）；禁止把功能名称拆词当作标签。
   - 当前受控词表（唯一事实来源：`tools/features.mjs` 中的 `FEATURE_TAG_TAXONOMY`）：

| 维度 | 数量与位置 | 受控标签 | 说明 |
| --- | --- | --- | --- |
| **领域** | 必选 1 个（第 1 位） | `对话展示`、`效率工具`、`观测分析`、`开发构建`、`配置与服务` | 功能解决的核心问题域 |
| **生态** | 必选 1 个（第 2 位） | `通用`、`Pi`、`Antigravity` | 适用的 Agent 生态；不限 Provider 选 `通用` |
| **入口** | 可选 0～1 个（第 3 位） | `时间线`、`输入框胶囊`、`侧边栏`、`工作区面板` | 开启后的主要交互落点（多入口功能取最主要入口） |

3. **受控词表的扩充约定**
   - 如果新增或演进中的子功能在现有受控词表中**确实找不到贴切的分类**（例如接入了全新的 Agent 生态、全新能力领域或全新的宿主承载形态），**不要硬凑不准确的旧标签**，应先向维护者提出扩充/更新词表建议；经确认后再同步更新 `tools/features.mjs`（`FEATURE_TAG_TAXONOMY`）、本文档与测试。
   - 修改已有子功能的核心能力或入口形态时，应同步审视其 `description` 与 `tags` 是否仍准确。

## 接入文件

工具识别以下可选文件；每个位置选择 `.ts` 或 `.tsx`，不要同时存在：

| 文件 | 默认导出 | 执行时机 |
| --- | --- | --- |
| `features/<id>/client/index.ts(x)` | 原生 `PluginClientContribution` | 功能启用后的客户端启动 |
| `features/<id>/server/index.ts(x)` | 原生 `PluginServerContribution` | 功能启用后的服务端启动 |
| `features/<id>/client/settings.ts(x)` | 原生 `PluginSettingsScreenContribution` | 无论开关，始终可从功能集进入配置页 |
| `features/<id>/server/settings.ts(x)` | 原生 `PluginServerContribution` | 无论开关，始终注册配置所需服务 |
| `features/<id>/server/rpc.ts(x)` | 原生 `PluginServerContribution` | 同步声明业务 RPC，处理函数自行拒绝未启用/已停止状态 |

至少有一个 `index`。无 UI 的服务端功能不需要客户端入口；纯客户端功能不需要服务端业务入口。设置文件均非必需。

功能的全部手写文件内聚在一个目录中，无需求的目录/文件不必创建：

```text
features/prompt-tools/
  feature.json           # 唯一六项展示元信息源
  README.md              # 行为、配置、数据访问与验收（必填）
  client/index.ts        # 可关闭的客户端业务贡献
  client/settings.tsx    # 可选，始终可用的原生配置页
  server/index.ts        # 可关闭的服务端业务贡献
  server/settings.ts     # 可选，始终运行的配置注册
  server/rpc.ts          # 可选，启动时同步声明业务 RPC；关闭时拒绝执行业务
  shared/                # 可选，两端可用的普通值、schema、契约和类型
  docs/                  # 功能自身文档（不进入运行 bundle/包）
    spec.md              # 面向 Agent 与维护者的活体契约、核心不变量（绑定测试）与否决决策（必填）
    archive/             # 可选，已归档的历史过程稿或原型（标注 Status: Historical）
  tests/                 # 功能自有测试，递归发现 *.test.ts(x)/js 等
    fixtures/            # 测试数据，不进入运行 bundle/包
```

子目录中的业务代码、数据结构和实现方式自主，不需要独立 package.json、构建或安装树。用普通相对路径，例如 `client/index.ts` 导入 `../shared/contracts`。本端可以导入本端/shared；shared 不能反向引入某一端。构建与分端类型检查拒绝跨功能实现依赖、功能依赖壳内部 helper、运行代码依赖测试/fixtures 或仓库根 `tools/`，并阻止 `client/` 与 `shared/` 访问 Node 全局类型或 `server/` 访问 React 全局类型。本端的业务子目录可以叫 `tools/`，例如 `server/tools/helper.ts`，其内容仍遵守同样的源码归属规则。根 `client/` 和 `server/` 是可删除的构建输出，不在其中编写功能或壳代码。

同功能、本端或 shared 内的静态 `.svg` 可以通过普通相对路径导入，构建时作为文本内联，无需把 SVG 文件额外加入运行包白名单。为 TypeScript 提供声明，例如在该功能内的 `assets.d.ts` 写入：

```ts
declare module "*.svg" {
  const value: string;
  export default value;
}
```

SVG 必须是真实存在的文件，类型声明不代表可以导入缺失资源。资源导入与代码一样检查词法路径和真实路径，不能跨端、跨功能、依赖壳内部或测试/仓库工具；也不通过软链接绕过。

客户端入口示例：

```ts
import type { PluginClientContext } from "@getpaseo/plugin/client";

export default function contribute(client: PluginClientContext) {
  const remove = client.addCommandCenterItem({
    id: "prompt-tools-open",
    title: "提示词工具",
    icon: "Text",
    context: "global",
    onSelect({ openSettings }) {
      // 传入自身配置页 ID 时，壳会透明打开功能集并直达本功能配置页
      openSettings("prompt-tools-settings");
    },
  });
  return remove;
}
```

服务端入口、RPC、hooks、provider 和其他能力全部使用 Paseo 原生 API。贡献函数同步返回 cleanup，cleanup 可以异步；异步初始化应在函数内部管理，并在关闭后阻止迟到结果产生副作用。

### 服务端业务 RPC

Paseo 0.22.1 仍在插件同步贡献返回后发布 RPC 与订阅名称快照，后续 `server.handle` 不会更新宿主目录。壳读取开关是异步的，因此业务 RPC 及 `defineSubscription` 订阅必须放在可选的 `server/rpc.ts(x)`，不能等到 `server/index.ts(x)` 启动后再声明。

`rpc` 入口直接接收原生 `PluginServerContext`，同步调用 `server.handle` 并返回原生 cleanup。它只声明处理函数，不读取业务设置、启动监听、注册业务 hooks 或执行请求。功能在自己的 `server/` 内保存启用状态：`index` 启动后才允许 RPC 执行业务；未启用、启动失败、关闭及 cleanup 后均先拒绝调用，任何异步操作也须检查该次运行是否仍有效。脚手架 `npm run feature:new -- ... --rpc` 可直接生成该守卫模板。

配置 RPC 仍属于 `server/settings.ts(x)`，不受业务开关影响。

## 配置页面与可选配置积木

客户端 `settings.tsx` 导出原生描述符：

```tsx
import type { PluginSettingsScreenContribution } from "@getpaseo/plugin/client";
import { PromptToolsSettings } from "./ui/prompt-tools-settings";

export default {
  id: "prompt-tools-settings",
  title: "提示词工具",
  icon: "Settings",
  Component: PromptToolsSettings,
} satisfies PluginSettingsScreenContribution;
```

- 宿主只注册一个「功能集」设置入口（`zeonest-features`）。壳在该页内部按 `feature.id` 切换到描述符的 `Component`，原样传入宿主的 `PluginSurfaceProps`，并在顶部统一提供「返回功能集」、功能运行状态/版本徽标和页面标题。
- 描述符的 `id` 必须在所有子功能间唯一且不能为 `zeonest-features`（构建期校验）。子功能或命令回调中调用 `openSettings("<own-settings-id>")` 时，壳会透明导航到 `zeonest-features` 并直接进入该子功能配置页。
- 壳不读取、解释、合并或重置子功能配置；页面可自由使用 `useSettings`、`useRpc`、文件或任何原生能力。

### 配置页交互规范与 `kit/client`

为避免各子功能配置页出现“漏重置 / 漏重新读取 / 误判 `save()` 返回值 / 重复大标题 / 重复嵌套 `ScrollView`”等问题，配置页应遵守以下统一体验约定：

1. **不重复大标题与外层滚动容器**：壳已渲染页面标题、返回按钮与滚动视口，子功能配置页直接从 `SettingsSection` / `SettingsCard` 开始即可。
2. **统一通用动作语义**：
   - **保存**：仅在存在未保存修改（dirty）且未发生远端 revision 冲突时可点击；必须检查 `settings.save()` 返回的 `boolean`（SDK 约定不抛错），返回 `false` 时保留草稿并显示明确错误，严禁误报“已保存”。
   - **放弃修改**：存在未保存修改时显示，一键丢弃本地草稿并恢复当前已同步值。
   - **恢复默认**：正常态下采用非破坏性语义——将默认值填回本地草稿并由用户确认保存；仅在 `status === "invalid"` 恢复损坏数据时显式调用 `settings.reset()`。
   - **重新读取**：始终可用，随时从宿主重新同步最新配置并清理本地草稿。
   - **远端冲突保护**：本地无修改时自动同步新 revision；存在未保存修改且远端 revision 变更时绝不静默覆盖用户输入，显示警告提示放弃修改或重新读取。
3. **可选复用 `kit/client`（推荐）**：
   对于基于 Paseo 原生 `defineSettings` + `useSettings` 的配置页，可直接从 `../../../kit/client` 按需导入无状态积木，无需手写百行状态机：
   - `useDraftSettings(definition, options?)`：封装草稿、revision 锁定、dirty/default 判断、自定义 `toDraft`/`parseDraft` 校验、防重入、保存/放弃/恢复默认/重新读取/重置与 `epoch`（作为 `SettingsInput` 的 `key`）。
   - `SettingsStateGate` / `SettingsStatusView`：统一呈现 `loading`、`error` 与 `invalid` 恢复卡片。
   - `SettingsActionBar`：统一呈现紧凑操作条与校验/保存/冲突/成功反馈。
   `kit/client` 完全可选、零壳耦合，不依赖任何壳内部状态；不使用原生 `useSettings` 的配置页可完全不用。

若使用原生 `defineSettings`，将定义放在 `features/<id>/shared/`，在 `features/<id>/server/settings.ts` 调用 `server.registerSettings`。原生设置文档必须能从 `{}` 解析出默认值，并使用版本化 schema。

## 新增与更新

1. 运行 `npm run feature:new -- --help`，按实际需求选择 `--runtime`、`--settings`、`--rpc`；脚手架自动生成 `docs/spec.md` 契约骨架与基础测试文件。
2. 先在 `features/<id>/docs/spec.md` 明确职责非目标、宿主契约与测试接缝，再实现完整功能与 `features/<id>/tests/` 行为测试（并在 `spec.md` 核心不变量中关联测试路径）。
3. 在 `features/<id>/README.md` 站在用户与运维视角说明行为、配置生效方式、数据访问和验证方法。
4. 运行 `npm run docs:features` 更新根 README 目录，运行 `npm run check` 与 `npm pack --dry-run --ignore-scripts`。
5. 按[开发与验证](development.md#真实-paseo-验收)经 `npm run preview -- acquire --deploy` 排队获取独立预览宿主互斥租约并部署验收，完成后立即执行 `npm run preview -- release` 释放队列，保持新增功能默认关闭；日常宿主仍需另行授权。

修改既有子功能前须先阅读其 `features/<id>/docs/spec.md` 核对核心不变量，涉及行为重构或配置/状态/RPC 契约变更时须先更新 `docs/spec.md` 再编码。修改展示信息、增加/删除入口或删除整个功能后，统一构建会自动重新扫描。除新增第三方依赖等合理例外，正常新增功能的手写代码只修改 `features/<id>/`，不修改壳、原生入口、根测试或构建清单。

## Paseo 原生注意事项

- 同一插件内注册 ID、RPC 名称、设置 ID 应唯一。建议加功能 ID 前缀；这只是避免原生冲突，不是壳的命名空间 API。
- 壳保留以下原生 ID，子功能不得占用：
  - 设置页：`zeonest-features`
  - 命令中心：`zeonest-settings`
  - 设置文档：`zeonest-shell`
  - 侧边栏容器：`zeonest-sidebar`
  - 服务端 RPC：`zeonest.shell.runtime`、`zeonest.shell.reload`
- 每个功能内不跨 `client/` 和 `server/` 导入，`shared/` 不引入 Node、React 或端专用 API/类型。客户端可按需导入 `kit/client`，不得依赖壳内部 helper 或其他功能。
- 新增可静态打包的第三方库置于根 `devDependencies` 并同步 lockfile，构建时随本端 bundle 内联分发。宿主库只使用 0.22.1 支持的模块路径，不导入 `zod/v4` 等未提供的宿主子路径。
- Paseo 0.20.0+（当前锁定 0.22.1）的插件 popover 为无外边距、无宿主滚动容器的原始有界画布（桌面 `minWidth: 280`、`maxWidth: 420`、`maxHeight: 440`，compact 最大 `80%` 视口高度），子功能 popover 须自管内边距与 `<ScrollView>` 滚动。
- 不在模块顶层产生业务副作用。所有子功能会静态导入，关闭时不执行 `index` 业务贡献；`rpc` 仅声明拒绝关闭状态的处理函数。
- 关闭后不应继续注册 hooks、观察 agent、启动进程或发送业务请求；把这些行为放在业务入口，而非始终运行的配置入口。
- 释放自己的计时器、watcher、订阅、句柄、进程和原生注册。不要假设另一个子功能一定启用。
- React Native UI 使用主题 token，适配 compact；客户端不能使用 Node/DOM 或未打包且未由宿主提供的运行时模块。
- 涉及文件写入、外部网络、凭据或 agent 自动操作时，由功能明确说明并采取适当授权。

参考：[Paseo 插件文档](https://paseo.sh/docs/plugins)、[原生 API](https://paseo.sh/docs/plugins/reference)。在线文档可能领先已发布版本，始终以仓库锁定 SDK 的类型和实际宿主能力校验。
