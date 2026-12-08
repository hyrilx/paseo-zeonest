import { memo, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { Target } from "../shared/contracts";
import { Button, Caption, Code, styles } from "./panel-ui.tsx";
import type { Colors } from "./panel-ui.tsx";
import { commonOptions, hasFlagToken, syncFlagTokens } from "./common-options";

export const OptionPicker = memo(function OptionPicker({ colors, target, context, currentOptions, close, apply }: {
  colors: Colors;
  target: Target;
  context: string;
  currentOptions: string;
  close(): void;
  apply(nextOptions: string): void;
}) {
  const options = useMemo(() => commonOptions(target), [target]);
  const [checked, setChecked] = useState<string[]>(() =>
    options.filter(([flag]) => hasFlagToken(currentOptions, flag)).map(([flag]) => flag),
  );
  return <Modal open title="常用选项" onOpenChange={(open) => { if (!open) close(); }}>
    <Modal.Content style={{ backgroundColor: colors.surface1 }} contentContainerStyle={local.content}>
      <View style={local.body}>
        <Caption colors={colors}>勾选或取消常用选项，不会影响已手写的其他自定义参数。</Caption>
        <View accessibilityLabel={context} style={[local.group, { borderColor: colors.border }]}>
          <View style={[local.legend, { backgroundColor: colors.surface1 }]}><Caption colors={colors}>{context}</Caption></View>
          {options.map(([flag, description]) => {
            const active = checked.includes(flag);
            return <Pressable key={flag} accessibilityRole="checkbox" accessibilityLabel={flag + " · " + description}
              accessibilityState={{ checked: active }} onPress={() => setChecked((old) => old.includes(flag) ? old.filter((item) => item !== flag) : [...old, flag])}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [local.option, (pressed || hovered) && { backgroundColor: colors.surface2 }]}>
              {active ? <View pointerEvents="none" style={[styles.tint, { backgroundColor: colors.accent }]} /> : null}
              <View style={[local.check, { borderColor: active ? colors.accent : colors.foregroundMuted, backgroundColor: active ? colors.accent : "transparent" }]}>
                {active ? <Icon name="Check" size={12} color={colors.accentForeground} /> : null}
              </View>
              <View style={styles.fieldBody}>
                <Code colors={colors}>{flag}</Code>
                <Caption colors={colors}>{description}</Caption>
              </View>
            </Pressable>;
          })}
        </View>
        <View style={[styles.actions, local.actions]}>
          <Button colors={colors} label="取消" onPress={close} />
          <Button colors={colors} label="应用选项" primary onPress={() => apply(syncFlagTokens(currentOptions, options, checked))} />
        </View>
      </View>
    </Modal.Content>
  </Modal>;
});

const local = StyleSheet.create({
  content: { padding: 14 },
  body: { gap: 12 },
  group: { position: "relative", borderWidth: 1, borderRadius: 5, padding: 6, paddingTop: 11, marginTop: 7 },
  legend: { position: "absolute", left: 7, top: -9, paddingHorizontal: 5 },
  option: { flexDirection: "row", alignItems: "flex-start", padding: 6, gap: 8, borderRadius: 4, overflow: "hidden" },
  check: { width: 14, height: 14, marginTop: 2, alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 3 },
  actions: { justifyContent: "flex-end" },
});
