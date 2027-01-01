import { del, get, HttpError, post, put } from "../../router";
import { collection } from "../../store";
import { sse } from "../../sse";
import { demoJobs, onDemoJob } from "../../jobs";
import { isRecording } from "../../recording";
import { hosts } from "../hosts";
import type { MaintenanceWindow } from "@/types/alerts/types";

const P = "/plugin-api/alerts";

type Severity = "info" | "success" | "warning" | "critical";
interface AlertItem {
  id: number;
  source: string;
  category: string;
  severity: Severity;
  title: string;
  body: string | null;
  link: { tab?: string; url?: string } | null;
  context: Record<string, unknown> | null;
  deliveries: Array<{
    channelId: number;
    name: string;
    ok: boolean;
    error?: string;
  }> | null;
  readAt: string | null;
  createdAt: string;
}

const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function item(
  id: number,
  source: string,
  category: string,
  severity: Severity,
  title: string,
  body: string,
  minutes: number,
  read = false,
  link: AlertItem["link"] = null,
): AlertItem {
  return {
    id,
    source,
    category,
    severity,
    title,
    body,
    link,
    context: null,
    deliveries:
      severity === "critical"
        ? [{ channelId: 1, name: "Ops Discord", ok: true }]
        : null,
    readAt: read ? ago(minutes - 1) : null,
    createdAt: ago(minutes),
  };
}

const SEED: AlertItem[] = [
  item(
    1,
    "host-metrics",
    "host.disk",
    "warning",
    "nas disk at 81%",
    "/srv/data on nas is above the 80% threshold.",
    7,
  ),
  item(
    2,
    "core",
    "host.status",
    "critical",
    "media-server is offline",
    "No answer to status checks for 5 minutes.",
    18,
    false,
    { tab: "dashboard" },
  ),
  item(
    3,
    "automations",
    "automation.run",
    "success",
    "Nightly backup finished",
    "backup-runner completed in 12m 43s.",
    62,
  ),
  item(
    4,
    "acme-ssl",
    "tls.renewal",
    "info",
    "Certificate renews in 9 days",
    "grafana.home.arpa expires on Oct 17.",
    180,
    true,
  ),
  item(
    5,
    "termix",
    "announcement",
    "info",
    "Termix 27.1.0 is out",
    "Every tool built in, the new layout, Arabic and Hebrew and more.",
    600,
    true,
    { url: "https://github.com/Termix-SSH/Termix/releases" },
  ),
  item(
    6,
    "host-metrics",
    "host.cpu",
    "warning",
    "db-primary CPU above 90%",
    "Sustained for 10 minutes. Back to 72% now.",
    1440,
    true,
  ),
];
const items = collection<AlertItem>("alerts-items", () => SEED);
const channels = collection("alerts-channels", () => [
  {
    id: 1,
    name: "Ops Discord",
    type: "discord",
    enabled: true,
    createdAt: ago(9000),
    usable: true,
    config: { webhookUrl: "https://discord.com/api/webhooks/demo" },
  },
  {
    id: 2,
    name: "Phone (ntfy)",
    type: "ntfy",
    enabled: true,
    createdAt: ago(8000),
    usable: true,
    config: { server: "https://ntfy.sh", topic: "termix-demo" },
    quiet: {
      days: [0, 1, 2, 3, 4, 5, 6],
      from: "22:00",
      to: "07:00",
      zone: "America/Chicago",
    },
  },
  {
    id: 3,
    name: "On-call email",
    type: "email",
    enabled: false,
    createdAt: ago(7000),
    usable: true,
    config: { to: "oncall@example.com" },
    summary: {
      every: "daily",
      day: 1,
      time: "08:00",
      zone: "America/Chicago",
      urgent: true,
      sendEmpty: false,
    },
  },
]);
const rules = collection("alerts-rules", () => [
  {
    id: 1,
    name: "Anything critical",
    match: "*",
    minSeverity: "critical",
    channelIds: [1, 2],
    enabled: true,
    repeatMinutes: 15,
    repeatCount: 3,
    escalateChannelId: 3,
  },
  {
    id: 2,
    name: "Disk warnings",
    match: "host.disk",
    minSeverity: "warning",
    channelIds: [1],
    enabled: true,
    repeatMinutes: 0,
    repeatCount: 0,
    escalateChannelId: null,
  },
  {
    id: 3,
    name: "Backups",
    match: "automation.*",
    minSeverity: "info",
    channelIds: [3],
    enabled: false,
    repeatMinutes: 0,
    repeatCount: 0,
    escalateChannelId: null,
  },
]);

const unreadCount = () => items.all().filter((i) => !i.readAt).length;

get(`${P}/items`, (req) => {
  let list = [...items.all()].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  if (req.query.unread === "true") list = list.filter((i) => !i.readAt);
  if (req.query.severity)
    list = list.filter((i) => i.severity === req.query.severity);
  if (req.query.source)
    list = list.filter((i) => i.source === req.query.source);
  return {
    items: list.slice(0, Number(req.query.limit) || 100),
    unread: unreadCount(),
  };
});
get(`${P}/unread`, () => ({ count: unreadCount() }));
post(`${P}/items/read`, (req) => {
  const {
    ids,
    all,
    read = true,
  } = req.body as { ids?: number[]; all?: boolean; read?: boolean };
  const stamp = read ? new Date().toISOString() : null;
  let count = 0;
  for (const i of items.all()) {
    if (all || ids?.includes(i.id)) {
      items.patch(i.id, { readAt: stamp });
      count += 1;
    }
  }
  broadcast("unread", { count: unreadCount() });
  return { count };
});
del(`${P}/items/:id`, (req) => {
  items.remove(req.params.id);
  return { success: true };
});
del(`${P}/items`, (req) => {
  const before = items.all().length;
  items.replace(
    req.query.read === "true" ? items.all().filter((i) => !i.readAt) : [],
  );
  return { removed: before - items.all().length };
});
get(`${P}/categories`, () => [
  ...new Map(
    items
      .all()
      .map((i) => [
        `${i.source}:${i.category}`,
        { source: i.source, category: i.category },
      ]),
  ).values(),
]);
get(`${P}/meta`, () => ({
  emailAvailable: true,
  channelTypes: ["webhook", "ntfy", "discord", "email"],
}));
post(`${P}/mail/test`, () => ({ success: true }));
get(`${P}/channels`, () =>
  channels.all().map(({ config: _c, ...rest }) => rest),
);
get(`${P}/channels/:id`, (req) => {
  const found = channels.find(req.params.id);
  if (!found) throw new HttpError(404, { error: "Channel not found" });
  return found;
});
post(`${P}/channels`, (req) => {
  const body = req.body as {
    name: string;
    type: string;
    config: Record<string, unknown>;
    enabled?: boolean;
  };
  const record = {
    id: channels.nextId(),
    enabled: true,
    usable: true,
    createdAt: new Date().toISOString(),
    ...body,
  };
  channels.insert(record as never);
  return record;
});
put(`${P}/channels/:id`, (req) =>
  channels.patch(req.params.id, req.body as never),
);
del(`${P}/channels/:id`, (req) => {
  channels.remove(req.params.id);
  return { success: true };
});
post(`${P}/channels/:id/test`, () => ({ success: true }));
get(`${P}/rules`, () => rules.all());
post(`${P}/rules`, (req) => {
  const record = { id: rules.nextId(), ...(req.body as object) };
  rules.insert(record as never);
  return record;
});
put(`${P}/rules/:id`, (req) => rules.patch(req.params.id, req.body as never));
del(`${P}/rules/:id`, (req) => {
  rules.remove(req.params.id);
  return { success: true };
});

// Maintenance windows
type Window = Omit<MaintenanceWindow, "active" | "until"> & {
  hostName: string | null;
};
const windows = collection<Window>("alerts-maintenance", () => [
  {
    id: 1,
    hostId: 5,
    folder: null,
    reason: "Memory upgrade",
    startsAt: ago(20),
    endsAt: ago(-100),
    repeat: null,
    createdBy: "demo",
    createdAt: ago(20),
    hostName: "cache-01",
  },
  {
    id: 2,
    hostId: null,
    folder: "Homelab",
    reason: "Weekly updates",
    startsAt: null,
    endsAt: null,
    repeat: { days: [0], from: "02:00", to: "04:00", zone: "America/Chicago" },
    createdBy: "demo",
    createdAt: ago(20_000),
    hostName: null,
  },
]);
function viewWindow(row: Window) {
  const active = Boolean(row.endsAt && Date.parse(row.endsAt) > Date.now());
  return {
    ...row,
    active,
    until: active ? row.endsAt : null,
    canRemove: true,
  };
}
get(`${P}/maintenance`, () => windows.all().map(viewWindow));
get(`${P}/maintenance/hosts`, () =>
  windows
    .all()
    .map(viewWindow)
    .filter((w) => w.active && w.hostId !== null)
    .map((w) => ({
      hostId: w.hostId,
      windowId: w.id,
      until: w.until,
      by: w.createdBy,
      reason: w.reason,
    })),
);
post(`${P}/maintenance`, (req) => {
  const body = req.body as {
    hostId?: number;
    folder?: string;
    minutes?: number;
    until?: string;
    repeat?: MaintenanceWindow["repeat"];
    reason?: string;
  };
  const now = new Date().toISOString();
  const endsAt = body.minutes
    ? new Date(Date.now() + body.minutes * 60_000).toISOString()
    : (body.until ?? null);
  return viewWindow(
    windows.insert({
      id: windows.nextId(),
      hostId: body.hostId ?? null,
      folder: body.folder ?? null,
      reason: body.reason ?? null,
      startsAt: endsAt ? now : null,
      endsAt,
      repeat: body.repeat ?? null,
      createdBy: "demo",
      createdAt: now,
      hostName: body.hostId ? (hosts.find(body.hostId)?.name ?? null) : null,
    }),
  );
});
del(`${P}/maintenance/:id`, (req) => {
  windows.remove(req.params.id);
  return { success: true };
});

// Browsers that get alerts
get(`${P}/browsers`, () => []);
get(`${P}/browsers/key`, () => ({
  key: "BDemoOnlyPublicKeyThatSendsNothing0000000000000000000000000000000000000000000000000000",
}));

// The live stream: the unread count on connect, then a fresh alert now and
// then so the toaster and badge have something to do.
const streams = new Set<(event: string, data: unknown) => void>();
function broadcast(event: string, data: unknown) {
  for (const send of streams) send(event, data);
}

const LIVE: Array<
  Omit<
    AlertItem,
    "id" | "createdAt" | "readAt" | "context" | "deliveries" | "link"
  >
> = [
  {
    source: "host-metrics",
    category: "host.memory",
    severity: "warning",
    title: "proxmox memory at 88%",
    body: "Three VMs are ballooning. Consider moving one.",
  },
  {
    source: "core",
    category: "host.status",
    severity: "success",
    title: "media-server is back online",
    body: "Answered status checks again after 4 minutes.",
  },
  {
    source: "automations",
    category: "automation.run",
    severity: "success",
    title: "Rotate logs finished",
    body: "Ran on 6 hosts with no errors.",
  },
  {
    source: "tunnels",
    category: "tunnel.status",
    severity: "info",
    title: "Tunnel pihole-dns reconnected",
    body: "Local port 8053 is forwarding again.",
  },
];
let liveIndex = 0;
let liveTimer: ReturnType<typeof setInterval> | null = null;

function pushLive() {
  const next = LIVE[liveIndex % LIVE.length];
  liveIndex += 1;
  const record: AlertItem = {
    ...next,
    id: items.nextId(),
    link: null,
    context: null,
    deliveries: null,
    readAt: null,
    createdAt: new Date().toISOString(),
  };
  items.insert(record);
  broadcast("item", record);
  broadcast("unread", { count: unreadCount() });
}

sse(
  (path) => path === "/events" || path === `${P}/stream`,
  (send, _close, path) => {
    streams.add(send);
    send("unread", { count: unreadCount() });
    const stopJobs =
      path === "/events" ? onDemoJob((job) => send("jobs", [job])) : undefined;
    if (path === "/events") send("jobs-snapshot", demoJobs());
    if (!liveTimer && !isRecording()) {
      setTimeout(pushLive, 45_000);
      liveTimer = setInterval(pushLive, 150_000);
    }
    return () => {
      streams.delete(send);
      stopJobs?.();
    };
  },
);
