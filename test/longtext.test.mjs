// D-66: long text. A cut says how much is missing, and every cut text can be had in full.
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
  session = new BrowseSession({ chrome, profile, headless: true, testSites: true });
});

after(async () => {
  if (skip) return;
  await session.close();
  await site.stop();
  removeProfile(profile);
});

test("a long field value is cut with a count in the first look, and read gives it whole", { skip }, async () => {
  const first = await run(`open ${site.origin}/delivery.html`);
  assert.match(first, /="Come to the side gate on Alder Lane, n[^"]*…\+\d+"/);
  assert.doesNotMatch(first, /HERON-4821/);
  assert.match(await run("read"), /="Come to the side gate[^"]*The gate code is HERON-4821\."/);
  const handle = /(f\d+) "Delivery instructions/.exec(first)[1];
  assert.match(await run(`read ${handle}`), /The gate code is HERON-4821\./);
});

test("typing a longer value than the short form is reported, and read confirms the end of it", { skip }, async () => {
  await run(`open ${site.origin}/delivery.html`);
  const long = "Ring the bell twice and leave it at the door. No onions please. ".repeat(12) + "END-OF-NOTE";
  const typed = await run(`type "Delivery instructions" "${long}"`);
  assert.match(typed, /…\+\d+/);
  const handle = /(f\d+) "Delivery instructions/.exec(typed)[1];
  // Over 500 characters: the whole page read cuts it with a count, the field read does not.
  assert.match(await run("read page"), /…\+\d+"/);
  assert.match(await run(`read ${handle}`), /END-OF-NOTE/);
});

test("a cut find line says how much is left, and read with a few of its words gives the whole comment", { skip }, async () => {
  await run(`open ${site.origin}/comments.html`);
  const found = await run('find "rougher than anyone admits"');
  assert.match(found, /…\+\d+"/);
  assert.doesNotMatch(found, /switch off the nightly rebuild/);
  const whole = await run('read "the first weeks were rougher"');
  assert.match(whole, /the text that says "the first weeks were rougher"/);
  const all = await run("read all");
  for (const advice of ["switch off the nightly rebuild", "pin the parser", "own disk", "worker count at six", "rollback plan", "measure before changing"]) assert.ok(all.includes(advice), advice);
});

test("a paragraph deep in a comment comes by its own words, and unknown words still list the headings", { skip }, async () => {
  await run(`open ${site.origin}/comments.html`);
  assert.match(await run('read "pin the parser to its older release"'), /So my one piece of advice is to pin the parser to its older release\./);
  assert.match(await run('read "no such words anywhere here"'), /no heading says/);
});

test("a long article: a part of 2,000 that names read all, and read all gives the rest at once", { skip }, async () => {
  await run(`open ${site.origin}/article.html`);
  const part = await run("read");
  assert.match(part, /\d+ more characters: read from 2000 \(read all from 2000: the rest at once\)/);
  assert.ok(part.length < 2400, String(part.length));
  const rest = await run("read all from 2000");
  assert.match(rest, /LANTERN-7390/);
  assert.doesNotMatch(rest, /more characters/);
  const all = await run("read all");
  for (const town of ["Brindlemoor", "Inchbracken", "LANTERN-7390"]) assert.ok(all.includes(town), town);
  assert.match(await run('read "What comes next" all'), /Inchbracken/);
});

test("a password is never read back, whole or not", { skip }, async () => {
  await run(`open ${site.origin}/account.html`);
  const shown = await run('click "Create an account"');
  const field = /(f\d+) "[^"]*[Pp]assword/.exec(shown);
  assert.ok(field, shown);
  // Typed with testSites on: a test password, on a local fixture only (D-61).
  await session.run(`type ${field[1]} "Test-pass-2027"`);
  for (const steps of ["read", `read ${field[1]}`, "read all"]) assert.doesNotMatch(await run(steps), /Test-pass-2027/);
});
