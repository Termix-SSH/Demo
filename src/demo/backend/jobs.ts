import type { PublicJob } from "@/types/jobs/types";
import { get, post } from "./router";

const jobs = new Map<string, PublicJob>();
const listeners = new Set<(job: PublicJob) => void>();

export const demoJobs = () => [...jobs.values()];

export function onDemoJob(listener: (job: PublicJob) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function publishDemoJob(job: PublicJob) {
  jobs.set(job.id, job);
  for (const listener of listeners) listener(job);
}

get("/jobs", () => ({ jobs: demoJobs() }));
post("/jobs/:id/seen", (req) => {
  const job = jobs.get(req.params.id);
  if (job) publishDemoJob({ ...job, seen: true });
});
