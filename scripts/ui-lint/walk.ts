/**
 * Deterministic UI lint: walks every screen of a running Termix once per
 * combo (role, layout, theme, viewport) and runs the detectors in
 * detect.js inside the page and every plugin frame, axe-core, a dead
 * control and dropdown probe, and the runtime watcher. Writes report.json
 * with every issue, a full screenshot per screen with issues and a crop per
 * issue element.
 *
 *   npx tsx scripts/ui-lint/walk.ts <outDir> --combos combos.json
 *     [--url http://localhost:5173] [--api http://localhost:30001]
 *     [--plugins id,id] [--only <screen text>] [--max-screens 200]
 *     [--axe-allow allow.json] [--known owners.json]
 *
 * combos.json: [{ "key", "role", "user", "pass", "layout", "theme",
 * "viewport": "1366x768", "checks": ["static","axe","runtime","probe"],
 * "screens": "all" | "home" }]. --plugins limits plugin screens to those
 * plugin ids; screens with no plugin frame are always checked. --known is
 * { screenId: [plugin ids] } from earlier walks; with --plugins, a screen
 * known to belong only to other plugins is not opened at all.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  chromium,
  type BrowserContext,
  type Locator,
  type Page,
} from "playwright";
import {
  arg,
  CSP_WATCH,
  login,
  openPalette,
  settle,
  SKIP,
  skipSetup,
  slug,
  TOAST_WATCH,
  watch,
  type Noise,
} from "../audit-lib";
import { probeScreen, type ProbeIssue } from "./probe";
import { quiet, trackRequests } from "./quiet";
import {
  axeChecks,
  pluginFrames,
  runtimeIssues,
  staticChecks,
  within,
  type AllowRule,
  type Issue,
  type Rect,
} from "./checks";

const outDir =
  process.argv[2] && !process.argv[2].startsWith("--")
    ? resolve(process.argv[2])
    : null;
const combosFile = arg("combos");
if (!outDir || !combosFile) {
  console.error("Usage: tsx scripts/ui-lint/walk.ts <outDir> --combos <file>");
  process.exit(1);
}
const URL_BASE = arg("url") ?? "http://localhost:5173/";
const API = arg("api") ?? "http://localhost:30001";
const PLUGINS = arg("plugins")?.split(",").filter(Boolean);
const ONLY = arg("only")?.toLowerCase();
const MAX_SCREENS = Number(arg("max-screens") ?? 400);
const KNOWN: Record<string, string[]> = arg("known")
  ? JSON.parse(readFileSync(arg("known")!, "utf8"))
  : {};
const SUB_LIMIT = 12;
const AXE_ALLOW: AllowRule[] = arg("axe-allow")
  ? JSON.parse(readFileSync(arg("axe-allow")!, "utf8"))
  : [];

interface Combo {
  key: string;
  role: string;
  user: string;
  pass: string;
  layout: string;
  theme: string;
  viewport: string;
  checks: string[];
  screens: "all" | "home";
  /** Host whose row tools (terminal, files, docker, ...) are walked. */
  host?: string;
}

interface Screen {
  id: string;
  section: string;
  name: string;
  steps: Step[];
}

type Step =
  | { kind: "home" }
  | { kind: "rail"; name: string }
  | { kind: "palette"; name: string }
  | { kind: "hosttool"; host: string; title: string }
  | { kind: "sub"; name: string; plugin: string | null };

interface ScreenRecord {
  id: string;
  section: string;
  name: string;
  owners: string[];
  shot?: string;
  issues: Issue[];
  error?: string;
}

interface ComboRecord extends Omit<Combo, "pass" | "screens"> {
  mode: Combo["screens"];
  started: string;
  minutes?: number;
  error?: string;
  screens: ScreenRecord[];
  /** Screens left out because they belong to other plugins. */
  skipped: { id: string; owners: string[]; known?: true }[];
}

const report = {
  started: new Date().toISOString(),
  finished: "",
  url: URL_BASE,
  plugins: PLUGINS ?? null,
  combos: [] as ComboRecord[],
};

function save() {
  writeFileSync(join(outDir!, "report.json"), JSON.stringify(report, null, 1));
}

async function apiLogin(user: string, pass: string): Promise<string> {
  const res = await fetch(`${API}/users/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: API },
    body: JSON.stringify({ username: user, password: pass }),
  });
  if (!res.ok) throw new Error(`login ${user}: ${res.status}`);
  return (res.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");
}

/** The combo's layout and theme as the user's own look. */
async function setLook(combo: Combo) {
  const cookie = await apiLogin(combo.user, combo.pass);
  const res = await fetch(`${API}/user-preferences`, {
    method: "PUT",
    headers: { "content-type": "application/json", origin: API, cookie },
    body: JSON.stringify({ layoutId: combo.layout, themeId: combo.theme }),
  });
  if (!res.ok) throw new Error(`set look: ${res.status}`);
  const look = await fetch(`${API}/user-preferences/look`, {
    headers: { origin: API, cookie },
  }).then((r) => r.json());
  if (look.layoutId !== combo.layout)
    throw new Error(`layout ${combo.layout} is not installed`);
}

async function cropAll(page: Page, issues: Issue[], base: string) {
  const vp = page.viewportSize() ?? { width: 1366, height: 768 };
  let n = 0;
  for (const issue of issues) {
    if (!issue.rect.w || !issue.rect.h || n >= 60) continue;
    const pad = 12;
    const r = issue.other ? union(issue.rect, issue.other.rect) : issue.rect;
    const x = Math.max(0, r.x - pad);
    const y = Math.max(0, r.y - pad);
    const w = Math.min(vp.width - x, r.w + pad * 2);
    const h = Math.min(vp.height - y, r.h + pad * 2);
    if (w < 2 || h < 2) continue;
    const file = `crops/${base}-${String(n).padStart(2, "0")}.png`;
    const ok = await within(
      page
        .screenshot({
          path: join(outDir!, file),
          clip: { x, y, width: w, height: h },
          timeout: 5000,
        })
        .then(() => true),
      false,
    );
    if (ok) issue.crop = file;
    n++;
  }
}

const union = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
};

const setupDone = new WeakSet<Page>();
const SETUP_BUTTON = (page: Page) =>
  page.getByRole("button", { name: /^(Skip setup|Not now)$/ });

async function home(page: Page) {
  await page.goto(URL_BASE);
  await page
    .locator('[data-rail-item], [data-slot="tab-stage"]')
    .first()
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  // The setup dialog shows once per user; later loads only skip it if seen.
  if (!setupDone.has(page) || (await SETUP_BUTTON(page).count())) {
    await skipSetup(page, 10_000);
    setupDone.add(page);
  }
  await quiet(page, 2500);
}

async function railNames(page: Page): Promise<string[]> {
  return page.locator("[data-rail-item]").evaluateAll((nodes) =>
    nodes
      .filter((n) => {
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map(
        (n) =>
          (n.getAttribute("aria-label") || n.getAttribute("title") || "")
            .split("\n")[0]
            .trim() || (n.textContent ?? "").trim(),
      ),
  );
}

async function paletteNames(page: Page): Promise<string[]> {
  try {
    await openPalette(page);
  } catch {
    return [];
  }
  await settle(page, 800);
  const items = await page
    .locator("[cmdk-item]")
    .evaluateAll((nodes) =>
      nodes.map((n) => (n.textContent ?? "").trim().replace(/\s+/g, " ")),
    );
  await page.keyboard.press("Escape");
  return items;
}

/** The sidebar row of a host, opening folders until it shows. */
async function hostRow(page: Page, hostId: string) {
  const search = page.getByPlaceholder(/search hosts/i).first();
  if (!(await within(search.isVisible(), false, 2000))) {
    await page
      .locator("[data-rail-item]")
      .first()
      .click({ timeout: 3000 })
      .catch(() => {});
    await settle(page, 800);
  }
  const row = page.locator(`[data-host-id="${hostId}"]`).first();
  for (let i = 0; i < 4 && !(await row.count()); i++) {
    const folders = page.locator("svg.lucide-folder:visible");
    const n = await folders.count();
    for (let f = 0; f < n && !(await row.count()); f++) {
      await folders
        .nth(f)
        .click({ timeout: 3000 })
        .catch(() => {});
      await settle(page, 400);
    }
  }
  return (await row.count()) ? row : null;
}

/** Hovers the row and opens its folded actions. */
async function showRowTools(page: Page, row: Locator) {
  await row.hover().catch(() => {});
  await settle(page, 400);
  const expand = row.locator('button[title="Expand actions"]').first();
  if (await within(expand.count(), 0, 1000)) {
    await expand.click({ timeout: 2000 }).catch(() => {});
    await settle(page, 600);
    await row.hover().catch(() => {});
  }
}

// Row buttons that act instead of opening a screen.
const NOT_A_SCREEN =
  /^(copy|expand actions|collapse actions|more options|pin|unpin)/i;

async function hostTools(page: Page, hostId: string): Promise<string[]> {
  const row = await hostRow(page, hostId);
  if (!row) return [];
  await showRowTools(page, row);
  const titles = await row
    .locator("button[title]")
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("title") ?? ""));
  return [...new Set(titles.filter((t) => t && !NOT_A_SCREEN.test(t)))];
}

async function discover(
  page: Page,
  hostNames: Set<string>,
  hostId: string | null,
): Promise<Screen[]> {
  await home(page);
  const screens: Screen[] = [
    { id: "home", section: "Home", name: "Home", steps: [{ kind: "home" }] },
  ];
  // On a fresh server the layout's rail can render well after the tab stage.
  await page
    .locator("[data-rail-item]:visible")
    .first()
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  const rail = await railNames(page);
  console.log(`rail: ${rail.length} items`);
  if (!rail.length) {
    // Evidence for a missing rail: what the page showed instead.
    mkdirSync(join(outDir!, "shots"), { recursive: true });
    await page
      .screenshot({ path: join(outDir!, "shots", "no-rail.png") })
      .catch(() => {});
    const seen = await page
      .evaluate(() => ({
        url: location.href,
        layout: document.documentElement.dataset.layout ?? null,
        text: document.body.innerText.slice(0, 300),
      }))
      .catch(() => null);
    console.log(`no rail: ${JSON.stringify(seen)}`);
  }
  for (const name of rail) {
    if (!name || SKIP.test(name)) continue;
    screens.push({
      id: `rail:${name}`,
      section: "Rail",
      name,
      steps: [{ kind: "rail", name }],
    });
  }
  for (const name of await paletteNames(page)) {
    if (!name || SKIP.test(name)) continue;
    // Opening a host connects it; one host is enough and comes from the rail.
    if ([...hostNames].some((h) => name === h || name.startsWith(`${h} `)))
      continue;
    screens.push({
      id: `palette:${name}`,
      section: "Palette",
      name,
      steps: [{ kind: "palette", name }],
    });
  }
  if (hostId) {
    await home(page);
    for (const title of await hostTools(page, hostId)) {
      if (SKIP.test(title)) continue;
      screens.push({
        id: `host-tool:${title}`,
        section: "Host tool",
        name: title,
        steps: [{ kind: "hosttool", host: hostId, title }],
      });
    }
  }
  const seen = new Set<string>();
  return screens.filter((s) => {
    if (seen.has(s.id)) return false;
    seen.add(s.id);
    return !ONLY || s.id.toLowerCase().includes(ONLY);
  });
}

async function openScreen(page: Page, screen: Screen): Promise<boolean> {
  await home(page);
  for (const step of screen.steps) {
    if (step.kind === "home") continue;
    if (step.kind === "rail") {
      const items = page.locator("[data-rail-item]");
      const names = await railNames(page);
      const index = names.indexOf(step.name);
      if (index < 0) return false;
      const visible = page.locator("[data-rail-item]:visible");
      await (visible.nth(index) ?? items.nth(index)).click({ timeout: 4000 });
      await quiet(page, 3000);
    } else if (step.kind === "hosttool") {
      const row = await hostRow(page, step.host);
      if (!row) return false;
      await showRowTools(page, row);
      const button = row
        .locator(`button[title="${step.title.replace(/"/g, '\\"')}"]`)
        .first();
      if (!(await button.count())) return false;
      await button.click({ timeout: 4000 });
      await quiet(page, 5000);
    } else if (step.kind === "palette") {
      await openPalette(page);
      const item = page
        .locator("[cmdk-item]")
        .filter({ hasText: step.name })
        .first();
      if (!(await item.count())) {
        await page.keyboard.press("Escape");
        return false;
      }
      await item.click({ timeout: 4000 });
      await quiet(page, 4000);
    } else {
      const scope =
        step.plugin === null
          ? page.locator('[data-slot="tab-stage"] > :not([hidden])').first()
          : null;
      let clicked = false;
      if (scope) {
        const target = scope
          .locator(SUB_SELECTOR)
          .filter({ hasText: step.name })
          .first();
        if (await target.count()) {
          await target.click({ timeout: 3000 });
          clicked = true;
        }
      } else {
        for (const f of await pluginFrames(page)) {
          if (f.plugin !== step.plugin) continue;
          const target = f.frame
            .locator(SUB_SELECTOR)
            .filter({ hasText: step.name })
            .first();
          if (await within(target.count(), 0, 2000)) {
            await target.click({ timeout: 3000 });
            clicked = true;
            break;
          }
        }
      }
      if (!clicked) return false;
      await quiet(page, 2500);
    }
  }
  return true;
}

const SUB_SELECTOR =
  "nav[class*='w-44'] button:not([aria-label]), [role=tab], button[class*='border-b-2']";

async function subScreens(page: Page, parent: Screen): Promise<Screen[]> {
  const out: Screen[] = [];
  const add = (name: string, plugin: string | null) => {
    if (!name || name.length > 50 || SKIP.test(name)) return;
    if (out.some((s) => s.name === name)) return;
    if (out.length >= SUB_LIMIT) return;
    out.push({
      id: `${parent.id} > ${name}`,
      section: parent.section,
      name: `${parent.name} > ${name}`,
      steps: [...parent.steps, { kind: "sub", name, plugin }],
    });
  };
  const read = (nodes: Element[]) =>
    nodes
      .filter(
        (n) =>
          (n as HTMLElement).checkVisibility() &&
          n.getAttribute("aria-selected") !== "true" &&
          n.getAttribute("data-state") !== "active",
      )
      .map((n) => (n.textContent ?? "").trim().replace(/\s+/g, " "));
  const stage = page
    .locator('[data-slot="tab-stage"] > :not([hidden])')
    .first();
  for (const name of await within(
    stage.locator(SUB_SELECTOR).evaluateAll(read),
    [] as string[],
  )) {
    add(name, null);
  }
  for (const f of await pluginFrames(page)) {
    if (!f.view) continue;
    for (const name of await within(
      f.frame.locator(SUB_SELECTOR).evaluateAll(read),
      [] as string[],
    )) {
      add(name, f.plugin);
    }
  }
  return out;
}

async function runCombo(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  combo: Combo,
  hostIds: Map<string, string>,
) {
  const hostNames = new Set(hostIds.keys());
  const { pass: _pass, screens: mode, ...rest } = combo;
  void _pass;
  const record: ComboRecord = {
    ...rest,
    mode,
    started: new Date().toISOString(),
    screens: [],
    skipped: [],
  };
  report.combos.push(record);
  const t0 = Date.now();
  let context: BrowserContext | null = null;
  try {
    await setLook(combo);
    const [width, height] = combo.viewport.split("x").map(Number);
    const phone = width < 768;
    context = await browser.newContext({
      viewport: { width, height },
      ...(phone ? { isMobile: true, hasTouch: true } : {}),
    });
    await context.addInitScript(CSP_WATCH);
    await context.addInitScript(TOAST_WATCH);
    const page = await context.newPage();
    trackRequests(page);
    page.setDefaultTimeout(8000);
    page.on("dialog", (d) => void d.dismiss().catch(() => {}));
    const noise = watch(page, { source: true });
    await login(page, URL_BASE, combo.user, combo.pass);
    // Login noise belongs to no screen.
    runtimeIssues(noise);
    let screens =
      combo.screens === "home"
        ? [
            {
              id: "home",
              section: "Home",
              name: "Home",
              steps: [{ kind: "home" } as Step],
            },
          ]
        : await discover(
            page,
            hostNames,
            hostIds.get(combo.host ?? "") ?? null,
          );
    console.log(`${combo.key}: ${screens.length} screens`);
    const queue = [...screens];
    let count = 0;
    while (queue.length && count < MAX_SCREENS) {
      const screen = queue.shift()!;
      const known = KNOWN[screen.id];
      if (PLUGINS && known?.length && !known.some((o) => PLUGINS.includes(o))) {
        record.skipped.push({ id: screen.id, owners: known, known: true });
        continue;
      }
      count++;
      const rec = await checkScreen(page, noise, combo, screen);
      if (Array.isArray(rec)) {
        record.skipped.push({ id: screen.id, owners: rec });
        save();
        continue;
      }
      if (rec) {
        record.screens.push(rec);
        save();
        if (
          combo.screens === "all" &&
          screen.steps.every((s) => s.kind !== "sub") &&
          !rec.error
        ) {
          // The probe leaves the screen in another state; start clean.
          if (combo.checks.includes("probe"))
            await openScreen(page, screen).catch(() => false);
          const subs = await subScreens(page, screen);
          queue.unshift(...subs);
        }
      }
    }
    screens = [];
  } catch (error) {
    record.error = String(error).slice(0, 400);
    console.log(`${combo.key} failed: ${record.error}`);
  } finally {
    record.minutes = Math.round(((Date.now() - t0) / 60_000) * 10) / 10;
    save();
    await context?.close().catch(() => {});
  }
}

async function checkScreen(
  page: Page,
  noise: Noise,
  combo: Combo,
  screen: Screen,
): Promise<ScreenRecord | string[] | null> {
  const started = Date.now();
  let opened = false;
  try {
    opened = await openScreen(page, screen);
  } catch (error) {
    return {
      id: screen.id,
      section: screen.section,
      name: screen.name,
      owners: [],
      issues: [],
      error: `could not open: ${String(error).slice(0, 200)}`,
    };
  }
  if (!opened)
    return {
      id: screen.id,
      section: screen.section,
      name: screen.name,
      owners: [],
      issues: [],
      error: "could not open",
    };
  // Hover menus (an expanded rail) are not the screen; park the mouse.
  const vp = page.viewportSize();
  if (vp) await page.mouse.move(vp.width - 2, vp.height - 2).catch(() => {});
  await quiet(page, 1500);
  const frames = await pluginFrames(page);
  const owners = [
    ...new Set(frames.filter((f) => f.view).map((f) => f.plugin)),
  ];
  // Change runs check only screens of the changed plugins, plus core ones.
  if (PLUGINS && owners.length && !owners.some((o) => PLUGINS.includes(o))) {
    runtimeIssues(noise);
    return owners;
  }
  const issues: Issue[] = [];
  if (combo.checks.includes("static"))
    issues.push(...(await staticChecks(page, frames)));
  if (combo.checks.includes("axe"))
    issues.push(...(await axeChecks(page, frames, AXE_ALLOW)));
  const rt = runtimeIssues(noise);
  if (combo.checks.includes("runtime")) issues.push(...rt);
  const base = `${combo.key}-${slug(screen.id)}`.slice(0, 120);
  let shot: string | undefined;
  if (issues.length) {
    shot = `shots/${base}.png`;
    await within(
      page.screenshot({ path: join(outDir!, shot), timeout: 10_000 }),
      undefined,
    );
    await cropAll(page, issues, base);
  }
  if (combo.checks.includes("probe")) {
    const found: ProbeIssue[] = await probeScreen(page, {
      reopen: () => openScreen(page, screen),
      frames: () => pluginFrames(page),
      noise,
      outDir: outDir!,
      base,
      contentOnly: screen.id !== "home",
    });
    for (const p of found) issues.push(p as Issue);
    if (found.length && !shot) {
      shot = `shots/${base}.png`;
      await openScreen(page, screen).catch(() => false);
      await within(
        page.screenshot({ path: join(outDir!, shot), timeout: 10_000 }),
        undefined,
      );
    }
  }
  console.log(
    `${combo.key} | ${screen.id} | ${issues.length} | ${((Date.now() - started) / 1000).toFixed(0)}s`,
  );
  return {
    id: screen.id,
    section: screen.section,
    name: screen.name,
    owners,
    shot,
    issues,
  };
}

/** Host name to id, as this user sees them. */
async function hosts(user: string, pass: string): Promise<Map<string, string>> {
  try {
    const cookie = await apiLogin(user, pass);
    const res = await fetch(`${API}/host/db/host`, {
      headers: { origin: API, cookie },
    });
    const list = (await res.json()) as { id?: number; name?: string }[];
    return new Map(
      list.filter((h) => h.name).map((h) => [h.name!, String(h.id)]),
    );
  } catch {
    return new Map();
  }
}

async function main() {
  mkdirSync(join(outDir!, "shots"), { recursive: true });
  mkdirSync(join(outDir!, "crops"), { recursive: true });
  const combos = JSON.parse(readFileSync(combosFile!, "utf8")) as Combo[];
  const browser = await chromium.launch();
  try {
    for (const combo of combos) {
      const names = await hosts(combo.user, combo.pass);
      await runCombo(browser, combo, names);
    }
  } finally {
    report.finished = new Date().toISOString();
    save();
    await browser.close();
  }
}

void main();
