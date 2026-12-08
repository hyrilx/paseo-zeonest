export interface UsageIconDefinition {
  readonly id: UsageIconId;
  readonly label: string;
  readonly path: string;
  readonly svg: string;
}

const SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';

function makeSvg(body: string): string {
  return `${SVG_OPEN}${body}</svg>`;
}

export const USAGE_ICON_CATALOG = [
  {
    id: "gauge",
    label: "仪表盘",
    path: "assets/usage-icons/gauge.svg",
    svg: makeSvg('<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>'),
  },
  {
    id: "wallet",
    label: "钱包",
    path: "assets/usage-icons/wallet.svg",
    svg: makeSvg('<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>'),
  },
  {
    id: "coins",
    label: "代币",
    path: "assets/usage-icons/coins.svg",
    svg: makeSvg('<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/><path d="m16.71 13.88.7.71-2.82 2.82"/>'),
  },
  {
    id: "credit-card",
    label: "账单",
    path: "assets/usage-icons/credit-card.svg",
    svg: makeSvg('<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>'),
  },
  {
    id: "server",
    label: "网关",
    path: "assets/usage-icons/server.svg",
    svg: makeSvg('<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>'),
  },
  {
    id: "cloud",
    label: "云端",
    path: "assets/usage-icons/cloud.svg",
    svg: makeSvg('<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>'),
  },
  {
    id: "cpu",
    label: "算力",
    path: "assets/usage-icons/cpu.svg",
    svg: makeSvg('<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>'),
  },
  {
    id: "sparkles",
    label: "智能",
    path: "assets/usage-icons/sparkles.svg",
    svg: makeSvg('<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>'),
  },
  {
    id: "zap",
    label: "高速",
    path: "assets/usage-icons/zap.svg",
    svg: makeSvg('<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>'),
  },
  {
    id: "flame",
    label: "热度",
    path: "assets/usage-icons/flame.svg",
    svg: makeSvg('<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>'),
  },
  {
    id: "activity",
    label: "监控",
    path: "assets/usage-icons/activity.svg",
    svg: makeSvg('<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>'),
  },
  {
    id: "bar-chart",
    label: "统计",
    path: "assets/usage-icons/bar-chart.svg",
    svg: makeSvg('<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M7 16v-4"/><path d="M12 16V8"/><path d="M17 16V5"/>'),
  },
  {
    id: "database",
    label: "数据",
    path: "assets/usage-icons/database.svg",
    svg: makeSvg('<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>'),
  },
  {
    id: "globe",
    label: "路由",
    path: "assets/usage-icons/globe.svg",
    svg: makeSvg('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>'),
  },
  {
    id: "key",
    label: "密钥",
    path: "assets/usage-icons/key.svg",
    svg: makeSvg('<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>'),
  },
  {
    id: "layers",
    label: "聚合",
    path: "assets/usage-icons/layers.svg",
    svg: makeSvg('<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>'),
  },
  {
    id: "shield",
    label: "企业",
    path: "assets/usage-icons/shield.svg",
    svg: makeSvg('<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>'),
  },
  {
    id: "terminal",
    label: "终端",
    path: "assets/usage-icons/terminal.svg",
    svg: makeSvg('<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>'),
  },
  {
    id: "bot",
    label: "模型",
    path: "assets/usage-icons/bot.svg",
    svg: makeSvg('<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>'),
  },
  {
    id: "rocket",
    label: "加速",
    path: "assets/usage-icons/rocket.svg",
    svg: makeSvg('<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>'),
  },
] as const;

export type UsageIconId = (typeof USAGE_ICON_CATALOG)[number]["id"];

export const USAGE_ICON_IDS: readonly UsageIconId[] = USAGE_ICON_CATALOG.map((item) => item.id);

export const DEFAULT_USAGE_ICON: UsageIconId = "gauge";

const iconById = new Map<string, UsageIconDefinition>(
  USAGE_ICON_CATALOG.map((item) => [item.id, item]),
);

export function isUsageIconId(value: string): value is UsageIconId {
  return iconById.has(value);
}

export function getUsageIcon(id: string | undefined): UsageIconDefinition {
  return (id ? iconById.get(id) : undefined) ?? USAGE_ICON_CATALOG[0];
}

export function usageIconPath(id: string | undefined): string {
  return getUsageIcon(id).path;
}
