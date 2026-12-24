/**
 * Changing a saved login on the hosts that use it. The demo reaches no server,
 * so a change is shown as one that already finished.
 */

import { get, HttpError, post } from "../router";
import { value } from "../store";
import { credentials, hosts } from "./hosts";
import { DEMO_OFFLINE_HOSTS } from "../../fixtures/hosts";
import type { LoginChange, LoginKind } from "@/api/login-change-api";

const hostsOf = (credentialId: number) =>
  hosts.all().filter((h) => h.credentialId === credentialId);

function finished(
  credentialId: number,
  kind: LoginKind,
  hostIds: number[],
  startedAt: string,
): LoginChange {
  return {
    id: `demo-change-${credentialId}-${Date.parse(startedAt)}`,
    credentialId,
    name: credentials.find(credentialId)?.name ?? "",
    kind,
    status: "ended",
    phase: "swapped",
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + 48_000).toISOString(),
    newCredentialId: null,
    oldCredentialId: null,
    hosts: hostIds.map((hostId) => ({
      hostId,
      name: hosts.find(hostId)?.name ?? "",
      state: "done",
      reason: null,
    })),
  };
}

const changes = value<LoginChange[]>("login-changes", () => [
  finished(1, "key", [1, 2], "2026-12-11T16:04:00.000Z"),
]);

function changeById(id: string): LoginChange {
  const change = changes.get().find((entry) => entry.id === id);
  if (!change) {
    throw new HttpError(404, { error: "Not found", code: "CHANGE_NOT_FOUND" });
  }
  return change;
}

get("/credentials/changes", () => changes.get());
get("/credentials/changes/:changeId", (req) => changeById(req.params.changeId));
post("/credentials/changes/:changeId/continue", (req) =>
  changeById(req.params.changeId),
);
post("/credentials/changes/:changeId/stop", () => ({ ok: true }));
post("/credentials/changes/:changeId/finish", () => ({ ok: true }));

get("/credentials/:id/change", (req) => {
  const id = Number(req.params.id);
  const record = credentials.find(id);
  if (!record) throw new HttpError(404, { error: "Credential not found" });
  const used = hostsOf(id);
  return {
    credentialId: id,
    name: record.name,
    kind: req.query.kind ?? record.authType,
    block: null,
    changeId: null,
    hosts: used.map((h, turn) => ({
      id: h.id,
      name: h.name,
      address: h.ip,
      username: h.username || record.username,
      block: null,
      with: [],
      turn,
    })),
    others: 0,
  };
});
post("/credentials/:id/change/look/:hostId", (req) => ({
  reason: DEMO_OFFLINE_HOSTS.has(Number(req.params.hostId))
    ? "unreachable"
    : null,
  warnings: [],
}));
post("/credentials/:id/change", (req) => {
  const { hostIds = [], kind = "key" } = req.body as {
    hostIds?: number[];
    kind?: LoginKind;
  };
  const change = finished(
    Number(req.params.id),
    kind,
    hostIds,
    new Date().toISOString(),
  );
  changes.update((all) => [change, ...all]);
  return change;
});
