import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  connectWirelessRpc,
  DEFAULT_WORKBENCH_STATE,
  disconnectWirelessRpc,
  getStateRpc,
  launchEmulatorRpc,
  listDevicesRpc,
  updateStateRpc,
  type AndroidDevice,
  type DeviceListResult,
  type LogcatPreset,
  type LogcatStyle,
  type WorkbenchState,
} from "../shared/contracts";
import { ExplorerView } from "./explorer-view";
import { LogcatView } from "./logcat-view";
import { MirrorView } from "./mirror-view";
import {
  ActionButton,
  Chip,
  EmptyCard,
  errorMessage,
  MONO_FONT,
  NoticeBanner,
  StatusBadge,
  type Tone,
} from "./ui";

type WorkbenchTab = "logcat" | "explorer" | "mirror";

function deviceStateTone(state: AndroidDevice["state"]): Tone {
  if (state === "device") return "success";
  if (state === "unauthorized" || state === "bootloader") return "warning";
  return "danger";
}

function deviceStateLabel(state: AndroidDevice["state"]): string {
  if (state === "device") return "在线";
  if (state === "offline") return "离线";
  if (state === "unauthorized") return "待授权";
  if (state === "bootloader") return "Bootloader";
  if (state === "recovery") return "Recovery";
  return state;
}

function deviceDisplayTitle(d: AndroidDevice): string {
  const base = d.avdName || d.model || d.deviceName || d.serial;
  if (d.androidVersion) return `${base} (Android ${d.androidVersion})`;
  return base;
}

export interface AndroidWorkbenchScreenProps extends PluginScreenProps {
  onOpenSettings?(): void;
}

export function AndroidWorkbenchScreen(props: AndroidWorkbenchScreenProps) {
  return <AndroidWorkbenchContent key={props.host.id} {...props} />;
}

function AndroidWorkbenchContent({ theme, layout, onOpenSettings }: AndroidWorkbenchScreenProps) {
  const { colors } = theme;
  const toast = useToast();

  const fetchDevices = useRpc(listDevicesRpc);
  const fetchState = useRpc(getStateRpc);
  const saveState = useRpc(updateStateRpc);
  const connectWireless = useRpc(connectWirelessRpc);
  const disconnectWireless = useRpc(disconnectWirelessRpc);
  const launchEmulator = useRpc(launchEmulatorRpc);

  const [deviceData, setDeviceData] = useState<DeviceListResult | null>(null);
  const [wbState, setWbState] = useState<WorkbenchState>(DEFAULT_WORKBENCH_STATE);
  const [selectedSerial, setSelectedSerial] = useState<string>("");
  const [activeTab, setActiveTab] = useState<WorkbenchTab>("logcat");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [width, setWidth] = useState(0);

  // Modals
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [wirelessModalOpen, setWirelessModalOpen] = useState(false);
  const [wirelessAddr, setWirelessAddr] = useState("");
  const [connectingWireless, setConnectingWireless] = useState(false);

  const loadSeq = useRef(0);

  const compact = layout.compact || (width > 0 && width <= 860);
  const canDockMirror = !compact && (width === 0 || width > 1060);
  const showDockedMirror = canDockMirror && wbState.mirrorDocked && activeTab !== "mirror";

  const refreshAll = useCallback(
    async (initial = false) => {
      const seq = ++loadSeq.current;
      if (initial) setLoading(true);
      else setRefreshing(true);
      setLoadError("");
      try {
        const [devRes, stateRes] = await Promise.all([
          fetchDevices({}),
          initial ? fetchState({}).catch(() => DEFAULT_WORKBENCH_STATE) : Promise.resolve(null),
        ]);
        if (seq !== loadSeq.current) return;
        setDeviceData(devRes);
        const effectiveState = stateRes ?? wbState;
        if (stateRes) setWbState(stateRes);

        setSelectedSerial((prev) => {
          const online = devRes.devices.filter((d) => d.state === "device");
          if (prev && devRes.devices.some((d) => d.serial === prev)) return prev;
          const remembered = effectiveState.lastDeviceSerial;
          if (remembered && devRes.devices.some((d) => d.serial === remembered)) return remembered;
          return online[0]?.serial ?? devRes.devices[0]?.serial ?? "";
        });
      } catch (err) {
        if (seq === loadSeq.current) {
          setLoadError(errorMessage(err));
        }
      } finally {
        if (seq === loadSeq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [fetchDevices, fetchState, wbState],
  );

  useEffect(() => {
    void refreshAll(true);
  }, []);

  const persistStatePatch = useCallback(
    (patch: {
      lastDeviceSerial?: string | null;
      logcatStyle?: LogcatStyle;
      logcatPresets?: LogcatPreset[];
      explorerShowHidden?: boolean;
      explorerBookmarks?: string[];
      mirrorDocked?: boolean;
    }) => {
      setWbState((prev) => ({
        ...prev,
        lastDeviceSerial:
          patch.lastDeviceSerial === null
            ? undefined
            : patch.lastDeviceSerial ?? prev.lastDeviceSerial,
        logcatStyle: patch.logcatStyle ?? prev.logcatStyle,
        logcatPresets: patch.logcatPresets ?? prev.logcatPresets,
        explorerShowHidden: patch.explorerShowHidden ?? prev.explorerShowHidden,
        explorerBookmarks: patch.explorerBookmarks ?? prev.explorerBookmarks,
        mirrorDocked: patch.mirrorDocked ?? prev.mirrorDocked,
      }));
      void saveState(patch)
        .then((next) => setWbState(next))
        .catch(() => {});
    },
    [saveState],
  );

  const handleSelectDevice = useCallback(
    (serial: string) => {
      setSelectedSerial(serial);
      setDeviceModalOpen(false);
      persistStatePatch({ lastDeviceSerial: serial });
    },
    [persistStatePatch],
  );

  const handleConnectWireless = useCallback(async () => {
    const addr = wirelessAddr.trim();
    if (!addr) return;
    setConnectingWireless(true);
    try {
      const res = await connectWireless({ address: addr });
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        setWirelessModalOpen(false);
        setWirelessAddr("");
        await refreshAll(false);
      } else {
        toast.error(res.message);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setConnectingWireless(false);
    }
  }, [wirelessAddr, connectWireless, toast, refreshAll]);

  const handleDisconnectWireless = useCallback(
    async (serial: string) => {
      try {
        const res = await disconnectWireless({ address: serial });
        toast.show(res.message, { variant: res.ok ? "success" : "warning" });
        await refreshAll(false);
      } catch (err) {
        toast.error(errorMessage(err));
      }
    },
    [disconnectWireless, toast, refreshAll],
  );

  const handleLaunchAvd = useCallback(
    async (avdName: string) => {
      try {
        const res = await launchEmulator({ avdName });
        toast.show(`${res.message}，待设备就绪后点击刷新即可连接`, { variant: "success" });
        setDeviceModalOpen(false);
      } catch (err) {
        toast.error(errorMessage(err));
      }
    },
    [launchEmulator, toast],
  );

  const handleLayout = useCallback((ev: LayoutChangeEvent) => {
    const nextW = Math.round(ev.nativeEvent.layout.width);
    if (nextW > 0) setWidth(nextW);
  }, []);

  const devices = deviceData?.devices ?? [];
  const avds = deviceData?.avds ?? [];
  const tools = deviceData?.tools ?? { issues: [] };
  const activeDevice = useMemo(
    () => devices.find((d) => d.serial === selectedSerial) ?? null,
    [devices, selectedSerial],
  );
  const isDeviceOnline = activeDevice?.state === "device";
  let deviceDotColor = colors.foregroundMuted;
  if (activeDevice) {
    deviceDotColor = isDeviceOnline ? colors.statusSuccess : colors.statusWarning;
  }
  let refreshBtnLabel: string | undefined;
  if (!compact) {
    refreshBtnLabel = refreshing ? "刷新中…" : "刷新设备";
  }

  if (loading && !deviceData) {
    return (
      <View style={[styles.root, { backgroundColor: colors.surface0 }]} onLayout={handleLayout}>
        <Loading />
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.surface0 }]} onLayout={handleLayout}>
      {/* Global Android Studio Top Bar */}
      <View style={[styles.headerBar, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          {compact ? null : (
            <View style={[styles.brandPill, { backgroundColor: `${colors.accent}1a`, borderColor: `${colors.accent}44` }]}>
              <Icon name="Smartphone" size={14} color={colors.accent} />
              <Text style={[styles.brandTitle, { color: colors.foreground }]}>Android Development</Text>
            </View>
          )}

          {/* Device selector trigger */}
          <Pressable
            onPress={() => setDeviceModalOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="选择 Android 设备"
            style={[
              styles.deviceSelector,
              { backgroundColor: colors.surface0, borderColor: colors.border },
            ]}
          >
            <View style={[styles.deviceDot, { backgroundColor: deviceDotColor }]} />
            <Text numberOfLines={1} style={[styles.deviceSelectorText, { color: colors.foreground }]}>
              {activeDevice ? deviceDisplayTitle(activeDevice) : `未连接设备（${devices.length}）`}
            </Text>
            <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
          </Pressable>

          {activeDevice && !compact ? (
            <View style={styles.deviceMetaGroup}>
              {activeDevice.apiLevel ? (
                <StatusBadge colors={colors} dot={false} label={`API ${activeDevice.apiLevel}`} />
              ) : null}
              {activeDevice.resolution ? (
                <StatusBadge colors={colors} dot={false} label={activeDevice.resolution} />
              ) : null}
              {activeDevice.batteryLevel === undefined ? null : (
                <StatusBadge colors={colors} dot={false} label={`${activeDevice.batteryLevel}%`} />
              )}
            </View>
          ) : null}
        </View>

        <View style={styles.headerRight}>
          <ActionButton
            colors={colors}
            small
            icon="RefreshCw"
            label={refreshBtnLabel}
            disabled={refreshing}
            onPress={() => void refreshAll(false)}
          />
          <ActionButton
            colors={colors}
            small
            icon="Wifi"
            label={compact ? undefined : "无线 ADB"}
            title="连接无线调试设备 (adb connect)"
            disabled={!tools.adb}
            onPress={() => setWirelessModalOpen(true)}
          />
          {canDockMirror && isDeviceOnline && activeTab !== "mirror" ? (
            <ActionButton
              colors={colors}
              small
              icon="PanelRight"
              label={wbState.mirrorDocked ? "收起投屏" : "侧边投屏"}
              active={wbState.mirrorDocked}
              title="在右侧并排停靠 Running Devices 实时投屏"
              onPress={() => persistStatePatch({ mirrorDocked: !wbState.mirrorDocked })}
            />
          ) : null}
          {onOpenSettings ? (
            <ActionButton
              colors={colors}
              small
              icon="Settings"
              title="配置 ADB / scrcpy 路径与投屏默认参数"
              onPress={onOpenSettings}
            />
          ) : null}
        </View>
      </View>

      {/* Primary Feature Tabs (Logcat / Device Explorer / Device Mirror) */}
      <View style={[styles.tabBar, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={styles.tabGroup}>
          {(
            [
              { id: "logcat", label: "Logcat", icon: "ScrollText" },
              { id: "explorer", label: "文件浏览器", icon: "FolderTree" },
              { id: "mirror", label: "设备投屏", icon: "MonitorSmartphone" },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => setActiveTab(tab.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[
                  styles.tabButton,
                  {
                    borderBottomColor: active ? colors.accent : "transparent",
                    backgroundColor: active ? `${colors.accent}12` : "transparent",
                  },
                ]}
              >
                <Icon name={tab.icon} size={14} color={active ? colors.accent : colors.foregroundMuted} />
                <Text
                  style={[
                    styles.tabLabel,
                    { color: active ? colors.accent : colors.foregroundMuted, fontWeight: active ? "600" : "500" },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {compact ? null : (
          <View style={styles.toolPills}>
            <StatusBadge
              colors={colors}
              tone={tools.adb ? "success" : "danger"}
              label={tools.adb ? `ADB ${tools.adb.version?.split("-")[0] ?? ""}`.trim() : "缺少 ADB"}
            />
            <StatusBadge
              colors={colors}
              tone={tools.scrcpy ? "success" : "warning"}
              label={tools.scrcpy ? `scrcpy ${tools.scrcpy.version ?? ""}`.trim() : "无 scrcpy"}
            />
          </View>
        )}
      </View>

      {loadError ? (
        <View style={styles.bannerWrap}>
          <NoticeBanner
            colors={colors}
            tone="danger"
            message={loadError}
            action={<ActionButton colors={colors} small label="重试" onPress={() => void refreshAll(false)} />}
          />
        </View>
      ) : null}

      {/* Main Content Area */}
      {tools.adb ? null : (
        <EmptyCard
          colors={colors}
          icon="Wrench"
          title="未检测到 ADB 工具"
          description={
            deviceData?.issues[0] ||
            "请先安装 Android Platform-Tools，或在配置页手动指定 adb 可执行文件路径。"
          }
          actions={
            <>
              {onOpenSettings ? (
                <ActionButton colors={colors} primary icon="Settings" label="打开工具配置" onPress={onOpenSettings} />
              ) : null}
              <ActionButton colors={colors} icon="RefreshCw" label="重新探测" onPress={() => void refreshAll(false)} />
            </>
          }
        />
      )}

      {tools.adb && !activeDevice ? (
        <EmptyCard
          colors={colors}
          icon="Smartphone"
          title="当前没有已连接的 Android 设备"
          description="通过 USB 连接开启「USB 调试」的真机、点击「无线 ADB」连接局域网设备，或直接启动本地 AVD 模拟器。"
          actions={
            <>
              <ActionButton colors={colors} primary icon="RefreshCw" label="扫描设备" onPress={() => void refreshAll(false)} />
              <ActionButton colors={colors} icon="Wifi" label="连接无线 ADB" onPress={() => setWirelessModalOpen(true)} />
              {avds.slice(0, 3).map((avd) => (
                <ActionButton
                  key={avd}
                  colors={colors}
                  icon="Play"
                  label={`启动模拟器: ${avd}`}
                  onPress={() => void handleLaunchAvd(avd)}
                />
              ))}
            </>
          }
        />
      ) : null}

      {tools.adb && activeDevice && !isDeviceOnline ? (
        <EmptyCard
          colors={colors}
          icon="ShieldAlert"
          title={`设备 ${activeDevice.serial} 当前状态：${deviceStateLabel(activeDevice.state)}`}
          description={
            activeDevice.state === "unauthorized"
              ? "请在 Android 设备屏幕上点击「允许 USB 调试」授权后刷新设备列表。"
              : "设备当前不处于在线调试态，请检查数据线连接、重新插拔或刷新状态。"
          }
          actions={
            <>
              <ActionButton colors={colors} primary icon="RefreshCw" label="刷新状态" onPress={() => void refreshAll(false)} />
              {activeDevice.isWireless ? (
                <ActionButton
                  colors={colors}
                  danger
                  icon="Unplug"
                  label="断开此无线设备"
                  onPress={() => void handleDisconnectWireless(activeDevice.serial)}
                />
              ) : null}
            </>
          }
        />
      ) : null}

      {tools.adb && activeDevice && isDeviceOnline ? (
        <View style={styles.workspaceRow}>
          <View style={styles.mainPane}>
            {activeTab === "logcat" ? (
              <LogcatView
                serial={activeDevice.serial}
                colors={colors}
                compact={compact}
                styleConfig={wbState.logcatStyle}
                presets={wbState.logcatPresets}
                onStyleChange={(next: LogcatStyle) => persistStatePatch({ logcatStyle: next })}
                onPresetsChange={(next: LogcatPreset[]) => persistStatePatch({ logcatPresets: next })}
              />
            ) : null}

            {activeTab === "explorer" ? (
              <ExplorerView
                serial={activeDevice.serial}
                colors={colors}
                compact={compact}
                showHidden={wbState.explorerShowHidden}
                bookmarks={wbState.explorerBookmarks}
                onToggleHidden={(next) => persistStatePatch({ explorerShowHidden: next })}
              />
            ) : null}

            {activeTab === "mirror" ? (
              <MirrorView
                serial={activeDevice.serial}
                tools={tools}
                colors={colors}
                compact={compact}
                onOpenSettings={onOpenSettings}
              />
            ) : null}
          </View>

          {showDockedMirror ? (
            <View style={[styles.dockedMirrorPane, { borderLeftColor: colors.border }]}>
              <MirrorView
                serial={activeDevice.serial}
                tools={tools}
                colors={colors}
                compact={false}
                docked
                onOpenSettings={onOpenSettings}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Device Switcher & AVD Launcher Modal */}
      {deviceModalOpen ? (
        <Modal open title="设备与模拟器管理" onOpenChange={setDeviceModalOpen}>
          <Modal.Content>
            <View style={{ gap: 12 }}>
              <View style={{ gap: 6 }}>
                <Text style={[styles.modalGroupTitle, { color: colors.foreground }]}>
                  已连接设备（{devices.length}）
                </Text>
                {devices.length === 0 ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>暂无已连接的 ADB 设备。</Text>
                ) : (
                  devices.map((dev) => {
                    const selected = dev.serial === selectedSerial;
                    return (
                      <Pressable
                        key={dev.serial}
                        onPress={() => handleSelectDevice(dev.serial)}
                        style={[
                          styles.deviceCard,
                          {
                            backgroundColor: selected ? `${colors.accent}18` : colors.surface1,
                            borderColor: selected ? colors.accent : colors.border,
                          },
                        ]}
                      >
                        <Icon name={dev.isEmulator ? "TabletSmartphone" : "Smartphone"} size={16} color={colors.accent} />
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text numberOfLines={1} style={[styles.deviceCardTitle, { color: colors.foreground }]}>
                            {deviceDisplayTitle(dev)}
                          </Text>
                          <Text numberOfLines={1} style={[styles.deviceCardSub, { color: colors.foregroundMuted }]}>
                            {dev.serial}
                            {dev.abi ? ` · ${dev.abi}` : ""}
                            {dev.resolution ? ` · ${dev.resolution}` : ""}
                          </Text>
                        </View>
                        <StatusBadge colors={colors} tone={deviceStateTone(dev.state)} label={deviceStateLabel(dev.state)} />
                        {dev.isWireless ? (
                          <ActionButton
                            colors={colors}
                            small
                            danger
                            icon="Unplug"
                            title="断开无线 ADB"
                            onPress={() => void handleDisconnectWireless(dev.serial)}
                          />
                        ) : null}
                      </Pressable>
                    );
                  })
                )}
              </View>

              {avds.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <Text style={[styles.modalGroupTitle, { color: colors.foreground }]}>
                    本地 AVD 模拟器（{avds.length}）
                  </Text>
                  <View style={styles.avdWrap}>
                    {avds.map((avd) => (
                      <Chip
                        key={avd}
                        colors={colors}
                        icon="Play"
                        label={`启动 ${avd}`}
                        onPress={() => void handleLaunchAvd(avd)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Wireless ADB Connect Modal */}
      {wirelessModalOpen ? (
        <Modal open title="连接无线 ADB 设备" onOpenChange={setWirelessModalOpen}>
          <Modal.Content>
            <View style={{ gap: 10 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                输入设备的 IP 与调试端口（例如 192.168.1.88:5555 或无线调试端口）：
              </Text>
              <TextInput
                value={wirelessAddr}
                onChangeText={setWirelessAddr}
                onSubmitEditing={() => void handleConnectWireless()}
                placeholder="192.168.1.100:5555"
                placeholderTextColor={colors.foregroundMuted}
                style={[styles.modalInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface1 }]}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <View style={styles.avdWrap}>
                <ActionButton
                  colors={colors}
                  primary
                  label={connectingWireless ? "连接中…" : "连接"}
                  disabled={!wirelessAddr.trim() || connectingWireless}
                  onPress={() => void handleConnectWireless()}
                />
                <ActionButton colors={colors} label="取消" onPress={() => setWirelessModalOpen(false)} />
              </View>
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  headerBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  headerRight: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  brandPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: 1,
  },
  brandTitle: {
    fontSize: 13,
    fontWeight: "700",
  },
  deviceSelector: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 1,
    maxWidth: 320,
  },
  deviceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  deviceSelectorText: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  deviceMetaGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  tabBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    borderBottomWidth: 1,
  },
  tabGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  tabButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: 2,
  },
  tabLabel: {
    fontSize: 12,
  },
  toolPills: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  bannerWrap: {
    paddingHorizontal: 10,
    paddingTop: 6,
  },
  workspaceRow: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
  },
  mainPane: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  dockedMirrorPane: {
    width: 340,
    minHeight: 0,
    borderLeftWidth: 1,
  },
  modalGroupTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  deviceCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
  },
  deviceCardTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  deviceCardSub: {
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  avdWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    fontFamily: MONO_FONT,
  },
});
