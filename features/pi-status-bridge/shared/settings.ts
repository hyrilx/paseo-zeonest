import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import {
  MAX_COMMAND_LENGTH,
  MAX_ENTRIES_PER_SESSION,
  MAX_KEY_LENGTH,
  SETTINGS_ID,
  SETTINGS_VERSION,
} from "./protocol";

const keySchema = z
  .string()
  .min(1, "状态 key 不能为空")
  .max(MAX_KEY_LENGTH, `状态 key 不能超过 ${MAX_KEY_LENGTH} 个字符`);

export const actionSchema = z.object({
  key: keySchema,
  command: z
    .string()
    .min(1, "展开命令不能为空")
    .max(MAX_COMMAND_LENGTH, `展开命令不能超过 ${MAX_COMMAND_LENGTH} 个字符`)
    .regex(/^\/[a-zA-Z0-9_.:-]+(?: [^\r\n\u0000]*)?$/, "请填写单行 /插件命令，可带固定参数"),
});

export const preferencesSchema = z
  .object({
    includeWidgets: z.boolean().default(true),
    hiddenKeys: z
      .array(keySchema)
      .max(MAX_ENTRIES_PER_SESSION, `隐藏列表最多配置 ${MAX_ENTRIES_PER_SESSION} 项`)
      .default([]),
    pinnedKeys: z
      .array(keySchema)
      .max(MAX_ENTRIES_PER_SESSION, `常驻列表最多配置 ${MAX_ENTRIES_PER_SESSION} 项`)
      .default([]),
    actions: z
      .array(actionSchema)
      .max(MAX_ENTRIES_PER_SESSION, `展开命令映射最多配置 ${MAX_ENTRIES_PER_SESSION} 项`)
      .default([]),
  })
  .superRefine((value, context) => {
    if (new Set(value.actions.map((action) => action.key)).size !== value.actions.length) {
      context.addIssue({ code: "custom", message: "同一状态 key 只能配置一个展开命令" });
    }
  });

export type Preferences = z.infer<typeof preferencesSchema>;
export type StatusAction = z.infer<typeof actionSchema>;

export const DEFAULT_PREFERENCES: Preferences = preferencesSchema.parse({});

export const preferences = defineSettings({
  id: SETTINGS_ID,
  scope: "host",
  version: SETTINGS_VERSION,
  schema: preferencesSchema,
  migrate: (values, fromVersion) => {
    if (fromVersion !== 1 && fromVersion !== 2 && fromVersion !== 3) {
      throw new Error("不支持的 Pi 状态桥接配置版本");
    }
    // Preserve hiddenKeys/pinnedKeys/actions, strip v1 labelLength, and default includeWidgets to true.
    return preferencesSchema.parse(values);
  },
});

/** Deduplicates an already-structured key list without altering valid keys that contain commas or spaces. */
export function normalizeKeyList(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of keys) {
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

/** Splits manual free-form text input into trimmed, deduplicated keys. */
export function parseManualKeyInput(text: string): string[] {
  const parts = text
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  return normalizeKeyList(parts);
}

/** Returns keys present in both hiddenKeys and pinnedKeys (hidden takes precedence). */
export function findOverlappingKeys(hiddenKeys: readonly string[], pinnedKeys: readonly string[]): string[] {
  const hiddenSet = new Set(hiddenKeys);
  return normalizeKeyList(pinnedKeys).filter((key) => hiddenSet.has(key));
}

export function applyQuickPin(values: Preferences, key: string): Preferences {
  const pinnedKeys = normalizeKeyList([...values.pinnedKeys, key]);
  if (pinnedKeys.length > MAX_ENTRIES_PER_SESSION) {
    throw new Error(`常驻列表已达上限（${MAX_ENTRIES_PER_SESSION} 项），请先移除部分条目`);
  }
  return preferencesSchema.parse({
    ...values,
    hiddenKeys: values.hiddenKeys.filter((item) => item !== key),
    pinnedKeys,
  });
}

export function applyQuickUnpin(values: Preferences, key: string): Preferences {
  return preferencesSchema.parse({
    ...values,
    pinnedKeys: values.pinnedKeys.filter((item) => item !== key),
  });
}

/** Hides a key without removing it from pinnedKeys so unhiding restores the previous pin preference. */
export function applyQuickHide(values: Preferences, key: string): Preferences {
  const hiddenKeys = normalizeKeyList([...values.hiddenKeys, key]);
  if (hiddenKeys.length > MAX_ENTRIES_PER_SESSION) {
    throw new Error(`隐藏列表已达上限（${MAX_ENTRIES_PER_SESSION} 项），请先移除部分条目`);
  }
  return preferencesSchema.parse({
    ...values,
    hiddenKeys,
  });
}

/** Unhides only the target key against the latest settings values, preserving all other fields and pinnedKeys. */
export function applyQuickUnhide(values: Preferences, key: string): Preferences {
  return preferencesSchema.parse({
    ...values,
    hiddenKeys: values.hiddenKeys.filter((item) => item !== key),
  });
}
