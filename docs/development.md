# 开发与验证

## 环境与依赖

要求 Node.js 22+、npm 和 Paseo 0.20.0+。执行 `npm ci --ignore-scripts` 安装锁定开发依赖。SDK 固定为 `@getpaseo/plugin@0.20.0`，不能用在线文档里的新 API 替代该版本类型。

宿主提供 SDK、React、React Native、TanStack Query 与 Zod，保持 external。可静态打包的普通第三方库与开发工具一并维护在根 `devDependencies` 与 `package-lock.json` 中，构建时由 esbuild 静态打入对应端 bundle，不保留悬空的 npm 导入，因此预构建包无需 `node_modules`。若未来确需无法打包的原生模块、外部运行资源或独立安装步骤，须另行决定和验证，不暗中改变安装模型。

类型检查按运行端严格隔离（由 `tools/typecheck.mjs` 驱动）：
- `shared`：不含 Node 与 React 全局类型，仅提供最小跨端标准 JS 运行时类型。
- `client`（含 `kit/client` 与内存客户端组合入口）：仅含 React 类型与跨端标准类型，禁止 Node 全局类型（如 `process`、`Buffer`）。
- `server`（含内存服务端组合入口）：仅含 Node 类型，禁止 React/JSX 全局类型。
- `tests`（`tsconfig.tests.json`）：覆盖根测试与递归功能测试，排除 fixtures。

## 命令

| 命令 | 目的 |
| --- | --- |
| `npm run feature:new -- --help` | 查看单目录功能脚手架参数（支持 `--settings`、`--rpc`） |
| `npm run hooks:install` | 每次克隆后启用本仓库的 pre-commit hook，不改全局配置 |
| `npm run docs:features` | 从 `feature.json` 更新 README 的功能目录生成区 |
| `npm run docs:features -- --check` | 仅检查 README 功能目录是否同步，过期时失败且不写入 |
| `npm run docs:check` | 校验 `docs/adr/` 索引、`features/<id>/docs/spec.md` 结构/测试链接与文档相对链接，阻断主干遗留临时计划 |
| `npm run typecheck` | 运行分端（shared/client/server）、内存组合入口和测试的 TypeScript 检查 |
| `npm test` | 递归运行单元测试（默认跳过耗时打包测试）；支持过滤参数如 `npm test -- ui` 或 `npm test -- tests/shell.test.ts` |
| `npm run test:package` | 单独运行干净源码准备、打包与无依赖预构建包集成测试 |
| `npm run build` | 运行端类型/源码边界/配置页 ID 唯一性校验，输出双端 bundle，检查原生入口图与 external（不修改 README） |
| `npm run bundle:check` | 仅检查已构建的产物 |
| `npm run check` | 全量校验：`typecheck` + `docs:features -- --check` + `docs:check` + `test` + `test:package` + `build` |
| `npm pack --dry-run --ignore-scripts` | 已构建后审查包内容，不发布 |

构建按功能 ID 稳定排序，校验目录/ID 匹配、六项元信息、`README.md` 存在、SemVer、标签、入口冲突、配置页 `id` 唯一性及至少一个业务入口。没有需人工维护的接线清单。`client/` 和 `server/` 是保留输出目录，构建时会删除重建；不在里面放手写文件。

### README 功能目录与提交 hook

`features/<id>/feature.json` 是六项展示元信息的唯一来源。生成器复用构建扫描与校验，在 README 的 `zeonest:features:start` / `zeonest:features:end` HTML 注释之间生成按 ID 排序的表格，包含名称、ID、描述、版本、标签和作者，并链接到功能 README；只替换生成区。生成结果随源码提交，供仓库页面直接展示，不是运行期接线清单。

每次克隆后运行 `npm run hooks:install`，将本仓库 `core.hooksPath` 设为 `.githooks`。命令会替换本仓库已有的 hooksPath；已有自定义 hook 时先合并。仓库不会通过 npm 生命周期脚本或安装插件自动配置 Git hook。

`pre-commit` 在暂存的功能元数据或 README 变更时运行：将 Git 暂存区检出到临时目录，使用同一生成器更新暂存的 README，并将生成区同步到工作区。未暂存的功能不进入表格；README 手写部分保持各自在暂存区和工作区中的内容。无效元信息或生成区标记会阻止提交，临时目录会清理。

也可手动运行 `npm run docs:features` 后提交 README；`npm run check` 会运行 `npm run docs:features -- --check` 确保目录同步，而 `npm run build` 保持纯构建不改写工作区文档。

源码边界检查覆盖静态 import/export、type-only、import 类型查询、类型引用和传递依赖。运行源码不得导入测试/fixtures、仓库根开发工具、根模块、其他功能或壳内部实现；`kit/client/` 仅允许被客户端源码按需导入且自身不得依赖壳、功能或 Node。本端的业务 `tools/` 子目录是普通运行源码，不按目录名拒绝。shared 不引入任何端专用依赖。第三方声明与运行实现均检查，拒绝非静态模块加载及运行源码软链接。

本地 `.svg` 静态导入使用既有 esbuild 文本 loader，源级检查仍校验词法/真实路径归属，不泛化放行未知或缺失的导入。

产物检查只允许原生入口及本端 `bundle.js` 两个模块出现在宿主的本地输入图中。所有本地实现均已打入 bundle，不留下 features/shell/kit/tests 路径导入。宿主库不打包第二份；服务端 Node 内建模块可 external。

## 源码安装与预构建包

Paseo 0.20.0 支持 manifest `build` 的 argv 数组，准备命令与目录归属以固定版本源码为准：

- [manifest](https://github.com/getpaseo/paseo/blob/v0.20.0/packages/server/src/server/plugins/manifest.ts)
- [准备命令执行](https://github.com/getpaseo/paseo/blob/v0.20.0/packages/server/src/server/plugins/preparation-build.ts)
- [宿主编译器](https://github.com/getpaseo/paseo/blob/v0.20.0/packages/server/src/server/plugins/compiler-build.ts)
- [宿主模块](https://github.com/getpaseo/paseo/blob/v0.20.0/packages/server/src/server/plugins/plugin-sdk-specifiers.ts)

仓库的 manifest 声明：

```json
{ "build": [["node", "tools/prepare.mjs"]] }
```

同一个小入口处理两种明确的内容：

1. **本地/Git 源码目录**存在 `shell/`：执行 `npm ci --include=dev --ignore-scripts`，再 `npm run build`。因此 Git 不需要提交产物，也不依赖宿主获取源码时可能跳过的 npm 生命周期脚本。明确包含 dev 是因为构建工具与所有待内联库都在 `devDependencies` 中。
2. **预构建包**不含 `shell/`：只校验两个入口与两个 bundle 存在，不安装依赖、不调用缺失的源码工具。该入口自身仅使用 Node 内建模块，随运行包分发。当前预构建包无 `dependencies`，无需 `node_modules`。

`npm pack` 的 prepack 也使用这个准备入口。使用 `--ignore-scripts` 做 dry-run 时必须先 build/check，不能把旧产物当成新版本。

运行包白名单为 manifest、README、OVERVIEW、插件图标（`assets/icon.png`）、两个固定入口、两个 bundle 及其原生类型声明，以及 `tools/prepare.mjs`。不包含 `shell/`、`kit/`、`features/` 手写源码、原始 SVG（`assets/icon.svg`）、测试、fixtures、其余开发工具、skills 或 docs。

## 自动化覆盖

根 `tests/` 承载壳（`shell.test.ts`、`ui.test.ts`、`reload.test.ts`）、配置积木（`kit.test.ts`）、工具与边界（`tooling.test.ts`、`readme.test.ts`）以及干净源码准备与预构建包集成测试（`package.test.ts`）；功能自有测试放在 `features/<id>/tests/`。

覆盖默认关闭、未知 ID、待生效状态与撤销、固定服务端快照、客户端重试与单功能启动错误隔离、透明 `openSettings` 子配置直达、原生 `Modal` 浮层侧边栏折叠卷轴区与实时排序/常驻、两端异步关闭、清理顺序/幂等与失败、配置积木草稿/校验/冲突/恢复默认/重新读取，以及空功能集、脚手架（含 `--settings` / `--rpc`）、元信息/README/配置 ID 冲突、分端类型隔离、源码边界与打包集成测试。

## 真实 Paseo 验收

> 本文节为 Zeonest 仓库内端到端与视觉验收的**唯一权威参考**；`.agents/skills/zeonest-shell` 与 `.agents/skills/zeonest-feature` 统一遵循此处定义。

### 独立预览宿主（已获长期授权）

worktree 开发模式下，已获长期授权在独立预览宿主上更新 `zeonest` 并在浏览器内完成端到端测试与视觉验收，无需合入 `main`、推送远端或触碰日常宿主：

- 预览宿主目录（`--home`）：`~/.paseo-zeonest-preview`（`$HOME/.paseo-zeonest-preview`）
- 监听地址与 Web UI：`http://127.0.0.1:6799`（Zeonest 设置页：`http://127.0.0.1:6799/settings/hosts/srv_ac1vmF5PAK5F/plugins/zeonest`）
- 预期 `serverId`：`srv_ac1vmF5PAK5F`
- 插件来源：本地 Git 仓库 `git:file:///Users/hyrilx/02-dev/paseo-zeonest`（Paseo 按 `--ref` 检出到预览宿主自身目录并独立构建，不绑定任务 worktree 路径）

每轮在任务 worktree 本地提交后，先清理环境并核对宿主身份，再按完整 SHA 更新并检查运行态：

```bash
unset PASEO_HOME PASEO_HOST
preview="$HOME/.paseo-zeonest-preview"
ref="$(git rev-parse HEAD)"
test "$(paseo daemon status --home "$preview" --json | jq -r .serverId)" = srv_ac1vmF5PAK5F
paseo plugin update zeonest --ref "$ref" --home "$preview" --json
paseo plugin ls zeonest --home "$preview" --json
```

确认输出中 `status == "running"` 且 `installation.currentRevision == "$ref"` 后，在浏览器打开预览宿主页面完成验收；对照基线或回退时再次执行 `--ref <目标SHA> --home "$preview"` 即可。排查问题查看 `paseo plugin logs zeonest --home "$preview"`。

### 安全边界

- 预览宿主未运行、`serverId` 或监听地址不匹配、或 `zeonest` 未按本地 Git 源安装时，**立即停止并报告阻塞**，不得回退到日常宿主。
- 预览宿主只隔离 Paseo 会话与插件设置，不隔离同一操作系统用户的文件系统；验收涉及文件、Pi 配置或外部状态读写时，必须使用独立临时目录和样例数据，不得改动用户日常数据。
- 日常宿主（`~/.paseo`）不在上述许可范围内，未经额外授权不得安装、更新、启用或重载插件；不修改任何 daemon 的 `pluginsEnabled`，不启动或重启 daemon。

### UI 与浏览器验收规范

1. 涉及可见界面、布局、样式或交互改动时，实现前加载 `design-taste-frontend` 技能指导视觉层级、间距、可访问性与反馈，但实现严格遵守本仓库 React Native、Paseo 原生组件、主题 token、compact 与 SDK 边界，不引入新依赖。
2. 浏览器验收使用 `agent-browser` CLI 或环境提供的 Paseo MCP `browser_*` 工具；截图存入临时目录（不提交到仓库）并实际读取图片核查像素表现，不能仅看源码或文本快照。
3. 验收需覆盖：
   - 宽屏与 compact（如 390px 窄屏）布局、明暗主题对比度与长文本换行；
   - 搜索（含按 ID / 清除按钮 / 标签点击）、状态筛选、侧边栏折叠区管理展开/排序/常驻；
   - 开关保存与待生效提示、撤销变更、自重载按钮仅影响预览宿主；
   - 子功能配置页切换（含状态徽标）、返回滚动与筛选恢复；
   - 侧边栏折叠卷轴区悬停/点击展开、浮层定位不遮挡/不推挤、`Escape` 关闭与选中态提示；
   - 加载、空结果、冲突或启动错误提示。
4. 交付时记录预览宿主版本、已更新的提交 SHA、视口与主题组合、已验证状态与操作、截图路径及未解决问题；若受阻须如实说明，不得声称视觉或端到端验收通过。

## 发布与维护

保持 `private: true`，此次不发布。插件整体版本和功能展示版本分别维护。引入新 SDK API 前必须同步依赖、manifest 最低版本、自动化与真实宿主验证记录。
