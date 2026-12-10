import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { quiet, trackRequests } from "../quiet";

function fakePage() {
  const page = new EventEmitter() as EventEmitter & {
    waitForTimeout: (ms: number) => Promise<void>;
  };
  page.waitForTimeout = (ms) => new Promise((r) => setTimeout(r, ms));
  return page as unknown as Page & EventEmitter;
}

test("quiet ends early once requests stop", async () => {
  const page = fakePage();
  trackRequests(page);
  const req = {};
  page.emit("request", req);
  setTimeout(() => page.emit("requestfinished", req), 100);
  const start = Date.now();
  await quiet(page, 3000, { idleMs: 200, minMs: 50 });
  const took = Date.now() - start;
  assert.ok(took >= 280 && took < 1000, `took ${took}`);
});

test("quiet waits while a fresh request is open", async () => {
  const page = fakePage();
  trackRequests(page);
  page.emit("request", {});
  const start = Date.now();
  await quiet(page, 600, { idleMs: 100, minMs: 50 });
  assert.ok(Date.now() - start >= 600);
});

test("quiet ignores a request that stays open (an event stream)", async () => {
  const page = fakePage();
  trackRequests(page);
  page.emit("request", {});
  const start = Date.now();
  await quiet(page, 3000, { idleMs: 100, minMs: 50, longMs: 300 });
  const took = Date.now() - start;
  assert.ok(took >= 300 && took < 1500, `took ${took}`);
});

test("quiet without tracking is a plain sleep", async () => {
  const page = fakePage();
  const start = Date.now();
  await quiet(page, 300);
  assert.ok(Date.now() - start >= 300);
});
