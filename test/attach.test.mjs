// D-59: `kadam-browse --attach`, tested against a separate Chrome with its own
// --user-data-dir, never the user's own. That Chrome writes DevToolsActivePort
// the same way Chrome does when remote debugging is turned on at
// chrome://inspect, and browse reaches it the same way: one browser socket.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const skip = chrome === null ? "no Chrome installed" : false;
let site;
let folder;
let child;
let session;
const text = (lines) => lines.join("\n");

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
  // "The user's Chrome", with one tab of theirs open.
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

test("a tab of the user's is used only when named, and closing browse leaves Chrome open", { skip }, async () => {
  assert.match(text((await session.run('tab "nothing like this"')).lines), /none of your tabs says "nothing like this"/);
  const named = text((await session.run('tab "Tracker"')).lines);
  assert.match(named, /now using your tab "Tracker"/);
  assert.match(named, /"Open 128"/);
  session.close();
  session = null;
  await new Promise((done) => setTimeout(done, 300));
  const left = await pages();
  assert.equal(left.length, 2, "both tabs are still open");
  assert.equal(child.exitCode, null, "the user's Chrome is still running");
});
