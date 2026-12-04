import { useSettings, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { normalizeSidebarSettings, shellSettings } from "../shared/settings";
import type { RegisteredSidebarItem, SidebarRegistry } from "./sidebar-store";

export const HOVER_OPEN_DELAY_MS = 150;
export const HOVER_CLOSE_DELAY_MS = 180;

const TRIGGER_HEIGHT_DESKTOP = 26;
const TRIGGER_HEIGHT_COMPACT = 38;
const TRIGGER_HORIZONTAL_INSET = 8;
const DROPDOWN_GAP = 4;
const VIEWPORT_MARGIN = 12;
const MIN_MENU_HEIGHT = 120;
const FALLBACK_PANEL_WIDTH = 280;

interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type OpenTrigger = "hover" | "click";

const styles = StyleSheet.create({
  root: {
    gap: 2,
  },
  hiddenKeeper: {
    display: "none",
  },
  triggerWrap: {
    marginHorizontal: TRIGGER_HORIZONTAL_INSET,
  },
  triggerButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 7,
    borderWidth: 1,
  },
  triggerLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  activeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  triggerText: {
    fontWeight: "500",
    flexShrink: 1,
  },
  modalRoot: {
    flex: 1,
  },
  dropdownBridge: {
    paddingTop: DROPDOWN_GAP,
  },
  dropdownCard: {
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 6,
    overflow: "hidden",
    elevation: 12,
    shadowColor: "#000",
    shadowOpacity: 0.24,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
  },
  dropdownList: {
    gap: 2,
  },
});

export function sortSidebarItems(
  items: readonly RegisteredSidebarItem[],
  order: readonly string[],
): RegisteredSidebarItem[] {
  if (order.length === 0) return [...items];
  const rank = new Map<string, number>();
  order.forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index);
  });
  return [...items].sort((left, right) => {
    const leftRank = rank.get(left.id);
    const rightRank = rank.get(right.id);
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    return 0;
  });
}

export function partitionSidebarItems(
  items: readonly RegisteredSidebarItem[],
  pinned: Readonly<Record<string, boolean>>,
  order: readonly string[] = [],
): { pinnedItems: RegisteredSidebarItem[]; foldedItems: RegisteredSidebarItem[] } {
  const ordered = sortSidebarItems(items, order);
  const pinnedItems: RegisteredSidebarItem[] = [];
  const foldedItems: RegisteredSidebarItem[] = [];
  for (const item of ordered) {
    if (pinned[item.id] === true) pinnedItems.push(item);
    else foldedItems.push(item);
  }
  return { pinnedItems, foldedItems };
}

export function resolveDropdownFrame(
  anchor: AnchorRect | null,
  fallbackWidth: number,
  triggerHeight: number,
  window: { width: number; height: number },
) {
  const edgeInset = TRIGGER_HORIZONTAL_INSET;
  const rawWidth = anchor && anchor.width > 0 ? anchor.width : fallbackWidth > 0 ? fallbackWidth : FALLBACK_PANEL_WIDTH;
  const maxWidth = Math.max(160, window.width - edgeInset * 2);
  const width = Math.min(rawWidth, maxWidth);
  const rawLeft = anchor ? anchor.x : edgeInset;
  const left = Math.max(edgeInset, Math.min(rawLeft, Math.max(edgeInset, window.width - width - edgeInset)));
  const top = anchor ? Math.max(edgeInset, anchor.y) : 140;
  const capHeight = anchor && anchor.height > 0 ? anchor.height : triggerHeight;
  const availableBelow = window.height - (top + capHeight + DROPDOWN_GAP) - VIEWPORT_MARGIN;
  const maxMenuHeight = Math.max(MIN_MENU_HEIGHT, availableBelow);
  return { left, top, width, capHeight, maxMenuHeight };
}

interface SidebarDrawerProps extends PluginSidebarItemProps {
  registry: SidebarRegistry;
}

export function SidebarDrawer({ registry, ...itemProps }: SidebarDrawerProps) {
  const items = useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  const settings = useSettings(shellSettings);
  const window = useWindowDimensions();

  const sidebarConfig = useMemo(
    () => normalizeSidebarSettings(settings.status === "ready" ? settings.values.sidebar : null),
    [settings],
  );
  const { pinnedItems, foldedItems } = useMemo(
    () => partitionSidebarItems(items, sidebarConfig.pinned, sidebarConfig.order),
    [items, sidebarConfig.pinned, sidebarConfig.order],
  );

  const triggerRef = useRef<View>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const openTriggerRef = useRef<OpenTrigger | null>(null);
  const suppressHoverRef = useRef(false);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [triggerHovered, setTriggerHovered] = useState(false);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);

  const activeScreenId = itemProps.currentScreen?.screenId;
  const activeFoldedItem = useMemo(() => {
    if (!activeScreenId) return undefined;
    const exact = foldedItems.find((item) => item.id === activeScreenId);
    if (exact) return exact;
    const ownerFeatureId = registry.getFeatureIdForScreen(activeScreenId);
    if (!ownerFeatureId) return undefined;
    return foldedItems.find((item) => item.featureId === ownerFeatureId);
  }, [activeScreenId, foldedItems, registry]);
  const hasActiveFolded = activeFoldedItem !== undefined;

  const triggerHeight = itemProps.layout.compact ? TRIGGER_HEIGHT_COMPACT : TRIGGER_HEIGHT_DESKTOP;
  const hoverEnabled = sidebarConfig.hoverExpand && !itemProps.layout.compact;

  const clearOpenTimer = useCallback(() => {
    if (openTimer.current !== undefined) {
      clearTimeout(openTimer.current);
      openTimer.current = undefined;
    }
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (closeTimer.current !== undefined) {
      clearTimeout(closeTimer.current);
      closeTimer.current = undefined;
    }
  }, []);

  const closeNow = useCallback((suppressHover = false) => {
    clearOpenTimer();
    clearCloseTimer();
    if (suppressHover) suppressHoverRef.current = true;
    openTriggerRef.current = null;
    setOpen(false);
    setTriggerHovered(false);
  }, [clearOpenTimer, clearCloseTimer]);

  const measureAnchor = useCallback((onMeasured?: () => void) => {
    const node = triggerRef.current;
    if (node && typeof node.measureInWindow === "function") {
      node.measureInWindow((x, y, width, height) => {
        if (width > 0 && height > 0) {
          setAnchor({ x, y, width, height });
        }
        onMeasured?.();
      });
    } else {
      onMeasured?.();
    }
  }, []);

  const openWithMeasurement = useCallback((trigger: OpenTrigger) => {
    clearOpenTimer();
    clearCloseTimer();
    suppressHoverRef.current = false;
    openTriggerRef.current = trigger;
    measureAnchor(() => setOpen(true));
  }, [clearOpenTimer, clearCloseTimer, measureAnchor]);

  const scheduleHoverOpen = useCallback(() => {
    if (!hoverEnabled || open || suppressHoverRef.current) return;
    clearOpenTimer();
    openTimer.current = setTimeout(() => {
      openTimer.current = undefined;
      openWithMeasurement("hover");
    }, HOVER_OPEN_DELAY_MS);
  }, [hoverEnabled, open, clearOpenTimer, openWithMeasurement]);

  const scheduleHoverClose = useCallback(() => {
    if (openTriggerRef.current !== "hover") return;
    clearCloseTimer();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = undefined;
      if (openTriggerRef.current === "hover") {
        openTriggerRef.current = null;
        setOpen(false);
        setTriggerHovered(false);
      }
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  useEffect(() => {
    if (foldedItems.length === 0 && open) closeNow();
  }, [foldedItems.length, open, closeNow]);

  // Re-measure anchor position when viewport dimensions change while the modal is open.
  useEffect(() => {
    if (!open) return;
    measureAnchor();
  }, [open, window.width, window.height, measureAnchor]);

  // Close reliably on Escape key or when pointer leaves the browser viewport on web.
  useEffect(() => {
    if (!open || itemProps.layout.platform !== "web") return;
    const host = globalThis as unknown as {
      addEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
      removeEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
      document?: {
        documentElement?: {
          addEventListener?: (type: string, listener: () => void) => void;
          removeEventListener?: (type: string, listener: () => void) => void;
        };
      };
    };
    const onKeyDown = (event: { key?: string }) => {
      if (event.key === "Escape") closeNow(true);
    };
    const onDocumentLeave = () => {
      scheduleHoverClose();
    };
    if (typeof host.addEventListener === "function") {
      host.addEventListener("keydown", onKeyDown);
    }
    const docEl = host.document?.documentElement;
    if (docEl && typeof docEl.addEventListener === "function") {
      docEl.addEventListener("mouseleave", onDocumentLeave);
    }
    return () => {
      host.removeEventListener?.("keydown", onKeyDown);
      docEl?.removeEventListener?.("mouseleave", onDocumentLeave);
    };
  }, [open, itemProps.layout.platform, closeNow, scheduleHoverClose]);

  useEffect(() => () => {
    clearOpenTimer();
    clearCloseTimer();
  }, [clearOpenTimer, clearCloseTimer]);

  const foldedItemProps = useMemo<PluginSidebarItemProps>(() => ({
    ...itemProps,
    openScreen(input) {
      closeNow();
      itemProps.openScreen(input);
    },
    openPopover(Content) {
      closeNow();
      itemProps.openPopover(Content);
    },
  }), [itemProps, closeNow]);

  if (items.length === 0) return null;

  const colors = itemProps.theme.colors;
  const frame = resolveDropdownFrame(anchor, measuredWidth, triggerHeight, window);
  const foldedCount = foldedItems.length;
  const triggerLabel = activeFoldedItem
    ? (open
      ? `收起 Zeonest 折叠菜单（当前：${activeFoldedItem.title}，共 ${foldedCount} 项）`
      : `展开 Zeonest 折叠菜单（当前：${activeFoldedItem.title}，共 ${foldedCount} 项）`)
    : (open
      ? `收起 Zeonest 折叠菜单（${foldedCount} 项）`
      : `展开 Zeonest 折叠菜单（${foldedCount} 项）`);
  const textStyle = {
    color: hasActiveFolded || open || triggerHovered ? colors.foreground : colors.foregroundMuted,
    fontSize: itemProps.layout.compact ? 13 : 12,
    lineHeight: itemProps.layout.compact ? 18 : 16,
  };

  return (
    <View testID="zeonest-sidebar-root" style={styles.root}>
      {pinnedItems.map((item) => (
        <View key={item.id} testID={`zeonest-sidebar-pinned-${item.id}`}>
          <item.Component {...itemProps} />
        </View>
      ))}

      {foldedCount > 0 && (
        <>
          <View
            ref={triggerRef}
            collapsable={false}
            style={styles.triggerWrap}
            onLayout={(event) => {
              const nextWidth = event.nativeEvent.layout.width;
              if (nextWidth > 0 && nextWidth !== measuredWidth) setMeasuredWidth(nextWidth);
            }}
          >
            <Pressable
              testID="zeonest-sidebar-drawer-trigger"
              accessibilityRole="button"
              accessibilityLabel={triggerLabel}
              accessibilityState={{ expanded: open, selected: hasActiveFolded }}
              hitSlop={itemProps.layout.compact ? 4 : 2}
              onPress={() => {
                if (open) closeNow(true);
                else openWithMeasurement("click");
              }}
              onHoverIn={() => {
                setTriggerHovered(true);
                scheduleHoverOpen();
              }}
              onHoverOut={() => {
                suppressHoverRef.current = false;
                setTriggerHovered(false);
                clearOpenTimer();
              }}
              style={({ pressed }) => [
                styles.triggerButton,
                {
                  height: triggerHeight,
                  backgroundColor: open || pressed || triggerHovered
                    ? colors.surface2
                    : colors.surface1,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.triggerLead}>
                {activeFoldedItem ? (
                  <>
                    <View
                      testID="zeonest-sidebar-active-dot"
                      style={[styles.activeDot, { backgroundColor: colors.accent }]}
                    />
                    <Text
                      testID="zeonest-sidebar-active-label"
                      numberOfLines={1}
                      style={[styles.triggerText, textStyle]}
                    >
                      {activeFoldedItem.title}
                    </Text>
                  </>
                ) : (
                  <Text
                    testID="zeonest-sidebar-idle-label"
                    numberOfLines={1}
                    style={[styles.triggerText, textStyle]}
                  >
                    {`更多入口 · ${foldedCount}`}
                  </Text>
                )}
              </View>
              <Icon
                name={open ? "ChevronUp" : "ChevronDown"}
                size={14}
                color={open || triggerHovered || hasActiveFolded ? colors.foreground : colors.foregroundMuted}
              />
            </Pressable>
          </View>

          {!open && (
            <View
              testID="zeonest-sidebar-folded-keeper"
              style={styles.hiddenKeeper}
              pointerEvents="none"
              aria-hidden
              importantForAccessibility="no-hide-descendants"
            >
              {foldedItems.map((item) => (
                <item.Component key={item.id} {...foldedItemProps} />
              ))}
            </View>
          )}

          {open && (
            <Modal
              visible
              transparent
              animationType="none"
              onRequestClose={() => closeNow(true)}
            >
              <View testID="zeonest-sidebar-modal-root" style={styles.modalRoot}>
                <Pressable
                  testID="zeonest-sidebar-backdrop"
                  accessibilityRole="button"
                  accessibilityLabel="关闭 Zeonest 折叠菜单"
                  style={StyleSheet.absoluteFillObject}
                  onPress={() => closeNow(false)}
                  onHoverIn={scheduleHoverClose}
                  onHoverOut={clearCloseTimer}
                />
                <View
                  testID="zeonest-sidebar-drawer-surface"
                  style={{
                    position: "absolute",
                    left: frame.left,
                    top: frame.top,
                    width: frame.width,
                  }}
                >
                  <Pressable
                    testID="zeonest-sidebar-drawer-close-trigger"
                    accessibilityRole="button"
                    accessibilityLabel={triggerLabel}
                    accessibilityState={{ expanded: true, selected: hasActiveFolded }}
                    onPress={() => closeNow(true)}
                    onHoverIn={clearCloseTimer}
                    style={({ pressed }) => [
                      styles.triggerButton,
                      {
                        height: frame.capHeight,
                        backgroundColor: pressed ? colors.surface1 : colors.surface2,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.triggerLead}>
                      {activeFoldedItem ? (
                        <>
                          <View style={[styles.activeDot, { backgroundColor: colors.accent }]} />
                          <Text numberOfLines={1} style={[styles.triggerText, textStyle]}>
                            {activeFoldedItem.title}
                          </Text>
                        </>
                      ) : (
                        <Text numberOfLines={1} style={[styles.triggerText, textStyle]}>
                          {`更多入口 · ${foldedCount}`}
                        </Text>
                      )}
                    </View>
                    <Icon name="ChevronUp" size={14} color={colors.foreground} />
                  </Pressable>
                  <View testID="zeonest-sidebar-drawer-bridge" style={styles.dropdownBridge}>
                    <View
                      testID="zeonest-sidebar-drawer-menu"
                      style={[
                        styles.dropdownCard,
                        {
                          maxHeight: frame.maxMenuHeight,
                          backgroundColor: colors.surface0,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <ScrollView
                        testID="zeonest-sidebar-drawer-scroll"
                        bounces={false}
                        keyboardShouldPersistTaps="handled"
                      >
                        <View style={styles.dropdownList}>
                          {foldedItems.map((item) => (
                            <View key={item.id} testID={`zeonest-sidebar-folded-${item.id}`}>
                              <item.Component {...foldedItemProps} />
                            </View>
                          ))}
                        </View>
                      </ScrollView>
                    </View>
                  </View>
                </View>
              </View>
            </Modal>
          )}
        </>
      )}
    </View>
  );
}
