import { del, get, post, put } from "../../router";
import { collection } from "../../store";
import type { Directory, DirectoryInput } from "@/features/ldap/ldap-api";

// Routes the new dashboard cards and tiles call on existing plugins.

const iso = (minAgo: number) =>
  new Date(Date.now() - minAgo * 60_000).toISOString();

get("/plugin-api/ssh-terminal/sessions", () => [
  {
    id: "live-1",
    hostId: 1,
    hostName: "web-01",
    connected: true,
    createdAt: Date.now() - 42 * 60_000,
    tmuxSessionName: "deploy",
  },
  {
    id: "live-2",
    hostId: 3,
    hostName: "db-primary",
    connected: true,
    createdAt: Date.now() - 9 * 60_000,
    tmuxSessionName: null,
  },
]);

get("/plugin-api/remote-desktop/live-sessions", () => [
  {
    id: "rd-1",
    hostId: 11,
    hostName: "workshop-pc",
    protocol: "rdp",
    openedAt: Date.now() - 18 * 60_000,
  },
]);

get("/plugin-api/session-sharing/active", () => ({
  shares: [
    {
      id: "share-1",
      hostId: 1,
      ownerUserId: "demo-user",
      protocol: "ssh",
      sessionId: "live-1",
      tabInstanceId: null,
      shareType: "link",
      targetUserId: null,
      linkToken: "demo-link-token",
      permissionLevel: "view",
      createdAt: iso(25),
      expiresAt: new Date(Date.now() + 35 * 60_000).toISOString(),
      revokedAt: null,
      lastJoinedAt: iso(10),
      joinCount: 2,
    },
  ],
}));
get("/plugin-api/session-sharing/public-url", () => ({ url: null }));
get("/plugin-api/session-sharing/directory", () => ({
  users: [
    { id: "user-alex", username: "alex" },
    { id: "user-sam", username: "sam" },
  ],
}));
get("/plugin-api/session-sharing/shared-with-me", () => [
  {
    shareId: "share-in-1",
    protocol: "ssh",
    hostName: "db-primary",
    sharedByUsername: "alex",
    permissionLevel: "view",
    expiresAt: new Date(Date.now() + 50 * 60_000).toISOString(),
  },
]);

get("/plugin-api/login-security/policy", () => ({
  idleTimeoutMinutes: 0,
  connectFactor: "off",
  newDeviceNotice: true,
}));
post("/plugin-api/login-security/activity", () => ({ success: true }));
get("/plugin-api/ldap/links", () => ({ providers: [] }));

const directories = collection<Directory>("ldap-directories", () => [
  {
    id: 1,
    name: "Office directory",
    enabled: false,
    config: {
      host: "dc01.office.example.com",
      port: 636,
      useTLS: true,
      bindDN: "CN=termix,OU=Service,DC=office,DC=example,DC=com",
      userSearchBase: "OU=Staff,DC=office,DC=example,DC=com",
      userSearchFilter: "(sAMAccountName={{username}})",
      usernameAttribute: "sAMAccountName",
    },
    hasBindPassword: true,
  },
]);
function saveDirectory(id: number, body: unknown): void {
  const { config, ...rest } = (body ?? {}) as DirectoryInput;
  const { bindPassword, ...plain } = config ?? {};
  directories.patch(id, {
    ...rest,
    ...(config ? { config: plain as Directory["config"] } : {}),
    ...(bindPassword ? { hasBindPassword: true } : {}),
  });
}
get("/plugin-api/ldap/providers", () => ({ providers: directories.all() }));
post("/plugin-api/ldap/providers", (req) => {
  const id = directories.nextId();
  directories.insert({
    id,
    name: "",
    enabled: true,
    config: {} as Directory["config"],
    hasBindPassword: false,
  });
  saveDirectory(id, req.body);
  return { success: true };
});
post("/plugin-api/ldap/providers/test", () => ({ ok: true }));
put("/plugin-api/ldap/providers/:id", (req) => {
  saveDirectory(Number(req.params.id), req.body);
  return { success: true };
});
del("/plugin-api/ldap/providers/:id", (req) => {
  directories.remove(req.params.id);
  return { success: true };
});

get("/plugin-api/host-metrics/metrics/summary", () => [
  { hostId: 1, cpu: 23, memory: 61, disk: 48, lastChecked: iso(1) },
  { hostId: 3, cpu: 12, memory: 74, disk: 63, lastChecked: iso(1) },
  { hostId: 8, cpu: 6, memory: 38, disk: 81, lastChecked: iso(2) },
]);
get("/plugin-api/host-metrics/health/summary", () => [
  {
    hostId: 8,
    level: "warn",
    checks: [
      {
        id: "disk",
        name: "Disk usage",
        level: "warn",
        detail: "/srv/share is at 81%",
        ts: iso(2),
      },
    ],
  },
]);
