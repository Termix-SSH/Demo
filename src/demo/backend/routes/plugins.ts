import { del, get, HttpError, patch, post, put } from "../router";
import { value } from "../store";
import { rawFetch } from "../fetch";
import { hosts } from "./hosts";
import demoManifest from "../../demo-plugin/manifest.json";
import type { RegistryPluginEntry } from "@/api/plugins-api";

export const DEMO_PLUGIN_ID = "termix-demo";

type Field = { key: string; type: string; default?: unknown };
type Manifest = {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: { name?: string };
  icon?: string;
  docs?: string;
  features?: string[];
  env?: unknown[];
  capabilities?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  contributes?: {
    guest?: boolean;
    guestViews?: string[];
    auth?: { loginMethods?: unknown[]; secondFactors?: unknown[] };
    permissions?: Array<{
      name: string;
      titleKey: string;
      descriptionKey: string;
    }>;
    settings?: {
      admin?: Field[];
      user?: Field[];
      host?: { enableKey?: string; enableDefault?: boolean; fields?: Field[] };
    };
    [key: string]: unknown;
  };
};

// The built-in features come straight from core's own manifests.
const featureManifests = import.meta.glob<{ manifest: Manifest }>(
  "@core/src/backend/features/*/manifest.ts",
  { eager: true },
);

const BUILT_IN: Record<string, Manifest> = Object.fromEntries(
  Object.values(featureManifests).map(({ manifest }) => [
    manifest.id,
    manifest,
  ]),
);
const DEMO = demoManifest as Manifest;
export const MANIFESTS: Record<string, Manifest> = {
  ...BUILT_IN,
  [DEMO_PLUGIN_ID]: DEMO,
};

const enabledIds = value<Record<string, boolean>>("feature-state", () => ({}));

export function isPluginEnabled(id: string): boolean {
  return id in MANIFESTS && enabledIds.get()[id] !== false;
}

function summary(id: string) {
  const m = MANIFESTS[id];
  const builtIn = id in BUILT_IN;
  const enabled = isPluginEnabled(id);
  return {
    id,
    name: m.name,
    version: m.version,
    enabled,
    state: enabled ? "active" : "disabled",
    contributes: m.contributes ?? null,
    icon: m.icon,
    dependencies: m.dependencies ?? {},
    optionalDependencies: m.optionalDependencies ?? {},
    docs: m.docs,
    frontend: true,
    css: false,
    assetVersion: null,
    locales: [],
    frontendIsolation: "page",
    ...(builtIn ? { builtIn: true } : {}),
    tier: builtIn ? "builtin" : "bundled",
    source: builtIn ? "builtin" : "bundled",
    registryId: null,
    autoUpdate: false,
    pinnedVersion: null,
    channel: "stable",
    isolation: "process",
    description: m.description,
    author: m.author?.name ?? "Termix",
    features: m.features ?? [],
    env: m.env ?? [],
    signedBy: null,
    capabilities: m.capabilities ?? [],
    grantedCapabilities: m.capabilities ?? [],
    lastError: null,
    publicRoutes: { http: [], ws: [] },
  };
}

const ids = () => Object.keys(MANIFESTS);

get("/plugins", () => ids().map(summary));

const hasAuth = (id: string) => {
  const auth = MANIFESTS[id].contributes?.auth;
  return (auth?.loginMethods?.length ?? 0) + (auth?.secondFactors?.length ?? 0);
};
const publicManifest = () =>
  ids()
    .filter((id) => isPluginEnabled(id) && hasAuth(id) > 0)
    .map((id) => ({ ...summary(id), version: "" }));
get("/plugin-api/core/plugins/public-manifest", publicManifest);
get("/plugins/public-manifest", publicManifest);
const publicPlugins = () =>
  ids()
    .filter((id) => isPluginEnabled(id) && MANIFESTS[id].contributes?.guest)
    .map((id) => ({
      ...summary(id),
      version: "",
      contributes: {
        guest: true,
        guestViews: MANIFESTS[id].contributes?.guestViews ?? [],
      },
    }));
get("/plugin-api/core/plugins/public", publicPlugins);
get("/plugins/public", publicPlugins);

// Registry choices stay in the browser. The demo never downloads a plugin.
const REGISTRY_BASE =
  "https://raw.githubusercontent.com/Termix-SSH/Termix-Registry/main";
const official = {
  id: "official",
  url: `${REGISTRY_BASE}/official/index.json`,
};
const community = {
  id: "community",
  url: `${REGISTRY_BASE}/community/index.json`,
};
const communityChoice = value("community-registry", () => ({
  enabled: true,
  answered: true,
}));

// Made up, so Browse has something to look through.
function listing(
  id: string,
  name: string,
  icon: string,
  category: string,
  downloads: number,
  description: string,
): RegistryPluginEntry {
  return {
    id,
    registryId: community.id,
    registryName: "Community",
    tier: "community",
    name,
    description,
    author: "example",
    category,
    icon,
    repository: `https://github.com/example/termix-${id}`,
    versions: [
      {
        version: "1.2.0",
        compatible: true,
        capabilities: ["hosts:read", "ssh:connect", "ui:surface"],
        publishedAt: "2026-11-30T16:00:00.000Z",
        size: 184_000,
      },
    ],
    latestVersion: "1.2.0",
    installed: false,
    installedVersion: null,
    updateAvailable: false,
    addedCapabilities: [],
    pinnedVersion: null,
    autoUpdate: false,
    bundled: false,
    downloads,
  };
}
const COMMUNITY_PLUGINS = [
  listing(
    "cron-editor",
    "Cron Editor",
    "Clock",
    "Productivity",
    1840,
    "Read and edit crontabs with the next run times spelled out.",
  ),
  listing(
    "zfs-pools",
    "ZFS Pools",
    "HardDrive",
    "Infrastructure",
    1210,
    "Pool health, scrubs and snapshots for hosts that run ZFS.",
  ),
  listing(
    "wireguard-peers",
    "WireGuard Peers",
    "Network",
    "Networking",
    960,
    "See which peers are connected and add new ones with a QR code.",
  ),
  listing(
    "log-tail",
    "Log Tail",
    "ScrollText",
    "Terminal",
    730,
    "Follow several log files from several hosts in one tab.",
  ),
];

get("/plugins/registry", () => {
  const plugins = communityChoice.get().enabled ? COMMUNITY_PLUGINS : [];
  return {
    registry: { ...official, lastCheckedAt: null, error: null },
    registries: [
      { ...official, name: "Termix", tier: "official", plugins: 0 },
      ...(communityChoice.get().enabled
        ? [
            {
              ...community,
              name: "Community",
              tier: "community",
              plugins: plugins.length,
            },
          ]
        : []),
    ],
    managedByServer: false,
    plugins,
  };
});
get("/plugins/registries", () => ({
  managedByServer: false,
  official,
  community: { ...community, ...communityChoice.get() },
  custom: [],
}));
patch("/plugins/registries/community", (req) => {
  const { enabled } = (req.body ?? {}) as { enabled?: boolean };
  if (typeof enabled !== "boolean") {
    throw new HttpError(400, { error: "Expected an enabled flag" });
  }
  communityChoice.set({ enabled, answered: true });
});
get("/plugins/update-check", () => ({ version: null, blocked: [] }));
get("/plugins/processes", () => ({
  core: { rssMb: 180 },
  plugins: [],
  totalMb: 180,
  totalSource: "rss",
  pluginsMb: 0,
  running: 0,
  limitMb: 8192,
  limitSource: "system",
  low: false,
}));
get("/plugins/after-update", () => ({ afterUpdate: null }));
get("/plugins/developer-mode", () => ({ enabled: false }));
put("/plugins/developer-mode", () => ({ enabled: false }));
post("/plugins/:id/install", () => {
  throw new HttpError(400, {
    error: "Plugins cannot be installed in the demo.",
  });
});
post("/plugins/update-all", () => ({
  updated: [],
  needsReview: [],
  failed: [],
}));
post("/plugins/channel", () => ({ success: true }));
post("/plugins/registries/preview", () => ({ success: true }));
post("/plugins/registries", () => ({ success: true }));

patch("/plugins/:id/state", (req) => {
  const id = req.params.id;
  const { enabled } = req.body as { enabled: boolean };
  if (!req.query.dryRun && id !== DEMO_PLUGIN_ID) {
    enabledIds.update((all) => ({ ...all, [id]: enabled }));
  }
  return {
    id,
    enabled,
    enable: [],
    disable: [],
    missing: [],
    state: "enabled",
  };
});
get("/plugins/:id/changelog", () => ({ releases: [] }));
get("/plugins/:id/data", (req) => ({
  id: req.params.id,
  tables: [],
  kvKeys: 0,
  settings: { admin: 0, user: 0, host: 0, secret: 0 },
  migrations: [],
  grants: [],
  filesBytes: 0,
}));
del("/plugins/:id/data", () => undefined);

// Settings, for the admin, user and host scopes a manifest declares.
const settingsStore = value<Record<string, Record<string, unknown>>>(
  "plugin-settings",
  () => ({}),
);
const fieldDefaults = (fields: Field[] | undefined) =>
  Object.fromEntries(
    (fields ?? [])
      .filter((f) => f.default !== undefined)
      .map((f) => [f.key, f.default]),
  );
// The demo sends nothing anywhere, so usage statistics start off.
const DEMO_DEFAULTS: Record<string, Record<string, unknown>> = {
  "telemetry:admin": { enabled: false },
};
function scopeValues(id: string, scope: "admin" | "user") {
  const fields = MANIFESTS[id]?.contributes?.settings?.[scope];
  return {
    ...fieldDefaults(fields),
    ...(DEMO_DEFAULTS[`${id}:${scope}`] ?? {}),
    ...(settingsStore.get()[`${id}:${scope}`] ?? {}),
  };
}
export const adminSetting = (id: string, key: string) =>
  scopeValues(id, "admin")[key];
for (const scope of ["admin", "user"] as const) {
  get(`/plugins/:id/settings/${scope}`, (req) => ({
    values: scopeValues(req.params.id, scope),
  }));
  put(`/plugins/:id/settings/${scope}`, (req) => {
    const key = `${req.params.id}:${scope}`;
    settingsStore.update((all) => ({
      ...all,
      [key]: { ...(all[key] ?? {}), ...(req.body as object) },
    }));
    return { values: scopeValues(req.params.id, scope) };
  });
}
function hostValues(id: string, hostId: string) {
  const host = hosts.find(hostId);
  const contribution = MANIFESTS[id]?.contributes?.settings?.host;
  const defaults = fieldDefaults(contribution?.fields);
  if (contribution?.enableKey && contribution.enableDefault !== undefined) {
    defaults[contribution.enableKey] = contribution.enableDefault;
  }
  return { ...defaults, ...(host?.pluginSettings?.[id] ?? {}) };
}
get("/plugins/:id/settings/host/:hostId", (req) => ({
  values: hostValues(req.params.id, req.params.hostId),
}));
put("/plugins/:id/settings/host/:hostId", (req) => {
  const host = hosts.find(req.params.hostId);
  if (host) {
    hosts.patch(host.id, {
      pluginSettings: {
        ...(host.pluginSettings ?? {}),
        [req.params.id]: {
          ...(host.pluginSettings?.[req.params.id] ?? {}),
          ...(req.body as object),
        },
      },
    });
  }
  return { values: hostValues(req.params.id, req.params.hostId) };
});

// Nothing is served as a plugin asset: features ship inside the page.
rawFetch(
  (path) => path.startsWith("/plugin-assets/"),
  async () => new Response("", { status: 404 }),
);
