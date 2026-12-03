// D-57: a headless Chrome on the local fixture site: outline, handles, steps
// and the safety refusals. Skipped when no Chrome is installed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const skip = chrome === null ? "no Chrome installed" : false;
let site;
let profile;
let session;

before(async () => {
  if (skip) return;
  site = await serveFixtures();
  profile = tempProfile();
  session = new BrowseSession({ chrome, profile, headless: true });
});

after(async () => {
  if (skip) return;
  session.close();
  await site.stop();
  removeProfile(profile);
});

const text = (lines) => lines.join("\n");

test("the first look is short; outline, read and find give the rest", { skip }, async () => {
  const first = text(await session.open(site.origin));
  assert.match(first, /^page "Fixture shop" http:\/\/127\.0\.0\.1:\d+\//);
  assert.match(first, /^search: f1 "Search the shop" b1 "Search"$/m);
  assert.match(first, /^# Fixture shop$/m);
  assert.match(first, /^## "Products" "Actions"$/m);
  assert.match(first, /^parts: nav "Site" 3, footer 1, aside "More" 8$/m);
  assert.ok(first.length < 400, `${first.length} characters`);
  // The full outline folds repeats and side columns.
  const outline = text((await session.run("outline")).lines);
  assert.match(outline, /nav "Site": l1 "Home" l2 "Docs" l3 "Sign up"/);
  assert.match(outline, /l4 "Product 1" l5 "Product 2" l6 "Product 3" \+17 more like it/);
  assert.match(outline, /b5 "icon close"/);
  assert.match(outline, /aside "More": l25 "Topic 1" l26 "Topic 2" l27 "Topic 3" l28 "Topic 4"\n {2}\+4 more in aside "More"; read aside "More" lists them/);
  assert.doesNotMatch(outline, /Topic 5|Dark mode/);
  const more = text((await session.run('read aside "More"')).lines);
  assert.match(more, /^aside "More": l25 "Topic 1".* l32 "Topic 8"$/m);
});

test("typing and pressing Enter say only what changed", { skip }, async () => {
  const { lines, failed } = await session.run('type f1 "shoes"; press Enter');
  assert.equal(failed, false);
  assert.deepEqual(lines, ['> type f1 "shoes"', 'f1: ="shoes"', "> press Enter", 'says: "Found 3 results for shoes"']);
});

test("a renamed button, a dialog, and a confirm box", { skip }, async () => {
  let result = text((await session.run('click "Click me"')).lines);
  assert.match(result, /b2 "Clicked 1 times": now says "Clicked 1 times"/);
  assert.doesNotMatch(result, /went away/);
  result = text((await session.run('click b3; click "Dark mode"; click "Done"')).lines);
  assert.match(result, /dialog d1 "Settings" opened \(it covers the page\): c1 "Dark mode" b6 "Done"/);
  assert.match(result, /c1 "Dark mode": checked/);
  assert.match(result, /dialog d1 closed/);
  result = text((await session.run('click "Delete all"')).lines);
  assert.match(result, /new text: "Kept"/);
  assert.match(result, /cancelled/);
  result = text((await session.run('accept; click "Delete all"')).lines);
  assert.match(result, /new text: "Deleted"/);
});

test("handles stay the same on the next page; find groups repeats", { skip }, async () => {
  const result = text((await session.run("click l2")).lines);
  assert.match(result, /now at http:\/\/127\.0\.0\.1:\d+\/docs\.html "Fixture docs"/);
  // Said once, not twice.
  assert.doesNotMatch(result, /^page /m);
  assert.match(result, /^## "Install" "Use"/m);
  assert.match(text((await session.run("outline")).lines), /t1 "Mac" \[selected\] t2 "Windows"/);
  const copies = text((await session.run('find "Copy"')).lines);
  assert.match(copies, /"Copy": b\d+ under "Example 1", b\d+ under "Example 2",/);
  assert.equal(copies.split("\n").length, 1, copies); // one step: no echo of it
  const found = text((await session.run('find "running text"')).lines);
  assert.match(found, /^text "It has a link in running text that is long enough to count as prose inside it\." under "Docs"$/m);
  assert.match(text((await session.run("read Install")).lines), /Run the installer/);
});

test("a whole task in one call: act, then find on the new page", { skip }, async () => {
  const { lines, failed } = await session.run(`open ${site.origin}; click "Docs"; find "installer"`);
  assert.equal(failed, false);
  const result = text(lines);
  assert.match(result, /text "Run the installer and wait until it says done\." under "Install"/);
  // find answered, so no outline of the new page.
  assert.doesNotMatch(result, /^## /m);
});

test("it will not type passwords or card numbers", { skip }, async () => {
  await session.run("click l3");
  let { lines, failed } = await session.run('type "Email" "a@b.co"; type "Password" "secret"; click "Create account"');
  assert.equal(failed, true);
  assert.match(text(lines), /will not type into f\d+: it is a password field\. Ask the user/);
  // The step after the refusal did not run.
  assert.doesNotMatch(text(lines), /Create account/);
  ({ lines, failed } = await session.run('type "Card number" "4242424242424242"'));
  assert.equal(failed, true);
  assert.match(text(lines), /it is a payment field/);
  const read = text((await session.run("read")).lines);
  assert.doesNotMatch(read, /secret|4242/);
});

test("select, check and submit a form", { skip }, async () => {
  const result = text((await session.run('select "Plan" "Pro"; click "I agree"; click "Create account"')).lines);
  assert.match(result, /s1 "Plan": ="Pro"/);
  assert.match(result, /c\d+ "I agree": checked/);
  assert.match(result, /says: "Thanks for signing up"/);
});

test("a missing target fails and stops the steps", { skip }, async () => {
  const { lines, failed } = await session.run('click "No such button"; click "Create account"');
  assert.equal(failed, true);
  assert.equal(lines.filter((line) => line.startsWith("> ")).length, 1);
});

test("a CAPTCHA is reported, not solved", { skip }, async () => {
  const outline = text(await session.open(`${site.origin}/captcha.html`));
  assert.match(outline, /captcha: this page asks for a human check; Kadam browse does not solve them/);
});

test("back goes to the page before", { skip }, async () => {
  const result = text((await session.run("back")).lines);
  assert.match(result, /form\.html/);
});

test("frames: from the same site listed, from another site entered", { skip }, async () => {
  const first = text(await session.open(`${site.origin}/frames.html`));
  assert.match(first, /fields: f\d+ "Note"/);
  assert.match(first, /frame "Map" from localhost:\d+: f\d+ "Note" b\d+ "Post"/);
  const other = /frame "Map" from localhost:\d+: (f\d+) "Note" (b\d+) "Post"/.exec(first);
  const result = text((await session.run(`type ${other[1]} "from afar"; click ${other[2]}`)).lines);
  assert.match(result, /says: "Posted: from afar"/);
  const found = text((await session.run('find "hello"')).lines);
  assert.match(found, /text "The inner frame says hello to whoever reads it\." under "Inner form"/);
});

test("a div with a click listener is a thing to click; click at uses the picture", { skip }, async () => {
  const outline = text((await session.run("outline")).lines);
  assert.match(outline, /x\d+ "Save draft"/);
  assert.match(text((await session.run('click "Save draft"')).lines), /new text: "Saved"/);
  const look = await session.run("look");
  assert.match(look.lines.join("\n"), /a picture of the window, \d+ by \d+px; click at x y uses its pixels/);
  assert.equal(look.images.length, 1);
  const where = await session.run("read page");
  assert.match(text(where.lines), /No click yet/);
});

test("text the page changes by itself is not said as the agent's change", { skip }, async () => {
  await session.open(`${site.origin}/frames.html?live`);
  const result = text((await session.run('click "Save draft"')).lines);
  assert.match(result, /new text: "Saved"/);
  assert.doesNotMatch(result, /Ticks/);
});


test("whole titles in the main list; rows tell same-named things apart; read drops empty cells", { skip }, async () => {
  const first = text(await session.open(`${site.origin}/rows.html`));
  // A short title keeps its place in the list.
  assert.match(first, /list \(6\): l\d+ "A very long story title that goes on well past forty characters and then keeps going on" l\d+ "GPU Canvas" l\d+ "Third story/);
  const added = text((await session.run('type "buy milk"; press Enter; type "walk the dog"; press Enter')).lines);
  assert.match(added, /appeared: c\d+ "Toggle" in "buy milk"/);
  assert.match(added, /appeared: c\d+ "Toggle" in "walk the dog"/);
  assert.doesNotMatch(added, /new text: "walk the dog"/);
  const page = text((await session.run("read")).lines);
  assert.match(page, /^1\. \| A very long story title/m);
  assert.doesNotMatch(page, /\|\s*$/m);
  assert.doesNotMatch(page, /Print this page/);
  assert.match(page, /walk the dog\n\(beside the text:\)\nFacts box/);
  assert.match(page, /^7\. Seventh story/m);
  assert.match(page, /Price \(excl\. tax\) \| £53\.74\n# Layout column title/);
  const outline = text((await session.run("outline")).lines);
  assert.match(outline, /c\d+ "Toggle" in "buy milk" c\d+ "Toggle" in "walk the dog"/);
  // A handle given out in the same call is a guess when several things of its kind are here.
  const fresh = /appeared: (c\d+) "Toggle" in "feed the cat"/.exec(text((await session.run('type "feed the cat"; press Enter')).lines))[1];
  const next = "c" + (Number(fresh.slice(1)) + 1);
  const guess = await session.run(`type "pet the dog"; press Enter; click ${next}`);
  assert.equal(guess.failed, true, text(guess.lines));
  assert.match(text(guess.lines), new RegExp(`several things are c…, and ${next} was not shown before this call: c\\d+ "Toggle" in "buy milk"`));
  assert.match(text((await session.run(`click ${fresh}`)).lines), new RegExp(`^${fresh}: checked$`, "m"));
  assert.match(text((await session.run('click the checkbox for "walk the dog"')).lines), /c\d+ "Toggle" in "walk the dog": checked/);
  assert.match(text((await session.run('click the button for "walk the dog"')).lines), /nothing here is a button in a row that says "walk the dog"/);
  // A word matches with or without its last "s".
  assert.match(text((await session.run('find "stories"')).lines), /"Fifth story, a short-ish one"/);
  assert.match(text((await session.run('find "price"')).lines), /text "Price \(excl\. tax\) \| £53\.74"/);
  // No thing says every word: the things that say some of them.
  assert.match(text((await session.run('find "toggle cats"')).lines), /"Toggle": c\d+ in "buy milk"/);
});

test("type with no field: the only text field, or say which when there are several", { skip }, async () => {
  await session.open(`${site.origin}/form.html`);
  assert.match(text((await session.run('type "x"')).lines), /several fields; say which: f\d+ "/);
});

test("the first look keeps short counts; wait for says what the page says when it gives up", { skip }, async () => {
  const first = text(await session.open(site.origin + "/counts.html"));
  assert.match(first, /^top: .*"Open 128".*"Closed 4,512"/m);
  const result = text((await session.run('wait for "Hello World" 1')).lines);
  assert.match(result, /cannot find "Hello World": after 1 seconds nothing on the page says it/);
  assert.match(result, /the page says now:\n[^]*Waiting for the server to answer/);
});

test("a page is read once its text is there, not when its pictures have come", { skip }, async () => {
  const started = Date.now();
  const first = text(await session.open(`${site.origin}/slow-picture.html`));
  const took = Date.now() - started;
  assert.match(first, /# Gallery/);
  // The picture takes 4 seconds; the page's words do not wait for it.
  assert.ok(took < 2500, `took ${took} ms`);
  assert.ok(session.timings.settle === undefined || session.timings.settle < 2500);
});

test("each call says where its time went", { skip }, async () => {
  await session.run(`open ${site.origin}/form.html`);
  const timings = session.timings;
  assert.ok(timings.navigate >= 0 && timings.settle >= 0 && timings.outline >= 0, JSON.stringify(timings));
  await session.run("tabs");
  assert.equal(session.timings.navigate, undefined, "timings are per call");
});
