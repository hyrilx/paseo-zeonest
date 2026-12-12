import type { PluginSurfaceProps, PluginSettingsScreenContribution, SettingsState } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsSection, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  collectCatalogTagGroups,
  extractFeatureTagSlots,
  groupFeaturesByDomain,
  resolveDomainIconName,
  type CatalogTagGroup,
  type FeatureMetadata,
} from "../shared/catalog";
import { pendingFeatureIds } from "../shared/selection";
import { normalizeSidebarSettings, type shellSettings } from "../shared/settings";
import type { RuntimeState } from "./runtime-store";
import { SidebarConfigPanel } from "./sidebar-config-panel";
import { sortSidebarItems } from "./sidebar-drawer";
import type { RegisteredSidebarItem } from "./sidebar-store";
import { ThemeSwitch, withAlpha } from "./theme-switch";

type ThemeColors = PluginSurfaceProps["theme"]["colors"];

export interface ReloadState {
  status: "idle" | "running" | "error";
  message: string | null;
}

export type FeatureStatusFilter = "all" | "running" | "disabled" | "pending" | "error";
export type FeatureManagerTab = "features" | "shell";
export type FeatureViewMode = "grouped" | "flat";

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
  activeTab?: FeatureManagerTab;
  setActiveTab?(tab: FeatureManagerTab): void;
  viewMode?: FeatureViewMode;
  setViewMode?(mode: FeatureViewMode): void;
}

function resolveButtonOpacity(disabled: boolean, pressed: boolean): number {
  if (disabled) {
    return 0.5;
  }
  return pressed ? 0.85 : 1;
}

function resolvePressBackground(active: boolean, pressed: boolean, activeBg: string, pressedBg: string, idleBg: string): string {
  if (active) {
    return activeBg;
  }
  return pressed ? pressedBg : idleBg;
}

function resolveStatusChipTextColor(
  tone: "warning" | "danger" | undefined,
  colors: ThemeColors,
): string {
  if (tone === "warning") {
    return colors.statusWarning;
  }
  if (tone === "danger") {
    return colors.statusDanger;
  }
  return colors.foreground;
}

function resolveBannerVisuals(kind: BannerState["kind"], colors: ThemeColors) {
  if (kind === "warning") {
    return {
      toneColor: colors.statusWarning,
      borderColor: colors.statusWarning,
      backgroundColor: withAlpha(colors.statusWarning, 0.09, colors.surface1),
      iconName: "TriangleAlert" as const,
    };
  }
  if (kind === "error") {
    return {
      toneColor: colors.statusDanger,
      borderColor: colors.statusDanger,
      backgroundColor: withAlpha(colors.statusDanger, 0.08, colors.surface1),
      iconName: "CircleAlert" as const,
    };
  }
  if (kind === "loading") {
    return {
      toneColor: colors.accent,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      iconName: "CircleCheck" as const,
    };
  }
  return {
    toneColor: colors.statusSuccess,
    borderColor: colors.border,
    backgroundColor: colors.surface1,
    iconName: "CircleCheck" as const,
  };
}

function resolveCardVisuals({
  running,
  pending,
  featureError,
  colors,
}: {
  running: boolean | undefined;
  pending: boolean;
  featureError: string | undefined;
  colors: ThemeColors;
}) {
  if (featureError) {
    return {
      status: pending ? "启动失败 · 待更新" : "启动失败",
      statusColor: colors.statusDanger,
      cardBorderColor: colors.statusDanger,
      iconTileBg: withAlpha(colors.statusDanger, 0.12, colors.surface2),
      iconColor: colors.statusDanger,
    };
  }
  if (running === undefined) {
    return {
      status: "状态未确认",
      statusColor: colors.foregroundMuted,
      cardBorderColor: colors.border,
      iconTileBg: colors.surface2,
      iconColor: colors.foregroundMuted,
    };
  }
  if (pending) {
    return {
      status: running ? "运行中 · 待关闭" : "未启用 · 待启用",
      statusColor: colors.statusWarning,
      cardBorderColor: colors.statusWarning,
      iconTileBg: withAlpha(colors.statusWarning, 0.12, colors.surface2),
      iconColor: colors.statusWarning,
    };
  }
  if (running) {
    return {
      status: "运行中",
      statusColor: colors.statusSuccess,
      cardBorderColor: colors.border,
      iconTileBg: withAlpha(colors.accent, 0.11, colors.surface2),
      iconColor: colors.accent,
    };
  }
  return {
    status: "未启用",
    statusColor: colors.foregroundMuted,
    cardBorderColor: colors.border,
    iconTileBg: colors.surface2,
    iconColor: colors.foregroundMuted,
  };
}

const CARD_GAP = 10;
const MIN_CARD_WIDTH = 280;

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
  activeTab,
  setActiveTab,
  viewMode,
  setViewMode,
}: Props) {
  const [internalTagFilter, setInternalTagFilter] = useState<string | null>(null);
  const [internalTab, setInternalTab] = useState<FeatureManagerTab>("features");
  const [internalViewMode, setInternalViewMode] = useState<FeatureViewMode>("grouped");
  const [tagDrawerOpen, setTagDrawerOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);

  const colors = theme.colors;
  const reloading = reloadState.status === "running";
  const loadingStatus = settings.status === "loading" || runtime.status === "loading";
  const toggleDisabled = settings.status !== "ready" || settings.saving || reloading;
  const reloadDisabled = settings.saving || reloading || loadingStatus;

  const rawPending = settings.status === "ready" && runtime.status === "ready"
    ? pendingFeatureIds(featureCatalog, settings.values.enabled, runtime.enabledIds)
    : [];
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
  const pinnedCount = orderedSidebarItems.filter((item) => sidebarConfig.pinned[item.id] === true).length;

  const currentTab: FeatureManagerTab = setActiveTab ? (activeTab ?? "features") : internalTab;
  const updateTab = (next: FeatureManagerTab) => {
    if (setActiveTab) setActiveTab(next);
    else setInternalTab(next);
  };

  const currentViewMode: FeatureViewMode = setViewMode ? (viewMode ?? "grouped") : internalViewMode;
  const updateViewMode = (next: FeatureViewMode) => {
    if (setViewMode) setViewMode(next);
    else setInternalViewMode(next);
  };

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

  const needle = query.trim().toLowerCase();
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

  const twoColumns = !layout.compact && width >= MIN_CARD_WIDTH * 2 + CARD_GAP;
  const cardWidth: number | "100%" = twoColumns ? (width - CARD_GAP) / 2 : "100%";

  const runningTotal = runtime.status === "ready"
    ? featureCatalog.filter(({ id }) => runningIds.has(id)).length
    : 0;
  const disabledTotal = runtime.status === "ready"
    ? featureCatalog.length - runningTotal
    : 0;
  const hasFilter = Boolean(needle) || effectiveFilter !== "all" || Boolean(effectiveTag);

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

  const domainGroups = currentViewMode === "grouped" ? groupFeaturesByDomain(visible) : [];

  const renderCard = (feature: FeatureMetadata) => {
    const screen = featureSettingsScreens[feature.id];
    return (
      <FeatureCard
        key={feature.id}
        feature={feature}
        colors={colors}
        compact={layout.compact}
        width={cardWidth}
        showDomainTag={currentViewMode === "flat"}
        running={runtime.status === "ready" ? runningIds.has(feature.id) : undefined}
        pending={pendingIds.has(feature.id)}
        featureError={featureErrors[feature.id]}
        enabled={settings.status === "ready" && settings.values.enabled[feature.id] === true}
        disabled={toggleDisabled}
        activeTag={effectiveTag}
        onTagPress={toggleTag}
        openSettings={screen ? () => openSettings(feature.id) : undefined}
        setEnabled={(value) => {
          if (settings.status !== "ready") return;
          saveShellDoc({
            ...settings.values,
            enabled: { ...settings.values.enabled, [feature.id]: value },
          });
        }}
      />
    );
  };

  return (
    <View style={{ gap: 16, backgroundColor: colors.surface0 }}>
      {/* Page Title & Live Telemetry Summary */}
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 20, fontWeight: "600", lineHeight: 26 }}>
          功能集
        </Text>
        <View
          accessibilityLiveRegion="polite"
          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
            {hasFilter ? `${visible.length} / ${featureCatalog.length} 项功能` : `${featureCatalog.length} 项功能`}
          </Text>
          {runtime.status === "ready" && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>·</Text>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.statusSuccess }} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
                {`${runningTotal} 项运行中`}
              </Text>
            </View>
          )}
          {pendingIds.size > 0 && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>·</Text>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.statusWarning }} />
              <Text style={{ color: colors.statusWarning, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>
                {`${pendingIds.size} 项待生效`}
              </Text>
            </View>
          )}
          {errorIds.size > 0 && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>·</Text>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.statusDanger }} />
              <Text style={{ color: colors.statusDanger, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>
                {`${errorIds.size} 项异常`}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Layer 1: Permanent Plugin Status Strip */}
      <PluginStatusStrip
        banner={banner}
        colors={colors}
        compact={layout.compact}
        reloading={reloading}
        reloadDisabled={reloadDisabled}
        toggleDisabled={toggleDisabled}
        showRetry={runtime.status === "error" && Boolean(retryRuntime) && !reloading}
        showRevert={pendingIds.size > 0 && !reloading}
        onRetry={retryRuntime}
        onRevert={revertPendingSwitches}
        onReload={reloadPlugin}
      />

      {(settings.status === "error" || settings.status === "invalid") && (
        <SettingsSection title="无法读取开关">
          <SettingsCard>
            <SettingsAction
              label={settings.error}
              actionLabel="重新读取"
              onPress={() => { clearReloadError?.(); void settings.reload(); }}
            />
            {settings.status === "invalid" && (
              <SettingsAction
                label="恢复所有子功能为关闭"
                hint="仅重置壳的开关，不改动子功能配置。"
                actionLabel="重置开关"
                disabled={settings.saving || reloading}
                onPress={() => { if (!reloading) { clearReloadError?.(); void settings.reset(); } }}
              />
            )}
          </SettingsCard>
        </SettingsSection>
      )}

      {settings.saveError && (
        <SettingsCard>
          <SettingsAction
            label={settings.saveError}
            hint="保存未成功。重新读取后再操作，避免覆盖其他客户端的修改。"
            actionLabel="重新读取"
            onPress={() => { clearReloadError?.(); void settings.reload(); }}
          />
        </SettingsCard>
      )}

      {/* Empty Shell Honest Fallback */}
      {featureCatalog.length === 0 ? (
        <SettingsCard>
          <View style={{ padding: 14 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
              尚未集成子功能。
            </Text>
          </View>
        </SettingsCard>
      ) : (
        <>
          {/* Layer 2 & 3 Isolation: Dual Segmented Tabs */}
          <SectionTabs
            colors={colors}
            compact={layout.compact}
            activeTab={currentTab}
            onSelectTab={updateTab}
            featureBadge={runtime.status === "ready" ? `${runningTotal}/${featureCatalog.length}` : String(featureCatalog.length)}
            sidebarBadge={orderedSidebarItems.length > 0 ? `常驻 ${pinnedCount}` : "0"}
          />

          {currentTab === "shell" ? (
            <SidebarConfigPanel
              colors={colors}
              compact={layout.compact}
              orderedItems={orderedSidebarItems}
              config={sidebarConfig}
              disabled={toggleDisabled}
              onToggleHoverExpand={(value) => {
                if (settings.status !== "ready") return;
                saveShellDoc({
                  ...settings.values,
                  sidebar: { ...sidebarConfig, hoverExpand: value },
                });
              }}
              onMoveItem={moveSidebarItem}
              onTogglePin={(itemId, nextPinned) => {
                if (settings.status !== "ready") return;
                saveShellDoc({
                  ...settings.values,
                  sidebar: {
                    ...sidebarConfig,
                    pinned: { ...sidebarConfig.pinned, [itemId]: nextPinned },
                  },
                });
              }}
            />
          ) : (
            <View style={{ gap: 14 }}>
              {/* Unified Feature Toolbar */}
              <View style={{ gap: 10 }}>
                <View
                  style={{
                    flexDirection: layout.compact ? "column" : "row",
                    alignItems: layout.compact ? "stretch" : "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  {/* Left: Status Filter Segmented Bar + Active Tag Chip */}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    {setStatusFilter && (
                      <View
                        testID="zeonest-status-filters"
                        style={{
                          flexDirection: "row",
                          flexWrap: "wrap",
                          alignItems: "center",
                          backgroundColor: colors.surface2,
                          borderRadius: 8,
                          padding: 2,
                          gap: 2,
                        }}
                      >
                        {filterChips.map((chip) => {
                          const active = effectiveFilter === chip.id;
                          const activeTextColor = resolveStatusChipTextColor(chip.tone, colors);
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
                                gap: 4,
                                minHeight: layout.compact ? 32 : 27,
                                paddingHorizontal: 9,
                                borderRadius: 6,
                                backgroundColor: resolvePressBackground(
                                  active,
                                  pressed,
                                  colors.surface1,
                                  withAlpha(colors.surface1, 0.6, colors.surface1),
                                  "transparent",
                                ),
                              })}
                            >
                              <Text
                                style={{
                                  color: active ? activeTextColor : colors.foregroundMuted,
                                  fontSize: 12,
                                  fontWeight: active ? "600" : "500",
                                  lineHeight: 16,
                                }}
                              >
                                {`${chip.label} ${chip.count}`}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}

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
                          gap: 5,
                          minHeight: layout.compact ? 32 : 28,
                          paddingHorizontal: 9,
                          borderRadius: 999,
                          backgroundColor: colors.accent,
                          opacity: pressed ? 0.85 : 1,
                        })}
                      >
                        <Icon name="Tag" size={12} color={colors.accentForeground} />
                        <Text style={{ color: colors.accentForeground, fontSize: 12, fontWeight: "600", lineHeight: 16 }}>
                          {effectiveTag}
                        </Text>
                        <Icon name="X" size={12} color={colors.accentForeground} />
                      </Pressable>
                    )}
                  </View>

                  {/* Right: Search + Collapsible Tag Filter Button + View Mode Toggle */}
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        borderWidth: 1,
                        borderColor: searchFocused ? colors.accent : colors.border,
                        borderRadius: 8,
                        backgroundColor: colors.surface1,
                        paddingLeft: 10,
                        paddingRight: query ? 6 : 10,
                        width: layout.compact ? undefined : 230,
                        flex: layout.compact ? 1 : undefined,
                        minWidth: layout.compact ? 160 : undefined,
                      }}
                    >
                      <Icon name="Search" size={14} color={searchFocused ? colors.accent : colors.foregroundMuted} />
                      <TextInput
                        accessibilityLabel="搜索功能"
                        placeholder="搜索名称、ID、说明、标签..."
                        placeholderTextColor={colors.foregroundMuted}
                        value={query}
                        onChangeText={setQuery}
                        onFocus={() => setSearchFocused(true)}
                        onBlur={() => setSearchFocused(false)}
                        autoCorrect={false}
                        autoCapitalize="none"
                        returnKeyType="search"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          minHeight: layout.compact ? 36 : 32,
                          color: colors.foreground,
                          fontSize: 13,
                          ...({ outlineStyle: "none" } as object),
                        }}
                      />
                      {query.length > 0 && (
                        <Pressable
                          testID="zeonest-search-clear"
                          accessibilityRole="button"
                          accessibilityLabel="清除搜索"
                          hitSlop={6}
                          onPress={() => setQuery("")}
                          style={({ pressed }) => ({
                            width: 24,
                            height: 24,
                            borderRadius: 12,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: pressed ? colors.surface2 : "transparent",
                          })}
                        >
                          <Icon name="X" size={13} color={colors.foregroundMuted} />
                        </Pressable>
                      )}
                    </View>

                    {tagGroups.length > 0 && (
                      <Pressable
                        testID="zeonest-tag-filters-toggle"
                        accessibilityRole="button"
                        accessibilityLabel={tagDrawerOpen ? "收起标签筛选" : "展开标签筛选"}
                        accessibilityState={{ expanded: tagDrawerOpen }}
                        hitSlop={4}
                        onPress={() => setTagDrawerOpen((open) => !open)}
                        style={({ pressed }) => {
                          const highlighted = tagDrawerOpen || Boolean(effectiveTag);
                          return {
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            minHeight: layout.compact ? 36 : 34,
                            paddingHorizontal: 10,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: highlighted ? colors.accent : colors.border,
                            backgroundColor: resolvePressBackground(
                              highlighted,
                              pressed,
                              withAlpha(colors.accent, 0.11, colors.surface2),
                              colors.surface2,
                              colors.surface1,
                            ),
                          };
                        }}
                      >
                        <Icon
                          name="Tag"
                          size={13}
                          color={tagDrawerOpen || effectiveTag ? colors.accent : colors.foregroundMuted}
                        />
                        <Text
                          style={{
                            color: tagDrawerOpen || effectiveTag ? colors.accent : colors.foreground,
                            fontSize: 12,
                            fontWeight: tagDrawerOpen || effectiveTag ? "600" : "500",
                            lineHeight: 16,
                          }}
                        >
                          筛选标签
                        </Text>
                        <Icon
                          name={tagDrawerOpen ? "ChevronUp" : "ChevronDown"}
                          size={13}
                          color={tagDrawerOpen || effectiveTag ? colors.accent : colors.foregroundMuted}
                        />
                      </Pressable>
                    )}

                    <View
                      testID="zeonest-view-mode"
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        backgroundColor: colors.surface2,
                        borderRadius: 8,
                        padding: 2,
                        gap: 2,
                      }}
                    >
                      <Pressable
                        testID="zeonest-view-grouped"
                        accessibilityRole="button"
                        accessibilityLabel="按领域分组展示"
                        accessibilityState={{ selected: currentViewMode === "grouped" }}
                        hitSlop={4}
                        onPress={() => updateViewMode("grouped")}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          minHeight: layout.compact ? 32 : 28,
                          paddingHorizontal: 8,
                          borderRadius: 6,
                          backgroundColor: currentViewMode === "grouped" ? colors.surface1 : "transparent",
                        }}
                      >
                        <Icon
                          name="Layers"
                          size={13}
                          color={currentViewMode === "grouped" ? colors.foreground : colors.foregroundMuted}
                        />
                        <Text
                          style={{
                            color: currentViewMode === "grouped" ? colors.foreground : colors.foregroundMuted,
                            fontSize: 12,
                            fontWeight: currentViewMode === "grouped" ? "600" : "500",
                            lineHeight: 16,
                          }}
                        >
                          分组
                        </Text>
                      </Pressable>
                      <Pressable
                        testID="zeonest-view-flat"
                        accessibilityRole="button"
                        accessibilityLabel="平铺双列展示"
                        accessibilityState={{ selected: currentViewMode === "flat" }}
                        hitSlop={4}
                        onPress={() => updateViewMode("flat")}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          minHeight: layout.compact ? 32 : 28,
                          paddingHorizontal: 8,
                          borderRadius: 6,
                          backgroundColor: currentViewMode === "flat" ? colors.surface1 : "transparent",
                        }}
                      >
                        <Icon
                          name="LayoutGrid"
                          size={13}
                          color={currentViewMode === "flat" ? colors.foreground : colors.foregroundMuted}
                        />
                        <Text
                          style={{
                            color: currentViewMode === "flat" ? colors.foreground : colors.foregroundMuted,
                            fontSize: 12,
                            fontWeight: currentViewMode === "flat" ? "600" : "500",
                            lineHeight: 16,
                          }}
                        >
                          平铺
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                </View>

                {/* Collapsible Tag Drawer (Default Collapsed) */}
                {tagDrawerOpen && tagGroups.length > 0 && (
                  <TagFilterDrawer
                    colors={colors}
                    compact={layout.compact}
                    tagGroups={tagGroups}
                    effectiveTag={effectiveTag}
                    onToggleTag={toggleTag}
                  />
                )}
              </View>

              {/* Feature Cards: Empty, Domain-Grouped, or Flat */}
              {visible.length === 0 && (
                <SettingsCard>
                  <View style={{ padding: 14, gap: 10 }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
                      没有匹配的功能，试试调整关键词或筛选条件。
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
                          borderRadius: 7,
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
              )}
              {visible.length > 0 && currentViewMode === "flat" && (
                <View testID="zeonest-feature-grid" style={{ flexDirection: "row", flexWrap: "wrap", gap: CARD_GAP }}>
                  {visible.map(renderCard)}
                </View>
              )}
              {visible.length > 0 && currentViewMode === "grouped" && (
                <View testID="zeonest-feature-groups" style={{ gap: 18 }}>
                  {domainGroups.map((group) => {
                    const runningInGroup = runtime.status === "ready"
                      ? group.features.filter((feature) => runningIds.has(feature.id)).length
                      : null;
                    const countLabel = runningInGroup === null
                      ? `${group.features.length} 项`
                      : `${runningInGroup}/${group.features.length} 运行中`;
                    return (
                      <View key={group.key} testID={`zeonest-domain-group-${group.key}`} style={{ gap: 9 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 2 }}>
                          <View
                            style={{
                              width: 22,
                              height: 22,
                              borderRadius: 6,
                              backgroundColor: colors.surface2,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Icon name={group.icon} size={13} color={colors.foregroundMuted} />
                          </View>
                          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", lineHeight: 18 }}>
                            {group.label}
                          </Text>
                          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
                            {countLabel}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: CARD_GAP }}>
                          {group.features.map(renderCard)}
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          )}
        </>
      )}
    </View>
  );
}

function PluginStatusStrip({
  banner,
  colors,
  compact,
  reloading,
  reloadDisabled,
  toggleDisabled,
  showRetry,
  showRevert,
  onRetry,
  onRevert,
  onReload,
}: {
  banner: BannerState;
  colors: ThemeColors;
  compact: boolean;
  reloading: boolean;
  reloadDisabled: boolean;
  toggleDisabled: boolean;
  showRetry: boolean;
  showRevert: boolean;
  onRetry?: () => void;
  onRevert(): void;
  onReload(): void;
}) {
  const visuals = resolveBannerVisuals(banner.kind, colors);

  return (
    <View
      testID="zeonest-status-banner"
      style={{
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        justifyContent: "space-between",
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 10,
        minHeight: 58,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: visuals.borderColor,
        borderLeftWidth: 3,
        borderLeftColor: visuals.toneColor,
        backgroundColor: visuals.backgroundColor,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: compact ? undefined : 1, minWidth: 0 }}>
        <View
          testID="zeonest-status-icon"
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            backgroundColor: withAlpha(visuals.toneColor, 0.12, colors.surface2),
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          {banner.kind === "loading" ? (
            <ActivityIndicator size="small" color={reloading ? colors.accent : colors.foregroundMuted} />
          ) : (
            <Icon
              name={visuals.iconName}
              size={16}
              color={visuals.toneColor}
            />
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }} accessibilityLiveRegion="polite">
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600", lineHeight: 16 }}>
              插件状态
            </Text>
            <Text
              numberOfLines={banner.kind === "error" ? undefined : 1}
              style={{
                color: banner.kind === "error" ? colors.statusDanger : colors.foreground,
                fontSize: 14,
                fontWeight: "600",
                lineHeight: 20,
              }}
            >
              {banner.label}
            </Text>
          </View>
          <Text
            accessibilityRole={banner.kind === "error" ? "alert" : undefined}
            numberOfLines={banner.kind === "error" ? undefined : 1}
            style={{
              color: banner.kind === "error" ? colors.statusDanger : colors.foregroundMuted,
              fontSize: 12,
              lineHeight: 17,
            }}
          >
            {banner.hint}
          </Text>
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8, flexShrink: 0 }}>
        {showRetry && onRetry && (
          <Pressable
            testID="zeonest-retry-runtime-button"
            accessibilityRole="button"
            accessibilityLabel="重试读取运行状态"
            hitSlop={4}
            onPress={onRetry}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              minHeight: compact ? 38 : 32,
              paddingHorizontal: 10,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: pressed ? colors.surface2 : colors.surface1,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Icon name="RotateCw" size={13} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500", lineHeight: 17 }}>重试</Text>
          </Pressable>
        )}
        {showRevert && (
          <Pressable
            testID="zeonest-revert-pending-button"
            accessibilityRole="button"
            accessibilityLabel="撤销待生效的开关变更"
            accessibilityState={{ disabled: toggleDisabled }}
            disabled={toggleDisabled}
            hitSlop={4}
            onPress={onRevert}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              minHeight: compact ? 38 : 32,
              paddingHorizontal: 10,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: pressed ? colors.surface2 : colors.surface1,
              opacity: resolveButtonOpacity(toggleDisabled, pressed),
            })}
          >
            <Icon name="Undo2" size={13} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500", lineHeight: 17 }}>撤销</Text>
          </Pressable>
        )}
        <Pressable
          testID="zeonest-reload-button"
          accessibilityRole="button"
          accessibilityLabel={reloading ? "正在重新加载" : "重新加载"}
          accessibilityState={{ disabled: reloadDisabled, busy: reloading }}
          disabled={reloadDisabled}
          hitSlop={4}
          onPress={() => { if (!reloadDisabled) { onReload(); } }}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            minHeight: compact ? 38 : 32,
            paddingHorizontal: 11,
            borderRadius: 7,
            flexShrink: 0,
            borderWidth: 1,
            borderColor: banner.accentButton ? colors.accent : colors.border,
            backgroundColor: resolvePressBackground(
              banner.accentButton,
              pressed,
              colors.accent,
              colors.surface2,
              colors.surface1,
            ),
            opacity: resolveButtonOpacity(reloadDisabled, pressed),
          })}
        >
          <Icon
            name="RefreshCw"
            size={13}
            color={banner.accentButton ? colors.accentForeground : colors.foregroundMuted}
          />
          <Text
            style={{
              color: banner.accentButton ? colors.accentForeground : colors.foreground,
              fontSize: 12,
              fontWeight: banner.accentButton ? "600" : "500",
              lineHeight: 17,
            }}
          >
            重新加载
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function SectionTabs({
  colors,
  compact,
  activeTab,
  onSelectTab,
  featureBadge,
  sidebarBadge,
}: {
  colors: ThemeColors;
  compact: boolean;
  activeTab: FeatureManagerTab;
  onSelectTab(tab: FeatureManagerTab): void;
  featureBadge: string;
  sidebarBadge: string;
}) {
  const tabs: Array<{ id: FeatureManagerTab; label: string; icon: string; badge: string }> = [
    { id: "features", label: "功能配置", icon: "Blocks", badge: featureBadge },
    { id: "shell", label: compact ? "插件配置" : "插件配置 · 侧边栏", icon: "SlidersHorizontal", badge: sidebarBadge },
  ];

  return (
    <View
      testID="zeonest-section-tabs"
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: compact ? "stretch" : "flex-start",
        backgroundColor: colors.surface2,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 9,
        padding: 3,
        gap: 3,
      }}
    >
      {tabs.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <Pressable
            key={tab.id}
            testID={`zeonest-tab-${tab.id}`}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: active }}
            onPress={() => onSelectTab(tab.id)}
            style={({ pressed }) => ({
              flex: compact ? 1 : undefined,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              minHeight: compact ? 36 : 32,
              paddingHorizontal: compact ? 10 : 14,
              borderRadius: 6,
              backgroundColor: resolvePressBackground(
                active,
                pressed,
                colors.surface1,
                withAlpha(colors.surface1, 0.55, colors.surface1),
                "transparent",
              ),
            })}
          >
            <Icon
              name={tab.icon}
              size={14}
              color={active ? colors.foreground : colors.foregroundMuted}
            />
            <Text
              numberOfLines={1}
              style={{
                color: active ? colors.foreground : colors.foregroundMuted,
                fontSize: 13,
                fontWeight: active ? "600" : "500",
                lineHeight: 18,
              }}
            >
              {tab.label}
            </Text>
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: active
                  ? withAlpha(colors.accent, 0.12, colors.surface2)
                  : colors.surface0,
              }}
            >
              <Text
                style={{
                  color: active ? colors.accent : colors.foregroundMuted,
                  fontSize: 11,
                  fontWeight: active ? "600" : "500",
                  lineHeight: 15,
                }}
              >
                {tab.badge}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function TagFilterDrawer({
  colors,
  compact,
  tagGroups,
  effectiveTag,
  onToggleTag,
}: {
  colors: ThemeColors;
  compact: boolean;
  tagGroups: readonly CatalogTagGroup[];
  effectiveTag: string | null;
  onToggleTag(tag: string): void;
}) {
  return (
    <View
      testID="zeonest-tag-filters"
      style={{
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 10,
        backgroundColor: colors.surface1,
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 10,
      }}
    >
      {tagGroups.map((group) => (
        <View
          key={group.key}
          style={{
            flexDirection: compact ? "column" : "row",
            alignItems: compact ? "stretch" : "flex-start",
            gap: compact ? 6 : 10,
          }}
        >
          <Text
            style={{
              width: compact ? undefined : 42,
              paddingTop: compact ? 0 : 5,
              color: colors.foregroundMuted,
              fontSize: 11,
              fontWeight: "600",
              lineHeight: 16,
            }}
          >
            {group.label}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, flex: 1 }}>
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
                  onPress={() => onToggleTag(tag)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    minHeight: compact ? 34 : 28,
                    paddingHorizontal: 9,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: selected ? colors.accent : colors.border,
                    backgroundColor: resolvePressBackground(
                      selected,
                      pressed,
                      colors.accent,
                      colors.surface2,
                      colors.surface0,
                    ),
                  })}
                >
                  <Text
                    style={{
                      color: selected ? colors.accentForeground : colors.foreground,
                      fontSize: 12,
                      fontWeight: selected ? "600" : "500",
                      lineHeight: 16,
                    }}
                  >
                    {tag}
                  </Text>
                  <Text
                    style={{
                      color: selected ? colors.accentForeground : colors.foregroundMuted,
                      fontSize: 11,
                      lineHeight: 15,
                      opacity: selected ? 0.85 : 1,
                    }}
                  >
                    {String(count)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

function FeatureCard({
  feature,
  colors,
  compact,
  width,
  showDomainTag,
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
  colors: ThemeColors;
  compact: boolean;
  width: number | "100%";
  showDomainTag: boolean;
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
  const { domain, ecosystem, surface } = extractFeatureTagSlots(feature);
  const showEcoBadge = Boolean(ecosystem && ecosystem !== "通用");
  const iconName = resolveDomainIconName(domain);

  const isDisabledCard = !featureError && !pending && running === false;
  const { status, statusColor, cardBorderColor, iconTileBg, iconColor } = resolveCardVisuals({
    running,
    pending,
    featureError,
    colors,
  });

  return (
    <View
      testID={`zeonest-feature-${feature.id}`}
      style={{
        width,
        borderWidth: 1,
        borderColor: cardBorderColor,
        backgroundColor: isDisabledCard ? colors.surface0 : colors.surface1,
        borderRadius: 11,
        paddingHorizontal: 14,
        paddingTop: 13,
        paddingBottom: 9,
        gap: 10,
      }}
    >
      {/* Card Top: Icon Anchor + Name + Metadata + Paseo-Native Theme Switch */}
      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, flex: 1, minWidth: 0 }}>
          <View
            testID={`zeonest-feature-icon-${feature.id}`}
            style={{
              width: 34,
              height: 34,
              borderRadius: 9,
              backgroundColor: iconTileBg,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              marginTop: 1,
              opacity: isDisabledCard ? 0.78 : 1,
            }}
          >
            <Icon name={iconName} size={16} color={iconColor} />
          </View>

          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Text
                accessibilityRole="header"
                style={{
                  color: isDisabledCard ? colors.foregroundMuted : colors.foreground,
                  fontSize: 15,
                  fontWeight: "600",
                  lineHeight: 20,
                  flexShrink: 1,
                }}
              >
                {feature.name}
              </Text>
              {showEcoBadge && ecosystem && (
                <Pressable
                  testID={`zeonest-tag-${feature.id}-${ecosystem}`}
                  accessibilityRole="button"
                  accessibilityLabel={`按标签 ${ecosystem} 筛选`}
                  accessibilityState={{ selected: activeTag === ecosystem }}
                  hitSlop={4}
                  onPress={() => onTagPress(ecosystem)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 6,
                    paddingVertical: 1,
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: activeTag === ecosystem ? colors.accent : colors.border,
                    backgroundColor: activeTag === ecosystem ? colors.accent : colors.surface2,
                    opacity: pressed ? 0.85 : 1,
                  })}
                >
                  <Text
                    style={{
                      color: activeTag === ecosystem ? colors.accentForeground : colors.foregroundMuted,
                      fontSize: 10,
                      fontWeight: "600",
                      lineHeight: 14,
                    }}
                  >
                    {ecosystem}
                  </Text>
                </Pressable>
              )}
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
              {surface && (
                <>
                  <Pressable
                    testID={`zeonest-tag-${feature.id}-${surface}`}
                    accessibilityRole="button"
                    accessibilityLabel={`按标签 ${surface} 筛选`}
                    accessibilityState={{ selected: activeTag === surface }}
                    hitSlop={4}
                    onPress={() => onTagPress(surface)}
                  >
                    <Text
                      style={{
                        color: activeTag === surface ? colors.accent : colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: activeTag === surface ? "600" : "400",
                        lineHeight: 16,
                      }}
                    >
                      {surface}
                    </Text>
                  </Pressable>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>·</Text>
                </>
              )}
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                {[`v${feature.version}`, feature.author].filter(Boolean).join(" · ")}
              </Text>
              {showDomainTag && domain && (
                <>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>·</Text>
                  <Pressable
                    testID={`zeonest-tag-${feature.id}-${domain}`}
                    accessibilityRole="button"
                    accessibilityLabel={`按标签 ${domain} 筛选`}
                    accessibilityState={{ selected: activeTag === domain }}
                    hitSlop={4}
                    onPress={() => onTagPress(domain)}
                  >
                    <Text
                      style={{
                        color: activeTag === domain ? colors.accent : colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: activeTag === domain ? "600" : "400",
                        lineHeight: 16,
                      }}
                    >
                      {domain}
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        </View>

        <View style={{ paddingTop: 2 }}>
          <ThemeSwitch
            testID={`zeonest-feature-switch-${feature.id}`}
            accessibilityLabel={`启用 ${feature.name}`}
            value={enabled}
            disabled={disabled}
            colors={colors}
            onValueChange={setEnabled}
          />
        </View>
      </View>

      {/* Card Body: Description & Optional Error Callout */}
      <View style={{ flexGrow: 1, gap: 6 }}>
        <Text
          style={{
            color: colors.foregroundMuted,
            fontSize: 13,
            lineHeight: 19,
            opacity: isDisabledCard ? 0.85 : 1,
          }}
        >
          {feature.description}
        </Text>
        {featureError && (
          <View
            style={{
              paddingHorizontal: 9,
              paddingVertical: 6,
              borderRadius: 7,
              backgroundColor: withAlpha(colors.statusDanger, 0.09, colors.surface2),
            }}
          >
            <Text
              testID={`zeonest-feature-error-${feature.id}`}
              accessibilityRole="alert"
              numberOfLines={2}
              style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}
            >
              {`异常：${featureError}`}
            </Text>
          </View>
        )}
      </View>

      {/* Card Footer: Status Indicator Dot + Config Entry */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          minHeight: compact ? 40 : 34,
          paddingTop: 8,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor, flexShrink: 0 }} />
          <Text
            style={{
              color: statusColor,
              fontSize: 12,
              fontWeight: pending || featureError ? "600" : "500",
              lineHeight: 17,
              flexShrink: 1,
            }}
          >
            {status}
          </Text>
        </View>

        {openSettings ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${feature.name}：打开配置`}
            onPress={openSettings}
            style={({ pressed }) => ({
              minHeight: compact ? 38 : 30,
              borderRadius: 6,
              paddingHorizontal: 8,
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              backgroundColor: pressed ? colors.surface2 : "transparent",
            })}
          >
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>配置</Text>
            <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
          </Pressable>
        ) : (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, opacity: 0.65 }}>
            无独立配置
          </Text>
        )}
      </View>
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
