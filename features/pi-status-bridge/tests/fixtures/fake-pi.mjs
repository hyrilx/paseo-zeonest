import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

const emit = (value, eol = "\n") => process.stdout.write(JSON.stringify(value) + eol);
const status = (key, text) => ({
  type: "extension_ui_request",
  id: "unchanged",
  method: "setStatus",
  statusKey: key,
  ...(text === undefined ? {} : { statusText: text }),
});
const widget = (key, lines, placement) => ({
  type: "extension_ui_request",
  id: "widget-unchanged",
  method: "setWidget",
  widgetKey: key,
  ...(lines === undefined ? {} : { widgetLines: lines }),
  ...(placement === undefined ? {} : { widgetPlacement: placement }),
});

emit({ type: "arguments", args: process.argv.slice(2), tokenInherited: Boolean(process.env.ZEONEST_PI_STATUS_TOKEN) });
const bytes = Buffer.from(JSON.stringify(status("lens", "😀分析\n" + "long ".repeat(100))) + "\n");
const split = bytes.indexOf(Buffer.from("😀")) + 2;
process.stdout.write(bytes.subarray(0, split));

setTimeout(() => {
  process.stdout.write(bytes.subarray(split));
  if (process.env.TEST_PI_PROBE_MESSAGE_START) {
    // Reproduces an extension calling pi.sendMessage() inside session_start during an MCP probe.
    emit(widget("probe-widget", ["should not publish"]));
    emit({ type: "message_start", message: { role: "custom", content: "startup notice" } });
  }
  const handshakeCommand = process.env.TEST_PI_PROBE
    ? "get_commands"
    : process.env.TEST_PI_HANDSHAKE_COMMAND || "get_state";
  emit({
    type: "response",
    command: handshakeCommand,
    success: true,
    ...(process.env.TEST_PI_LARGE_HANDSHAKE ? { data: "x".repeat(1048577) } : {}),
  });
}, 30);

function emitLarge(value, fragmented = false) {
  const frame = JSON.stringify(value) + "\n";
  if (fragmented) {
    for (let offset = 0; offset < frame.length; offset += 65537) {
      process.stdout.write(frame.slice(offset, offset + 65537));
    }
  } else {
    process.stdout.write(frame);
  }
}

const input = createInterface({ input: process.stdin });
input.on("line", async (line) => {
  if (line === "update") emit(status("lens", "Updated detail"));
  else if (line === "clear") emit(status("lens"));
  else if (line === "widget") emit(widget("progress", ["Step 1", "Step 2"], "belowEditor"));
  else if (line === "widget-same-key") emit(widget("lens", ["Widget line A", "Widget line B"]));
  else if (line === "clear-widget") emit(widget("progress"));
  else if (line === "clear-widget-empty") emit(widget("progress", []));
  else if (line === "widget-too-many-lines") emit(widget("many", Array.from({ length: 513 }, (_, i) => `L${i}`)));
  else if (line === "widget-bad-item") emit(widget("bad-widget", ["ok", 42]));
  else if (line === "crlf-status") {
    const raw = JSON.stringify(status("crlf", "Line via CRLF")) + "\r\n";
    process.stdout.write(raw.slice(0, raw.length - 1));
    process.stdout.write("\n");
  }
  else if (line === "oversized") emit(status("big", "x".repeat(65537)));
  else if (line === "oversized-2") emit(status("big2", "y".repeat(65537)));
  else if (line === "clear-big") emit(status("big"));
  else if (line === "clear-big2") emit(status("big2"));
  else if (line === "overflow-warnings") {
    for (let i = 1; i <= 18; i += 1) {
      emit(status(`w${i}`, "z".repeat(65537)));
    }
  }
  else if (line === "clear-overflow-tail") {
    for (let i = 16; i <= 18; i += 1) {
      emit(status(`w${i}`));
    }
  }
  else if (line === "saturate-and-repeat-overflow") {
    // Fill 15 specific warnings + 256 tracked overflow IDs, then repeat an already-tracked overflow ID.
    for (let i = 1; i <= 271; i += 1) {
      emit(status(`s${i}`, "z".repeat(65537)));
    }
    emit(status("s200", "z".repeat(65537)));
  }
  else if (line === "clear-saturated-overflow") {
    for (let i = 16; i <= 271; i += 1) {
      emit(status(`s${i}`));
    }
  }
  else if (line === "near-budget-and-multibyte-warnings") {
    // Fill ~490,000 bytes across 8 valid statuses (~61,250 chars each), then emit 15 oversized 256-char Chinese keys.
    for (let i = 1; i <= 8; i += 1) {
      emit(status(`fill-${i}`, "a".repeat(61_200)));
    }
    for (let i = 1; i <= 15; i += 1) {
      const mbKey = `汉${String(i).padStart(2, "0")}${"字".repeat(253)}`;
      emit(status(mbKey, "x".repeat(65537)));
    }
  }
  else if (line === "total-budget-overflow-existing") {
    // Push an existing status ("lens") over the total byte budget -> its old text MUST be hidden, not retained.
    emit(status("lens", "a".repeat(65_000)));
  }
  else if (line.startsWith("large-rpc")) {
    const type = line.includes("notify") ? "extension_ui_request" : "tool_execution_end";
    emitLarge(
      {
        type,
        method: "notify",
        data: { type: "extension_ui_request", method: "setStatus", statusKey: "lens", text: "x".repeat(1048577) },
      },
      line.includes("fragmented"),
    );
    emit({ type: "large-rpc-done" });
  }
  else if (line === "large-status-late-key") {
    emitLarge({ type: "extension_ui_request", method: "setStatus", statusText: "x".repeat(1048577), statusKey: "lens" }, true);
    emit({ type: "large-status-done" });
  }
  else if (line.startsWith("large-status")) {
    emitLarge(status("lens", "x".repeat(1048577)), line.includes("fragmented"));
    emit({ type: "large-status-done" });
  }
  else if (line === "large-widget") {
    emitLarge(widget("progress", ["x".repeat(1048577)]), true);
    emit({ type: "large-widget-done" });
  }
  else if (line === "large-widget-late-key") {
    emitLarge({ type: "extension_ui_request", method: "setWidget", widgetLines: ["x".repeat(1048577)], widgetKey: "progress" }, true);
    emit({ type: "large-widget-done" });
  }
  else if (line === "nested") {
    const script = `const value = { token: !!process.env.ZEONEST_PI_STATUS_TOKEN, preload: !!process.env.ZEONEST_PI_STATUS_PRELOAD, options: process.env.NODE_OPTIONS }; console.log(JSON.stringify(value)); console.log(JSON.stringify({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'nested', statusText: 'Must not bridge' }));`;
    const child = await promisify(execFile)(process.execPath, ["-e", script, "--", "--mode", "rpc"]);
    const worker = new Worker(script, { eval: true, stdout: true, argv: ["--mode", "rpc"] });
    let workerText = "";
    worker.stdout.on("data", (chunk) => { workerText += chunk.toString(); });
    await new Promise((resolve, reject) => { worker.on("error", reject); worker.on("exit", resolve); });
    emit({ type: "nested", child: JSON.parse(child.stdout.split("\n")[0]), worker: JSON.parse(workerText.split("\n")[0]) });
  }
  else if (line === "exit") { input.close(); process.exit(7); }
  else emit({ type: "echo", line });
});
