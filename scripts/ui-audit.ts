/**
 * Opens plugin screens on a running Termix and checks them for layout drift:
 * toolbar controls of different heights, content flush against the panel
 * edge, raw spinners, small back buttons, doubled bottom lines and more than
 * one dot on a host row. Saves a screenshot per screen and a report.
 *
 *   npx tsx scripts/ui-audit.ts <outDir> [--url http://localhost:5173]
 *     [--user test --pass test123] [--only <text>] [--list]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright";
import {
  login,
  openPalette,
  paletteItems,
  paletteOption,
  settle,
} from "./audit-lib";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

const outDir =
  process.argv[2] && !process.argv[2].startsWith("--")
    ? resolve(process.argv[2])
    : null;
if (!outDir) {
  console.error("Usage: tsx scripts/ui-audit.ts <outDir> [--url <url>]");
  process.exit(1);
}
const URL_BASE = arg("url") ?? "http://localhost:5173/";
const USER = arg("user") ?? "test";
const PASS = arg("pass") ?? "test123";
const ONLY = arg("only")?.toLowerCase();
const LIST = process.argv.includes("--list");

const CHECK = readFileSync(
  join(import.meta.dirname, "ui-audit-check.js"),
  "utf8",
);

/** Layout checks run inside the page. Returns one line per problem. */
async function check(page: Page): Promise<string[]> {
  return page.evaluate(CHECK) as Promise<string[]>;
}

async function main() {
  mkdirSync(outDir!, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await login(page, URL_BASE, USER, PASS);
  const items = await paletteItems(page);
  if (LIST) {
    console.log(items.map(({ label }) => label).join("\n"));
    await browser.close();
    return;
  }
  const report: string[] = [];
  const skip =
    /^(Reconnect|Split|GitHub|Discord|Report a bug|Documentation|Add New Host|Add Credential)|\d+\/\d+\/\d+|@/;
  const targets = items
    .map(({ id, label: item }, index) => ({ id, item, index }))
    .filter(
      ({ item }) =>
        !skip.test(item) && (!ONLY || item.toLowerCase().includes(ONLY)),
    );
  for (const { id, item, index } of targets) {
    try {
      await openPalette(page);
      await paletteOption(page, id).click();
      await settle(page, 4000);
      const file = `${String(index).padStart(2, "0")}-${item.replace(/[^a-z0-9]+/gi, "-").slice(0, 50)}`;
      await page.screenshot({ path: join(outDir!, `${file}.png`) });
      const problems = await check(page);
      report.push(`## ${item}`, ...problems.map((p) => `- ${p}`), "");
      console.log(item, problems.length);
    } catch (error) {
      report.push(
        `## ${item}`,
        `- could not open: ${String(error).slice(0, 120)}`,
        "",
      );
    }
  }
  writeFileSync(join(outDir!, "report.md"), report.join("\n"));
  await browser.close();
}

void main();
