#!/usr/bin/env node
// D-57: `kadam-browse` — the MCP server (stdio), or one quick run from a shell.
//
//   kadam-browse                         serve MCP over stdio (what agents run)
//   kadam-browse --headless              the same, with no window (tests, CI)
//   kadam-browse --profile <dir>         another profile folder
//   kadam-browse --attach [<dir>]        the user's own running Chrome (D-59; opt-in)
//   kadam-browse try <url> ["steps"]     open a page, run steps, print the answers

import { resolve } from "node:path";

import { defaultProfile, everydayChromeFolder, findChrome } from "./chrome.js";
import { serve, VERSION } from "./server.js";
import { BrowseSession } from "./session.js";

const args = process.argv.slice(2);
const flag = (name: string): boolean => {
  const index = args.indexOf(name);
  if (index === -1) return false;
  args.splice(index, 1);
  return true;
};
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args.splice(index, 2)[1];
};

if (flag("--help") || flag("-h")) {
  process.stdout.write(`kadam-browse ${VERSION}: any website for a few tokens a step (MCP over stdio)

  kadam-browse [--headless] [--profile <dir>]   serve MCP over stdio; Chrome starts at once, with no
                                                 window until the first call (--no-warm: at the first call)
  kadam-browse --idle-minutes <n>                close browse's own Chrome after n quiet minutes
                                                 (default 10 headless, 30 with a window; 0: never)
  kadam-browse --attach [<folder>]               use your own running Chrome instead; first turn on
                                                 remote debugging at chrome://inspect/#remote-debugging
  kadam-browse try <url> ["click b3; ..."]      open a page and run steps once
  --test-sites                                   type test passwords and test cards on localhost,
                                                 127.0.0.1, [::1], *.localhost and *.test only

The window uses its own profile (default ${defaultProfile()}); sign in to sites
there yourself. It never types passwords or payment details (except test values
on local development hosts with --test-sites), does not solve
CAPTCHAs, and refuses downloads. Delete the profile folder to forget everything.
`);
  process.exit(0);
}
if (flag("--version")) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}

// --attach, alone or with the profile folder of the Chrome to use (default: the everyday Chrome's).
let attach: string | undefined;
const attachAt = args.indexOf("--attach");
if (attachAt !== -1) {
  const next = args[attachAt + 1];
  const withFolder = next !== undefined && !next.startsWith("-") && next !== "try";
  attach = resolve(withFolder ? next : everydayChromeFolder());
  args.splice(attachAt, withFolder ? 2 : 1);
}
const warm = !flag("--no-warm") && process.env.KADAM_BROWSE_WARM !== "0";
const headless = flag("--headless") || process.env.KADAM_BROWSE_HEADLESS === "1";
// D-61: test passwords and cards on local development hosts only (tests, the benchmark, your own app).
const testSites = flag("--test-sites");
const profile = resolve(option("--profile") ?? defaultProfile());
// D-67: browse's own Chrome closes after a quiet spell: 10 minutes headless, 30 with a window (it may be in use by hand).
const asked = Number(option("--idle-minutes") ?? process.env.KADAM_BROWSE_IDLE_MINUTES ?? Number.NaN);
const idleMinutes = Number.isFinite(asked) && asked >= 0 ? asked : headless ? 10 : 30;
const chrome = findChrome() ?? (attach !== undefined ? "" : null);
if (chrome === null) {
  process.stderr.write("kadam-browse: no Chrome, Chromium, Edge or Brave found; install one or set KADAM_CHROME to its path\n");
  process.exit(1);
}

if (args[0] === "try") {
  const session = new BrowseSession({ chrome, profile, headless, attach, testSites });
  try {
    process.stdout.write(`${(await session.open(args[1] ?? "")).join("\n")}\n`);
    if (args[2] !== undefined) process.stdout.write(`${(await session.run(args[2])).lines.join("\n")}\n`);
  } finally {
    session.close();
  }
  process.exit(0);
}

await serve({ chrome, profile, headless, attach, warm, testSites, idleMinutes });
process.exit(0);
