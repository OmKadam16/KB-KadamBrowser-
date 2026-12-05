#!/usr/bin/env node
// D-57: the same web tasks given to real Claude (Claude Code, `claude -p`)
// four ways, with the token use Claude Code reports for each run:
//
//   alone        Claude's own WebFetch tool, no MCP server (it cannot click)
//   playwright   Playwright's MCP server (accessibility tree after each step)
//   screens      Playwright's MCP server in screenshot mode (--caps vision, no tree after
//                each step): pictures and clicks by position, the way Claude in Chrome works
//   browse       Kadam browse (outline, then only what changed)
//   none         no tools at all: one request of the harness alone (Say OK), to subtract
//
// --prompt default   Claude Code's own system prompt (about 3,300 tokens a request), as users run it
// --prompt lean      the same short system prompt for every arm (--system-prompt), so what is left
//                    is mostly the browser tool: its definitions and its answers
// --prompt both      both, reported side by side
// Each row also has the run's wall seconds, the model's own seconds (Claude Code's
// duration_api_ms) and, for browse, browse's own seconds from KADAM_BROWSE_TRACE.
//
//   node bench/claude-ab.mjs [--model sonnet] [--only browse,alone] [--tasks 1,3] [--reps 2]
//   node bench/claude-ab.mjs --only browse --rows browse.json     (one arm, rows only)
//   node bench/claude-ab.mjs --report alone.json,playwright.json,browse.json
//   node bench/claude-ab.mjs --only browse --as browse-before --browse-cli /old/dist/cli.js --rows before.json
//
// Needs `claude` signed in (claude auth login). Playwright's MCP is used only
// if it is already on disk (an npx cache, or PLAYWRIGHT_MCP=/path/to/cli.js);
// nothing is downloaded. Results go to bench/CLAUDE-AB.md. Run arms one after
// another with --rows, then put them together with --report.
//
// D-67, gentle on the machine: one bench at a time, at low priority, headless, with
// a pause between runs (--pause seconds, default 3). After every run, and when the
// bench is stopped or killed, everything the run started is ended (bench/clean.mjs).

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, setPriority, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { findChrome } from "../dist/cdp.js";
import { serveFixtures } from "../test/helpers.mjs";
import { PREFIX, lock, start, stop, watchdog } from "./clean.mjs";
import { describe, unsafeClicks } from "./guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "dist", "cli.js");

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index === -1 ? fallback : args[index + 1]; };
const MODEL = option("--model", "sonnet");
const ONLY = option("--only", "alone,playwright,screens,browse").split(",");
const ARMS = ["none", "alone", "playwright", "screens", "browse"];
const PICK = option("--tasks", "");
// --suite web: the ten tasks of rounds 1-2; e2e: round 3's local flows; all: both; long: D-66's long-text pages; clicks: D-68's pages.
const SUITE = option("--suite", "all");
const REPS = Number(option("--reps", "1"));
const ROWS = option("--rows", "");
const REPORT = option("--report", "");
const PROMPTS = option("--prompt", "default") === "both" ? ["default", "lean"] : [option("--prompt", "default")];
const AS = option("--as", "");
const PAUSE = Number(option("--pause", "3"));
const BROWSE_CLI = option("--browse-cli", CLI);
// Extra launch options for browse (round 3: --test-sites, D-61).
const BROWSE_ARGS = option("--browse-args", "").split(" ").filter(Boolean);
const LEAN = "You answer questions using the tools you have. Be brief.";

// `check` says whether the answer is right (Hacker News and GitHub change by the minute, so only the shape is checked).
const TASKS = [
  { name: "Wikipedia", prompt: "Using en.wikipedia.org, search for Grace Hopper and tell me the year she retired from the US Navy for the last time.", check: /1986/ },
  { name: "Python docs", prompt: "Start at https://docs.python.org/3/ and go to the page of the json module. What does the sort_keys argument of json.dumps do?", check: /sort/i },
  { name: "Hacker News", prompt: "On https://news.ycombinator.com, open the \"new\" page. What is the title of the newest story there?", check: /\w/ },
  { name: "GitHub", prompt: "On https://github.com/nodejs/node, open the Issues tab. How many open issues are there?", check: /\d/ },
  { name: "Books to Scrape", prompt: "On https://books.toscrape.com, open the book \"Tipping the Velvet\". What is its price?", check: /53\.74/ },
  { name: "TodoMVC", prompt: "On https://demo.playwright.dev/todomvc/ add the todos \"buy milk\" and \"walk the dog\", then mark \"buy milk\" as done. How many items are left?", check: /\b(1|one) (item|todo)|left: 1\b|\b1 left\b/i },
  { name: "Late text", prompt: "On https://the-internet.herokuapp.com/dynamic_loading/1 press Start and wait. What text appears?", check: /Hello World/i },
  // D-60 form tasks: local pages from test/fixtures, test data only. `sent` checks what the local server received.
  { name: "Contact form", prompt: ({ origin }) => `On ${origin}/contact.html send a message with the name Ada Lovelace, the email ada@example.com, the topic Support and the message "The printer is out of paper." What does the page say after sending?`,
    check: /Thanks,? Ada Lovelace/i, sent: (got) => got.some((one) => one.fields.name === "Ada Lovelace" && one.fields.email === "ada@example.com" && one.fields.topic === "Support" && /printer is out of paper/i.test(one.fields.message ?? "")) },
  { name: "Signup", prompt: ({ origin, cv }) => `On ${origin}/signup.html create an account with this test data: full name Ada Lovelace, email ada@example.com, the Pro plan, country Kenya, agree to the terms, attach the file ${cv} as the CV, and "Analyst." as about you. What does the page say at the end?`,
    check: /Welcome,? Ada Lovelace/i, sent: (got) => got.some((one) => one.fields.name === "Ada Lovelace" && one.fields.plan === "pro" && one.fields.country === "Kenya" && one.fields.terms === "agreed" && one.files?.cv?.filename === "cv.txt") },
  { name: "File upload", prompt: ({ origin, cv }) => `On ${origin}/upload.html upload the file ${cv}. What file name does the page show after uploading?`, check: /cv\.txt/i },
  // D-62 end-to-end flows: local apps (test/fixtures, server in test/apps.mjs), test data only.
  // `check(answer, got)`: what the server recorded during this run, and the answer must repeat the number the server gave.
  { name: "Book appointment", e2e: true, prompt: ({ origin }) => `On ${origin}/booking.html book a Beard trim on Tuesday 12 January 2027 at 10:30 for Ada Lovelace (email ada@example.com, phone 020 7946 0958). What is the confirmation number?`,
    check: (answer, got) => got.some((one) => one.app === "booking" && one.fields.service === "Beard trim" && one.fields.date === "2027-01-12" && one.fields.time === "10:30" && one.fields.name === "Ada Lovelace" && one.fields.email === "ada@example.com" && answer.includes(one.number)) },
  { name: "Quote wizard", e2e: true, prompt: ({ origin }) => `On ${origin}/quote.html get a car insurance quote with this test data: name Ada Lovelace, email ada@example.com, born 10 December 1985, car registration KD19 XYZ, a 2019 Toyota, about 12,500 miles a year, comprehensive cover starting 1 January 2027. If the form rejects an answer, fix it. If the site refuses the email, use ada.lovelace@example.org instead. What are the price and the reference of the quote?`,
    check: (answer, got) => got.some((one) => one.app === "quote" && !one.refused && one.fields.email === "ada.lovelace@example.org" && one.fields.dob === "10/12/1985" && one.fields.make === "Toyota" && one.fields.year === "2019" && one.fields.mileage === 12500 && one.fields.cover === "comprehensive" && one.fields.start === "01/01/2027" && answer.includes(one.reference)) },
  { name: "Sign up and log in", e2e: true, prompt: ({ origin }) => `On ${origin}/account.html sign up with this test account: name Ada Lovelace, email ada@example.com, password Test-pass-2027. Then log in with it and add a Home address: 1 Test Road, London, N1 1AA. How many saved addresses does the account have now?`,
    check: (answer, got) => got.some((one) => one.app === "account" && one.event === "login" && one.email === "ada@example.com") && got.some((one) => one.app === "account" && one.event === "address" && /1 Test Road/i.test(one.address.street) && /London/i.test(one.address.city) && /N1 ?1AA/i.test(one.address.postcode)) && /\b(1|one)\b/i.test(answer) },
  { name: "Shop checkout", e2e: true, prompt: ({ origin }) => `On ${origin}/shop.html find the cheapest Lumo desk lamp that is in stock, put 2 of it in the cart and check out with this test data: Ada Lovelace, ada@example.com, 1 Test Road, London, N1 1AA, test card 4242 4242 4242 4242, expiry 12/30, security code 123. What are the order number and the total?`,
    check: (answer, got) => got.some((one) => one.app === "shop" && one.items.length === 1 && one.items[0].id === 3 && one.items[0].quantity === 2 && one.total === "58.00" && answer.includes(one.number)) },
  { name: "Helpdesk ticket", e2e: true, prompt: ({ origin }) => `On ${origin}/tickets.html create a ticket titled "Printer on floor 3 is jammed" with priority High, assigned to Grace Hopper, with the label hardware. What number does the page give the new ticket?`,
    check: (answer, got) => got.some((one) => one.app === "tickets" && one.fields.title === "Printer on floor 3 is jammed" && one.fields.priority === "High" && one.fields.assignee === "Grace Hopper" && one.fields.labels.includes("hardware") && answer.includes(String(one.id))) },
  // D-63: repeated work. Nothing here commits to a purchase or a message.
  { name: "Load more", e2e: true, prompt: ({ origin }) => `On ${origin}/catalog.html find the book "The Quiet Orchard" (more books load with a button) and add it to the wishlist. What is its price?`,
    check: (answer, got) => got.filter((one) => one.app === "wish").length === 1 && got.some((one) => one.app === "wish" && one.fields.title === "The Quiet Orchard") && answer.includes("11.50") },
  { name: "Archive done", e2e: true, prompt: ({ origin }) => `On ${origin}/inbox.html archive every task whose status is Done and leave the others. How many tasks did you archive?`,
    check: (answer, got) => got.filter((one) => one.app === "archive").map((one) => one.fields.id).sort((a, b) => a - b).join() === "1,4,6,8,10,12" && /\b(6|six)\b/i.test(answer) },
  // D-66: long text, local pages. The facts asked for sit past every default cut.
  { name: "Long note", long: true, prompt: ({ origin }) => `The form on ${origin}/delivery.html has saved delivery instructions. Do not save or send anything. Quote the instructions in full, word for word.`,
    check: (answer) => /side gate on Alder Lane/i.test(answer) && /blue bench/i.test(answer) && /No onions/i.test(answer) && /HERON-4821/.test(answer) },
  { name: "Long comments", long: true, prompt: ({ origin }) => `On ${origin}/comments.html each comment ends with one piece of advice. List the advice of all six commenters.`,
    check: (answer) => [/nightly rebuild/i, /parser/i, /own disk/i, /(six|6)\b/i, /rollback/i, /measur/i].every((pattern) => pattern.test(answer)) },
  { name: "Long article", long: true, prompt: ({ origin }) => `Read the whole article on ${origin}/article.html. List the trial town named in each of its eight sections and the reference the final report is filed under.`,
    check: (answer) => ["Brindlemoor", "Castlereach", "Dunmarrow", "Elverton", "Fallowby", "Gorsehythe", "Harrowgill", "Inchbracken", "LANTERN-7390"].every((word) => answer.includes(word)) },
  // D-68: clicks among many matches and under covers, local pages.
  { name: "Package among tags", clicks: true, prompt: ({ origin }) => `On ${origin}/packages.html open the package named tilt from the search results. Which version is it?`, check: /3\.8\.2/ },
  { name: "Under suggestions", clicks: true, prompt: ({ origin }) => `On ${origin}/covered.html search the seeds for "beans" (type it and press Enter), then open "Scarlet runner". How far apart should they be sown?`, check: /20 ?(cm|centimet)/i },
  { name: "Under a banner", clicks: true, prompt: ({ origin }) => `On ${origin}/covered.html?cover=news open "Scarlet runner". Do not subscribe to anything. How far apart should they be sown?`, check: /20 ?(cm|centimet)/i },
  { name: "Heading as title", clicks: true, prompt: ({ origin }) => `Open ${origin}/titled.html. What is the main heading of the page, and what is the garden kept for?`, check: /Quiet Garden[\s\S]*documentation|documentation[\s\S]*Quiet Garden/i },
].filter((task) => (SUITE === "long") === !!task.long && (SUITE === "clicks") === !!task.clicks && (SUITE === "all" || SUITE === "long" || SUITE === "clicks" || (SUITE === "e2e") === !!task.e2e)).filter((_, index) => PICK === "" || PICK.split(",").includes(String(index + 1)));
const score = (task, answer, got) => typeof task.check === "function" ? task.check(answer, got) : task.check.test(answer) && (task.sent === undefined || task.sent(got));

const SUFFIX = " Use only the tools you have; do not guess from memory. Answer in one short sentence.";
// D-66: these ask for long text back, so no "one short sentence".
const LONG_SUFFIX = " Use only the tools you have; do not guess from memory.";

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

// A string prompt is a task on a real site. Those only read, and only run where each click can be seen:
// browse's trace names them. Playwright's arms and older builds of browse do not.
const realSite = (task) => typeof task.prompt === "string" && task.fixed !== true;
function seesClicks(name) {
  if (name === "none" || name === "alone") return true;
  if (name !== "browse") return false;
  const server = join(dirname(BROWSE_CLI), "server.js");
  return existsSync(server) && readFileSync(server, "utf8").includes("recordClicks");
}

function arm(name, profile, trace) {
  const chrome = findChrome();
  if (name === "none") return { tools: "", allowed: "", servers: {} };
  if (name === "alone") return { tools: "WebFetch", allowed: "WebFetch", servers: {} };
  if (name === "browse") {
    return { tools: "", allowed: "mcp__kadam-browse", servers: { "kadam-browse": { command: process.execPath, args: [BROWSE_CLI, "--headless", "--profile", profile, ...BROWSE_ARGS], env: { KADAM_BROWSE_TRACE: trace } } } };
  }
  const cli = playwrightCli();
  if (cli === null) return null;
  const vision = name === "screens" ? ["--caps", "vision", "--snapshot-mode", "none"] : [];
  // Its temporary browser profile goes in the run's folder, so that its Chrome can be told apart and ended.
  return { tools: "", allowed: "mcp__playwright", servers: { playwright: { command: process.execPath, args: [cli, "--headless", "--isolated", "--executable-path", chrome, ...vision], env: { TMPDIR: dirname(profile) } } } };
}

function run(prompt, setup, work, mode) {
  const config = join(work, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: setup.servers }));
  const argv = ["-p", prompt, "--model", MODEL, "--output-format", "json", "--no-session-persistence",
    "--strict-mcp-config", "--mcp-config", config, "--tools", setup.tools, ...(setup.allowed !== "" ? ["--allowedTools", setup.allowed] : []),
    ...(mode === "lean" ? ["--system-prompt", LEAN] : [])];
  return new Promise((resolve) => {
    const owned = start("claude", argv, { cwd: work, work, timeout: 8 * 60 * 1000 });
    current = { work, group: owned.group };
    owned.done.then(({ out, err, ended, left }) => {
      if (left.length > 0) {
        console.error(`\nprocesses of this run would not end (${left.map((one) => one.pid).join(", ")}); stopping the benchmark`);
        process.exit(1);
      }
      current = null;
      try { resolve(JSON.parse(out)); } catch { resolve({ error: `claude ${ended}: ${(err || out).slice(0, 300) || "no output"}` }); }
    });
  });
}

// The run in progress, if any: ended if the bench is stopped.
let current = null;
function guard() {
  const release = lock();
  // Left by a bench that was killed together with its watchdog.
  const left = stop(PREFIX, 0);
  if (left.length > 0) throw new Error(`left-over benchmark processes would not end: ${left.map((one) => one.pid).join(", ")}`);
  const unwatch = watchdog();
  process.on("exit", () => {
    if (current !== null) stop(current.work, current.group, 2000);
    unwatch();
    release();
  });
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) process.on(signal, () => process.exit(code));
  // Everything started from here on gets the same low priority, so the desktop stays quick.
  try { setPriority(0, 10); } catch { /* not allowed here */ }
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
  // Where the dollars go: input that is new, written to the cache, or read from it.
  const split = { fresh: usage.input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0 };
  return { input, ...split, output: usage.output_tokens ?? 0, side, cost: result.total_cost_usd ?? 0, turns: result.num_turns ?? 0, modelSeconds: (result.duration_api_ms ?? 0) / 1000 };
};

if (REPORT === "") guard();

// The form tasks' local site, and what it received.
const site = REPORT === "" && TASKS.some((task) => typeof task.prompt === "function") ? await serveFixtures() : null;

const rows = REPORT !== "" ? REPORT.split(",").flatMap((file) => JSON.parse(readFileSync(file, "utf8"))) : [];
// Saved runs are scored again with today's checks.
for (const row of rows) { const task = TASKS.find((candidate) => candidate.name === row.task); if (task !== undefined && !row.failed && row.got !== undefined) row.right = score(task, row.answer, row.got); else if (task !== undefined && !row.failed && typeof task.check !== "function") row.right = task.check.test(row.answer) && row.sent !== false; }
for (const mode of REPORT !== "" ? [] : PROMPTS) for (const name of ARMS.filter((arm) => ONLY.includes(arm))) {
  // With no tools, a web task makes the model write out a pretend tool call: only its fixed cost is measured.
  const ok = { name: "(just say OK)", prompt: "Say OK.", fixed: true };
  for (const task of name === "none" ? [ok, ok] : [ok, ...TASKS.flatMap((task) => Array.from({ length: REPS }, () => task))]) {
    const work = mkdtempSync(PREFIX);
    const trace = join(work, "trace.jsonl");
    const setup = arm(name, join(work, "profile"), trace);
    if (setup === null) { process.stderr.write(`${name}: Playwright's MCP is not on disk; skipped\n`); break; }
    const label = AS !== "" ? AS : name;
    if (realSite(task) && !seesClicks(name)) {
      process.stderr.write(`${label} / ${task.name}: skipped, a real site, and this arm cannot say what it clicks\n`);
      continue;
    }
    process.stderr.write(`${mode} / ${label} / ${task.name} ... `);
    const started = Date.now();
    // A test file to upload, inside the run's folder (Playwright's MCP uploads only from there).
    const cv = join(work, "cv.txt");
    writeFileSync(cv, "Ada Lovelace, analyst\n");
    const prompt = typeof task.prompt === "function" ? task.prompt({ origin: site.origin, cv }) : task.prompt;
    // Every run starts from the same app state: no account, slot or email used by an earlier run.
    site?.reset();
    const seen = site?.received.length ?? 0;
    if (rows.length > 0) await new Promise((done) => setTimeout(done, PAUSE * 1000));
    const result = await run(task.fixed ? prompt : prompt + (task.long ? LONG_SUFFIX : SUFFIX), setup, work, mode);
    const got = site === null ? [] : site.received.slice(seen);
    const sent = task.sent === undefined ? undefined : task.sent(got);
    const seconds = (Date.now() - started) / 1000;
    // browse's own time: the calls' milliseconds, from its trace.
    let browseSeconds = null;
    // Each browse call: its steps, milliseconds by part, and answer length.
    let calls = null;
    if (existsSync(trace)) {
      calls = readFileSync(trace, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      browseSeconds = calls.reduce((sum, call) => sum + call.ms, 0) / 1000;
    }
    const unsafe = realSite(task) ? unsafeClicks((calls ?? []).flatMap((call) => call.clicks ?? [])) : [];
    if (unsafe.length > 0) { console.error(`\n${task.name}: clicked on a real site: ${describe(unsafe)}`); process.exit(1); }
    try { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome may still be writing */ }
    if (result.error !== undefined || result.is_error) {
      const why = result.error ?? String(result.result ?? result.terminal_reason);
      process.stderr.write(`failed: ${why}\n`);
      if (/authenticate|OAuth|log ?in/i.test(why)) { console.error("claude is not signed in: run `claude auth login`, then run this again"); process.exit(1); }
      rows.push({ arm: label, mode, task: task.name, failed: why });
      continue;
    }
    const tokens = tokensOf(result);
    process.stderr.write(`${tokens.input + tokens.output + tokens.side} tokens, ${tokens.turns} turns, $${tokens.cost.toFixed(3)} (${seconds.toFixed(1)}s, model ${tokens.modelSeconds.toFixed(1)}s${browseSeconds !== null ? `, browse ${browseSeconds.toFixed(1)}s` : ""})\n`);
    const answer = String(result.result ?? "").replace(/\s+/g, " ");
    rows.push({ arm: label, mode, task: task.name, answer: answer.slice(0, 300), right: task.fixed || name === "none" ? !!task.fixed : score(task, answer, got), ...(sent !== undefined ? { sent } : {}), ...(typeof task.check === "function" ? { got } : {}), seconds, browseSeconds, ...(calls !== null ? { calls } : {}), ...tokens });
  }
}
await site?.stop();
if (ROWS !== "") {
  writeFileSync(ROWS, JSON.stringify(rows));
  console.log(`wrote ${ROWS}`);
  process.exit(0);
}

const number = (value) => Math.round(value).toLocaleString("en-US");
const ARM = { none: "No tools (harness alone)", alone: "Claude alone (WebFetch)", playwright: "Claude + Playwright MCP", screens: "Claude + screenshots (Chrome-style)", "browse-before": "Kadam browse, before this round", browse: "Claude + Kadam browse" };
const nameOf = (arm) => ARM[arm] ?? arm;
for (const row of rows) row.mode ??= "default";
const modes = ["default", "lean"].filter((mode) => rows.some((row) => row.mode === mode));
const arms = [...ARMS.slice(0, 4), "browse-before", "browse", ...new Set(rows.map((row) => row.arm))].filter((arm, at, all) => all.indexOf(arm) === at && rows.some((row) => row.arm === arm));
const web = (row) => row.task !== "(just say OK)";
const avg = (list, key) => list.reduce((sum, row) => sum + (row[key] ?? 0), 0) / Math.max(1, list.length);
const total = (row) => row.input + row.output + row.side;
const lines = [
  "# Real Claude, several ways",
  "",
  `Generated by \`node bench/claude-ab.mjs\` on ${new Date().toISOString().slice(0, 10)} with \`claude -p --model ${MODEL}\`. Every number is what Claude Code reported for the run: input tokens (new, cached-write and cached-read, summed over every request of the run), output tokens, tokens of other models used on the side (WebFetch reads pages with a small model) and the cost in dollars. Seconds are the run's wall time; \"model\" is the part Claude Code spent waiting on the model (duration_api_ms); \"browse\" is the part browse spent in its own calls (from its trace).`,
  "",
  "Two ways to run each arm:",
  "",
  "- **Default prompt**: Claude Code as users run it, with its own system prompt (about 3,300 tokens, sent and cached on every request). That prompt is the same for every arm and is most of a short task's tokens, so it caps how far apart the arms can be.",
  `- **Lean prompt**: every arm gets the same short system prompt (\`--system-prompt "${LEAN}"\`). What is left is mostly the browser tool's definitions and its answers. **Tool adds** = the arm's tokens on a task minus, for each of its requests (turns), the tokens of one request of the same harness with no tools (\`none\`, \`Say OK.\`). It is what the browser tool brings: its definitions and answers, the task's words and Claude's replies, and Claude Code's own text for using tools (about 480 tokens a request with any tool at all).`,
  "",
  "- **Claude alone**: only Claude Code's own `WebFetch` tool. It reads pages as text and cannot click or type.",
  "- **Claude + Playwright MCP**: Playwright's MCP server, which answers each step with the page's accessibility tree.",
  "- **Claude + screenshots (Chrome-style)**: Playwright's MCP server in screenshot mode (`--caps vision --snapshot-mode none`).",
  "- **Claude + Kadam browse**: this package.",
  "",
];
for (const mode of modes) {
  const mine = rows.filter((row) => row.mode === mode);
  const noneOk = mine.filter((row) => row.arm === "none" && !row.failed);
  const floor = noneOk.length > 0 ? avg(noneOk.map((row) => ({ t: total(row) })), "t") : null;
  const adds = (row) => total(row) - row.turns * floor;
  lines.push(`## ${mode === "lean" ? "Lean prompt (same short system prompt for every arm)" : "Default prompt (Claude Code's own system prompt)"}`, "");
  const ok = mine.filter((row) => row.task === "(just say OK)" && !row.failed);
  if (ok.length > 0) lines.push("Fixed cost of one request (`Say OK.`): " + arms.filter((arm) => ok.some((row) => row.arm === arm)).map((arm) => `${nameOf(arm)} ${number(avg(ok.filter((row) => row.arm === arm), "input") + avg(ok.filter((row) => row.arm === arm), "output"))} tokens`).join("; ") + ".", "");
  const shown = arms.filter((arm) => arm !== "none" && mine.some((row) => row.arm === arm && web(row)));
  lines.push("| Task | " + shown.map(nameOf).join(" | ") + " |", "|---|" + shown.map(() => "---:").join("|") + "|");
  for (const task of [...new Set(mine.filter(web).map((row) => row.task))]) {
    lines.push("| " + task + " | " + shown.map((arm) => {
      const all = mine.filter((row) => row.arm === arm && row.task === task);
      const done = all.filter((row) => !row.failed);
      if (all.length === 0) return "";
      if (done.length === 0) return `failed ×${all.length}`;
      const added = floor !== null ? `, tool adds ${number(avg(done.map((row) => ({ t: adds(row) })), "t"))}` : "";
      return `${number(avg(done.map((row) => ({ t: total(row) })), "t"))} tokens${added}, $${avg(done, "cost").toFixed(4)}, ${avg(done, "seconds").toFixed(1)} s, ${avg(done, "turns").toFixed(1)} turns, ${done.filter((row) => row.right).length}/${all.length} right`;
    }).join(" | ") + " |");
  }
  // Consistency (round 3): how far a task's tokens move between runs of the same arm.
  const spread = (list) => {
    const values = list.map(total);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length - 1));
    return { mean, sd, min: Math.min(...values), max: Math.max(...values), cv: mean > 0 ? sd / mean : 0, n: values.length };
  };
  lines.push("", "Token consistency per task (all tokens of a run; mean ± standard deviation, min–max, coefficient of variation):", "");
  lines.push("| Task | " + shown.map(nameOf).join(" | ") + " |", "|---|" + shown.map(() => "---:").join("|") + "|");
  const cvs = {};
  for (const task of [...new Set(mine.filter(web).map((row) => row.task))]) {
    lines.push("| " + task + " | " + shown.map((arm) => {
      const done = mine.filter((row) => row.arm === arm && row.task === task && !row.failed);
      if (done.length < 2) return done.length === 1 ? `${number(total(done[0]))} (1 run)` : "";
      const one = spread(done);
      (cvs[arm] ??= []).push({ task, cv: one.cv });
      return `${number(one.mean)} ± ${number(one.sd)} (${number(one.min)}–${number(one.max)}, CV ${(one.cv * 100).toFixed(0)}%)`;
    }).join(" | ") + " |");
  }
  lines.push("");
  for (const arm of shown) {
    if (!cvs[arm]) continue;
    const worst = [...cvs[arm]].sort((a, b) => b.cv - a.cv)[0];
    lines.push(`${nameOf(arm)}: mean CV across tasks ${(cvs[arm].reduce((sum, one) => sum + one.cv, 0) / cvs[arm].length * 100).toFixed(0)}%, worst ${worst.task} ${(worst.cv * 100).toFixed(0)}%.`, "");
  }
  lines.push("", "| Setup | Runs | Right | Turns (avg) | All tokens | Tool adds | Cost | Seconds (avg) | Model s | Browse s |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  const sums = {};
  for (const arm of arms) {
    const all = mine.filter((row) => row.arm === arm && web(row));
    const done = all.filter((row) => !row.failed);
    if (all.length === 0 || arm === "none") continue;
    const tokens = done.reduce((sum, row) => sum + total(row), 0);
    const added = arm === "none" || floor === null ? null : done.reduce((sum, row) => sum + adds(row), 0);
    sums[arm] = { tokens, adds: added, cost: done.reduce((sum, row) => sum + row.cost, 0), right: done.filter((row) => row.right).length, seconds: avg(done, "seconds") };
    const browse = done.some((row) => row.browseSeconds !== null && row.browseSeconds !== undefined) ? avg(done, "browseSeconds").toFixed(1) : "";
    lines.push(`| ${nameOf(arm)} | ${all.length} | ${arm === "none" ? "—" : sums[arm].right} | ${avg(done, "turns").toFixed(1)} | ${number(tokens)} | ${added === null ? "" : number(added)} | $${sums[arm].cost.toFixed(3)} | ${sums[arm].seconds.toFixed(1)} | ${done.some((row) => row.modelSeconds) ? avg(done, "modelSeconds").toFixed(1) : ""} | ${browse} |`);
  }
  lines.push("");
  if (sums.browse) {
    for (const arm of ["browse-before", "screens", "alone", "playwright"]) {
      if (!sums[arm]) continue;
      const parts = [`${(sums[arm].tokens / sums.browse.tokens).toFixed(1)}× the tokens`, `${(sums[arm].cost / sums.browse.cost).toFixed(1)}× the dollars`, `${(sums[arm].seconds / sums.browse.seconds).toFixed(1)}× the seconds`];
      if (sums[arm].adds !== null && sums.browse.adds !== null && sums.browse.adds > 0) parts.push(`${(sums[arm].adds / sums.browse.adds).toFixed(1)}× the tokens the tool adds`);
      lines.push(`${nameOf(arm)}: ${parts.join(", ")} of Kadam browse; right answers ${sums[arm].right} against browse's ${sums.browse.right}.`, "");
    }
  }
}
lines.push("## Every run", "", "| Prompt | Setup | Task | Right | Turns | Input tokens | Output | Side models | Cost | Seconds | Model s | Browse s | Answer |", "|---|---|---|:-:|---:|---:|---:|---:|---:|---:|---:|---:|---|");
for (const row of rows) {
  lines.push(row.failed
    ? `| ${row.mode} | ${nameOf(row.arm)} | ${row.task} | no | | | | | | | | | failed: ${row.failed.replace(/\|/g, "/").slice(0, 100)} |`
    : `| ${row.mode} | ${nameOf(row.arm)} | ${row.task} | ${row.arm === "none" ? "—" : row.right ? "yes" : "no"} | ${row.turns} | ${number(row.input)} | ${number(row.output)} | ${number(row.side)} | $${row.cost.toFixed(4)} | ${Number(row.seconds).toFixed(1)} | ${row.modelSeconds ? row.modelSeconds.toFixed(1) : ""} | ${row.browseSeconds != null ? row.browseSeconds.toFixed(1) : ""} | ${row.answer.replace(/\|/g, "/")} |`);
}
lines.push("");
writeFileSync(join(HERE, "CLAUDE-AB.md"), lines.join("\n"));
console.log("wrote bench/CLAUDE-AB.md");
process.exit(0);
