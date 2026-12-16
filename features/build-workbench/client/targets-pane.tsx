import { memo, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import * as rpc from "../shared/contracts";
import type { Saved, Target } from "../shared/contracts";
import { Badge, Button, Caption, Chip, Choice, Field, Notice, Region, formatRelativeTime, styles } from "./panel-ui.tsx";
import type { Colors } from "./panel-ui.tsx";

const INITIAL_VISIBLE_TARGETS = 100;

export const ADAPTER_LABELS: Record<rpc.Adapter, string> = {
  android: "Android",
  npm: "npm",
  pnpm: "pnpm",
  cargo: "Cargo",
  cmake: "CMake",
  tauri: "Tauri",
  gradle: "Gradle",
  xcode: "Xcode",
};

export const projectLabel = (target: rpc.TargetKey) =>
  `${ADAPTER_LABELS[target.adapter]} · ${target.project === "." ? "根目录" : target.project}`;

const TargetRow = memo(function TargetRow({
  colors,
  target,
  active,
  disabled,
  isNew,
  onSelect,
}: {
  colors: Colors;
  target: Target;
  active: boolean;
  disabled: boolean;
  isNew: boolean;
  onSelect(target: Target): void;
}) {
  const isAndroidTarget = target.adapter === "android" && target.android;
  const appCount = isAndroidTarget
    ? target.android!.modules.filter((m) => m.kind === "application").length
    : 0;
  return (
    <Choice colors={colors} label={target.name} active={active} disabled={disabled} onPress={() => onSelect(target)}>
      <Icon name={isAndroidTarget ? "Smartphone" : target.operation ? "RefreshCw" : "Box"} size={14} color={colors.accent} />
      <View style={local.rowBody}>
        <Text style={[styles.wrapText, styles.mono, local.rowTitle, { color: colors.foreground }]}>
          {isAndroidTarget ? `${target.android!.defaultModule ?? "Android"} · ${target.android!.modules.length} 模块` : target.name}
        </Text>
        <Caption colors={colors}>
          {isAndroidTarget
            ? `${appCount} 个 App 模块${target.android!.syncedAt ? " · 已同步" : ""}`
            : target.gradleSync?.syncedAt
              ? `${target.source} · ${target.gradleSync.stale ? "建议重新 Sync" : `已同步 ${formatRelativeTime(target.gradleSync.syncedAt)}`}`
              : target.source}
        </Caption>
      </View>
      {isNew ? (
        <Badge colors={colors} tone="success" top>新</Badge>
      ) : isAndroidTarget && target.android!.stale ? (
        <Badge colors={colors} tone="warning" top>变更</Badge>
      ) : target.gradleSync?.stale ? (
        <Badge colors={colors} tone="warning" top>变更</Badge>
      ) : null}
    </Choice>
  );
});

export const TargetsPane = memo(function TargetsPane({
  colors,
  targets,
  hasResult,
  notices,
  busyDiscovery,
  discoveryFailure,
  newIds,
  onlyNew,
  resetFilterToken,
  selection,
  busy,
  initialSearch = "",
  initialAdapterFilter = "all",
  onFilterChange,
  onShowAll,
  onSelectTarget,
}: {
  colors: Colors;
  targets: Target[];
  hasResult: boolean;
  notices: string[];
  busyDiscovery: boolean;
  discoveryFailure: string;
  newIds: ReadonlySet<string>;
  onlyNew: boolean;
  resetFilterToken: number;
  selection: string;
  busy: boolean;
  initialSearch?: string;
  initialAdapterFilter?: rpc.Adapter | "all";
  onFilterChange?(search: string, adapterFilter: rpc.Adapter | "all"): void;
  onShowAll(): void;
  onSelectTarget(target: Target): void;
}) {
  const [search, setSearch] = useState(initialSearch);
  const [adapterFilter, setAdapterFilter] = useState<rpc.Adapter | "all">(initialAdapterFilter);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_TARGETS);

  useEffect(() => {
    onFilterChange?.(search, adapterFilter);
  }, [search, adapterFilter, onFilterChange]);

  useEffect(() => {
    if (resetFilterToken === 0) return;
    setSearch("");
    setAdapterFilter("all");
    setVisibleLimit(INITIAL_VISIBLE_TARGETS);
  }, [resetFilterToken]);

  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE_TARGETS);
  }, [search, adapterFilter, onlyNew]);

  const adapters = useMemo(() => {
    const stacks = new Set<rpc.Adapter>();
    for (const target of targets) stacks.add(target.adapter);
    return [...stacks];
  }, [targets]);

  useEffect(() => {
    if (adapterFilter !== "all" && !adapters.includes(adapterFilter)) {
      setAdapterFilter("all");
    }
  }, [adapterFilter, adapters]);

  const viewingNew = useMemo(
    () => onlyNew && targets.some((target) => newIds.has(rpc.targetId(target))),
    [onlyNew, targets, newIds],
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matched: Array<{ group: string; target: Target }> = [];
    for (const target of targets) {
      if (adapterFilter !== "all" && target.adapter !== adapterFilter) continue;
      if (viewingNew && !newIds.has(rpc.targetId(target))) continue;
      const group = projectLabel(target);
      if (query && !`${group} ${target.name} ${target.source}`.toLowerCase().includes(query)) continue;
      matched.push({ group, target });
    }
    return matched;
  }, [targets, adapterFilter, viewingNew, newIds, search]);

  const { groups, hiddenCount } = useMemo(() => {
    const map = new Map<string, Target[]>();
    const sliced = filtered.slice(0, visibleLimit);
    for (const item of sliced) {
      const rows = map.get(item.group) ?? [];
      rows.push(item.target);
      map.set(item.group, rows);
    }
    return {
      groups: [...map.entries()],
      hiddenCount: Math.max(0, filtered.length - sliced.length),
    };
  }, [filtered, visibleLimit]);

  return (
    <>
      <View style={local.search}>
        <Field
          colors={colors}
          label="搜索任务或路径"
          hideLabel
          icon="Search"
          clearable
          value={search}
          set={setSearch}
          placeholder="搜索目标、模块或路径"
        />
        {adapters.length > 1 ? (
          <View style={styles.actions}>
            <Chip colors={colors} label="全部" active={adapterFilter === "all"} onPress={() => setAdapterFilter("all")} />
            {adapters.map((ad) => (
              <Chip key={ad} colors={colors} label={ADAPTER_LABELS[ad]} active={adapterFilter === ad} onPress={() => setAdapterFilter(ad)} />
            ))}
          </View>
        ) : null}
      </View>
      <Region key={viewingNew ? "new" : "all"} label="目标列表" content={local.navContent}>
        {busyDiscovery && !hasResult ? <Loading /> : null}
        {discoveryFailure ? (
          <Notice colors={colors} tone="warning" title="目标刷新失败">
            {hasResult ? "保留上次结果。\n" : ""}
            {discoveryFailure}
          </Notice>
        ) : null}
        {viewingNew ? (
          <View style={styles.actions}>
            <Button colors={colors} small label="显示全部目标" onPress={onShowAll} />
          </View>
        ) : null}
        {groups.length === 0 && hasResult ? <Caption colors={colors}>没有匹配的目标。</Caption> : null}
        {groups.map(([group, rows]) => (
          <View key={group} style={local.group}>
            <Text style={[styles.wrapText, local.groupLabel, { color: colors.foregroundMuted }]}>{group}</Text>
            {rows.map((target) => {
              const id = rpc.targetId(target);
              return (
                <TargetRow
                  key={id}
                  colors={colors}
                  target={target}
                  active={id === selection}
                  disabled={busy}
                  isNew={newIds.has(id)}
                  onSelect={onSelectTarget}
                />
              );
            })}
          </View>
        ))}
        {hiddenCount > 0 ? (
          <View style={[styles.actions, local.moreRow]}>
            <Button
              colors={colors}
              small
              label={`显示更多（还有 ${hiddenCount} 个目标）`}
              onPress={() => setVisibleLimit((limit) => limit + INITIAL_VISIBLE_TARGETS)}
            />
          </View>
        ) : null}
        {notices.map((msg, i) => <Caption key={i} colors={colors} tone="warning">{msg}</Caption>)}
      </Region>
    </>
  );
});

export const SavedConfigsPane = memo(function SavedConfigsPane({
  colors,
  saved,
  activeName,
  busy,
  onOpenSaved,
}: {
  colors: Colors;
  saved: Saved[];
  activeName: string;
  busy: boolean;
  onOpenSaved(target: Saved["target"], saved: Saved): void;
}) {
  return (
    <Region label="已保存配置列表" content={local.navContent}>
      {saved.length ? saved.map((item) => (
        <Choice key={item.name} colors={colors} active={activeName === item.name} disabled={busy} onPress={() => onOpenSaved(item.target, item)}>
          <Icon name="Save" size={14} color={colors.accent} />
          <View style={local.rowBody}>
            <Text style={[styles.wrapText, styles.label, local.rowTitle, { color: colors.foreground }]}>{item.name}</Text>
            <Caption colors={colors}>
              {projectLabel(item.target)} · {item.android ? `${item.android.module} (${item.android.variant})` : item.target.name}
            </Caption>
          </View>
        </Choice>
      )) : <Caption colors={colors}>没有保存的配置。在工作台配置中填入名称即可保存常用预设。</Caption>}
    </Region>
  );
});

const local = StyleSheet.create({
  search: { padding: 8, gap: 6 },
  navContent: { paddingHorizontal: 6, paddingTop: 2, paddingBottom: 10 },
  group: { gap: 2, marginBottom: 4 },
  groupLabel: { fontSize: 11, fontWeight: "700", paddingHorizontal: 6, paddingTop: 3, paddingBottom: 2 },
  rowBody: { flex: 1, minWidth: 0, gap: 1 },
  rowTitle: { fontWeight: "700", lineHeight: 17 },
  moreRow: { paddingVertical: 4, paddingHorizontal: 4 },
});
