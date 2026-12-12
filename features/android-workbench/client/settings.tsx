import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  useRpc,
  type PluginSettingsScreenContribution,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@getpaseo/plugin/client/ui";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../kit/client";
import { probeToolsRpc, type ToolProbeResult } from "../shared/contracts";
import {
  androidWorkbenchSettings,
  preferencesSchema,
  type AndroidWorkbenchPreferences,
  type MirrorEnginePreference,
} from "../shared/settings";
import { ActionButton, errorMessage, StatusBadge } from "./ui";

export const ANDROID_WORKBENCH_SETTINGS_ID = "android-workbench-settings";

interface PreferencesDraft {
  adbPath: string;
  scrcpyPath: string;
  scrcpyServerPath: string;
  scrcpyExtraArgs: string;
  mirrorMaxSize: string;
  mirrorMaxFps: string;
  mirrorBitRateMbps: string;
  defaultMirrorEngine: MirrorEnginePreference;
}

function toDraft(values: AndroidWorkbenchPreferences): PreferencesDraft {
  return {
    adbPath: values.adbPath,
    scrcpyPath: values.scrcpyPath,
    scrcpyServerPath: values.scrcpyServerPath,
    scrcpyExtraArgs: values.scrcpyExtraArgs,
    mirrorMaxSize: String(values.mirrorMaxSize),
    mirrorMaxFps: String(values.mirrorMaxFps),
    mirrorBitRateMbps: String(values.mirrorBitRateMbps),
    defaultMirrorEngine: values.defaultMirrorEngine,
  };
}

function parseDraft(draft: PreferencesDraft): DraftParseResult<AndroidWorkbenchPreferences> {
  const maxSize = Number.parseInt(draft.mirrorMaxSize.trim(), 10);
  const maxFps = Number.parseInt(draft.mirrorMaxFps.trim(), 10);
  const bitRate = Number.parseInt(draft.mirrorBitRateMbps.trim(), 10);

  if (!Number.isFinite(maxSize) || maxSize < 0 || maxSize > 4096) {
    return { ok: false, error: "最大投屏边长须为 0～4096 的整数（0 表示原始分辨率）。" };
  }
  if (!Number.isFinite(maxFps) || maxFps < 5 || maxFps > 120) {
    return { ok: false, error: "默认帧率上限须为 5～120 的整数。" };
  }
  if (!Number.isFinite(bitRate) || bitRate < 1 || bitRate > 32) {
    return { ok: false, error: "默认视频码率须为 1～32 Mbps 的整数。" };
  }

  const parsed = preferencesSchema.safeParse({
    adbPath: draft.adbPath.trim(),
    scrcpyPath: draft.scrcpyPath.trim(),
    scrcpyServerPath: draft.scrcpyServerPath.trim(),
    scrcpyExtraArgs: draft.scrcpyExtraArgs.trim(),
    mirrorMaxSize: maxSize,
    mirrorMaxFps: maxFps,
    mirrorBitRateMbps: bitRate,
    defaultMirrorEngine: draft.defaultMirrorEngine,
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const msg = parsed.error.issues.map((i) => i.message).filter(Boolean).join("；");
  return { ok: false, error: msg || "配置项格式无效，请检查输入。" };
}

function AndroidWorkbenchSettingsContent({ theme, layout }: PluginSurfaceProps) {
  const { colors } = theme;
  const runProbe = useRpc(probeToolsRpc);
  const controller = useDraftSettings(androidWorkbenchSettings, {
    toDraft,
    parseDraft,
    savedMessage: "已保存。自定义工具路径与投屏默认参数将在下次设备探测或启动投屏时生效。",
  });

  const [probe, setProbe] = useState<ToolProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState("");
  const runProbeRef = useRef(runProbe);
  runProbeRef.current = runProbe;

  const doProbe = useCallback(
    async (overrides?: { adbPath?: string; scrcpyPath?: string; scrcpyServerPath?: string }) => {
      setProbing(true);
      setProbeError("");
      try {
        const res = await runProbeRef.current({
          adbPath: overrides?.adbPath,
          scrcpyPath: overrides?.scrcpyPath,
          scrcpyServerPath: overrides?.scrcpyServerPath,
        });
        setProbe(res);
      } catch (err) {
        setProbeError(errorMessage(err));
      } finally {
        setProbing(false);
      }
    },
    [],
  );

  useEffect(() => {
    void doProbe();
  }, [doProbe]);

  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: colors.surface0 }}>
      <SettingsSection
        title="宿主工具链探测"
        trailing={
          <ActionButton
            colors={colors}
            small
            icon="RefreshCw"
            label={probing ? "探测中…" : "探测当前草稿"}
            disabled={probing}
            onPress={() =>
              void doProbe(
                controller.draft
                  ? {
                      adbPath: controller.draft.adbPath.trim(),
                      scrcpyPath: controller.draft.scrcpyPath.trim(),
                      scrcpyServerPath: controller.draft.scrcpyServerPath.trim(),
                    }
                  : undefined,
              )
            }
          />
        }
      >
        <SettingsCard>
          {probeError ? (
            <SettingsRow label="探测失败" error={probeError} />
          ) : null}
          <SettingsRow
            label="ADB"
            hint={probe?.adb ? `${probe.adb.path}${probe.adb.version ? ` (${probe.adb.version})` : ""}` : "未检测到 adb"}
          >
            <StatusBadge
              colors={colors}
              tone={probe?.adb ? "success" : "danger"}
              label={probe?.adb ? "已就绪" : "缺失"}
            />
          </SettingsRow>
          <SettingsRow
            label="scrcpy"
            hint={
              probe?.scrcpy
                ? `${probe.scrcpy.path}${probe.scrcpy.version ? ` (v${probe.scrcpy.version})` : ""}`
                : "未检测到 scrcpy（可选；安装后支持外部原窗与低延迟 H.264 内嵌投屏）"
            }
          >
            <StatusBadge
              colors={colors}
              tone={probe?.scrcpy ? "success" : "warning"}
              label={probe?.scrcpy ? "可用" : "未安装"}
            />
          </SettingsRow>
          <SettingsRow
            label="scrcpy-server"
            hint={
              probe?.scrcpy?.serverPath ||
              "未定位到 scrcpy-server JAR（内嵌投屏将自动回退为 ADB 截屏流模式）"
            }
          >
            <StatusBadge
              colors={colors}
              tone={probe?.scrcpy?.serverPath ? "success" : "warning"}
              label={probe?.scrcpy?.serverPath ? "已匹配" : "回退模式"}
            />
          </SettingsRow>
          <SettingsRow
            label="Android Emulator"
            hint={probe?.emulator?.path || "未检测到 emulator 二进制（仅影响工作台一键启动 AVD）"}
          >
            <StatusBadge
              colors={colors}
              tone={probe?.emulator ? "success" : undefined}
              label={probe?.emulator ? "可用" : "未检测"}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取 Android 工作台配置…"
        errorLabel="无法读取 Android 工作台配置"
        invalidResetLabel="恢复默认配置"
      >
        {(draft) => (
          <>
            <SettingsSection title="工具链路径覆盖（可选）">
              <SettingsCard>
                <SettingsInput
                  key={`adbPath:${controller.epoch}`}
                  label="ADB 路径"
                  initialValue={draft.adbPath}
                  placeholder="留空自动探测 ANDROID_HOME / PATH"
                  onChangeText={(adbPath) => controller.patchDraft({ adbPath })}
                  disabled={disabled}
                  hint="优先读取此处绝对路径；留空时自动探测 ANDROID_HOME、~/Library/Android/sdk、~/Android/Sdk 与 PATH。"
                />
                <SettingsInput
                  key={`scrcpyPath:${controller.epoch}`}
                  label="scrcpy 路径"
                  initialValue={draft.scrcpyPath}
                  placeholder="留空自动探测 PATH / Homebrew"
                  onChangeText={(scrcpyPath) => controller.patchDraft({ scrcpyPath })}
                  disabled={disabled}
                  hint="用于在工作台一键打开外部原生 scrcpy 窗口并自动推断配套 scrcpy-server 位置。"
                />
                <SettingsInput
                  key={`scrcpyServerPath:${controller.epoch}`}
                  label="scrcpy-server 路径"
                  initialValue={draft.scrcpyServerPath}
                  placeholder="留空自动从 scrcpy 安装目录解析"
                  onChangeText={(scrcpyServerPath) => controller.patchDraft({ scrcpyServerPath })}
                  disabled={disabled}
                  hint="仅当自定义编译或非标准目录部署 scrcpy-server 时需要手动填写，版本需与 scrcpy 主版本一致。"
                />
                <SettingsInput
                  key={`scrcpyExtraArgs:${controller.epoch}`}
                  label="外部 scrcpy 附加参数"
                  initialValue={draft.scrcpyExtraArgs}
                  placeholder="--stay-awake --turn-screen-off"
                  onChangeText={(scrcpyExtraArgs) => controller.patchDraft({ scrcpyExtraArgs })}
                  disabled={disabled}
                  hint="点击「打开外部 scrcpy」时附加的参数（支持引号分组，不经过 Shell 展开）。"
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="内嵌投屏默认参数">
              <SettingsCard>
                <SettingsSelect<MirrorEnginePreference>
                  label="默认投屏引擎"
                  value={draft.defaultMirrorEngine}
                  disabled={disabled}
                  options={[
                    { value: "auto", label: "自动（优先 scrcpy-server，不可用回退 ADB 截屏）" },
                    { value: "scrcpy", label: "仅 scrcpy-server（H.264 低延迟流）" },
                    { value: "screencap", label: "仅 ADB 截屏流（零依赖兼容模式）" },
                  ]}
                  onValueChange={(defaultMirrorEngine) => controller.patchDraft({ defaultMirrorEngine })}
                  hint="也可在工作台投屏顶栏按需临时切换。"
                />
                <SettingsSelect<string>
                  label="最大边长分辨率"
                  value={draft.mirrorMaxSize}
                  disabled={disabled}
                  options={[
                    { value: "720", label: "720p（更流畅省带宽）" },
                    { value: "1080", label: "1080p（推荐平衡）" },
                    { value: "1440", label: "1440p（高清晰度）" },
                    { value: "0", label: "原始分辨率（不缩放）" },
                  ]}
                  onValueChange={(mirrorMaxSize) => controller.patchDraft({ mirrorMaxSize })}
                />
                <SettingsSelect<string>
                  label="帧率上限 (FPS)"
                  value={draft.mirrorMaxFps}
                  disabled={disabled}
                  options={[
                    { value: "15", label: "15 FPS" },
                    { value: "30", label: "30 FPS（推荐）" },
                    { value: "60", label: "60 FPS" },
                  ]}
                  onValueChange={(mirrorMaxFps) => controller.patchDraft({ mirrorMaxFps })}
                />
                <SettingsInput
                  key={`bitRate:${controller.epoch}`}
                  label="视频码率 (Mbps)"
                  initialValue={draft.mirrorBitRateMbps}
                  placeholder="4"
                  onChangeText={(mirrorBitRateMbps) => controller.patchDraft({ mirrorBitRateMbps })}
                  disabled={disabled}
                  hint="范围 1～32 Mbps，默认 4 Mbps。"
                />
              </SettingsCard>
            </SettingsSection>
          </>
        )}
      </SettingsStateGate>

      <SettingsActionBar
        controller={controller}
        theme={theme}
        layout={layout}
        hint="Logcat 样式、筛选预设与文件浏览器偏好在工作台内即时持久化，无需在此保存。"
      />

      <Text style={[styles.footnote, { color: colors.foregroundMuted }]}>
        配置页在功能关闭状态下同样可用。启用子功能并重载 Zeonest 后，可在侧边栏进入「Android Development」开始使用。
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  footnote: {
    fontSize: 12,
    lineHeight: 18,
  },
});

export function AndroidWorkbenchSettings(props: PluginSurfaceProps) {
  return <AndroidWorkbenchSettingsContent key={props.host.id} {...props} />;
}

export default {
  id: ANDROID_WORKBENCH_SETTINGS_ID,
  title: "工作台：Android",
  icon: "Smartphone",
  Component: AndroidWorkbenchSettings,
} satisfies PluginSettingsScreenContribution;
