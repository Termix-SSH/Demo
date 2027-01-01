import { del, get, HttpError, post, put } from "../../router";
import { collection } from "../../store";
import { rawFetch } from "../../fetch";
import type { Recording, RecordingNote } from "@/types/session-recording/api";

const P = "/plugin-api/session-recording";

const ago = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

/** A terminal recording: a header line, then one line per bit of output. */
const SESSIONS: Array<{ host: [number, string]; lines: string[] }> = [
  {
    host: [1, "web-01"],
    lines: [
      "$ systemctl status nginx",
      "nginx.service - A high performance web server",
      "     Active: active (running) since Mon 2026-12-21",
      "$ sudo nginx -t",
      "nginx: configuration file /etc/nginx/nginx.conf test is successful",
      "$ sudo systemctl reload nginx",
    ],
  },
  {
    host: [3, "db-primary"],
    lines: [
      "$ df -h /var/lib/postgresql",
      "Filesystem      Size  Used Avail Use% Mounted on",
      "/dev/sdb1       500G  310G  190G  62% /var/lib/postgresql",
      '$ psql -c "select count(*) from orders"',
      " count",
      " 184203",
    ],
  },
  {
    host: [6, "bastion"],
    lines: [
      "$ last -n 3",
      "deploy   pts/0   10.0.4.12   still logged in",
      "$ sudo apt list --upgradable",
      "openssl/stable 3.5.4-1 amd64",
    ],
  },
  {
    host: [15, "core-switch"],
    lines: [
      "core-switch> show interfaces status",
      "Port      Name       Status       Vlan  Speed",
      "Gi0/1     uplink     connected    trunk a-1000",
      "Gi0/2     nas        connected    20    a-1000",
      "Gi0/3     printer    notconnect   30    auto",
    ],
  },
];

function cast(index: number): string {
  const rows = SESSIONS[index].lines.map((line, i) =>
    JSON.stringify([1.5 * (i + 1), "o", `${line}\r\n`]),
  );
  return [
    JSON.stringify({ version: 2, width: 100, height: 30 }),
    ...rows,
    "",
  ].join("\n");
}

const sizeOf = (text: string) => new TextEncoder().encode(text).length;

const recordings = collection<Recording>("recordings", () =>
  SESSIONS.map((session, i) => {
    const hours = [3, 27, 76, 140][i];
    const duration = 1.5 * (session.lines.length + 1);
    return {
      id: i + 1,
      hostId: session.host[0],
      userId: "1",
      username: "admin",
      target: session.host[1],
      startedAt: ago(hours),
      endedAt: ago(hours - duration / 3600),
      duration: Math.round(duration),
      protocol: session.host[0] === 15 ? "telnet" : "ssh",
      format: "asciicast" as const,
      cutShort: null,
      sha256: "3f7a1c9e5b20d8446e0a9f12c7b3d5e8".repeat(2),
      hold: i === 1,
      encrypted: true,
      sizeBytes: sizeOf(cast(i)),
    };
  }),
);

function find(id: string): Recording {
  const row = recordings.find(Number(id));
  if (!row) throw new HttpError(404, { error: "Recording not found" });
  return row;
}

get(`${P}/policy`, () => ({
  on: false,
  required: false,
  typedKeys: false,
}));
get(P, (req) => {
  const search = req.query.search?.toLowerCase();
  const logs = recordings
    .all()
    .filter(
      (r) =>
        (!req.query.hostId || r.hostId === Number(req.query.hostId)) &&
        (!search || r.target?.toLowerCase().includes(search)),
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return { total: logs.length, logs };
});
get(`${P}/:id`, (req) => ({ log: find(req.params.id) }));
get(`${P}/:id/index`, (req) => {
  const row = find(req.params.id);
  return {
    startMs: 0,
    durationMs: (row.duration ?? 0) * 1000,
    sizeBytes: row.sizeBytes,
    points: [{ at: 0, offset: 0 }],
  };
});
get(`${P}/:id/search`, (req) => {
  const row = find(req.params.id);
  const wanted = String(req.query.q ?? "").toLowerCase();
  return {
    matches: SESSIONS[row.id - 1].lines.flatMap((line, i) =>
      line.toLowerCase().includes(wanted) ? [{ at: 1.5 * (i + 1), line }] : [],
    ),
    more: false,
  };
});
get(`${P}/:id/access`, () => ({
  access: [{ id: 1, username: "admin", action: "viewed", at: ago(2) }],
}));
const notes = collection<RecordingNote & { recordingId: number }>(
  "recording-notes",
  () => [
    {
      id: 1,
      recordingId: 1,
      at: 6000,
      username: "ana",
      text: "Config test passed before the reload",
      mine: false,
    },
  ],
);
const noteText = (body: unknown) => {
  const text = String((body as { text?: unknown })?.text ?? "").trim();
  if (!text) throw new HttpError(400, { error: "A note needs some text" });
  return text;
};
get(`${P}/:id/notes`, (req) => ({
  notes: notes
    .all()
    .filter((note) => note.recordingId === find(req.params.id).id)
    .sort((a, b) => a.at - b.at),
}));
post(`${P}/:id/notes`, (req) => {
  notes.insert({
    id: notes.nextId(),
    recordingId: find(req.params.id).id,
    at: Number((req.body as { at?: number }).at) || 0,
    username: "demo",
    text: noteText(req.body),
    mine: true,
  });
  return { success: true };
});
put(`${P}/:id/notes/:noteId`, (req) => {
  notes.patch(req.params.noteId, { text: noteText(req.body) });
  return { success: true };
});
del(`${P}/:id/notes/:noteId`, (req) => {
  notes.remove(req.params.noteId);
  return { success: true };
});
post(`${P}/:id/verify`, (req) => {
  find(req.params.id);
  return { status: "ok" };
});
put(`${P}/:id/hold`, (req) => {
  const { hold } = req.body as { hold: boolean };
  recordings.patch(find(req.params.id).id, { hold });
  return { success: true, hold };
});
del(`${P}/:id`, (req) => {
  recordings.remove(find(req.params.id).id);
  return { success: true };
});

// The player reads the file in byte ranges with fetch.
const CONTENT = /^\/plugin-api\/session-recording\/(\d+)\/content/;
rawFetch(
  (path) => CONTENT.test(path),
  async (path, init) => {
    const id = Number(CONTENT.exec(path)![1]);
    if (!recordings.find(id)) return new Response(null, { status: 404 });
    const bytes = new TextEncoder().encode(cast(id - 1));
    const range = /bytes=(\d+)-(\d*)/.exec(
      new Headers(init?.headers).get("Range") ?? "",
    );
    const headers = { "Content-Type": "application/x-asciicast" };
    if (!range) return new Response(bytes, { headers });
    const end = range[2] ? Number(range[2]) + 1 : bytes.length;
    return new Response(bytes.slice(Number(range[1]), end), {
      status: 206,
      headers,
    });
  },
);
