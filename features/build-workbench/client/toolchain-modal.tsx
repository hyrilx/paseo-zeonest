import { memo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { Candidate } from "../shared/contracts";
import { Badge, Button, Caption, Choice, Code, Heading, Notice, styles } from "./panel-ui.tsx";
import type { Colors } from "./panel-ui.tsx";

export type ToolList = {
  candidates: Candidate[];
  requirement: string;
  issues: string[];
  selected?: string;
};

export const ToolchainModal = memo(function ToolchainModal({
  open,
  close,
  colors,
  tools,
  toolId,
  actual,
  error,
  checkError,
  busy,
  verifying,
  onRefresh,
  onSelect,
  onVerify,
}: {
  open: boolean;
  close(): void;
  colors: Colors;
  tools?: ToolList;
  toolId: string;
  actual?: Candidate;
  error?: string;
  checkError: string;
  busy: boolean;
  verifying: boolean;
  onRefresh(): void;
  onSelect(id: string): void;
  onVerify(): void;
}) {
  if (!open) return null;
  const sdk = actual?.androidSdk ?? tools?.candidates.find((c) => c.androidSdk)?.androidSdk;
  const effectiveError = checkError || actual?.checkError || "";
  return (
    <Modal open={open} title="工作区工具链" onOpenChange={(next) => { if (!next) close(); }}>
      <Modal.Content style={{ backgroundColor: colors.surface1 }} contentContainerStyle={local.content}>
        <View style={local.body}>
          <View style={local.headerRow}>
            <View style={styles.fieldBody}>
              <Heading colors={colors}>{tools?.requirement ?? "正在读取工作区工具链"}</Heading>
              <Caption colors={colors}>选择当前工作区的工具链；版本检查结果会自动持久化缓存。</Caption>
            </View>
            <Button colors={colors} small icon="RefreshCw" label="刷新" disabled={busy || verifying} onPress={onRefresh} />
          </View>

          {error ? <Notice colors={colors} tone="danger" title="无法读取工具链">{error}</Notice> : null}
          {effectiveError ? <Notice colors={colors} tone="danger" title="工具检查失败">{effectiveError}</Notice> : null}
          {tools?.issues.map((issue, idx) => (
            <Notice key={idx} colors={colors} tone="warning" title="环境提示">{issue}</Notice>
          ))}

          {sdk ? (
            <View style={[styles.tile, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
              <View style={styles.inline}>
                <Icon name="Smartphone" size={14} color={colors.statusSuccess} />
                <Heading colors={colors}>Android SDK 已自动识别</Heading>
                {sdk.platforms[0] ? <Badge colors={colors} tone="success">{sdk.platforms[0]}</Badge> : null}
              </View>
              <Code colors={colors} muted>{sdk.root}</Code>
              <Caption colors={colors}>
                {[
                  sdk.platforms.length ? `Platforms: ${sdk.platforms.slice(0, 4).join(", ")}` : undefined,
                  sdk.buildTools.length ? `Build-Tools: ${sdk.buildTools.slice(0, 3).join(", ")}` : undefined,
                  sdk.adbPath ? "ADB 就绪" : "缺少 ADB",
                  sdk.emulatorPath ? "Emulator 就绪" : undefined,
                ].filter(Boolean).join(" · ")}
              </Caption>
            </View>
          ) : null}

          <View style={[local.actionRow, { borderColor: colors.border }]}>
            <Button
              colors={colors}
              small
              icon="Check"
              label={verifying ? "正在检查…" : "重新检查所选工具"}
              disabled={busy || verifying || !actual || actual.gradleRuntime?.status === "incompatible"}
              onPress={onVerify}
            />
            <View style={styles.fieldBody}>
              <Caption
                colors={colors}
                tone={effectiveError ? "danger" : actual?.gradleRuntime?.status === "incompatible" ? "warning" : actual?.version ? "success" : undefined}
              >
                {verifying
                  ? "正在检查所选工具版本…"
                  : actual?.gradleRuntime?.status === "incompatible"
                    ? "请选择兼容的 JDK 版本。"
                    : effectiveError
                      ? "所选工具检查未通过，请切换版本或修复环境后重试。"
                      : actual?.version
                        ? actual.version
                        : actual
                          ? "将自动检查工具版本。"
                          : "尚未选择工具。"}
              </Caption>
            </View>
          </View>

          <View style={local.list}>
            {tools?.candidates.map((candidate) => (
              <ToolCard
                key={candidate.id}
                colors={colors}
                candidate={candidate}
                active={candidate.id === toolId}
                disabled={busy || verifying}
                choose={() => onSelect(candidate.id)}
              />
            ))}
            {tools && !tools.candidates.length ? (
              <Caption colors={colors}>未在宿主环境中找到可用候选工具。</Caption>
            ) : null}
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
});

const ToolCard = memo(function ToolCard({ colors, candidate, active, disabled, choose }: {
  colors: Colors;
  candidate: Candidate;
  active: boolean;
  disabled: boolean;
  choose(): void;
}) {
  const runtime = candidate.gradleRuntime;
  const [name, ...qualifiers] = candidate.label.split(" · ");
  const context = qualifiers.filter((item) => !item.split(" → ").every((dir) => dir.startsWith("/") &&
    candidate.paths.some((path) => path === dir || path.startsWith(`${dir}/`)))).join(" · ");
  return (
    <Choice colors={colors} label={candidate.label} card active={active} disabled={disabled} onPress={choose}>
      <View style={styles.fieldBody}>
        <Text style={[styles.wrapText, styles.label, local.title, { color: colors.foreground }]}>{name}</Text>
        {context ? <Caption colors={colors}>{context}</Caption> : null}
        {candidate.checkError ? (
          <Caption colors={colors} tone="danger">检查失败：{candidate.checkError}</Caption>
        ) : (
          <Caption colors={colors}>{candidate.version ?? (runtime ? "启动 Java 待检查" : "版本待检查")}</Caption>
        )}
        <Code colors={colors} muted>{candidate.paths.join("\n")}</Code>
        {runtime ? <Caption colors={colors} tone={runtime.status === "compatible" ? "success" : "warning"}>{runtime.reason}</Caption> : null}
      </View>
      {runtime?.status === "incompatible"
        ? <Badge colors={colors} tone="danger" top>不兼容</Badge>
        : candidate.checkError
          ? <Badge colors={colors} tone="danger" top>检查失败</Badge>
          : candidate.version
            ? <Badge colors={colors} tone="success" top>已验证</Badge>
            : runtime?.status === "compatible"
              ? <Badge colors={colors} tone="success" top>兼容</Badge>
              : null}
    </Choice>
  );
});

const local = StyleSheet.create({
  content: { padding: 14 },
  body: { gap: 10 },
  headerRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderBottomWidth: 1, paddingVertical: 8 },
  list: { gap: 6 },
  title: { fontWeight: "700", lineHeight: 17 },
});
