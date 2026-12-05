// D-68: the title link among many matches, and what browse does about a cover.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const skip = chrome === null ? "no Chrome installed" : false;
let site;
let profile;
let session;
const run = async (steps) => (await session.run(steps)).lines.join("\n");

before(async () => {
  if (skip) return;
  site = await serveFixtures();
  profile = tempProfile();
  session = new BrowseSession({ chrome, profile, headless: true });
});

after(async () => {
  if (skip) return;
  await session.close();
  await site.stop();
  removeProfile(profile);
});

test("among many links with one name, click takes the title link and says so", { skip }, async () => {
  const answer = await run(`open ${site.origin}/packages.html; click "tilt"`);
  assert.match(answer, /now at \S+\/pkg-tilt\.html "tilt"/);
  assert.match(answer, /took l\d+, the title link of 5 that say "tilt"/);
});

test("links with no title among them are listed with where each goes; buttons are never picked", { skip }, async () => {
  await run(`open ${site.origin}/packages.html`);
  const links = await run('click "Source"');
  assert.match(links, /several things say "Source": l\d+ [^,]*→ \/pkg-tilt\.html\?file=zip, l\d+ [^,]*→ \/pkg-tilt\.html\?file=notes/);
  assert.match(await run('click "Watch"'), /several things say "Watch"/);
});

test("a title link is not picked over a row the agent named", { skip }, async () => {
  const answer = await run(`open ${site.origin}/packages.html; click "tilt" in "Plans for shelves"`);
  assert.doesNotMatch(answer, /title link/);
});

test("the field's own suggestions over a link are closed, and the click goes through", { skip }, async () => {
  const answer = await run(`open ${site.origin}/covered.html; type "Search seeds" "beans"; press Enter; click "Scarlet runner"`);
  assert.match(answer, /closed the suggestions that covered l\d+/);
  assert.match(answer, /now at \S+\/seed\.html "Seed packet"/);
});

test("a banner over a link: browse says what it is and which button closes it, and does not press it", { skip }, async () => {
  await run(`open ${site.origin}/covered.html?cover=news`);
  const refused = await run('click "Scarlet runner"');
  assert.match(refused, /cannot click l\d+: it is covered by a banner "Our spring newsletter[^"]*"; (b\d+ |click )"Close newsletter" closes it/);
  const close = /(b\d+) "Close newsletter" closes/.exec(refused)?.[1] ?? '"Close newsletter"';
  assert.match(await run(`click ${close}; click "Scarlet runner"`), /now at \S+\/seed\.html/);
});

test("a consent box: only the button that refuses is named", { skip }, async () => {
  await run(`open ${site.origin}/covered.html?cover=consent`);
  const refused = await run('click "Scarlet runner"');
  assert.match(refused, /covered by a cookie or consent box "We use cookies[^"]*"; (b\d+ |click )"Reject all" closes it without accepting/);
  assert.doesNotMatch(refused, /"Accept all" closes|"Close" closes/);
});

test("terms with no way to refuse, and a human check: browse names no button and presses none", { skip }, async () => {
  await run(`open ${site.origin}/covered.html?cover=accept`);
  const terms = await run('click "Scarlet runner"');
  assert.match(terms, /does not accept terms or consent: ask the user to choose/);
  assert.doesNotMatch(terms, /closes it/);
  await run(`open ${site.origin}/covered.html?cover=human`);
  const human = await run('click "Scarlet runner"');
  assert.match(human, /covered by a human check[^\n]*ask the user/);
  assert.doesNotMatch(human, /closes it/);
});

test("a heading that says what the title says is still in the first look", { skip }, async () => {
  const first = await run(`open ${site.origin}/titled.html`);
  assert.match(first, /\n# Quiet Garden\n/);
  assert.match(first, /"This garden is kept for examples/);
});
