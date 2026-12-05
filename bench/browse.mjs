#!/usr/bin/env node
// D-57: what Kadam browse costs an agent on real public sites, against an
// accessibility snapshot after every step and a screenshot after every step.
//
//   npm run bench            (needs Chrome and the network)
//
// Every task runs once, with browse, in one headless Chrome. After each step,
// Playwright attaches to that same Chrome and takes the accessibility snapshot
// of the same page (`ariaSnapshot`, the tree Playwright's MCP sends), so the
// two are measured on exactly the same page states. A screenshot is counted as
// 1,280 × 800 / 750 = 1,365 tokens plus about 60 for the action.
//
// Tokens are estimated with the same rule as bench/run.mjs (no API key is
// used). Results go to bench/BROWSE-RESULTS.md.

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

import { findChrome } from "../dist/cdp.js";
import { TOOLS } from "../dist/server.js";
import { BrowseSession } from "../dist/session.js";
import { serveFixtures } from "../test/helpers.mjs";

import { describe, unsafeClicks, unsafeSteps } from "./guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Copied from bench/run.mjs so both benchmarks count the same way. */
function estimate(text) {
  let tokens = 0;
  for (const piece of text.match(/[A-Za-z]+|\d+|\s+|[^\sA-Za-z\d]/g) ?? []) {
    if (/^\s+$/.test(piece)) tokens += piece.includes("\n") ? 1 : piece.length > 1 ? 1 : 0;
    else if (/^[A-Za-z]+$/.test(piece)) tokens += piece.length <= 7 ? 1 : Math.ceil(piece.length / 5);
    else if (/^\d+$/.test(piece)) tokens += Math.ceil(piece.length / 3);
    else tokens += 1;
  }
  return tokens;
}

const SCREENSHOT = Math.round((1280 * 800) / 750);
const ACTION = 60;

// Each call is one `browse` tool call: what an agent sends in one turn. A call
// may be a function of the answers so far, for a handle the agent only learns
// from an earlier answer. `expect` checks that the task got its answer.
//
// A task on a real site only reads: bench/guard.mjs stops the run if one clicks
// anything that submits, accepts, signs up, buys or posts. What needs such a
// click runs on a local page (`local: true`, {origin} in its calls).
const lastHandle = (answers, kind = "l") => (answers.at(-1).match(new RegExp(`\\b${kind}\\d+\\b`, "g")) ?? [`${kind}1`])[0];
const TASKS = [
  {
    name: "Wikipedia: search for Grace Hopper, when she retired",
    calls: ["open https://en.wikipedia.org/wiki/Main_Page", 'type "Search Wikipedia" "Grace Hopper"; press Enter; find "retired"'],
    expect: /retired from the Navy on August 14, 1986/,
  },
  {
    name: "MDN: Array.map, its syntax",
    calls: ["open https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map; read Syntax"],
    expect: /map\(callbackFn, thisArg\)/,
  },
  {
    name: "Python docs: home, library index, json, what sort_keys does",
    calls: ['open https://docs.python.org/3/; click "Library reference"; click "json — JSON encoder and decoder"; find "sort_keys"'],
    expect: /sorted by key/,
  },
  {
    name: "Hacker News: the newest story",
    calls: ["open https://news.ycombinator.com/", 'click "new"'],
    expect: /list \(\d+\): l\d+ "/,
  },
  {
    name: "GitHub: nodejs/node, its issues, how many are open",
    calls: ["open https://github.com/nodejs/node", 'click "Issues"', (answers) => `click ${lastHandle(answers)}; find "Open"`],
    expect: /Open \d|\d[\d,.k]* Open/i,
  },
  {
    name: "Books to Scrape: a book's price",
    calls: ['open https://books.toscrape.com/; click "Tipping the Velvet"; find "£"'],
    expect: /£\d+\.\d\d/,
  },
  {
    name: "TodoMVC: add two todos, complete one",
    calls: ['open https://demo.playwright.dev/todomvc/; type "What needs to be done?" "buy milk"; press Enter; type "What needs to be done?" "walk the dog"; press Enter; click "Toggle Todo" in "buy milk"'],
    expect: /checked/,
  },
  {
    name: "httpbin: fill an order form (not sent)",
    calls: ['open https://httpbin.org/forms/post; type "Customer name:" "Ada"; click "Medium"; click "Onion"; outline'],
    expect: /="Ada"/,
  },
  {
    name: "the-internet: wait for text that loads late",
    calls: ['open https://the-internet.herokuapp.com/dynamic_loading/1; click "Start"; wait for "Hello World"'],
    expect: /Hello World/,
  },
  {
    name: "the-internet: a dropdown and checkboxes",
    calls: ['open https://the-internet.herokuapp.com/dropdown; select "Dropdown List" "Option 2"', 'open https://the-internet.herokuapp.com/checkboxes; click "checkbox 1"'],
    expect: /="Option 2"[\s\S]*checked/,
  },
  {
    name: "A confirm box (local page)",
    local: true,
    calls: ['open {origin}/confirm.html; accept; click "Remove the draft"'],
    expect: /Draft removed/,
  },
  {
    name: "the-internet: a rich text editor in a frame",
    calls: ['open https://the-internet.herokuapp.com/iframe; outline'],
    expect: /frame "Rich Text Area": f\d+/,
  },
  {
    name: "A cookie box in a frame from another site: refuse it, open the story (local page)",
    local: true,
    calls: ["open {origin}/consent-frame.html", 'click "Reject all"; click "Harbour reopens after repairs"'],
    expect: /closed[\s\S]*Boats were back/,
  },
  {
    name: "BBC News: the front page, read only",
    calls: ['open https://www.bbc.com/news; find "News"'],
    expect: /News/,
  },
  {
    name: "OpenStreetMap (a canvas): look, then click on the map",
    calls: ["open https://www.openstreetmap.org/#map=12/51.5074/-0.1278", "look; click at 320 200"],
    expect: /picture of the window/,
  },
];

class Unsafe extends Error {}

const VIEWS = /^(read|find|look|outline|tabs|accept)\b/i;

async function ariaTokens(browser) {
  const page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => /^https?:/.test(candidate.url()));
  if (page === undefined) return 0;
  try {
    return estimate(await page.locator("body").ariaSnapshot({ timeout: 15000 }));
  } catch {
    return 0;
  }
}

async function runTask(task, chrome, origin) {
  const profile = mkdtempSync(join(tmpdir(), "kadam-browse-bench-"));
  const session = new BrowseSession({ chrome, profile, headless: true, recordClicks: true });
  const rows = [];
  const answers = [];
  let browser = null;
  const started = Date.now();
  const connect = async () => {
    if (browser !== null) return;
    const [port] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n");
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  };
  try {
    for (const call of task.calls) {
      const steps = (typeof call === "function" ? call(answers) : call).replaceAll("{origin}", origin);
      if (!task.local && unsafeSteps(steps).length > 0) throw new Unsafe(`${task.name}: not sent to a real site: ${unsafeSteps(steps).join("; ")}`);
      let actions = 0;
      let aria = 0;
      let screenshot = 0;
      const result = await session.run(steps, async (step) => {
        // Reading, finding and looking cost the other two ways nothing: they already have the tree or a picture.
        if (VIEWS.test(step)) return;
        await connect();
        actions += 1;
        aria += (await ariaTokens(browser)) + ACTION;
        screenshot += SCREENSHOT + ACTION;
      });
      const unsafe = unsafeClicks(session.clicks);
      if (unsafe.length > 0) throw new Unsafe(`${task.name}: clicked on a real site: ${describe(unsafe)}`);
      const output = result.lines.join("\n");
      // Text the agent reads (read, find) costs a screenshot agent the same text.
      for (const [index, line] of result.lines.entries()) {
        if (!/^> (read|find)\b/.test(line)) continue;
        let end = index + 1;
        while (end < result.lines.length && !result.lines[end].startsWith("> ")) end++;
        screenshot += estimate(result.lines.slice(index + 1, end).join("\n"));
      }
      const image = result.images.reduce((sum, picture) => sum + Math.round((picture.width * picture.height) / 750), 0);
      answers.push(output);
      const browse = estimate(JSON.stringify({ name: "browse", arguments: { steps } })) + estimate(output) + image;
      // The local server's port changes from run to run; the results file should not.
      const port = new URL(origin).port;
      const steady = (text) => text.replaceAll(origin, "{local}").replaceAll(`localhost:${port}`, "{local, other name}");
      rows.push({ steps: steady(steps), output: steady(output), actions, browse, aria, screenshot, failed: result.failed });
    }
  } finally {
    if (browser !== null) await browser.close().catch(() => {});
    session.close();
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome may still be writing */ }
  }
  const done = task.expect.test(answers.join("\n"));
  return { name: task.name, rows, done, seconds: Math.round((Date.now() - started) / 1000) };
}

const chrome = findChrome();
if (chrome === null) {
  console.error("no Chrome found; set KADAM_CHROME");
  process.exit(1);
}

const site = await serveFixtures();
const results = [];
for (const task of TASKS) {
  process.stderr.write(`${task.name} ... `);
  try {
    const result = await runTask(task, chrome, site.origin);
    results.push(result);
    const sum = (key) => result.rows.reduce((total, row) => total + row[key], 0);
    process.stderr.write(`${result.done ? "done" : "NOT DONE"}: browse ${sum("browse")}, tree ${sum("aria")}, screenshots ${sum("screenshot")} (${result.seconds}s)\n`);
  } catch (error) {
    // A task that broke the read-only rule fails the whole benchmark.
    if (error instanceof Unsafe) { console.error(`\n${error.message}`); process.exit(1); }
    process.stderr.write(`failed: ${error instanceof Error ? error.message : String(error)}\n`);
    results.push({ name: task.name, rows: [], seconds: 0, done: false, error: String(error) });
  }
}

const number = (value) => value.toLocaleString("en-US");
const times = (other, mine) => (mine === 0 ? "-" : `${(other / mine).toFixed(1)}×`);
const less = (other, mine) => (other === 0 ? "-" : `${Math.round((1 - mine / other) * 100)}%`);
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const all = results.flatMap((result) => result.rows);
const definitions = estimate(JSON.stringify(TOOLS));
const total = { browse: sum(all, "browse"), aria: sum(all, "aria"), screenshot: sum(all, "screenshot"), actions: sum(all, "actions"), calls: all.length };

const lines = [
  "# Kadam browse: token cost on real sites",
  "",
  "On real sites the tasks only read; what needs a click that submits or accepts runs on a local page. Totals before 2026-12-05 had two such tasks on real sites and are not comparable for them.",
  "",
  `Generated by \`npm run bench\` on ${new Date().toISOString().slice(0, 10)}, headless Chrome at 1280×800. ${results.filter((result) => result.done).length} of ${results.length} tasks got their answer.`,
  "",
  "Three ways to do the same task, on the same page states:",
  "",
  "- **browse**: what the agent sends and gets back: each `browse` call (its steps) and the answer, plus any picture it asked for (width × height / 750).",
  "- **tree**: an accessibility snapshot after every action (`ariaSnapshot` of the page, what Playwright's MCP sends; its MCP adds `[ref=…]` marks, so the real thing is a little larger), plus about 60 tokens for the action.",
  `- **screenshots**: a ${number(SCREENSHOT)}-token screenshot after every action plus about ${ACTION} for the action (${number(SCREENSHOT + ACTION)} an action), plus the same text browse returned for each \`read\` and \`find\`, as if the agent read the page as text there.`,
  "",
  "An action is a step that does something (open, click, type, press, select, wait); reading, finding and looking cost the tree way nothing more, since it already has the whole tree. So the two other columns are the least those ways can cost; real agents using them also take more turns (one action per tool call), and every turn sends the conversation again.",
  "",
  `Tokens are estimated with the rule in \`bench/run.mjs\` (no API key used). The \`browse\` tool's definition, sent with every request, is about ${number(definitions)} tokens and is not counted above.`,
  "",
  "| Task | Done | Calls | Actions | browse | tree | screenshots | less than tree | less than screenshots |",
  "|---|:-:|---:|---:|---:|---:|---:|---:|---:|",
  ...results.map((result) => result.error
    ? `| ${result.name} | no | failed: ${result.error.slice(0, 80)} | | | | | | |`
    : `| ${result.name} | ${result.done ? "yes" : "no"} | ${result.rows.length} | ${sum(result.rows, "actions")} | ${number(sum(result.rows, "browse"))} | ${number(sum(result.rows, "aria"))} | ${number(sum(result.rows, "screenshot"))} | ${less(sum(result.rows, "aria"), sum(result.rows, "browse"))} | ${less(sum(result.rows, "screenshot"), sum(result.rows, "browse"))} |`),
  `| **All** | | ${total.calls} | ${total.actions} | **${number(total.browse)}** | ${number(total.aria)} | ${number(total.screenshot)} | **${less(total.aria, total.browse)}** (${times(total.aria, total.browse)}) | **${less(total.screenshot, total.browse)}** (${times(total.screenshot, total.browse)}) |`,
  "",
  `Per action on average: browse ${number(Math.round(total.browse / Math.max(1, total.actions)))} tokens (its reads and finds included), tree ${number(Math.round(total.aria / Math.max(1, total.actions)))}, screenshots ${number(Math.round(total.screenshot / Math.max(1, total.actions)))}. Calls: browse ${total.calls}, the other two at least ${total.actions} (one per action).`,
  "",
  "## Each call",
  "",
];
for (const result of results) {
  lines.push(`### ${result.name}`, "", "| Call | Actions | browse | tree | screenshots |", "|---|---:|---:|---:|---:|");
  for (const row of result.rows) lines.push(`| \`${row.steps.replace(/\|/g, "\\|").slice(0, 110)}\` | ${row.actions} | ${number(row.browse)} | ${number(row.aria)} | ${number(row.screenshot)} |`);
  lines.push("");
  const shown = result.rows.flatMap((row) => row.output.split("\n"));
  if (shown.length > 0) lines.push("<details><summary>What the agent got back</summary>", "", "```", ...shown.slice(0, 50), ...(shown.length > 50 ? [`… ${shown.length - 50} more lines`] : []), "```", "", "</details>", "");
}
const notes = readFileSync(join(HERE, "notes.md"), "utf8");
lines.push(notes.trimEnd(), "");

writeFileSync(join(HERE, "BROWSE-RESULTS.md"), lines.join("\n"));
console.log(`wrote bench/BROWSE-RESULTS.md: browse ${number(total.browse)}, tree ${number(total.aria)}, screenshots ${number(total.screenshot)}`);
process.exit(0);
