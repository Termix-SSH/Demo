import { del, get, HttpError, post, put } from "../router";
import { credentials, hosts } from "./hosts";
import { toTrash } from "../trash";
import { DEMO_OFFLINE_HOSTS } from "../../fixtures/hosts";

type CredentialRecord = ReturnType<typeof credentials.all>[number] &
  Record<string, unknown>;

function publicCredential(record: CredentialRecord) {
  const out = { ...record };
  delete out.password;
  delete out.key;
  delete out.privateKey;
  delete out.keyPassword;
  return {
    ...out,
    usageCount: hosts.all().filter((h) => h.credentialId === record.id).length,
  };
}

function write(body: Record<string, unknown>, existing?: CredentialRecord) {
  const next: Record<string, unknown> = { ...(existing ?? {}), ...body };
  if (typeof next.tags === "string") {
    next.tags = (next.tags as string).split(",").filter(Boolean);
  }
  if (next.authType === "key" && typeof body.key === "string" && body.key) {
    next.keyType = next.keyType || "ssh-ed25519";
    next.detectedKeyType = next.keyType;
    if (!next.publicKey) {
      next.publicKey = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoOnlyGenerated ${next.username ?? "user"}@termix`;
    }
  }
  delete next.password;
  delete next.key;
  delete next.keyPassword;
  next.updatedAt = new Date().toISOString();
  return next as CredentialRecord;
}

get("/credentials", () => credentials.all().map(publicCredential));
get("/credentials/folders", () => [
  ...new Set(
    credentials
      .all()
      .map((c) => c.folder)
      .filter(Boolean),
  ),
]);
get("/credentials/:id", (req) => {
  const record = credentials.find(req.params.id);
  if (!record) throw new HttpError(404, { error: "Credential not found" });
  return publicCredential(record as CredentialRecord);
});
get("/credentials/:id/hosts", (req) =>
  hosts
    .all()
    .filter((h) => String(h.credentialId) === req.params.id)
    .map((h) => ({ id: h.id, name: h.name, ip: h.ip, port: h.port })),
);
post("/credentials", (req) => {
  const now = new Date().toISOString();
  const record = write({
    tags: [],
    folder: "",
    ...(req.body as Record<string, unknown>),
    id: credentials.nextId(),
    createdAt: now,
    usageCount: 0,
  });
  credentials.insert(record as never);
  return publicCredential(record);
});
put("/credentials/:id", (req) => {
  const existing = credentials.find(req.params.id) as CredentialRecord;
  if (!existing) throw new HttpError(404, { error: "Credential not found" });
  credentials.patch(
    existing.id,
    write(req.body as Record<string, unknown>, existing) as never,
  );
  return publicCredential(credentials.find(existing.id) as CredentialRecord);
});
del("/credentials/:id", (req) => {
  const record = credentials.find(req.params.id);
  const trashId =
    record && req.query.forGood !== "true"
      ? toTrash({
          kind: "credential",
          name: record.name,
          detail: record.username,
          folder: record.folder || null,
          record,
        })
      : null;
  credentials.remove(req.params.id);
  for (const host of hosts.all()) {
    if (String(host.credentialId) === req.params.id) {
      hosts.patch(host.id, { credentialId: undefined });
    }
  }
  return { message: "Credential deleted", trashId };
});
put("/credentials/folders/rename", (req) => {
  const { oldName, newName } = req.body as { oldName: string; newName: string };
  for (const c of credentials.all()) {
    if (c.folder === oldName) credentials.patch(c.id, { folder: newName });
  }
});
put("/credentials/reorder", (req) => {
  const { credentials: order = [] } = (req.body ?? {}) as {
    credentials?: Array<{ id: number; sortOrder: number; folder?: string }>;
  };
  for (const entry of order) credentials.patch(entry.id, entry as never);
  return { updated: order.length };
});
const DEMO_PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoOnlyGeneratedKey demo@termix";

function ownCredential(id: string) {
  const record = credentials.find(id) as CredentialRecord | undefined;
  if (!record) throw new HttpError(404, { error: "Credential not found" });
  return record;
}

post("/credentials/:id/apply-to-host/:hostId", (req) => {
  hosts.patch(req.params.hostId, {
    credentialId: Number(req.params.id),
    authType: "credential",
  });
});
post("/credentials/:id/duplicate", (req) => {
  const source = ownCredential(req.params.id);
  const record = write({
    ...source,
    ...(req.body as Record<string, unknown>),
    id: credentials.nextId(),
    createdAt: new Date().toISOString(),
  });
  credentials.insert(record as never);
  return publicCredential(record);
});
post("/credentials/keys/generate", (req) => {
  const { type = "ssh-ed25519" } = (req.body ?? {}) as { type?: string };
  return {
    keyType: type,
    privateKey:
      "This is a demo. No real key material is generated here, so this text will not sign in to anything.",
    publicKey: DEMO_PUBLIC_KEY.replace("ssh-ed25519", type),
  };
});
post("/credentials/keys/public", () => ({ publicKey: DEMO_PUBLIC_KEY }));
post("/credentials/:id/deploy", (req) => {
  ownCredential(req.params.id);
  return { ok: true, added: true };
});

// Weak keys and reused passwords, like the server finds them.
get("/credentials/health", () => ({
  "3": { warnings: ["reused"], reusedOn: 3 },
  "4": { warnings: ["weak-rsa"] },
}));
post("/credentials/:id/test/:hostId", (req) =>
  DEMO_OFFLINE_HOSTS.has(Number(req.params.hostId))
    ? { ok: false, reason: "timeout" }
    : { ok: true },
);

get("/host/db/host/:id/with-credentials", (req) => {
  const host = hosts.find(req.params.id);
  if (!host) throw new HttpError(404, { error: "Host not found" });
  const cred = host.credentialId ? credentials.find(host.credentialId) : null;
  return {
    ...host,
    username: host.username || cred?.username,
    password: undefined,
    key: undefined,
  };
});
get("/host/db/host/:id/password", () => ({ value: null }));
