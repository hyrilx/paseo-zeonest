import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { copyText, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  errorMessage,
  readBiliLogs,
  readBiliUpstreams,
  testBiliUpstream,
  type BiliLogsSnapshot,
  type BiliUpstreamsSnapshot,
  type BiliUpstreamTestResult,
} from "../shared/contracts";
import { formatRelativeTime, NONE } from "./format";
import { ActionButton, FilterChip, SectionCard, StatusBadge } from "./ui-primitives";

const LINE_OPTIONS = [100, 200, 500] as const;

function connectionTone(connected: boolean | null | undefined): "success" | "danger" | "neutral" {
  if (connected === true) return "success";
  if (connected === false) return "danger";
  return "neutral";
}

function connectionLabel(connected: boolean | null | undefined): string {
  if (connected === true) return "已连通";
  if (connected === false) return "连接异常";
  return "尚未检测";
}

export function DiagnosticsTabSection({
  theme,
  compact,
  serviceRunning,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  serviceRunning: boolean;
}) {
  const readUpstreams = useRpc(readBiliUpstreams);
  const testUpstream = useRpc(testBiliUpstream);
  const readLogs = useRpc(readBiliLogs);
  const apiRef = useRef({ readUpstreams, testUpstream, readLogs });
  apiRef.current = { readUpstreams, testUpstream, readLogs };

  const [upstreams, setUpstreams] = useState<BiliUpstreamsSnapshot | null>(null);
  const [upstreamsLoading, setUpstreamsLoading] = useState(false);
  const [upstreamsError, setUpstreamsError] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<BiliUpstreamTestResult | null>(null);
  const [testError, setTestError] = useState("");

  const [logs, setLogs] = useState<BiliLogsSnapshot | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState("");
  const [logQuery, setLogQuery] = useState("");
  const [appliedLogQuery, setAppliedLogQuery] = useState("");
  const [lineCount, setLineCount] = useState(200);
  const [copiedLogs, setCopiedLogs] = useState(false);

  const upSeq = useRef(0);
  const logSeq = useRef(0);

  const refreshUpstreams = useCallback(async () => {
    if (!serviceRunning) {
      setUpstreams(null);
      setUpstreamsError("");
      return;
    }
    const seq = ++upSeq.current;
    setUpstreamsLoading(true);
    setUpstreamsError("");
    try {
      const next = await apiRef.current.readUpstreams({});
      if (seq !== upSeq.current) return;
      setUpstreams(next);
    } catch (failure) {
      if (seq !== upSeq.current) return;
      setUpstreamsError(errorMessage(failure));
    } finally {
      if (seq === upSeq.current) setUpstreamsLoading(false);
    }
  }, [serviceRunning]);

  const refreshLogs = useCallback(async () => {
    if (!serviceRunning) {
      setLogs(null);
      setLogsError("");
      return;
    }
    const seq = ++logSeq.current;
    setLogsLoading(true);
    setLogsError("");
    try {
      const next = await apiRef.current.readLogs({
        ...(appliedLogQuery ? { q: appliedLogQuery } : {}),
        lines: lineCount,
      });
      if (seq !== logSeq.current) return;
      setLogs(next);
    } catch (failure) {
      if (seq !== logSeq.current) return;
      setLogsError(errorMessage(failure));
    } finally {
      if (seq === logSeq.current) setLogsLoading(false);
    }
  }, [appliedLogQuery, lineCount, serviceRunning]);

  useEffect(() => {
    void refreshUpstreams();
  }, [refreshUpstreams]);

  useEffect(() => {
    void refreshLogs();
  }, [refreshLogs]);

  async function handleTestUpstream() {
    if (testing || !serviceRunning) return;
    setTesting(true);
    setTestError("");
    setTestResult(null);
    try {
      const result = await apiRef.current.testUpstream({});
      setTestResult(result);
      await refreshUpstreams();
    } catch (failure) {
      setTestError(errorMessage(failure));
    } finally {
      setTesting(false);
    }
  }

  async function handleCopyLogs() {
    if (!logs || logs.lines.length === 0) return;
    try {
      await copyText(logs.lines.join("\n"));
      setCopiedLogs(true);
      setTimeout(() => setCopiedLogs(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  }

  if (!serviceRunning) {
    return (
      <SectionCard theme={theme} title="上游与运行日志" subtitle="上游代理连通测试与 Bili 本地日志速览">
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          托管 Bili 服务当前未运行，请先在「总览」启动服务后再查看上游状态和运行日志。
        </Text>
      </SectionCard>
    );
  }

  return (
    <View testID="billion-diagnostics-tab" style={{ gap: 16 }}>
      <SectionCard
        theme={theme}
        title="上游连通与健康状态"
        subtitle="检测 Bili 默认上游目标、代理路径及熔断器告警"
        trailing={
          <>
            <ActionButton
              theme={theme}
              compact={compact}
              icon="Activity"
              variant="primary"
              label={testing ? "测试中…" : "测试上游连接"}
              disabled={testing}
              onPress={() => { void handleTestUpstream(); }}
            />
            <ActionButton
              theme={theme}
              compact={compact}
              icon="RefreshCw"
              variant="secondary"
              label={upstreamsLoading ? "刷新中…" : "刷新"}
              disabled={upstreamsLoading}
              onPress={() => { void refreshUpstreams(); }}
            />
          </>
        }
      >
        {upstreams ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <View
              style={{
                flexGrow: 1,
                flexBasis: compact ? "100%" : "30%",
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                gap: 4,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>默认上游目标</Text>
              <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                {upstreams.target ?? NONE}
              </Text>
            </View>
            <View
              style={{
                flexGrow: 1,
                flexBasis: compact ? "100%" : "30%",
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                gap: 4,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>代理策略与地址</Text>
              <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                {upstreams.proxy ?? "直连（无代理）"}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {`模式 ${upstreams.mode ?? "auto"}${upstreams.source ? ` · 来源 ${upstreams.source}` : ""}`}
              </Text>
            </View>
            <View
              style={{
                flexGrow: 1,
                flexBasis: compact ? "100%" : "30%",
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                gap: 4,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>最近连通状态</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <StatusBadge
                  theme={theme}
                  dot
                  tone={connectionTone(upstreams.connected)}
                  label={connectionLabel(upstreams.connected)}
                />
                {upstreams.checkedAt ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {formatRelativeTime(upstreams.checkedAt)}
                  </Text>
                ) : null}
              </View>
              {upstreams.error ? (
                <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>{upstreams.error}</Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {testResult ? (
          <View
            testID="billion-upstream-test-result"
            style={{
              padding: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: testResult.ok ? theme.colors.statusSuccess : theme.colors.statusDanger,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <Text style={{ color: testResult.ok ? theme.colors.statusSuccess : theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
              {testResult.ok
                ? `上游连通正常（HTTP ${testResult.status ?? 200}）· 目标 ${testResult.target ?? NONE}${testResult.proxy ? ` · 代理 ${testResult.proxy}` : ""}`
                : `上游连通失败：${testResult.error ?? "未知错误"}`}
            </Text>
          </View>
        ) : null}

        {testError ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {testError}
          </Text>
        ) : null}
        {upstreamsError ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {upstreamsError}
          </Text>
        ) : null}

        {upstreams && upstreams.upstreams.length > 0 ? (
          <View style={{ gap: 8 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              上游异常与熔断器记录
            </Text>
            {upstreams.upstreams.map((entry) => (
              <View
                key={entry.host}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.statusWarning,
                  backgroundColor: theme.colors.surface0,
                  gap: 4,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                  <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    {entry.host}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    {entry.kind ? <StatusBadge theme={theme} tone="warning" label={entry.kind} /> : null}
                    {entry.circuit ? <StatusBadge theme={theme} tone="danger" label={`熔断 ${entry.circuit.state}`} /> : null}
                  </View>
                </View>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {`累计 ${entry.count ?? 0} 次 · 最近 ${formatRelativeTime(entry.lastSeen)}${entry.code ? ` · 错误码 ${entry.code}` : ""}`}
                </Text>
                {entry.hint ? (
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{entry.hint}</Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            当前无上游失败告警或熔断记录。
          </Text>
        )}
      </SectionCard>

      <SectionCard
        theme={theme}
        title="Bili 运行日志速览"
        subtitle={
          logs
            ? `${logs.path ?? "默认日志文件"} · 显示 ${logs.shown} / 共 ${logs.total} 行`
            : "快速排查压缩触发、代理路由与错误日志"
        }
        trailing={
          <>
            <ActionButton
              theme={theme}
              compact={compact}
              icon={copiedLogs ? "Check" : "Copy"}
              variant="ghost"
              label={copiedLogs ? "已复制" : "复制日志"}
              disabled={!logs || logs.lines.length === 0}
              onPress={() => { void handleCopyLogs(); }}
            />
            <ActionButton
              theme={theme}
              compact={compact}
              icon="RefreshCw"
              variant="secondary"
              label={logsLoading ? "刷新中…" : "刷新日志"}
              disabled={logsLoading}
              onPress={() => { void refreshLogs(); }}
            />
          </>
        }
      >
        <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
          <TextInput
            testID="billion-logs-search"
            value={logQuery}
            onChangeText={setLogQuery}
            onSubmitEditing={() => setAppliedLogQuery(logQuery.trim())}
            placeholder="按关键字过滤日志（如 error、compress、session ID）…"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              flex: 1,
              minHeight: 36,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              color: theme.colors.foreground,
              fontSize: 13,
            }}
          />
          <ActionButton
            theme={theme}
            compact={compact}
            icon="Search"
            variant="primary"
            label="过滤"
            onPress={() => setAppliedLogQuery(logQuery.trim())}
          />
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>显示行数</Text>
          {LINE_OPTIONS.map((count) => (
            <FilterChip
              key={count}
              theme={theme}
              label={`最近 ${count} 行`}
              active={lineCount === count}
              onPress={() => setLineCount(count)}
            />
          ))}
        </View>

        {logsError ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {logsError}
          </Text>
        ) : null}

        <View
          style={{
            maxHeight: 360,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            overflow: "hidden",
          }}
        >
          <ScrollView contentContainerStyle={{ padding: 10, gap: 4 }}>
            {logs && logs.lines.length > 0 ? (
              logs.lines.map((line, index) => {
                const highlighted = logs.isMatch?.[index] === true;
                return (
                  <Text
                    key={`${index}:${line.slice(0, 24)}`}
                    selectable
                    style={{
                      color: highlighted ? theme.colors.accent : theme.colors.foreground,
                      fontSize: 11,
                      lineHeight: 16,
                      fontWeight: highlighted ? "600" : "400",
                    }}
                  >
                    {line}
                  </Text>
                );
              })
            ) : (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                {logsLoading ? "正在读取运行日志…" : "暂无匹配的日志行"}
              </Text>
            )}
          </ScrollView>
        </View>
      </SectionCard>
    </View>
  );
}
