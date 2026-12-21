import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { discover } from "../shared/contracts";
import type { Run, Saved, WorkbenchScope } from "../shared/contracts";
import { addedTargets } from "./workbench-state";
import { errorMessage } from "./panel-ui";
import { getWorkbenchSession, updateWorkbenchSession, type DiscoveryResult } from "./session-store";

type Request = { probes: Run[]; silent?: boolean };

export function useDiscovery(scope: WorkbenchScope, scopeKey: string) {
  const get = useRpc(discover);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const cached = getWorkbenchSession(scopeKey);
  const [snapshot, setSnapshot] = useState<{ result: DiscoveryResult; revision: number } | undefined>(() => cached?.discovery);
  const [saved, setSaved] = useState<Saved[]>(() => cached?.saved ?? cached?.discovery?.result.configurations ?? []);
  const savedChanged = useRef(0);
  const [busy, setBusy] = useState(() => !cached?.discovery);
  const [failure, setFailure] = useState("");
  const [feedback, setFeedback] = useState<{ added: string[]; limited: boolean }>();
  const invoke = useRef<(request: Request) => void>(() => {});
  const replaceSaved = useCallback((rows: Saved[]) => {
    savedChanged.current++;
    setSaved(rows);
    updateWorkbenchSession(scopeKey, { saved: rows });
  }, [scopeKey]);

  useEffect(() => {
    let cancelled = false;
    const initial = getWorkbenchSession(scopeKey)?.discovery;
    let previous: DiscoveryResult | undefined = initial?.result;
    let previousSerialized = initial ? JSON.stringify(initial.result) : undefined;
    let pending: Request | undefined;
    let failed: Run[] = [];
    let active = false;
    invoke.current = (request) => {
      if (pending) {
        pending.probes.push(...request.probes);
        pending.silent = Boolean(pending.silent && request.silent);
      } else {
        pending = { probes: [...request.probes], silent: request.silent };
      }
      if (!active) void drain();
    };
    async function drain() {
      active = true;
      while (!cancelled && pending) {
        const request: Request = pending;
        pending = undefined;
        const silent = Boolean(request.silent && previous);
        if (!silent) {
          setBusy(true);
          setFailure("");
        }
        const probes = [...failed, ...request.probes];
        const revision = savedChanged.current;
        try {
          const found = await get(scopeRef.current);
          if (cancelled) return;
          if (probes.length) {
            setFeedback({
              added: addedTargets(previous?.targets ?? [], found.targets, probes),
              limited: probes.some((run) => run.confirmedTargetsLimited) || found.notices.some((notice) => notice.includes("工作区仅显示")),
            });
          }
          const nextSerialized = JSON.stringify(found);
          const unchanged = silent && nextSerialized === previousSerialized;
          previous = found;
          previousSerialized = nextSerialized;
          failed = [];
          if (!unchanged) {
            setSnapshot((old) => {
              const next = { result: found, revision: (old?.revision ?? 0) + 1 };
              updateWorkbenchSession(scopeKey, { discovery: next });
              return next;
            });
          }
          if (revision === savedChanged.current) {
            setSaved(found.configurations);
            updateWorkbenchSession(scopeKey, { saved: found.configurations });
          }
          setFailure("");
        } catch (error) {
          if (cancelled) return;
          failed = probes;
          setFailure(errorMessage(error));
        }
      }
      active = false;
      if (!cancelled) setBusy(false);
    }
    // When hydrated from session cache, revalidate silently in the background without flashing loading state.
    invoke.current({ probes: [], silent: Boolean(initial) });
    return () => { cancelled = true; invoke.current = () => {}; };
  }, [get, scopeKey, scope.workspaceId, scope.directory]);
  const refresh = useCallback((probes: Run[] = []) => invoke.current({ probes }), []);
  return { result: snapshot?.result, revision: snapshot?.revision, saved, replaceSaved, busy, failure, feedback, refresh };
}
