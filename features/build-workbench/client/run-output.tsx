import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ScrollView as NativeScrollView } from "react-native";
import { Icon, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { formatArguments } from "../shared/arguments";
import { live } from "../shared/contracts";
import type { Log, Run } from "../shared/contracts";
import { Button, Caption, Chip, Code, styles } from "./panel-ui.tsx";
import type { Colors } from "./panel-ui.tsx";
import { isScrollingAway, outputGroups, pausedRows } from "./output-state";
import type { PausedOutput } from "./output-state";
import type { CachedOutputUi } from "./session-store";

const ERROR_LINE_PATTERN = /(?:^|\b)(?:error:|failure:|exception|failed\b|fatal:|e:\s+file:\/\/|unresolved reference|could not resolve|build failed)/iu;
const WARN_LINE_PATTERN = /(?:^|\b)(?:warning:|warn\b|w:\s+file:\/\/)/iu;
const LINES_PER_CHUNK = 40;
const INITIAL_VISIBLE_LINES = 240;
const LOG_FILTER_DEBOUNCE_MS = 120;

interface RenderedOutputChunk {
  key: string;
  label: string;
  text: string;
  lineCount: number;
  tone?: "danger" | "warning";
}

function classifyTone(text: string): "danger" | "warning" | undefined {
  if (ERROR_LINE_PATTERN.test(text)) return "danger";
  if (WARN_LINE_PATTERN.test(text)) return "warning";
  return undefined;
}

function splitGroupIntoChunks(group: Log): RenderedOutputChunk[] {
  const lines = group.text.split("\n");
  // Short groups stay as a single block to preserve exact text/newline formatting
  if (lines.length <= LINES_PER_CHUNK) {
    return [{
      key: `${group.cursor}:0`,
      label: group.stream,
      text: group.text,
      lineCount: Math.max(1, lines.length),
      tone: classifyTone(group.text),
    }];
  }
  const chunks: RenderedOutputChunk[] = [];
  for (let start = 0; start < lines.length; start += LINES_PER_CHUNK) {
    const slice = lines.slice(start, start + LINES_PER_CHUNK);
    const text = slice.join("\n");
    if (!text && start > 0) continue;
    chunks.push({
      key: `${group.cursor}:${start}`,
      label: start === 0 ? group.stream : "",
      text,
      lineCount: Math.max(1, slice.length),
      tone: classifyTone(text),
    });
  }
  return chunks;
}

export const RunOutput = memo(function RunOutput({
  colors,
  run,
  rows,
  failure,
  disconnected,
  connecting,
  onReconnect,
  trimmed,
  height,
  tight,
  view,
}: {
  colors: Colors;
  run: Run;
  rows: Log[];
  failure: string;
  disconnected?: boolean;
  connecting?: boolean;
  onReconnect?: () => void;
  trimmed: boolean;
  height: number;
  tight: boolean;
  view: CachedOutputUi;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(view.open);
  const [paused, setPaused] = useState<PausedOutput | undefined>(view.paused);
  const [errorsOnly, setErrorsOnly] = useState(() => view.errorsOnly ?? false);
  const [filterText, setFilterText] = useState(() => view.filterText ?? "");
  const [deferredFilter, setDeferredFilter] = useState(() => view.filterText ?? "");
  const [visibleLinesLimit, setVisibleLinesLimit] = useState(() => view.visibleLinesLimit ?? INITIAL_VISIBLE_LINES);
  const filterInitRef = useRef(true);

  useEffect(() => {
    view.errorsOnly = errorsOnly;
  }, [view, errorsOnly]);

  useEffect(() => {
    view.filterText = filterText;
  }, [view, filterText]);

  useEffect(() => {
    view.visibleLinesLimit = visibleLinesLimit;
  }, [view, visibleLinesLimit]);

  useEffect(() => {
    if (!filterText) {
      setDeferredFilter("");
      return;
    }
    const timer = setTimeout(() => setDeferredFilter(filterText), LOG_FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [filterText]);

  useEffect(() => {
    if (filterInitRef.current) {
      filterInitRef.current = false;
      return;
    }
    setVisibleLinesLimit(INITIAL_VISIBLE_LINES);
  }, [run.id, errorsOnly, deferredFilter]);

  const visible = useMemo(() => (paused ? pausedRows(paused.rows, rows) : rows), [paused, rows]);
  const groups = useMemo(() => outputGroups(visible), [visible]);
  const filteredGroups = useMemo(() => {
    const query = deferredFilter.trim().toLowerCase();
    if (!errorsOnly && !query) return groups;
    return groups.flatMap((group) => {
      const lines = group.text.split("\n").filter((line) => {
        if (errorsOnly && group.stream !== "stderr" && !ERROR_LINE_PATTERN.test(line) && !WARN_LINE_PATTERN.test(line)) return false;
        if (query && !line.toLowerCase().includes(query)) return false;
        return line.length > 0;
      });
      return lines.length ? [{ ...group, text: lines.join("\n") }] : [];
    });
  }, [groups, errorsOnly, deferredFilter]);

  const allChunks = useMemo(() => filteredGroups.flatMap(splitGroupIntoChunks), [filteredGroups]);
  const { visibleChunks, hiddenLines } = useMemo(() => {
    let totalLines = 0;
    for (const chunk of allChunks) totalLines += chunk.lineCount;
    if (totalLines <= visibleLinesLimit || allChunks.length <= 1) {
      return { visibleChunks: allChunks, hiddenLines: 0 };
    }
    let keptLines = 0;
    let startIdx = allChunks.length;
    for (let i = allChunks.length - 1; i >= 0; i--) {
      const chunk = allChunks[i]!;
      if (keptLines > 0 && keptLines + chunk.lineCount > visibleLinesLimit) break;
      keptLines += chunk.lineCount;
      startIdx = i;
    }
    return {
      visibleChunks: allChunks.slice(startIdx),
      hiddenLines: Math.max(0, totalLines - keptLines),
    };
  }, [allChunks, visibleLinesLimit]);

  const scroll = useRef<NativeScrollView>(null);
  const restore = useRef(!!view.paused);
  const viewport = useRef(0);
  const content = useRef(0);
  const offset = useRef(0);
  useEffect(() => { if (view.paused) view.paused.rows = visible; }, [view, visible]);

  const position = useCallback(() => {
    if (viewport.current <= 0 || content.current <= 0) return;
    if (!view.paused) scroll.current?.scrollToEnd({ animated: false });
    else if (restore.current) {
      restore.current = false;
      scroll.current?.scrollTo({ y: Math.min(view.paused.offset, Math.max(0, content.current - viewport.current)), animated: false });
    }
  }, [view]);

  const resume = useCallback(() => {
    restore.current = false;
    view.paused = undefined;
    setPaused(undefined);
    position();
  }, [view, position]);

  const copyLogs = useCallback(() => {
    const text = filteredGroups.map((g) => g.text).join("");
    if (!text) return;
    void copyText(text).then(
      () => toast.show("已复制运行日志", { variant: "success" }),
      () => toast.error("复制日志失败"),
    );
  }, [filteredGroups, toast]);

  const pauseForHistory = useCallback(() => {
    if (!view.paused) {
      view.paused = { offset: offset.current, rows: visible, trimmed };
      setPaused(view.paused);
    }
  }, [view, visible, trimmed]);

  const showEarlier = useCallback(() => {
    pauseForHistory();
    setVisibleLinesLimit((limit) => limit + INITIAL_VISIBLE_LINES);
  }, [pauseForHistory]);

  const showAll = useCallback(() => {
    pauseForHistory();
    setVisibleLinesLimit(Number.MAX_SAFE_INTEGER);
  }, [pauseForHistory]);

  return (
    <View style={styles.pane}>
      <View style={[local.strip, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={[local.controls, tight && local.controlsTight]}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => { view.open = !open; setOpen(view.open); }}
            style={local.disclosure}
          >
            <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
            <Text style={[local.label, { color: colors.foreground }]}>命令预览</Text>
          </Pressable>
          <View style={styles.inline}>
            {!tight ? (
              <View style={[local.filterInputBox, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
                <Icon name="Search" size={12} color={colors.foregroundMuted} />
                <TextInput
                  accessibilityLabel="筛选日志"
                  value={filterText}
                  onChangeText={setFilterText}
                  placeholder="筛选日志"
                  placeholderTextColor={colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[local.filterInput, { color: colors.foreground }]}
                />
                {filterText ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="清空日志筛选" onPress={() => setFilterText("")}>
                    <Icon name="X" size={11} color={colors.foregroundMuted} />
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            <Chip colors={colors} label="仅异常" active={errorsOnly} onPress={() => setErrorsOnly((v) => !v)} />
            <Button colors={colors} small icon="Copy" iconOnly={tight} label="复制" disabled={!filteredGroups.length} onPress={copyLogs} />
            <Button colors={colors} small muted={!paused} label={paused ? "回到底部" : "跟随中"} icon="ArrowDownToLine" onPress={resume} />
          </View>
        </View>
        {open ? (
          <ScrollView
            accessibilityLabel="本次运行的命令"
            style={{ maxHeight: Math.min(76, Math.max(20, height - 110)) }}
            contentContainerStyle={[local.command, tight && local.controlsTight]}
            nestedScrollEnabled
          >
            {run.command.preparation?.map((step, index) => (
              <View key={index}>
                <Caption colors={colors}>准备依赖</Caption>
                <Code colors={colors} accent>{formatArguments(step.argv)}</Code>
                <Caption colors={colors}>工作目录：{step.cwd}</Caption>
              </View>
            ))}
            <Code colors={colors} accent>{formatArguments(run.command.argv)}</Code>
            <Caption colors={colors}>工作目录：{run.command.cwd}</Caption>
          </ScrollView>
        ) : null}
      </View>
      <ScrollView
        ref={scroll}
        accessibilityLabel="运行输出"
        style={styles.region}
        contentContainerStyle={local.output}
        scrollEventThrottle={16}
        nestedScrollEnabled
        onLayout={(event) => { viewport.current = event.nativeEvent.layout.height; position(); }}
        onContentSizeChange={(_, nextHeight) => { content.current = nextHeight; position(); }}
        onScroll={({ nativeEvent }) => {
          if (restore.current || !viewport.current) return;
          const y = Math.max(0, nativeEvent.contentOffset.y);
          const distance = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - y;
          if (view.paused) view.paused.offset = y;
          else if (isScrollingAway(offset.current, y, distance)) {
            view.paused = { offset: y, rows: visible, trimmed };
            setPaused(view.paused);
          }
          offset.current = y;
        }}
      >
        {(paused?.trimmed ?? trimmed) ? <Caption colors={colors} tone="warning">较早的输出已截断。</Caption> : null}
        {hiddenLines > 0 ? (
          <View style={local.earlierBar}>
            <Button colors={colors} small icon="ChevronUp" label={`显示更早的日志（还有 ${hiddenLines} 行）`} onPress={showEarlier} />
            <Button colors={colors} small muted label="显示全部" onPress={showAll} />
          </View>
        ) : null}
        {visibleChunks.length ? visibleChunks.map((chunk) => (
          <OutputChunkRow key={chunk.key} colors={colors} tight={tight} label={chunk.label} text={chunk.text} tone={chunk.tone} />
        )) : (
          <Caption colors={colors}>
            {errorsOnly || deferredFilter.trim()
              ? "没有匹配当前筛选条件的日志。"
              : connecting ? "正在连接实时输出…" : live(run.status) ? "等待输出…" : "没有输出"}
          </Caption>
        )}
        {run.confirmedTargets?.length ? <Caption colors={colors}>{run.confirmedTargetsLimited ? "已同步（部分）" : "已同步"}：{run.confirmedTargets.slice(0, 20).join("、")}{run.confirmedTargets.length > 20 ? ` 等 ${run.confirmedTargets.length} 项` : ""}</Caption> : null}
        {run.result ? (
          <OutputLine {...{ colors, tight }} label={run.status === "failed" ? "失败" : run.status === "success" ? "完成" : "结果"}>
            <Caption colors={colors} tone={run.status === "failed" ? "danger" : run.status === "success" ? "success" : undefined}>{run.result}</Caption>
          </OutputLine>
        ) : null}
        {failure ? (
          <View style={styles.actions}>
            <Caption colors={colors} tone="warning">实时输出连接失败，保留上次结果：{failure}</Caption>
            {onReconnect ? <Button colors={colors} small icon="RefreshCw" label="重新连接" onPress={onReconnect} /> : null}
          </View>
        ) : disconnected ? (
          <View style={styles.actions}>
            <Caption colors={colors} tone="warning">实时输出连接已关闭，保留上次结果。</Caption>
            {onReconnect ? <Button colors={colors} small icon="RefreshCw" label="重新连接" onPress={onReconnect} /> : null}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
});

const OutputChunkRow = memo(function OutputChunkRow({
  colors,
  tight,
  label,
  text,
  tone,
}: {
  colors: Colors;
  tight: boolean;
  label: string;
  text: string;
  tone?: "danger" | "warning";
}) {
  return (
    <OutputLine colors={colors} tight={tight} label={label} tone={tone}>
      <Code colors={colors} tone={tone === "danger" ? "danger" : undefined}>{text}</Code>
    </OutputLine>
  );
});

const OutputLine = memo(function OutputLine({
  label,
  colors,
  tight,
  tone,
  children,
}: {
  label: string;
  colors: Colors;
  tight: boolean;
  tone?: "danger" | "warning";
  children: ReactNode;
}) {
  return (
    <View style={[local.line, tight && local.lineTight, tone && { borderLeftWidth: 2, borderLeftColor: tone === "danger" ? colors.statusDanger : colors.statusWarning, paddingLeft: 5 }]}>
      <View style={tight ? local.sourceTight : local.source}><Code colors={colors} muted>{label}</Code></View>
      <View style={local.message}>{children}</View>
    </View>
  );
});

const local = StyleSheet.create({
  strip: { borderBottomWidth: 1, flexShrink: 0 },
  controls: { minHeight: 33, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" },
  controlsTight: { paddingHorizontal: 8 },
  disclosure: { minHeight: 30, justifyContent: "center", alignItems: "center", flexDirection: "row", gap: 3 },
  label: { fontSize: 12, lineHeight: 16 },
  filterInputBox: { flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, height: 24, width: 132 },
  filterInput: { flex: 1, minWidth: 0, fontSize: 11, padding: 0, includeFontPadding: false },
  command: { paddingHorizontal: 13, paddingBottom: 5, gap: 2 },
  output: { paddingHorizontal: 13, paddingVertical: 5, gap: 2 },
  earlierBar: { flexDirection: "row", alignItems: "center", gap: 6, paddingBottom: 4 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 7 },
  lineTight: { gap: 5 },
  source: { width: 53 },
  sourceTight: { width: 45 },
  message: { flex: 1, minWidth: 0 },
});
