import { View } from "react-native";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import type { Theme } from "./layout";
import { resolveProviderIcon } from "./provider-icon-map";

export function ProviderBadgeIcon({
  providerId,
  hostId,
  theme,
  size = 16,
  active = false,
  muted = false,
  framed = false,
  surface = "surface1",
}: {
  providerId: string;
  hostId?: string;
  theme: Theme;
  size?: number;
  active?: boolean;
  muted?: boolean;
  framed?: boolean;
  surface?: "surface0" | "surface1";
}) {
  const c = theme.colors;
  const resolved = resolveProviderIcon(providerId);
  const color = active
    ? c.accent
    : muted
      ? c.foregroundMuted
      : resolved.kind === "paseo"
        ? c.foreground
        : c.foregroundMuted;
  const boxSize = framed ? Math.max(size + 12, 28) : Math.max(size + 2, 18);
  const radius = boxSize >= 32 ? 8 : 6;

  return (
    <View
      style={{
        width: boxSize,
        height: boxSize,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        ...(framed
          ? {
              borderRadius: radius,
              borderWidth: 1,
              borderColor: active ? c.accent : c.border,
              backgroundColor: surface === "surface0" ? c.surface0 : c.surface1,
            }
          : undefined),
      }}
    >
      {resolved.kind === "paseo" ? (
        <ProviderIcon provider={resolved.provider} hostId={hostId} size={size} color={color} />
      ) : (
        <Icon name={resolved.icon} size={Math.max(size - 1, 13)} color={color} />
      )}
    </View>
  );
}
