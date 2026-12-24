/**
 * Server backups, disk space, key rotation and a few admin settings. Backups
 * are shown as ones that already ran; restoring is turned off in the demo.
 */

import { del, get, HttpError, patch, post, put } from "../router";
import { value } from "../store";
import { publishDemoJob } from "../jobs";
import type {
  BackupSchedule,
  RestoreState,
  ServerBackup,
  ServerBackupState,
} from "@/api/server-backup-api";
import type { AllowedAddresses } from "@/api/settings-api";

const HOUR = 3_600_000;
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * HOUR).toISOString();

function backupName(at: string): string {
  return `termix-${at.slice(0, 16).replace(/[-:T]/g, "")}.tmxbackup`;
}

const backups = value<ServerBackup[]>("server-backups", () =>
  [7, 31, 55].map((hours, i) => ({
    name: backupName(hoursAgo(hours)),
    size: 48_600_000 - i * 1_250_000,
    createdAt: hoursAgo(hours),
  })),
);
const schedule = value<BackupSchedule>("backup-schedule", () => ({
  schedule: "daily",
  hour: 3,
  zone: "America/Chicago",
  keep: 7,
  recordings: true,
  outsideKeys: false,
  hasPassphrase: true,
  s3: null,
}));

function nextRun(): string | null {
  if (schedule.get().schedule === "off") return null;
  const next = new Date();
  next.setDate(next.getDate() + 1);
  next.setHours(schedule.get().hour, 0, 0, 0);
  return next.toISOString();
}

get("/server-backup", (): ServerBackupState => ({
  database: { type: "sqlite", canMove: true },
  backups: backups.get(),
  size: { data: 61_800_000, recordings: 212_400_000 },
  outsideKeys: [],
  freeBytes: 38_600_000_000,
  running: false,
  folder: "/app/data/backups",
  schedule: schedule.get(),
  nextRunAt: nextRun(),
  history: backups.get().map((backup, i) => ({
    at: backup.createdAt,
    trigger: i === 0 ? "now" : "schedule",
    name: backup.name,
    size: backup.size,
    ok: true,
    problem: null,
    copy: null,
  })),
}));

function runBackup() {
  const at = new Date().toISOString();
  const name = backupName(at);
  const jobId = `demo-backup-${Date.now()}`;
  backups.update((all) => [{ name, size: 49_100_000, createdAt: at }, ...all]);
  publishDemoJob({
    id: jobId,
    kind: "server_backup",
    title: { key: "jobs.title.serverBackup" },
    detail: null,
    hostIds: [],
    percent: 100,
    progress: null,
    etaSeconds: null,
    state: "done",
    startedAt: at,
    endedAt: at,
    can: { stop: false, retry: false, cleanup: false },
    link: null,
    seen: true,
  });
  return { name, jobId };
}
post("/server-backup", runBackup);
post("/server-backup/run", runBackup);
put("/server-backup/schedule", (req) => {
  const {
    passphrase,
    currentPassword: _password,
    s3,
    ...rest
  } = req.body as Record<string, unknown>;
  const { secretAccessKey: _secret, ...bucket } = (s3 ?? {}) as Record<
    string,
    unknown
  >;
  return {
    schedule: schedule.set({
      ...schedule.get(),
      ...(rest as Partial<BackupSchedule>),
      hasPassphrase: Boolean(passphrase) || schedule.get().hasPassphrase,
      s3: s3 ? (bucket as unknown as BackupSchedule["s3"]) : null,
    }),
    nextRunAt: nextRun(),
  };
});
del("/server-backup/:name", (req) => {
  backups.update((all) => all.filter((b) => b.name !== req.params.name));
});
post("/server-backup/:name/download", () => {
  throw new HttpError(403, { error: "Downloads are turned off in the demo" });
});
get("/server-backup/restore", (): RestoreState => ({
  available: true,
  step: "idle",
  percent: 0,
  code: null,
  undone: null,
}));
for (const path of [
  "/server-backup/restore",
  "/server-backup/restore/upload",
]) {
  post(path, () => {
    throw new HttpError(403, { error: "Restore is turned off in the demo" });
  });
}

get("/database/disk-space", () => ({
  freeBytes: 38_600_000_000,
  totalBytes: 64_000_000_000,
  level: "ok",
}));

post("/encryption/regenerate-jwt", () => ({ sessionsEnded: 3 }));
post("/encryption/rotate-key", () => ({
  resealedValues: 46,
  failedValues: 0,
}));

const allowed = value<AllowedAddresses>("allowed-addresses", () => ({
  scope: "all",
  addresses: [],
}));
get("/users/allowed-addresses", () => ({
  ...allowed.get(),
  yourAddress: "203.0.113.24",
  turnedOff: false,
  trustedProxiesSet: false,
}));
put("/users/allowed-addresses", (req) => {
  const { scope, addresses } = req.body as AllowedAddresses;
  return allowed.set({ scope, addresses });
});

const bucketHosts = value<string[]>("backup-private-endpoints", () => []);
get("/users/backup-private-endpoints", () => ({ hosts: bucketHosts.get() }));
patch("/users/backup-private-endpoints", (req) => ({
  hosts: bucketHosts.set((req.body as { hosts: string[] }).hosts),
}));

const holdMinutes = value("admin-hold-minutes", () => 0);
get("/users/admin-holds/settings", () => ({
  minutes: holdMinutes.get(),
  forcedByEnv: false,
  adminCount: 2,
  active: holdMinutes.get() > 0,
  envName: "ADMIN_HOLD_MINUTES",
}));
put("/users/admin-holds/settings", (req) => {
  holdMinutes.set((req.body as { minutes: number }).minutes);
});
get("/users/admin-holds", () => ({ holds: [] }));

post("/users/admin/:userId/disable", () => ({ disabled: true }));
post("/users/admin/:userId/enable", () => ({ disabled: false }));
get("/users/admin/:userId/second-factors", () => ({ factors: [] }));

// Settings > Security: the automatic certificate and the audit log tools.
get("/plugin-api/acme-ssl/status", () => ({
  tls: {
    enabled: true,
    port: 8443,
    certificate: {
      subject: "CN=termix.home.arpa",
      issuer: "CN=termix.home.arpa",
      names: ["termix.home.arpa", "localhost"],
      notBefore: hoursAgo(24 * 130),
      notAfter: hoursAgo(-24 * 235),
      selfSigned: true,
      fingerprint: "4F:2A:91:C3:7E:0D:55:B8:12:9F:AE:63:0C:44:D7:81",
    },
    renewal: null,
  },
  running: false,
  autoRenew: false,
  needsNewCheck: false,
  failure: null,
  renewsAt: null,
}));

const auditCheck = () => ({
  ok: true,
  checked: 1284,
  unchained: 0,
  head: {
    id: 1284,
    hash: "9c1f4e0b7a3d25c86f1e90ab4d72c5e3b8a6f0d19e4c7b2a5f8d3e6c1a0b9d47",
  },
  checkedAt: hoursAgo(0.4),
});
get("/plugin-api/audit-tools/chain", () => ({ result: auditCheck() }));
post("/plugin-api/audit-tools/chain/verify", () => ({
  result: { ...auditCheck(), checkedAt: new Date().toISOString() },
}));
post("/plugin-api/audit-tools/chain/check-head", () => ({
  result: { ...auditCheck(), checkedAt: new Date().toISOString() },
}));
get("/plugin-api/audit-tools/forwarding", () => ({
  state: "off",
  source: null,
  sentAt: null,
  failure: null,
}));
post("/plugin-api/audit-tools/forwarding/test", () => ({ ok: true }));
