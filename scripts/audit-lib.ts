/** Shared pieces of the UI audit scripts: args, login and the palette. */
import type { Page } from "playwright";

export function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

export const SKIP =
  /^(Reconnect|Split|GitHub|Discord|Report a bug|Documentation|Sign out|Log out|Lock|Restart|Shut ?down|Reboot|Delete|Remove|Disconnect)|\d+\/\d+\/\d+|@/i;
export const DESTRUCTIVE =
  /delete|remove|reboot|restart|shut|power|stop|kill|wipe|reset|revoke|uninstall|disable|turn off|sign out|log ?out|lock|drop|purge|vacuum|format|rotate|apply|deploy|run|start|wake|sleep|kick|end session/i;

export const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, "-").slice(0, 50);

export async function settle(page: Page, ms = 800) {
  await page.waitForTimeout(ms);
}

const lastActivity = new WeakMap<Page, number>();

function trackActivity(page: Page) {
  if (lastActivity.has(page)) return;
  lastActivity.set(page, Date.now());
  const touch = () => lastActivity.set(page, Date.now());
  page.on("request", touch);
  page.on("requestfinished", touch);
  page.on("requestfailed", touch);
  page.on("frameattached", touch);
  page.on("framenavigated", touch);
}

/**
 * Waits until the page looks done: no request started or ended for `quiet`
 * ms and no loading state showing in the page or a frame. Never shorter than
 * `min`, never longer than `max`. Long polls never end, so only activity counts.
 */
export async function ready(page: Page, max: number, min = 600, quiet = 700) {
  trackActivity(page);
  const start = Date.now();
  await page.waitForTimeout(Math.min(min, max));
  while (Date.now() - start < max) {
    const idle = Date.now() - (lastActivity.get(page) ?? 0) >= quiet;
    if (idle && !(await loadingShown(page))) return;
    await page.waitForTimeout(150);
  }
}

async function loadingShown(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    const busy = await frame
      .locator('[data-slot="loading-state"]:visible')
      .count()
      .catch(() => 0);
    if (busy) return true;
  }
  return false;
}

export async function login(
  page: Page,
  url: string,
  user = "test",
  pass = "test123",
) {
  await page.goto(url);
  await settle(page, 2500);
  const field = page.locator("#login-user");
  if (await field.count()) {
    await field.first().fill(user);
    await page.locator("#login-pass").fill(pass);
    await page.keyboard.press("Enter");
  }
  await page
    .locator('[data-slot="tab-stage"], main, #root > *')
    .first()
    .waitFor({ timeout: 30000 });
  await settle(page, 4000);
  await skipSetup(page);
}

/**
 * A fresh server opens the first run setup over the shell, and on a slow
 * machine it can show up a while after login. Waits for the shell or the
 * setup, and skips the setup.
 */
/**
 * The button that leaves the setup stage. A one step flow shows only "Done",
 * so that is matched inside the setup dialog only.
 */
export function setupButton(page: Page) {
  return page
    .getByRole("button", { name: /^(Skip setup|Not now)$/ })
    .or(
      page
        .getByRole("dialog", { name: "Termix setup" })
        .getByRole("button", { name: /^Done$/ }),
    );
}

export async function skipSetup(page: Page, waitMs = 90_000) {
  const skip = setupButton(page);
  const rail = page.locator("[data-rail-item]").first();
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    if (await skip.count()) {
      await skip.first().click();
      await settle(page, 2500);
      continue;
    }
    if (await rail.count()) {
      // The setup can open just after the shell draws.
      await settle(page, 3000);
      if (!(await skip.count())) return;
      continue;
    }
    await settle(page, 1000);
  }
}

export async function openPalette(page: Page) {
  const input = page.locator("[cmdk-input]").first();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  try {
    await input.waitFor({ timeout: 2500 });
  } catch {
    await page.mouse.click(5, 5);
    await page.keyboard.press("Control+k");
    await input.waitFor({ timeout: 5000 });
  }
  await settle(page, 300);
}

export async function paletteItems(page: Page) {
  await openPalette(page);
  await settle(page, 800);
  const items = await page
    .locator("[cmdk-item]")
    .evaluateAll((nodes) =>
      nodes.map((node) => (node.textContent ?? "").trim().replace(/\s+/g, " ")),
    );
  await page.keyboard.press("Escape");
  return items;
}

export type Noise = {
  errors: string[];
  csp: string[];
  refused: string[];
  reads: string[];
  ready: string[];
  /** Error toasts, when TOAST_WATCH is installed. */
  toasts: string[];
};

export function watch(
  page: Page,
  { source = false }: { source?: boolean } = {},
): Noise {
  const noise: Noise = {
    errors: [],
    csp: [],
    refused: [],
    reads: [],
    ready: [],
    toasts: [],
  };
  page.on("console", (msg) => {
    const text = msg.text().replace(/\s+/g, " ").slice(0, 300);
    if (text.startsWith("[csp-violation]")) noise.csp.push(text.slice(16));
    else if (text.startsWith("[toast-error]"))
      noise.toasts.push(text.slice(14));
    else if (text.startsWith("[frame-policy] refused"))
      noise.refused.push(text);
    else if (text.startsWith("[frame-read]")) noise.reads.push(text);
    else if (/^\[frame\] .* never reported ready/.test(text)) {
      noise.ready.push(text);
    } else if (
      msg.type() === "error" &&
      !text.startsWith("Failed to load resource") &&
      // The walk never clicks inside a frame, so the browser refuses its autofocus.
      !text.includes("focus-without-user-activation")
    ) {
      // Name the plugin whose frame code logged it.
      const from = source ? msg.location().url : "";
      const asset = /\/plugin-assets\/[^/]+\//.exec(from)?.[0];
      noise.errors.push(asset ? `${text} @ ${asset}` : text);
    }
  });
  page.on("pageerror", (error) =>
    noise.errors.push(`PAGE ERROR ${String(error).slice(0, 300)}`),
  );
  // Name the request behind a "Failed to load resource" line.
  page.on("response", (response) => {
    const status = response.status();
    if (status < 400 || status === 401) return;
    // Vite's dev server answers a stale pre-bundled dep with 504 and reloads.
    if (
      status === 504 &&
      response.url().includes("/node_modules/.vite/deps/")
    ) {
      return;
    }
    noise.errors.push(
      `${status} ${response.request().method()} ${response
        .url()
        .replace(/^https?:\/\/[^/]+/, "")
        .replace(/^\/__termix_api\/\d+/, "")
        .slice(0, 200)}`,
    );
  });
  return noise;
}

/** Reports every CSP violation in the page and in each frame as a console line. */
export const CSP_WATCH = `document.addEventListener("securitypolicyviolation", (e) => {
  const where = (location.origin === "null" ? "sandboxed frame " : "") + location.pathname;
  const from = e.sourceFile ? " from " + e.sourceFile.replace(/^https?:\\/\\/[^/]+/, "") + ":" + e.lineNumber : "";
  console.error("[csp-violation] " + e.effectiveDirective + " blocked " + (e.blockedURI || "inline") + " in " + where + from);
}, true);`;

/** Reports every error toast (sonner) in the page and in each frame as a console line. */
export const TOAST_WATCH = `(() => {
  const seen = new WeakSet();
  const scan = () => {
    for (const el of document.querySelectorAll('[data-sonner-toast][data-type="error"]')) {
      if (seen.has(el)) continue;
      seen.add(el);
      const where = (location.origin === "null" ? "sandboxed frame " : "") + location.pathname;
      console.error("[toast-error] " + (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 200) + " in " + where);
    }
  };
  const start = () => new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  if (document.documentElement) start(); else document.addEventListener("DOMContentLoaded", start);
})();`;
