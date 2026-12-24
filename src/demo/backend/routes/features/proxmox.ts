import { HttpError, get, post } from "../../router";
import { publishDemoJob } from "../../jobs";
import { value } from "../../store";
import { DEMO_HOSTS } from "../../../fixtures/hosts";
import type { GuestRow, PowerAction } from "@/features/proxmox/api";

// The guests of the demo's Proxmox host. The ones that are also demo hosts
// link to them, like after a sync.
const P = "/plugin-api/proxmox/guests";
const NODE_HOST_ID = 7;

function guest(
  vmid: number,
  type: GuestRow["type"],
  name: string,
  status = "running",
  node = "pve",
): GuestRow {
  const host = DEMO_HOSTS.find((entry) => entry.name === name);
  return {
    vmid,
    type,
    name,
    node,
    status,
    hostId: host?.id ?? null,
    hostName: host?.name ?? null,
  };
}

const guests = value<GuestRow[]>("proxmox-guests", () => [
  guest(100, "qemu", "web-01"),
  guest(101, "qemu", "web-02"),
  guest(102, "qemu", "db-primary"),
  guest(103, "qemu", "db-replica", "running", "pve2"),
  guest(104, "lxc", "cache-01"),
  guest(105, "lxc", "pihole"),
  guest(106, "qemu", "media-server", "stopped", "pve2"),
  guest(110, "qemu", "windows-test", "stopped"),
  guest(111, "lxc", "uptime", "running", "pve2"),
]);

get(`${P}/:hostId/tree`, (req) => ({
  items: Number(req.params.hostId) === NODE_HOST_ID ? guests.get() : [],
}));

post(`${P}/:hostId/:vmid/power/:action`, (req) => {
  const vmid = Number(req.params.vmid);
  const action = req.params.action as PowerAction;
  const found = guests.get().find((entry) => entry.vmid === vmid);
  if (!found) throw new HttpError(404, { error: "Guest not found" });
  const status = action === "start" || action === "reboot";
  guests.update((all) =>
    all.map((entry) =>
      entry.vmid === vmid
        ? { ...entry, status: status ? "running" : "stopped" }
        : entry,
    ),
  );
  const now = new Date().toISOString();
  publishDemoJob({
    id: `proxmox-${vmid}-${Date.now()}`,
    kind: "proxmox-power",
    title: {
      key: `features.proxmox.job.${action}`,
      params: { name: found.name },
    },
    detail: null,
    hostIds: [NODE_HOST_ID],
    percent: 100,
    progress: null,
    etaSeconds: null,
    state: "done",
    startedAt: now,
    endedAt: now,
    can: { stop: false, retry: false, cleanup: false },
    seen: false,
    link: { tabType: "proxmox", hostId: NODE_HOST_ID, data: { vmid } },
  });
  return { started: true };
});

// The guest's screen is the remote desktop demo's VNC scene.
post(`${P}/:hostId/:vmid/screen`, (req) => ({
  token: btoa(
    JSON.stringify({ hostId: Number(req.params.hostId), protocol: "vnc" }),
  ),
}));
