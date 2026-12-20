// Checks that run on one open screen: the static detectors from detect.js
// in the page and every plugin frame, axe-core, and the runtime watcher.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Frame, Page } from "playwright";
import type { Noise } from "../audit-lib";

const here = dirname(fileURLToPath(import.meta.url));
const DETECT = readFileSync(join(here, "detect.js"), "utf8");
const AXE = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

export interface AllowRule {
  rule: string;
  plugin?: string;
  target?: string;
  reason: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Issue {
  category: string;
  rule: string;
  name: string;
  tag: string;
  role: string;
  path: string;
  rect: Rect;
  detail: string;
  other?: { name: string; tag: string; path: string; rect: Rect };
  /** Plugin id of the frame it is in; null in the page itself. */
  plugin: string | null;
  frameKey?: string;
  /** Source file the page element came from (dev build only). */
  source?: string;
  crop?: string;
}

/** A frame that hangs must not stop the walk. */
export async function within<T>(
  work: Promise<T>,
  fallback: T,
  ms = 6000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Visible plugin frames on the page (not background ones), with their plugin id. */
export async function pluginFrames(
  page: Page,
): Promise<{ frame: Frame; plugin: string; key: string; view: boolean }[]> {
  const out = [];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    // Background frames never draw; their role is in the URL hash.
    const role = /[#&]role=([a-z]+)/.exec(frame.url())?.[1];
    if (role === "background") continue;
    const element = await within(frame.frameElement(), null, 2000);
    if (!element) continue;
    const meta = await within(
      element.evaluate((node) => {
        const el = node as HTMLIFrameElement;
        if (!el.dataset.pluginFrame || el.dataset.frameRole === "background")
          return null;
        if (!el.checkVisibility({ visibilityProperty: true })) return null;
        if (
          el.style.position === "absolute" &&
          el.style.pointerEvents === "none"
        )
          return null;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return null;
        let key = "";
        try {
          const url = new URL(el.src);
          key =
            new URLSearchParams(url.hash.slice(1)).get("key") ??
            url.searchParams.get("key") ??
            "";
        } catch {
          // no key
        }
        // What shows through a clear frame: the first painted ancestor.
        // No named helpers here: tsx would wrap them in a missing __name.
        let behind = "";
        for (let p = el.parentElement; p && !behind; p = p.parentElement) {
          const c = getComputedStyle(p).backgroundColor;
          if (
            c &&
            c !== "transparent" &&
            !/,\s*0(\.0+)?\)$|\/\s*0(\.0+)?%?\s*\)$/.test(c)
          )
            behind = c;
        }
        return {
          plugin: el.dataset.pluginFrame,
          key,
          role: el.dataset.frameRole ?? "",
          behind,
        };
      }),
      null,
      2000,
    );
    if (meta?.behind) await paintBehind(frame, meta.behind);
    if (meta)
      out.push({
        frame,
        plugin: meta.plugin,
        key: meta.key,
        view: role === "view" || meta.role === "view",
      });
  }
  return out;
}

/**
 * A frame with no background of its own shows the shell through it. Paint
 * that color on the frame so contrast and fill checks don't assume white.
 */
async function paintBehind(frame: Frame, color: string): Promise<void> {
  await within(
    frame.evaluate(`(() => {
      const clear = (c) => !c || c === "transparent" || /,\\s*0(\\.0+)?\\)$|\\/\\s*0(\\.0+)?%?\\s*\\)$/.test(c);
      const root = document.documentElement;
      if (!document.body) return false;
      if (!clear(getComputedStyle(root).backgroundColor) || !clear(getComputedStyle(document.body).backgroundColor)) return false;
      root.style.backgroundColor = ${JSON.stringify(color)};
      return true;
    })()`),
    false,
    2000,
  );
}

export async function frameOffset(
  frame: Frame,
): Promise<{ x: number; y: number }> {
  let x = 0;
  let y = 0;
  const element = await within(frame.frameElement(), null, 2000);
  const b = element ? await within(element.boundingBox(), null, 2000) : null;
  if (b) {
    x = b.x;
    y = b.y;
  }
  return { x, y };
}

/** Where a page element came from, read from React's dev stack. */
const SOURCE_OF = `(path) => {
  const el = document.querySelector(path);
  if (!el) return null;
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
  let fiber = key ? el[key] : null;
  for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
    const stack = fiber._debugStack && fiber._debugStack.stack;
    if (!stack) continue;
    for (const line of String(stack).split("\\n").slice(1)) {
      const m = /(https?:\\/\\/[^\\s)]+?):\\d+:\\d+/.exec(line);
      if (!m) continue;
      const url = m[1].replace(/^https?:\\/\\/[^/]+/, "").split("?")[0];
      if (/node_modules|react-dom|react\\/|jsx-dev-runtime|chunk-/.test(url)) continue;
      return url;
    }
  }
  return null;
}`;

export async function staticChecks(
  page: Page,
  frames: Awaited<ReturnType<typeof pluginFrames>>,
): Promise<Issue[]> {
  const issues: Issue[] = [];
  const scopes: {
    frame: Frame;
    plugin: string | null;
    key?: string;
    view: boolean;
  }[] = [{ frame: page.mainFrame(), plugin: null, view: false }, ...frames];
  for (const scope of scopes) {
    const found = (await within(
      scope.frame.evaluate(
        `${DETECT}\n;globalThis.__uiLint(${JSON.stringify({ frame: scope.plugin !== null, view: scope.view })})`,
      ),
      null,
      15_000,
    )) as { issues: Omit<Issue, "plugin">[] } | null;
    if (!found) continue;
    const offset =
      scope.plugin === null ? { x: 0, y: 0 } : await frameOffset(scope.frame);
    for (const raw of found.issues) {
      const issue: Issue = {
        ...raw,
        plugin: scope.plugin,
        frameKey: scope.key,
        rect: shift(raw.rect, offset),
        other: raw.other
          ? { ...raw.other, rect: shift(raw.other.rect, offset) }
          : undefined,
      };
      // Plugin frames run built bundles; only page sources are useful.
      if (scope.plugin !== null) delete issue.source;
      issues.push(issue);
    }
  }
  return issues;
}

export const shift = (r: Rect, o: { x: number; y: number }): Rect => ({
  x: Math.round(r.x + o.x),
  y: Math.round(r.y + o.y),
  w: r.w,
  h: r.h,
});

const IMPACT = new Set(["serious", "critical"]);

export async function axeChecks(
  page: Page,
  frames: Awaited<ReturnType<typeof pluginFrames>>,
  allow: AllowRule[] = [],
): Promise<Issue[]> {
  const issues: Issue[] = [];
  const scopes = [
    {
      frame: page.mainFrame(),
      plugin: null as string | null,
      key: undefined as string | undefined,
    },
    ...frames,
  ];
  for (const scope of scopes) {
    let loaded = await within(
      scope.frame.evaluate("!!window.axe"),
      false,
      3000,
    );
    if (!loaded)
      loaded = await within(
        scope.frame.evaluate(`${AXE}\n;!!window.axe`),
        false,
        10_000,
      );
    if (!loaded) continue;
    await within(scope.frame.evaluate(`${DETECT}\n;true`), false, 5000);
    const result = (await within(
      scope.frame.evaluate(`window.axe.run(
        { include: [document], exclude: [[".xterm"], [".cm-editor"], [".monaco-editor"], ["iframe"]] },
        { resultTypes: ["violations"], iframes: false, rules: { region: { enabled: false } } }
      ).then((r) => r.violations.filter((v) => ${JSON.stringify([...IMPACT])}.includes(v.impact)).map((v) => ({
        id: v.id, impact: v.impact, help: v.help,
        nodes: v.nodes.slice(0, 10).map((n) => {
          const sel = n.target[n.target.length - 1];
          const el = typeof sel === "string" ? document.querySelector(sel) : null;
          const r = el ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
          const under = !!(el && globalThis.__uiLintUnder && globalThis.__uiLintUnder(el));
          return { under, target: String(sel), summary: (n.failureSummary || "").slice(0, 300),
            name: el && globalThis.__uiLintName ? globalThis.__uiLintName(el) : (el ? (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 80) : ""),
            tag: el ? el.tagName.toLowerCase() : "", role: el ? el.getAttribute("role") || "" : "",
            rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } };
        }),
      })))`),
      null,
      30_000,
    )) as
      | {
          id: string;
          impact: string;
          help: string;
          nodes: {
            under: boolean;
            target: string;
            summary: string;
            name: string;
            tag: string;
            role: string;
            rect: Rect;
          }[];
        }[]
      | null;
    if (!result) continue;
    const offset =
      scope.plugin === null ? { x: 0, y: 0 } : await frameOffset(scope.frame);
    for (const v of result) {
      for (const node of v.nodes) {
        // Hidden under an InlineView; axe does not see the cover.
        if (node.under) continue;
        const allowed = allow.some(
          (a) =>
            a.rule === v.id &&
            (!a.plugin || a.plugin === (scope.plugin ?? "core")) &&
            (!a.target || node.target.includes(a.target)),
        );
        if (allowed) continue;
        const source =
          scope.plugin === null
            ? ((await within(
                page.evaluate(`(${SOURCE_OF})(${JSON.stringify(node.target)})`),
                null,
                2000,
              )) as string | null)
            : null;
        issues.push({
          ...(source ? { source } : {}),
          category: "a11y",
          rule: v.id,
          name: node.name,
          tag: node.tag,
          role: node.role,
          path: node.target,
          rect: shift(node.rect, offset),
          detail: `${v.impact}: ${v.help}. ${node.summary}`,
          plugin: scope.plugin,
          frameKey: scope.key,
        });
      }
    }
  }
  return issues;
}

export function runtimeIssues(noise: Noise): Issue[] {
  const out: Issue[] = [];
  const add = (rule: string, list: string[]) => {
    for (const line of [...new Set(list)]) {
      // Chrome repeats every CSP block as a console line; csp has it.
      if (/violates the following Content Security Policy/.test(line)) continue;
      const plugin =
        /\/plugin-(?:api|ws|assets|frame)\/([a-z0-9][a-z0-9-]*)/.exec(
          line,
        )?.[1] ?? null;
      out.push({
        category: "runtime",
        rule,
        name: line.slice(0, 160),
        tag: "",
        role: "",
        path: "",
        rect: { x: 0, y: 0, w: 0, h: 0 },
        detail: line,
        plugin,
      });
    }
  };
  add("console", noise.errors.splice(0));
  add("csp", noise.csp.splice(0));
  add("error-toast", noise.toasts.splice(0));
  noise.refused.length = 0;
  noise.reads.length = 0;
  noise.ready.length = 0;
  return out;
}
