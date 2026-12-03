// D-59: `kadam-browse --attach`, tested against a separate Chrome with its own
// --user-data-dir, never the user's own. That Chrome writes DevToolsActivePort
// the same way Chrome does when remote debugging is turned on at
// chrome://inspect, and browse reaches it the same way: one browser socket.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { AttachedChrome } from "../dist/chrome.js";
import { BrowseServer } from "../dist/server.js";
import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const skip = chrome === null ? "no Chrome installed" : false;
let site;
let folder;
let home;
let child;
let session;
const text = (lines) => lines.join("\n");

/** Files the separate Chrome downloaded (its download folder is a temp folder). */
function downloaded() {
  return readdirSync(home, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile() && entry.name.startsWith("kadam-test")).map((entry) => entry.name);
}

/** Runs `expression` in the user's tab, over the test's own socket to it, as the user would by hand. */
async function inUserTab(expression) {
  const tab = (await pages()).find((target) => target.url.endsWith("/counts.html"));
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener("open", done, { once: true }));
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression } }));
  await new Promise((done) => socket.addEventListener("message", done, { once: true }));
  socket.close();
}

/** The separate Chrome's own tabs, from its /json list (the test's view, not browse's). */
async function pages() {
  const port = Number(readFileSync(join(folder, "DevToolsActivePort"), "utf8").split("\n")[0]);
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  return list.filter((target) => target.type === "page");
}

before(async () => {
  if (skip) return;
  site = await serveFixtures();
  folder = tempProfile();
  home = tempProfile();
  // "The user's Chrome", with one tab of theirs open. Its own download setting sends files to a temp folder
  // (a temp HOME would do it on Linux, but Chrome on macOS stalls without the real HOME).
  mkdirSync(join(folder, "Default"), { recursive: true });
  writeFileSync(join(folder, "Default", "Preferences"), JSON.stringify({ download: { default_directory: home, prompt_for_download: false, directory_upgrade: true } }));
  child = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${folder}`, "--no-first-run", "--no-default-browser-check", `${site.origin}/counts.html`], { stdio: "ignore" });
  for (let waited = 0; waited < 20000 && !existsSync(join(folder, "DevToolsActivePort")); waited += 100) await new Promise((done) => setTimeout(done, 100));
  await new Promise((done) => setTimeout(done, 500));
  session = new BrowseSession({ chrome, profile: folder, headless: false, attach: folder });
});

after(async () => {
  if (skip) return;
  session?.close();
  child?.kill();
  await site.stop();
  removeProfile(folder);
  removeProfile(home);
});

test("with no Chrome to attach to, it says which switch to turn on and uses nothing else", { skip }, async () => {
  const empty = tempProfile();
  const lonely = new BrowseSession({ chrome, profile: empty, headless: true, attach: empty });
  try {
    await assert.rejects(lonely.open("example.com"), (error) => {
      assert.match(error.message, /chrome:\/\/inspect\/#remote-debugging/);
      assert.match(error.message, /turn on remote debugging/);
      assert.match(error.message, /click Allow/);
      assert.match(error.message, /Nothing else was used instead/);
      return true;
    });
  } finally {
    lonely.close();
    removeProfile(empty);
  }
});

test("a DevToolsActivePort that points nowhere, or says nothing useful, gets the same help", { skip }, async () => {
  const stale = tempProfile();
  try {
    // A port nothing listens on: Chrome closed, but its file stayed.
    const server = createServer();
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address();
    await new Promise((done) => server.close(done));
    writeFileSync(join(stale, "DevToolsActivePort"), `${port}\n/devtools/browser/gone\n`);
    const started = Date.now();
    await assert.rejects(AttachedChrome.start(stale), /Chrome is not listening[^]*chrome:\/\/inspect\/#remote-debugging[^]*Nothing else was used instead/);
    assert.ok(Date.now() - started < 5000, "a refused connection fails at once, without waiting for Allow");
    writeFileSync(join(stale, "DevToolsActivePort"), "not a port\n");
    await assert.rejects(AttachedChrome.start(stale), /DevToolsActivePort says[^]*chrome:\/\/inspect\/#remote-debugging/);
  } finally {
    removeProfile(stale);
  }
});

test("while Chrome waits for the user to click Allow, browse waits, then says to click Allow", { skip }, async () => {
  const waiting = tempProfile();
  // Accepts the connection and never answers, as Chrome does while its Allow box is open.
  const sockets = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    writeFileSync(join(waiting, "DevToolsActivePort"), `${server.address().port}\n/devtools/browser/waiting\n`);
    await assert.rejects(AttachedChrome.start(waiting, 1), /did not let browse in within 1 seconds: click Allow[^]*Nothing else was used instead/);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((done) => server.close(done));
    removeProfile(waiting);
  }
});

test("through the MCP server too, a Chrome it cannot reach is an error naming the switch, and nothing is opened", { skip }, async () => {
  const empty = tempProfile();
  const server = new BrowseServer({ chrome, profile: empty, headless: true, attach: empty });
  try {
    const answer = await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "browse", arguments: { steps: "open example.com" } } });
    assert.equal(answer.result.isError, true);
    assert.match(answer.result.content[0].text, /chrome:\/\/inspect\/#remote-debugging/);
    assert.match(answer.result.content[0].text, /Nothing else was used instead/);
    assert.equal(existsSync(join(empty, "Default")), false, "no browser was started on that folder instead");
  } finally {
    server.close();
    removeProfile(empty);
  }
});

test("it works in its own tab and leaves the user's tabs alone", { skip }, async () => {
  const before = await pages();
  assert.equal(before.length, 1);
  const first = text(await session.open(site.origin));
  assert.match(first, /^browser: your own Chrome; browse works in its own tab/m);
  assert.match(first, /^# Fixture shop$/m);
  const after = await pages();
  assert.equal(after.length, 2, "browse opened one tab of its own");
  // The user's tab is where it was.
  assert.ok(after.some((target) => target.id === before[0].id && target.url.endsWith("/counts.html")));
  const tabs = text((await session.run("tabs")).lines);
  assert.match(tabs, /^1\* "Fixture shop"/m);
  assert.doesNotMatch(tabs, /Tracker/);
  assert.match(tabs, /\(1 tabs of yours are left alone; tab "words" uses one you name\)/);
});

test("the refusals hold in the user's Chrome", { skip }, async () => {
  await session.run("click l3");
  const { lines, failed } = await session.run('type "Password" "secret"');
  assert.equal(failed, true);
  assert.match(text(lines), /it is a password field/);
  assert.match(text((await session.run('type "Card number" "4242424242424242"')).lines), /it is a payment field/);
});

test("downloads are refused in browse's tab, and only there: the user's own downloads still work", { skip }, async () => {
  await session.run(`open ${site.origin}/downloads.html`);
  const { lines } = await session.run('click "Get the file"; wait 1');
  assert.match(text(lines), /a download of "kadam-test.txt" was refused/);
  assert.deepEqual(downloaded(), [], "nothing was saved from browse's tab");
  await inUserTab(`(() => { const a = document.createElement("a"); a.href = "data:text/plain,mine"; a.download = "kadam-test-mine.txt"; document.body.append(a); a.click(); })()`);
  for (let waited = 0; waited < 5000 && downloaded().length === 0; waited += 100) await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(downloaded(), ["kadam-test-mine.txt"], "the user's own download went through while browse was attached");
});

test("a link that opens a new tab from browse's tab is followed, and that tab is browse's", { skip }, async () => {
  const opened = text((await session.run('click "Shop in a new tab"')).lines);
  assert.match(opened, /opened a new tab \(2 tabs; tabs lists them\)/);
  assert.match(opened, /"Fixture shop"/);
  const tabs = text((await session.run("tabs")).lines);
  assert.match(tabs, /^\d\* "Fixture shop"/m);
  assert.match(tabs, /^\d "Files"/m);
  assert.match(tabs, /\(1 tabs of yours are left alone/);
  const shop = /^(\d)\* "Fixture shop"/m.exec(tabs)[1];
  assert.match(text((await session.run(`close tab ${shop}`)).lines), /^1\* "Files"/m);
  assert.equal((await pages()).length, 2, "browse closed only the tab it opened");
});

test("a CAPTCHA is reported, not solved, in the user's Chrome too", { skip }, async () => {
  const lines = text((await session.run('click "Check page"')).lines);
  assert.match(lines, /captcha: this page asks for a human check; Kadam browse does not solve them/);
});

test("a tab of the user's is used only when named, and closing browse leaves Chrome open", { skip }, async () => {
  assert.match(text((await session.run('tab "nothing like this"')).lines), /none of your tabs says "nothing like this"/);
  const named = text((await session.run('tab "Tracker"')).lines);
  assert.match(named, /now using your tab "Tracker"/);
  assert.match(named, /"Open 128"/);
  // Named, it is used, but browse does not close it.
  const listed = text((await session.run("tabs")).lines);
  const mine = /^(\d)\*? "Tracker"/m.exec(listed)?.[1];
  assert.ok(mine !== undefined, listed);
  assert.match(text((await session.run(`close tab ${mine}`)).lines), /is your own tab; browse closes only tabs it opened/);
  session.close();
  session = null;
  await new Promise((done) => setTimeout(done, 300));
  const left = await pages();
  assert.equal(left.length, 2, "both tabs are still open");
  assert.equal(child.exitCode, null, "the user's Chrome is still running");
});
