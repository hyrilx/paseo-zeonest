import { Pressable, Text, View } from "react-native";
import { SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { isObject, stringList, type JsonObject } from "../shared/config";
import { applyToolPreset, BUILTIN_TOOLS, resolveBuiltinTools, setBuiltinToolEnabled, TOOL_PRESETS } from "../shared/management";
import { Badge, Button, NativeControlRow, SectionCard, SegmentedControl } from "./components";
import { Caption, Field, Heading, row, type Theme } from "./layout";

type QueueMode = "one-at-a-time" | "all";
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export function GeneralSettingsPane({
  theme,
  project,
  disabled,
  settings,
  global,
  agentDir,
  directory,
  onChangeProperty,
  onOpenModels,
  onOpenSource,
}: {
  theme: Theme;
  project: boolean;
  disabled: boolean;
  settings: JsonObject;
  global: JsonObject;
  agentDir: string;
  directory: string;
  onChangeProperty(path: (string | number)[], value: unknown): void;
  onOpenModels(): void;
  onOpenSource(kind: "settings" | "models" | "mcp"): void;
}) {
  const c = theme.colors;
  const effectiveDefaultTools = Array.isArray(settings.defaultTools)
    ? stringList(settings.defaultTools)
    : project && Array.isArray(global.defaultTools)
      ? stringList(global.defaultTools)
      : undefined;
  const activeTools = resolveBuiltinTools(effectiveDefaultTools);
  const currentPreset = (Object.entries(TOOL_PRESETS) as [keyof typeof TOOL_PRESETS, readonly string[]][])
    .find(([, tools]) => tools.length === activeTools.length && tools.every((t) => activeTools.includes(t)))?.[0];

  const queueValue = (key: "steeringMode" | "followUpMode"): QueueMode => {
    const raw = settings[key] ?? (project ? global[key] : undefined);
    return raw === "all" ? "all" : "one-at-a-time";
  };

  const compaction = isObject(settings.compaction) ? settings.compaction : {};
  const globalCompaction = project && isObject(global.compaction) ? global.compaction : {};
  const compactionEnabled = typeof compaction.enabled === "boolean"
    ? compaction.enabled
    : typeof globalCompaction.enabled === "boolean"
      ? globalCompaction.enabled
      : true;

  const defaultProvider = typeof settings.defaultProvider === "string"
    ? settings.defaultProvider
    : project && typeof global.defaultProvider === "string"
      ? global.defaultProvider
      : "";
  const defaultModel = typeof settings.defaultModel === "string"
    ? settings.defaultModel
    : project && typeof global.defaultModel === "string"
      ? global.defaultModel
      : "";
  const thinkingValue = typeof settings.defaultThinkingLevel === "string" ? settings.defaultThinkingLevel : "inherit";

  return (
    <View style={{ gap: 14 }}>
      <Heading
        title="常规设置"
        theme={theme}
        detail={project ? `项目范围 · ${directory}（未设置的项继承全局）` : `全局范围 · ${agentDir}`}
      />

      <SectionCard
        theme={theme}
        title="默认模型与思考"
        subtitle="控制新建 Pi 会话时默认选用的模型与思考深度。"
        action={<Button label="前往模型页" icon="Cpu" small theme={theme} onPress={onOpenModels} />}
      >
        <View style={row}>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field
              label="默认供应商"
              theme={theme}
              value={typeof settings.defaultProvider === "string" ? settings.defaultProvider : ""}
              placeholder={defaultProvider ? `继承 ${defaultProvider}` : "由 Pi 自动选择"}
              disabled={disabled}
              onChangeText={(next) => onChangeProperty(["defaultProvider"], next || undefined)}
            />
          </View>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field
              label="默认模型 ID"
              theme={theme}
              value={typeof settings.defaultModel === "string" ? settings.defaultModel : ""}
              placeholder={defaultModel ? `继承 ${defaultModel}` : "由 Pi 自动选择"}
              disabled={disabled}
              onChangeText={(next) => onChangeProperty(["defaultModel"], next || undefined)}
            />
          </View>
        </View>
        <NativeControlRow>
          <SettingsSelect
            label="默认思考等级"
            value={thinkingValue}
            disabled={disabled}
            options={[
              { label: project ? `继承全局（${String(global.defaultThinkingLevel ?? "Pi 默认")}）` : "使用 Pi 默认值", value: "inherit" },
              ...THINKING_LEVELS.map((level) => ({ label: level, value: level })),
            ]}
            onValueChange={(next) => onChangeProperty(["defaultThinkingLevel"], next === "inherit" ? undefined : next)}
          />
        </NativeControlRow>
      </SectionCard>

      <SectionCard
        theme={theme}
        title="内置工具（defaultTools）"
        subtitle="新会话默认启用的 Pi 内置工具。点击预设快速切换，或单独勾选。"
        action={
          <View style={row}>
            {([
              ["default", "默认"],
              ["read-only", "只读"],
              ["full", "全部"],
            ] as const).map(([key, label]) => (
              <Button
                key={key}
                label={label}
                small
                active={currentPreset === key}
                disabled={disabled}
                theme={theme}
                onPress={() => onChangeProperty(["defaultTools"], applyToolPreset(Array.isArray(settings.defaultTools) ? stringList(settings.defaultTools) : undefined, key))}
              />
            ))}
          </View>
        }
      >
        <View style={{ ...row, gap: 8 }}>
          {BUILTIN_TOOLS.map((tool) => {
            const on = activeTools.includes(tool);
            return (
              <Pressable
                key={tool}
                accessibilityRole="checkbox"
                accessibilityLabel={`内置工具 ${tool}`}
                accessibilityState={{ checked: on, disabled }}
                disabled={disabled}
                onPress={() => onChangeProperty(
                  ["defaultTools"],
                  setBuiltinToolEnabled(Array.isArray(settings.defaultTools) ? stringList(settings.defaultTools) : effectiveDefaultTools, tool, !on),
                )}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  minHeight: 32,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: on ? c.accent : c.border,
                  backgroundColor: on ? c.surface2 : pressed ? c.surface2 : c.surface0,
                  opacity: disabled ? 0.5 : 1,
                })}
              >
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: on ? c.accent : c.border }} />
                <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: on ? "600" : "400", fontFamily: "monospace" }}>
                  {tool}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Caption theme={theme}>
          当前启用 {activeTools.length} / {BUILTIN_TOOLS.length} 项；MCP 与扩展工具不受此列表移除。
        </Caption>
      </SectionCard>

      <SectionCard
        theme={theme}
        title="消息队列模式"
        subtitle="当 Agent 正在执行时，控制排队消息（Steering 与 Follow-up）的分发方式。"
      >
        <View style={{ gap: 10 }}>
          <View style={{ gap: 5 }}>
            <View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>引导消息（Steering）</Text>
              {project && settings.steeringMode === undefined ? <Badge theme={theme}>继承全局</Badge> : null}
            </View>
            <SegmentedControl
              label="Steering 模式"
              theme={theme}
              disabled={disabled}
              value={queueValue("steeringMode")}
              options={[
                { value: "one-at-a-time", label: "逐条分发（默认）" },
                { value: "all", label: "一次全部发送" },
              ]}
              onChange={(next) => onChangeProperty(["steeringMode"], next === "one-at-a-time" && !project ? undefined : next)}
            />
          </View>
          <View style={{ gap: 5 }}>
            <View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>后续消息（Follow-up）</Text>
              {project && settings.followUpMode === undefined ? <Badge theme={theme}>继承全局</Badge> : null}
            </View>
            <SegmentedControl
              label="Follow-up 模式"
              theme={theme}
              disabled={disabled}
              value={queueValue("followUpMode")}
              options={[
                { value: "one-at-a-time", label: "逐条分发（默认）" },
                { value: "all", label: "一次全部发送" },
              ]}
              onChange={(next) => onChangeProperty(["followUpMode"], next === "one-at-a-time" && !project ? undefined : next)}
            />
          </View>
        </View>
      </SectionCard>

      <SectionCard
        theme={theme}
        title="上下文压缩（Compaction）"
        subtitle="控制对话接近模型上下文上限时的自动压缩行为。"
      >
        <NativeControlRow>
          <SettingsSwitch
            label="启用自动上下文压缩"
            value={compactionEnabled}
            disabled={disabled}
            onValueChange={(next) => onChangeProperty(["compaction", "enabled"], next)}
          />
        </NativeControlRow>
        <View style={row}>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field
              label="预留空间（reserveTokens）"
              theme={theme}
              mono
              disabled={disabled}
              value={typeof compaction.reserveTokens === "number" ? String(compaction.reserveTokens) : ""}
              placeholder={typeof globalCompaction.reserveTokens === "number" ? `继承 ${globalCompaction.reserveTokens}` : "Pi 默认"}
              onChangeText={(next) => {
                if (!/^\d*$/.test(next)) return;
                onChangeProperty(["compaction", "reserveTokens"], next ? Number(next) : undefined);
              }}
            />
          </View>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field
              label="保留近期上下文（keepRecentTokens）"
              theme={theme}
              mono
              disabled={disabled}
              value={typeof compaction.keepRecentTokens === "number" ? String(compaction.keepRecentTokens) : ""}
              placeholder={typeof globalCompaction.keepRecentTokens === "number" ? `继承 ${globalCompaction.keepRecentTokens}` : "Pi 默认"}
              onChangeText={(next) => {
                if (!/^\d*$/.test(next)) return;
                onChangeProperty(["compaction", "keepRecentTokens"], next ? Number(next) : undefined);
              }}
            />
          </View>
        </View>
      </SectionCard>

      <SectionCard theme={theme} title="原始配置文件" subtitle="高级选项可直接打开原始 JSON/JSONC 编辑，保存仍经过预检与 diff 审阅。">
        <View style={row}>
          <Button label="编辑 settings.json" icon="FileCode2" small theme={theme} disabled={disabled} onPress={() => onOpenSource("settings")} />
          {!project && <Button label="编辑 models.json" icon="FileCode2" small theme={theme} disabled={disabled} onPress={() => onOpenSource("models")} />}
          <Button label="编辑 mcp.json" icon="FileCode2" small theme={theme} disabled={disabled} onPress={() => onOpenSource("mcp")} />
        </View>
      </SectionCard>
    </View>
  );
}
