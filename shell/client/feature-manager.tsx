import type { PluginSurfaceProps, PluginSettingsScreenContribution, SettingsState } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsSection, TextInput } from "@getpaseo/plugin/client/ui";
import { Fragment, useState } from "react";
import { ActivityIndicator, Pressable, Switch, Text, View } from "react-native";
import { collectCatalogTagGroups, type FeatureMetadata } from "../shared/catalog";
import { pendingFeatureIds } from "../shared/selection";
import { normalizeSidebarSettings, type shellSettings } from "../shared/settings";
import type { RuntimeState } from "./runtime-store";
import { sortSidebarItems } from "./sidebar-drawer";
import type { RegisteredSidebarItem } from "./sidebar-store";

export interface ReloadState {
  status: "idle" | "running" | "error";
  message: string | null;
}

export type FeatureStatusFilter = "all" | "running" | "disabled" | "pending" | "error";

interface BannerState {
  kind: "ready" | "warning" | "loading" | "error";
  label: string;
  hint: string;
  accentButton: boolean;
}

interface Props extends PluginSurfaceProps {
  settings: SettingsState<typeof shellSettings.schema>;
  reloadState: ReloadState;
  reloadPlugin(): void;
  clearReloadError?(): void;
  retryRuntime?(): void;
  runtime: RuntimeState;
  featureCatalog: readonly FeatureMetadata[];
  featureSettingsScreens: Readonly<Record<string, PluginSettingsScreenContribution>>;
  sidebarItems?: readonly RegisteredSidebarItem[];
  openSettings(featureId: string): void;
  width: number;
  query: string;
  setQuery(query: string): void;
  statusFilter?: FeatureStatusFilter;
  setStatusFilter?(filter: FeatureStatusFilter): void;
  tagFilter?: string | null;
  setTagFilter?(tag: string | null): void;
}

const CARD_GAP = 12;
const MIN_CARD_WIDTH = 280;
const inline = { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 } as const;

export function FeatureManager({
  theme,
  layout,
  settings,
  runtime,
  openSettings,
  featureCatalog,
  featureSettingsScreens,
  sidebarItems = [],
  reloadState,
  reloadPlugin,
  clearReloadError,
  retryRuntime,
  width,
  query,
  setQuery,
  statusFilter = "all",
  setStatusFilter,
  tagFilter,
  setTagFilter,
}: Props) {
  const [sidebarToggle, setSidebarToggle] = useState<{ needle: string; expanded: boolean }>({
    needle: "",
    expanded: false,
  });
  const [searchFocused, setSearchFocused] = useState(false);
  const [internalTagFilter, setInternalTagFilter] = useState<string | null>(null);
  const [compactTagsExpanded, setCompactTagsExpanded] = useState(false);
  const colors = theme.colors;
  const reloading = reloadState.status === "running";
  const loadingStatus = settings.status === "loading" || runtime.status === "loading";
  const toggleDisabled = settings.status !== "ready" || settings.saving || reloading;
  const reloadDisabled = settings.saving || reloading || loadingStatus;
  const rawPending = settings.status === "ready" && runtime.status === "ready"
    ? pendingFeatureIds(featureCatalog, settings.values.enabled, runtime.enabledIds) : [];
  const runningIds = new Set(runtime.enabledIds);
  const featureErrors = runtime.featureErrors ?? {};
  // An enabled feature that failed during this startup is in error state, not an unapplied toggle.
  const pending = rawPending.filter(
    (id) => !(featureErrors[id] && settings.status === "ready" && settings.values.enabled[id] === true),
  );
  const pendingIds = new Set(pending);
  const errorIds = new Set(
    featureCatalog.filter(({ id }) => Boolean(featureErrors[id])).map(({ id }) => id),
  );
  const sidebarConfig = normalizeSidebarSettings(settings.status === "ready" ? settings.values.sidebar : null);
  const orderedSidebarItems = sortSidebarItems(sidebarItems, sidebarConfig.order);
  const needle = query.trim().toLowerCase();
  const tagGroups = collectCatalogTagGroups(featureCatalog);
  const allTagSet = new Set(tagGroups.flatMap((group) => group.tags.map((entry) => entry.tag)));
  const rawTagFilter = setTagFilter ? (tagFilter ?? null) : internalTagFilter;
  const effectiveTag = rawTagFilter && allTagSet.has(rawTagFilter) ? rawTagFilter : null;
  const updateTagFilter = (next: string | null) => {
    if (setTagFilter) setTagFilter(next);
    else setInternalTagFilter(next);
  };
  const toggleTag = (tag: string) => {
    updateTagFilter(effectiveTag === tag ? null : tag);
  };

  const matchesSearch = (feature: FeatureMetadata) =>
    !needle || [feature.id, feature.name, feature.description, feature.author, ...feature.tags]
      .some((value) => value.toLowerCase().includes(needle));

  const searchAndTagMatched = featureCatalog.filter(
    (feature) => matchesSearch(feature) && (!effectiveTag || feature.tags.includes(effectiveTag)),
  );
  const effectiveFilter: FeatureStatusFilter =
    (statusFilter === "pending" && pendingIds.size === 0) || (statusFilter === "error" && errorIds.size === 0)
      ? "all"
      : statusFilter;

  const visible = searchAndTagMatched.filter((feature) => {
    if (effectiveFilter === "running") return runtime.status === "ready" && runningIds.has(feature.id);
    if (effectiveFilter === "disabled") return runtime.status === "ready" && !runningIds.has(feature.id);
    if (effectiveFilter === "pending") return pendingIds.has(feature.id);
    if (effectiveFilter === "error") return errorIds.has(feature.id);
    return true;
  });

  const sidebarMatchesQuery = Boolean(needle) && [
    "侧边栏", "折叠", "卷轴", "常驻", "悬停", "排序", "sidebar", "pin", "hover", "zeonest",
    ...orderedSidebarItems.flatMap((item) => [item.title, item.featureName, item.id]),
  ].some((value) => value.toLowerCase().includes(needle));
  const showSidebarSettings = orderedSidebarItems.length > 0 && (!needle || sidebarMatchesQuery);
  const isSidebarExpanded = sidebarToggle.needle === needle
    ? sidebarToggle.expanded
    : sidebarMatchesQuery;
  const pinnedCount = orderedSidebarItems.filter((item) => sidebarConfig.pinned[item.id] === true).length;
  const twoColumns = !layout.compact && width >= MIN_CARD_WIDTH * 2 + CARD_GAP;
  const muted = { color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 };
  const banner = resolveBannerState({
    reloading,
    loadingStatus,
    reloadState,
    runtime,
    pendingCount: pending.length,
    featureErrorCount: errorIds.size,
  });

  function saveShellDoc(nextValues: Parameters<typeof settings.save>[0]) {
    if (settings.status !== "ready" || toggleDisabled) return;
    clearReloadError?.();
    void settings.save(nextValues, settings.revision);
  }

  function revertPendingSwitches() {
    if (settings.status !== "ready" || runtime.status !== "ready" || toggleDisabled || pending.length === 0) return;
    const restoredEnabled: Record<string, boolean> = { ...settings.values.enabled };
    for (const feature of featureCatalog) {
      restoredEnabled[feature.id] = runningIds.has(feature.id);
    }
    saveShellDoc({ ...settings.values, enabled: restoredEnabled });
  }

  function moveSidebarItem(itemId: string, delta: -1 | 1) {
    if (settings.status !== "ready" || toggleDisabled) return;
    const ids = orderedSidebarItems.map((item) => item.id);
    const index = ids.indexOf(itemId);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= ids.length) return;
    const nextOrder = [...ids];
    const [moved] = nextOrder.splice(index, 1);
    if (!moved) return;
    nextOrder.splice(targetIndex, 0, moved);
    const hiddenOrder = sidebarConfig.order.filter((id) => !nextOrder.includes(id));
    saveShellDoc({
      ...settings.values,
      sidebar: { ...sidebarConfig, order: [...nextOrder, ...hiddenOrder] },
    });
  }

  const runningTotal = runtime.status === "ready"
    ? featureCatalog.filter(({ id }) => runningIds.has(id)).length
    : 0;
  const disabledTotal = runtime.status === "ready"
    ? featureCatalog.length - runningTotal
    : 0;

  const filterChips: Array<{ id: FeatureStatusFilter; label: string; count: number; tone?: "warning" | "danger" }> = [
    { id: "all", label: "全部", count: featureCatalog.length },
    ...(runtime.status === "ready"
      ? [
        { id: "running" as const, label: "运行中", count: runningTotal },
        { id: "disabled" as const, label: "未启用", count: disabledTotal },
      ]
      : []),
    ...(pendingIds.size > 0
      ? [{ id: "pending" as const, label: "待生效", count: pendingIds.size, tone: "warning" as const }]
      : []),
    ...(errorIds.size > 0
      ? [{ id: "error" as const, label: "异常", count: errorIds.size, tone: "danger" as const }]
      : []),
  ];

  const hasFilter = Boolean(needle) || effectiveFilter !== "all" || Boolean(effectiveTag);
  const totalTagCount = tagGroups.reduce((sum, group) => sum + group.tags.length, 0);
  const collapseTagBar = layout.compact && totalTagCount > 4;

  return (
    <View style={{ gap: 12, backgroundColor: colors.surface0 }}>
      <View style={twoColumns ? inline : { gap: 8 }}>
        <View style={{ flexShrink: 1, gap: 3 }}>
          <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 20, fontWeight: "600" }}>功能集</Text>
          <Text style={muted} accessibilityLiveRegion="polite">
            {hasFilter ? `${visible.length} / ${featureCatalog.length} 项功能` : `${featureCatalog.length} 项功能`}
            {runtime.status === "ready" && ` · ${runningTotal} 项运行中`}
            {pendingIds.size > 0 && ` · ${pendingIds.size} 项待生效`}
          </Text>
        </View>
        {featureCatalog.length > 0 && (
          <View style={{
            flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1,
            borderColor: searchFocused ? colors.accent : colors.border,
            borderRadius: 8, backgroundColor: colors.surface1, paddingLeft: 10, paddingRight: query ? 6 : 10,
            width: twoColumns ? 268 : "100%",
          }}>
            <Icon name="Search" size={16} color={searchFocused ? colors.accent : colors.foregroundMuted} />
            <TextInput
              accessibilityLabel="搜索功能"
              placeholder="搜索名称、ID、说明、标签、作者"
              placeholderTextColor={colors.foregroundMuted}
              value={query}
              onChangeText={setQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="search"
              style={{ flex: 1, minWidth: 0, minHeight: 42, color: colors.foreground, fontSize: 14, ...({ outlineStyle: "none" } as object) }}
            />
            {query.length > 0 && (
              <Pressable
                testID="zeonest-search-clear"
                accessibilityRole="button"
                accessibilityLabel="清除搜索"
                hitSlop={6}
                onPress={() => setQuery("")}
                style={({ pressed }) => ({
                  width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center",
                  backgroundColor: pressed ? colors.surface2 : "transparent",
                })}
              >
                <Icon name="X" size={14} color={colors.foregroundMuted} />
              </Pressable>
            )}
          </View>
        )}
      </View>

      <SettingsCard testID="zeonest-status-banner">
        <View style={{
          flexDirection: layout.compact ? "column" : "row",
          alignItems: layout.compact ? "stretch" : "center",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 10,
          minHeight: 58,
        }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
            <View testID="zeonest-status-icon" style={{
              width: 24, height: 24, alignItems: "center", justifyContent: "center", flexShrink: 0,
            }}>
              {banner.kind === "loading" ? (
                <ActivityIndicator size="small" color={reloading ? colors.accent : colors.foregroundMuted} />
              ) : (
                <Icon
                  name={banner.kind === "ready" ? "CircleCheck" : banner.kind === "warning" ? "TriangleAlert" : "CircleAlert"}
                  size={18}
                  color={banner.kind === "ready" ? colors.statusSuccess : banner.kind === "warning" ? colors.statusWarning : colors.statusDanger}
                />
              )}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }} accessibilityLiveRegion="polite">
              <Text
                numberOfLines={banner.kind === "error" ? undefined : 1}
                style={{
                  color: banner.kind === "error" ? colors.statusDanger : colors.foreground,
                  fontSize: 14, fontWeight: "600", lineHeight: 20,
                }}
              >
                {banner.label}
              </Text>
              <Text
                accessibilityRole={banner.kind === "error" ? "alert" : undefined}
                numberOfLines={banner.kind === "error" ? undefined : 1}
                style={{
                  color: banner.kind === "error" ? colors.statusDanger : colors.foregroundMuted,
                  fontSize: 12, lineHeight: 17,
                }}
              >
                {banner.hint}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-end", gap: 8, flexShrink: 0 }}>
            {runtime.status === "error" && retryRuntime && !reloading && (
              <Pressable
                testID="zeonest-retry-runtime-button"
                accessibilityRole="button"
                accessibilityLabel="重试读取运行状态"
                hitSlop={4}
                onPress={retryRuntime}
                style={({ pressed }) => ({
                  flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5,
                  minHeight: layout.compact ? 40 : 36, paddingHorizontal: 10, borderRadius: 8,
                  borderWidth: 1, borderColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : colors.surface0,
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <Icon name="RotateCw" size={14} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>重试</Text>
              </Pressable>
            )}
            {pendingIds.size > 0 && !reloading && (
              <Pressable
                testID="zeonest-revert-pending-button"
                accessibilityRole="button"
                accessibilityLabel="撤销待生效的开关变更"
                accessibilityState={{ disabled: toggleDisabled }}
                disabled={toggleDisabled}
                hitSlop={4}
                onPress={revertPendingSwitches}
                style={({ pressed }) => ({
                  flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5,
                  minHeight: layout.compact ? 40 : 36, paddingHorizontal: 10, borderRadius: 8,
                  borderWidth: 1, borderColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : colors.surface0,
                  opacity: toggleDisabled ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                <Icon name="Undo2" size={14} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>撤销</Text>
              </Pressable>
            )}
            <Pressable
              testID="zeonest-reload-button"
              accessibilityRole="button"
              accessibilityLabel={reloading ? "正在重新加载" : "重新加载"}
              accessibilityState={{ disabled: reloadDisabled, busy: reloading }}
              disabled={reloadDisabled}
              hitSlop={4}
              onPress={() => { if (!reloadDisabled) reloadPlugin(); }}
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
                minHeight: layout.compact ? 40 : 36, paddingHorizontal: 12, borderRadius: 8, flexShrink: 0,
                borderWidth: 1,
                borderColor: banner.accentButton ? colors.accent : colors.border,
                backgroundColor: banner.accentButton
                  ? colors.accent
                  : pressed ? colors.surface2 : colors.surface0,
                opacity: reloadDisabled ? 0.5 : pressed ? 0.85 : 1,
              })}
            >
              <Icon
                name="RefreshCw"
                size={14}
                color={banner.accentButton ? colors.accentForeground : colors.foregroundMuted}
              />
              <Text style={{
                color: banner.accentButton ? colors.accentForeground : colors.foreground,
                fontSize: 13, fontWeight: "500", lineHeight: 18,
              }}>
                重新加载
              </Text>
            </Pressable>
          </View>
        </View>
      </SettingsCard>

      {(settings.status === "error" || settings.status === "invalid") && (
        <SettingsSection title="无法读取开关">
          <SettingsCard>
            <SettingsAction label={settings.error} actionLabel="重新读取"
              onPress={() => { clearReloadError?.(); void settings.reload(); }} />
            {settings.status === "invalid" && <SettingsAction label="恢复所有子功能为关闭"
              hint="仅重置壳的开关，不改动子功能配置。" actionLabel="重置开关"
              disabled={settings.saving || reloading} onPress={() => { if (!reloading) { clearReloadError?.(); void settings.reset(); } }} />}
          </SettingsCard>
        </SettingsSection>
      )}
      {settings.saveError && (
        <SettingsCard><SettingsAction label={settings.saveError}
          hint="保存未成功。重新读取后再操作，避免覆盖其他客户端的修改。"
          actionLabel="重新读取" onPress={() => { clearReloadError?.(); void settings.reload(); }} /></SettingsCard>
      )}

      {showSidebarSettings && (
        <View
          testID="zeonest-sidebar-settings"
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            borderRadius: 10,
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 10,
          }}
        >
          <Pressable
            testID="zeonest-sidebar-settings-toggle"
            accessibilityRole="button"
            accessibilityLabel={isSidebarExpanded ? "收起侧边栏折叠区管理" : "展开侧边栏折叠区管理"}
            accessibilityState={{ expanded: isSidebarExpanded }}
            onPress={() => setSidebarToggle({ needle, expanded: !isSidebarExpanded })}
            style={({ pressed }) => ({
              ...inline,
              minHeight: layout.compact ? 40 : 34,
              borderRadius: 6,
              backgroundColor: pressed ? colors.surface2 : "transparent",
            })}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 14, fontWeight: "600", lineHeight: 20 }}>
                侧边栏折叠区
              </Text>
              <Text numberOfLines={layout.compact ? 2 : 1} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {pinnedCount > 0
                  ? `常驻外部 ${pinnedCount} / ${orderedSidebarItems.length} 项 · 悬停展开：${sidebarConfig.hoverExpand ? "开" : "关"} · 立即生效`
                  : `全部 ${orderedSidebarItems.length} 项收入折叠区 · 悬停展开：${sidebarConfig.hoverExpand ? "开" : "关"} · 立即生效`}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
                {isSidebarExpanded ? "收起" : "管理"}
              </Text>
              <Icon name={isSidebarExpanded ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
            </View>
          </Pressable>

          {isSidebarExpanded && (
            <>
              <View style={{ height: 1, backgroundColor: colors.border }} />
              {/* Keep border/background off switch ancestors so DOM-level settings restylers (e.g. ChatPolish) never mistake the switch's checkbox input wrapper for a 32px text field. */}
              <View
                testID="zeonest-sidebar-settings-body"
                style={{ gap: 10 }}
              >
                <View
                  testID="zeonest-sidebar-hover-row"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    paddingVertical: 2,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>
                      悬停自动展开
                    </Text>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                      鼠标悬停在侧边栏 Zeonest 折叠条时自动展开浮层菜单
                    </Text>
                  </View>
                  <View style={{ flexShrink: 0, justifyContent: "center" }}>
                    <Switch
                      testID="zeonest-sidebar-hover-switch"
                      accessibilityLabel="悬停自动展开侧边栏折叠区"
                      value={sidebarConfig.hoverExpand}
                      disabled={toggleDisabled}
                      trackColor={{ false: colors.border, true: colors.accent }}
                      ios_backgroundColor={colors.surface2}
                      hitSlop={6}
                      onValueChange={(value) => {
                        if (settings.status !== "ready") return;
                        saveShellDoc({
                          ...settings.values,
                          sidebar: { ...sidebarConfig, hoverExpand: value },
                        });
                      }}
                    />
                  </View>
                </View>

                <View style={{ height: 1, backgroundColor: colors.border }} />

                <View
                  testID="zeonest-sidebar-pin-list"
                  style={{ gap: 6 }}
                >
                {orderedSidebarItems.map((item, index) => {
                  const pinned = sidebarConfig.pinned[item.id] === true;
                  const showFeatureSubtitle = item.featureName && item.featureName !== item.title;
                  return (
                    <View
                      key={item.id}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        minHeight: layout.compact ? 40 : 34,
                        paddingVertical: 4,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>
                          {item.title}
                        </Text>
                        {showFeatureSubtitle && (
                          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                            {item.featureName}
                          </Text>
                        )}
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        {orderedSidebarItems.length > 1 && (
                          <>
                            <Pressable
                              testID={`zeonest-sidebar-move-up-${item.id}`}
                              accessibilityRole="button"
                              accessibilityLabel={`上移 ${item.title}`}
                              accessibilityState={{ disabled: toggleDisabled || index === 0 }}
                              disabled={toggleDisabled || index === 0}
                              hitSlop={4}
                              onPress={() => moveSidebarItem(item.id, -1)}
                              style={({ pressed }) => ({
                                width: layout.compact ? 36 : 30, height: layout.compact ? 36 : 30,
                                borderRadius: 6, borderWidth: 1, borderColor: colors.border,
                                alignItems: "center", justifyContent: "center",
                                backgroundColor: pressed ? colors.surface2 : colors.surface0,
                                opacity: toggleDisabled || index === 0 ? 0.35 : 1,
                              })}
                            >
                              <Icon name="ArrowUp" size={13} color={colors.foregroundMuted} />
                            </Pressable>
                            <Pressable
                              testID={`zeonest-sidebar-move-down-${item.id}`}
                              accessibilityRole="button"
                              accessibilityLabel={`下移 ${item.title}`}
                              accessibilityState={{ disabled: toggleDisabled || index === orderedSidebarItems.length - 1 }}
                              disabled={toggleDisabled || index === orderedSidebarItems.length - 1}
                              hitSlop={4}
                              onPress={() => moveSidebarItem(item.id, 1)}
                              style={({ pressed }) => ({
                                width: layout.compact ? 36 : 30, height: layout.compact ? 36 : 30,
                                borderRadius: 6, borderWidth: 1, borderColor: colors.border,
                                alignItems: "center", justifyContent: "center",
                                backgroundColor: pressed ? colors.surface2 : colors.surface0,
                                opacity: toggleDisabled || index === orderedSidebarItems.length - 1 ? 0.35 : 1,
                              })}
                            >
                              <Icon name="ArrowDown" size={13} color={colors.foregroundMuted} />
                            </Pressable>
                          </>
                        )}
                        <Pressable
                          testID={`zeonest-sidebar-pin-${item.id}`}
                          accessibilityRole="checkbox"
                          accessibilityLabel={`${item.title}：常驻侧边栏外部`}
                          accessibilityState={{ checked: pinned, disabled: toggleDisabled }}
                          disabled={toggleDisabled}
                          hitSlop={4}
                          onPress={() => {
                            if (settings.status !== "ready") return;
                            saveShellDoc({
                              ...settings.values,
                              sidebar: {
                                ...sidebarConfig,
                                pinned: { ...sidebarConfig.pinned, [item.id]: !pinned },
                              },
                            });
                          }}
                          style={({ pressed }) => ({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            minHeight: layout.compact ? 36 : 30,
                            paddingHorizontal: 10,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: pinned ? colors.accent : colors.border,
                            backgroundColor: pinned
                              ? colors.accent
                              : pressed ? colors.surface2 : colors.surface0,
                            opacity: toggleDisabled ? 0.5 : pressed ? 0.85 : 1,
                          })}
                        >
                          <Icon
                            name="Pin"
                            size={12}
                            color={pinned ? colors.accentForeground : colors.foregroundMuted}
                          />
                          <Text style={{
                            color: pinned ? colors.accentForeground : colors.foreground,
                            fontSize: 12,
                            fontWeight: pinned ? "600" : "500",
                            lineHeight: 16,
                          }}>
                            {pinned ? "已常驻" : "常驻"}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })}
                </View>
              </View>
            </>
          )}
        </View>
      )}

      {featureCatalog.length > 0 && (setStatusFilter || tagGroups.length > 0) && (
        <View style={{ gap: 8 }}>
          {setStatusFilter && (
            <View testID="zeonest-status-filters" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {filterChips.map((chip) => {
                const active = effectiveFilter === chip.id;
                const toneColor = chip.tone === "warning"
                  ? colors.statusWarning
                  : chip.tone === "danger"
                    ? colors.statusDanger
                    : colors.accent;
                return (
                  <Pressable
                    key={chip.id}
                    testID={`zeonest-filter-${chip.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`筛选：${chip.label}（${chip.count}）`}
                    accessibilityState={{ selected: active }}
                    hitSlop={4}
                    onPress={() => setStatusFilter(chip.id)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      minHeight: layout.compact ? 36 : 30,
                      paddingHorizontal: 10,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: active ? toneColor : colors.border,
                      backgroundColor: active
                        ? toneColor
                        : pressed ? colors.surface2 : colors.surface1,
                    })}
                  >
                    <Text style={{
                      color: active ? colors.accentForeground : colors.foreground,
                      fontSize: 12,
                      fontWeight: active ? "600" : "500",
                      lineHeight: 16,
                    }}>
                      {`${chip.label} ${chip.count}`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {tagGroups.length > 0 && (
            <View testID="zeonest-tag-filters" style={{ gap: 8 }}>
              {collapseTagBar ? (
                <View style={{
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 8,
                  backgroundColor: colors.surface1,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  gap: 8,
                }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 32 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                      <Icon name="Tag" size={13} color={colors.foregroundMuted} />
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>标签</Text>
                      {effectiveTag && (
                        <Pressable
                          testID="zeonest-tag-filter-clear"
                          accessibilityRole="button"
                          accessibilityLabel={`清除标签筛选：${effectiveTag}`}
                          hitSlop={4}
                          onPress={() => updateTagFilter(null)}
                          style={({ pressed }) => ({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            paddingHorizontal: 8,
                            minHeight: 26,
                            borderRadius: 6,
                            backgroundColor: colors.accent,
                            opacity: pressed ? 0.85 : 1,
                          })}
                        >
                          <Text style={{ color: colors.accentForeground, fontSize: 12, fontWeight: "600", lineHeight: 16 }}>
                            {effectiveTag}
                          </Text>
                          <Icon name="X" size={12} color={colors.accentForeground} />
                        </Pressable>
                      )}
                    </View>
                    <Pressable
                      testID="zeonest-tag-filters-toggle"
                      accessibilityRole="button"
                      accessibilityLabel={compactTagsExpanded ? "收起标签筛选" : "展开标签筛选"}
                      accessibilityState={{ expanded: compactTagsExpanded }}
                      hitSlop={6}
                      onPress={() => setCompactTagsExpanded((open) => !open)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        minHeight: 30,
                        paddingHorizontal: 6,
                        borderRadius: 6,
                        backgroundColor: pressed ? colors.surface2 : "transparent",
                      })}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
                        {compactTagsExpanded ? "收起" : `展开 (${totalTagCount})`}
                      </Text>
                      <Icon name={compactTagsExpanded ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
                    </Pressable>
                  </View>

                  {compactTagsExpanded && (
                    <View style={{ gap: 8, paddingTop: 4, borderTopWidth: 1, borderTopColor: colors.border }}>
                      {tagGroups.map((group) => (
                        <View key={group.key} style={{ gap: 5 }}>
                          <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "500", lineHeight: 15 }}>
                            {group.label}
                          </Text>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            {group.tags.map(({ tag, count }) => {
                              const selected = effectiveTag === tag;
                              return (
                                <Pressable
                                  key={tag}
                                  testID={`zeonest-tag-filter-${tag}`}
                                  accessibilityRole="button"
                                  accessibilityLabel={`按标签 ${tag} 筛选（${count}）`}
                                  accessibilityState={{ selected }}
                                  hitSlop={4}
                                  onPress={() => toggleTag(tag)}
                                  style={({ pressed }) => ({
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 4,
                                    minHeight: 34,
                                    paddingHorizontal: 9,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: selected ? colors.accent : colors.border,
                                    backgroundColor: selected
                                      ? colors.accent
                                      : pressed ? colors.surface2 : colors.surface0,
                                  })}
                                >
                                  <Text style={{
                                    color: selected ? colors.accentForeground : colors.foreground,
                                    fontSize: 12,
                                    fontWeight: selected ? "600" : "500",
                                    lineHeight: 16,
                                  }}>
                                    {tag}
                                  </Text>
                                  <Text style={{
                                    color: selected ? colors.accentForeground : colors.foregroundMuted,
                                    fontSize: 11,
                                    lineHeight: 15,
                                    opacity: selected ? 0.85 : 1,
                                  }}>
                                    {String(count)}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              ) : (
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginRight: 2 }}>
                    <Icon name="Tag" size={13} color={colors.foregroundMuted} />
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500", lineHeight: 16 }}>
                      标签
                    </Text>
                  </View>
                  {tagGroups.map((group, groupIndex) => (
                    <Fragment key={group.key}>
                      {groupIndex > 0 && (
                        <View
                          style={{
                            width: 1,
                            height: 14,
                            backgroundColor: colors.border,
                            marginHorizontal: 2,
                          }}
                        />
                      )}
                      {group.tags.map(({ tag, count }) => {
                        const selected = effectiveTag === tag;
                        return (
                          <Pressable
                            key={tag}
                            testID={`zeonest-tag-filter-${tag}`}
                            accessibilityRole="button"
                            accessibilityLabel={`按标签 ${tag} 筛选（${count}）`}
                            accessibilityState={{ selected }}
                            hitSlop={4}
                            onPress={() => toggleTag(tag)}
                            style={({ pressed }) => ({
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              minHeight: layout.compact ? 34 : 28,
                              paddingHorizontal: 8,
                              borderRadius: 6,
                              borderWidth: 1,
                              borderColor: selected ? colors.accent : colors.border,
                              backgroundColor: selected
                                ? colors.accent
                                : pressed ? colors.surface2 : colors.surface0,
                            })}
                          >
                            <Text style={{
                              color: selected ? colors.accentForeground : colors.foreground,
                              fontSize: 12,
                              fontWeight: selected ? "600" : "500",
                              lineHeight: 16,
                            }}>
                              {tag}
                            </Text>
                            <Text style={{
                              color: selected ? colors.accentForeground : colors.foregroundMuted,
                              fontSize: 11,
                              lineHeight: 15,
                              opacity: selected ? 0.85 : 1,
                            }}>
                              {String(count)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </Fragment>
                  ))}
                  {effectiveTag && (
                    <Pressable
                      testID="zeonest-tag-filter-clear"
                      accessibilityRole="button"
                      accessibilityLabel={`清除标签筛选：${effectiveTag}`}
                      hitSlop={4}
                      onPress={() => updateTagFilter(null)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 3,
                        minHeight: layout.compact ? 34 : 28,
                        paddingHorizontal: 7,
                        borderRadius: 6,
                        backgroundColor: pressed ? colors.surface2 : "transparent",
                      })}
                    >
                      <Icon name="X" size={12} color={colors.foregroundMuted} />
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
                        清除标签
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          )}
        </View>
      )}

      {visible.length === 0 ? (
        <SettingsCard>
          <View style={{ padding: 12, gap: 8 }}>
            <Text style={muted}>
              {featureCatalog.length ? "没有匹配的功能，试试调整关键词或筛选条件。" : "尚未集成子功能。"}
            </Text>
            {hasFilter && (
              <Pressable
                testID="zeonest-reset-filters"
                accessibilityRole="button"
                accessibilityLabel="重置搜索与筛选"
                onPress={() => {
                  setQuery("");
                  setStatusFilter?.("all");
                  updateTagFilter(null);
                }}
                style={({ pressed }) => ({
                  alignSelf: "flex-start",
                  paddingHorizontal: 10,
                  minHeight: 32,
                  justifyContent: "center",
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : colors.surface0,
                })}
              >
                <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>清除筛选</Text>
              </Pressable>
            )}
          </View>
        </SettingsCard>
      ) : (
        <View testID="zeonest-feature-grid" style={{ flexDirection: "row", flexWrap: "wrap", gap: CARD_GAP }}>
          {visible.map((feature) => {
            const screen = featureSettingsScreens[feature.id];
            return renderFeatureCard({
              feature,
              colors,
              width: twoColumns ? (width - CARD_GAP) / 2 : "100%",
              running: runtime.status === "ready" ? runningIds.has(feature.id) : undefined,
              pending: pendingIds.has(feature.id),
              featureError: featureErrors[feature.id],
              enabled: settings.status === "ready" && settings.values.enabled[feature.id] === true,
              disabled: toggleDisabled,
              activeTag: effectiveTag,
              onTagPress: toggleTag,
              openSettings: screen ? () => openSettings(feature.id) : undefined,
              setEnabled: (value) => {
                if (settings.status !== "ready") return;
                saveShellDoc({
                  ...settings.values,
                  enabled: { ...settings.values.enabled, [feature.id]: value },
                });
              },
            });
          })}
        </View>
      )}
    </View>
  );
}

function resolveBannerState({ reloading, loadingStatus, reloadState, runtime, pendingCount, featureErrorCount }: {
  reloading: boolean;
  loadingStatus: boolean;
  reloadState: ReloadState;
  runtime: RuntimeState;
  pendingCount: number;
  featureErrorCount: number;
}): BannerState {
  if (reloading) {
    return { kind: "loading", label: "正在重新加载", hint: "完成后页面将自动刷新", accentButton: false };
  }
  if (reloadState.status === "error") {
    return { kind: "error", label: "重新加载失败", hint: reloadState.message ?? "请检查插件状态后重试。", accentButton: false };
  }
  if (runtime.status === "error") {
    return { kind: "error", label: "插件启动失败", hint: `启动失败：${runtime.error}。可重试读取状态或查看插件日志后重新加载。`, accentButton: false };
  }
  if (loadingStatus) {
    return { kind: "loading", label: "正在读取运行状态", hint: "正在同步开关与本次运行状态", accentButton: false };
  }
  if (pendingCount > 0) {
    return { kind: "warning", label: `${pendingCount} 项开关待生效`, hint: "点击重新加载后生效，或撤销恢复当前运行态", accentButton: true };
  }
  if (featureErrorCount > 0) {
    return { kind: "error", label: `${featureErrorCount} 项功能启动失败`, hint: "其余已启用功能正常运行；可查看异常卡片并关闭后重新加载", accentButton: false };
  }
  return { kind: "ready", label: "运行正常", hint: "当前开关配置已生效", accentButton: false };
}

function renderFeatureCard({
  feature,
  colors,
  width,
  running,
  pending,
  featureError,
  enabled,
  disabled,
  activeTag,
  onTagPress,
  setEnabled,
  openSettings,
}: {
  feature: FeatureMetadata;
  colors: PluginSurfaceProps["theme"]["colors"];
  width: number | "100%";
  running: boolean | undefined;
  pending: boolean;
  featureError: string | undefined;
  enabled: boolean;
  disabled: boolean;
  activeTag: string | null;
  onTagPress(tag: string): void;
  setEnabled(value: boolean): void;
  openSettings: (() => void) | undefined;
}) {
  const status = featureError
    ? (pending ? "启动失败 · 待更新" : "启动失败")
    : running === undefined
      ? "状态未确认"
      : pending
        ? (running ? "运行中 · 待关闭" : "未启用 · 待启用")
        : running ? "运行中" : "未启用";
  const statusColor = featureError
    ? colors.statusDanger
    : pending ? colors.statusWarning : running ? colors.statusSuccess : colors.foregroundMuted;

  return (
    <View key={feature.id} testID={`zeonest-feature-${feature.id}`} style={{
      width,
      borderWidth: 1,
      borderColor: featureError ? colors.statusDanger : colors.border,
      backgroundColor: colors.surface1,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingTop: 10,
      paddingBottom: 4,
    }}>
      <View style={inline}>
        <Text accessibilityRole="header" style={{ flexShrink: 1, color: colors.foreground, fontSize: 15, fontWeight: "600" }}>
          {feature.name}
        </Text>
        <Switch
          accessibilityLabel={`启用 ${feature.name}`}
          value={enabled}
          disabled={disabled}
          trackColor={{ false: colors.border, true: colors.accent }}
          ios_backgroundColor={colors.surface2}
          hitSlop={6}
          onValueChange={setEnabled}
        />
      </View>
      <View style={{ flexGrow: 1, gap: 6, paddingVertical: 6 }}>
        <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>{feature.description}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
          {[`v${feature.version}`, feature.author].filter(Boolean).join(" · ")}
        </Text>
        {feature.tags.length > 0 && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            {feature.tags.map((tag) => {
              const selected = activeTag === tag;
              return (
                <Pressable
                  key={tag}
                  testID={`zeonest-tag-${feature.id}-${tag}`}
                  accessibilityRole="button"
                  accessibilityLabel={`按标签 ${tag} 筛选`}
                  accessibilityState={{ selected }}
                  onPress={() => onTagPress(tag)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: selected ? colors.accent : colors.border,
                    backgroundColor: selected
                      ? colors.accent
                      : pressed ? colors.surface2 : colors.surface0,
                  })}
                >
                  <Text style={{
                    color: selected ? colors.accentForeground : colors.foregroundMuted,
                    fontSize: 11,
                    lineHeight: 15,
                  }}>
                    {tag}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {featureError && (
          <Text
            testID={`zeonest-feature-error-${feature.id}`}
            accessibilityRole="alert"
            numberOfLines={2}
            style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}
          >
            {`异常：${featureError}`}
          </Text>
        )}
      </View>
      <View style={{ ...inline, minHeight: 44, borderTopWidth: 1, borderTopColor: colors.border }}>
        <Text style={{ flexShrink: 1, color: statusColor, fontSize: 12, lineHeight: 18 }}>{status}</Text>
        {openSettings && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${feature.name}：打开配置`}
            onPress={openSettings}
            style={({ pressed }) => ({
              minHeight: 44, borderRadius: 6, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 3,
              backgroundColor: pressed ? colors.surface2 : "transparent",
            })}
          >
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>配置</Text>
            <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
          </Pressable>
        )}
      </View>
    </View>
  );
}
