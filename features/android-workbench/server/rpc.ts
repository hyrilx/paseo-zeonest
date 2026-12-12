import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  clearLogcatRpc,
  connectWirelessRpc,
  disconnectWirelessRpc,
  explorerDeleteRpc,
  explorerDownloadBytesRpc,
  explorerDownloadToHostRpc,
  explorerListDebuggableRpc,
  explorerListRpc,
  explorerMkdirRpc,
  explorerPreviewRpc,
  explorerRenameRpc,
  explorerUploadBytesRpc,
  explorerUploadFromHostRpc,
  getStateRpc,
  hostBrowseRpc,
  launchEmulatorRpc,
  launchExternalScrcpyRpc,
  listDevicesRpc,
  listProcessesRpc,
  logcatSubscription,
  mirrorInputRpc,
  mirrorSubscription,
  screenshotRpc,
  updateStateRpc,
} from "../shared/contracts";
import { getActiveService, isGenerationCurrent } from "./activation";
import type { AndroidWorkbenchService } from "./service";

export default function contributeRpc(server: PluginServerContext) {
  let stopped = false;
  const activeClosers = new Set<(err?: Error) => void>();

  const requireService = (): { service: AndroidWorkbenchService; generation: number } => {
    if (stopped) {
      throw new Error("工作台：Android 已停止，拒绝执行请求。");
    }
    const active = getActiveService();
    if (!active) {
      throw new Error("工作台：Android 未启用，请在 Zeonest 功能集启用后重载插件。");
    }
    return active;
  };

  const runGuarded = async <T>(fn: (service: AndroidWorkbenchService) => Promise<T>): Promise<T> => {
    const { service, generation } = requireService();
    const result = await fn(service);
    if (stopped || !isGenerationCurrent(generation, service)) {
      throw new Error("工作台：Android 已停止或已重载，结果已丢弃。");
    }
    return result;
  };

  server.handle(listDevicesRpc, () => runGuarded((svc) => svc.listDevices()));
  server.handle(connectWirelessRpc, (input) => runGuarded((svc) => svc.connectWireless(input.address)));
  server.handle(disconnectWirelessRpc, (input) => runGuarded((svc) => svc.disconnectWireless(input.address)));
  server.handle(launchEmulatorRpc, (input) => runGuarded((svc) => svc.launchEmulator(input.avdName)));
  server.handle(getStateRpc, () => runGuarded((svc) => svc.getState()));
  server.handle(updateStateRpc, (input) => runGuarded((svc) => svc.updateState(input)));

  // Logcat
  server.handle(clearLogcatRpc, (input) =>
    runGuarded(async (svc) => {
      await svc.clearLogcat(input.serial, input.buffers);
      return { ok: true };
    }),
  );
  server.handle(listProcessesRpc, (input) =>
    runGuarded(async (svc) => ({ processes: await svc.listProcesses(input.serial) })),
  );
  server.handle(logcatSubscription, (input, ctx) => {
    const { service, generation } = requireService();
    return new Promise<void>((resolve, reject) => {
      let finished = false;
      let stopStream: (() => void) | null = null;

      const finish = (err?: Error) => {
        if (finished) return;
        finished = true;
        activeClosers.delete(finish);
        stopStream?.();
        stopStream = null;
        if (err) reject(err);
        else resolve();
      };

      activeClosers.add(finish);
      ctx.signal.addEventListener("abort", () => finish(), { once: true });

      void service
        .startLogcatStream(input, {
          onEvent(ev) {
            if (finished || ctx.signal.aborted || stopped || !isGenerationCurrent(generation, service)) {
              finish(new Error("工作台：Android 已停止。"));
              return;
            }
            void ctx.push(ev).catch(() => finish());
          },
          onClose(err) {
            finish(err);
          },
        })
        .then((stop) => {
          if (finished || ctx.signal.aborted || stopped || !isGenerationCurrent(generation, service)) {
            stop();
            finish();
            return;
          }
          stopStream = stop;
        })
        .catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
    });
  });

  // Device Explorer
  server.handle(explorerListRpc, (input) => runGuarded((svc) => svc.listDirectory(input)));
  server.handle(explorerListDebuggableRpc, (input) =>
    runGuarded(async (svc) => ({ packages: await svc.listDebuggable(input.serial) })),
  );
  server.handle(explorerPreviewRpc, (input) => runGuarded((svc) => svc.previewFile(input)));
  server.handle(explorerUploadBytesRpc, (input) => runGuarded((svc) => svc.uploadBytes(input)));
  server.handle(explorerUploadFromHostRpc, (input) => runGuarded((svc) => svc.uploadFromHost(input)));
  server.handle(explorerDownloadBytesRpc, (input) => runGuarded((svc) => svc.downloadBytes(input)));
  server.handle(explorerDownloadToHostRpc, (input) => runGuarded((svc) => svc.downloadToHost(input)));
  server.handle(explorerMkdirRpc, (input) => runGuarded((svc) => svc.mkdir(input)));
  server.handle(explorerRenameRpc, (input) => runGuarded((svc) => svc.rename(input)));
  server.handle(explorerDeleteRpc, (input) => runGuarded((svc) => svc.deletePaths(input)));
  server.handle(hostBrowseRpc, (input) => runGuarded((svc) => svc.browseHost(input.path)));

  // Mirror & Scrcpy
  server.handle(mirrorSubscription, (input, ctx) => {
    const { service, generation } = requireService();
    return new Promise<void>((resolve, reject) => {
      let finished = false;
      let stopStream: (() => void) | null = null;
      let pushing = false;
      let pendingDataFrame: Uint8Array | null = null;

      const finish = (err?: Error) => {
        if (finished) return;
        finished = true;
        pendingDataFrame = null;
        activeClosers.delete(finish);
        stopStream?.();
        stopStream = null;
        if (err) reject(err);
        else resolve();
      };

      const pushFrame = (frame: Uint8Array) => {
        if (finished || ctx.signal.aborted || stopped || !isGenerationCurrent(generation, service)) {
          finish(new Error("工作台：Android 已停止。"));
          return;
        }
        // Always deliver meta (0x01) and H.264 config (0x02) immediately; apply latest-frame
        // backpressure only to PNG screencap frames (0x04) so slow clients never accumulate lag.
        const isDroppablePng = frame[0] === 0x04;
        if (isDroppablePng && pushing) {
          pendingDataFrame = frame;
          return;
        }
        pushing = true;
        void ctx
          .push(frame)
          .then(() => {
            pushing = false;
            if (pendingDataFrame && !finished) {
              const next = pendingDataFrame;
              pendingDataFrame = null;
              pushFrame(next);
            }
          })
          .catch(() => finish());
      };

      activeClosers.add(finish);
      ctx.signal.addEventListener("abort", () => finish(), { once: true });

      void service
        .startMirrorStream(input, {
          onFrame: pushFrame,
          onClose(err) {
            finish(err);
          },
        })
        .then((stop) => {
          if (finished || ctx.signal.aborted || stopped || !isGenerationCurrent(generation, service)) {
            stop();
            finish();
            return;
          }
          stopStream = stop;
        })
        .catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
    });
  });

  server.handle(mirrorInputRpc, (input) =>
    runGuarded((svc) => svc.sendMirrorInput(input.serial, input.event)),
  );
  server.handle(screenshotRpc, (input) => runGuarded((svc) => svc.takeScreenshot(input.serial)));
  server.handle(launchExternalScrcpyRpc, (input) =>
    runGuarded((svc) => svc.launchScrcpy(input.serial, input.extraArgs)),
  );

  return () => {
    stopped = true;
    for (const close of [...activeClosers]) {
      close(new Error("工作台：Android 插件已停止。"));
    }
    activeClosers.clear();
  };
}
