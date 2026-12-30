import {
  ENV_BASE_NODE_OPTIONS,
  ENV_PRELOAD,
  ENV_TOKEN,
  ENV_URL,
  FLUSH_INTERVAL_MS,
  HEADER_LIMIT,
  HEARTBEAT_TICKS,
  HTTP_TIMEOUT_MS,
  MAX_ENTRIES_PER_SESSION,
  MAX_KEY_LENGTH,
  MAX_LINE_LENGTH,
  MAX_SERIALIZED_BYTES,
  MAX_TEXT_LENGTH,
  MAX_WARNINGS_PER_SESSION,
  MAX_WIDGET_LINES,
  OBSERVER_ENV_KEYS,
  PROTOCOL_VERSION,
  TRANSPORT_FAIL_LIMIT_MS,
  WARNING_OVERFLOW_ID,
} from "../shared/protocol";

// Standalone Node preload embedded in the server bundle; no runtime source/dependency lookup.
// Constants are injected from shared/protocol.ts so observer and server can never drift.
export const preloadSource = `import { request } from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import { isMainThread } from 'node:worker_threads';

const PROTOCOL_VERSION = ${PROTOCOL_VERSION};
const ENV_URL = ${JSON.stringify(ENV_URL)};
const ENV_TOKEN = ${JSON.stringify(ENV_TOKEN)};
const ENV_PRELOAD = ${JSON.stringify(ENV_PRELOAD)};
const ENV_BASE_NODE_OPTIONS = ${JSON.stringify(ENV_BASE_NODE_OPTIONS)};
const OBSERVER_ENV_KEYS = ${JSON.stringify(OBSERVER_ENV_KEYS)};

const MAX_ENTRIES = ${MAX_ENTRIES_PER_SESSION};
const MAX_KEY_LENGTH = ${MAX_KEY_LENGTH};
const MAX_TEXT_LENGTH = ${MAX_TEXT_LENGTH};
const MAX_WIDGET_LINES = ${MAX_WIDGET_LINES};
const MAX_WARNINGS = ${MAX_WARNINGS_PER_SESSION};
const WARNING_OVERFLOW_ID = ${JSON.stringify(WARNING_OVERFLOW_ID)};
const MAX_LINE_LENGTH = ${MAX_LINE_LENGTH};
const HEADER_LIMIT = ${HEADER_LIMIT};
const MAX_SERIALIZED_BYTES = ${MAX_SERIALIZED_BYTES};
// Reserve headroom so bounded warnings and sequence growth never push a legal packet over MAX_SERIALIZED_BYTES / HTTP 413.
const WARNING_RESERVE_BYTES = 4096;
const MAX_ENTRIES_PACKET_BYTES = MAX_SERIALIZED_BYTES - WARNING_RESERVE_BYTES;
const MAX_OVERFLOW_TRACKED = 256;
const FLUSH_INTERVAL_MS = ${FLUSH_INTERVAL_MS};
const HEARTBEAT_TICKS = ${HEARTBEAT_TICKS};
const HTTP_TIMEOUT_MS = ${HTTP_TIMEOUT_MS};
const TRANSPORT_FAIL_LIMIT_MS = ${TRANSPORT_FAIL_LIMIT_MS};

const REAL_SESSION_COMMANDS = new Set(['get_state', 'prompt', 'new_session', 'switch_session']);

const endpoint = process.env[ENV_URL];
const token = process.env[ENV_TOKEN];
const ownsEnvironment = process.env[ENV_PRELOAD] === import.meta.url;

// Restore only our own NODE_OPTIONS addition before user code runs.
// Children, nested Pi processes, and workers retain user Node options but never bridge credentials.
if (ownsEnvironment) {
  try {
    const base = JSON.parse(process.env[ENV_BASE_NODE_OPTIONS]);
    if (base === null) delete process.env.NODE_OPTIONS;
    else if (typeof base === 'string') process.env.NODE_OPTIONS = base;
  } catch {
    // A malformed launch marker must not prevent Pi from starting.
  }
  for (const name of OBSERVER_ENV_KEYS) {
    delete process.env[name];
  }
}

function detectRpcMode(argv) {
  let mode = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '--mode' && i + 1 < argv.length) {
      mode = argv[++i];
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice(7);
    }
  }
  return mode === 'rpc' || mode === 'rpc-ui';
}

const rpc = detectRpcMode(process.argv.slice(2));
const marker = Symbol.for('zeonest.pi-status-bridge.observer');
const validEndpoint = typeof endpoint === 'string' && /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/snapshot$/.test(endpoint);

if (ownsEnvironment && isMainThread && rpc && validEndpoint && token && !globalThis[marker]) {
  globalThis[marker] = true;
  try {
    install();
  } catch {
    // Observability must never affect Pi launch success.
  }
}

function install() {
  const entries = new Map();
  const warnings = new Map();
  const overflowIds = new Set();
  let active = true;
  let dirty = true;
  let diagnosed = false;
  let sessionReady = false;
  let failuresSince = 0;
  let failures = 0;
  let retryAt = 0;
  let tickCount = 0;
  let sequence = 0;
  let inflight = null;
  let immediateFlush = null;
  let pending = '';
  let skipping = false;
  let timer;

  const OVERFLOW_WARNING = {
    id: WARNING_OVERFLOW_ID,
    key: null,
    message: '存在更多超限状态或小组件未展示',
  };

  function diagnose(message) {
    if (diagnosed) return;
    diagnosed = true;
    try {
      process.stderr.write('[Zeonest Pi status] ' + message + '\\n');
    } catch {}
  }

  function entryId(kind, key) {
    return kind + '\\u0000' + key;
  }

  function warningId(kind, key) {
    return key ? 'limit:' + kind + ':' + key : 'limit:general';
  }

  function syncOverflowWarning() {
    if (overflowIds.size > 0) {
      warnings.set(WARNING_OVERFLOW_ID, OVERFLOW_WARNING);
    } else {
      warnings.delete(WARNING_OVERFLOW_ID);
    }
  }

  function recordWarning(kind, key, message) {
    const id = warningId(kind, key);
    if (warnings.has(id)) {
      warnings.set(id, { id, key, message });
    } else if (warnings.size - (warnings.has(WARNING_OVERFLOW_ID) ? 1 : 0) < MAX_WARNINGS - 1) {
      overflowIds.delete(id);
      warnings.set(id, { id, key, message });
      syncOverflowWarning();
    } else {
      if (overflowIds.has(id)) {
        // Refresh recency without duplicating or latching overflow permanently.
        overflowIds.delete(id);
      } else if (overflowIds.size >= MAX_OVERFLOW_TRACKED) {
        const oldest = overflowIds.values().next().value;
        if (oldest !== undefined) overflowIds.delete(oldest);
      }
      overflowIds.add(id);
      syncOverflowWarning();
    }
    dirty = true;
    diagnose(message);
  }

  function clearWarning(kind, key) {
    const id = warningId(kind, key);
    let changed = warnings.delete(id);
    if (overflowIds.delete(id)) {
      changed = true;
      syncOverflowWarning();
    }
    if (changed) {
      dirty = true;
    }
  }

  function serializeEntriesOnly(seq) {
    return JSON.stringify({
      version: PROTOCOL_VERSION,
      sequence: seq,
      entries: [...entries.values()],
      warnings: [],
    });
  }

  function serializePacket(seq) {
    const entryValues = [...entries.values()];
    const allWarnings = [...warnings.values()];
    const fullBody = JSON.stringify({
      version: PROTOCOL_VERSION,
      sequence: seq,
      entries: entryValues,
      warnings: allWarnings,
    });
    if (Buffer.byteLength(fullBody) <= MAX_SERIALIZED_BYTES) {
      return fullBody;
    }
    // Fold excess specific warnings into WARNING_OVERFLOW_ID so final packet never exceeds MAX_SERIALIZED_BYTES / HTTP 413.
    const fitted = [];
    for (const item of allWarnings) {
      if (item.id === WARNING_OVERFLOW_ID) continue;
      const candidate = JSON.stringify({
        version: PROTOCOL_VERSION,
        sequence: seq,
        entries: entryValues,
        warnings: [...fitted, item, OVERFLOW_WARNING],
      });
      if (Buffer.byteLength(candidate) <= MAX_SERIALIZED_BYTES) {
        fitted.push(item);
      } else {
        break;
      }
    }
    fitted.push(OVERFLOW_WARNING);
    return JSON.stringify({
      version: PROTOCOL_VERSION,
      sequence: seq,
      entries: entryValues,
      warnings: fitted,
    });
  }

  function stopTransport() {
    active = false;
    clearInterval(timer);
    if (immediateFlush !== null) {
      clearImmediate(immediateFlush);
      immediateFlush = null;
    }
    entries.clear();
    warnings.clear();
    overflowIds.clear();
    pending = '';
    skipping = false;
    inflight?.destroy();
    inflight = null;
  }

  function failedTransport() {
    if (!active) return;
    dirty = true;
    const now = Date.now();
    failuresSince ||= now;
    retryAt = now + Math.min(2000, 200 * 2 ** Math.min(++failures, 4));
    if (now - failuresSince >= TRANSPORT_FAIL_LIMIT_MS) {
      stopTransport();
    }
  }

  function scheduleImmediatePublish() {
    if (!active || !sessionReady || immediateFlush !== null) return;
    immediateFlush = setImmediate(() => {
      immediateFlush = null;
      try {
        publish(false);
      } catch {
        stopTransport();
        diagnose('transport stopped; Pi RPC continues normally');
      }
    });
    immediateFlush.unref?.();
  }

  function publish(force = false) {
    if (!active || !sessionReady || inflight || Date.now() < retryAt || (!dirty && !force)) {
      return;
    }
    const body = serializePacket(sequence++);
    dirty = false;
    const req = request(
      endpoint,
      {
        method: 'POST',
        agent: false,
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
      },
      (res) => {
        res.resume();
        res.on('error', () => {
          if (inflight !== req) return;
          inflight = null;
          failedTransport();
          diagnose('bridge response interrupted; Pi RPC continues normally');
        });
        res.on('end', () => {
          if (inflight !== req) return;
          inflight = null;
          if (res.statusCode !== 204) {
            if (res.statusCode === 403 || res.statusCode === 410) {
              stopTransport();
            } else {
              failedTransport();
            }
            diagnose('bridge rejected snapshot (' + res.statusCode + ')');
          } else {
            failuresSince = 0;
            failures = 0;
            retryAt = 0;
          }
        });
      },
    );
    inflight = req;
    req.on('socket', (socket) => socket.unref());
    req.setTimeout(HTTP_TIMEOUT_MS, () => req.destroy(new Error('bridge timeout')));
    req.on('error', () => {
      if (inflight === req) inflight = null;
      failedTransport();
      diagnose('bridge unavailable; Pi RPC continues normally');
    });
    req.end(body);
  }

  function storeEntry(kind, key, nextValue) {
    const id = entryId(kind, key);
    if (!entries.has(id) && entries.size >= MAX_ENTRIES) {
      recordWarning(kind, key, 'More than ' + MAX_ENTRIES + ' statuses; new status skipped');
      return;
    }
    entries.set(id, nextValue);
    if (Buffer.byteLength(serializeEntriesOnly(sequence)) > MAX_ENTRIES_PACKET_BYTES) {
      // Never leave stale text visible when an updated entry exceeds the total byte budget.
      entries.delete(id);
      recordWarning(kind, key, 'Total status size exceeds ' + MAX_SERIALIZED_BYTES + ' bytes; status hidden');
      return;
    }
    clearWarning(kind, key);
    dirty = true;
  }

  function handleSetStatus(event, oversized) {
    const key = event.statusKey;
    const text = event.statusText;
    // A truncated header cannot tell an absent key from one placed after the payload.
    if (oversized && !Object.hasOwn(event, 'statusKey')) return;
    if (typeof key !== 'string' || !key.length || key.length > MAX_KEY_LENGTH) {
      recordWarning('status', null, 'Invalid or oversized status key was skipped');
      return;
    }
    const id = entryId('status', key);
    if (oversized) {
      entries.delete(id);
      recordWarning('status', key, 'Status RPC line exceeds ' + MAX_LINE_LENGTH + ' characters; status hidden');
      return;
    }
    if (text === undefined || text === null) {
      entries.delete(id);
      clearWarning('status', key);
      dirty = true;
      return;
    }
    if (typeof text !== 'string') {
      recordWarning('status', key, 'Non-text status was skipped');
      return;
    }
    if (text.length > MAX_TEXT_LENGTH) {
      entries.delete(id);
      recordWarning('status', key, 'Status exceeds ' + MAX_TEXT_LENGTH + ' characters');
      return;
    }
    storeEntry('status', key, { kind: 'status', key, text });
  }

  function handleSetWidget(event, oversized) {
    const key = event.widgetKey;
    const lines = event.widgetLines;
    const placement = event.widgetPlacement === 'belowEditor' ? 'belowEditor' : 'aboveEditor';
    if (oversized && !Object.hasOwn(event, 'widgetKey')) return;
    if (typeof key !== 'string' || !key.length || key.length > MAX_KEY_LENGTH) {
      recordWarning('widget', null, 'Invalid or oversized widget key was skipped');
      return;
    }
    const id = entryId('widget', key);
    if (oversized) {
      entries.delete(id);
      recordWarning('widget', key, 'Widget RPC line exceeds ' + MAX_LINE_LENGTH + ' characters; widget hidden');
      return;
    }
    if (lines === undefined || lines === null || (Array.isArray(lines) && lines.length === 0)) {
      entries.delete(id);
      clearWarning('widget', key);
      dirty = true;
      return;
    }
    if (!Array.isArray(lines) || lines.some((line) => typeof line !== 'string')) {
      entries.delete(id);
      recordWarning('widget', key, 'Non-text widget was skipped');
      return;
    }
    if (lines.length > MAX_WIDGET_LINES) {
      entries.delete(id);
      recordWarning('widget', key, 'Widget exceeds ' + MAX_WIDGET_LINES + ' lines');
      return;
    }
    const text = lines.join('\\n');
    if (text.length > MAX_TEXT_LENGTH) {
      entries.delete(id);
      recordWarning('widget', key, 'Widget exceeds ' + MAX_TEXT_LENGTH + ' characters');
      return;
    }
    storeEntry('widget', key, { kind: 'widget', key, text, placement });
  }

  function observe(line, oversized = false) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    // Paseo can launch a separate MCP capability probe with the same env that only sends get_commands.
    // Unlock publishing strictly on confirmed real-session RPC responses (never unsolicited session events).
    if (event?.type === 'response' && event.success === true && REAL_SESSION_COMMANDS.has(event.command)) {
      if (!sessionReady) {
        sessionReady = true;
        if (entries.size > 0 || warnings.size > 0) {
          scheduleImmediatePublish();
        }
      }
      return;
    }
    if (event?.type !== 'extension_ui_request') return;
    if (event.method === 'setStatus') {
      handleSetStatus(event, oversized);
    } else if (event.method === 'setWidget') {
      handleSetWidget(event, oversized);
    }
  }

  // Pi emits routing fields (type, id, method, statusKey/widgetKey) before large payloads.
  // On overflow retain only a bounded header copy so large tool outputs/images pass through without false warnings.
  function observeOversized(prefix) {
    let depth = 0;
    let quoted = false;
    let escaped = false;
    let end = -1;
    for (let index = 0; index < prefix.length; index++) {
      const char = prefix[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') {
        quoted = true;
      } else if (char === '{' || char === '[') {
        depth++;
      } else if (char === '}' || char === ']') {
        depth--;
      } else if (char === ',' && depth === 1) {
        end = index;
      }
    }
    // Parse only complete top-level fields, never embedded JSON/text in payloads.
    if (end >= 0) {
      observe(prefix.slice(0, end) + '}', true);
    }
  }

  const decoder = new StringDecoder('utf8');

  function copyHeader(tail) {
    const prefix = pending.slice(0, HEADER_LIMIT) + tail.slice(0, Math.max(0, HEADER_LIMIT - pending.length));
    // Independent copy prevents V8 sliced strings from retaining a huge write buffer.
    return Buffer.from(prefix).toString('utf8');
  }

  function stripTrailingCr(line) {
    return line.endsWith('\\r') ? line.slice(0, -1) : line;
  }

  function tap(chunk) {
    const text = decoder.write(chunk);
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      if (text[index] !== '\\n') continue;
      const part = text.slice(start, index);
      if (!skipping && pending.length + part.length <= MAX_LINE_LENGTH) {
        observe(stripTrailingCr(pending + part));
      } else {
        observeOversized(skipping ? pending : copyHeader(part));
      }
      pending = '';
      skipping = false;
      start = index + 1;
    }
    if (!skipping) {
      const tail = text.slice(start);
      if (pending.length + tail.length <= MAX_LINE_LENGTH) {
        pending += tail;
      } else {
        pending = copyHeader(tail);
        skipping = true;
      }
    }
  }

  const originalWrite = process.stdout.write;
  // Pi's takeOverStdout() binds this function as its raw RPC writer.
  // Never replace arguments/callbacks, await HTTP, retry writes, or override the return value.
  process.stdout.write = function (...args) {
    const result = Reflect.apply(originalWrite, this, args);
    if (active) {
      try {
        const [chunk, encoding] = args;
        const buffer = typeof chunk === 'string'
          ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8')
          : chunk;
        tap(buffer);
      } catch {
        stopTransport();
        diagnose('observer stopped; Pi RPC continues normally');
      }
    }
    return result;
  };

  timer = setInterval(() => {
    try {
      publish(++tickCount % HEARTBEAT_TICKS === 0);
    } catch {
      stopTransport();
      diagnose('transport stopped; Pi RPC continues normally');
    }
  }, FLUSH_INTERVAL_MS);
  timer.unref();
  process.once('exit', stopTransport);
}
`;
