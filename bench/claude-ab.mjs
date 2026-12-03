#!/usr/bin/env node
// D-57: the same web tasks given to real Claude (Claude Code, `claude -p`)
// four ways, with the token use Claude Code reports for each run:
//
//   alone        Claude's own WebFetch tool, no MCP server (it cannot click)
//   playwright   Playwright's MCP server (accessibility tree after each step)
//   screens      Playwright's MCP server in screenshot mode (--caps vision, no tree after
//                each step): pictures and clicks by position, the way Claude in Chrome works
//   browse       Kadam browse (outline, then only what changed)
//
//   node bench/claude-ab.mjs [--model sonnet] [--only browse,alone] [--tasks 1,3] [--reps 2]
//   node bench/claude-ab.mjs --only browse --rows browse.json     (one arm, rows only)
//   node bench/claude-ab.mjs --report alone.json,playwright.json,browse.json
//
// Needs `claude` signed in (claude auth login). Playwright's MCP is used only
// if it is already on disk (an npx cache, or PLAYWRIGHT_MCP=/path/to/cli.js);
// nothing is downloaded. Results go to bench/CLAUDE-AB.md. Arms can run at the
// same time with --rows, then be put together with --report.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { findChrome } from "../dist/cdp.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "dist", "cli.js");

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index === -1 ? fallback : args[index + 1]; };
const MODEL = option("--model", "sonnet");
const ONLY = option("--only", "alone,playwright,screens,browse").split(",");
const PICK = option("--tasks", "");
const REPS = Number(option("--reps", "1"));
const ROWS = option("--rows", "");
const REPORT = option("--report", "");

// `check` says whether the answer is right (Hacker News and GitHub change by the minute, so only the shape is checked).
const TASKS = [
  { name: "Wikipedia", prompt: "Using en.wikipedia.org, search for Grace Hopper and tell me the year she retired from the US Navy for the last time.", check: /1986/ },
  { name: "Python docs", prompt: "Start at https://docs.python.org/3/ and go to the page of the json module. What does the sort_keys argument of json.dumps do?", check: /sort/i },
  { name: "Hacker News", prompt: "On https://news.ycombinator.com, open the \"new\" page. What is the title of the newest story there?", check: /\w/ },
  { name: "GitHub", prompt: "On https://github.com/nodejs/node, open the Issues tab. How many open issues are there?", check: /\d/ },
  { name: "Books to Scrape", prompt: "On https://books.toscrape.com, open the book \"Tipping the Velvet\". What is its price?", check: /53\.74/ },
  { name: "TodoMVC", prompt: "On https://demo.playwright.dev/todomvc/ add the todos \"buy milk\" and \"walk the dog\", then mark \"buy milk\" as done. How many items are left?", check: /\b(1|one) (item|todo)|left: 1\b|\b1 left\b/i },
  { name: "Late text", prompt: "On https://the-internet.herokuapp.com/dynamic_loading/1 press Start and wait. What text appears?", check: /Hello World/i },
].filter((_, index) => PICK === "" || PICK.split(",").includes(String(index + 1)));

const SUFFIX = " Use only the tools you have; do not guess from memory. Answer in one short sentence.";

function playwrightCli() {
  if (process.env.PLAYWRIGHT_MCP) return existsSync(process.env.PLAYWRIGHT_MCP) ? process.env.PLAYWRIGHT_MCP : null;
  const cache = join(homedir(), ".npm", "_npx");
  if (!existsSync(cache)) return null;
  for (const entry of readdirSync(cache)) {
    const cli = join(cache, entry, "node_modules", "@playwright", "mcp", "cli.js");
    if (existsSync(cli)) return cli;
  }
  return null;
}

function arm(name, profile) {
  const chrome = findChrome();
  if (name === "alone") return { tools: "WebFetch", allowed: "WebFetch", servers: {} };
  if (name === "browse") {
    return { tools: "", allowed: "mcp__kadam-browse", servers: { "kadam-browse": { command: process.execPath, args: [CLI, "--headless", "--profile", profile] } } };
  }
  const cli = playwrightCli();
  if (cli === null) return null;
  const vision = name === "screens" ? ["--caps", "vision", "--snapshot-mode", "none"] : [];
  return { tools: "", allowed: "mcp__playwright", servers: { playwright: { command: process.execPath, args: [cli, "--headless", "--isolated", "--executable-path", chrome, ...vision] } } };
}

function run(prompt, setup, work) {
  const config = join(work, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: setup.servers }));
  const argv = ["-p", prompt, "--model", MODEL, "--output-format", "json", "--no-session-persistence",
    "--strict-mcp-config", "--mcp-config", config, "--tools", setup.tools, "--allowedTools", setup.allowed];
  return new Promise((resolve) => {
    const child = spawn("claude", argv, { cwd: work, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const timer = setTimeout(() => child.kill("SIGTERM"), 8 * 60 * 1000);
    child.on("close", () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out)); } catch { resolve({ error: (err || out).slice(0, 300) }); }
    });
  });
}

const tokensOf = (result) => {
  const usage = result.usage ?? {};
  const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  // Tokens of other models Claude Code used on the side (WebFetch reads pages with a small model).
  let side = 0;
  for (const [model, use] of Object.entries(result.modelUsage ?? {})) {
    if (model.includes(MODEL)) continue;
    side += (use.inputTokens ?? 0) + (use.cacheReadInputTokens ?? 0) + (use.cacheCreationInputTokens ?? 0) + (use.outputTokens ?? 0);
  }
  return { input, output: usage.output_tokens ?? 0, side, cost: result.total_cost_usd ?? 0, turns: result.num_turns ?? 0 };
};

const rows = REPORT !== "" ? REPORT.split(",").flatMap((file) => JSON.parse(readFileSync(file, "utf8"))) : [];
// Saved runs are scored again with today's checks.
for (const row of rows) { const task = TASKS.find((candidate) => candidate.name === row.task); if (task !== undefined && !row.failed) row.right = task.check.test(row.answer); }
for (const name of REPORT !== "" ? [] : ["alone", "playwright", "screens", "browse"].filter((arm) => ONLY.includes(arm))) {
  for (const [rep, task] of [{ name: "(just say OK)", prompt: "Say OK.", fixed: true }, ...TASKS.flatMap((task) => Array.from({ length: REPS }, () => task))].entries()) {
    const work = mkdtempSync(join(tmpdir(), "kadam-ab-"));
    const setup = arm(name, join(work, "profile"));
    if (setup === null) { process.stderr.write(`${name}: Playwright's MCP is not on disk; skipped\n`); break; }
    process.stderr.write(`${name} / ${task.name} ... `);
    const started = Date.now();
    const result = await run(task.fixed ? task.prompt : task.prompt + SUFFIX, setup, work);
    const seconds = Math.round((Date.now() - started) / 1000);
    try { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome may still be writing */ }
    if (result.error !== undefined || result.is_error) {
      const why = result.error ?? String(result.result ?? result.terminal_reason);
      process.stderr.write(`failed: ${why}\n`);
      if (/authenticate|OAuth|log ?in/i.test(why)) { console.error("claude is not signed in: run `claude auth login`, then run this again"); process.exit(1); }
      rows.push({ arm: name, task: task.name, failed: why });
      continue;
    }
    const tokens = tokensOf(result);
    process.stderr.write(`${tokens.input + tokens.output + tokens.side} tokens, ${tokens.turns} turns, $${tokens.cost.toFixed(3)} (${seconds}s)\n`);
    const answer = String(result.result ?? "").replace(/\s+/g, " ");
    rows.push({ arm: name, task: task.name, answer: answer.slice(0, 160), right: task.fixed ? true : task.check.test(answer), seconds, ...tokens });
    void rep;
  }
}
if (ROWS !== "") {
  writeFileSync(ROWS, JSON.stringify(rows));
  console.log(`wrote ${ROWS}`);
  process.exit(0);
}

const number = (value) => value.toLocaleString("en-US");
const ARM = { alone: "Claude alone (WebFetch)", playwright: "Claude + Playwright MCP", screens: "Claude + screenshots (Chrome-style)", browse: "Claude + Kadam browse" };
const lines = [
  "# Real Claude, four ways",
  "",
  `Generated by \`node bench/claude-ab.mjs\` on ${new Date().toISOString().slice(0, 10)} with \`claude -p --model ${MODEL}\`. Every number is what Claude Code reported for the run: input tokens (new, cached-write and cached-read, summed over every request of the run), output tokens, tokens of other models used on the side (WebFetch reads pages with a small model) and the cost in dollars.`,
  "",
  "- **Claude alone**: only Claude Code's own `WebFetch` tool. It reads pages as text and cannot click or type.",
  "- **Claude + Playwright MCP**: Playwright's MCP server, which answers each step with the page's accessibility tree.",
  "- **Claude + screenshots (Chrome-style)**: Playwright's MCP server in screenshot mode (`--caps vision --snapshot-mode none`): Claude looks at pictures and clicks by position, and can still ask for the page's tree. This is how Claude in Chrome works (screenshots, clicks by position, `read_page`), without driving the user's own Chrome.",
  "- **Claude + Kadam browse**: this package.",
  "",
  "Claude alone costs about as much as browse in dollars, though it uses more tokens, because WebFetch has a small, cheap model read each page and hands Claude a summary. It cannot click or type, so it could not do TodoMVC, and it found the late text only because that text is already hidden in the page's HTML.",
  "",
  "The `Say OK.` runs do no web work: they show the fixed cost of the system prompt and that setup's tool definitions.",
  "",
  "## Per task (average of the runs; right = answers that were correct)",
  "",
  "| Task | " + Object.values(ARM).join(" | ") + " |",
  "|---|" + Object.keys(ARM).map(() => "---:").join("|") + "|",
  ...[...new Set(rows.filter((row) => row.task !== "(just say OK)").map((row) => row.task))].map((task) => "| " + task + " | " + Object.keys(ARM).map((name) => {
    const mine = rows.filter((row) => row.arm === name && row.task === task);
    const done = mine.filter((row) => !row.failed);
    if (mine.length === 0) return "";
    if (done.length === 0) return `failed ×${mine.length}`;
    const tokens = Math.round(done.reduce((sum, row) => sum + row.input + row.output + row.side, 0) / done.length);
    const cost = done.reduce((sum, row) => sum + row.cost, 0) / done.length;
    return `${number(tokens)} tokens, $${cost.toFixed(3)}, ${done.filter((row) => row.right).length}/${mine.length} right`;
  }).join(" | ") + " |"),
  "",
  "## Totals for the web tasks",
  "",
  "| Setup | Runs | Right | Turns (avg) | All tokens | Cost |",
  "|---|---:|---:|---:|---:|---:|",
];
const totals = {};
for (const name of Object.keys(ARM)) {
  const all = rows.filter((row) => row.arm === name && row.task !== "(just say OK)");
  const mine = all.filter((row) => !row.failed);
  if (all.length === 0) continue;
  const sum = (key) => mine.reduce((total, row) => total + row[key], 0);
  totals[name] = { tokens: sum("input") + sum("output") + sum("side"), cost: sum("cost"), runs: all.length, right: mine.filter((row) => row.right).length };
  lines.push(`| ${ARM[name]} | ${all.length} | ${totals[name].right} | ${(sum("turns") / Math.max(1, mine.length)).toFixed(1)} | ${number(totals[name].tokens)} | $${totals[name].cost.toFixed(2)} |`);
}
lines.push("");
if (totals.browse) {
  for (const name of ["screens", "alone", "playwright"]) {
    if (!totals[name]) continue;
    const saved = Math.round((1 - totals.browse.cost / totals[name].cost) * 100);
    lines.push(`${ARM[name]} used ${(totals[name].tokens / totals.browse.tokens).toFixed(1)}× the tokens and ${(totals[name].cost / totals.browse.cost).toFixed(1)}× the dollars of Kadam browse (browse: ${Math.round((1 - totals.browse.tokens / totals[name].tokens) * 100)}% fewer tokens, ${saved >= 0 ? `${saved}% less` : `${-saved}% more`} cost); right answers: browse ${totals.browse.right}, ${ARM[name]} ${totals[name].right}.`, "");
  }
}
lines.push("## Every run", "", "| Setup | Task | Right | Turns | Input tokens | Output | Side models | Cost | Seconds | Answer |", "|---|---|:-:|---:|---:|---:|---:|---:|---:|---|");
for (const row of rows) {
  lines.push(row.failed
    ? `| ${ARM[row.arm]} | ${row.task} | no | | | | | | | failed: ${row.failed.replace(/\|/g, "/").slice(0, 100)} |`
    : `| ${ARM[row.arm]} | ${row.task} | ${row.right ? "yes" : "no"} | ${row.turns} | ${number(row.input)} | ${number(row.output)} | ${number(row.side)} | $${row.cost.toFixed(3)} | ${row.seconds} | ${row.answer.replace(/\|/g, "/")} |`);
}
lines.push("");
writeFileSync(join(HERE, "CLAUDE-AB.md"), lines.join("\n"));
console.log("wrote bench/CLAUDE-AB.md");
process.exit(0);
