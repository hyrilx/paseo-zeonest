import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ActionKind, AndroidDeviceSnapshot, AndroidSelection, RememberedArtifact, Run, Target } from "../shared/contracts";
import { Badge, Button, Caption, Chip, Heading, Notice, formatElapsed, formatRelativeTime, styles } from "./panel-ui.tsx";
import type { Colors } from "./panel-ui.tsx";
import { ArtifactCard } from "./artifacts-pane.tsx";

export function AndroidDeck({
  colors,
  target,
  selection,
  onChangeSelection,
  devices,
  devicesLoading,
  onRefreshDevices,
  onLaunchEmulator,
  onStopApp,
  activeRun,
  elapsedMs,
  busy,
  blocked,
  onRunAction,
  onStopRun,
  rememberedArtifacts,
  onInstallArtifact,
  onRevealArtifact,
  onPinArtifact,
  onDeleteArtifact,
  onOpenRun,
  tight,
}: {
  colors: Colors;
  target: Target;
  selection: AndroidSelection;
  onChangeSelection(next: AndroidSelection): void;
  devices?: AndroidDeviceSnapshot;
  devicesLoading: boolean;
  onRefreshDevices(): void;
  onLaunchEmulator(avd: string): void;
  onStopApp(deviceSerial: string, applicationId: string): void;
  activeRun?: Run;
  elapsedMs: number;
  busy: boolean;
  blocked: string;
  onRunAction(action: ActionKind): void;
  onStopRun(runId: string): void;
  rememberedArtifacts: RememberedArtifact[];
  onInstallArtifact(item: RememberedArtifact, launch: boolean): void;
  onRevealArtifact(item: RememberedArtifact): void;
  onPinArtifact(item: RememberedArtifact): void;
  onDeleteArtifact(item: RememberedArtifact): void;
  onOpenRun(runId: string): void;
  tight: boolean;
}) {
  const android = target.android!;
  const [showLibraries, setShowLibraries] = useState(false);

  const appModules = useMemo(() => android.modules.filter((m) => m.kind === "application" || m.kind === "dynamic-feature"), [android.modules]);
  const libModules = useMemo(() => android.modules.filter((m) => m.kind === "library"), [android.modules]);
  const visibleModules = showLibraries || appModules.length === 0 ? android.modules : appModules;
  const activeModule = android.modules.find((m) => m.path === selection.module) ?? android.modules[0]!;

  const onlineDevices = useMemo(() => (devices?.devices ?? []).filter((d) => d.state === "device"), [devices]);
  const selectedDevice = onlineDevices.find((d) => d.serial === selection.deviceSerial) ?? onlineDevices[0];
  const runningAvds = useMemo(() => new Set(onlineDevices.map((d) => d.avdName).filter(Boolean)), [onlineDevices]);
  const offlineAvds = useMemo(() => (devices?.avds ?? []).filter((avd) => !runningAvds.has(avd)), [devices, runningAvds]);

  const matchingArtifacts = useMemo(
    () => rememberedArtifacts.filter((a) => a.adapter === "android" && a.project === target.project && a.module === activeModule.path && a.variant === selection.variant).slice(0, 3),
    [rememberedArtifacts, target.project, activeModule.path, selection.variant],
  );
  const isLibrary = activeModule.kind === "library";
  const isDynamicFeature = activeModule.kind === "dynamic-feature";
  const resolvedAppId = matchingArtifacts.find((a) => a.applicationId)?.applicationId ?? activeModule.applicationId;

  const isRunning = !!activeRun;
  const canBuild = !busy && !blocked && !isRunning;
  const canRunOnDevice = canBuild && activeModule.kind === "application" && !!selectedDevice;

  return (
    <View style={local.container}>
      {/* Header + Sync Status */}
      <View style={local.header}>
        <View style={[styles.inline, { flex: 1 }]}>
          <Icon name="Smartphone" size={16} color={colors.accent} />
          <View style={styles.fieldBody}>
            <Text accessibilityRole="header" style={[styles.wrapText, local.title, { color: colors.foreground }]}>
              Android Gradle · {target.project === "." ? "根目录" : target.project}
            </Text>
            <Caption colors={colors}>
              {[
                activeModule.applicationId ? activeModule.applicationId : undefined,
                android.compileSdk ? `compileSdk ${android.compileSdk}` : undefined,
                android.agpVersion ? `AGP ${android.agpVersion}` : undefined,
                android.syncedAt
                  ? android.stale
                    ? `上次 Sync ${formatRelativeTime(android.syncedAt)}（构建文件已变更）`
                    : `已持久 Sync · ${formatRelativeTime(android.syncedAt)}`
                  : "已静态解析模块与变体（Sync 可验证全部 Gradle 任务）",
              ].filter(Boolean).join(" · ")}
            </Caption>
          </View>
        </View>
        {android.stale ? <Badge colors={colors} tone="warning">建议 Sync</Badge>
          : android.syncedAt ? <Badge colors={colors} tone="success">已同步</Badge>
            : <Badge colors={colors}>就绪</Badge>}
      </View>

      {/* Primary Lifecycle Action Bar (Build / Run / Sync / Clean / Stop) */}
      <View style={[local.actionBar, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        {isRunning ? (
          <Button
            colors={colors}
            danger
            icon="Square"
            label={`停止 (${formatElapsed(elapsedMs)})`}
            disabled={busy || activeRun.status === "stopping"}
            onPress={() => onStopRun(activeRun.id)}
          />
        ) : (
          <Button
            colors={colors}
            primary
            icon="Hammer"
            label={isLibrary ? "Build AAR" : isDynamicFeature ? "Build APK" : `Build ${selection.format.toUpperCase()}`}
            disabled={!canBuild}
            onPress={() => onRunAction("build")}
          />
        )}
        <Button
          colors={colors}
          icon="Play"
          label={selectedDevice ? "Run" : "Run (无设备)"}
          disabled={!canRunOnDevice}
          onPress={() => onRunAction("run")}
        />
        <Button
          colors={colors}
          icon="RefreshCw"
          label="Sync"
          disabled={!canBuild}
          onPress={() => onRunAction("sync")}
        />
        <Button
          colors={colors}
          icon="Trash2"
          label="Clean"
          disabled={!canBuild}
          onPress={() => onRunAction("clean")}
        />
        {selectedDevice && resolvedAppId && !isLibrary ? (
          <Button
            colors={colors}
            icon="OctagonX"
            label="停止应用"
            disabled={busy}
            onPress={() => onStopApp(selectedDevice.serial, resolvedAppId)}
          />
        ) : null}
      </View>

      {/* Structured Selectors: Module + Variant + Format */}
      <View style={[local.grid, tight && local.gridStacked]}>
        {/* Module Selector */}
        <View style={[styles.tile, local.card, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={local.cardHead}>
            <Heading colors={colors}>Module</Heading>
            {libModules.length > 0 && appModules.length > 0 ? (
              <Pressable accessibilityRole="button" onPress={() => setShowLibraries((v) => !v)}>
                <Caption colors={colors} tone="accent">{showLibraries ? "仅看 App 模块" : `展开 Library (${libModules.length})`}</Caption>
              </Pressable>
            ) : null}
          </View>
          <View style={styles.actions}>
            {visibleModules.map((mod) => (
              <Chip
                key={mod.path}
                colors={colors}
                mono
                label={mod.path}
                badge={mod.kind === "application" ? "App" : mod.kind === "dynamic-feature" ? "Feat" : "Lib"}
                active={mod.path === activeModule.path}
                disabled={busy}
                onPress={() => onChangeSelection({
                  ...selection,
                  module: mod.path,
                  variant: mod.variants.includes(selection.variant) ? selection.variant : mod.defaultVariant,
                })}
              />
            ))}
          </View>
        </View>

        {/* Variant + Output Format Selector */}
        <View style={[styles.tile, local.card, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={local.cardHead}>
            <Heading colors={colors}>Variant</Heading>
            {isLibrary ? (
              <Badge colors={colors}>AAR</Badge>
            ) : isDynamicFeature ? (
              <Badge colors={colors}>APK</Badge>
            ) : (
              <View style={styles.inline}>
                <Chip colors={colors} label="APK" active={selection.format === "apk"} disabled={busy} onPress={() => onChangeSelection({ ...selection, format: "apk" })} />
                <Chip colors={colors} label="AAB" active={selection.format === "aab"} disabled={busy} onPress={() => onChangeSelection({ ...selection, format: "aab" })} />
              </View>
            )}
          </View>
          <View style={styles.actions}>
            {activeModule.variants.map((variant) => (
              <Chip
                key={variant}
                colors={colors}
                mono
                label={variant}
                active={variant === selection.variant}
                disabled={busy}
                onPress={() => onChangeSelection({ ...selection, variant })}
              />
            ))}
          </View>
        </View>
      </View>

      {/* Target Device & Emulator Bar */}
      <View style={[styles.tile, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={local.cardHead}>
          <View style={styles.inline}>
            <Icon name="Smartphone" size={14} color={onlineDevices.length ? colors.statusSuccess : colors.foregroundMuted} />
            <Heading colors={colors}>运行设备</Heading>
            <Badge colors={colors} tone={onlineDevices.length ? "success" : undefined}>
              {onlineDevices.length ? `${onlineDevices.length} 台在线` : "未连接"}
            </Badge>
          </View>
          <Button colors={colors} small icon="RefreshCw" label={devicesLoading ? "刷新中…" : "刷新设备"} disabled={devicesLoading} onPress={onRefreshDevices} />
        </View>

        {devices?.issues.map((issue, idx) => (
          <Notice key={idx} colors={colors} tone="warning" title="设备探测提示">{issue}</Notice>
        ))}

        <View style={styles.actions}>
          {onlineDevices.map((dev) => {
            const label = dev.avdName || dev.model || dev.serial;
            return (
              <Chip
                key={dev.serial}
                colors={colors}
                icon={dev.isEmulator ? "MonitorSmartphone" : "Smartphone"}
                label={label}
                badge={dev.serial}
                active={selectedDevice?.serial === dev.serial}
                onPress={() => onChangeSelection({ ...selection, deviceSerial: dev.serial })}
              />
            );
          })}
          {(devices?.devices ?? []).filter((d) => d.state !== "device").map((dev) => (
            <Badge key={dev.serial} colors={colors} tone="warning">{dev.serial} ({dev.state})</Badge>
          ))}
          {offlineAvds.map((avd) => (
            <Button
              key={avd}
              colors={colors}
              small
              icon="Play"
              label={`启动模拟器 ${avd}`}
              disabled={busy}
              onPress={() => onLaunchEmulator(avd)}
            />
          ))}
        </View>
        {!onlineDevices.length && !offlineAvds.length && !devicesLoading ? (
          <Caption colors={colors}>连接 USB 调试设备或启动 Android 模拟器后，可直接一键 Run 或从产物库安装历史 APK。</Caption>
        ) : null}
      </View>

      {/* Recent Remembered Builds for This Module + Variant */}
      {matchingArtifacts.length > 0 ? (
        <View style={[styles.tile, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={local.cardHead}>
            <View style={styles.inline}>
              <Icon name="PackageCheck" size={14} color={colors.accent} />
              <Heading colors={colors}>已记忆产物（{activeModule.path} · {selection.variant}）</Heading>
            </View>
            <Caption colors={colors}>可直接复用安装，无需重新编译</Caption>
          </View>
          <View style={local.artifactsList}>
            {matchingArtifacts.map((item) => (
              <ArtifactCard
                key={item.id}
                colors={colors}
                item={item}
                busy={busy}
                compact
                onlineDevice={selectedDevice}
                onInstall={onInstallArtifact}
                onReveal={onRevealArtifact}
                onPin={onPinArtifact}
                onDelete={onDeleteArtifact}
                onOpenRun={onOpenRun}
              />
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const local = StyleSheet.create({
  container: { gap: 10 },
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "700" },
  actionBar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, padding: 8, borderRadius: 6, borderWidth: 1 },
  grid: { flexDirection: "row", gap: 8, minWidth: 0 },
  gridStacked: { flexDirection: "column" },
  card: { flex: 1, minWidth: 0 },
  cardHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 },
  artifactsList: { gap: 6 },
});
