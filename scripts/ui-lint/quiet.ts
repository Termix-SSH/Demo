import type { Page } from "playwright";

const open = new WeakMap<Page, Map<unknown, number>>();
const lastActive = new WeakMap<Page, number>();

/** Counts requests from the page and its frames so waits can end early. */
export function trackRequests(page: Page): void {
  const pending = new Map<unknown, number>();
  open.set(page, pending);
  lastActive.set(page, Date.now());
  const done = (r: unknown) => {
    pending.delete(r);
    lastActive.set(page, Date.now());
  };
  page.on("request", (r) => {
    pending.set(r, Date.now());
    lastActive.set(page, Date.now());
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
}

/**
 * Waits until no request has started or ended for idleMs, at least minMs and
 * at most maxMs. Requests open longer than longMs (event streams, long polls)
 * do not count, so a page that polls still ends early.
 */
export async function quiet(
  page: Page,
  maxMs: number,
  { idleMs = 500, minMs = 300, longMs = 2000 } = {},
): Promise<void> {
  const pending = open.get(page);
  if (!pending) return page.waitForTimeout(maxMs);
  const start = Date.now();
  await page.waitForTimeout(Math.min(minMs, maxMs));
  while (Date.now() - start < maxMs) {
    const now = Date.now();
    const busy = [...pending.values()].some((t) => now - t < longMs);
    if (!busy && now - (lastActive.get(page) ?? 0) >= idleMs) return;
    await page.waitForTimeout(100);
  }
}
