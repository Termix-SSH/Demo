import type { PublicJob } from "@/types/jobs/types";
import type {
  UpkeepAction,
  UpkeepCheck,
  UpkeepHostRun,
  UpkeepRun,
  UpdatePackage,
} from "@/types/host-metrics/upkeep";
import { DEMO_OFFLINE_HOSTS } from "../../../fixtures/hosts";
import { publishDemoJob } from "../../jobs";
import { get, HttpError, post } from "../../router";
import { value } from "../../store";
import { hosts } from "../hosts";

// Nothing is installed or restarted. A run only plays its steps on a timer.

const P = "/plugin-api/host-metrics/upkeep";
const WINDOWS_HOST_ID = 11;

const PACKAGES: UpdatePackage[] = [
  { name: "openssl", from: "3.5.4-1", to: "3.5.4-1+deb13u2" },
  { name: "libssl3t64", from: "3.5.4-1", to: "3.5.4-1+deb13u2" },
  { name: "curl", from: "8.14.1-2", to: "8.14.1-2+deb13u2" },
  { name: "nginx", from: "1.26.3-3", to: "1.26.3-3+deb13u1" },
  { name: "tzdata", from: "2026b-0", to: "2026c-0" },
];
const SECURITY = PACKAGES.slice(0, 3);

/** Hosts that were updated in this demo have nothing left to install. */
const updated = value<number[]>("upkeep-updated", () => []);
const runs = new Map<string, UpkeepRun>();

function hostName(id: number): string {
  return String(hosts.find(id)?.name ?? "");
}

post(`${P}/check/:id`, (req): UpkeepCheck => {
  const hostId = Number(req.params.id);
  if (!hosts.find(hostId))
    throw new HttpError(404, { error: "Host not found" });
  const offline = DEMO_OFFLINE_HOSTS.has(hostId);
  const windows = hostId === WINDOWS_HOST_ID;
  const none = offline || updated.get().includes(hostId);
  return {
    hostId,
    problem: offline ? "unreachable" : null,
    error: null,
    warning: null,
    manager: windows ? "windows" : "apt",
    packages: none ? [] : PACKAGES,
    security: none ? [] : SECURITY,
    held: 0,
    kernel: false,
    self: false,
  };
});

function outputOf(action: UpkeepAction, packages: UpdatePackage[]): string {
  if (action === "restart") return "The host restarted and answers again.\n";
  if (action === "shutdown") return "The host is off.\n";
  return [
    "Reading package lists...",
    "Building dependency tree...",
    ...packages.map(
      ({ name, from, to }) => `Setting up ${name} (${to}) over (${from}) ...`,
    ),
    "Done.",
    "",
  ].join("\n");
}

function publish(run: UpkeepRun) {
  const many = run.hosts.length > 1;
  const over = run.hosts.filter(
    (host) => host.state === "ok" || host.state === "failed",
  ).length;
  const job: PublicJob = {
    id: run.jobId,
    kind: "host-upkeep",
    title: {
      key: `jobs.title.upkeep.${run.action}${many ? "Many" : ""}`,
      params: { name: run.hosts[0].hostName, count: run.hosts.length },
    },
    detail: null,
    hostIds: run.hosts.map((host) => host.hostId),
    percent: Math.round((over / run.hosts.length) * 100),
    progress: null,
    etaSeconds: null,
    state:
      run.state === "running"
        ? "running"
        : run.hosts.some((host) => host.state === "failed")
          ? "failed"
          : "done",
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    can: { stop: false, retry: false, cleanup: false },
    link: {
      tabType: many ? "hosts" : "host-metrics",
      ...(many ? {} : { hostId: run.hosts[0].hostId }),
      action: "host-metrics.upkeepRun",
      data: { runId: run.id },
    },
    seen: false,
  };
  publishDemoJob(job);
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function play(run: UpkeepRun) {
  const packages = run.securityOnly ? SECURITY : PACKAGES;
  await Promise.all(
    run.hosts.map(async (host, i) => {
      await wait(400 + i * 300);
      const begun = Date.now();
      host.state = "running";
      const lines = outputOf(run.action, packages).split("\n");
      if (DEMO_OFFLINE_HOSTS.has(host.hostId)) {
        await wait(1200);
        host.state = "failed";
        host.problem = "unreachable";
      } else {
        if (run.action === "restart") host.state = "reconnecting";
        for (const line of lines.slice(0, -1)) {
          await wait(run.action === "updates" ? 500 : 2500);
          host.output += `${line}\n`;
        }
        host.state = "ok";
        if (run.action === "updates") {
          host.rebootNeeded = false;
          if (!run.securityOnly) {
            updated.update((ids) => [...new Set([...ids, host.hostId])]);
          }
        }
      }
      host.durationMs = Date.now() - begun;
      publish(run);
    }),
  );
  run.state = "done";
  run.endedAt = new Date().toISOString();
  publish(run);
}

post(`${P}/runs`, (req) => {
  const body = req.body as {
    action: UpkeepAction;
    hostIds: number[];
    securityOnly?: boolean;
  };
  const id = `upkeep-${Date.now()}`;
  const run: UpkeepRun = {
    id,
    jobId: `job-${id}`,
    action: body.action,
    securityOnly: body.securityOnly === true,
    startedAt: new Date().toISOString(),
    endedAt: null,
    state: "running",
    hosts: body.hostIds.map((hostId): UpkeepHostRun => ({
      hostId,
      hostName: hostName(hostId),
      state: "waiting",
      problem: null,
      error: null,
      warning: null,
      output: "",
      durationMs: null,
      rebootNeeded: null,
    })),
  };
  runs.set(id, run);
  publish(run);
  void play(run);
  return { runId: id, jobId: run.jobId };
});
get(`${P}/runs/:id`, (req) => {
  const run = runs.get(req.params.id);
  if (!run) throw new HttpError(404, { error: "Run not found" });
  return structuredClone(run);
});
