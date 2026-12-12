import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView as NativeScrollView } from "react-native";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  clearLogcatRpc,
  listProcessesRpc,
  logcatSubscription,
  type LogcatBuffer,
  type LogcatColorScheme,
  type LogcatEntry,
  type LogcatPreset,
  type LogcatStyle,
  type LogLevel,
} from "../shared/contracts";
import {
  applyDensityPreset,
  findMatchingEntryIndices,
  formatEntryTimestamp,
  formatLogcatEntryText,
  matchesLogcatEntry,
  parseLogcatQuery,
  splitHighlightSpans,
  tagHashColor,
} from "../shared/logcat";
import {
  ActionButton,
  canUseBrowserFileIO,
  Chip,
  EmptyCard,
  errorMessage,
  isDarkColor,
  MONO_FONT,
  NoticeBanner,
  StatusBadge,
  triggerBrowserTextDownload,
  type Colors,
} from "./ui";

const MAX_BUFFER_ENTRIES = 10_000;
const INITIAL_WINDOW_SIZE = 320;
const WINDOW_STEP = 320;
const ALL_LEVELS: readonly LogLevel[] = ["V", "D", "I", "W", "E", "A"];
const ALL_BUFFERS: readonly { id: LogcatBuffer; label: string }[] = [
  { id: "main", label: "main" },
  { id: "system", label: "system" },
  { id: "crash", label: "crash" },
  { id: "events", label: "events" },
];

interface LevelVisual {
  badgeBg: string;
  badgeFg: string;
  textColor: string;
  rowBg?: string;
}

function getLevelVisual(level: LogLevel, scheme: LogcatColorScheme, dark: boolean, colors: Colors): LevelVisual {
  if (scheme === "minimal") {
    const map: Record<LogLevel, { badgeBg: string; badgeFg: string; text: string }> = {
      V: { badgeBg: dark ? "#3f3f46" : "#e4e4e7", badgeFg: dark ? "#d4d4d8" : "#52525b", text: colors.foregroundMuted },
      D: { badgeBg: dark ? "#1e3a5f" : "#dbeafe", badgeFg: dark ? "#93c5fd" : "#1d4ed8", text: colors.foreground },
      I: { badgeBg: dark ? "#14532d" : "#dcfce7", badgeFg: dark ? "#86efac" : "#15803d", text: colors.foreground },
      W: { badgeBg: dark ? "#713f12" : "#fef3c7", badgeFg: dark ? "#fde047" : "#a16207", text: colors.foreground },
      E: { badgeBg: dark ? "#7f1d1d" : "#fee2e2", badgeFg: dark ? "#fca5a5" : "#b91c1c", text: colors.statusDanger },
      A: { badgeBg: dark ? "#881337" : "#ffe4e6", badgeFg: dark ? "#fda4af" : "#9f1239", text: colors.statusDanger },
    };
    const m = map[level];
    return { badgeBg: m.badgeBg, badgeFg: m.badgeFg, textColor: m.text };
  }

  if (scheme === "high-contrast") {
    const map: Record<LogLevel, LevelVisual> = {
      V: { badgeBg: "#64748b", badgeFg: "#ffffff", textColor: dark ? "#cbd5e1" : "#475569" },
      D: { badgeBg: "#2563eb", badgeFg: "#ffffff", textColor: dark ? "#93c5fd" : "#1d4ed8", rowBg: dark ? "#1e3a8a22" : "#dbeafe44" },
      I: { badgeBg: "#16a34a", badgeFg: "#ffffff", textColor: dark ? "#86efac" : "#15803d" },
      W: { badgeBg: "#d97706", badgeFg: "#ffffff", textColor: dark ? "#fcd34d" : "#92400e", rowBg: dark ? "#78350f33" : "#fef3c766" },
      E: { badgeBg: "#dc2626", badgeFg: "#ffffff", textColor: dark ? "#fca5a5" : "#b91c1c", rowBg: dark ? "#7f1d1d3b" : "#fee2e277" },
      A: { badgeBg: "#be123c", badgeFg: "#ffffff", textColor: dark ? "#fda4af" : "#9f1239", rowBg: dark ? "#88133744" : "#ffe4e688" },
    };
    return map[level];
  }

  // Default: Android Studio classic palette
  const studioDark: Record<LogLevel, LevelVisual> = {
    V: { badgeBg: "#4b5563", badgeFg: "#e5e7eb", textColor: "#a1a1aa" },
    D: { badgeBg: "#1d4ed8", badgeFg: "#eff6ff", textColor: "#93c5fd" },
    I: { badgeBg: "#15803d", badgeFg: "#f0fdf4", textColor: "#e4e4e7" },
    W: { badgeBg: "#b45309", badgeFg: "#fffbeb", textColor: "#fbbf24", rowBg: "#78350f1e" },
    E: { badgeBg: "#b91c1c", badgeFg: "#fef2f2", textColor: "#f87171", rowBg: "#7f1d1d24" },
    A: { badgeBg: "#9f1239", badgeFg: "#fff1f2", textColor: "#fb7185", rowBg: "#8813372c" },
  };
  const studioLight: Record<LogLevel, LevelVisual> = {
    V: { badgeBg: "#d4d4d8", badgeFg: "#3f3f46", textColor: "#52525b" },
    D: { badgeBg: "#2563eb", badgeFg: "#ffffff", textColor: "#1d4ed8" },
    I: { badgeBg: "#16a34a", badgeFg: "#ffffff", textColor: "#18181b" },
    W: { badgeBg: "#d97706", badgeFg: "#ffffff", textColor: "#92400e", rowBg: "#fef3c755" },
    E: { badgeBg: "#dc2626", badgeFg: "#ffffff", textColor: "#b91c1c", rowBg: "#fee2e255" },
    A: { badgeBg: "#be123c", badgeFg: "#ffffff", textColor: "#9f1239", rowBg: "#ffe4e666" },
  };
  return dark ? studioDark[level] : studioLight[level];
}

function lineVerticalPadding(spacing: LogcatStyle["lineSpacing"]): number {
  if (spacing === "tight") return 1;
  if (spacing === "relaxed") return 5;
  return 3;
}

const HighlightedText = memo(function HighlightedText({
  text,
  search,
  regex,
  caseSensitive,
  color,
  highlightBg,
  highlightFg,
  fontSize,
  lineHeight,
  numberOfLines,
}: {
  text: string;
  search: string;
  regex: boolean;
  caseSensitive: boolean;
  color: string;
  highlightBg: string;
  highlightFg: string;
  fontSize: number;
  lineHeight: number;
  numberOfLines?: number;
}) {
  const spans = useMemo(
    () => (search.trim() ? splitHighlightSpans(text, search, { regex, caseSensitive }) : null),
    [text, search, regex, caseSensitive],
  );

  if (!spans) {
    return (
      <Text
        numberOfLines={numberOfLines}
        selectable
        style={[styles.monoText, { color, fontSize, lineHeight }]}
      >
        {text}
      </Text>
    );
  }

  return (
    <Text numberOfLines={numberOfLines} selectable style={[styles.monoText, { color, fontSize, lineHeight }]}>
      {spans.map((span, idx) =>
        span.matched ? (
          <Text key={idx} style={{ backgroundColor: highlightBg, color: highlightFg, fontWeight: "700" }}>
            {span.text}
          </Text>
        ) : (
          <Text key={idx}>{span.text}</Text>
        ),
      )}
    </Text>
  );
});

const LogcatRow = memo(function LogcatRow({
  entry,
  index,
  style,
  colors,
  dark,
  compact,
  search,
  searchRegex,
  searchCase,
  isCurrentMatch,
  selected,
  onSelect,
}: {
  entry: LogcatEntry;
  index: number;
  style: LogcatStyle;
  colors: Colors;
  dark: boolean;
  compact: boolean;
  search: string;
  searchRegex: boolean;
  searchCase: boolean;
  isCurrentMatch: boolean;
  selected: boolean;
  onSelect(entry: LogcatEntry): void;
}) {
  const visual = getLevelVisual(entry.level, style.colorScheme, dark, colors);
  const lineHeight = Math.round(style.fontSize * 1.45);
  const padV = lineVerticalPadding(style.lineSpacing);
  const ts = formatEntryTimestamp(entry.timestamp, style.showTimestamp);
  const tagColor = style.colorizeTags && entry.tag ? tagHashColor(entry.tag, dark) : colors.foregroundMuted;

  let rowBg = visual.rowBg;
  if (isCurrentMatch) rowBg = `${colors.accent}2e`;
  else if (selected) rowBg = `${colors.accent}1c`;

  if (compact) {
    return (
      <Pressable
        onPress={() => onSelect(entry)}
        style={[
          styles.compactLogRow,
          {
            paddingVertical: padV + 3,
            backgroundColor: rowBg,
            borderBottomColor: colors.border,
            borderLeftColor: isCurrentMatch ? colors.accent : "transparent",
          },
        ]}
      >
        <View style={styles.compactMetaLine}>
          {style.showLevelBadge ? (
            <View style={[styles.levelBadge, { backgroundColor: visual.badgeBg, marginTop: 0 }]}>
              <Text style={[styles.levelBadgeText, { color: visual.badgeFg, fontSize: Math.max(9, style.fontSize - 2) }]}>
                {entry.level}
              </Text>
            </View>
          ) : null}
          {style.showTag && entry.tag ? (
            <Text numberOfLines={1} style={[styles.monoText, { color: tagColor, fontSize: style.fontSize - 1, fontWeight: "600", flexShrink: 1 }]}>
              {entry.tag}
            </Text>
          ) : null}
          {ts ? (
            <Text numberOfLines={1} style={[styles.monoText, { color: colors.foregroundMuted, fontSize: style.fontSize - 2, marginLeft: "auto" }]}>
              {ts}
            </Text>
          ) : null}
        </View>
        <HighlightedText
          text={entry.message}
          search={search}
          regex={searchRegex}
          caseSensitive={searchCase}
          color={visual.textColor}
          highlightBg={dark ? "#facc15" : "#fde047"}
          highlightFg="#18181b"
          fontSize={style.fontSize}
          lineHeight={lineHeight}
        />
      </Pressable>
    );
  }

  return (
    <Pressable
      onPress={() => onSelect(entry)}
      style={[
        styles.logRow,
        {
          paddingVertical: padV,
          backgroundColor: rowBg,
          borderLeftColor: isCurrentMatch ? colors.accent : "transparent",
        },
      ]}
    >
      {style.showLineNumbers ? (
        <Text style={[styles.metaCol, styles.lineNumCol, { color: colors.foregroundMuted, fontSize: style.fontSize - 1, lineHeight }]}>
          {index + 1}
        </Text>
      ) : null}
      {ts ? (
        <Text
          numberOfLines={1}
          style={[
            styles.metaCol,
            { color: colors.foregroundMuted, fontSize: style.fontSize - 1, lineHeight, width: style.showTimestamp === "full" ? 132 : 88 },
          ]}
        >
          {ts}
        </Text>
      ) : null}
      {style.showPidTid ? (
        <Text
          numberOfLines={1}
          style={[styles.metaCol, { color: colors.foregroundMuted, fontSize: style.fontSize - 1, lineHeight, width: 82 }]}
        >
          {entry.pid > 0 ? `${entry.pid}-${entry.tid}` : ""}
        </Text>
      ) : null}
      {style.showPackage ? (
        <Text
          numberOfLines={1}
          style={[styles.metaCol, { color: colors.foregroundMuted, fontSize: style.fontSize - 1, lineHeight, width: 146 }]}
        >
          {entry.packageName || ""}
        </Text>
      ) : null}
      {style.showTag ? (
        <Text
          numberOfLines={1}
          style={[styles.metaCol, { color: tagColor, fontSize: style.fontSize, lineHeight, width: 136, fontWeight: "600" }]}
        >
          {entry.tag}
        </Text>
      ) : null}
      {style.showLevelBadge ? (
        <View style={[styles.levelBadge, { backgroundColor: visual.badgeBg }]}>
          <Text style={[styles.levelBadgeText, { color: visual.badgeFg, fontSize: Math.max(9, style.fontSize - 2) }]}>
            {entry.level}
          </Text>
        </View>
      ) : null}
      <View style={styles.msgCol}>
        <HighlightedText
          text={entry.message}
          search={search}
          regex={searchRegex}
          caseSensitive={searchCase}
          color={visual.textColor}
          highlightBg={dark ? "#facc15" : "#fde047"}
          highlightFg="#18181b"
          fontSize={style.fontSize}
          lineHeight={lineHeight}
          numberOfLines={style.softWrap ? undefined : 1}
        />
      </View>
    </Pressable>
  );
});

export interface LogcatViewProps {
  serial: string;
  colors: Colors;
  compact: boolean;
  styleConfig: LogcatStyle;
  presets: readonly LogcatPreset[];
  onStyleChange(next: LogcatStyle): void;
  onPresetsChange(next: LogcatPreset[]): void;
}

export function LogcatView({
  serial,
  colors,
  compact,
  styleConfig,
  presets,
  onStyleChange,
  onPresetsChange,
}: LogcatViewProps) {
  const toast = useToast();
  const dark = useMemo(() => isDarkColor(colors.surface0), [colors.surface0]);
  const clearLogcat = useRpc(clearLogcatRpc);
  const fetchProcesses = useRpc(listProcessesRpc);

  const [buffers, setBuffers] = useState<LogcatBuffer[]>(["main", "system", "crash"]);
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [entries, setEntries] = useState<LogcatEntry[]>([]);
  const pausedQueueRef = useRef<LogcatEntry[]>([]);
  const [pausedCount, setPausedCount] = useState(0);
  const [processMap, setProcessMap] = useState<Record<string, string>>({});
  const [streamError, setStreamError] = useState("");
  const [connected, setConnected] = useState(false);

  // Query & filters
  const [queryText, setQueryText] = useState("");
  const [queryRegex, setQueryRegex] = useState(false);
  const [queryCase, setQueryCase] = useState(false);
  const [enabledLevels, setEnabledLevels] = useState<Set<LogLevel>>(() => new Set(ALL_LEVELS));
  const [selectedPackage, setSelectedPackage] = useState("");

  // In-view search
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchCase, setSearchCase] = useState(false);
  const [matchCursor, setMatchCursor] = useState(0);

  // Modals & selection
  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [pkgModalOpen, setPkgModalOpen] = useState(false);
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState("");
  const [selectedEntry, setSelectedEntry] = useState<LogcatEntry | null>(null);
  const [windowSize, setWindowSize] = useState(INITIAL_WINDOW_SIZE);

  const scrollRef = useRef<NativeScrollView | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const fetchProcessesRef = useRef(fetchProcesses);
  fetchProcessesRef.current = fetchProcesses;

  // Reset buffers when device or buffers change
  useEffect(() => {
    setEntries([]);
    pausedQueueRef.current = [];
    setPausedCount(0);
    setSelectedEntry(null);
    setStreamError("");
    setConnected(false);
    setWindowSize(INITIAL_WINDOW_SIZE);
    void fetchProcessesRef.current({ serial })
      .then((res) => {
        const next: Record<string, string> = {};
        for (const p of res.processes) next[String(p.pid)] = p.name;
        setProcessMap(next);
      })
      .catch(() => {});
  }, [serial, buffers, streamEpoch]);

  const subInput = useMemo(
    () => ({ serial, buffers, sinceTail: 500 }),
    [serial, buffers, streamEpoch],
  );

  const subState = useSubscription(logcatSubscription, subInput, (ev) => {
    if (ev.kind === "status") {
      if (ev.state === "connected") {
        setConnected(true);
        setStreamError("");
      } else if (ev.state === "error") {
        setStreamError(ev.message || "Logcat 流中断");
      }
      return;
    }
    if (ev.processes) {
      setProcessMap((prev) => ({ ...prev, ...ev.processes }));
    }
    if (ev.entries.length === 0) return;

    if (pausedRef.current) {
      const nextQueue = pausedQueueRef.current.concat(ev.entries);
      pausedQueueRef.current =
        nextQueue.length > MAX_BUFFER_ENTRIES ? nextQueue.slice(-MAX_BUFFER_ENTRIES) : nextQueue;
      setPausedCount(pausedQueueRef.current.length);
      return;
    }

    setEntries((prev) => {
      const merged = prev.concat(ev.entries);
      return merged.length > MAX_BUFFER_ENTRIES ? merged.slice(-MAX_BUFFER_ENTRIES) : merged;
    });
  });

  const handleTogglePause = useCallback(() => {
    setPaused((prev) => {
      if (prev && pausedQueueRef.current.length > 0) {
        const queued = pausedQueueRef.current;
        pausedQueueRef.current = [];
        setPausedCount(0);
        setEntries((cur) => {
          const merged = cur.concat(queued);
          return merged.length > MAX_BUFFER_ENTRIES ? merged.slice(-MAX_BUFFER_ENTRIES) : merged;
        });
      }
      return !prev;
    });
  }, []);

  const enrichedEntries = useMemo(() => {
    if (Object.keys(processMap).length === 0) return entries;
    return entries.map((e) => {
      if (e.packageName) return e;
      const resolved = processMap[String(e.pid)];
      return resolved ? { ...e, packageName: resolved } : e;
    });
  }, [entries, processMap]);

  const parsedQuery = useMemo(
    () => parseLogcatQuery(queryText, { caseSensitive: queryCase, defaultRegex: queryRegex }),
    [queryText, queryCase, queryRegex],
  );

  const filteredEntries = useMemo(
    () =>
      enrichedEntries.filter((entry) =>
        matchesLogcatEntry(entry, parsedQuery, {
          enabledLevels,
          selectedPackage: selectedPackage || undefined,
          caseSensitive: queryCase,
        }),
      ),
    [enrichedEntries, parsedQuery, enabledLevels, selectedPackage, queryCase],
  );

  const visibleEntries = useMemo(() => {
    if (filteredEntries.length <= windowSize) return filteredEntries;
    return filteredEntries.slice(filteredEntries.length - windowSize);
  }, [filteredEntries, windowSize]);

  const hiddenEarlierCount = Math.max(0, filteredEntries.length - visibleEntries.length);

  const searchResult = useMemo(
    () =>
      searchOpen && searchText.trim()
        ? findMatchingEntryIndices(visibleEntries, searchText, {
            regex: searchRegex,
            caseSensitive: searchCase,
          })
        : { indices: [] as number[] },
    [searchOpen, searchText, visibleEntries, searchRegex, searchCase],
  );

  const activeMatchVisibleIdx =
    searchResult.indices.length > 0
      ? searchResult.indices[matchCursor % searchResult.indices.length]
      : undefined;

  useEffect(() => {
    setMatchCursor(0);
  }, [searchText, searchRegex, searchCase]);

  useEffect(() => {
    if (!autoScroll || paused || visibleEntries.length === 0) return;
    scrollRef.current?.scrollToEnd({ animated: false });
  }, [visibleEntries.length, autoScroll, paused]);

  const handleScroll = useCallback((ev: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = ev.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    if (distanceFromBottom > 48) {
      setAutoScroll(false);
    } else if (distanceFromBottom <= 16) {
      setAutoScroll(true);
    }
  }, []);

  const toggleLevel = useCallback((level: LogLevel) => {
    setEnabledLevels((prev) => {
      const next = new Set(prev);
      if (next.has(level)) {
        if (next.size > 1) next.delete(level);
      } else {
        next.add(level);
      }
      return next;
    });
  }, []);

  const toggleBuffer = useCallback((buf: LogcatBuffer) => {
    setBuffers((prev) => {
      if (prev.includes(buf)) {
        return prev.length > 1 ? prev.filter((b) => b !== buf) : prev;
      }
      return [...prev, buf];
    });
  }, []);

  const handleClearDevice = useCallback(async () => {
    try {
      await clearLogcat({ serial, buffers });
      setEntries([]);
      pausedQueueRef.current = [];
      setPausedCount(0);
      setSelectedEntry(null);
      toast.show("已清空设备 Logcat 缓冲区", { variant: "success" });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, [clearLogcat, serial, buffers, toast]);

  const handleExportLogs = useCallback(async () => {
    const content = filteredEntries.map((e) => formatLogcatEntryText(e, styleConfig)).join("\n");
    if (!content) {
      toast.show("当前无筛选日志可导出", { variant: "info" });
      return;
    }
    const fileName = `logcat-${serial.replace(/[^A-Za-z0-9_-]/gu, "_")}.log`;
    if (canUseBrowserFileIO() && triggerBrowserTextDownload(fileName, content)) {
      toast.show(`已导出 ${String(filteredEntries.length)} 条日志`, { variant: "success" });
      return;
    }
    try {
      await copyText(content);
      toast.show(`已复制 ${String(filteredEntries.length)} 条日志到剪贴板`, { variant: "success" });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, [filteredEntries, styleConfig, serial, toast]);

  const handleSavePreset = useCallback(() => {
    const name = presetNameInput.trim();
    if (!name) return;
    const next: LogcatPreset[] = [
      ...presets.filter((p) => p.name !== name),
      { id: `preset-${Date.now()}`, name, query: queryText.trim() },
    ].slice(-24);
    onPresetsChange(next);
    setPresetNameInput("");
    setPresetModalOpen(false);
    toast.show(`已保存筛选预设「${name}」`, { variant: "success" });
  }, [presetNameInput, presets, queryText, onPresetsChange, toast]);

  const uniquePackages = useMemo(() => {
    const set = new Set<string>();
    for (const pkg of Object.values(processMap)) {
      if (pkg && !pkg.startsWith("[")) set.add(pkg);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [processMap]);

  const effectiveError = streamError || (subState.status === "error" ? errorMessage(subState.error) : "");

  return (
    <View style={styles.root}>
      {/* Row 1: Android Studio structured query bar + level pills */}
      <View style={[styles.toolbarRow, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={[styles.queryBox, { backgroundColor: colors.surface0, borderColor: parsedQuery.regexError ? colors.statusDanger : colors.border }]}>
          <Icon name="Filter" size={13} color={colors.foregroundMuted} />
          <TextInput
            value={queryText}
            onChangeText={setQueryText}
            placeholder="筛选: package: tag: level:warn pid: -排除 tag~:正则"
            placeholderTextColor={colors.foregroundMuted}
            style={[styles.queryInput, { color: colors.foreground }]}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {queryText ? (
            <Pressable onPress={() => setQueryText("")} accessibilityLabel="清除筛选">
              <Icon name="X" size={13} color={colors.foregroundMuted} />
            </Pressable>
          ) : null}
          <ActionButton
            colors={colors}
            small
            label="Aa"
            active={queryCase}
            title="区分大小写"
            onPress={() => setQueryCase((v) => !v)}
          />
          <ActionButton
            colors={colors}
            small
            label=".*"
            active={queryRegex}
            title="正则模式"
            onPress={() => setQueryRegex((v) => !v)}
          />
          <ActionButton
            colors={colors}
            small
            icon="BookmarkPlus"
            title="保存为筛选预设"
            disabled={!queryText.trim()}
            onPress={() => {
              setPresetNameInput("");
              setPresetModalOpen(true);
            }}
          />
        </View>

        <View style={styles.levelGroup}>
          {ALL_LEVELS.map((lvl) => {
            const active = enabledLevels.has(lvl);
            const vis = getLevelVisual(lvl, styleConfig.colorScheme, dark, colors);
            return (
              <Pressable
                key={lvl}
                onPress={() => toggleLevel(lvl)}
                accessibilityLabel={`切换级别 ${lvl}`}
                style={[
                  styles.levelPill,
                  {
                    backgroundColor: active ? vis.badgeBg : colors.surface0,
                    borderColor: active ? vis.badgeBg : colors.border,
                    opacity: active ? 1 : 0.5,
                  },
                ]}
              >
                <Text style={[styles.levelPillText, { color: active ? vis.badgeFg : colors.foregroundMuted }]}>
                  {lvl}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Row 2: Controls, Process Picker, Presets & Style */}
      <View style={[styles.toolbarRow, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={styles.controlCluster}>
          <ActionButton
            colors={colors}
            small
            icon={paused ? "Play" : "Pause"}
            label={paused ? (pausedCount > 0 ? `继续 (+${pausedCount})` : "继续") : "暂停"}
            active={paused}
            onPress={handleTogglePause}
          />
          <ActionButton
            colors={colors}
            small
            icon="Trash2"
            label={compact ? undefined : "清空缓冲"}
            title="清空设备 Logcat 缓冲区 (adb logcat -c)"
            onPress={() => void handleClearDevice()}
          />
          <ActionButton
            colors={colors}
            small
            icon="Search"
            label={compact ? undefined : "页内搜索"}
            active={searchOpen}
            onPress={() => setSearchOpen((v) => !v)}
          />
          <ActionButton
            colors={colors}
            small
            icon="WrapText"
            active={styleConfig.softWrap}
            title="自动折行"
            onPress={() => onStyleChange({ ...styleConfig, softWrap: !styleConfig.softWrap })}
          />
          <ActionButton
            colors={colors}
            small
            icon="ArrowDownToLine"
            active={autoScroll}
            title="自动滚动到底部"
            onPress={() => {
              setAutoScroll(true);
              scrollRef.current?.scrollToEnd({ animated: true });
            }}
          />
          <ActionButton
            colors={colors}
            small
            icon="Palette"
            label={compact ? undefined : "样式"}
            title="调整 Logcat 显示列、字号与配色样式"
            onPress={() => setStyleModalOpen(true)}
          />
          <ActionButton
            colors={colors}
            small
            icon="Download"
            label={compact ? undefined : "导出"}
            title="导出或复制当前筛选日志"
            onPress={() => void handleExportLogs()}
          />
        </View>

        <View style={styles.controlCluster}>
          <Chip
            colors={colors}
            small
            icon="Package"
            active={Boolean(selectedPackage)}
            label={selectedPackage || "全部进程"}
            onPress={() => setPkgModalOpen(true)}
          />
          {!compact
            ? ALL_BUFFERS.map((b) => (
                <Chip
                  key={b.id}
                  colors={colors}
                  small
                  label={b.label}
                  active={buffers.includes(b.id)}
                  onPress={() => toggleBuffer(b.id)}
                />
              ))
            : null}
          <StatusBadge
            colors={colors}
            tone={effectiveError ? "danger" : connected ? "success" : "warning"}
            label={`${filteredEntries.length}/${entries.length}`}
          />
        </View>
      </View>

      {/* Saved filter presets strip */}
      {presets.length > 0 ? (
        <View style={[styles.presetStrip, { backgroundColor: colors.surface0, borderBottomColor: colors.border }]}>
          <Text style={[styles.presetLabel, { color: colors.foregroundMuted }]}>预设：</Text>
          {presets.map((p) => (
            <View key={p.id} style={[styles.presetChipWrap, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
              <Pressable onPress={() => setQueryText(p.query)} style={styles.presetChipBtn}>
                <Text style={[styles.presetChipText, { color: colors.foreground }]}>{p.name}</Text>
              </Pressable>
              <Pressable
                onPress={() => onPresetsChange(presets.filter((item) => item.id !== p.id))}
                accessibilityLabel={`删除预设 ${p.name}`}
              >
                <Icon name="X" size={11} color={colors.foregroundMuted} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {/* Inline Find-in-Logcat search bar */}
      {searchOpen ? (
        <View style={[styles.searchBar, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
          <Icon name="Search" size={13} color={colors.foregroundMuted} />
          <TextInput
            value={searchText}
            onChangeText={setSearchText}
            placeholder="在当前日志中查找并高亮…"
            placeholderTextColor={colors.foregroundMuted}
            style={[styles.queryInput, { color: colors.foreground }]}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <ActionButton colors={colors} small label="Aa" active={searchCase} onPress={() => setSearchCase((v) => !v)} />
          <ActionButton colors={colors} small label=".*" active={searchRegex} onPress={() => setSearchRegex((v) => !v)} />
          <Text style={[styles.matchCount, { color: searchResult.regexError ? colors.statusDanger : colors.foregroundMuted }]}>
            {searchResult.regexError
              ? "正则无效"
              : searchResult.indices.length > 0
                ? `${(matchCursor % searchResult.indices.length) + 1} / ${searchResult.indices.length}`
                : "0 / 0"}
          </Text>
          <ActionButton
            colors={colors}
            small
            icon="ChevronUp"
            disabled={searchResult.indices.length === 0}
            onPress={() =>
              setMatchCursor((c) => (c - 1 + searchResult.indices.length) % searchResult.indices.length)
            }
          />
          <ActionButton
            colors={colors}
            small
            icon="ChevronDown"
            disabled={searchResult.indices.length === 0}
            onPress={() => setMatchCursor((c) => (c + 1) % searchResult.indices.length)}
          />
          <ActionButton colors={colors} small icon="X" onPress={() => setSearchOpen(false)} />
        </View>
      ) : null}

      {/* Error / Regex warning banners */}
      {parsedQuery.regexError ? (
        <View style={styles.bannerPad}>
          <NoticeBanner colors={colors} tone="danger" message={`筛选正则表达式无效：${parsedQuery.regexError}`} />
        </View>
      ) : null}
      {effectiveError ? (
        <View style={styles.bannerPad}>
          <NoticeBanner
            colors={colors}
            tone="danger"
            message={effectiveError}
            action={
              <ActionButton
                colors={colors}
                small
                icon="RefreshCw"
                label="重连"
                onPress={() => setStreamEpoch((n) => n + 1)}
              />
            }
          />
        </View>
      ) : null}

      {/* Main Logcat viewport */}
      <View style={[styles.viewport, { backgroundColor: colors.surface0 }]}>
        {visibleEntries.length === 0 ? (
          <EmptyCard
            colors={colors}
            icon="ScrollText"
            title={entries.length === 0 ? "等待 Logcat 日志输出…" : "没有匹配的日志行"}
            description={
              entries.length === 0
                ? "已连接到设备 Logcat 流，设备产生日志后将实时微批呈现。"
                : "尝试放宽筛选关键词、日志级别或清空进程筛选。"
            }
            actions={
              entries.length > 0 ? (
                <ActionButton
                  colors={colors}
                  small
                  label="重置全部筛选"
                  onPress={() => {
                    setQueryText("");
                    setSelectedPackage("");
                    setEnabledLevels(new Set(ALL_LEVELS));
                  }}
                />
              ) : undefined
            }
          />
        ) : (
          <ScrollView
            ref={scrollRef}
            onScroll={handleScroll}
            scrollEventThrottle={120}
            style={styles.logScroll}
            contentContainerStyle={styles.logScrollContent}
          >
            {hiddenEarlierCount > 0 ? (
              <Pressable
                onPress={() => setWindowSize((w) => w + WINDOW_STEP)}
                style={[styles.loadMoreBar, { backgroundColor: colors.surface1, borderColor: colors.border }]}
              >
                <Text style={[styles.loadMoreText, { color: colors.accent }]}>
                  加载更早日志（还有 {hiddenEarlierCount} 条未挂载）
                </Text>
              </Pressable>
            ) : null}

            {visibleEntries.map((entry, idx) => (
              <LogcatRow
                key={entry.id}
                entry={entry}
                index={hiddenEarlierCount + idx}
                style={styleConfig}
                colors={colors}
                dark={dark}
                compact={compact}
                search={searchOpen ? searchText : ""}
                searchRegex={searchRegex}
                searchCase={searchCase}
                isCurrentMatch={activeMatchVisibleIdx === idx}
                selected={selectedEntry?.id === entry.id}
                onSelect={(e) => setSelectedEntry((prev) => (prev?.id === e.id ? null : e))}
              />
            ))}
          </ScrollView>
        )}

        {!autoScroll && visibleEntries.length > 0 ? (
          <View style={styles.floatingBottom}>
            <ActionButton
              colors={colors}
              primary
              small
              icon="ArrowDown"
              label="回到底部"
              onPress={() => {
                setAutoScroll(true);
                scrollRef.current?.scrollToEnd({ animated: true });
              }}
            />
          </View>
        ) : null}
      </View>

      {/* Selected entry inspector footer */}
      {selectedEntry ? (
        <View style={[styles.detailFooter, { backgroundColor: colors.surface1, borderTopColor: colors.border }]}>
          <View style={styles.detailHeader}>
            <Text numberOfLines={1} style={[styles.detailMeta, { color: colors.foregroundMuted }]}>
              {selectedEntry.timestamp} · PID {selectedEntry.pid}/{selectedEntry.tid}
              {selectedEntry.packageName ? ` · ${selectedEntry.packageName}` : ""} · Tag: {selectedEntry.tag || "(空)"}
            </Text>
            <View style={styles.detailActions}>
              {selectedEntry.tag ? (
                <>
                  <ActionButton
                    colors={colors}
                    small
                    label="仅看此 Tag"
                    onPress={() => setQueryText(`tag:${selectedEntry.tag}`)}
                  />
                  <ActionButton
                    colors={colors}
                    small
                    label="排除 Tag"
                    onPress={() => setQueryText((prev) => `${prev} -tag:${selectedEntry.tag}`.trim())}
                  />
                </>
              ) : null}
              {selectedEntry.packageName ? (
                <ActionButton
                  colors={colors}
                  small
                  label="仅看此包"
                  onPress={() => setSelectedPackage(selectedEntry.packageName || "")}
                />
              ) : null}
              <ActionButton
                colors={colors}
                small
                icon="Copy"
                label="复制"
                onPress={() => {
                  void copyText(selectedEntry.raw).then(() => toast.show("已复制原始日志行", { variant: "success" }));
                }}
              />
              <ActionButton colors={colors} small icon="X" onPress={() => setSelectedEntry(null)} />
            </View>
          </View>
          <ScrollView style={styles.detailMsgScroll}>
            <Text selectable style={[styles.monoText, { color: colors.foreground, fontSize: styleConfig.fontSize }]}>
              {selectedEntry.message}
            </Text>
          </ScrollView>
        </View>
      ) : null}

      {/* Formatting / Style Customization Modal */}
      {styleModalOpen ? (
        <Modal open title="Logcat 样式与显示列设置" onOpenChange={setStyleModalOpen}>
          <Modal.Content>
            <View style={styles.modalSection}>
              <Text style={[styles.modalSectionTitle, { color: colors.foreground }]}>视图密度预设</Text>
              <View style={styles.modalRow}>
                {(
                  [
                    { id: "standard", label: "Standard（标准全列）" },
                    { id: "compact", label: "Compact（紧凑精简）" },
                    { id: "custom", label: "Custom（自定义）" },
                  ] as const
                ).map((item) => (
                  <Chip
                    key={item.id}
                    colors={colors}
                    label={item.label}
                    active={styleConfig.density === item.id}
                    onPress={() => onStyleChange(applyDensityPreset(styleConfig, item.id))}
                  />
                ))}
              </View>
            </View>

            <View style={styles.modalSection}>
              <Text style={[styles.modalSectionTitle, { color: colors.foreground }]}>配色方案</Text>
              <View style={styles.modalRow}>
                {(
                  [
                    { id: "android-studio", label: "Android Studio 经典" },
                    { id: "high-contrast", label: "高对比度" },
                    { id: "minimal", label: "极简柔和" },
                  ] as const
                ).map((item) => (
                  <Chip
                    key={item.id}
                    colors={colors}
                    label={item.label}
                    active={styleConfig.colorScheme === item.id}
                    onPress={() => onStyleChange({ ...styleConfig, colorScheme: item.id })}
                  />
                ))}
              </View>
            </View>

            <View style={styles.modalSection}>
              <Text style={[styles.modalSectionTitle, { color: colors.foreground }]}>
                字号（{styleConfig.fontSize}px）与行距
              </Text>
              <View style={styles.modalRow}>
                <ActionButton
                  colors={colors}
                  small
                  icon="Minus"
                  disabled={styleConfig.fontSize <= 10}
                  onPress={() => onStyleChange({ ...styleConfig, fontSize: Math.max(10, styleConfig.fontSize - 1) })}
                />
                <Text style={[styles.fontSizeReadout, { color: colors.foreground }]}>{styleConfig.fontSize}px</Text>
                <ActionButton
                  colors={colors}
                  small
                  icon="Plus"
                  disabled={styleConfig.fontSize >= 18}
                  onPress={() => onStyleChange({ ...styleConfig, fontSize: Math.min(18, styleConfig.fontSize + 1) })}
                />
                <View style={{ width: 12 }} />
                {(
                  [
                    { id: "tight", label: "紧凑" },
                    { id: "normal", label: "适中" },
                    { id: "relaxed", label: "宽松" },
                  ] as const
                ).map((sp) => (
                  <Chip
                    key={sp.id}
                    colors={colors}
                    small
                    label={sp.label}
                    active={styleConfig.lineSpacing === sp.id}
                    onPress={() => onStyleChange({ ...styleConfig, lineSpacing: sp.id })}
                  />
                ))}
              </View>
            </View>

            <View style={styles.modalSection}>
              <Text style={[styles.modalSectionTitle, { color: colors.foreground }]}>时间戳格式</Text>
              <View style={styles.modalRow}>
                {(
                  [
                    { id: "full", label: "日期+时间" },
                    { id: "time", label: "仅时间" },
                    { id: "off", label: "隐藏" },
                  ] as const
                ).map((t) => (
                  <Chip
                    key={t.id}
                    colors={colors}
                    label={t.label}
                    active={styleConfig.showTimestamp === t.id}
                    onPress={() => onStyleChange({ ...styleConfig, density: "custom", showTimestamp: t.id })}
                  />
                ))}
              </View>
            </View>

            <View style={styles.modalSection}>
              <Text style={[styles.modalSectionTitle, { color: colors.foreground }]}>显示列与细节</Text>
              <View style={styles.modalRow}>
                <Chip
                  colors={colors}
                  label="PID-TID"
                  active={styleConfig.showPidTid}
                  onPress={() => onStyleChange({ ...styleConfig, density: "custom", showPidTid: !styleConfig.showPidTid })}
                />
                <Chip
                  colors={colors}
                  label="应用包名"
                  active={styleConfig.showPackage}
                  onPress={() => onStyleChange({ ...styleConfig, density: "custom", showPackage: !styleConfig.showPackage })}
                />
                <Chip
                  colors={colors}
                  label="Tag"
                  active={styleConfig.showTag}
                  onPress={() => onStyleChange({ ...styleConfig, density: "custom", showTag: !styleConfig.showTag })}
                />
                <Chip
                  colors={colors}
                  label="级别徽标"
                  active={styleConfig.showLevelBadge}
                  onPress={() => onStyleChange({ ...styleConfig, density: "custom", showLevelBadge: !styleConfig.showLevelBadge })}
                />
                <Chip
                  colors={colors}
                  label="行号"
                  active={styleConfig.showLineNumbers}
                  onPress={() => onStyleChange({ ...styleConfig, density: "custom", showLineNumbers: !styleConfig.showLineNumbers })}
                />
                <Chip
                  colors={colors}
                  label="Tag 哈希着色"
                  active={styleConfig.colorizeTags}
                  onPress={() => onStyleChange({ ...styleConfig, colorizeTags: !styleConfig.colorizeTags })}
                />
                <Chip
                  colors={colors}
                  label="自动折行"
                  active={styleConfig.softWrap}
                  onPress={() => onStyleChange({ ...styleConfig, softWrap: !styleConfig.softWrap })}
                />
              </View>
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Running Process / Package Selector Modal */}
      {pkgModalOpen ? (
        <Modal open title="按运行中进程 / 包名筛选" onOpenChange={setPkgModalOpen}>
          <Modal.Content>
            <View style={{ gap: 6 }}>
              <Chip
                colors={colors}
                label="全部进程（不过滤）"
                active={!selectedPackage}
                onPress={() => {
                  setSelectedPackage("");
                  setPkgModalOpen(false);
                }}
              />
              {uniquePackages.map((pkg) => (
                <Pressable
                  key={pkg}
                  onPress={() => {
                    setSelectedPackage(pkg);
                    setPkgModalOpen(false);
                  }}
                  style={[
                    styles.pkgRow,
                    {
                      backgroundColor: selectedPackage === pkg ? `${colors.accent}20` : colors.surface1,
                      borderColor: selectedPackage === pkg ? colors.accent : colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.monoText, { color: colors.foreground, fontSize: 12 }]}>{pkg}</Text>
                </Pressable>
              ))}
              {uniquePackages.length === 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>暂无解析到的进程包名。</Text>
              ) : null}
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Save Filter Preset Modal */}
      {presetModalOpen ? (
        <Modal open title="保存筛选预设" onOpenChange={setPresetModalOpen}>
          <Modal.Content>
            <View style={{ gap: 10 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>当前筛选式：{queryText}</Text>
              <TextInput
                value={presetNameInput}
                onChangeText={setPresetNameInput}
                placeholder="输入预设名称（如：仅看网络异常）"
                placeholderTextColor={colors.foregroundMuted}
                style={[styles.modalInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface1 }]}
              />
              <View style={styles.modalRow}>
                <ActionButton colors={colors} primary label="保存" disabled={!presetNameInput.trim()} onPress={handleSavePreset} />
                <ActionButton colors={colors} label="取消" onPress={() => setPresetModalOpen(false)} />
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
  toolbarRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  queryBox: {
    flex: 1,
    minWidth: 220,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  queryInput: {
    flex: 1,
    minWidth: 60,
    fontSize: 12,
    paddingVertical: 0,
  },
  levelGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  levelPill: {
    width: 24,
    height: 24,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  levelPillText: {
    fontSize: 11,
    fontWeight: "700",
    fontFamily: MONO_FONT,
  },
  controlCluster: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  presetStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: 1,
  },
  presetLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  presetChipWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  presetChipBtn: {
    paddingRight: 2,
  },
  presetChipText: {
    fontSize: 11,
    fontWeight: "500",
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: 1,
  },
  matchCount: {
    fontSize: 11,
    fontFamily: MONO_FONT,
    minWidth: 42,
    textAlign: "right",
  },
  bannerPad: {
    paddingHorizontal: 10,
    paddingTop: 6,
  },
  viewport: {
    flex: 1,
    minHeight: 0,
    position: "relative",
  },
  logScroll: {
    flex: 1,
  },
  logScrollContent: {
    paddingVertical: 4,
  },
  loadMoreBar: {
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    marginBottom: 6,
  },
  loadMoreText: {
    fontSize: 11,
    fontWeight: "600",
  },
  logRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: 10,
    borderLeftWidth: 2,
  },
  compactLogRow: {
    gap: 3,
    paddingHorizontal: 10,
    borderLeftWidth: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  compactMetaLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  metaCol: {
    fontFamily: MONO_FONT,
    flexShrink: 0,
  },
  lineNumCol: {
    width: 40,
    textAlign: "right",
  },
  levelBadge: {
    width: 18,
    height: 18,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
    flexShrink: 0,
  },
  levelBadgeText: {
    fontWeight: "700",
    fontFamily: MONO_FONT,
  },
  msgCol: {
    flex: 1,
    minWidth: 0,
  },
  monoText: {
    fontFamily: MONO_FONT,
  },
  floatingBottom: {
    position: "absolute",
    right: 14,
    bottom: 12,
  },
  detailFooter: {
    borderTopWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
    maxHeight: 160,
  },
  detailHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  detailMeta: {
    fontSize: 11,
    fontFamily: MONO_FONT,
    flexShrink: 1,
  },
  detailActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  detailMsgScroll: {
    maxHeight: 96,
  },
  modalSection: {
    gap: 8,
    marginBottom: 6,
  },
  modalSectionTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  modalRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  fontSizeReadout: {
    fontSize: 12,
    fontFamily: MONO_FONT,
    minWidth: 34,
    textAlign: "center",
  },
  pkgRow: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
    borderWidth: 1,
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
  },
});
