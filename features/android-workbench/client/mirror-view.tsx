import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { HtmlFrame, Modal, TextInput, useToast, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import {
  launchExternalScrcpyRpc,
  mirrorInputRpc,
  mirrorSubscription,
  screenshotRpc,
  type MirrorActionCommand,
  type MirrorInputEvent,
  type ToolProbeResult,
} from "../shared/contracts";
import {
  bytesToBase64,
  decodeMirrorEnvelope,
  extractAvcCodecString,
  type MirrorMetaPayload,
} from "../shared/mirror-protocol";
import type { MirrorEnginePreference } from "../shared/settings";
import { buildMirrorStageHtml } from "./mirror-html";
import {
  ActionButton,
  canUseBrowserFileIO,
  Chip,
  EmptyCard,
  errorMessage,
  isDarkColor,
  NoticeBanner,
  StatusBadge,
  triggerBrowserDownloadBase64,
  type Colors,
} from "./ui";

const MirrorSubscriptionDriver = memo(function MirrorSubscriptionDriver({
  serial,
  engine,
  maxSize,
  maxFps,
  onFrame,
  onStateChange,
}: {
  serial: string;
  engine: MirrorEnginePreference;
  maxSize: number;
  maxFps: number;
  onFrame(frame: Uint8Array): void;
  onStateChange(status: "connecting" | "live" | "closed" | "error", errorMsg?: string): void;
}) {
  const input = useMemo(
    () => ({ serial, engine, maxSize, maxFps }),
    [serial, engine, maxSize, maxFps],
  );
  const state = useSubscription(mirrorSubscription, input, onFrame);

  useEffect(() => {
    if (state.status === "error") {
      onStateChange("error", errorMessage(state.error));
    } else {
      onStateChange(state.status);
    }
  }, [state, onStateChange]);

  return null;
});

interface FrameMessage {
  type?: string;
  fps?: number;
  width?: number;
  height?: number;
  reason?: string;
  event?: MirrorInputEvent;
}

export interface MirrorViewProps {
  serial: string;
  tools: ToolProbeResult;
  colors: Colors;
  compact: boolean;
  docked?: boolean;
  onOpenSettings?(): void;
}

export function MirrorView({
  serial,
  tools,
  colors,
  compact,
  docked = false,
  onOpenSettings,
}: MirrorViewProps) {
  const toast = useToast();
  const dark = useMemo(() => isDarkColor(colors.surface0), [colors.surface0]);
  const sendInput = useRpc(mirrorInputRpc);
  const takeScreenshot = useRpc(screenshotRpc);
  const launchScrcpy = useRpc(launchExternalScrcpyRpc);

  const [streaming, setStreaming] = useState(true);
  const [enginePref, setEnginePref] = useState<MirrorEnginePreference>("auto");
  const [maxSize, setMaxSize] = useState(1080);
  const [activeEngine, setActiveEngine] = useState<"scrcpy" | "screencap" | null>(null);
  const [resolution, setResolution] = useState<{ width: number; height: number } | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const [warning, setWarning] = useState("");
  const [streamError, setStreamError] = useState("");
  const [launchingScrcpy, setLaunchingScrcpy] = useState(false);

  // Text / Clipboard injection modal & Screenshot preview modal
  const [textModalOpen, setTextModalOpen] = useState(false);
  const [textInputDraft, setTextInputDraft] = useState("");
  const [screenshotModal, setScreenshotModal] = useState<{ fileName: string; base64: string } | null>(null);

  const frameRef = useRef<HtmlFrameHandle | null>(null);
  const frameReadyRef = useRef(false);
  const pendingMetaRef = useRef<MirrorMetaPayload | null>(null);

  const stageHtml = useMemo(
    () => buildMirrorStageHtml(dark ? "#0d1016" : "#e9edf3", colors.accent),
    [dark, colors.accent],
  );

  // Reset telemetry when switching device
  useEffect(() => {
    setActiveEngine(null);
    setResolution(null);
    setFps(null);
    setWarning("");
    setStreamError("");
    frameRef.current?.postMessage({ type: "clear", message: streaming ? "正在连接设备画面…" : "已暂停投屏" });
  }, [serial]);

  const handleFrame = useCallback((raw: Uint8Array) => {
    const decoded = decodeMirrorEnvelope(raw);
    if (!decoded) return;

    if (decoded.type === "meta") {
      const m = decoded.meta;
      if (m.kind === "error") {
        setStreamError(m.message || "投屏流异常");
        return;
      }
      if (m.warning) setWarning(m.warning);
      if (m.engine) setActiveEngine(m.engine);
      if (m.width && m.height) setResolution({ width: m.width, height: m.height });
      pendingMetaRef.current = m;
      if (frameReadyRef.current) {
        frameRef.current?.postMessage({ type: "meta", ...m });
      }
      return;
    }

    if (!frameReadyRef.current) return;

    if (decoded.type === "h264-config") {
      setActiveEngine("scrcpy");
      const codecString = extractAvcCodecString(decoded.payload);
      frameRef.current?.postMessage({
        type: "h264-config",
        width: decoded.width,
        height: decoded.height,
        codecString,
        base64: bytesToBase64(decoded.payload),
      });
      return;
    }

    if (decoded.type === "h264-data") {
      frameRef.current?.postMessage({
        type: "h264-data",
        keyFrame: decoded.keyFrame,
        ptsMs: decoded.ptsMs,
        base64: bytesToBase64(decoded.payload),
      });
      return;
    }

    if (decoded.type === "png") {
      setActiveEngine("screencap");
      frameRef.current?.postMessage({
        type: "png-frame",
        width: decoded.width,
        height: decoded.height,
        base64: bytesToBase64(decoded.payload),
      });
    }
  }, []);

  const handleSubState = useCallback(
    (status: "connecting" | "live" | "closed" | "error", msg?: string) => {
      if (status === "error" && msg) {
        setStreamError(msg);
      } else if (status === "live") {
        setStreamError("");
      }
    },
    [],
  );

  const handleFrameMessage = useCallback(
    (rawMsg: unknown) => {
      if (!rawMsg || typeof rawMsg !== "object") return;
      const msg = rawMsg as FrameMessage;
      if (msg.type === "ready") {
        frameReadyRef.current = true;
        if (pendingMetaRef.current) {
          frameRef.current?.postMessage({ type: "meta", ...pendingMetaRef.current });
        }
        return;
      }
      if (msg.type === "stats") {
        if (typeof msg.fps === "number") setFps(msg.fps);
        if (msg.width && msg.height) setResolution({ width: msg.width, height: msg.height });
        return;
      }
      if (msg.type === "decoder-fallback") {
        setWarning(`WebCodecs H.264 解码不可用（${msg.reason || "浏览器限制"}），已自动切换为 ADB 截屏流。`);
        setEnginePref("screencap");
        return;
      }
      if (msg.type === "input" && msg.event) {
        void sendInput({ serial, event: msg.event }).catch(() => {});
      }
    },
    [sendInput, serial],
  );

  const runAction = useCallback(
    async (command: MirrorActionCommand) => {
      try {
        await sendInput({ serial, event: { type: "action", command } });
      } catch (err) {
        toast.error(errorMessage(err));
      }
    },
    [sendInput, serial, toast],
  );

  const handleScreenshot = useCallback(async () => {
    try {
      const res = await takeScreenshot({ serial });
      if (canUseBrowserFileIO() && triggerBrowserDownloadBase64(res.fileName, "image/png", res.base64)) {
        toast.show(`已保存截图 ${res.fileName}`, { variant: "success" });
      }
      setScreenshotModal(res);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, [takeScreenshot, serial, toast]);

  const handleLaunchExternalScrcpy = useCallback(async () => {
    setLaunchingScrcpy(true);
    try {
      const res = await launchScrcpy({ serial });
      toast.show(`已启动外部 scrcpy 窗口（PID ${String(res.pid ?? "")}）`, { variant: "success" });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLaunchingScrcpy(false);
    }
  }, [launchScrcpy, serial, toast]);

  const handleSendText = useCallback(async () => {
    const text = textInputDraft;
    if (!text) return;
    setTextModalOpen(false);
    setTextInputDraft("");
    try {
      await sendInput({
        serial,
        event: activeEngine === "scrcpy" ? { type: "clipboard", text, paste: true } : { type: "text", text },
      });
      toast.show("已发送文本到设备", { variant: "success" });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, [textInputDraft, sendInput, serial, activeEngine, toast]);

  const scrcpyAvailable = Boolean(tools.scrcpy);
  let engineLabel = "连接中…";
  if (activeEngine === "scrcpy") engineLabel = "scrcpy H.264";
  else if (activeEngine === "screencap") engineLabel = "ADB 截屏流";

  let scrcpyBtnLabel = "未装 scrcpy";
  if (docked) scrcpyBtnLabel = "scrcpy";
  else if (scrcpyAvailable) scrcpyBtnLabel = "打开外部 scrcpy";

  let streamBadgeTone: "danger" | "success" | undefined;
  if (streamError) streamBadgeTone = "danger";
  else if (streaming) streamBadgeTone = "success";

  return (
    <View style={styles.root}>
      {streaming ? (
        <MirrorSubscriptionDriver
          serial={serial}
          engine={enginePref}
          maxSize={maxSize}
          maxFps={30}
          onFrame={handleFrame}
          onStateChange={handleSubState}
        />
      ) : null}

      {/* Top Mirror Toolbar */}
      <View style={[styles.toolbar, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={styles.cluster}>
          <ActionButton
            colors={colors}
            small
            primary={!streaming}
            icon={streaming ? "Square" : "Play"}
            label={streaming ? "停止投屏" : "开始投屏"}
            onPress={() => {
              setStreaming((prev) => {
                if (prev) {
                  frameRef.current?.postMessage({ type: "clear", message: "已停止投屏" });
                }
                return !prev;
              });
            }}
          />
          {docked ? null : (
            <>
              <Chip
                colors={colors}
                small
                label="自动"
                active={enginePref === "auto"}
                onPress={() => setEnginePref("auto")}
              />
              <Chip
                colors={colors}
                small
                label="scrcpy"
                active={enginePref === "scrcpy"}
                onPress={() => setEnginePref("scrcpy")}
              />
              <Chip
                colors={colors}
                small
                label="截屏流"
                active={enginePref === "screencap"}
                onPress={() => setEnginePref("screencap")}
              />
              {compact ? null : (
                <Chip
                  colors={colors}
                  small
                  label={maxSize === 720 ? "720p" : "1080p"}
                  onPress={() => setMaxSize((s) => (s === 1080 ? 720 : 1080))}
                />
              )}
            </>
          )}
        </View>

        <View style={styles.cluster}>
          <ActionButton
            colors={colors}
            small
            icon="Camera"
            label={docked || compact ? undefined : "截图"}
            title="截取当前屏幕 PNG"
            onPress={() => void handleScreenshot()}
          />
          <ActionButton
            colors={colors}
            small
            primary={scrcpyAvailable}
            icon="ExternalLink"
            label={scrcpyBtnLabel}
            title={
              scrcpyAvailable
                ? `使用宿主 scrcpy (${tools.scrcpy?.version ?? ""}) 打开独立窗口`
                : "未检测到宿主 scrcpy，请先安装或在配置页指定路径"
            }
            disabled={!scrcpyAvailable || launchingScrcpy}
            onPress={() => void handleLaunchExternalScrcpy()}
          />
          {!scrcpyAvailable && onOpenSettings && !docked ? (
            <ActionButton colors={colors} small icon="Settings" title="配置 scrcpy 路径" onPress={onOpenSettings} />
          ) : null}
        </View>
      </View>

      {/* Telemetry & Warnings */}
      <View style={[styles.statusStrip, { backgroundColor: colors.surface0, borderBottomColor: colors.border }]}>
        <StatusBadge
          colors={colors}
          tone={streamBadgeTone}
          label={streaming ? engineLabel : "已暂停"}
        />
        {resolution ? (
          <Text style={[styles.metaText, { color: colors.foregroundMuted }]}>
            {resolution.width}×{resolution.height}
          </Text>
        ) : null}
        {fps !== null && streaming ? (
          <Text style={[styles.metaText, { color: colors.foregroundMuted }]}>{fps} FPS</Text>
        ) : null}
        <Text numberOfLines={1} style={[styles.hintText, { color: colors.foregroundMuted }]}>
          点击/拖动画面直接操控 · 滚轮滚动 · 聚焦画面可直接键盘输入
        </Text>
      </View>

      {warning ? (
        <View style={styles.bannerWrap}>
          <NoticeBanner colors={colors} tone="warning" message={warning} />
        </View>
      ) : null}
      {streamError ? (
        <View style={styles.bannerWrap}>
          <NoticeBanner
            colors={colors}
            tone="danger"
            message={streamError}
            action={
              enginePref === "scrcpy" ? (
                <ActionButton
                  colors={colors}
                  small
                  label="切换截屏流"
                  onPress={() => {
                    setStreamError("");
                    setEnginePref("screencap");
                  }}
                />
              ) : undefined
            }
          />
        </View>
      ) : null}

      {/* Embedded Live Mirror Stage */}
      <View style={[styles.stageWrap, { backgroundColor: dark ? "#0d1016" : "#e9edf3" }]}>
        {streaming ? (
          <HtmlFrame
            ref={frameRef}
            html={stageHtml}
            fill
            scrollEnabled={false}
            onMessage={handleFrameMessage}
          />
        ) : (
          <EmptyCard
            colors={colors}
            icon="Smartphone"
            title="内嵌设备投屏已暂停"
            description="点击「开始投屏」实时查看并操控设备画面，或直接点击「打开外部 scrcpy」使用独立桌面窗口。"
            actions={
              <ActionButton colors={colors} primary icon="Play" label="开始投屏" onPress={() => setStreaming(true)} />
            }
          />
        )}
      </View>

      {/* Android Studio Running Devices Hardware Control Bar */}
      <View style={[styles.controlBar, { backgroundColor: colors.surface1, borderTopColor: colors.border }]}>
        <ActionButton colors={colors} small icon="ChevronLeft" title="返回 (Back)" onPress={() => void runAction("back")} />
        <ActionButton colors={colors} small icon="Circle" title="主页 (Home)" onPress={() => void runAction("home")} />
        <ActionButton colors={colors} small icon="Square" title="最近任务 (Recents)" onPress={() => void runAction("recents")} />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <ActionButton colors={colors} small icon="Power" title="电源 / 锁屏" onPress={() => void runAction("power")} />
        <ActionButton colors={colors} small icon="Volume2" title="音量 +" onPress={() => void runAction("volume_up")} />
        <ActionButton colors={colors} small icon="Volume1" title="音量 -" onPress={() => void runAction("volume_down")} />
        <ActionButton colors={colors} small icon="RotateCw" title="旋转屏幕" onPress={() => void runAction("rotate")} />
        <ActionButton
          colors={colors}
          small
          icon="Bell"
          title="展开通知栏"
          onPress={() => void runAction("expand_notifications")}
        />
        <ActionButton
          colors={colors}
          small
          icon="Keyboard"
          label={docked ? undefined : "输入文本"}
          title="发送文本或剪贴板到设备"
          onPress={() => setTextModalOpen(true)}
        />
      </View>

      {/* Send Text / Clipboard Modal */}
      {textModalOpen ? (
        <Modal open title="发送文本到设备" onOpenChange={setTextModalOpen}>
          <Modal.Content>
            <View style={{ gap: 10 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {activeEngine === "scrcpy"
                  ? "当前为 scrcpy 通道，将写入设备剪贴板并自动粘贴（完整支持中文与多行）。"
                  : "当前为 ADB 截屏通道，将通过 adb shell input text 注入 ASCII 文本。"}
              </Text>
              <TextInput
                value={textInputDraft}
                onChangeText={setTextInputDraft}
                placeholder="输入要发送到设备的文本…"
                placeholderTextColor={colors.foregroundMuted}
                style={[styles.modalInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface1 }]}
              />
              <View style={styles.cluster}>
                <ActionButton colors={colors} primary label="发送" disabled={!textInputDraft} onPress={() => void handleSendText()} />
                <ActionButton colors={colors} label="取消" onPress={() => setTextModalOpen(false)} />
              </View>
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Screenshot Preview Modal */}
      {screenshotModal ? (
        <Modal open title={`屏幕截图：${screenshotModal.fileName}`} onOpenChange={(open) => { if (!open) setScreenshotModal(null); }}>
          <Modal.Content>
            <View style={{ gap: 12, alignItems: "center" }}>
              <Image
                source={{ uri: `data:image/png;base64,${screenshotModal.base64}` }}
                style={styles.shotImage}
                resizeMode="contain"
              />
              <View style={styles.cluster}>
                {canUseBrowserFileIO() ? (
                  <ActionButton
                    colors={colors}
                    primary
                    icon="Download"
                    label="再次下载 PNG"
                    onPress={() => {
                      triggerBrowserDownloadBase64(screenshotModal.fileName, "image/png", screenshotModal.base64);
                    }}
                  />
                ) : null}
                <ActionButton colors={colors} label="关闭" onPress={() => setScreenshotModal(null)} />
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
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  cluster: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  statusStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: 1,
  },
  metaText: {
    fontSize: 11,
    fontWeight: "600",
  },
  hintText: {
    fontSize: 11,
    flexShrink: 1,
  },
  bannerWrap: {
    paddingHorizontal: 10,
    paddingTop: 6,
  },
  stageWrap: {
    flex: 1,
    minHeight: 240,
  },
  controlBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderTopWidth: 1,
  },
  divider: {
    width: 1,
    height: 18,
    marginHorizontal: 2,
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
  },
  shotImage: {
    width: "100%",
    height: 400,
    borderRadius: 8,
  },
});
