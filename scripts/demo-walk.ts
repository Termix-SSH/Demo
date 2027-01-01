/**
 * Opens every screen of the built demo and fails on a request the fake backend
 * does not answer, a console error, a page error or an error toast. Run
 * `npm run build` first.
 *
 *   npm run test:walk -- [--out <dir>] [--only <text>]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Locator } from "playwright";
import {
  arg,
  CSP_WATCH,
  login,
  openPalette,
  paletteItems,
  paletteOption,
  settle,
  slug,
  TOAST_WATCH,
  watch,
} from "./audit-lib";
import { serveDist } from "./demo-serve";

const outDir = arg("out") ? resolve(arg("out")!) : null;
const only = arg("only")?.toLowerCase().split(",");

/** Leaves the demo, reloads it or breaks the walk's own session. */
const PALETTE_SKIP =
  /^(github|discord|report|docs)$|reset-demo|reconnectDisconnected|split\./;
/** Buttons that end something, sign out, or open a native file picker. */
const NOT_CLICKED =
  /unlock drag|^move |delete|remove|forget|revoke|reset|sign out|log ?out|end |stop|shut ?down|reboot|restart|power|kill|wipe|disable|turn off|disconnect|close|restore|clear|upload|import|choose|browse|load from|reconnect|^back$|cancel/i;

const problems: string[] = [];
const notes: string[] = [];
let where = "start";

const server = await serveDist();
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
await page.addInitScript(CSP_WATCH);
await page.addInitScript(TOAST_WATCH);
const noise = watch(page);
page.on("console", (msg) => {
  const text = msg.text();
  if (text.startsWith("[demo] unhandled")) problems.push(`${where}: ${text}`);
});
// Links to the docs and the like leave the demo; keep the walk on the page.
context.on("page", (popup) => void popup.close());

// The demo's own "you can't do that here" answers, and the server's answer to
// saving an empty form.
const DEMO_REFUSES =
  /cannot be (added|installed) in the demo|are required|download the backup/;

function drain() {
  for (const list of [noise.errors, noise.csp, noise.toasts]) {
    for (const line of new Set(list)) {
      if (!DEMO_REFUSES.test(line)) problems.push(`${where}: ${line}`);
    }
    list.length = 0;
  }
}

const stage = () =>
  page.locator('[data-slot="tab-stage"] > :not([hidden])').first();

async function look(name: string) {
  where = name;
  await settle(page, 900);
  if (outDir) {
    await page.screenshot({ path: join(outDir, `${slug(name)}.png`) });
  }
  // Text a person would read as broken, kept for a look by eye.
  const text = await page.locator("body").innerText();
  for (const line of text.split("\n")) {
    if (
      /could not|couldn't|failed to|something went wrong|not available in|\bundefined\b|\bNaN\b|\[object|Invalid Date/i.test(
        line,
      ) ||
      (/^[a-z]+(\.[a-zA-Z_]+){2,}$/.test(line.trim()) &&
        !/\.(arpa|com|io|lan|local|net|org|site)$/.test(line.trim()))
    ) {
      notes.push(`${name}: text "${line.trim().slice(0, 140)}"`);
    }
  }
  for (const empty of await page
    .locator('[data-slot="empty-state"]:visible')
    .all()) {
    const label = (await empty.innerText().catch(() => "")).replace(
      /\s+/g,
      " ",
    );
    notes.push(`${name}: empty "${label.slice(0, 140)}"`);
  }
  drain();
}

async function closeOverlays() {
  for (let i = 0; i < 3; i++) {
    const open = page.locator(
      '[role="dialog"]:visible, [role="alertdialog"]:visible, [role="menu"]:visible, [role="listbox"]:visible',
    );
    if (!(await open.count())) return;
    await page.keyboard.press("Escape");
    await settle(page, 300);
  }
}

async function nameOf(button: Locator): Promise<string> {
  return (
    (await button.getAttribute("aria-label")) ||
    (await button.getAttribute("title")) ||
    (await button.textContent()) ||
    ""
  )
    .trim()
    .replace(/\s+/g, " ");
}

const clicked = new Set<string>();

/** Clicks the harmless controls of what is on screen, dialogs included. */
async function press(name: string, root: () => Locator, key: string) {
  const selector =
    'button:visible, [role="tab"]:visible, summary:visible, [data-slot="list-row"][role="button"]:visible';
  const count = Math.min(await root().locator(selector).count(), 60);
  for (let i = 0; i < count; i++) {
    const button = root().locator(selector).nth(i);
    let label = "";
    try {
      if (!(await button.isVisible()) || !(await button.isEnabled())) continue;
      label = await nameOf(button);
      if (!label || NOT_CLICKED.test(label)) continue;
      // The same row menu on twenty rows needs one click.
      const once = `${key}|${label.replace(/\d+/g, "#")}`;
      if (clicked.has(once)) continue;
      clicked.add(once);
      await button.click({ timeout: 1500 });
    } catch {
      continue;
    }
    await look(`${name} > ${label.slice(0, 40)}`);
    const dialog = page.locator('[role="dialog"]:visible').last();
    if (await dialog.count()) {
      for (const tab of await dialog.locator('[role="tab"]:visible').all()) {
        await tab.click({ timeout: 1500 }).catch(() => {});
        await look(`${name} > ${label.slice(0, 30)} > tab`);
      }
    }
    await closeOverlays();
  }
}

/** Every tab of a screen, and the harmless buttons on each. */
async function explore(name: string, root: () => Locator = stage) {
  await look(name);
  const tabs = await root().locator('[role="tab"]:visible').all();
  const labels = await Promise.all(tabs.map(nameOf));
  await press(name, root, name);
  for (const label of labels) {
    const tab = root().getByRole("tab", { name: label, exact: true }).first();
    if (!(await tab.count())) continue;
    await tab.click({ timeout: 1500 }).catch(() => {});
    await look(`${name} / ${label}`);
    await press(`${name} / ${label}`, root, name);
  }
}

async function fromPalette(id: string) {
  await closeOverlays();
  await openPalette(page);
  await paletteOption(page, id).click();
  await settle(page, 1200);
}

async function home() {
  await page.goto(server.url);
  await page
    .locator('[data-slot="tab-stage"]')
    .first()
    .waitFor({ timeout: 30_000 });
  await settle(page, 2500);
}

const wanted = (name: string) =>
  !only || only.some((part) => name.toLowerCase().includes(part));

async function step(name: string, run: () => Promise<void>) {
  if (!wanted(name)) return;
  where = name;
  try {
    await run();
  } catch (error) {
    problems.push(`${name}: walk stopped: ${String(error).slice(0, 200)}`);
  }
  drain();
  console.log(name, problems.length);
  await home();
}

async function openFolders() {
  for (const folder of ["Production", "Homelab", "Edge", "EU", "US"]) {
    const row = page.getByRole("treeitem", { name: new RegExp(`^${folder}`) });
    if ((await row.count()) === 0) continue;
    if ((await row.first().getAttribute("aria-expanded")) === "false") {
      await row.first().click();
      await settle(page, 300);
    }
  }
}

if (outDir) mkdirSync(outDir, { recursive: true });
await login(page, server.url, "demo", "demo");
await look("Dashboard");

await step("Dashboard", () => explore("Dashboard"));

for (const pageName of ["Hosts", "Credentials"]) {
  await step(pageName, async () => {
    await page.getByRole("button", { name: pageName, exact: true }).click();
    await settle(page, 1500);
    await explore(pageName);
  });
}

// The pages menu holds the screens the sidebar does not show.
const openPages = async () => {
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  await settle(page, 600);
};
const entries = () =>
  page
    .getByRole("dialog", { name: "Pages", exact: true })
    .locator("button:visible:not([aria-pressed])");
await openPages();
const pageNames = (await entries().allInnerTexts())
  .map((text) => text.trim())
  .filter(Boolean);
await closeOverlays();
for (const name of pageNames) {
  if (["Dashboard", "Hosts", "Credentials"].includes(name)) continue;
  await step(`Page ${name}`, async () => {
    await openPages();
    await entries().filter({ hasText: name }).first().click();
    await settle(page, 2000);
    const dialog = page.locator('[role="dialog"]:visible').last();
    if (await dialog.count()) await explore(`Page ${name}`, () => dialog);
    else await explore(`Page ${name}`);
  });
}

const items = await paletteItems(page);
for (const { id, label } of items) {
  if (PALETTE_SKIP.test(id) || /^\d+$/.test(id) || id.startsWith("host-")) {
    continue;
  }
  if (id === "settings" || id === "admin") continue;
  await step(`Palette ${label}`, async () => {
    await fromPalette(id);
    await explore(`Palette ${label}`);
  });
}

await step("Settings", async () => {
  await fromPalette("settings");
  const places = () =>
    page.getByRole("group", { name: "Places" }).getByRole("button");
  await places().first().waitFor({ timeout: 15_000 });
  const names = await places().allInnerTexts();
  for (const place of names) {
    if (!wanted(`Settings ${place}`)) continue;
    // A button in the last place may have opened an editor over Settings.
    for (const name of ["Back", "Cancel"]) {
      const close = page.getByRole("button", { name, exact: true }).first();
      if (await close.isVisible()) {
        await close.click();
        await settle(page, 600);
      }
    }
    if (!(await places().first().isVisible())) await fromPalette("settings");
    await places().filter({ hasText: place }).first().click();
    await explore(`Settings ${place}`, () =>
      page.locator("[data-settings-detail]:visible").first(),
    );
    console.log("  settings", place, problems.length);
  }
});

await step("Sidebar", async () => {
  await openFolders();
  await explore("Sidebar", () => page.locator("aside, nav").first());
});

const hostNames: string[] = [];
await openFolders();
for (const row of await page.locator("[data-host-id]").all()) {
  hostNames.push(await row.getAttribute("data-host-id").then((v) => v ?? ""));
}
console.log("hosts in the sidebar:", hostNames.join(" "));

// One of each kind: full SSH, database, Proxmox, NAS, RDP, VNC, Telnet, off.
const HOSTS = ["1", "3", "7", "8", "10", "11", "12", "15"];
const SUBMENUS = ["More tools", "More"];
const menuItem = (name: string) =>
  page
    .locator('[role="menu"]:visible')
    .getByRole("menuitem", { name, exact: true })
    .last();
for (const id of HOSTS) {
  const row = () =>
    page.locator(`[role="treeitem"][data-host-id="${id}"]`).first();
  await openFolders();
  if (!(await row().count())) continue;
  await row().click({ button: "right" });
  await settle(page, 600);
  const texts = async (from: Locator) =>
    (await from.allInnerTexts()).map((text) => text.split("\n")[0].trim());
  const entries = await texts(
    page.locator('[role="menu"] [role="menuitem"]:visible'),
  );
  const subs: [string, string][] = [];
  for (const parent of SUBMENUS.filter((name) => entries.includes(name))) {
    // A second submenu opens late while the first one is still there.
    await closeOverlays();
    await row().click({ button: "right" });
    await settle(page, 500);
    await menuItem(parent).hover();
    await settle(page, 500);
    const last = page.locator('[role="menu"]:visible').last();
    for (const name of await texts(last.locator('[role="menuitem"]'))) {
      subs.push([parent, name]);
    }
  }
  await closeOverlays();
  for (const [parent, name] of subs) {
    if (/^copy/i.test(name)) continue;
    await step(`Host ${id} ${parent} > ${name}`, async () => {
      await openFolders();
      await row().click({ button: "right" });
      await menuItem(parent).hover();
      await settle(page, 500);
      await menuItem(name).click();
      await settle(page, 2500);
      const dialog = page
        .locator('[role="dialog"]:visible, [role="alertdialog"]:visible')
        .last();
      if (await dialog.count())
        await explore(`Host ${id} ${name}`, () => dialog);
      else await explore(`Host ${id} ${name}`);
    });
  }
  for (const entry of entries) {
    if (SUBMENUS.includes(entry)) continue;
    if (NOT_CLICKED.test(entry) || /^(copy|move|duplicate)/i.test(entry)) {
      continue;
    }
    await step(`Host ${id} ${entry}`, async () => {
      await openFolders();
      await row().click({ button: "right" });
      await page
        .locator('[role="menu"] [role="menuitem"]:visible')
        .filter({ hasText: entry })
        .first()
        .click();
      await settle(page, 2500);
      const dialog = page.locator('[role="dialog"]:visible').last();
      if (await dialog.count())
        await explore(`Host ${id} ${entry}`, () => dialog);
      else await explore(`Host ${id} ${entry}`);
    });
  }
}

if (outDir) {
  const report = [
    "# Problems",
    ...new Set(problems),
    "",
    "# To look at",
    ...new Set(notes),
    "",
  ];
  writeFileSync(join(outDir, "report.md"), report.join("\n"));
}
await browser.close();
server.close();

const unique = [...new Set(problems)];
if (unique.length) {
  console.error(`\n${unique.length} problems:\n${unique.join("\n")}`);
  process.exit(1);
}
console.log("Every screen opened without a problem.");
