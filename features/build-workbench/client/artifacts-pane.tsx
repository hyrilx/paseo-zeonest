import { memo, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { AndroidDevice, RememberedArtifact } from "../shared/contracts";
import { Badge, Button, Caption, Chip, Code, Field, Region, formatBytes, formatRelativeTime, styles } from "./panel-ui.tsx";
import type { Colors } from "./panel-ui.tsx";

const INITIAL_VISIBLE_ARTIFACTS = 40;

const kindLabel: Record<RememberedArtifact["kind"], string> = {
  apk: "APK",
  aab: "AAB",
  aar: "AAR",
  binary: "二进制",
  bundle: "分发包",
  directory: "目录",
  file: "文件",
};

export const ArtifactCard = memo(function ArtifactCard({
  colors,
  item,
  busy,
  onlineDevice,
  compact,
  onInstall,
  onReveal,
  onPin,
  onDelete,
  onOpenRun,
}: {
  colors: Colors;
  item: RememberedArtifact;
  busy: boolean;
  onlineDevice?: AndroidDevice;
  compact?: boolean;
  onInstall?: (item: RememberedArtifact, launch: boolean) => void;
  onReveal(item: RememberedArtifact): void;
  onPin(item: RememberedArtifact): void;
  onDelete(item: RememberedArtifact): void;
  onOpenRun?: (runId: string) => void;
}) {
  const toast = useToast();
  const displayPath = item.storedPath ?? item.sourcePath;
  const copyPath = () => {
    void copyText(displayPath).then(
      () => toast.show("已复制产物路径", { variant: "success" }),
      () => toast.error("复制路径失败"),
    );
  };
  const subtitle = [
    item.module && item.variant ? `${item.module} · ${item.variant}` : item.targetName,
    item.versionName ? `v${item.versionName}` : undefined,
    formatBytes(item.sizeBytes),
    `#${item.runSequence}`,
    formatRelativeTime(item.createdAt),
  ].filter(Boolean).join(" · ");

  return (
    <View style={[local.card, { borderColor: item.pinned ? colors.accent : colors.border, backgroundColor: colors.surface0 }]}>
      <View style={local.topRow}>
        <View style={[styles.inline, { flex: 1 }]}>
          <Icon name={item.kind === "apk" || item.kind === "aab" || item.kind === "aar" ? "Smartphone" : item.kind === "directory" ? "Folder" : "Package"} size={14} color={colors.accent} />
          <Text numberOfLines={1} style={[styles.mono, local.name, { color: colors.foreground }]}>{item.name}</Text>
        </View>
        <View style={styles.inline}>
          <Badge colors={colors} tone={item.kind === "apk" ? "success" : "accent"}>{kindLabel[item.kind]}</Badge>
          {item.storedPath ? <Badge colors={colors} tone="success">已归档</Badge> : null}
          {!item.exists ? <Badge colors={colors} tone="danger">已失效</Badge> : null}
        </View>
      </View>

      <Caption colors={colors}>{subtitle}</Caption>
      {!compact ? <Code colors={colors} muted>{item.sourcePath}</Code> : null}

      <View style={styles.actions}>
        {item.kind === "apk" && onInstall ? (
          <>
            <Button
              colors={colors}
              small
              primary
              icon="Play"
              label={onlineDevice ? "安装运行" : "需连接设备"}
              disabled={busy || !item.exists || !onlineDevice}
              onPress={() => onInstall(item, true)}
            />
            {onlineDevice ? (
              <Button
                colors={colors}
                small
                icon="Download"
                label="仅安装"
                disabled={busy || !item.exists}
                onPress={() => onInstall(item, false)}
              />
            ) : null}
          </>
        ) : null}
        <Button colors={colors} small icon="Copy" label="路径" onPress={copyPath} />
        <Button colors={colors} small icon="FolderOpen" label="打开目录" disabled={busy || !item.exists} onPress={() => onReveal(item)} />
        {onOpenRun ? <Button colors={colors} small icon="History" label={`#${item.runSequence}`} onPress={() => onOpenRun(item.runId)} /> : null}
        <Button
          colors={colors}
          small
          icon={item.pinned ? "PinOff" : "Pin"}
          iconOnly
          label={item.pinned ? "取消固定" : "固定产物"}
          disabled={busy}
          onPress={() => onPin(item)}
        />
        <Button
          colors={colors}
          small
          icon="Trash2"
          iconOnly
          label="删除产物记录"
          disabled={busy}
          onPress={() => onDelete(item)}
        />
      </View>
    </View>
  );
});

export const ArtifactsPane = memo(function ArtifactsPane({
  colors,
  items,
  busy,
  onlineDevice,
  onInstall,
  onReveal,
  onPin,
  onDelete,
  onOpenRun,
}: {
  colors: Colors;
  items: RememberedArtifact[];
  busy: boolean;
  onlineDevice?: AndroidDevice;
  onInstall(item: RememberedArtifact, launch: boolean): void;
  onReveal(item: RememberedArtifact): void;
  onPin(item: RememberedArtifact): void;
  onDelete(item: RememberedArtifact): void;
  onOpenRun(runId: string): void;
}) {
  const [query, setQuery] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_ARTIFACTS);

  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE_ARTIFACTS);
  }, [query, pinnedOnly]);

  const pinnedCount = useMemo(() => items.filter((i) => i.pinned).length, [items]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (pinnedOnly && !item.pinned) return false;
      if (!q) return true;
      return `${item.name} ${item.module ?? ""} ${item.variant ?? ""} ${item.targetName} ${item.sourcePath} ${item.adapter}`
        .toLowerCase()
        .includes(q);
    });
  }, [items, query, pinnedOnly]);
  const visibleItems = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);
  const hiddenCount = Math.max(0, filtered.length - visibleItems.length);

  return (
    <View style={styles.pane}>
      <View style={local.filterBar}>
        <Field colors={colors} label="搜索产物" hideLabel icon="Search" clearable value={query} set={setQuery} placeholder="搜索 APK / 二进制 / 变体" />
        <View style={styles.actions}>
          <Chip colors={colors} label="全部" active={!pinnedOnly} onPress={() => setPinnedOnly(false)} badge={String(items.length)} />
          <Chip colors={colors} label="已固定" icon="Pin" active={pinnedOnly} onPress={() => setPinnedOnly((v) => !v)} badge={String(pinnedCount)} />
        </View>
      </View>
      <Region label="产物记忆库" content={local.list}>
        {filtered.length === 0 ? (
          <Caption colors={colors}>
            {items.length === 0
              ? "还没有记忆的构建产物。构建成功后，APK/AAB 与可执行文件会自动归档到这里，清理或重新构建后仍可直接复用。"
              : "没有匹配的产物记录。"}
          </Caption>
        ) : (
          <>
            {visibleItems.map((item) => (
              <ArtifactCard
                key={item.id}
                colors={colors}
                item={item}
                busy={busy}
                onlineDevice={onlineDevice}
                onInstall={onInstall}
                onReveal={onReveal}
                onPin={onPin}
                onDelete={onDelete}
                onOpenRun={onOpenRun}
              />
            ))}
            {hiddenCount > 0 ? (
              <View style={styles.actions}>
                <Button
                  colors={colors}
                  small
                  label={`显示更多（还有 ${hiddenCount} 条产物）`}
                  onPress={() => setVisibleLimit((limit) => limit + INITIAL_VISIBLE_ARTIFACTS)}
                />
              </View>
            ) : null}
          </>
        )}
      </Region>
    </View>
  );
});

const local = StyleSheet.create({
  filterBar: { padding: 8, gap: 6 },
  list: { paddingHorizontal: 8, paddingTop: 2, paddingBottom: 12, gap: 8 },
  card: { borderRadius: 6, borderWidth: 1, padding: 8, gap: 5 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  name: { fontWeight: "700", flexShrink: 1 },
});
