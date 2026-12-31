// Single source of truth for protocol constants shared by observer, bridge, contracts, settings, and UI.

export const PROTOCOL_VERSION = 1 as const;

export const ENV_URL = "ZEONEST_PI_STATUS_URL";
export const ENV_TOKEN = "ZEONEST_PI_STATUS_TOKEN";
export const ENV_PRELOAD = "ZEONEST_PI_STATUS_PRELOAD";
export const ENV_BASE_NODE_OPTIONS = "ZEONEST_PI_STATUS_BASE_NODE_OPTIONS";

export const OBSERVER_ENV_KEYS = [
  ENV_URL,
  ENV_TOKEN,
  ENV_PRELOAD,
  ENV_BASE_NODE_OPTIONS,
] as const;

export const MAX_ENTRIES_PER_SESSION = 128;
export const MAX_KEY_LENGTH = 256;
export const MAX_TEXT_LENGTH = 65_536;
export const MAX_WIDGET_LINES = 512;
export const MAX_COMMAND_LENGTH = 2_048;

export const MAX_WARNINGS_PER_SESSION = 16;
export const MAX_WARNING_LENGTH = 1_024;
export const WARNING_OVERFLOW_ID = "limit:overflow";

export const MAX_LINE_LENGTH = 1_048_576;
export const HEADER_LIMIT = 4_096;

export const MAX_SERIALIZED_BYTES = 500_000;
export const MAX_HTTP_BODY_BYTES = 524_288;

export const MAX_DISCOVERED_KEYS = 128;
export const MAX_PREVIEW_CHARS = 120;
export const MAX_PILL_LABEL_CHARS = 36;

export const STARTUP_LEASE_MS = 30_000;
export const LEASE_MS = 16_000;
export const FLUSH_INTERVAL_MS = 200;
export const HEARTBEAT_TICKS = 25;
export const HTTP_TIMEOUT_MS = 2_000;
export const TRANSPORT_FAIL_LIMIT_MS = 16_000;

export const SETTINGS_ID = "pi-status-bridge-preferences";
export const SETTINGS_SCREEN_ID = "pi-status-bridge-settings";
export const SETTINGS_VERSION = 4 as const;
