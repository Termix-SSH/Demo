/**
 * Clicks every visible button and menu item of a screen and watches 1.5 s
 * for any reaction: a DOM change, a request, a navigation, a focus move, a
 * new frame, a page, a download or a dialog. None means the control is
 * dead. Controls with aria-expanded are also checked to stay open for
 * 500 ms. Requests that would change data are aborted while it runs (an
 * attempt still counts as a reaction), and confirms are cancelled.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Frame, Page, Request } from "playwright";
import { settle, type Noise } from "../audit-lib";

const DETECT = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "detect.js"),
  "utf8",
);

export interface ProbeIssue {
  category: string;
  rule: string;
  name: string;
  tag: string;
  role: string;
  path: string;
  rect: { x: number; y: number; w: number; h: number };
  detail: string;
  plugin: string | null;
  frameKey?: string;
  crop?: string;
}

interface ProbeOptions {
  reopen: () => Promise<boolean>;
  frames: () => Promise<
    { frame: Frame; plugin: string; key: string; view: boolean }[]
  >;
  noise: Noise;
  outDir: string;
  base: string;
  /** Skip the shell outside the open tab (Home probes it once). */
  contentOnly?: boolean;
  /** Wait for a reaction. */
  watchMs?: number;
  limit?: number;
}

const WATCH_MS = 1500;
const LIMIT = 30;
// Never clicked: they leave the session, open other sites or end things.
const NEVER =
  /^(sign out|log ?out|lock|restart|shut ?down|reboot|reload|github|discord|documentation|docs|report a bug|delete account)/i;

const CANDIDATES_FN = `((contentOnly) => {
  const out = [];
  const stage = document.querySelector('[data-slot="tab-stage"]');
  const nodes = document.querySelectorAll("button, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=combobox], [aria-haspopup]:not(input)");
  let i = 0;
  for (const el of nodes) {
    i++;
    if (el.matches(":disabled, [aria-disabled=true], [data-disabled]")) continue;
    if (el.closest(".xterm, .cm-editor, .monaco-editor, [data-sonner-toaster], [cmdk-root]")) continue;
    if (!globalThis.__uiLintShown || !globalThis.__uiLintShown(el)) continue;
    // The shell (rail, sidebar, top bar) is the same on every screen; Home probes it.
    if (contentOnly && stage && !el.closest('[data-slot="tab-stage"] > :not([hidden])')) continue;
    if (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-current") === "page" || el.getAttribute("data-state") === "active") continue;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const id = "ul" + i;
    el.setAttribute("data-ui-lint-id", id);
    out.push({
      id,
      name: globalThis.__uiLintName(el),
      path: globalThis.__uiLintPath(el),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role") || "",
      expanded: el.getAttribute("aria-expanded"),
      popup: el.getAttribute("aria-haspopup"),
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    });
  }
  return out;
})`;
const candidates = (contentOnly: boolean) =>
  `${DETECT}\n;${CANDIDATES_FN}(${contentOnly})`;

/** Notes DOM changes, except on nodes that were already busy before the click. */
const ARM = `(() => {
  const s = globalThis.__uiLintWatch || (globalThis.__uiLintWatch = {});
  if (s.observer) s.observer.disconnect();
  s.noisy = new Set();
  s.count = 0;
  s.phase = "baseline";
  s.focus = document.activeElement;
  const skip = /^data-(focus|hover|press|active)|^aria-describedby$/;
  const tip = (n) => n && n.nodeType === 1 && (n.matches("[role=tooltip], [data-slot=tooltip-content]") || n.querySelector("[role=tooltip]") || n.closest("[role=tooltip], [data-slot=tooltip-content]"));
  s.observer = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "attributes" && skip.test(m.attributeName || "")) continue;
      // Tooltips open on hover and close on click; that is not the control working.
      if (m.type === "attributes" && m.attributeName === "data-state" && /delayed-open|instant-open/.test((m.oldValue || "") + (m.target.getAttribute("data-state") || ""))) continue;
      if (m.type === "childList" && [...m.addedNodes, ...m.removedNodes].length && [...m.addedNodes, ...m.removedNodes].every((n) => tip(n) || (n.nodeType === 3 && tip(m.target)))) continue;
      if (tip(m.target)) continue;
      const target = m.target;
      if (s.phase === "baseline") { s.noisy.add(m.type === "characterData" ? target.parentNode : target); continue; }
      let busy = false;
      for (let n = target; n; n = n.parentNode) if (s.noisy.has(n)) { busy = true; break; }
      if (!busy) s.count++;
    }
  });
  s.observer.observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true });
  return true;
})()`;

const GO = `(() => { const s = globalThis.__uiLintWatch; if (s) { s.phase = "click"; s.count = 0; s.focus = document.activeElement; } return true; })()`;

const READ = `(() => {
  const s = globalThis.__uiLintWatch;
  if (!s) return { count: 0, focus: false };
  const now = document.activeElement;
  // Focus landing on the clicked control (or the frame holding it) is the click itself.
  const moved = now !== s.focus && !(now && (now.tagName === "IFRAME" || now.closest("[data-ui-lint-target]")));
  const out = { count: s.count, focus: moved };
  return out;
})()`;

const STOP = `(() => { const s = globalThis.__uiLintWatch; if (s && s.observer) s.observer.disconnect(); return true; })()`;

function within<T>(work: Promise<T>, fallback: T, ms = 4000): Promise<T> {
  return Promise.race([
    work.catch(() => fallback),
    new Promise<T>((r) => setTimeout(() => r(fallback), ms)),
  ]);
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export async function probeScreen(
  page: Page,
  opts: ProbeOptions,
): Promise<ProbeIssue[]> {
  const watchMs = opts.watchMs ?? WATCH_MS;
  const limit = opts.limit ?? LIMIT;
  const context = page.context();
  const issues: ProbeIssue[] = [];
  // Changes never reach the server while probing; the attempt is the reaction.
  let attempts = 0;
  const route = async (r: import("playwright").Route) => {
    const req = r.request();
    if (
      MUTATING.has(req.method()) &&
      !/\/users\/(login|refresh|me)\b/.test(req.url())
    ) {
      attempts++;
      await r.abort("blockedbyclient").catch(() => {});
    } else await r.fallback().catch(() => {});
  };
  await context.route("**/*", route);
  try {
    const scopes = async () => {
      const list: { frame: Frame; plugin: string | null; key?: string }[] = [
        { frame: page.mainFrame(), plugin: null },
      ];
      for (const f of await opts.frames()) list.push(f);
      return list;
    };
    const all: {
      scope: number;
      plugin: string | null;
      key?: string;
      c: Candidate;
    }[] = [];
    const first = await scopes();
    for (let s = 0; s < first.length; s++) {
      const found = (await within(
        first[s].frame.evaluate(candidates(!!opts.contentOnly)),
        [] as Candidate[],
        8000,
      )) as Candidate[];
      for (const c of found)
        all.push({ scope: s, plugin: first[s].plugin, key: first[s].key, c });
    }
    // What the screen looks like at rest: its controls in every frame.
    const signature = async () => {
      const parts: string[] = [page.url().split("#")[0]];
      for (const sc of await scopes()) {
        const found = (await within(
          sc.frame.evaluate(candidates(!!opts.contentOnly)),
          [] as Candidate[],
          8000,
        )) as Candidate[];
        parts.push(`${sc.plugin}:${found.map((c) => c.name).join("|")}`);
      }
      return parts.join("\n");
    };
    const rest = await signature();
    let dirty = false;
    let done = 0;
    for (const item of all) {
      if (done >= limit) break;
      const { c } = item;
      if (!c.name || NEVER.test(c.name)) continue;
      done++;
      if (dirty) {
        const ok = await within(opts.reopen(), false, 60_000);
        dirty = false;
        if (!ok) break;
        await settle(page, 1000);
      }
      const list = await scopes();
      const scope =
        list.find(
          (x) =>
            x.plugin === item.plugin &&
            (item.plugin === null || x.key === item.key),
        ) ?? list[item.scope];
      if (!scope) continue;
      // Ids stay on the nodes, but a re-render may drop them; mark again.
      let target = scope.frame.locator(`[data-ui-lint-id="${c.id}"]`).first();
      if (!(await within(target.count(), 0, 2000))) {
        await within(
          scope.frame.evaluate(candidates(!!opts.contentOnly)),
          [],
          8000,
        );
        target = scope.frame.locator(`[data-ui-lint-id="${c.id}"]`).first();
        if (!(await within(target.count(), 0, 2000))) continue;
        const again = await within(
          target.evaluate((el) =>
            (
              globalThis as unknown as { __uiLintName: (e: Element) => string }
            ).__uiLintName(el),
          ),
          "",
          2000,
        );
        if (again !== c.name) continue;
      }
      await within(target.hover({ timeout: 2000 }), undefined, 3000);
      await page.waitForTimeout(200);
      await within(
        target.evaluate((el) => el.setAttribute("data-ui-lint-target", "")),
        undefined,
        1000,
      );
      // Arm the page and its visible frames, then let them show what they do on their own.
      const frameCount = page.frames().length;
      const frames = (await scopes()).map((x) => x.frame);
      await Promise.all(
        frames.map((f) => within(f.evaluate(ARM), false, 2000)),
      );
      const baseUrls = new Set<string>();
      const baseline = (req: Request) => baseUrls.add(urlKey(req));
      page.on("request", baseline);
      await page.waitForTimeout(500);
      page.off("request", baseline);
      await Promise.all(frames.map((f) => within(f.evaluate(GO), false, 2000)));
      const signals: string[] = [];
      const onRequest = (req: Request) => {
        if (!baseUrls.has(urlKey(req)))
          signals.push(`request ${req.method()} ${urlKey(req)}`);
      };
      const onNav = (f: Frame) =>
        signals.push(`navigated ${f === page.mainFrame() ? "page" : "frame"}`);
      const onAttach = () => signals.push("new frame");
      const onPage = (p: Page) => {
        signals.push("new page");
        void p.close().catch(() => {});
      };
      const onDownload = () => signals.push("download");
      const onDialog = () => signals.push("dialog");
      page.on("request", onRequest);
      page.on("framenavigated", onNav);
      page.on("frameattached", onAttach);
      page.on("download", onDownload);
      page.on("dialog", onDialog);
      context.on("page", onPage);
      const before = attempts;
      const expanded: (string | null)[] = [];
      let clickError: string | null = null;
      try {
        await target.click({ timeout: 2500 });
      } catch (error) {
        clickError = String(error).split("\n")[0].slice(0, 200);
      }
      // Stop at the first reaction; a dead control waits the whole time.
      const t0 = Date.now();
      const readAll = async () => {
        const reads = await Promise.all(
          frames.map(
            (f) =>
              within(
                f.evaluate(READ),
                { count: 0, focus: false },
                1500,
              ) as Promise<{
                count: number;
                focus: boolean;
              }>,
          ),
        );
        for (const read of reads) {
          if (read.count) signals.push(`dom ${read.count}`);
          if (read.focus) signals.push("focus moved");
        }
      };
      while (Date.now() - t0 < watchMs) {
        await page.waitForTimeout(c.expanded !== null ? 150 : 250);
        if (c.expanded !== null && expanded.length < 2) {
          expanded.push(
            await within(target.getAttribute("aria-expanded"), null, 1000),
          );
          if (expanded.length === 1) {
            await page.waitForTimeout(500);
            expanded.push(
              await within(target.getAttribute("aria-expanded"), null, 1000),
            );
          }
        }
        if (attempts > before) signals.push("blocked change request");
        if (!signals.length) await readAll();
        if (signals.length && (c.expanded === null || expanded.length >= 2))
          break;
      }
      page.off("request", onRequest);
      page.off("framenavigated", onNav);
      page.off("frameattached", onAttach);
      page.off("download", onDownload);
      page.off("dialog", onDialog);
      context.off("page", onPage);
      await Promise.all(
        frames.map((f) => within(f.evaluate(STOP), false, 1000)),
      );
      if (page.frames().length !== frameCount) signals.push("frames changed");
      await within(
        target.evaluate((el) => el.removeAttribute("data-ui-lint-target")),
        undefined,
        1000,
      );
      if (process.env.UI_LINT_DEBUG)
        console.log(
          `probe ${c.name}: ${clickError ?? ""} ${signals.join(", ")}`,
        );
      const base = {
        name: c.name,
        tag: c.tag,
        role: c.role,
        path: c.path,
        rect: c.rect,
        plugin: item.plugin,
        frameKey: item.key,
      };
      if (
        clickError &&
        /intercepts pointer events|not visible|outside of the viewport|not stable/.test(
          clickError,
        )
      ) {
        issues.push({
          ...base,
          category: "dead-control",
          rule: "not-clickable",
          detail: `a click never reached it: ${clickError}`,
        });
        dirty = true;
      } else if (clickError) {
        // Gone or detached by an earlier change; nothing to say.
        dirty = true;
      } else if (!signals.length) {
        issues.push({
          ...base,
          category: "dead-control",
          rule: "no-reaction",
          detail: `clicking it changed nothing for ${watchMs} ms: no DOM change, request, navigation, focus move, frame, download or dialog`,
        });
      } else dirty = true;
      if (
        c.expanded !== null &&
        expanded[0] === "true" &&
        expanded[1] === "false"
      ) {
        issues.push({
          ...base,
          category: "dropdown-stability",
          rule: "closed-at-once",
          detail: "it opened and closed again within 650 ms of the click",
        });
      }
      if (dirty) {
        await closeUp(page);
        // Back to how it was after Escape: no need to open the screen again.
        if ((await signature()) === rest) dirty = false;
      }
      if (
        issues.length &&
        issues[issues.length - 1].name === c.name &&
        !issues[issues.length - 1].crop &&
        c.rect.w
      ) {
        // The control stays where it was for a dead control; crop it now.
        const file = `crops/${opts.base}-p${String(done).padStart(2, "0")}.png`;
        const off =
          scope.plugin === null ? { x: 0, y: 0 } : await offset(scope.frame);
        const clip = {
          x: Math.max(0, c.rect.x + off.x - 12),
          y: Math.max(0, c.rect.y + off.y - 12),
          width: c.rect.w + 24,
          height: c.rect.h + 24,
        };
        const ok = await within(
          page
            .screenshot({ path: join(opts.outDir, file), clip, timeout: 5000 })
            .then(() => true),
          false,
        );
        if (ok) issues[issues.length - 1].crop = file;
        issues[issues.length - 1].rect = {
          x: Math.round(clip.x + 12),
          y: Math.round(clip.y + 12),
          w: c.rect.w,
          h: c.rect.h,
        };
      }
    }
  } finally {
    await context.unroute("**/*", route).catch(() => {});
  }
  // Probe clicks make their own noise; it belongs to no screen.
  opts.noise.errors.length = 0;
  opts.noise.toasts.length = 0;
  opts.noise.csp.length = 0;
  return issues;
}

interface Candidate {
  id: string;
  name: string;
  path: string;
  tag: string;
  role: string;
  expanded: string | null;
  popup: string | null;
  rect: { x: number; y: number; w: number; h: number };
}

const urlKey = (req: Request) =>
  `${req.method()} ${
    req
      .url()
      .replace(/^https?:\/\/[^/]+/, "")
      .split("?")[0]
  }`;

async function offset(frame: Frame) {
  const el = await within(frame.frameElement(), null, 2000);
  const b = el ? await within(el.boundingBox(), null, 2000) : null;
  return b ? { x: b.x, y: b.y } : { x: 0, y: 0 };
}

/** Cancels whatever the click opened: confirms, menus, popovers. */
async function closeUp(page: Page) {
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(200);
  }
  const cancel = page.getByRole("button", {
    name: /^(cancel|no|close|not now|dismiss)$/i,
  });
  if (await within(cancel.count(), 0, 1000)) {
    await within(cancel.first().click({ timeout: 1500 }), undefined, 2000);
  }
}
