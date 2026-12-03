// D-60: everything Playwright's MCP does, done with browse steps on local pages,
// and what the server received checked where a form is sent. One test per
// action in the README's parity table.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const skip = chrome === null ? "no Chrome installed" : false;
let site;
let profile;
let session;
let files;
const text = (lines) => lines.join("\n");
const run = async (steps) => {
  const result = await session.run(steps);
  return { said: text(result.lines), failed: result.failed, images: result.images };
};

before(async () => {
  if (skip) return;
  site = await serveFixtures();
  profile = tempProfile();
  session = new BrowseSession({ chrome, profile, headless: true });
  files = mkdtempSync(join(tmpdir(), "kadam-files-"));
  writeFileSync(join(files, "cv.txt"), "Ada Lovelace, analyst\n");
  writeFileSync(join(files, "id_rsa"), "not really a key\n");
});

after(async () => {
  if (skip) return;
  session.close();
  await site.stop();
  removeProfile(profile);
  removeProfile(files);
});

test("navigate: open a page", { skip }, async () => {
  const { said } = await run(`open ${site.origin}/contact.html`);
  assert.match(said, /# Contact us/);
});

test("fill a form, select, check, click: the contact form reaches the server", { skip }, async () => {
  const { said, failed } = await run('type "Name" "Ada Lovelace"; type "Email" "ada@example.com"; select "Topic" "Support"; type "Message" "The printer is out of paper."; check "Send me the newsletter"; click "Send"');
  assert.equal(failed, false, said);
  assert.match(said, /Thanks, Ada Lovelace/);
  assert.deepEqual(site.received.at(-1).fields, { name: "Ada Lovelace", email: "ada@example.com", topic: "Support", message: "The printer is out of paper.", subscribe: "yes" });
});

test("type replaces what a field held, and press sends keys", { skip }, async () => {
  await run(`open ${site.origin}/contact.html`);
  await run('type "Name" "Someone else"; type "Name" "Grace Hopper"; type "Email" "grace@example.com"; type "Message" "Hello"');
  // Tab moves to the next field: what is typed there lands in Message's neighbour, not Message.
  const { said } = await run('click "Email"; press Tab; press Tab');
  assert.doesNotMatch(said, /Thanks/);
  const sent = await run('click "Send"');
  assert.match(sent.said, /Thanks, Grace Hopper/);
  assert.equal(site.received.at(-1).fields.name, "Grace Hopper");
  assert.equal(site.received.at(-1).fields.subscribe, undefined, "the newsletter box stayed unchecked");
});

test("a multi-step signup with a file upload, its checks and Back", { skip }, async () => {
  await run(`open ${site.origin}/signup.html`);
  // The form refuses to go on without an email.
  let step = await run('type "Full name" "Ada Lovelace"; click "Next"');
  assert.match(step.said, /Please give your name and email/);
  step = await run('type "Email" "ada@example.com"; click "Next"');
  assert.match(step.said, /Step 2 of 3/);
  step = await run('click "Pro"; select "Country" "Kenya"; click "Next"');
  assert.match(step.said, /agree to the terms/);
  // Back keeps what was typed.
  step = await run('click "Back"; click "Next"; check "I agree to the terms"; click "Next"');
  assert.match(step.said, /Step 3 of 3/);
  step = await run(`upload "${join(files, "cv.txt")}"; type "About you" "Analyst."; click "Create account"; wait for "Welcome"`);
  assert.equal(step.failed, false, step.said);
  assert.match(step.said, /chose "cv\.txt"/);
  assert.match(step.said, /Welcome, Ada Lovelace! Your account is ready\./);
  const got = site.received.at(-1);
  assert.deepEqual({ ...got.fields }, { name: "Ada Lovelace", email: "ada@example.com", plan: "pro", country: "Kenya", terms: "agreed", about: "Analyst." });
  assert.equal(got.files.cv.filename, "cv.txt");
  assert.match(got.files.cv.start, /Ada Lovelace, analyst/);
});

test("the ways agents write form steps: type into a select, the field after the words, upload to a field", { skip }, async () => {
  await run(`open ${site.origin}/contact.html`);
  // Typing into a select picks the option; it never lands in another field.
  const { said, failed } = await run('type "Ada Lovelace" into "Name"; type "ada@example.com" in "Email"; type "Topic" "Sales"; select "Support" in "Topic"; type "Message" "Hi"; click "Send"');
  assert.equal(failed, false, said);
  assert.deepEqual(site.received.at(-1).fields, { name: "Ada Lovelace", email: "ada@example.com", topic: "Support", message: "Hi" });
  await run(`open ${site.origin}/signup.html`);
  await run('type "Full name" "Ada"; type "Email" "a@example.com"; click "Next"; check "I agree to the terms"; click "Next"');
  const up = await run(`upload ${join(files, "cv.txt")} to file input`);
  assert.equal(up.failed, false, up.said);
  assert.match(up.said, /chose "cv\.txt"/);
});

test("upload: only a whole path, never a key, a secret or a hidden file", { skip }, async () => {
  await run(`open ${site.origin}/signup.html`);
  let step = await run('upload "cv.txt"');
  assert.equal(step.failed, true);
  assert.match(step.said, /give the whole path/);
  step = await run(`upload "${join(files, "id_rsa")}"`);
  assert.match(step.said, /will not upload .*a key, a secret or a hidden file/);
  step = await run(`upload "${join(files, ".env")}"`);
  assert.match(step.said, /will not upload/);
  step = await run(`upload "${join(files, "nothing.pdf")}"`);
  assert.match(step.said, /there is no such file/);
});

test("hover shows a menu", { skip }, async () => {
  await run(`open ${site.origin}/actions.html`);
  const { said } = await run('hover "Products"');
  assert.match(said, /"Laptops"/);
});

test("double click and right click", { skip }, async () => {
  assert.match((await run('double click "Open twice"')).said, /opened twice/);
  assert.match((await run('right click "A row with a menu"')).said, /row menu opened/);
});

test("drag and drop", { skip }, async () => {
  const { said, failed } = await run('drag "Write report" to "Done"');
  assert.equal(failed, false, said);
  assert.match(said, /Write report is in Done/);
});

test("dialogs: cancel by default, accept, answer a prompt", { skip }, async () => {
  assert.match((await run('click "Delete account"')).said, /(cancelled[^]*kept the account|kept the account[^]*cancelled)/);
  assert.match((await run('accept; click "Delete account"')).said, /account deleted/);
  assert.match((await run('accept "Grace"; click "Say your name"')).said, /Hello, Grace/);
});

test("press a key in a field", { skip }, async () => {
  assert.match((await run('click "Shortcut box"; press Escape')).said, /Escape pressed/);
});

test("console messages", { skip }, async () => {
  await run('click "Write to the console"');
  const { said } = await run("console");
  assert.match(said, /error: could not reach the printer/);
  assert.match(said, /log: saved draft 3/);
});

test("network requests", { skip }, async () => {
  assert.match((await run('click "Ping the server"')).said, /pong/);
  const { said } = await run("requests");
  assert.match(said, /GET http:\/\/127\.0\.0\.1:\d+\/actions\.html -> 200/);
  assert.match(said, /GET http:\/\/127\.0\.0\.1:\d+\/api\/ping -> 200/);
});

test("wait for words, and for words to go", { skip }, async () => {
  const { said } = await run('click "Load the report"; wait for "Loading" gone');
  assert.match(said, /the page no longer says "Loading"/);
  assert.match(said, /Report: 42 rows/);
});

test("resize, and back to the window's own size", { skip }, async () => {
  assert.match((await run("resize 400 700")).said, /the page is now 400 by 700[^]*400/);
  assert.match((await run("resize")).said, /back to its own/);
});

test("screenshot", { skip }, async () => {
  const { images } = await run("look");
  assert.equal(images.length, 1);
  assert.ok(images[0].width > 100);
});

test("tabs: a link that opens a new tab, list, switch, close; back", { skip }, async () => {
  assert.match((await run('click "Docs in a new tab"')).said, /opened a new tab/);
  const tabs = (await run("tabs")).said;
  assert.match(tabs, /"Fixture docs"/);
  assert.match(tabs, /"Actions"/);
  assert.match((await run("tab 2")).said, /switched to tab 2/);
  await run("close tab 1");
  assert.equal((await run("tabs")).said.split("\n").length, 1);
  await run(`open ${site.origin}/actions.html`);
  await run('click "Docs here"');
  assert.match((await run("back")).said, /actions\.html/);
});
