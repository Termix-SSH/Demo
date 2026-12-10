import type { Page } from "playwright";

const open = new WeakMap<Page, Set<unknown>>();
const lastActive = new WeakMap<Page, number>();

/** Counts requests from the page and its frames so waits can end early. */
export function trackRequests(page: Page): void {
  const pending = new Set<unknown>();
  open.set(page, pending);
  lastActive.set(page, Date.now());
  const done = (r: unknown) => {
    pending.delete(r);
    lastActive.set(page, Date.now());
  };
  page.on("request", (r) => {
    pending.add(r);
    lastActive.set(page, Date.now());
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
}

/**
 * Waits until no request has been open for idleMs, at least minMs and at most
 * maxMs. A page that never goes quiet (polling, a stuck request) waits maxMs,
 * the same as a plain sleep.
 */
export async function quiet(
  page: Page,
  maxMs: number,
  { idleMs = 500, minMs = 300 } = {},
): Promise<void> {
  const pending = open.get(page);
  if (!pending) return page.waitForTimeout(maxMs);
  const start = Date.now();
  await page.waitForTimeout(Math.min(minMs, maxMs));
  while (Date.now() - start < maxMs) {
    const idle = Date.now() - (lastActive.get(page) ?? 0);
    if (pending.size === 0 && idle >= idleMs) return;
    await page.waitForTimeout(100);
  }
}
