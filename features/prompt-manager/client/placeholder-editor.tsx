import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import type { PlaceholderDefinition, PlaceholderType, SelectPlaceholder } from "../shared/contracts";
import {
  convertPlaceholderType,
  placeholderDisplayName,
  summarizePlaceholderConfig,
  type DiscoveredPlaceholder,
} from "../shared/template";
import {
  ActionButton,
  Chip,
  PLACEHOLDER_TYPE_META,
  PlaceholderTypeBadge,
  ToggleRow,
  uiStyles,
  type PlaceholderSwatch,
  type ThemeColors,
} from "./ui";

const PLACEHOLDER_TYPES: readonly PlaceholderType[] = ["text", "select", "checkbox", "optional-line"];

const SEPARATOR_PRESETS: readonly { label: string; value: string }[] = [
  { label: "顿号 、", value: "、" },
  { label: "逗号 , ", value: ", " },
  { label: "斜杠 / ", value: " / " },
  { label: "空格", value: " " },
  { label: "换行", value: "\n" },
];

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 10,
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headerPress: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flex: 1,
    minWidth: 0,
    minHeight: 30,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  colorDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  titleGroup: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    flexShrink: 1,
  },
  keyBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    borderWidth: 1,
    flexShrink: 1,
  },
  keyText: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: "monospace",
    fontWeight: "600",
  },
  activePill: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
  },
  activePillText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: "700",
  },
  locateBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    minHeight: 28,
    minWidth: 28,
    paddingHorizontal: 6,
    borderRadius: 6,
    borderWidth: 1,
  },
  locateCount: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  chevronBtn: {
    alignItems: "center",
    justifyContent: "center",
    width: 24,
    height: 28,
    borderRadius: 6,
  },
  summaryWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
    paddingLeft: 15,
  },
  summaryChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    maxWidth: "100%",
  },
  summaryChipText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "500",
  },
  body: {
    gap: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rowWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  optionInput: {
    flex: 1,
    minWidth: 0,
  },
  infoBox: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    gap: 4,
  },
  caption: {
    fontSize: 12,
    lineHeight: 17,
  },
  gridTwo: {
    flexDirection: "row",
    gap: 8,
  },
  flexOne: {
    flex: 1,
    minWidth: 0,
  },
});

function formatLineLocations(lineIndexes: readonly number[] | undefined, occurrenceCount?: number): string | null {
  if (!lineIndexes || lineIndexes.length === 0) return null;
  const shown = lineIndexes.slice(0, 3).map((idx) => `L${idx + 1}`).join(",");
  const more = lineIndexes.length > 3 ? "…" : "";
  if (occurrenceCount && occurrenceCount > 1) {
    return `${shown}${more} · ${occurrenceCount}处`;
  }
  return `${shown}${more}`;
}

function SelectConfigEditor({
  colors,
  def,
  onChange,
}: {
  colors: ThemeColors;
  def: SelectPlaceholder;
  onChange(next: SelectPlaceholder): void;
}) {
  const [newOption, setNewOption] = useState("");

  function updateOption(index: number, nextValue: string) {
    const oldValue = def.options[index];
    const nextOptions = def.options.map((item, idx) => (idx === index ? nextValue : item));
    const nextDefault = def.defaultSelected.map((item) => (item === oldValue ? nextValue : item)).filter(Boolean);
    onChange({ ...def, options: nextOptions, defaultSelected: nextDefault });
  }

  function removeOption(index: number) {
    const removed = def.options[index];
    const nextOptions = def.options.filter((_, idx) => idx !== index);
    const nextDefault = def.defaultSelected.filter((item) => item !== removed);
    onChange({ ...def, options: nextOptions, defaultSelected: nextDefault });
  }

  function moveOption(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= def.options.length) return;
    const nextOptions = [...def.options];
    const current = nextOptions[index]!;
    nextOptions[index] = nextOptions[target]!;
    nextOptions[target] = current;
    onChange({ ...def, options: nextOptions });
  }

  function toggleDefault(option: string) {
    if (!option.trim()) return;
    const exists = def.defaultSelected.includes(option);
    if (!def.multiple) {
      onChange({ ...def, defaultSelected: exists ? [] : [option] });
      return;
    }
    onChange({
      ...def,
      defaultSelected: exists
        ? def.defaultSelected.filter((item) => item !== option)
        : [...def.defaultSelected, option],
    });
  }

  function addOption() {
    const trimmed = newOption.trim();
    if (!trimmed) return;
    onChange({ ...def, options: [...def.options, trimmed] });
    setNewOption("");
  }

  return (
    <View style={{ gap: 10 }}>
      <ToggleRow
        colors={colors}
        testID={`editor-select-multiple-${def.key}`}
        label="允许多选"
        hint={def.multiple ? "多选模式：可选多项并用间隔符拼接；仅选一项时自动省略间隔符" : "单选模式：仅选择一项并省略间隔符"}
        value={def.multiple}
        onValueChange={(multiple) =>
          onChange({
            ...def,
            multiple,
            defaultSelected: multiple ? def.defaultSelected : def.defaultSelected.slice(0, 1),
          })
        }
      />

      <ToggleRow
        colors={colors}
        testID={`editor-select-custom-${def.key}`}
        label="允许自填"
        hint="应用时除预置选项外，也可手动输入自定义内容"
        value={def.allowCustom}
        onValueChange={(allowCustom) => onChange({ ...def, allowCustom })}
      />

      {def.multiple ? (
        <View style={uiStyles.fieldWrap}>
          <View style={styles.rowWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>多选间隔符</Text>
            <Text style={[uiStyles.fieldHint, { color: colors.foregroundMuted }]}>（选中 1 项时自动省略）</Text>
          </View>
          <View style={styles.rowWrap}>
            {SEPARATOR_PRESETS.map((preset) => (
              <Chip
                key={preset.label}
                colors={colors}
                compact
                label={preset.label}
                selected={def.separator === preset.value}
                onPress={() => onChange({ ...def, separator: preset.value })}
              />
            ))}
          </View>
          <TextInput
            testID={`editor-select-separator-${def.key}`}
            accessibilityLabel={`${def.key} 间隔符`}
            placeholder="自定义间隔符，例如：、 或 , "
            placeholderTextColor={colors.foregroundMuted}
            value={def.separator === "\n" ? "\\n" : def.separator}
            onChangeText={(text) => onChange({ ...def, separator: text === "\\n" ? "\n" : text })}
            style={[
              uiStyles.inputBox,
              { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
            ]}
          />
        </View>
      ) : null}

      <View style={uiStyles.fieldWrap}>
        <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>
          预置选项（点击左侧方块可设为默认选中）
        </Text>
        <View style={{ gap: 6 }}>
          {def.options.map((option, index) => {
            const isDefault = def.defaultSelected.includes(option) && option.length > 0;
            return (
              <View key={index} style={styles.optionRow}>
                <ActionButton
                  colors={colors}
                  small
                  iconOnly
                  variant={isDefault ? "primary" : "ghost"}
                  icon={isDefault ? "SquareCheck" : "Square"}
                  accessibilityLabel={isDefault ? `取消默认选中 ${option}` : `默认选中 ${option}`}
                  onPress={() => toggleDefault(option)}
                />
                <TextInput
                  testID={`editor-select-option-${def.key}-${index}`}
                  accessibilityLabel={`选项 ${index + 1}`}
                  value={option}
                  onChangeText={(value) => updateOption(index, value)}
                  placeholder={`选项 ${index + 1}`}
                  placeholderTextColor={colors.foregroundMuted}
                  style={[
                    uiStyles.inputBox,
                    styles.optionInput,
                    { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
                  ]}
                />
                <ActionButton
                  colors={colors}
                  small
                  iconOnly
                  variant="ghost"
                  icon="ArrowUp"
                  accessibilityLabel="上移选项"
                  disabled={index === 0}
                  onPress={() => moveOption(index, -1)}
                />
                <ActionButton
                  colors={colors}
                  small
                  iconOnly
                  variant="ghost"
                  icon="ArrowDown"
                  accessibilityLabel="下移选项"
                  disabled={index === def.options.length - 1}
                  onPress={() => moveOption(index, 1)}
                />
                <ActionButton
                  colors={colors}
                  small
                  iconOnly
                  variant="ghost"
                  icon="Trash2"
                  accessibilityLabel={`删除选项 ${option}`}
                  onPress={() => removeOption(index)}
                />
              </View>
            );
          })}
          <View style={styles.optionRow}>
            <TextInput
              testID={`editor-select-new-option-${def.key}`}
              accessibilityLabel={`为 ${def.key} 新增选项`}
              placeholder="输入新选项内容…"
              placeholderTextColor={colors.foregroundMuted}
              value={newOption}
              onChangeText={setNewOption}
              onSubmitEditing={addOption}
              style={[
                uiStyles.inputBox,
                styles.optionInput,
                { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
            <ActionButton
              colors={colors}
              small
              icon="Plus"
              label="添加选项"
              disabled={!newOption.trim()}
              testID={`editor-select-add-option-${def.key}`}
              onPress={addOption}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

export function PlaceholderConfigFields({
  colors,
  compact,
  def,
  discovered,
  onChange,
}: {
  colors: ThemeColors;
  compact: boolean;
  def: PlaceholderDefinition;
  discovered?: DiscoveredPlaceholder;
  onChange(next: PlaceholderDefinition): void;
}) {
  return (
    <View style={{ gap: 10 }}>
      <View style={uiStyles.fieldWrap}>
        <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>占位符类型</Text>
        <View style={styles.rowWrap}>
          {PLACEHOLDER_TYPES.map((type) => (
            <Chip
              key={type}
              colors={colors}
              compact
              icon={PLACEHOLDER_TYPE_META[type].icon}
              label={PLACEHOLDER_TYPE_META[type].shortLabel}
              selected={def.type === type}
              role="radio"
              testID={`placeholder-type-${def.key}-${type}`}
              onPress={() => onChange(convertPlaceholderType(def, type))}
            />
          ))}
        </View>
        <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
          {PLACEHOLDER_TYPE_META[def.type].summary}
        </Text>
      </View>

      <View style={compact ? { gap: 8 } : styles.gridTwo}>
        <View style={[uiStyles.fieldWrap, !compact && styles.flexOne]}>
          <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>显示名称</Text>
          <TextInput
            testID={`editor-label-${def.key}`}
            accessibilityLabel={`${def.key} 显示名称`}
            placeholder={`默认显示 ${def.key}`}
            placeholderTextColor={colors.foregroundMuted}
            value={def.label}
            onChangeText={(label) => onChange({ ...def, label })}
            style={[
              uiStyles.inputBox,
              { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
            ]}
          />
        </View>
        <View style={[uiStyles.fieldWrap, !compact && styles.flexOne]}>
          <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>引导说明（可选）</Text>
          <TextInput
            testID={`editor-desc-${def.key}`}
            accessibilityLabel={`${def.key} 引导说明`}
            placeholder="填写时的简短提示"
            placeholderTextColor={colors.foregroundMuted}
            value={def.description}
            onChangeText={(description) => onChange({ ...def, description })}
            style={[
              uiStyles.inputBox,
              { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
            ]}
          />
        </View>
      </View>

      {def.type === "text" ? (
        <View style={{ gap: 8 }}>
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>默认值（应用时可留空置空）</Text>
            <TextInput
              testID={`editor-text-default-${def.key}`}
              accessibilityLabel={`${def.key} 默认值`}
              placeholder="留空表示默认空值"
              placeholderTextColor={colors.foregroundMuted}
              multiline={def.multiline}
              value={def.defaultValue}
              onChangeText={(defaultValue) => onChange({ ...def, defaultValue })}
              style={[
                uiStyles.inputBox,
                def.multiline ? { minHeight: 68, textAlignVertical: "top" } : null,
                { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>输入提示（Placeholder）</Text>
            <TextInput
              testID={`editor-text-placeholder-${def.key}`}
              accessibilityLabel={`${def.key} 输入提示`}
              placeholder="例如：请输入模块名或文件路径"
              placeholderTextColor={colors.foregroundMuted}
              value={def.placeholder}
              onChangeText={(placeholder) => onChange({ ...def, placeholder })}
              style={[
                uiStyles.inputBox,
                { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
          <ToggleRow
            colors={colors}
            label="多行输入"
            hint="适合需要粘贴较长文本或代码片段的填空项"
            value={def.multiline}
            onValueChange={(multiline) => onChange({ ...def, multiline })}
          />
        </View>
      ) : null}

      {def.type === "select" ? (
        <SelectConfigEditor colors={colors} def={def} onChange={onChange} />
      ) : null}

      {def.type === "checkbox" ? (
        <View style={{ gap: 8 }}>
          <ToggleRow
            colors={colors}
            testID={`editor-checkbox-default-${def.key}`}
            label="默认勾选"
            hint="应用该 Prompt 时该开关的初始状态"
            value={def.defaultChecked}
            onValueChange={(defaultChecked) => onChange({ ...def, defaultChecked })}
          />
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>勾选时展开内容</Text>
            <TextInput
              testID={`editor-checkbox-checked-${def.key}`}
              accessibilityLabel={`${def.key} 勾选时展开内容`}
              placeholder="勾选后替换到 Prompt 中的文本"
              placeholderTextColor={colors.foregroundMuted}
              multiline
              value={def.checkedText}
              onChangeText={(checkedText) => onChange({ ...def, checkedText })}
              style={[
                uiStyles.inputBox,
                { minHeight: 64, textAlignVertical: "top", backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>未勾选时展开内容</Text>
            <TextInput
              testID={`editor-checkbox-unchecked-${def.key}`}
              accessibilityLabel={`${def.key} 未勾选时展开内容`}
              placeholder="未勾选时替换的文本（可留空）"
              placeholderTextColor={colors.foregroundMuted}
              multiline
              value={def.uncheckedText}
              onChangeText={(uncheckedText) => onChange({ ...def, uncheckedText })}
              style={[
                uiStyles.inputBox,
                { minHeight: 64, textAlignVertical: "top", backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
        </View>
      ) : null}

      {def.type === "optional-line" ? (
        <View style={{ gap: 8 }}>
          <ToggleRow
            colors={colors}
            testID={`editor-optional-default-${def.key}`}
            label="默认包含此行"
            hint="取消勾选时将移除整行并自动跳过仅属于该行的子占位符"
            value={def.defaultIncluded}
            onValueChange={(defaultIncluded) => onChange({ ...def, defaultIncluded })}
          />
          <View style={[styles.infoBox, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foregroundMuted }]}>控制行预览</Text>
            <Text style={[styles.caption, { color: colors.foreground }]}>
              {discovered && discovered.controlledLinePreviews.length > 0
                ? discovered.controlledLinePreviews.join("\n")
                : `在模板行首添加 {{?${def.key}}} 即可控制整行显示或省略`}
            </Text>
            {discovered && discovered.nestedKeys.length > 0 ? (
              <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
                行内嵌套占位符：{discovered.nestedKeys.map((key) => `{{${key}}}`).join("、")}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function PlaceholderEditorCard({
  colors,
  compact,
  def,
  discovered,
  swatch,
  occurrenceCount,
  active = false,
  showCollapsedSummary = true,
  expanded: controlledExpanded,
  defaultExpanded = false,
  onToggleExpanded,
  onLocate,
  onChange,
}: {
  colors: ThemeColors;
  compact: boolean;
  def: PlaceholderDefinition;
  discovered?: DiscoveredPlaceholder;
  swatch?: PlaceholderSwatch;
  occurrenceCount?: number;
  active?: boolean;
  showCollapsedSummary?: boolean;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onToggleExpanded?: () => void;
  onLocate?: () => void;
  onChange(next: PlaceholderDefinition): void;
}) {
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(defaultExpanded);
  const expanded = controlledExpanded !== undefined ? controlledExpanded : uncontrolledExpanded;
  const displayName = placeholderDisplayName(def);
  const tokenText = def.type === "optional-line" ? `{{?${def.key}}}` : `{{${def.key}}}`;
  const locationLabel = formatLineLocations(discovered?.lineIndexes, occurrenceCount);
  const summaryChips = summarizePlaceholderConfig(def, discovered);

  function handleToggle() {
    if (onToggleExpanded) onToggleExpanded();
    else setUncontrolledExpanded((prev) => !prev);
  }

  const leftBorderColor = swatch ? swatch.solid : colors.accent;
  const borderColor = active ? (swatch ? swatch.solid : colors.accent) : colors.border;
  const backgroundColor = active ? (swatch ? swatch.lineBg : colors.surface2) : colors.surface1;

  return (
    <View
      testID={`placeholder-card-${def.key}`}
      style={[
        styles.card,
        {
          backgroundColor,
          borderColor,
          borderLeftColor: leftBorderColor,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <Pressable
          testID={`placeholder-card-toggle-${def.key}`}
          accessibilityRole="button"
          accessibilityLabel={`展开或收起占位符 ${displayName}`}
          accessibilityState={{ expanded }}
          onPress={handleToggle}
          style={styles.headerPress}
        >
          <View style={[styles.colorDot, { backgroundColor: leftBorderColor }]} />
          <View style={styles.titleGroup}>
            <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>
              {displayName}
            </Text>
            <View
              style={[
                styles.keyBadge,
                swatch
                  ? { backgroundColor: swatch.bg, borderColor: swatch.border }
                  : { backgroundColor: colors.surface2, borderColor: colors.border },
              ]}
            >
              <Text numberOfLines={1} style={[styles.keyText, { color: swatch ? swatch.fg : colors.foregroundMuted }]}>
                {tokenText}
              </Text>
            </View>
            {active ? (
              <View
                testID={`placeholder-active-badge-${def.key}`}
                style={[
                  styles.activePill,
                  swatch
                    ? { backgroundColor: swatch.bg, borderColor: swatch.solid, borderWidth: 1 }
                    : { backgroundColor: colors.accent },
                ]}
              >
                <Text style={[styles.activePillText, { color: swatch ? swatch.fg : colors.accentForeground }]}>
                  当前焦点
                </Text>
              </View>
            ) : null}
          </View>
        </Pressable>

        <View style={styles.headerRight}>
          <PlaceholderTypeBadge
            colors={colors}
            type={def.type}
            multiple={def.type === "select" ? def.multiple : undefined}
          />
          {onLocate ? (
            <Pressable
              testID={`placeholder-locate-${def.key}`}
              accessibilityRole="button"
              accessibilityLabel={`定位正文中的 ${displayName}${occurrenceCount && occurrenceCount > 1 ? `（共 ${occurrenceCount} 处）` : ""}`}
              onPress={onLocate}
              style={({ pressed }) => [
                styles.locateBtn,
                {
                  backgroundColor: pressed ? colors.surface2 : colors.surface0,
                  borderColor: active && swatch ? swatch.border : colors.border,
                },
              ]}
            >
              <Icon name="LocateFixed" size={13} color={swatch ? swatch.fg : colors.foregroundMuted} />
              {occurrenceCount && occurrenceCount > 1 ? (
                <Text style={[styles.locateCount, { color: swatch ? swatch.fg : colors.foregroundMuted }]}>
                  ×{occurrenceCount}
                </Text>
              ) : null}
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanded ? `收起 ${displayName}` : `展开 ${displayName}`}
            onPress={handleToggle}
            style={({ pressed }) => [
              styles.chevronBtn,
              pressed ? { backgroundColor: colors.surface2 } : null,
            ]}
          >
            <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={15} color={colors.foregroundMuted} />
          </Pressable>
        </View>
      </View>

      {!expanded ? (
        showCollapsedSummary ? (
          <Pressable
            testID={`placeholder-summary-${def.key}`}
            accessibilityRole="button"
            accessibilityLabel={`展开配置 ${displayName}`}
            onPress={handleToggle}
            style={styles.summaryWrap}
          >
            {locationLabel ? (
              <View
                style={[
                  styles.summaryChip,
                  { backgroundColor: colors.surface0, borderColor: colors.border },
                ]}
              >
                <Icon name="Hash" size={10} color={colors.foregroundMuted} />
                <Text style={[styles.summaryChipText, { color: colors.foregroundMuted, fontFamily: "monospace" }]}>
                  {locationLabel}
                </Text>
              </View>
            ) : null}
            {summaryChips.map((chip, idx) => {
              const isWarning = chip.tone === "warning";
              const isAccent = chip.tone === "accent";
              return (
                <View
                  key={`${chip.text}-${idx}`}
                  style={[
                    styles.summaryChip,
                    isWarning
                      ? { backgroundColor: colors.surface0, borderColor: colors.statusWarning }
                      : isAccent && swatch
                        ? { backgroundColor: swatch.bg, borderColor: swatch.border }
                        : { backgroundColor: colors.surface0, borderColor: colors.border },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.summaryChipText,
                      {
                        color: isWarning
                          ? colors.statusWarning
                          : isAccent && swatch
                            ? swatch.fg
                            : colors.foregroundMuted,
                      },
                    ]}
                  >
                    {chip.text}
                  </Text>
                </View>
              );
            })}
          </Pressable>
        ) : null
      ) : (
        <View style={[styles.body, { borderTopColor: colors.border }]}>
          <PlaceholderConfigFields
            colors={colors}
            compact={compact}
            def={def}
            discovered={discovered}
            onChange={onChange}
          />
        </View>
      )}
    </View>
  );
}
