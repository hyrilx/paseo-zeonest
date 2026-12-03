import { View } from "react-native";
import { isObject, stringList, type JsonObject } from "../shared/config";
import { codemodeToolRules, resolveCodemode } from "../shared/management";
import { Banner, Button, DetailGrid, DetailGridRow, SegmentedControl } from "./components";
import { Caption, Field, Heading, row, type Theme } from "./layout";

type Set = (path: string[], value: unknown) => void;
const inherited = (value: unknown) => Array.isArray(value) ? stringList(value) : undefined;
const autoLabel = (value: boolean) => value ? "自动启用" : "不自动启用";

export function McpCodeMode({
  theme,
  project,
  settings,
  global,
  mcp,
  globalMcp,
  settingsLocked,
  mcpLocked,
  changeSettings,
  changeMcp,
}: {
  theme: Theme;
  project: boolean;
  settings: JsonObject;
  global: JsonObject;
  mcp: JsonObject;
  globalMcp: JsonObject;
  settingsLocked: boolean;
  mcpLocked: boolean;
  changeSettings: Set;
  changeMcp: Set;
}) {
  const globalRules = project ? inherited(global.defaultTools) : inherited(settings.defaultTools);
  const projectRules = project ? inherited(settings.defaultTools) : undefined;
  const always = resolveCodemode(globalRules, projectRules);
  const cfg = isObject(settings.codemode) ? settings.codemode : {};
  const fromGlobal = project && isObject(global.codemode) ? global.codemode : {};
  const auto = mcp.autoEnableCodemode;
  const fallback = !project || globalMcp.autoEnableCodemode !== false;
  const localMode = typeof cfg.mode === "string" ? cfg.mode : "";
  const fallbackMode = fromGlobal.mode === "only" ? "仅代码模式" : "允许常规工具";
  const extensionRules = [...(project ? stringList(global.extensions) : []), ...stringList(settings.extensions)];
  const builtinOff = extensionRules.findLast((rule) => rule === "+builtin:codemode" || rule === "-builtin:codemode") === "-builtin:codemode";

  return (
    <View style={{ gap: 14 }}>
      <Heading
        title="代码模式（Code Mode）"
        theme={theme}
        detail={project ? "项目受信任后，Pi 才会加载项目级代码模式配置。" : "控制 Pi 如何将多个 MCP 工具聚合到脚本沙箱中按需调用，减少上下文占用。"}
      />

      {builtinOff && (
        <Banner theme={theme} tone="warning">
          内置 codemode 扩展已停用。请先在「插件 → Pi 内置扩展」重新启用 codemode。
        </Banner>
      )}

      <DetailGrid theme={theme}>
        <DetailGridRow theme={theme} label="启动策略" first>
          <View style={{ gap: 6 }}>
            <SegmentedControl
              label="代码模式启动策略"
              theme={theme}
              disabled={settingsLocked || project}
              value={always ? "always" : "automatic"}
              options={[
                { value: "automatic", label: "按需启用（默认）" },
                { value: "always", label: "启动时启用" },
              ]}
              onChange={(next) => changeSettings(["defaultTools"], codemodeToolRules(globalRules, next === "always"))}
            />
            <Caption theme={theme}>
              {project
                ? "此处显示与项目 defaultTools 合并后的启动策略；请在全局范围修改默认策略。"
                : always
                  ? "每次启动新会话都会默认开启代码模式（写入 defaultTools）。"
                  : "仅在需要或由 MCP 服务器自动触发时启用代码模式。"}
            </Caption>
          </View>
        </DetailGridRow>

        <DetailGridRow theme={theme} label="工具模式">
          <View style={{ gap: 6 }}>
            <SegmentedControl
              label="代码模式工具模式"
              theme={theme}
              disabled={settingsLocked}
              value={localMode || "inherit"}
              options={[
                { value: "inherit", label: project ? `继承（${fallbackMode}）` : "Pi 默认" },
                { value: "on", label: "允许常规工具 (on)" },
                { value: "only", label: "仅代码模式 (only)" },
              ]}
              onChange={(value) => changeSettings(["codemode", "mode"], value === "inherit" ? undefined : value)}
            />
            <Caption theme={theme}>
              on：常规内置与扩展工具继续直接暴露给模型；only：所有工具仅通过代码模式脚本调用。
            </Caption>
          </View>
        </DetailGridRow>

        <DetailGridRow theme={theme} label="内联预算">
          <View style={{ gap: 6 }}>
            <Field
              label="内联工具声明预算（token）"
              mono
              value={typeof cfg.inlineBudget === "number" ? String(cfg.inlineBudget) : ""}
              placeholder={String(typeof fromGlobal.inlineBudget === "number" ? fromGlobal.inlineBudget : 3000)}
              theme={theme}
              disabled={settingsLocked}
              onChangeText={(value) => {
                if (/^\d*$/.test(value) && Number.isSafeInteger(Number(value))) {
                  changeSettings(["codemode", "inlineBudget"], value ? Number(value) : undefined);
                }
              }}
              action={
                typeof cfg.inlineBudget === "number" ? (
                  <Button label="恢复默认" small theme={theme} disabled={settingsLocked} onPress={() => changeSettings(["codemode", "inlineBudget"], undefined)} />
                ) : undefined
              }
            />
            <Caption theme={theme}>超出该 token 预算的工具声明将延迟按需加载；留空使用继承/默认值。</Caption>
          </View>
        </DetailGridRow>

        <DetailGridRow theme={theme} label="MCP 按需启用">
          <View style={{ gap: 6 }}>
            <SegmentedControl
              label="MCP 按需启用代码模式"
              theme={theme}
              disabled={mcpLocked}
              value={typeof auto === "boolean" ? String(auto) : "inherit"}
              options={[
                { value: "inherit", label: `${project ? "继承" : "默认"}（${autoLabel(fallback)}）` },
                { value: "true", label: "自动启用" },
                { value: "false", label: "不自动启用" },
              ]}
              onChange={(value) => changeMcp(["autoEnableCodemode"], value === "inherit" ? undefined : value === "true")}
            />
            <Caption theme={theme}>配置了使用 codemode 暴露方式的 MCP 服务器时，是否自动激活代码模式。</Caption>
          </View>
        </DetailGridRow>

        <DetailGridRow theme={theme} label="沙箱环境" tone="muted">
          <View style={row}>
            <Caption theme={theme}>本页不主动探测宿主沙箱，实际执行环境由宿主 Pi 会话决定。</Caption>
          </View>
        </DetailGridRow>
      </DetailGrid>
    </View>
  );
}
