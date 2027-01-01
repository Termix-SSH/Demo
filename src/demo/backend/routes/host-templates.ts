import { templateName, type HostTemplate } from "@/types/host-templates";
import { DEMO_USER_ID } from "../../fixtures/hosts";
import { del, get, HttpError, post, put } from "../router";
import { collection } from "../store";
import { hosts } from "./hosts";

const templates = collection<HostTemplate>("host-templates", () => [
  {
    id: 1,
    syncId: "demo-template-1",
    name: "Web server",
    setup: {
      username: "deploy",
      port: 22,
      folder: "Production",
      tags: ["nginx"],
      authType: "key",
      pluginSettings: {
        "ssh-terminal": { enableTerminal: true },
        docker: { enableDocker: true },
      },
    },
    missing: [],
  },
]);

/** What belongs to one host only, or is a secret. */
const LEFT_OUT =
  /^(id|syncId|userId|name|ip|notes|pin|sortOrder|createdAt|updatedAt|password|key|keyPassword|sudoPassword|socks5Password|has[A-Z].*|isShared|sharedCopy|protocolAuth|templateId)$/;

export function templateSetup(id: unknown): Record<string, unknown> {
  if (id === undefined || id === null) return {};
  return templates.find(Number(id))?.setup ?? {};
}

function nameFrom(value: unknown): string {
  const name = templateName(value);
  if (!name) throw new HttpError(400, { error: "Invalid name" });
  return name;
}

get("/host/templates", () => templates.all());
post("/host/templates", (req) => {
  const body = (req.body ?? {}) as { name?: unknown; hostId?: number };
  const host = hosts.find(Number(body.hostId));
  if (!host || host.userId !== DEMO_USER_ID) {
    throw new HttpError(404, { error: "Host not found" });
  }
  const id = templates.nextId();
  return templates.insert({
    id,
    syncId: `demo-template-${id}-${Date.now()}`,
    name: nameFrom(body.name),
    setup: Object.fromEntries(
      Object.entries(host).filter(([key]) => !LEFT_OUT.test(key)),
    ),
    missing: [],
  });
});
put("/host/templates/:id", (req) => {
  const { name } = (req.body ?? {}) as { name?: unknown };
  const row = templates.patch(req.params.id, { name: nameFrom(name) });
  if (!row) throw new HttpError(404, { error: "Template not found" });
  return { id: row.id, name: row.name };
});
del("/host/templates/:id", (req) => {
  templates.remove(req.params.id);
  return { success: true };
});
