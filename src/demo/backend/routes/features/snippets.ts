import { del, get, HttpError, post, put } from "../../router";
import { collection, value } from "../../store";
import { DEMO_OFFLINE_HOSTS } from "../../../fixtures/hosts";
import type {
  SnippetRun,
  SnippetSecret,
} from "@/features/snippets/snippets-api";
import type {
  ScheduleInput,
  SnippetSchedule,
  SnippetVersion,
} from "@/types/snippets/schedules";
import { users } from "../auth";
import { hosts } from "../hosts";
import { isRecording } from "../../recording";
import { runCommand } from "../../shell";

const P = "/plugin-api/snippets";
const stamp = new Date(Date.now() - 30 * 864e5).toISOString();

interface Snippet {
  id: number;
  userId: string;
  name: string;
  content: string;
  description: string | null;
  folder: string | null;
  order: number;
  hostFilter: string | null;
  isNote: boolean;
  createdAt: string;
  updatedAt: string;
}

function s(
  id: number,
  folder: string | null,
  name: string,
  content: string,
  description: string | null = null,
  isNote = false,
): Snippet {
  return {
    id,
    userId: "demo-user",
    name,
    content,
    description,
    folder,
    order: id,
    hostFilter: null,
    isNote,
    createdAt: stamp,
    updatedAt: stamp,
  };
}

const snippets = collection<Snippet>("snippets", () => [
  s(
    1,
    "Docker",
    "Prune unused images",
    "docker image prune -af --filter 'until=168h'",
    "Frees space from images older than a week",
  ),
  s(
    2,
    "Docker",
    "Compose redeploy",
    "cd ~/app && docker compose pull && docker compose up -d",
    "Pull new images and restart",
  ),
  s(
    3,
    "Docker",
    "Tail a service",
    "docker compose logs -f --tail=100 $INPUT_1",
    "Asks for the service name",
  ),
  s(
    4,
    "System",
    "Disk usage by folder",
    "sudo du -h --max-depth=1 / 2>/dev/null | sort -hr | head -20",
  ),
  s(5, "System", "Who is logged in", "w && last -n 10"),
  s(
    6,
    "System",
    "Upgrade packages",
    "sudo apt update && sudo apt full-upgrade -y",
    "Debian and Ubuntu",
  ),
  s(
    7,
    "Nginx",
    "Test and reload",
    "sudo nginx -t && sudo systemctl reload nginx",
  ),
  s(
    8,
    "Nginx",
    "Top client IPs",
    "awk '{print $1}' /var/log/nginx/access.log | sort | uniq -c | sort -rn | head",
  ),
  s(9, null, "Open ports", "sudo ss -tulpn"),
  s(
    10,
    null,
    "On-call checklist",
    "1. Check the Alerts inbox\n2. Look at Host Metrics for anything red\n3. Confirm backups ran (Automations > Runs)\n4. Note anything odd in #ops",
    "Read before your shift",
    true,
  ),
]);
const folders = collection("snippet-folders", () =>
  [
    ["Docker", "#3b82f6", "box"],
    ["System", "#22c55e", "server"],
    ["Nginx", "#f39044", "globe"],
  ].map(([name, color, icon], i) => ({
    id: i + 1,
    userId: "demo-user",
    name,
    color,
    icon,
    createdAt: stamp,
    updatedAt: stamp,
  })),
);
const access = collection<
  { id: number; snippetId: number } & Record<string, unknown>
>("snippet-access", () => []);

get(`${P}/`, () => snippets.all());
get(`${P}/folders`, () => folders.all());
get(`${P}/shared`, () => ({ sharedSnippets: [] }));
get(`${P}/export`, () => ({
  snippets: snippets.all(),
  folders: folders.all(),
}));
get(`${P}/share-targets/users`, () => ({
  users: users
    .all()
    .filter((u) => u.id !== "demo-user")
    .map((u) => ({ id: u.id, username: u.username })),
}));
get(`${P}/share-targets/roles`, () => ({
  roles: [
    { id: 2, name: "user", displayName: "User" },
    { id: 3, name: "operators", displayName: "Operators" },
  ],
}));
get(`${P}/:id`, (req) => {
  const found = snippets.find(req.params.id);
  if (!found) throw new HttpError(404, { error: "Snippet not found" });
  return found;
});
post(`${P}/`, (req) => {
  const now = new Date().toISOString();
  const record = {
    ...s(snippets.nextId(), null, "", ""),
    ...(req.body as Partial<Snippet>),
    createdAt: now,
    updatedAt: now,
  } as Snippet;
  record.id = snippets.nextId();
  snippets.insert(record);
  return record;
});
put(`${P}/reorder`, (req) => {
  const { snippets: order = [] } = req.body as {
    snippets?: Array<{ id: number; order: number; folder?: string | null }>;
  };
  for (const entry of order) snippets.patch(entry.id, entry);
  return { success: true };
});
put(`${P}/folders/rename`, (req) => {
  const { oldName, newName } = req.body as { oldName: string; newName: string };
  for (const snippet of snippets.all()) {
    if (snippet.folder === oldName)
      snippets.patch(snippet.id, { folder: newName });
  }
  const folder = folders.all().find((f) => f.name === oldName);
  if (folder) folders.patch(folder.id, { name: newName });
  return { success: true };
});
put(`${P}/folders/:name/metadata`, (req) => {
  const folder = folders.all().find((f) => f.name === req.params.name);
  if (!folder) throw new HttpError(404, { error: "Folder not found" });
  return folders.patch(folder.id, req.body as object);
});
put(`${P}/folder/share`, () => ({ success: true, snippetsShared: 0 }));
put(`${P}/:id`, (req) =>
  snippets.patch(req.params.id, {
    ...(req.body as Partial<Snippet>),
    updatedAt: new Date().toISOString(),
  }),
);
del(`${P}/folders/:name`, (req) => {
  const folder = folders.all().find((f) => f.name === req.params.name);
  if (folder) folders.remove(folder.id);
  for (const snippet of snippets.all()) {
    if (snippet.folder === req.params.name)
      snippets.patch(snippet.id, { folder: null });
  }
  return { success: true };
});
del(`${P}/:id`, (req) => {
  snippets.remove(req.params.id);
  return { success: true };
});
post(`${P}/folders`, (req) => {
  const body = req.body as {
    name: string;
    color?: string | null;
    icon?: string | null;
  };
  const record = {
    id: folders.nextId(),
    userId: "demo-user",
    color: null,
    icon: null,
    ...body,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  folders.insert(record as never);
  return record;
});
post(`${P}/execute`, (req) => {
  const { snippetId, hostId } = req.body as {
    snippetId: number;
    hostId: number;
  };
  const snippet = snippets.find(snippetId);
  const host = hosts.find(hostId);
  if (isRecording() && host) {
    const output = (snippet?.content ?? "")
      .split("\n")
      .map((line) => runCommand(host, line))
      .filter(Boolean)
      .join("\n");
    return { success: true, output: output || "Done" };
  }
  return {
    success: true,
    output: `$ ${snippet?.content ?? ""}\n(demo) The command ran. Open a terminal and send the snippet there to see real output.`,
  };
});
post(`${P}/bulk-import`, () => ({ success: true }));
post(`${P}/:id/share`, (req) => {
  const body = req.body as Record<string, unknown>;
  const user = users.find(String(body.targetUserId ?? ""));
  access.insert({
    id: access.nextId(),
    snippetId: Number(req.params.id),
    targetType: body.targetType ?? "user",
    userId: body.targetUserId ?? null,
    roleId: body.targetRoleId ?? null,
    username: user?.username ?? null,
    roleName: null,
    roleDisplayName: null,
    grantedBy: "demo-user",
    grantedByUsername: "demo",
    permissionLevel: body.permissionLevel ?? "view",
    expiresAt: null,
    createdAt: new Date().toISOString(),
  });
  return { success: true };
});
get(`${P}/:id/access`, (req) =>
  access.all().filter((a) => String(a.snippetId) === req.params.id),
);
del(`${P}/:id/access/:accessId`, (req) => {
  access.remove(req.params.accessId);
  return { success: true };
});

// Earlier versions
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 864e5).toISOString();
const versions = collection<SnippetVersion & { snippetId: number }>(
  "snippet-versions",
  () => [
    {
      id: 1,
      snippetId: 2,
      content: "cd ~/app && docker-compose up -d",
      description: "Restart the app",
      changedBy: "demo",
      changedAt: daysAgo(60),
    },
    {
      id: 2,
      snippetId: 2,
      content: "cd ~/app && docker compose pull && docker compose up -d",
      description: "Pull new images and restart",
      changedBy: "demo",
      changedAt: daysAgo(30),
    },
    {
      id: 3,
      snippetId: 1,
      content: "docker image prune -f",
      description: "Frees space from old images",
      changedBy: "demo",
      changedAt: daysAgo(45),
    },
  ],
);
get(`${P}/:id/versions`, (req) => ({
  versions: versions
    .all()
    .filter((v) => String(v.snippetId) === req.params.id)
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt)),
}));
post(`${P}/:id/versions/:versionId/restore`, (req) => {
  const version = versions.find(req.params.versionId);
  if (!version) throw new HttpError(404, { error: "Version not found" });
  return snippets.patch(req.params.id, {
    content: version.content,
    description: version.description,
    updatedAt: new Date().toISOString(),
  });
});

// Schedules
const tomorrowAt = (hour: number) => {
  const next = new Date();
  next.setDate(next.getDate() + 1);
  next.setHours(hour, 0, 0, 0);
  return next.toISOString();
};
const schedules = collection<SnippetSchedule>("snippet-schedules", () => [
  {
    id: 1,
    snippetId: 4,
    target: { type: "folder", folder: "Production" },
    repeat: { kind: "daily", hour: 6, minute: 0 },
    zone: "America/Chicago",
    inputValues: {},
    timeLimitMinutes: 10,
    enabled: true,
    nextRunAt: tomorrowAt(6),
    lastRunAt: daysAgo(0.3),
    lastState: "ok",
    lastError: null,
    newerVersion: false,
  },
  {
    id: 2,
    snippetId: 1,
    target: { type: "hosts", hostIds: [1, 2] },
    repeat: { kind: "weekly", days: [0], hour: 4, minute: 30 },
    zone: "America/Chicago",
    inputValues: {},
    timeLimitMinutes: 30,
    enabled: true,
    nextRunAt: tomorrowAt(4),
    lastRunAt: daysAgo(4),
    lastState: "ok",
    lastError: null,
    newerVersion: true,
  },
]);
get(`${P}/schedules`, (req) => ({
  schedules: schedules
    .all()
    .filter(
      (x) =>
        !req.query.snippetId || String(x.snippetId) === req.query.snippetId,
    ),
}));
post(`${P}/schedules`, (req) =>
  schedules.insert({
    ...(req.body as ScheduleInput),
    id: schedules.nextId(),
    nextRunAt: tomorrowAt(6),
    lastRunAt: null,
    lastState: null,
    lastError: null,
    newerVersion: false,
  }),
);
put(`${P}/schedules/:id`, (req) =>
  schedules.patch(req.params.id, req.body as Partial<SnippetSchedule>),
);
post(`${P}/schedules/:id/use-latest`, (req) =>
  schedules.patch(req.params.id, { newerVersion: false }),
);
del(`${P}/schedules/:id`, (req) => {
  schedules.remove(req.params.id);
  return { success: true };
});

// Runs on many hosts
function runOn(
  id: string,
  snippetId: number,
  hostIds: number[],
  startedAt: string,
  scheduleId?: number,
): SnippetRun {
  return {
    id,
    jobId: `job-${id}`,
    snippetId,
    snippetName: snippets.find(snippetId)?.name ?? "",
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + 9_000).toISOString(),
    state: "done",
    ...(scheduleId ? { scheduleId } : {}),
    hosts: hostIds.map((hostId) => ({
      hostId,
      hostName: hosts.find(hostId)?.name ?? "",
      state: DEMO_OFFLINE_HOSTS.has(hostId) ? "failed" : "ok",
      exitCode: DEMO_OFFLINE_HOSTS.has(hostId) ? null : 0,
      output: DEMO_OFFLINE_HOSTS.has(hostId) ? "" : "Done",
      error: DEMO_OFFLINE_HOSTS.has(hostId) ? "Host is offline" : null,
      durationMs: DEMO_OFFLINE_HOSTS.has(hostId) ? null : 1200 + hostId * 90,
    })),
  };
}
const runs = value<SnippetRun[]>("snippet-runs", () => [
  runOn("demo-run-2", 4, [1, 2, 3], daysAgo(0.3), 1),
  runOn("demo-run-1", 1, [1, 2], daysAgo(4), 2),
]);
get(`${P}/runs`, () => ({ runs: runs.get() }));
get(`${P}/runs/:id`, (req) => {
  const run = runs.get().find((r) => r.id === req.params.id);
  if (!run) throw new HttpError(404, { error: "Run not found" });
  return run;
});
post(`${P}/runs`, (req) => {
  const { snippetId, hostIds = [] } = req.body as {
    snippetId: number;
    hostIds?: number[];
  };
  const run = runOn(
    `demo-run-${Date.now()}`,
    snippetId,
    hostIds,
    new Date().toISOString(),
  );
  runs.update((all) => [run, ...all]);
  return { runId: run.id, jobId: run.jobId };
});

// Saved values for snippet fields. The values never come back.
const secrets = collection<SnippetSecret>("snippet-secrets", () => [
  {
    id: 1,
    name: "registry-token",
    description: "Pull access to the private registry",
    createdAt: stamp,
    updatedAt: stamp,
  },
]);
get(`${P}/secrets`, () => secrets.all());
post(`${P}/secrets`, (req) => {
  const { name, description = null } = req.body as SnippetSecret;
  const now = new Date().toISOString();
  return secrets.insert({
    id: secrets.nextId(),
    name,
    description,
    createdAt: now,
    updatedAt: now,
  });
});
put(`${P}/secrets/:id`, (req) => {
  const { name, description } = req.body as SnippetSecret;
  return secrets.patch(req.params.id, {
    ...(name ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    updatedAt: new Date().toISOString(),
  });
});
del(`${P}/secrets/:id`, (req) => {
  secrets.remove(req.params.id);
  return { success: true };
});
post(`${P}/secrets/resolve`, (req) => ({
  values: Object.fromEntries(
    ((req.body as { names?: string[] }).names ?? []).map((n) => [n, "demo"]),
  ),
}));
