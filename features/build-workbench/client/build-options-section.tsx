import { memo, useEffect, useState } from "react";
import type { RefObject } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { TextInput } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { formatArguments } from "../shared/arguments";
import type { Command } from "../shared/contracts";
import type { Option } from "./common-options";
import { hasFlagToken, toggleFlagToken } from "./common-options";
import { Button, Caption, Chip, CommandPreview, Field, styles } from "./panel-ui.tsx";
import type { Colors } from "./panel-ui.tsx";

const QUICK_LIMIT = 4;

const PresetSaveField = memo(function PresetSaveField({
  colors,
  initialName,
  resetKey,
  placeholder,
  canSaveBase,
  onSavePreset,
  tight,
}: {
  colors: Colors;
  initialName: string;
  resetKey: number;
  placeholder: string;
  canSaveBase: boolean;
  onSavePreset(name: string): void;
  tight: boolean;
}) {
  const [presetName, setPresetName] = useState(initialName);
  useEffect(() => {
    setPresetName(initialName);
  }, [initialName, resetKey]);

  const trimmed = presetName.trim();
  const presetNameError = trimmed.length > 64 ? "配置名称最多 64 个字符。" : undefined;
  const canSave = canSaveBase && !!trimmed && !presetNameError;

  return (
    <Field
      colors={colors}
      sideLabel
      label="配置名称"
      placeholder={placeholder}
      value={presetName}
      set={setPresetName}
      error={presetNameError}
      action={
        <Button
          colors={colors}
          icon={tight ? undefined : "Save"}
          label="保存"
          disabled={!canSave}
          onPress={() => onSavePreset(trimmed)}
        />
      }
    />
  );
});

export const BuildOptionsSection = memo(function BuildOptionsSection({
  colors,
  allCommonOptions,
  options,
  optionsPlaceholder,
  optionsError,
  suggestedOptions,
  onChangeOptions,
  argsInput,
  onOpenOptionPicker,
  initialPresetName,
  presetResetKey,
  presetPlaceholder,
  onSavePreset,
  canSavePresetBase,
  savedPresetName,
  onDeletePreset,
  artifactsDraft,
  artifactsCount,
  artifactsError,
  expandedArtifacts,
  onToggleArtifacts,
  onChangeArtifacts,
  planCommand,
  busy,
  tight,
}: {
  colors: Colors;
  allCommonOptions: readonly Option[];
  options: string;
  optionsPlaceholder: string;
  optionsError?: string;
  suggestedOptions?: string;
  onChangeOptions(value: string): void;
  argsInput: RefObject<TextInput | null>;
  onOpenOptionPicker(): void;
  initialPresetName: string;
  presetResetKey: number;
  presetPlaceholder: string;
  onSavePreset(name: string): void;
  canSavePresetBase: boolean;
  savedPresetName?: string;
  onDeletePreset?: () => void;
  artifactsDraft: string;
  artifactsCount: number;
  artifactsError?: string;
  expandedArtifacts: boolean;
  onToggleArtifacts(): void;
  onChangeArtifacts(value: string): void;
  planCommand?: Command;
  busy: boolean;
  tight: boolean;
}) {
  const [showPreview, setShowPreview] = useState(false);
  const quickOptions = allCommonOptions.slice(0, QUICK_LIMIT);
  const extraCount = Math.max(0, allCommonOptions.length - QUICK_LIMIT);

  return (
    <View style={local.stack}>
      {/* Unified Options & Saved Preset Card */}
      <View style={[styles.tile, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        {quickOptions.length > 0 ? (
          <View style={styles.actions}>
            {quickOptions.map(([flag]) => (
              <Chip
                key={flag}
                colors={colors}
                mono
                label={flag}
                active={hasFlagToken(options, flag)}
                disabled={busy}
                onPress={() => onChangeOptions(toggleFlagToken(options, flag))}
              />
            ))}
            {extraCount > 0 ? (
              <Chip
                colors={colors}
                icon="SlidersHorizontal"
                label={`更多 (+${extraCount})`}
                disabled={busy}
                onPress={onOpenOptionPicker}
              />
            ) : null}
          </View>
        ) : null}

        <Field
          colors={colors}
          sideLabel
          mono
          label="命令选项"
          placeholder={optionsPlaceholder}
          value={options}
          set={onChangeOptions}
          inputRef={argsInput}
          error={optionsError}
          hint={suggestedOptions && options === suggestedOptions ? "已带入匹配的同步选项，可自由编辑。" : undefined}
          maxLength={65536}
        />

        {suggestedOptions && options !== suggestedOptions ? (
          <View style={[styles.actions, local.fieldInset]}>
            <Button colors={colors} small label="带入同步选项" onPress={() => onChangeOptions(suggestedOptions)} />
          </View>
        ) : null}

        <PresetSaveField
          colors={colors}
          initialName={initialPresetName}
          resetKey={presetResetKey}
          placeholder={presetPlaceholder}
          canSaveBase={canSavePresetBase}
          onSavePreset={onSavePreset}
          tight={tight}
        />

        {savedPresetName && onDeletePreset ? (
          <View style={[styles.actions, local.fieldInset]}>
            <Button colors={colors} small label="删除已保存配置" disabled={busy} onPress={onDeletePreset} />
          </View>
        ) : null}
      </View>

      {/* Unified Extra Artifact Paths Expander */}
      <View style={[local.expander, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: expandedArtifacts }}
          onPress={onToggleArtifacts}
          style={local.expanderHead}
        >
          <Icon name={expandedArtifacts ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
          <Text style={[styles.label, { color: colors.foreground }]}>附加产物路径</Text>
          <Caption colors={colors}>{artifactsCount ? `可选 · ${artifactsCount} 条` : "可选"}</Caption>
        </Pressable>
        {expandedArtifacts ? (
          <View style={local.expanderBody}>
            <Field
              colors={colors}
              label="每行一个工作区相对路径"
              placeholder="dist"
              multiline
              mono
              value={artifactsDraft}
              set={onChangeArtifacts}
              error={artifactsError}
              maxLength={8200}
            />
          </View>
        ) : null}
      </View>

      {/* Unified Command Preview Expander */}
      {planCommand ? (
        <View style={[local.expander, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showPreview }}
            onPress={() => setShowPreview((v) => !v)}
            style={local.expanderHead}
          >
            <Icon name={showPreview ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
            <Text style={[styles.label, { color: colors.foreground, fontWeight: "600" }]}>命令预览</Text>
            <Text numberOfLines={1} style={[styles.mono, { flex: 1, color: colors.foregroundMuted, fontSize: 11 }]}>
              {formatArguments(planCommand.argv)}
            </Text>
          </Pressable>
          {showPreview ? (
            <View style={local.expanderBody}>
              <CommandPreview plan={planCommand} colors={colors} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const local = StyleSheet.create({
  stack: { gap: 10 },
  fieldInset: { marginLeft: 73 },
  expander: { borderRadius: 6, borderWidth: 1 },
  expanderHead: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, minHeight: 32 },
  expanderBody: { paddingHorizontal: 8, paddingBottom: 8 },
});
