import type { SettingsDefinition } from "@getpaseo/plugin";
import { useSettings, type SettingsState } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ZodType, output as ZodOutput } from "zod";

export type DraftParseResult<Value> =
  | { ok: true; data: Value }
  | { ok: false; error: string };

export interface UseDraftSettingsOptions<Schema extends ZodType, Draft = ZodOutput<Schema>> {
  /** Convert persisted values into an editable draft. Defaults to identity. */
  toDraft?: (values: ZodOutput<Schema>) => Draft;
  /** Parse and validate an editable draft back into persisted values. Defaults to `definition.schema.safeParse`. */
  parseDraft?: (draft: Draft) => DraftParseResult<ZodOutput<Schema>>;
  /** Structural equality comparator for dirty/default checks. Defaults to deep JSON-like equality. */
  isEqual?: (left: Draft, right: Draft) => boolean;
  /** Notice shown after a successful save. Defaults to `"配置已保存。"`. */
  savedMessage?: string;
  /** Notice shown after a successful host reset. Defaults to `"已恢复默认配置。"`. */
  resetMessage?: string;
}

export interface DraftSettingsController<Schema extends ZodType, Draft = ZodOutput<Schema>> {
  readonly settings: SettingsState<Schema>;
  readonly status: SettingsState<Schema>["status"];
  /** Monotonic counter bumped on save, discard, applyDefaults, reload, reset, and clean remote updates. Use as `key` for uncontrolled inputs. */
  readonly epoch: number;
  /** Editable draft when `status === "ready"`, otherwise `null`. */
  readonly draft: Draft | null;
  /** Whether the local draft differs from the latest committed values. */
  readonly dirty: boolean;
  /** Whether the local draft matches the schema's `{}` defaults. */
  readonly isDefault: boolean;
  /** Whether the host revision changed remotely while the user holds unsaved local edits. */
  readonly stale: boolean;
  /** Whether any settings mutation or reload is currently in flight. */
  readonly busy: boolean;
  readonly validationError: string | null;
  readonly saveError: string | null;
  readonly notice: string | null;
  setDraft(next: Draft | ((current: Draft) => Draft)): void;
  patchDraft(patch: Draft extends readonly unknown[] ? never : Draft extends object ? Partial<Draft> : never): void;
  save(): Promise<boolean>;
  discard(): void;
  applyDefaults(): void;
  reload(): Promise<void>;
  reset(): Promise<boolean>;
}

export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  if (typeof left === "object" && typeof right === "object") {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) => Object.prototype.hasOwnProperty.call(rightRecord, key) && deepEqual(leftRecord[key], rightRecord[key]),
    );
  }
  return false;
}

interface LocalDraft<Draft> {
  baseRevision: string;
  value: Draft;
}

function defaultToDraft<Value, Draft>(values: Value): Draft {
  return values as unknown as Draft;
}

export function useDraftSettings<Schema extends ZodType, Draft = ZodOutput<Schema>>(
  definition: SettingsDefinition<Schema>,
  options: UseDraftSettingsOptions<Schema, Draft> = {},
): DraftSettingsController<Schema, Draft> {
  const settings = useSettings(definition);
  const toDraft = options.toDraft ?? defaultToDraft<ZodOutput<Schema>, Draft>;
  const isEqual = options.isEqual ?? deepEqual;
  const savedMessage = options.savedMessage ?? "配置已保存。";
  const resetMessage = options.resetMessage ?? "已恢复默认配置。";

  const parseDraft = useCallback(
    (draft: Draft): DraftParseResult<ZodOutput<Schema>> => {
      if (options.parseDraft) return options.parseDraft(draft);
      const parsed = definition.schema.safeParse(draft);
      if (parsed.success) return { ok: true, data: parsed.data };
      const message = parsed.error.issues.map((issue) => issue.message).filter(Boolean).join("；");
      return { ok: false, error: message || "配置格式无效，请检查输入项。" };
    },
    [definition.schema, options.parseDraft],
  );

  const [localDraft, setLocalDraft] = useState<LocalDraft<Draft> | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [inFlight, setInFlight] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const lockRef = useRef(false);
  const mountedRef = useRef(true);
  const lastSyncedRevisionRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const readyRevision = settings.status === "ready" ? settings.revision : null;
  const readyValues = settings.status === "ready" ? settings.values : null;

  const committedDraft = useMemo(
    () => (readyValues !== null ? toDraft(readyValues) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readyValues, readyRevision, toDraft],
  );

  const defaultDraft = useMemo(() => {
    const parsed = definition.schema.safeParse({});
    return parsed.success ? toDraft(parsed.data) : null;
  }, [definition.schema, toDraft]);

  // Keep uncontrolled inputs synced when host revision advances while user has no unsaved local draft.
  useEffect(() => {
    if (readyRevision === null) return;
    if (lastSyncedRevisionRef.current !== null && lastSyncedRevisionRef.current !== readyRevision && localDraft === null) {
      setEpoch((value) => value + 1);
    }
    lastSyncedRevisionRef.current = readyRevision;
  }, [readyRevision, localDraft]);

  const draft = settings.status === "ready" ? (localDraft?.value ?? committedDraft) : null;
  const baseRevision = settings.status === "ready" ? (localDraft?.baseRevision ?? settings.revision) : null;
  const dirty = settings.status === "ready" && localDraft !== null && committedDraft !== null
    ? !isEqual(localDraft.value, committedDraft)
    : false;
  const stale = settings.status === "ready" && localDraft !== null && localDraft.baseRevision !== settings.revision;
  const isDefault = draft !== null && defaultDraft !== null && isEqual(draft, defaultDraft);
  const busy = inFlight || settings.saving;
  const saveError = settings.saveError ?? actionError;

  const setDraft = useCallback(
    (next: Draft | ((current: Draft) => Draft)) => {
      if (settings.status !== "ready" || committedDraft === null || busy || stale) return;
      setValidationError(null);
      setActionError(null);
      setNotice(null);
      setLocalDraft((current) => {
        const previous = current?.value ?? committedDraft;
        const resolved = typeof next === "function" ? (next as (current: Draft) => Draft)(previous) : next;
        const revision = current?.baseRevision ?? settings.revision;
        if (revision === settings.revision && isEqual(resolved, committedDraft)) {
          return null;
        }
        return { baseRevision: revision, value: resolved };
      });
    },
    [settings, committedDraft, busy, stale, isEqual],
  );

  const patchDraft = useCallback(
    (patch: Draft extends readonly unknown[] ? never : Draft extends object ? Partial<Draft> : never) => {
      setDraft((current) => ({ ...(current as Record<string, unknown>), ...(patch as Record<string, unknown>) } as Draft));
    },
    [setDraft],
  );

  const discard = useCallback(() => {
    if (busy) return;
    setLocalDraft(null);
    setValidationError(null);
    setActionError(null);
    setNotice(null);
    setEpoch((value) => value + 1);
  }, [busy]);

  const applyDefaults = useCallback(() => {
    if (settings.status !== "ready" || committedDraft === null || defaultDraft === null || busy || stale) return;
    setValidationError(null);
    setActionError(null);
    setNotice(null);
    setLocalDraft((current) => {
      const revision = current?.baseRevision ?? settings.revision;
      if (revision === settings.revision && isEqual(defaultDraft, committedDraft)) {
        return null;
      }
      return { baseRevision: revision, value: defaultDraft };
    });
    setEpoch((value) => value + 1);
  }, [settings, committedDraft, defaultDraft, busy, stale, isEqual]);

  const save = useCallback(async (): Promise<boolean> => {
    if (lockRef.current || busy || settings.status !== "ready" || draft === null || baseRevision === null || stale || !dirty) {
      return false;
    }
    const parsed = parseDraft(draft);
    if (!parsed.ok) {
      setValidationError(parsed.error);
      setNotice(null);
      return false;
    }
    lockRef.current = true;
    setInFlight(true);
    setValidationError(null);
    setActionError(null);
    setNotice(null);
    try {
      const ok = await settings.save(parsed.data, baseRevision);
      if (!mountedRef.current) return ok;
      if (ok) {
        setLocalDraft(null);
        setEpoch((value) => value + 1);
        setNotice(savedMessage);
      } else {
        setActionError("保存未成功，草稿已保留。请检查连接或配置版本冲突后重试。");
      }
      return ok;
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      lockRef.current = false;
      if (mountedRef.current) setInFlight(false);
    }
  }, [busy, settings, draft, baseRevision, stale, dirty, parseDraft, savedMessage]);

  const reload = useCallback(async (): Promise<void> => {
    if (lockRef.current || busy) return;
    lockRef.current = true;
    setInFlight(true);
    setValidationError(null);
    setActionError(null);
    setNotice(null);
    try {
      await settings.reload();
      if (!mountedRef.current) return;
      setLocalDraft(null);
      setEpoch((value) => value + 1);
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      lockRef.current = false;
      if (mountedRef.current) setInFlight(false);
    }
  }, [busy, settings]);

  const reset = useCallback(async (): Promise<boolean> => {
    if (lockRef.current || busy) return false;
    lockRef.current = true;
    setInFlight(true);
    setValidationError(null);
    setActionError(null);
    setNotice(null);
    try {
      const ok = await settings.reset();
      if (!mountedRef.current) return ok;
      if (ok) {
        setLocalDraft(null);
        setEpoch((value) => value + 1);
        setNotice(resetMessage);
      } else {
        setActionError("重置配置未成功，请重新读取后重试。");
      }
      return ok;
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      lockRef.current = false;
      if (mountedRef.current) setInFlight(false);
    }
  }, [busy, settings, resetMessage]);

  return {
    settings,
    status: settings.status,
    epoch,
    draft,
    dirty,
    isDefault,
    stale,
    busy,
    validationError,
    saveError,
    notice,
    setDraft,
    patchDraft,
    save,
    discard,
    applyDefaults,
    reload,
    reset,
  };
}
