import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { isObject, parseObject, setProperty, validateConfig, type JsonObject } from "../shared/config";
import { MCP_PASTE_EXAMPLES, parseMcpPaste, suggestFreeName } from "../shared/mcp-import";
import { Badge, Banner, Button, CodeInput, DetailGrid, DetailGridRow, NativeControlRow, ScopeTag, SegmentedControl } from "./components";
import { EntityForm } from "./entity";
import { Caption, Field, Heading, row, type Theme } from "./layout";

export interface McpAddManualDraft {
  name: string;
  raw: string;
}

export function McpAddPane({
  theme,
  project,
  disabled,
  currentMcpText,
  takenNames,
  manualDraft,
  onManualChange,
  onAddParsed,
}: {
  theme: Theme;
  project: boolean;
  disabled: boolean;
  currentMcpText: string;
  takenNames: readonly string[];
  manualDraft: McpAddManualDraft;
  onManualChange(next: McpAddManualDraft): void;
  onAddParsed(nextMcpText: string, addedNames: string[]): void;
}) {
  const [mode, setMode] = useState<"paste" | "manual">("paste");
  const [pasteText, setPasteText] = useState("");
  const [rawPi, setRawPi] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [nameOverride, setNameOverride] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const c = theme.colors;

  const parsed = useMemo(
    () => parseMcpPaste(pasteText, { rawPi, takenNames }),
    [pasteText, rawPi, takenNames],
  );
  const activeEntry = parsed.entries[selectedIndex] ?? parsed.entries[0];
  const effectiveName = (nameOverride ?? activeEntry?.name ?? "").trim();
  const normalizedTaken = useMemo(() => new Set(takenNames.map((n) => n.replace(/-/g, "_"))), [takenNames]);
  const singleMode = parsed.entries.length === 1;
  const nameTaken = singleMode && effectiveName !== "" && normalizedTaken.has(effectiveName.replace(/-/g, "_"));

  function commitPaste() {
    setError(null);
    if (!parsed.ok || !parsed.entries.length) {
      setError("请粘贴有效的 MCP 地址、命令或 JSON 配置。");
      return;
    }
    try {
      let nextText = currentMcpText;
      const existing = parseObject(currentMcpText).mcpServers;
      const added: string[] = [];
      const entries = singleMode && activeEntry
        ? [{ ...activeEntry, name: effectiveName }]
        : parsed.entries;

      for (const entry of entries) {
        const finalName = entry.name.trim();
        if (!/^[\w-]+$/.test(finalName)) throw new Error(`服务器名称无效：${finalName || "(空)"}`);
        if (isObject(existing) && Object.keys(existing).some((k) => k.replace(/-/g, "_") === finalName.replace(/-/g, "_"))) {
          throw new Error(`已存在同名服务器 ${finalName}，请修改名称或点击建议名称。`);
        }
        nextText = setProperty(nextText, ["mcpServers", finalName], entry.config);
        added.push(finalName);
      }
      validateConfig("mcp", nextText, project);
      onAddParsed(nextText, added);
      setPasteText("");
      setNameOverride(null);
      setSelectedIndex(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "导入失败，请检查配置格式。");
    }
  }

  let manualValue: JsonObject | null = null;
  try { manualValue = parseObject(manualDraft.raw); } catch { manualValue = null; }

  return (
    <View style={{ gap: 14 }}>
      <Heading
        title="添加 MCP 服务器"
        theme={theme}
        action={<ScopeTag scope={project ? "project" : "global"} theme={theme} />}
        detail={project ? "将添加到当前项目 .pi/mcp.json 草稿。" : "将添加到全局 mcp.json 草稿，保存后生效。"}
      />

      <SegmentedControl
        label="添加 MCP 方式"
        theme={theme}
        disabled={disabled}
        value={mode}
        options={[
          { value: "paste", label: "智能粘贴导入" },
          { value: "manual", label: "手动表单配置" },
        ]}
        onChange={(next) => { setMode(next); setError(null); }}
      />

      {mode === "paste" ? (
        <View style={{ gap: 12 }}>
          <Caption theme={theme}>
            直接粘贴 HTTP URL、stdio 启动命令、`pi / claude / codex / gemini mcp add ...`、或 Claude Desktop / Cursor / VS Code / Zed / Pi 的 JSON 片段（支持 Markdown 代码块）。
          </Caption>

          <CodeInput
            label="粘贴 MCP 地址、命令或 JSON"
            theme={theme}
            readOnly={disabled}
            minHeight={130}
            placeholder="例如：https://mcp.example.com/mcp 或 npx -y @modelcontextprotocol/server-github 或 { &quot;mcpServers&quot;: { ... } }"
            text={pasteText}
            onChangeText={(next) => { setPasteText(next); setNameOverride(null); setSelectedIndex(0); setError(null); }}
          />

          <NativeControlRow>
            <SettingsSwitch
              label="按原始 Pi 配置解析（不转义 $ 与 !command）"
              hint="从其他客户端复制的字面量默认自动转义，避免意外执行 !command。"
              value={rawPi}
              disabled={disabled}
              onValueChange={setRawPi}
            />
          </NativeControlRow>

          {!pasteText.trim() && (
            <View style={{ gap: 6 }}>
              <Caption theme={theme}>点击填充示例：</Caption>
              <View style={row}>
                {MCP_PASTE_EXAMPLES.map((example) => (
                  <Pressable
                    key={example.label}
                    accessibilityRole="button"
                    accessibilityLabel={`示例：${example.label}`}
                    onPress={() => { setPasteText(example.value); setNameOverride(null); setError(null); }}
                    style={({ pressed }) => ({
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: c.border,
                      backgroundColor: pressed ? c.surface2 : c.surface1,
                    })}
                  >
                    <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>{example.label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          )}

          {pasteText.trim() !== "" && !parsed.ok && parsed.notes.map((note, idx) => (
            <Banner key={idx} theme={theme} tone="danger">{note.message}</Banner>
          ))}

          {parsed.ok && activeEntry && (
            <View style={{ gap: 10 }}>
              {parsed.entries.length > 1 && (
                <View style={{ gap: 4 }}>
                  <Caption theme={theme}>识别到 {parsed.entries.length} 个服务器（点击预览，添加时将全部写入草稿）：</Caption>
                  <View style={row}>
                    {parsed.entries.map((item, idx) => (
                      <Button
                        key={`${item.name}:${idx}`}
                        label={item.name}
                        small
                        active={idx === selectedIndex}
                        theme={theme}
                        onPress={() => setSelectedIndex(idx)}
                      />
                    ))}
                  </View>
                </View>
              )}

              {singleMode && (
                <Field
                  label="服务器名称"
                  theme={theme}
                  mono
                  disabled={disabled}
                  value={nameOverride ?? activeEntry.name}
                  onChangeText={setNameOverride}
                  action={nameTaken ? (
                    <Button
                      label={`改用 ${suggestFreeName(effectiveName, takenNames)}`}
                      small
                      theme={theme}
                      onPress={() => setNameOverride(suggestFreeName(effectiveName, takenNames))}
                    />
                  ) : undefined}
                />
              )}

              <DetailGrid theme={theme}>
                <DetailGridRow theme={theme} label="识别来源" first>
                  <Badge theme={theme} tone="accent">{activeEntry.source}</Badge>
                </DetailGridRow>
                <DetailGridRow theme={theme} label="传输方式">
                  <Badge theme={theme}>{activeEntry.transport === "http" ? "Streamable HTTP" : "stdio"}</Badge>
                </DetailGridRow>
                <DetailGridRow theme={theme} label={activeEntry.transport === "http" ? "服务地址" : "执行命令"} mono>
                  {activeEntry.target}
                </DetailGridRow>
                {activeEntry.cwd && (
                  <DetailGridRow theme={theme} label="工作目录" mono>{activeEntry.cwd}</DetailGridRow>
                )}
                {activeEntry.envKeys.length > 0 && (
                  <DetailGridRow theme={theme} label="环境变量" mono>{activeEntry.envKeys.join(", ")}</DetailGridRow>
                )}
                {activeEntry.headerKeys.length > 0 && (
                  <DetailGridRow theme={theme} label="请求头" mono>{activeEntry.headerKeys.join(", ")}</DetailGridRow>
                )}
              </DetailGrid>

              {[...parsed.notes, ...activeEntry.notes].map((note, idx) => (
                <Banner key={idx} theme={theme} tone={note.severity === "error" ? "danger" : "warning"}>
                  {note.message}
                </Banner>
              ))}

              {error && <Banner theme={theme} tone="danger">{error}</Banner>}

              <View style={{ ...row, justifyContent: "flex-end" }}>
                <Button
                  label={parsed.entries.length > 1 ? `全部添加到草稿（${parsed.entries.length}）` : "添加到草稿"}
                  icon="Plus"
                  primary
                  theme={theme}
                  disabled={disabled || !effectiveName || nameTaken}
                  onPress={commitPaste}
                />
              </View>
            </View>
          )}
        </View>
      ) : (
        <EntityForm
          kind="mcp"
          name={manualDraft.name}
          existing={false}
          value={manualValue}
          raw={manualDraft.raw}
          project={project}
          theme={theme}
          disabled={disabled}
          onName={(name) => onManualChange({ ...manualDraft, name })}
          onRaw={(raw) => onManualChange({ ...manualDraft, raw })}
          onValue={(next) => onManualChange({ ...manualDraft, raw: JSON.stringify(next, null, 2) })}
        />
      )}
    </View>
  );
}
