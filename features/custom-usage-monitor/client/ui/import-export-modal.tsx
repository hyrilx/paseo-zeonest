import type { PluginTheme } from "@getpaseo/plugin";
import { Modal, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { exportedStrategySchema, type ExportedStrategy } from "../../shared/schema";

const importPayloadSchema = z.union([
  exportedStrategySchema.transform((item) => [item]),
  z.array(exportedStrategySchema).min(1).max(32),
  z
    .object({
      strategies: z.array(exportedStrategySchema).min(1).max(32),
    })
    .transform((obj) => obj.strategies),
]);

export interface ImportExportModalProps {
  mode: "import" | "export" | null;
  exportJson?: string;
  onClose(): void;
  onImport(templates: ExportedStrategy[]): Promise<void>;
  theme: PluginTheme;
}

export function ImportExportModal({
  mode,
  exportJson,
  onClose,
  onImport,
  theme,
}: ImportExportModalProps) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode === "export") {
      setText(exportJson ?? "");
      setError(null);
    } else if (mode === "import") {
      setText("");
      setError(null);
    }
  }, [mode, exportJson]);

  async function handleCopy() {
    try {
      await copyText(text);
      toast.show("已复制脱敏后的策略 JSON", { variant: "success" });
    } catch {
      toast.error("复制到剪贴板失败");
    }
  }

  async function handleImportSubmit() {
    setError(null);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      setError(`JSON 格式无效：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const parsed = importPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      setError(parsed.error.issues.map((item) => item.message).join("；") || "策略 JSON 校验失败");
      return;
    }
    setBusy(true);
    try {
      await onImport(parsed.data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={mode === "export" ? "导出策略模板（已自动脱敏）" : "导入策略模板 JSON"}
      open={mode !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.foregroundMuted }}>
            {mode === "export"
              ? "导出的 JSON 已自动移除 API Key 及常见敏感鉴权请求头，可安全分享或备份。"
              : "支持粘贴单条策略 JSON 或策略数组 JSON。导入后不会覆盖已有同名策略，且需自行补充 API Key。"}
          </Text>

          <TextInput
            value={text}
            onChangeText={mode === "import" ? setText : undefined}
            editable={mode === "import"}
            multiline
            numberOfLines={12}
            placeholder={
              mode === "import" ? '粘贴策略 JSON，例如 { "id": "my-api", "name": "...", ... }' : ""
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              minHeight: 200,
              maxHeight: 320,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 8,
              padding: 10,
              fontSize: 12,
              fontFamily: "monospace",
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              textAlignVertical: "top",
            }}
          />

          {error ? (
            <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>{error}</Text>
          ) : null}

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Text style={{ fontSize: 13, color: theme.colors.foreground }}>关闭</Text>
            </Pressable>
            {mode === "export" ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void handleCopy()}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                }}
              >
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  复制 JSON
                </Text>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                disabled={busy || !text.trim()}
                onPress={() => void handleImportSubmit()}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity: busy || !text.trim() ? 0.5 : 1,
                }}
              >
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {busy ? "导入中…" : "导入策略"}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
