#!/usr/bin/env node
/**
 * Makes sure .core points at a Termix checkout with its packages installed.
 * The demo builds straight from that checkout, nothing is copied.
 *
 *   CORE_DIR=/path/to/Termix  use this checkout
 *   ../Termix                 used when it sits next to this repo
 *   otherwise                 the ref in core-ref is fetched into .core
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const link = path.join(root, ".core");
const REMOTE = "https://github.com/Termix-SSH/Termix.git";

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: "inherit" });

function isCore(dir) {
  return fs.existsSync(path.join(dir, "src/ui/boot/SignedInApp.tsx"));
}

function linkTo(dir) {
  const current = fs.existsSync(link) ? fs.realpathSync(link) : null;
  if (current === fs.realpathSync(dir)) return;
  fs.rmSync(link, { recursive: true, force: true });
  fs.symlinkSync(dir, link, "dir");
}

function fetchRef() {
  const ref = fs.readFileSync(path.join(root, "core-ref"), "utf8").trim();
  fs.rmSync(link, { recursive: true, force: true });
  fs.mkdirSync(link);
  run("git", ["init", "-q"], link);
  run("git", ["fetch", "-q", "--depth", "1", REMOTE, ref], link);
  run("git", ["checkout", "-q", "FETCH_HEAD"], link);
}

export function prepareCore() {
  const given = process.env.CORE_DIR && path.resolve(process.env.CORE_DIR);
  const sibling = path.resolve(root, "../Termix");
  const local = [given, sibling].find((dir) => dir && isCore(dir));
  if (local) linkTo(local);
  else if (!(
    fs.existsSync(link) &&
    isCore(link) &&
    !fs.lstatSync(link).isSymbolicLink()
  ))
    fetchRef();
  const real = fs.realpathSync(link);
  if (!fs.existsSync(path.join(real, "node_modules/react"))) {
    run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], real);
  }
  // Core imports the SDK from its built dist (types too), which a fresh checkout lacks.
  if (
    !fs.existsSync(path.join(real, "packages/plugin-sdk/dist/desktop.d.ts"))
  ) {
    run("npm", ["run", "build", "--workspace", "@termix-ssh/plugin-sdk"], real);
  }
  return real;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(prepareCore());
}
