import { mkdir, writeFile, lstat, rm, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { FEATURE_DESCRIPTION_RULES, formatTagTaxonomyHint, projectRoot, validateMetadata } from "./features.mjs";

export function readLockedSdkVersion(root = projectRoot) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const raw = pkg?.devDependencies?.["@getpaseo/plugin"] ?? pkg?.dependencies?.["@getpaseo/plugin"];
    if (typeof raw === "string" && raw.trim()) {
      return raw.trim().replace(/^[~^]/, "");
    }
  } catch {
    // Fall back to the repository's current baseline in minimal temp fixtures without package.json.
  }
  return "0.20.0";
}

function renderFeatureSpec(metadata, runtime, settings, rpc, includeTests, sdkBaseline, updatedDate) {
  const { id, name, description } = metadata;
  const runtimeSummary =
    runtime === "both"
      ? "`client/index.ts` 与 `server/index.ts` 双端贡献"
      : `\`${runtime}/index.ts\` 单端贡献`;
  const settingsSummary = settings
    ? `使用 Paseo 原生 \`defineSettings\`（\`${id}-preferences\`，版本 1，空对象 \`{}\` 可解析默认值），配置页复用 \`kit/client\` 草稿控制器`
    : "无独立配置页与持久化设置文档";
  const rpcSummary = rpc
    ? `业务 RPC 在 \`server/rpc.ts\` 同步预注册，未启用、启动失败或 cleanup 后均通过 \`server/activation.ts\` 拒绝业务 IO`
    : "不声明服务端业务 RPC 或订阅";
  const uiSummary =
    runtime === "server"
      ? "纯服务端功能，无客户端 UI。"
      : "遵循 Paseo 主题 token 并适配宽屏与 compact 窄屏；若使用 Popover 须自管内边距与 `<ScrollView>`。";
  const invariantLink = includeTests
    ? "[feature.test.ts](../tests/feature.test.ts)"
    : runtime === "server"
      ? "[index.ts](../server/index.ts)"
      : "[index.ts](../client/index.ts)";
  const invariantLine = rpc
    ? `- 未启用、启动失败或执行 cleanup 后，所有业务 RPC 必须立即拒绝调用，不产生任何业务副作用（验证：${invariantLink}）。`
    : settings
      ? `- 配置文档必须支持从空对象 \`{}\` 安全解析默认值，且保存前不污染已同步状态（验证：${invariantLink}）。`
      : `- 模块顶层不执行任何注册、IO 或计时器副作用，所有资源在 cleanup 时幂等释放（验证：${invariantLink}）。`;

  return [
    "---",
    `feature: ${id}`,
    "status: draft",
    `sdkBaseline: ${sdkBaseline}`,
    `updated: ${updatedDate}`,
    "---",
    "",
    `# ${name} 规格契约`,
    "",
    "## 领域术语与边界",
    "",
    `- **职责范围（Scope）**：${description}`,
    "- **核心术语**：在编码前补充本功能专有概念定义，保持代码、测试与文档命名一致。",
    "- **非目标（Non-Goals）**：不跨功能共享私有状态，不依赖壳内部实现，不在模块顶层产生副作用。",
    "",
    "## 运行端与宿主契约",
    "",
    `- **分端入口与生命周期**：${runtimeSummary}；${rpcSummary}。`,
    `- **状态与持久化契约**：${settingsSummary}。`,
    `- **界面与交互约束**：${uiSummary}`,
    `- **公开测试接缝（Test Seams）**：自动化测试入口为 \`npm test -- features/${id}/tests\`；真实宿主与视觉验收须经 \`npm run preview -- acquire --deploy\` 排队获取独立预览宿主租约，完成后立即执行 \`npm run preview -- release\`。`,
    "",
    "## 核心不变量",
    "",
    invariantLine,
    "",
    "## 决策与否决记录",
    "",
    "| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |",
    "| --- | --- | --- | --- |",
    `| ${updatedDate} | 初始化 \`${id}\`（运行端：\`${runtime}\`） | — | 需求或 Paseo SDK 基线变化时更新 |`,
    "",
  ].join("\n");
}

export function featureFiles(metadata, runtime = "both", settings = false, options = {}) {
  validateMetadata(metadata, metadata.id);
  if (!["client", "server", "both"].includes(runtime)) throw new Error("Runtime must be client, server, or both");
  const rpc = Boolean(options.rpc);
  const includeTests = options.tests !== false;
  const includeSpec = options.spec !== false;
  const sdkBaseline = options.sdkBaseline ?? readLockedSdkVersion(options.root ?? projectRoot);
  const updatedDate = options.date ?? new Date().toISOString().slice(0, 10);
  if (rpc && runtime === "client") {
    throw new Error("--rpc requires server or both runtime");
  }
  const { id, name } = metadata;
  const title = JSON.stringify(name);
  const files = {
    ["features/" + id + "/feature.json"]: JSON.stringify(metadata, null, 2) + "\n",
    [`features/${id}/README.md`]: [
      `# ${name}`,
      "",
      metadata.description,
      "",
      "## 实现",
      "",
      "使用 Paseo 原生 SDK 实现本功能；配置、数据、权限和资源清理由本功能自行管理。",
      "",
      "## 验收",
      "",
      "记录实际行为、数据访问、失败处理和验证命令后再集成使用。新增功能默认关闭。",
      "",
      "```bash",
      `npm test -- features/${id}/tests`,
      "npm run check",
      "# 独立预览宿主验收（自动互斥排队，完成后立即释放）",
      "npm run preview -- acquire --deploy",
      "npm run preview -- release",
      "```",
      "",
    ].join("\n"),
  };
  if (includeSpec) {
    files["features/" + id + "/docs/spec.md"] = renderFeatureSpec(
      metadata,
      runtime,
      settings,
      rpc,
      includeTests,
      sdkBaseline,
      updatedDate,
    );
  }
  for (const side of ["client", "server"]) {
    if (runtime !== "both" && runtime !== side) continue;
    const type = side === "client" ? "PluginClientContext" : "PluginServerContext";
    if (side === "server" && rpc) {
      files["features/" + id + "/server/index.ts"] = `import type { ${type} } from "@getpaseo/plugin/server";\n`
        + 'import { activateFeature } from "./activation";\n\n'
        + `export default function contribute(_server: ${type}) {\n`
        + "  const deactivate = activateFeature();\n"
        + "  return () => {\n"
        + "    deactivate();\n"
        + "  };\n"
        + "}\n";
    } else {
      files["features/" + id + "/" + side + "/index.ts"] = 'import type { ' + type
        + ' } from "@getpaseo/plugin/' + side + '";\n\n'
        + "export default function contribute(_" + side + ": " + type + ") {\n"
        + "  return () => {};\n}\n";
    }
  }
  if (rpc) {
    files["features/" + id + "/shared/contracts.ts"] = 'import { defineRpc } from "@getpaseo/plugin";\nimport { z } from "zod";\n\n'
      + `export const pingRpc = defineRpc({\n`
      + `  name: ${JSON.stringify("zeonest." + id + ".ping")},\n`
      + "  input: z.object({}),\n"
      + "  output: z.object({ ok: z.boolean() }),\n"
      + "});\n";
    files["features/" + id + "/server/activation.ts"] = "let currentToken: symbol | null = null;\n\n"
      + "export function activateFeature(): () => void {\n"
      + "  const token = Symbol(" + JSON.stringify(id) + ");\n"
      + "  currentToken = token;\n"
      + "  return () => {\n"
      + "    if (currentToken === token) currentToken = null;\n"
      + "  };\n"
      + "}\n\n"
      + "export function assertFeatureActive(): symbol {\n"
      + "  if (!currentToken) throw new Error(" + JSON.stringify(name + " 未启用或已停止。") + ");\n"
      + "  return currentToken;\n"
      + "}\n\n"
      + "export function isTokenActive(token: symbol): boolean {\n"
      + "  return currentToken === token;\n"
      + "}\n";
    files["features/" + id + "/server/rpc.ts"] = 'import type { PluginServerContext } from "@getpaseo/plugin/server";\n'
      + 'import { pingRpc } from "../shared/contracts";\n'
      + 'import { assertFeatureActive } from "./activation";\n\n'
      + "export default function contributeRpc(server: PluginServerContext) {\n"
      + "  let closed = false;\n"
      + "  server.handle(pingRpc, () => {\n"
      + "    if (closed) throw new Error(" + JSON.stringify(name + " 未启用或已停止。") + ");\n"
      + "    assertFeatureActive();\n"
      + "    return { ok: true };\n"
      + "  });\n"
      + "  return () => {\n"
      + "    closed = true;\n"
      + "  };\n"
      + "}\n";
  }
  if (settings) {
    files["features/" + id + "/shared/settings.ts"] = 'import { defineSettings } from "@getpaseo/plugin";\nimport { z } from "zod";\n\n'
      + "export const preferencesSchema = z.object({});\n\n"
      + "export type Preferences = z.infer<typeof preferencesSchema>;\n\n"
      + "export const preferences = defineSettings({\n  id: " + JSON.stringify(id + "-preferences")
      + ',\n  scope: "host",\n  version: 1,\n  schema: preferencesSchema,\n});\n';
    files["features/" + id + "/server/settings.ts"] = 'import type { PluginServerContext } from "@getpaseo/plugin/server";\n'
      + 'import { preferences } from "../shared/settings";\n\n'
      + "export default function contributeSettings(server: PluginServerContext) {\n"
      + "  server.registerSettings(preferences);\n  return () => {};\n}\n";
    files["features/" + id + "/client/settings.tsx"] =
      'import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";\n'
      + 'import { SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";\n'
      + 'import { View } from "react-native";\n'
      + 'import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";\n'
      + 'import { preferences } from "../shared/settings";\n\n'
      + "function Settings({ theme, layout }: PluginSurfaceProps) {\n"
      + "  const controller = useDraftSettings(preferences);\n"
      + "  return (\n"
      + "    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>\n"
      + "      <SettingsStateGate controller={controller}>\n"
      + "        {() => (\n"
      + "          <SettingsSection key={controller.epoch} title=\"配置项\">\n"
      + "            <SettingsCard>\n"
      + '              <SettingsRow label="暂无配置项" hint="在此添加原生 SettingsSwitch / SettingsSelect / SettingsInput 控件。" />\n'
      + "            </SettingsCard>\n"
      + "          </SettingsSection>\n"
      + "        )}\n"
      + "      </SettingsStateGate>\n"
      + '      <SettingsActionBar controller={controller} theme={theme} layout={layout} hint="保存后生效方式请在此说明。" />\n'
      + "    </View>\n"
      + "  );\n"
      + "}\n\n"
      + "export default {\n  id: " + JSON.stringify(id + "-settings") + ",\n  title: " + title
      + ',\n  icon: "Settings",\n  Component: Settings,\n} satisfies PluginSettingsScreenContribution;\n';
  }
  if (includeTests) {
    files["features/" + id + "/tests/feature.test.ts"] = 'import assert from "node:assert/strict";\n'
      + 'import test from "node:test";\n'
      + (settings ? 'import { preferences } from "../shared/settings";\n' : "")
      + (rpc ? 'import { activateFeature, assertFeatureActive } from "../server/activation";\n' : "")
      + "\n"
      + `test(${JSON.stringify(id + " starter behavior")}, () => {\n`
      + (settings ? "  assert.deepEqual(preferences.schema.parse({}), {});\n" : "")
      + (rpc
        ? "  assert.throws(() => assertFeatureActive(), /未启用或已停止/);\n"
          + "  const stop = activateFeature();\n"
          + "  assert.ok(assertFeatureActive());\n"
          + "  stop();\n"
          + "  assert.throws(() => assertFeatureActive(), /未启用或已停止/);\n"
        : "")
      + (!settings && !rpc ? "  assert.ok(true);\n" : "")
      + "});\n";
  }
  return files;
}

export async function createFeature(root, metadata, runtime, settings, options = {}) {
  let author = metadata.author;
  try {
    const localAuthor = await readFile(path.join(root, ".author"), "utf8");
    author = localAuthor.trim() || author;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const files = featureFiles({ ...metadata, author }, runtime, settings, { ...options, root });
  // Reject any pre-existing subtree rather than merging or overwriting user code.
  const directories = [path.join(root, "features", metadata.id)];
  for (const directory of directories) {
    try { await lstat(directory); throw new Error("Feature path already exists: " + directory); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  try {
    for (const [relative, content] of Object.entries(files)) {
      const target = path.join(root, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, { flag: "wx" });
    }
  } catch (error) {
    for (const directory of directories) await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return Object.keys(files);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        name: { type: "string" }, description: { type: "string" }, author: { type: "string" },
        version: { type: "string", default: "0.1.0" }, tag: { type: "string", multiple: true, default: [] },
        runtime: { type: "string", default: "both" }, settings: { type: "boolean", default: false },
        rpc: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) {
      console.log('npm run feature:new -- <id> --name "名称" --description "说明。" [--author "作者"] [--runtime client|server|both] [--settings] [--rpc] --tag <领域> --tag <生态> [--tag <入口>]\n'
        + "优先使用仓库根目录的 .author；文件不存在或为空时须提供 --author。\n"
        + "默认在 features/<id>/docs/spec.md 生成活体契约骨架并关联初始测试。\n"
        + "--rpc 仅适用于 server/both 运行端，将生成同步 RPC 声明与未启用守卫模板。\n"
        + `简介要求：单行中文陈述句，${FEATURE_DESCRIPTION_RULES.minLength}~${FEATURE_DESCRIPTION_RULES.maxLength} 字（推荐 35~58 字），以中文句号「。」结尾。\n`
        + `标签要求：按 [领域, 生态, 入口?] 顺序传入 2~3 个受控标签（${formatTagTaxonomyHint()}）。\n`
        + "若现有词表确实无法表达新功能，请向维护者提出扩充受控词表后再使用。");
    } else {
      if (positionals.length !== 1) throw new Error("Provide exactly one feature ID; use --help for usage");
      const metadata = { id: positionals[0], name: values.name, description: values.description,
        version: values.version, tags: values.tag, author: values.author };
      const files = await createFeature(projectRoot, metadata, values.runtime, values.settings, { rpc: values.rpc });
      console.log("Created " + files.length + " files. Implement the feature, then run npm run check.");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
