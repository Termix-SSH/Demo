// Each detector on a small fixture page: it finds the broken element and
// leaves the good ones alone. Run with npm run test:ui-lint.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { CSP_WATCH, TOAST_WATCH, watch } from "../../audit-lib";
import {
  axeChecks,
  pluginFrames,
  runtimeIssues,
  staticChecks,
  within,
  type Issue,
} from "../checks";
import { probeScreen } from "../probe";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
let browser: Browser;
let main: Server;
let frames: Server;
let base = "";
let frameOrigin = "";

function serve(csp?: string): Promise<Server> {
  const server = createServer((req, res) => {
    const name =
      (req.url ?? "/").split(/[?#]/)[0].split("/").pop() || "index.html";
    if (name === "ping") {
      res.end("ok");
      return;
    }
    try {
      let body = readFileSync(join(dir, name), "utf8");
      body = body.replace("FRAME_ORIGIN", frameOrigin);
      const type =
        { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" }[
          extname(name)
        ] ?? "text/plain";
      res.writeHead(200, {
        "content-type": type,
        ...(csp ? { "content-security-policy": csp } : {}),
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

const port = (s: Server) => (s.address() as AddressInfo).port;

before(async () => {
  main = await serve();
  frames = await serve(
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'",
  );
  base = `http://127.0.0.1:${port(main)}`;
  // Another origin, like a sandboxed plugin frame.
  frameOrigin = `http://localhost:${port(frames)}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  main?.close();
  frames?.close();
});

async function open(file: string, width = 800, height = 600): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height } });
  await context.addInitScript(CSP_WATCH);
  await context.addInitScript(TOAST_WATCH);
  const page = await context.newPage();
  await page.goto(`${base}/${file}`);
  await page.waitForTimeout(300);
  return page;
}

async function lint(file: string, category: string, width?: number) {
  const page = await open(file, width);
  const issues = (await staticChecks(page, [])).filter(
    (i) => i.category === category,
  );
  await page.context().close();
  return issues;
}

const names = (issues: Issue[]) => issues.map((i) => i.name).sort();

test("a completed check clears its deadline", async (context) => {
  const clear = context.mock.method(globalThis, "clearTimeout");
  assert.equal(await within(Promise.resolve("ready"), "timeout"), "ready");
  assert.equal(clear.mock.callCount(), 1);
});

describe("ui-lint detectors", () => {
  test("touching-or-overlapping", async () => {
    const issues = await lint("touching.html", "touching-or-overlapping");
    const pairs = issues.map((i) => `${i.name}|${i.other?.name}|${i.rule}`);
    assert.deepEqual(pairs.sort(), [
      "Pull|Push|overlap",
      "Start|Stop|touching",
    ]);
  });

  test("clipped", async () => {
    const issues = await lint("clipped.html", "clipped", 600);
    const got = issues.map((i) => `${i.rule}:${i.name}`).sort();
    assert.deepEqual(got, [
      "cut-by-parent:Half hidden",
      "off-screen:Off edge",
      "text-cut:A very long label that never fits",
    ]);
  });

  test("covered-target", async () => {
    const issues = await lint("covered.html", "covered-target");
    assert.deepEqual(names(issues), ["Verify"]);
    assert.equal(issues[0].other?.name, "Drop files here");
  });

  test("tiny-target", async () => {
    const issues = await lint("tiny.html", "tiny-target");
    assert.deepEqual(names(issues), ["Delete", "Edit"]);
  });

  test("empty-or-broken", async () => {
    const issues = await lint("empty.html", "empty-or-broken");
    const got = issues.map((i) => `${i.rule}:${i.name}`).sort();
    assert.deepEqual(got, [
      "broken-image:logo",
      "collapsed:canvas",
      "untranslated:hostTools.openTerminal",
      "untranslated:plugin.section.title",
      "untranslated:{{count}} hosts",
    ]);
  });

  test("layout-rules", async () => {
    const issues = await lint("layout.html", "layout-rules");
    const got = issues.map((i) => i.rule).sort();
    assert.deepEqual(got, [
      "native-select",
      "raw-spinner",
      "rounded-container",
      "shadow",
      "unpinned-save",
    ]);
    const save = issues.find((i) => i.rule === "unpinned-save");
    assert.equal(save?.name, "Save");
  });

  test("static checks run inside a cross origin frame under a strict CSP", async () => {
    const page = await open("frame-host.html", 900, 700);
    await page.waitForTimeout(500);
    const found = await pluginFrames(page);
    assert.equal(found.length, 1);
    assert.equal(found[0].plugin, "demo");
    const issues = await staticChecks(page, found);
    const touching = issues.find(
      (i) => i.category === "touching-or-overlapping",
    );
    assert.equal(touching?.plugin, "demo");
    assert.equal(touching?.name, "Pull");
    // Moved into page coordinates by the frame's offset (50, 100).
    assert.ok(
      touching!.rect.x >= 60 && touching!.rect.y >= 110,
      JSON.stringify(touching!.rect),
    );
    const rules = issues
      .filter((i) => i.category === "layout-rules")
      .map((i) => i.rule)
      .sort();
    assert.deepEqual(rules, ["card-fill", "modal-dialog"]);
    // A faint tint is not a card fill; the solid panel is.
    assert.equal(
      issues.find((i) => i.rule === "card-fill")?.name.trim(),
      "Card fill",
    );
    // A clear frame shows the dark page through it, so gray text passes.
    const contrast = (await axeChecks(page, found)).filter(
      (i) => i.rule === "color-contrast",
    );
    assert.deepEqual(
      contrast.map((i) => i.name),
      [],
    );
    await page.context().close();
  });

  test("runtime: console errors, page errors, error toasts and CSP in frames", async () => {
    const context = await browser.newContext();
    await context.addInitScript(CSP_WATCH);
    await context.addInitScript(TOAST_WATCH);
    const page = await context.newPage();
    const noise = watch(page, { source: true });
    await page.goto(`${base}/runtime.html`);
    await page.waitForTimeout(400);
    let issues = runtimeIssues(noise);
    const rules = issues.map((i) => i.rule).sort();
    assert.ok(rules.includes("error-toast"));
    assert.ok(
      issues.some((i) => i.rule === "console" && i.name.includes("dashboard")),
    );
    assert.ok(issues.some((i) => i.name.includes("PAGE ERROR")));
    await page.goto(`${base}/frame-host.html`);
    await page.waitForTimeout(800);
    issues = runtimeIssues(noise);
    const csp = issues.find((i) => i.rule === "csp");
    assert.ok(csp, "csp violation in the frame");
    assert.equal(csp.plugin, "demo");
    const toast = issues.find(
      (i) => i.rule === "error-toast" && i.name.includes("reach the host"),
    );
    assert.equal(toast?.plugin, "demo");
    const logged = issues.find((i) => i.name.includes("frame failed"));
    assert.equal(logged?.plugin, "demo");
    await context.close();
  });

  test("a11y: serious and critical axe rules, with an allow list", async () => {
    const page = await open("a11y.html");
    let issues = await axeChecks(page, []);
    const rules = [...new Set(issues.map((i) => i.rule))].sort();
    assert.deepEqual(rules, ["button-name", "image-alt"]);
    // The nameless button under an InlineView is not reported.
    assert.deepEqual(
      issues.filter((i) => i.rule === "button-name").map((i) => i.path),
      ["#noname"],
    );
    issues = await axeChecks(page, [], [{ rule: "image-alt", reason: "test" }]);
    assert.deepEqual([...new Set(issues.map((i) => i.rule))], ["button-name"]);
    await page.context().close();
  });

  test("dead-control and dropdown-stability", async () => {
    const page = await open("dead.html");
    const noise = watch(page);
    const issues = await probeScreen(page, {
      reopen: async () => {
        await page.goto(`${base}/dead.html`);
        await page.waitForTimeout(200);
        return true;
      },
      frames: async () => [],
      noise,
      outDir: "/tmp",
      base: "ui-lint-test",
    });
    const dead = issues
      .filter((i) => i.category === "dead-control")
      .map((i) => i.name)
      .sort();
    assert.deepEqual(dead, ["Download", "Ticker owner"]);
    const unstable = issues
      .filter((i) => i.category === "dropdown-stability")
      .map((i) => i.name);
    assert.deepEqual(unstable, ["Flaky menu"]);
    await page.context().close();
  });
});
