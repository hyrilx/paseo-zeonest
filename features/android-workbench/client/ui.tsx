import { memo, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { bytesToBase64 } from "../shared/mirror-protocol";

export type Colors = PluginSurfaceProps["theme"]["colors"];
export type Tone = "accent" | "success" | "warning" | "danger";

export const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
});

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Request failed:\s*/u, "")
    .replace(/\s*requestType=\S+(?:\s+code=\S+)?\s*$/u, "")
    .trim();
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes < 0 || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${String(Math.round(bytes))} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 2 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function isDarkColor(hexOrRgb: string): boolean {
  const hex = hexOrRgb.trim();
  const m6 = /^#([0-9a-f]{6})/iu.exec(hex);
  if (m6?.[1]) {
    const r = Number.parseInt(m6[1].slice(0, 2), 16);
    const g = Number.parseInt(m6[1].slice(2, 4), 16);
    const b = Number.parseInt(m6[1].slice(4, 6), 16);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
  }
  const m3 = /^#([0-9a-f]{3})$/iu.exec(hex);
  if (m3?.[1]) {
    const r = Number.parseInt((m3[1][0] ?? "0").repeat(2), 16);
    const g = Number.parseInt((m3[1][1] ?? "0").repeat(2), 16);
    const b = Number.parseInt((m3[1][2] ?? "0").repeat(2), 16);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
  }
  const rgb = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/iu.exec(hex);
  if (rgb) {
    const r = Number.parseInt(rgb[1] ?? "0", 10);
    const g = Number.parseInt(rgb[2] ?? "0", 10);
    const b = Number.parseInt(rgb[3] ?? "0", 10);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
  }
  return true;
}

export function toneColor(colors: Colors, tone?: Tone): string {
  if (tone === "accent") return colors.accent;
  if (tone === "success") return colors.statusSuccess;
  if (tone === "warning") return colors.statusWarning;
  if (tone === "danger") return colors.statusDanger;
  return colors.foregroundMuted;
}

// ---- Web Browser File Transfer Helpers (gracefully no-op on native/test) ----

interface WebDomElement {
  style?: Record<string, string>;
}

interface WebDomInput extends WebDomElement {
  type: string;
  multiple: boolean;
  accept: string;
  files?: ArrayLike<{ name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  onchange: (() => void) | null;
  oncancel?: (() => void) | null;
  click(): void;
}

interface WebDomAnchor extends WebDomElement {
  href: string;
  download: string;
  style: Record<string, string>;
  click(): void;
  remove(): void;
}

interface WebBlobInstance {
  readonly size: number;
}

interface WebBrowserGlobal {
  document?: {
    createElement(tag: "input"): WebDomInput;
    createElement(tag: "a"): WebDomAnchor;
    body?: { appendChild(node: WebDomElement): void };
  };
  Blob?: new (parts: readonly (Uint8Array | string)[], options?: { type?: string }) => WebBlobInstance;
  URL?: {
    createObjectURL?(blob: WebBlobInstance): string;
    revokeObjectURL?(url: string): void;
  };
  atob?: (b64: string) => string;
}

function browserGlobal(): WebBrowserGlobal {
  // SAFETY: Client tsconfig intentionally excludes DOM lib; all accessed properties are optional-checked at runtime.
  return globalThis as unknown as WebBrowserGlobal;
}

export function canUseBrowserFileIO(): boolean {
  const g = browserGlobal();
  return Boolean(g.document?.createElement && g.Blob && g.URL?.createObjectURL);
}

export function triggerBrowserDownloadBase64(fileName: string, mimeType: string, base64: string): boolean {
  const g = browserGlobal();
  if (!g.document?.createElement || !g.Blob || !g.URL?.createObjectURL || !g.atob) return false;
  try {
    const binStr = g.atob(base64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) {
      bytes[i] = binStr.charCodeAt(i);
    }
    const blob = new g.Blob([bytes], { type: mimeType || "application/octet-stream" });
    const url = g.URL.createObjectURL(blob);
    const a = g.document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.style.display = "none";
    g.document.body?.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => g.URL?.revokeObjectURL?.(url), 1500);
    return true;
  } catch {
    return false;
  }
}

export function triggerBrowserTextDownload(fileName: string, text: string): boolean {
  const g = browserGlobal();
  if (!g.document?.createElement || !g.Blob || !g.URL?.createObjectURL) return false;
  try {
    const blob = new g.Blob([text], { type: "text/plain;charset=utf-8" });
    const url = g.URL.createObjectURL(blob);
    const a = g.document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.style.display = "none";
    g.document.body?.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => g.URL?.revokeObjectURL?.(url), 1500);
    return true;
  } catch {
    return false;
  }
}

export function pickBrowserFiles(): Promise<Array<{ name: string; size: number; base64: string }>> {
  const g = browserGlobal();
  if (!g.document?.createElement) {
    return Promise.reject(new Error("当前客户端环境不支持浏览器文件选择器，请使用「从宿主路径上传」。"));
  }
  return new Promise((resolve, reject) => {
    const input = g.document!.createElement("input");
    input.type = "file";
    input.multiple = true;
    let settled = false;
    input.onchange = () => {
      if (settled) return;
      settled = true;
      const files = input.files;
      if (!files || files.length === 0) {
        resolve([]);
        return;
      }
      const list = Array.from(files);
      void Promise.all(
        list.map(async (f) => {
          const ab = await f.arrayBuffer();
          return {
            name: f.name,
            size: f.size,
            base64: bytesToBase64(new Uint8Array(ab)),
          };
        }),
      )
        .then(resolve)
        .catch(reject);
    };
    input.oncancel = () => {
      if (settled) return;
      settled = true;
      resolve([]);
    };
    input.click();
  });
}

// ---- Shared Reusable Controls ----

type PressState = { pressed: boolean; hovered?: boolean };

function resolveButtonPalette(
  colors: Colors,
  opts: { primary?: boolean; danger?: boolean; active?: boolean },
): { bg: string; borderColor: string; fg: string } {
  if (opts.primary) {
    return { bg: colors.accent, borderColor: colors.accent, fg: colors.accentForeground };
  }
  if (opts.danger) {
    return { bg: `${colors.statusDanger}18`, borderColor: `${colors.statusDanger}55`, fg: colors.statusDanger };
  }
  if (opts.active) {
    return { bg: `${colors.accent}20`, borderColor: `${colors.accent}70`, fg: colors.accent };
  }
  return { bg: colors.surface1, borderColor: colors.border, fg: colors.foreground };
}

export const ActionButton = memo(function ActionButton({
  colors,
  label,
  icon,
  primary,
  danger,
  active,
  small,
  disabled,
  title,
  onPress,
  style,
}: {
  colors: Colors;
  label?: string;
  icon?: string;
  primary?: boolean;
  danger?: boolean;
  active?: boolean;
  small?: boolean;
  disabled?: boolean;
  title?: string;
  onPress(): void;
  style?: StyleProp<ViewStyle>;
}) {
  const { bg, borderColor, fg } = resolveButtonPalette(colors, { primary, danger, active });

  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title || label || icon}
      style={(state: PressState) => {
        const hoverBg = state.hovered && !disabled && !primary ? colors.surface2 : bg;
        const opacity = disabled ? 0.45 : state.pressed ? 0.78 : 1;
        return [
          uiStyles.button,
          small && uiStyles.buttonSmall,
          !label && (small ? uiStyles.iconOnlySmall : uiStyles.iconOnly),
          { backgroundColor: hoverBg, borderColor, opacity },
          style,
        ];
      }}
    >
      {icon ? <Icon name={icon} size={small ? 13 : 14} color={fg} /> : null}
      {label ? (
        <Text numberOfLines={1} style={[uiStyles.buttonText, small && uiStyles.buttonTextSmall, { color: fg }]}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
});

export const Chip = memo(function Chip({
  colors,
  label,
  icon,
  active,
  tone,
  small,
  onPress,
}: {
  colors: Colors;
  label: string;
  icon?: string;
  active?: boolean;
  tone?: Tone;
  small?: boolean;
  onPress(): void;
}) {
  const accent = tone ? toneColor(colors, tone) : colors.accent;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={(state: PressState) => {
        let backgroundColor = colors.surface1;
        if (active) backgroundColor = `${accent}24`;
        else if (state.hovered) backgroundColor = colors.surface2;
        return [
          uiStyles.chip,
          small && uiStyles.chipSmall,
          {
            backgroundColor,
            borderColor: active ? `${accent}88` : colors.border,
            opacity: state.pressed ? 0.8 : 1,
          },
        ];
      }}
    >
      {icon ? <Icon name={icon} size={12} color={active ? accent : colors.foregroundMuted} /> : null}
      <Text
        numberOfLines={1}
        style={[
          uiStyles.chipText,
          small && uiStyles.chipTextSmall,
          { color: active ? accent : colors.foreground, fontWeight: active ? "600" : "500" },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
});

export const StatusBadge = memo(function StatusBadge({
  colors,
  label,
  tone,
  dot = true,
}: {
  colors: Colors;
  label: string;
  tone?: Tone;
  dot?: boolean;
}) {
  const color = toneColor(colors, tone);
  return (
    <View style={[uiStyles.badge, { backgroundColor: `${color}18`, borderColor: `${color}44` }]}>
      {dot ? <View style={[uiStyles.dot, { backgroundColor: color }]} /> : null}
      <Text numberOfLines={1} style={[uiStyles.badgeText, { color }]}>
        {label}
      </Text>
    </View>
  );
});

export const NoticeBanner = memo(function NoticeBanner({
  colors,
  tone = "warning",
  message,
  action,
}: {
  colors: Colors;
  tone?: Tone;
  message: string;
  action?: ReactNode;
}) {
  const color = toneColor(colors, tone);
  let iconName = "Info";
  if (tone === "danger") iconName = "CircleAlert";
  else if (tone === "success") iconName = "CircleCheck";
  return (
    <View style={[uiStyles.banner, { backgroundColor: `${color}14`, borderColor: `${color}44` }]}>
      <Icon name={iconName} size={14} color={color} />
      <Text style={[uiStyles.bannerText, { color: colors.foreground }]}>{message}</Text>
      {action}
    </View>
  );
});

export const EmptyCard = memo(function EmptyCard({
  colors,
  icon,
  title,
  description,
  actions,
}: {
  colors: Colors;
  icon: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <View style={uiStyles.emptyWrap}>
      <View style={[uiStyles.emptyCard, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
        <View style={[uiStyles.emptyIconCircle, { backgroundColor: `${colors.accent}18` }]}>
          <Icon name={icon} size={24} color={colors.accent} />
        </View>
        <Text style={[uiStyles.emptyTitle, { color: colors.foreground }]}>{title}</Text>
        <Text style={[uiStyles.emptyDesc, { color: colors.foregroundMuted }]}>{description}</Text>
        {actions ? <View style={uiStyles.emptyActions}>{actions}</View> : null}
      </View>
    </View>
  );
});

export const uiStyles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 1,
  },
  buttonSmall: {
    height: 26,
    paddingHorizontal: 8,
    borderRadius: 5,
  },
  iconOnly: {
    width: 30,
    paddingHorizontal: 0,
  },
  iconOnlySmall: {
    width: 26,
    paddingHorizontal: 0,
  },
  buttonText: {
    fontSize: 12,
    fontWeight: "500",
  },
  buttonTextSmall: {
    fontSize: 11,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 26,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  chipSmall: {
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 4,
  },
  chipText: {
    fontSize: 12,
  },
  chipTextSmall: {
    fontSize: 11,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
    borderWidth: 1,
  },
  bannerText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },
  emptyWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  emptyCard: {
    width: "100%",
    maxWidth: 460,
    borderRadius: 12,
    borderWidth: 1,
    padding: 22,
    alignItems: "center",
    gap: 10,
  },
  emptyIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "600",
    textAlign: "center",
  },
  emptyDesc: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
  },
  emptyActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 8,
    marginTop: 6,
  },
});
