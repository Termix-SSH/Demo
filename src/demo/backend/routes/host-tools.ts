/**
 * Smart folders, known hosts, the trash, host sources, Find on network and the
 * details of open connections. Answers follow core's host routes.
 */

import { del, get, HttpError, patch, post, put } from "../router";
import { collection, value } from "../store";
import { credentials, hosts } from "./hosts";
import { purgeTrash, takeFromTrash, trashSummary } from "../trash";
import { DEMO_OFFLINE_HOSTS } from "../../fixtures/hosts";
import type { SmartFolder, SmartFolderRules } from "@/types/smart-folders";
import type { KnownHostRow } from "@/types/known-hosts";
import type { ConnectionDetails } from "@/types/connection-details";
import type { ScanInfo, ScanRow } from "@/types/host-scan";
import type { HostSourceInfo, SourceTypeInfo } from "@/types/host-sources";

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

// Smart folders
const smartFolders = collection<SmartFolder>("smart-folders", () => [
  {
    id: 1,
    syncId: "demo-smart-1",
    name: "Offline",
    rules: {
      match: "all",
      rules: [{ field: "status", values: ["offline"] }],
    },
  },
  {
    id: 2,
    syncId: "demo-smart-2",
    name: "Databases",
    rules: {
      match: "any",
      rules: [
        { field: "tag", values: ["postgres", "redis"] },
        { field: "text", values: ["db-"] },
      ],
    },
  },
  {
    id: 3,
    syncId: "demo-smart-3",
    name: "Not opened in a month",
    rules: {
      match: "all",
      rules: [{ field: "lastUsed", days: 30, older: true }],
    },
  },
]);

get("/host/smart-folders", () => smartFolders.all());
post("/host/smart-folders", (req) => {
  const body = req.body as { name: string; rules: SmartFolderRules };
  const id = smartFolders.nextId();
  return smartFolders.insert({ id, syncId: `demo-smart-${id}`, ...body });
});
put("/host/smart-folders/:id", (req) => {
  const row = smartFolders.patch(req.params.id, req.body as SmartFolder);
  if (!row) throw new HttpError(404, { error: "Folder not found" });
  return row;
});
del("/host/smart-folders/:id", (req) => {
  smartFolders.remove(req.params.id);
});

// When each host was last opened, and the system it reported.
const SYSTEMS = [
  "ubuntu",
  "ubuntu",
  "debian",
  "debian",
  "alpine",
  "debian",
  "proxmox",
  "truenas",
  "raspberrypi",
  "ubuntu",
];
const usage = value<Record<string, { lastUsedAt: string; os: string | null }>>(
  "host-usage",
  () =>
    Object.fromEntries(
      SYSTEMS.map((os, i) => [
        String(i + 1),
        { lastUsedAt: daysAgo([0, 1, 1, 3, 6, 0, 2, 9, 48, 17][i]), os },
      ]),
    ),
);
get("/host/usage", () =>
  Object.entries(usage.get()).map(([hostId, entry]) => ({
    hostId: Number(hostId),
    ...entry,
  })),
);
put("/host/usage/:hostId", (req) => {
  const { used, os } = (req.body ?? {}) as { used?: boolean; os?: string };
  usage.update((all) => {
    const before = all[req.params.hostId] ?? { lastUsedAt: null, os: null };
    return {
      ...all,
      [req.params.hostId]: {
        lastUsedAt: used ? new Date().toISOString() : before.lastUsedAt!,
        os: os ?? before.os,
      },
    };
  });
});

// Saved server keys
const forgotten = value<number[]>("forgotten-host-keys", () => []);
const PRINTS = [
  "Qm8kV2pT5xYc0nRf3hJd7sLa9wZe1uBg4tKi6oPq2vM",
  "d3Tn6yHs0qLb9fKw2mXa7cRe4pVj1uZg8iOo5tNk0rE",
  "7aYf2kQm9dXw4sLc1hVt8pRn3bJe6zUg0oIi5mTq2xC",
];

function knownHosts(): KnownHostRow[] {
  return hosts
    .all()
    .filter(
      (h) =>
        (h.connectionType ?? "ssh") === "ssh" &&
        !DEMO_OFFLINE_HOSTS.has(h.id) &&
        !forgotten.get().includes(h.id),
    )
    .map((h, i) => ({
      hostId: h.id,
      name: h.name,
      address: h.ip,
      port: h.port,
      keyType: i % 4 === 3 ? "ssh-rsa" : "ssh-ed25519",
      fingerprint: `SHA256:${PRINTS[i % PRINTS.length]}`,
      firstSeen: daysAgo(130 - i * 3),
      changedAt: i === 2 ? daysAgo(12) : null,
      changedCount: i === 2 ? 1 : 0,
      trustedBy: "demo",
      canForget: true,
      exportable: true,
    }));
}

get("/host/known-hosts", () => knownHosts());
post("/host/known-hosts/forget", (req) => {
  const { hostIds = [] } = (req.body ?? {}) as { hostIds?: number[] };
  forgotten.update((ids) => [...ids, ...hostIds]);
  return { forgotten: hostIds, refused: [] };
});
post("/host/known-hosts/import/preview", () => ({
  rows: knownHosts()
    .slice(0, 3)
    .map((row, i) => ({
      hostId: row.hostId,
      name: row.name,
      address: row.address,
      port: row.port,
      status: (["same", "new", "conflict"] as const)[i],
      keyType: row.keyType,
      fingerprint: row.fingerprint,
      storedKeyType: i === 1 ? null : row.keyType,
      storedFingerprint: i === 1 ? null : `SHA256:${PRINTS[(i + 1) % 3]}`,
      canImport: i !== 0,
    })),
  skipped: [{ line: 7, reason: "pattern" }],
  unmatched: 2,
  truncated: false,
  revokedHosts: [],
}));
post("/host/known-hosts/import/apply", () => ({
  added: 1,
  replaced: 0,
  kept: 2,
}));
get("/host/known-hosts/export", () => ({
  content: knownHosts()
    .map(
      (row) =>
        `${row.address} ${row.keyType} AAAAC3NzaC1lZDI1NTE5AAAAIDemoOnly`,
    )
    .join("\n"),
  missing: 0,
}));

// What the open connections agreed on
get("/host/db/host/:id/connection-details", (req): ConnectionDetails[] => {
  const host = hosts.find(req.params.id);
  if (!host || DEMO_OFFLINE_HOSTS.has(host.id)) return [];
  if ((host.connectionType ?? "ssh") !== "ssh") return [];
  const same = { toServer: "none", toClient: "none" };
  return [
    {
      id: `demo-connection-${host.id}`,
      hostId: host.id,
      purpose: "terminal",
      since: new Date(Date.now() - 23 * 60_000).toISOString(),
      address: host.ip,
      port: host.port,
      username: host.username,
      serverVersion: "SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.5",
      keyExchange: "curve25519-sha256",
      hostKeyAlgorithm: "ssh-ed25519",
      hostKeyFingerprint: `SHA256:${PRINTS[host.id % PRINTS.length]}`,
      cipher: {
        toServer: "chacha20-poly1305@openssh.com",
        toClient: "chacha20-poly1305@openssh.com",
      },
      mac: { toServer: "", toClient: "" },
      compression: same,
      login: ["publickey"],
      path:
        host.id === 6
          ? []
          : [
              {
                kind: "jump",
                name: "bastion",
                address: "203.0.113.14",
                port: 22,
                login: ["publickey"],
              },
            ],
    },
  ];
});

patch("/host/db/host/:id/notes", (req) => {
  const { notes } = req.body as { notes: string };
  hosts.patch(req.params.id, { notes });
  return { success: true, notes };
});

// Trash
function restore(id: string) {
  const entry = takeFromTrash(id);
  if (!entry) throw new HttpError(404, { error: "Not in the trash" });
  if (entry.record) {
    const list = entry.kind === "credential" ? credentials : hosts;
    for (const record of [entry.record].flat()) list.insert(record as never);
  }
  return { name: entry.name, notes: [] };
}

const trashDays = value("trash-days", () => 30);
get("/host/trash", () => ({
  days: trashDays.get(),
  items: trashSummary(["host", "folder"], trashDays.get()),
}));
post("/host/trash/:id/restore", (req) => restore(req.params.id));
del("/host/trash", (req) => purgeTrash(["host", "folder"], req.query.ids));
get("/host/trash/settings", () => ({ days: trashDays.get(), max: 365 }));
put("/host/trash/settings", (req) => ({
  days: trashDays.set((req.body as { days: number }).days),
  max: 365,
}));
get("/credentials/trash", () => ({
  days: trashDays.get(),
  items: trashSummary(["credential"], trashDays.get()),
}));
post("/credentials/trash/:id/restore", (req) => restore(req.params.id));
del("/credentials/trash", (req) => purgeTrash(["credential"], req.query.ids));

// Host sources
const field = (
  source: string,
  key: string,
  extra: Record<string, unknown> = {},
) => ({
  key,
  kind: "text" as const,
  labelKey: `features.${source}.fields.${key}`,
  hintKey: `features.${source}.hints.${key}`,
  ...extra,
});

const SOURCE_TYPES: SourceTypeInfo[] = [
  {
    id: "headscale",
    nameKey: "features.tailscale.sources.headscale",
    defaultUsername: "root",
    parentLabelKey: null,
    fields: [
      field("tailscale", "url", {
        required: true,
        bindsSecrets: true,
        placeholder: "https://headscale.example.com",
      }),
      field("tailscale", "apiKey", { kind: "secret", required: true }),
    ],
  },
  {
    id: "proxmox",
    nameKey: "features.proxmox.source.name",
    defaultUsername: "root",
    parentLabelKey: "features.proxmox.source.node",
    fields: [
      {
        key: "hostId",
        kind: "host",
        labelKey: "features.proxmox.source.host.label",
        hintKey: "features.proxmox.source.host.hint",
        required: true,
      },
    ],
  },
  {
    id: "tailscale",
    nameKey: "features.tailscale.sources.tailscale",
    defaultUsername: "root",
    parentLabelKey: null,
    fields: [field("tailscale", "apiKey", { kind: "secret", required: true })],
  },
];

const sources = collection<HostSourceInfo>("host-sources", () => [
  {
    id: 1,
    type: "proxmox",
    name: "Homelab cluster",
    config: { hostId: 7 },
    savedSecrets: [],
    authType: "credential",
    credentialId: 3,
    username: "root",
    folder: "Homelab",
    placement: "parent",
    keepInSync: true,
    intervalMinutes: 60,
    onGone: "tag",
    lastSyncAt: daysAgo(0.02),
    lastStatus: "ok",
    lastError: null,
    running: false,
    available: true,
    hosts: 4,
    gone: 0,
  },
  {
    id: 2,
    type: "tailscale",
    name: "Edge tailnet",
    config: { address: "ip", ssh: "auto" },
    savedSecrets: ["apiKey"],
    authType: "credential",
    credentialId: 1,
    username: "deploy",
    folder: "Edge",
    placement: "folder",
    keepInSync: true,
    intervalMinutes: 360,
    onGone: "keep",
    lastSyncAt: daysAgo(0.2),
    lastStatus: "ok",
    lastError: null,
    running: false,
    available: true,
    hosts: 2,
    gone: 0,
  },
]);

get("/host/sources/types", () => ({ types: SOURCE_TYPES }));
get("/host/sources", () => ({ linked: false, sources: sources.all() }));
get("/host/sources/of/:hostId", (req) => ({
  source: ["13", "14"].includes(req.params.hostId)
    ? { sourceId: 2, name: "Edge tailnet", type: "tailscale", gone: false }
    : null,
}));
post("/host/sources/preview", () => ({
  folder: "Edge",
  machines: [
    ["edge-ams", "100.101.4.11", "linux", 13],
    ["edge-sfo", "100.101.4.12", "linux", 14],
    ["edge-syd", "100.101.4.13", "linux", null],
    ["office-printer", "100.101.4.30", null, null],
  ].map(([name, address, system, hostId]) => ({
    id: String(name),
    name,
    address,
    system,
    state: null,
    parent: null,
    hostId,
    hostName: hostId ? name : null,
    optional: system === null,
    status: hostId ? "linked" : "new",
  })),
}));
function saveSource(id: number, body: Record<string, unknown>) {
  const secrets = SOURCE_TYPES.find((type) => type.id === body.type)
    ?.fields.filter((f) => f.kind === "secret")
    .map((f) => f.key);
  const config = { ...(body.config as Record<string, unknown>) };
  for (const key of secrets ?? []) delete config[key];
  return {
    ...(body as unknown as HostSourceInfo),
    id,
    config,
    savedSecrets: secrets ?? [],
    lastSyncAt: new Date().toISOString(),
    lastStatus: "ok" as const,
    lastError: null,
    running: false,
    available: true,
    hosts: (body.picks as string[] | undefined)?.length ?? 0,
    gone: 0,
  };
}
post("/host/sources", (req) => ({
  source: sources.insert(
    saveSource(sources.nextId(), req.body as Record<string, unknown>),
  ),
}));
patch("/host/sources/:id", (req) => ({
  source: sources.patch(
    req.params.id,
    saveSource(Number(req.params.id), req.body as Record<string, unknown>),
  ),
}));
del("/host/sources/:id", (req) => sources.remove(req.params.id));
post("/host/sources/:id/sync", (req) => {
  sources.patch(req.params.id, { lastSyncAt: new Date().toISOString() });
});

// Find on network, shown as a scan that already finished
const scanRow = (
  address: string,
  name: string | null,
  ports: [number, "ssh" | "rdp" | "vnc", string | null][],
  saved: ScanRow["saved"] = null,
): ScanRow => ({
  address,
  name,
  ports: ports.map(([port, protocol, banner]) => ({ port, protocol, banner })),
  saved,
});
const OPENSSH = "SSH-2.0-OpenSSH_9.2p1 Debian-2+deb12u3";
const allowPublic = value("scan-allow-public", () => false);

get("/host/scan", (): ScanInfo => ({
  suggestions: ["10.0.12.0/24", "192.168.1.0/24"],
  inContainer: false,
  allowPublic: allowPublic.get(),
  run: {
    state: "done",
    error: null,
    range: "192.168.1.0/24",
    ports: [22, 3389, 5900],
    viaHostId: null,
    done: 762,
    total: 762,
    rows: [
      scanRow("192.168.1.10", "proxmox.lan", [[22, "ssh", OPENSSH]], {
        id: 7,
        name: "proxmox",
      }),
      scanRow("192.168.1.20", "nas.lan", [[22, "ssh", OPENSSH]], {
        id: 8,
        name: "nas",
      }),
      scanRow("192.168.1.45", "office-pc.lan", [[3389, "rdp", null]]),
      scanRow("192.168.1.51", "printer-pi.lan", [[22, "ssh", OPENSSH]]),
      scanRow("192.168.1.60", null, [[5900, "vnc", "RFB 003.008"]]),
    ],
  },
}));
post("/host/scan", () => {
  throw new HttpError(403, {
    error: "Scanning is turned off in the demo",
    code: "noAccess",
  });
});
post("/host/scan/stop", () => ({ stopped: true }));
post("/host/scan/add", (req) => ({
  added: (req.body as { addresses?: string[] }).addresses?.length ?? 0,
  skipped: 0,
  failed: 0,
}));
get("/host/scan/settings", () => ({ allowPublic: allowPublic.get() }));
put("/host/scan/settings", (req) => ({
  allowPublic: allowPublic.set(
    (req.body as { allowPublic: boolean }).allowPublic,
  ),
}));
