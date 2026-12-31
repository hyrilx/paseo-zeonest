import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import {
  entryKindSchema,
  widgetPlacementSchema,
  type BridgeSnapshot,
  type BridgeWarning,
  type DiscoveredKey,
  type EntryKind,
  type HiddenStatusSummary,
  type WidgetPlacement,
} from "../shared/contracts";
import {
  ENV_TOKEN,
  ENV_URL,
  LEASE_MS,
  MAX_DISCOVERED_KEYS,
  MAX_ENTRIES_PER_SESSION,
  MAX_HTTP_BODY_BYTES,
  MAX_KEY_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_WARNING_LENGTH,
  MAX_WARNINGS_PER_SESSION,
  PROTOCOL_VERSION,
  STARTUP_LEASE_MS,
} from "../shared/protocol";
import type { Preferences } from "../shared/settings";
import { plainStatus, previewText } from "../shared/text";

export { LEASE_MS, STARTUP_LEASE_MS };

const packetEntrySchema = z.object({
  kind: entryKindSchema,
  key: z.string().min(1).max(MAX_KEY_LENGTH),
  text: z.string().max(MAX_TEXT_LENGTH),
  placement: widgetPlacementSchema.optional(),
});

const packetWarningSchema = z.object({
  id: z.string().min(1).max(MAX_KEY_LENGTH + 32),
  key: z.string().min(1).max(MAX_KEY_LENGTH).nullable(),
  message: z.string().min(1).max(MAX_WARNING_LENGTH),
});

const packetSchema = z.object({
  version: z.literal(PROTOCOL_VERSION),
  sequence: z.number().int().nonnegative(),
  entries: z.array(packetEntrySchema).max(MAX_ENTRIES_PER_SESSION),
  warnings: z.array(packetWarningSchema).max(MAX_WARNINGS_PER_SESSION),
});

interface StoredEntry {
  kind: EntryKind;
  key: string;
  text: string;
  placement?: WidgetPlacement;
  updatedAt: number;
}

interface StoredWarning {
  id: string;
  key: string | null;
  message: string;
}

type SessionPhase = "starting" | "probing" | "unconnected" | "connected" | "disconnected";

interface Session {
  readonly token: string;
  readonly agentId: string;
  readonly workspaceId: string;
  seenAt: number;
  sequence: number;
  phase: SessionPhase;
  probeId: number;
  entries: StoredEntry[];
  warnings: StoredWarning[];
}

interface DiscoveredRecord {
  kind: EntryKind;
  key: string;
  sampleText: string;
  lastSeenAt: number;
  activeSessions: number;
}

export interface BridgeOptions {
  now?: () => number;
  leaseMs?: number;
  startupLeaseMs?: number;
  /** Returns false ONLY when host confirms the agent is closed/error/archived/missing; null or error keeps warning. */
  probeAgentAlive?: (agentId: string) => Promise<boolean | null>;
}

export interface SnapshotOptions {
  preferencesError?: string | null;
}

export interface SessionHandle {
  readonly ref: object;
  readonly workspaceId: string;
  readonly disconnected: boolean;
}

function entryCompositeKey(kind: EntryKind, key: string): string {
  return `${kind}\0${key}`;
}

function sameEntries(left: readonly StoredEntry[], right: readonly StoredEntry[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index]!;
      return (
        item.kind === other.kind &&
        item.key === other.key &&
        item.text === other.text &&
        item.placement === other.placement
      );
    })
  );
}

function sameWarnings(left: readonly StoredWarning[], right: readonly StoredWarning[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index]!;
      return item.id === other.id && item.key === other.key && item.message === other.message;
    })
  );
}

export function createBridge(options: BridgeOptions = {}) {
  const now = options.now ?? Date.now;
  const leaseMs = options.leaseMs ?? LEASE_MS;
  const startupLeaseMs = options.startupLeaseMs ?? STARTUP_LEASE_MS;
  const probeAgentAlive = options.probeAgentAlive;

  const sessions = new Map<string, Session>();
  const tokens = new Map<string, Session>();
  const discovered = new Map<string, DiscoveredRecord>();
  const changeListeners = new Set<() => void>();
  const closeListeners = new Set<() => void>();

  let stopped = false;
  let start: Promise<string> | undefined;
  let leaseTimer: ReturnType<typeof setTimeout> | undefined;

  const http = createServer((req, res) => {
    void receive(req, res);
  });
  http.requestTimeout = 5_000;
  http.headersTimeout = 5_000;
  http.keepAliveTimeout = 1_000;

  function clearLeaseTimer() {
    if (leaseTimer !== undefined) {
      clearTimeout(leaseTimer);
      leaseTimer = undefined;
    }
  }

  function notifyChange() {
    for (const listener of [...changeListeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[pi-status-bridge] Status listener error", error);
      }
    }
  }

  function isSessionChannelDisconnected(session: Session, current: number): "unconnected" | "disconnected" | null {
    if (session.phase === "disconnected") return "disconnected";
    if (session.phase === "connected") {
      return current - session.seenAt >= leaseMs ? "disconnected" : null;
    }
    if (session.phase === "unconnected") return "unconnected";
    return current - session.seenAt >= startupLeaseMs ? "unconnected" : null;
  }

  function recomputeDiscoveredCounts(current: number, touchKeys?: ReadonlySet<string>) {
    const activeMap = new Map<
      string,
      { kind: EntryKind; key: string; sampleText: string; count: number; latestUpdatedAt: number }
    >();
    for (const session of sessions.values()) {
      if (isSessionChannelDisconnected(session, current) !== null) continue;
      for (const entry of session.entries) {
        if (!entry.text.trim()) continue;
        const composite = entryCompositeKey(entry.kind, entry.key);
        const existing = activeMap.get(composite);
        if (existing) {
          existing.count += 1;
          if (entry.updatedAt >= existing.latestUpdatedAt) {
            existing.latestUpdatedAt = entry.updatedAt;
            existing.sampleText = previewText(entry.text);
          }
        } else {
          activeMap.set(composite, {
            kind: entry.kind,
            key: entry.key,
            sampleText: previewText(entry.text),
            count: 1,
            latestUpdatedAt: entry.updatedAt,
          });
        }
      }
    }

    for (const [composite, record] of [...discovered]) {
      const active = activeMap.get(composite);
      if (active) {
        const shouldTouch =
          record.activeSessions !== active.count ||
          record.sampleText !== active.sampleText ||
          Boolean(touchKeys?.has(composite));
        record.activeSessions = active.count;
        record.sampleText = active.sampleText;
        if (shouldTouch) {
          record.lastSeenAt = Math.max(record.lastSeenAt, active.latestUpdatedAt, current);
          discovered.delete(composite);
          discovered.set(composite, record);
        }
      } else if (record.activeSessions !== 0) {
        record.activeSessions = 0;
      }
    }

    for (const [composite, active] of activeMap) {
      if (discovered.has(composite)) continue;
      // Use the entry's real content updatedAt (not current clock) so previously evicted older keys
      // cannot bounce back ahead of fresher unchanged entries when >128 keys are simultaneously active.
      discovered.set(composite, {
        kind: active.kind,
        key: active.key,
        sampleText: active.sampleText,
        lastSeenAt: active.latestUpdatedAt,
        activeSessions: active.count,
      });
    }

    // Evict oldest inactive keys first, then oldest active keys by real lastSeenAt.
    if (discovered.size > MAX_DISCOVERED_KEYS) {
      const candidates = [...discovered.entries()].sort((a, b) => {
        if ((a[1].activeSessions > 0) !== (b[1].activeSessions > 0)) {
          return a[1].activeSessions > 0 ? 1 : -1;
        }
        if (a[1].lastSeenAt !== b[1].lastSeenAt) {
          return a[1].lastSeenAt - b[1].lastSeenAt;
        }
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      });
      const excess = discovered.size - MAX_DISCOVERED_KEYS;
      for (let i = 0; i < excess; i += 1) {
        const victim = candidates[i];
        if (victim) discovered.delete(victim[0]);
      }
    }
  }

  async function runStartupProbe(session: Session, probeId: number) {
    let alive: boolean | null = null;
    try {
      alive = await probeAgentAlive!(session.agentId);
    } catch {
      alive = null;
    }
    if (
      stopped ||
      sessions.get(session.agentId) !== session ||
      session.phase !== "probing" ||
      session.probeId !== probeId
    ) {
      return;
    }
    if (alive === false) {
      deleteSession(session.agentId);
      recomputeDiscoveredCounts(now());
      scheduleLeaseTimer();
      notifyChange();
      return;
    }
    session.phase = "unconnected";
    scheduleLeaseTimer();
    notifyChange();
  }

  function checkLeases() {
    leaseTimer = undefined;
    if (stopped) return;
    const current = now();
    let changed = false;

    for (const session of [...sessions.values()]) {
      if (session.phase === "starting" && current - session.seenAt >= startupLeaseMs) {
        if (probeAgentAlive) {
          session.phase = "probing";
          const probeId = ++session.probeId;
          void runStartupProbe(session, probeId);
        } else {
          session.phase = "unconnected";
          changed = true;
        }
      } else if (session.phase === "connected" && current - session.seenAt >= leaseMs) {
        session.phase = "disconnected";
        changed = true;
      }
    }

    if (changed) {
      recomputeDiscoveredCounts(current);
      notifyChange();
    }
    scheduleLeaseTimer();
  }

  function scheduleLeaseTimer() {
    clearLeaseTimer();
    // Run whenever active sessions exist so cold-start ghost pruning does not depend on subscriber count.
    if (stopped || sessions.size === 0) return;
    const current = now();
    let nextDelay = Infinity;
    for (const session of sessions.values()) {
      if (session.phase === "starting") {
        const remaining = startupLeaseMs - (current - session.seenAt);
        if (remaining < nextDelay) nextDelay = remaining;
      } else if (session.phase === "connected") {
        const remaining = leaseMs - (current - session.seenAt);
        if (remaining < nextDelay) nextDelay = remaining;
      }
    }
    if (nextDelay === Infinity) return;
    leaseTimer = setTimeout(checkLeases, Math.max(1, nextDelay));
    leaseTimer.unref?.();
  }

  async function receive(req: IncomingMessage, res: ServerResponse) {
    // Browser origins are never an ingestion client, even when on this machine.
    const auth = req.headers.authorization;
    const session = typeof auth === "string" ? tokens.get(auth.replace(/^Bearer /, "")) : undefined;
    if (
      stopped ||
      req.method !== "POST" ||
      req.url !== "/snapshot" ||
      req.headers.origin ||
      !auth?.startsWith("Bearer ") ||
      !session
    ) {
      res.writeHead(403).end();
      req.resume();
      return;
    }

    try {
      let bytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > MAX_HTTP_BODY_BYTES) {
          res.writeHead(413).end();
          req.destroy();
          return;
        }
        chunks.push(buffer);
      }

      const packet = packetSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      // Closing or reopening the agent may invalidate the token while a request is in flight.
      if (stopped || tokens.get(session.token) !== session) {
        res.writeHead(403).end();
        return;
      }

      if (packet.sequence > session.sequence) {
        const current = now();
        const wasConnectedFresh = session.phase === "connected" && current - session.seenAt < leaseMs;
        const previousByComposite = new Map(
          session.entries.map((entry) => [entryCompositeKey(entry.kind, entry.key), entry]),
        );

        const deduped = new Map<string, StoredEntry>();
        const touchedKeys = new Set<string>();
        for (const raw of packet.entries) {
          const text = plainStatus(raw.text);
          const placement = raw.kind === "widget" ? (raw.placement ?? "aboveEditor") : undefined;
          const composite = entryCompositeKey(raw.kind, raw.key);
          const prev = previousByComposite.get(composite);
          const unchanged = prev !== undefined && prev.text === text && prev.placement === placement;
          const updatedAt = unchanged ? prev.updatedAt : current;
          if (!unchanged) touchedKeys.add(composite);
          deduped.set(composite, { kind: raw.kind, key: raw.key, text, placement, updatedAt });
        }

        const nextEntries = [...deduped.values()];
        const nextWarnings: StoredWarning[] = [
          ...new Map(packet.warnings.map((warning) => [warning.id, warning])).values(),
        ];

        const entriesChanged = !sameEntries(session.entries, nextEntries);
        const warningsChanged = !sameWarnings(session.warnings, nextWarnings);

        session.sequence = packet.sequence;
        session.seenAt = current;
        session.phase = "connected";
        session.entries = nextEntries;
        session.warnings = nextWarnings;

        if (!wasConnectedFresh || entriesChanged) {
          recomputeDiscoveredCounts(current, touchedKeys);
        }
        scheduleLeaseTimer();
        if (!wasConnectedFresh || entriesChanged || warningsChanged) {
          notifyChange();
        }
      }

      res.writeHead(204).end();
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
    }
  }

  function listen(): Promise<string> {
    if (stopped) return Promise.reject(new Error("Pi 状态桥接已停止"));
    return (start ??= new Promise<string>((resolve, reject) => {
      http.once("error", reject);
      http.listen(0, "127.0.0.1", () => {
        http.off("error", reject);
        if (stopped) {
          http.close();
          reject(new Error("Pi 状态桥接已停止"));
          return;
        }
        const address = http.address();
        if (!address || typeof address === "string") {
          reject(new Error("无法创建状态桥接端口"));
          return;
        }
        resolve(`http://127.0.0.1:${address.port}/snapshot`);
      });
    }));
  }

  function deleteSession(agentId: string): boolean {
    const session = sessions.get(agentId);
    if (!session) return false;
    tokens.delete(session.token);
    sessions.delete(agentId);
    return true;
  }

  function remove(agentId: string) {
    if (!deleteSession(agentId)) return;
    recomputeDiscoveredCounts(now());
    scheduleLeaseTimer();
    notifyChange();
  }

  async function open(agentId: string, workspaceId: string) {
    const url = await listen();
    if (stopped) throw new Error("Pi 状态桥接已停止");
    const replaced = deleteSession(agentId);
    const current = now();
    const session: Session = {
      token: randomBytes(32).toString("hex"),
      agentId,
      workspaceId,
      seenAt: current,
      sequence: -1,
      phase: "starting",
      probeId: 0,
      entries: [],
      warnings: [],
    };
    sessions.set(agentId, session);
    tokens.set(session.token, session);
    if (replaced) recomputeDiscoveredCounts(current);
    scheduleLeaseTimer();
    if (replaced) notifyChange();
    return {
      [ENV_URL]: url,
      [ENV_TOKEN]: session.token,
    };
  }

  function getSessionHandle(agentId: string): SessionHandle | null {
    if (stopped) return null;
    const session = sessions.get(agentId);
    if (!session) return null;
    return {
      ref: session,
      workspaceId: session.workspaceId,
      disconnected: isSessionChannelDisconnected(session, now()) !== null,
    };
  }

  // Strictly read-only projection; never mutates session phases or timers.
  function snapshot(preferences: Preferences, snapshotOptions: SnapshotOptions = {}): BridgeSnapshot {
    if (stopped) throw new Error("Pi 状态桥接已停止");
    const current = now();
    const hiddenSet = new Set(preferences.hiddenKeys);
    const pinnedSet = new Set(preferences.pinnedKeys);
    const actionMap = new Map(preferences.actions.map((action) => [action.key, action.command]));

    const statuses: BridgeSnapshot["statuses"] = [];
    const hiddenStatuses: HiddenStatusSummary[] = [];
    const warnings: BridgeWarning[] = [];

    for (const session of sessions.values()) {
      const disconnectedState = isSessionChannelDisconnected(session, current);
      if (disconnectedState !== null) {
        warnings.push({
          id: "channel",
          agentId: session.agentId,
          workspaceId: session.workspaceId,
          code: disconnectedState === "disconnected" ? "channel_disconnected" : "channel_unconnected",
          key: null,
          message:
            disconnectedState === "disconnected"
              ? "Pi 状态通道已断开，旧状态已隐藏。请检查观察器日志，或在会话空闲时点击「重连会话」。"
              : "尚未收到 Pi 预加载观察器连接。请检查 Node 预加载支持与观察器日志，或在会话空闲时点击「重连会话」。",
        });
        continue;
      }

      if (snapshotOptions.preferencesError) {
        warnings.push({
          id: "preferences",
          agentId: session.agentId,
          workspaceId: session.workspaceId,
          code: "preferences_invalid",
          key: null,
          message: `Pi 状态桥接配置无效，已按默认显示规则降级：${snapshotOptions.preferencesError}`,
        });
      }

      for (const warning of session.warnings) {
        warnings.push({
          id: warning.id,
          agentId: session.agentId,
          workspaceId: session.workspaceId,
          code: "status_limit",
          key: warning.key,
          message: warning.message,
        });
      }

      for (const entry of session.entries) {
        if (!entry.text.trim()) continue;
        if (entry.kind === "widget" && !preferences.includeWidgets) continue;
        if (hiddenSet.has(entry.key)) {
          hiddenStatuses.push({
            agentId: session.agentId,
            workspaceId: session.workspaceId,
            kind: entry.kind,
            key: entry.key,
            preview: previewText(entry.text),
            updatedAt: entry.updatedAt,
          });
          continue;
        }
        statuses.push({
          agentId: session.agentId,
          workspaceId: session.workspaceId,
          kind: entry.kind,
          key: entry.key,
          text: entry.text,
          ...(entry.kind === "widget" ? { placement: entry.placement ?? "aboveEditor" } : {}),
          updatedAt: entry.updatedAt,
          command: actionMap.get(entry.key) ?? null,
          pinned: pinnedSet.has(entry.key),
        });
      }
    }

    const discoveredKeys: DiscoveredKey[] = [...discovered.values()]
      .sort((a, b) => {
        if ((a.activeSessions > 0) !== (b.activeSessions > 0)) {
          return a.activeSessions > 0 ? -1 : 1;
        }
        return b.lastSeenAt - a.lastSeenAt;
      })
      .map((record) => {
        const omitSample = hiddenSet.has(record.key) || (record.kind === "widget" && !preferences.includeWidgets);
        return {
          key: record.key,
          kind: record.kind,
          sampleText: omitSample ? "" : record.sampleText,
          lastSeenAt: record.lastSeenAt,
          activeSessions: record.activeSessions,
        };
      });

    return { statuses, hiddenStatuses, warnings, discoveredKeys };
  }

  function subscribe(onChange: () => void, onClose?: () => void) {
    if (stopped) throw new Error("Pi 状态桥接已停止");
    changeListeners.add(onChange);
    if (onClose) closeListeners.add(onClose);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      changeListeners.delete(onChange);
      if (onClose) closeListeners.delete(onClose);
    };
  }

  async function close() {
    if (stopped) return;
    stopped = true;
    clearLeaseTimer();
    sessions.clear();
    tokens.clear();
    discovered.clear();
    const closers = [...closeListeners];
    changeListeners.clear();
    closeListeners.clear();
    for (const listener of closers) {
      try {
        listener();
      } catch (error) {
        console.error("[pi-status-bridge] Close listener error", error);
      }
    }
    if (!start) return;
    await start.catch(() => {});
    http.closeAllConnections();
    if (http.listening) {
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  }

  return { open, remove, getSessionHandle, snapshot, subscribe, close };
}

export type Bridge = ReturnType<typeof createBridge>;
