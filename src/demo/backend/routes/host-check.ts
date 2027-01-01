import type {
  CheckPart,
  CheckResult,
  CheckRun,
  CheckVerdict,
} from "@/types/host-check";
import { DEMO_OFFLINE_HOSTS } from "../../fixtures/hosts";
import { del, get, HttpError, post } from "../router";
import { hosts } from "./hosts";

// Check connection. No packet leaves the browser, the answers are made up.

const PATH = "/host/db/host/:id/check";
const runs = new Map<string, { run: CheckRun; ready: number }>();

function answer(id: string, part: CheckPart): CheckRun {
  const host = hosts.find(id);
  if (!host) throw new HttpError(404, { error: "Host not found" });
  const off = DEMO_OFFLINE_HOSTS.has(Number(host.id));
  const ssh = host.enableSsh !== false;
  const port = ssh ? Number(host.port) || 22 : 3389;
  const protocol = ssh ? ("ssh" as const) : ("rdp" as const);
  const through = part === "through";
  const portResult: CheckResult = {
    kind: "port",
    target: "host",
    protocol,
    port,
    through,
    state: off ? "noAnswer" : "open",
    tries: off ? [null, null, null] : [11, 9, 10],
    answer: off
      ? null
      : {
          protocol,
          web: false,
          banner: ssh ? "SSH-2.0-OpenSSH_10.0p2 Debian-7" : null,
          silent: false,
        },
  };
  const results: Record<CheckPart, CheckResult[]> = {
    base: [
      {
        kind: "name",
        target: "host",
        state: "address",
        name: String(host.ip),
        addresses: [String(host.ip)],
      },
      portResult,
      {
        kind: "ping",
        target: "host",
        state: off ? "none" : "reply",
        ms: off ? null : 9,
      },
    ],
    through: [portResult],
    path: [
      {
        kind: "path",
        target: "host",
        state: off ? "lost" : "reached",
        hops: off
          ? ["10.0.0.1", null, null]
          : ["10.0.0.1", "10.0.4.1", String(host.ip)],
      },
    ],
  };
  const verdict: CheckVerdict = off
    ? { code: "off", target: "host", port, protocol }
    : { code: "fine", target: "host" };
  return {
    id: `check-${Date.now()}`,
    part,
    state: "done",
    hidden: false,
    knock: false,
    canGoThrough: false,
    canTrace: true,
    results: results[part],
    verdict: part === "path" ? null : verdict,
  };
}

const unfinished = (run: CheckRun): CheckRun => ({
  ...run,
  state: "running",
  results: run.results.slice(0, 1),
  verdict: null,
});

post(PATH, (req) => {
  const { part = "base" } = (req.body ?? {}) as { part?: CheckPart };
  const run = answer(req.params.id, part);
  runs.set(run.id, { run, ready: Date.now() + 900 });
  return unfinished(run);
});
get(PATH, (req) => {
  const found = runs.get(String(req.query.run));
  if (!found) throw new HttpError(404, { error: "Check not found" });
  return Date.now() < found.ready ? unfinished(found.run) : found.run;
});
del(PATH, (req) => {
  runs.delete(String(req.query.run));
  return { success: true };
});
