import { del, get, HttpError, post, put } from "../../router";
import { collection } from "../../store";
import {
  readWorkspaceName,
  readWorkspacePayload,
  type SavedWorkspacePayload,
  type SavedWorkspaceSummary,
} from "@/types/saved-workspaces/payload";

const P = "/plugin-api/saved-workspaces";

interface Row {
  id: number;
  syncId: string;
  name: string;
  updatedAt: string;
  sortOrder: number;
  payload: SavedWorkspacePayload;
}

const tab = (slotId: string, type: string, host: [number, string]) => ({
  slotId,
  type,
  hostSyncId: `demo-host-${host[0]}`,
  hostNameSnapshot: host[1],
  label: host[1],
});

const rows = collection<Row>("saved-workspaces", () => [
  {
    id: 1,
    syncId: "demo-workspace-1",
    name: "Morning check",
    updatedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
    sortOrder: 0,
    payload: {
      version: 2,
      tabs: [
        tab("a", "terminal", [1, "web-01"]),
        tab("b", "host-metrics", [1, "web-01"]),
        tab("c", "terminal", [3, "db-primary"]),
      ],
      activeSlotId: "a",
      splits: [],
      order: ["a", "b", "c"],
    },
  },
]);

const summary = (row: Row): SavedWorkspaceSummary => ({
  id: row.id,
  syncId: row.syncId,
  name: row.name,
  tabCount: row.payload.tabs.length,
  updatedAt: row.updatedAt,
});

function find(id: string): Row {
  const row = rows.find(id);
  if (!row) throw new HttpError(404, { error: "Workspace not found" });
  return row;
}

function nameFrom(value: unknown): string {
  const name = readWorkspaceName(value);
  if (!name) throw new HttpError(400, { error: "The name can't be used" });
  return name;
}

function payloadFrom(value: unknown): SavedWorkspacePayload {
  const payload = readWorkspacePayload(value);
  if (!payload) throw new HttpError(400, { error: "The tabs can't be saved" });
  return payload;
}

get(P, () =>
  [...rows.all()].sort((a, b) => a.sortOrder - b.sortOrder).map(summary),
);
get(`${P}/:id`, (req) => {
  const row = find(req.params.id);
  return { ...summary(row), payload: row.payload };
});
post(P, (req) => {
  const body = (req.body ?? {}) as { name?: unknown; payload?: unknown };
  const id = rows.nextId();
  return summary(
    rows.insert({
      id,
      syncId: `demo-workspace-${id}-${Date.now()}`,
      name: nameFrom(body.name),
      payload: payloadFrom(body.payload),
      updatedAt: new Date().toISOString(),
      sortOrder: rows.all().length,
    }),
  );
});
put(`${P}/order`, (req) => {
  const { positions } = req.body as {
    positions: { id: number; sortOrder: number }[];
  };
  for (const { id, sortOrder } of positions) rows.patch(id, { sortOrder });
  return { updated: positions.length };
});
put(`${P}/:id`, (req) => {
  const row = find(req.params.id);
  const body = (req.body ?? {}) as { name?: unknown; payload?: unknown };
  const next = rows.patch(row.id, {
    ...(body.name === undefined ? {} : { name: nameFrom(body.name) }),
    ...(body.payload === undefined
      ? {}
      : { payload: payloadFrom(body.payload) }),
    updatedAt: new Date().toISOString(),
  });
  return summary(next ?? row);
});
del(`${P}/:id`, (req) => {
  rows.remove(find(req.params.id).id);
  return { success: true };
});
