/** What was deleted and can still come back, kept like core keeps it. */

import { collection } from "./store";
import type { TrashItem } from "@/api/trash-api";

type Kind = TrashItem["kind"];
type Entry = Omit<TrashItem, "expiresAt"> & { record?: unknown };

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

export const trash = collection<Entry>("trash", () => [
  {
    id: 1,
    kind: "host",
    name: "staging-web",
    detail: "deploy@10.0.12.40:22",
    folder: "Production",
    deletedBy: "demo",
    deletedAt: daysAgo(2),
  },
  {
    id: 2,
    kind: "folder",
    name: "Old lab",
    detail: null,
    folder: null,
    deletedBy: "demo",
    deletedAt: daysAgo(9),
    hosts: 3,
  },
  {
    id: 3,
    kind: "credential",
    name: "retired deploy key",
    detail: "deploy",
    folder: "Production",
    deletedBy: "demo",
    deletedAt: daysAgo(5),
  },
]);

export function toTrash(entry: Omit<Entry, "id" | "deletedAt" | "deletedBy">) {
  return trash.insert({
    ...entry,
    id: trash.nextId(),
    deletedBy: "demo",
    deletedAt: new Date().toISOString(),
  }).id;
}

export function trashSummary(kinds: Kind[], days: number): TrashItem[] {
  return trash
    .all()
    .filter((entry) => kinds.includes(entry.kind))
    .map(({ record: _record, ...entry }) => ({
      ...entry,
      expiresAt: new Date(
        Date.parse(entry.deletedAt) + days * 86_400_000,
      ).toISOString(),
    }))
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/** Takes an entry out, or null when it is not there. */
export function takeFromTrash(id: string): Entry | null {
  const entry = trash.find(id) ?? null;
  if (entry) trash.remove(id);
  return entry;
}

export function purgeTrash(kinds: Kind[], ids?: string) {
  const wanted = ids?.split(",").map(Number);
  const doomed = trash
    .all()
    .filter(
      (entry) =>
        kinds.includes(entry.kind) && (!wanted || wanted.includes(entry.id)),
    );
  doomed.forEach((entry) => trash.remove(entry.id));
  return { deleted: doomed.length };
}
