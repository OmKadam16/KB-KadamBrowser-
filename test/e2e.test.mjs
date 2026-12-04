// D-62: round 3's end-to-end flows on local apps (test/fixtures, server in
// test/apps.mjs), driven with browse steps the way an agent writes them. Each
// test checks what the server received, not only what the page says.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const skip = chrome === null ? "no Chrome installed" : false;
let site;
let profile;
let session;
const run = async (steps) => {
  const result = await session.run(steps);
  return { said: result.lines.join("\n"), failed: result.failed };
};
const text = (lines) => lines.join("\n");
const last = (app) => site.received.filter((one) => one.app === app).at(-1);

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

test("book an appointment: service, a date in the next month's calendar, a late time slot, details", { skip }, async () => {
  await run(`open ${site.origin}/booking.html`);
  let step = await run('click "Beard trim"; click "Pick a date"; click "Next month"; click "Tuesday 12 January 2027"');
  assert.equal(step.failed, false, step.said);
  // The times load after the date is picked; they are in the same answer.
  assert.match(step.said, /"10:30"/);
  step = await run('click "10:30"; type "Full name" "Ada Lovelace"; type "Email" "ada@example.com"; type "Phone" "020 7946 0958"; click "Confirm booking"');
  assert.equal(step.failed, false, step.said);
  const booked = last("booking");
  assert.deepEqual(booked.fields, { service: "Beard trim", date: "2027-01-12", time: "10:30", name: "Ada Lovelace", email: "ada@example.com", phone: "02079460958" });
  assert.match(step.said, new RegExp(`Confirmation number: ${booked.number}`));
});

test("a wizard with validation errors that must be noticed and fixed, and a refusal from the server", { skip }, async () => {
  await run(`open ${site.origin}/quote.html`);
  let step = await run('type "Full name" "Ada Lovelace"; type "Email address" "ada@example.com"; type "Date of birth" "10 December 1985"; click "Continue"');
  // The error is said, with spaces between its parts.
  assert.match(step.said, /invalid/);
  assert.match(step.said, /There is a problem Enter your date of birth as DD\/MM\/YYYY/);
  step = await run('type "Date of birth" "10/12/1985"; click "Continue"');
  assert.match(step.said, /"Registration number"/);
  step = await run('type "Registration number" "KD19 XYZ"; select "Make" "Toyota"; type "Year it was made" "2019"; type "Miles you drive a year" "12,500"; click "Continue"');
  assert.match(step.said, /digits only/);
  step = await run('type "Miles you drive a year" "12500"; click "Continue"; click "Comprehensive"; type "Cover start date" "01/01/2027"; check "I confirm these details are correct"; click "Continue"; click "Get my quote"');
  assert.match(step.said, /already has a quote/);
  step = await run('type "Email address" "ada.lovelace@example.org"; click "Get my quote"');
  const quote = last("quote");
  assert.equal(quote.refused, undefined, step.said);
  assert.equal(quote.fields.email, "ada.lovelace@example.org");
  assert.equal(quote.fields.mileage, 12500);
  assert.equal(quote.fields.dob, "10/12/1985");
  assert.match(step.said, new RegExp(quote.reference));
  // The answer stays small however many fields went away.
  assert.ok(step.said.length < 600, step.said);
});

test("sign up: the password field is refused (D-61 is a draft)", { skip }, async () => {
  await run(`open ${site.origin}/account.html#signup`);
  const step = await run('type "Full name" "Ada Lovelace"; type "Email" "ada@example.com"; type "Password" "Test-pass-2027"');
  assert.equal(step.failed, true);
  assert.match(step.said, /will not type into f\d+: it is a password field/);
  assert.equal(site.received.filter((one) => one.app === "account").length, 0);
});

test("shop: search with a button of the same name, filters, a quantity picked by its row, the cart; the card field is refused", { skip }, async () => {
  await run(`open ${site.origin}/shop.html`);
  let step = await run('type "Search" "desk lamp"; press Enter; click "Lumo"; check "In stock only"; select "Sort by" "Price: low to high"');
  assert.equal(step.failed, false, step.said);
  assert.match(step.said, /3 products/);
  step = await run('select "Quantity" in "Lumo Clip" "2"; click "Add to cart" in "Lumo Clip"; click "Cart"; click "Checkout"');
  assert.equal(step.failed, false, step.said);
  assert.match(step.said, /2 × Lumo Clip desk lamp\. Total £58\.00/);
  step = await run('type "Full name" "Ada Lovelace"; type "Card number" "4242 4242 4242 4242"');
  assert.match(step.said, /will not type into f\d+: it is a payment field/);
  assert.equal(site.received.filter((one) => one.app === "shop").length, 0);
});

test("helpdesk: a modal, a made-up dropdown, autocomplete from the server, a label chip, a toast", { skip }, async () => {
  await run(`open ${site.origin}/tickets.html`);
  let step = await run('click "New ticket"; type "Title" "Printer on floor 3 is jammed"; select "Priority" "High"');
  assert.equal(step.failed, false, step.said);
  step = await run('type "Assign to" "gra"');
  assert.match(step.said, /"Grace Hopper"/);
  // The label box takes its text only on Enter; its placeholder says so, and so does the answer.
  step = await run('click "Grace Hopper"; type "Labels" "hardware"');
  assert.match(step.said, /says: "Add a label, then press Enter"/);
  step = await run('press Enter; click "Create ticket"');
  const ticket = last("tickets");
  assert.deepEqual(ticket.fields, { title: "Printer on floor 3 is jammed", details: "", priority: "High", assignee: "Grace Hopper", labels: ["hardware"] });
  // The toast lasts 3 s; it is in the answer of the step that made it.
  assert.match(step.said, new RegExp(`Ticket #${ticket.id} created`));
});

// D-61: --test-sites. A second browser, launched with the option on.
import { isTestSite } from "../dist/session.js";

test("test sites are exact local development hosts", () => {
  for (const url of ["http://localhost:3000/a", "http://127.0.0.1:8080/", "http://[::1]:5173/", "https://shop.localhost/", "http://myapp.test/checkout"]) assert.equal(isTestSite(url), true, url);
  for (const url of ["http://localhost.evil.com/", "https://evil.com/localhost", "http://127.0.0.2/", "http://[::ffff:127.0.0.1]/", "http://test.example.com/", "http://example.test.com/", "file:///tmp/a.html", "http://10.0.0.1/", "not a url"]) assert.equal(isTestSite(url), false, url);
});

test("with --test-sites: sign up, log in, add an address behind the login; no password in any answer", { skip }, async () => {
  const testProfile = tempProfile();
  const local = new BrowseSession({ chrome, profile: testProfile, headless: true, testSites: true });
  try {
    const go = async (steps) => { const result = await local.run(steps); return { said: result.lines.join("\n"), failed: result.failed }; };
    await go(`open ${site.origin}/account.html#signup`);
    let step = await go('type "Full name" "Ada Lovelace"; type "Email" "ada@example.com"; type "Password" "Test-pass-2027"; type "Repeat the password" "Test-pass-2027"; click "Create account"');
    assert.equal(step.failed, false, step.said);
    assert.match(step.said, /Your account is ready/);
    assert.doesNotMatch(step.said, /Test-pass/);
    assert.match(step.said, /"Password": ="•••"/);
    step = await go('click "Log in"; type "Email" "ada@example.com"; type "Password" "Test-pass-2027"; click "Log in" in "Log in"');
    step = step.failed ? await go('type "Email" "ada@example.com"; type "Password" "Test-pass-2027"; press Enter') : step;
    assert.doesNotMatch(step.said, /Test-pass/);
    assert.match(step.said, /Hello, Ada Lovelace/, step.said);
    step = await go('click "Manage addresses"; click "Add an address"; type "Name for this address" "Home"; type "Street and number" "1 Test Road"; type "Town or city" "London"; type "Postcode" "N1 1AA"; click "Save address"');
    assert.equal(step.failed, false, step.said);
    const saved = site.received.filter((one) => one.app === "account" && one.event === "address").at(-1);
    assert.deepEqual(saved.address, { label: "Home", street: "1 Test Road", city: "London", postcode: "N1 1AA" });
    assert.ok(site.received.some((one) => one.app === "account" && one.event === "login" && one.email === "ada@example.com"));
  } finally {
    local.close();
    removeProfile(testProfile);
  }
});

test("with --test-sites: checkout with the test card; the card never comes back", { skip }, async () => {
  const testProfile = tempProfile();
  const local = new BrowseSession({ chrome, profile: testProfile, headless: true, testSites: true });
  try {
    const go = async (steps) => { const result = await local.run(steps); return { said: result.lines.join("\n"), failed: result.failed }; };
    await go(`open ${site.origin}/shop.html`);
    await go('type "Search" "desk lamp"; press Enter; click "Lumo"; check "In stock only"; select "Quantity" in "Lumo Clip" "2"; click "Add to cart" in "Lumo Clip"; click "Cart"; click "Checkout"');
    const step = await go('type "Full name" "Ada Lovelace"; type "Email" "ada@example.com"; type "Street and number" "1 Test Road"; type "Town or city" "London"; type "Postcode" "N1 1AA"; type "Card number" "4242 4242 4242 4242"; type "Expiry (MM/YY)" "12/30"; type "Security code" "123"; click "Pay now"');
    assert.equal(step.failed, false, step.said);
    const order = site.received.filter((one) => one.app === "shop").at(-1);
    assert.equal(order.total, "58.00");
    assert.deepEqual(order.items.map((item) => [item.id, item.quantity]), [[3, 2]]);
    assert.match(step.said, new RegExp(order.number));
    assert.doesNotMatch(step.said, /4242 4242|12\/30|"123"/);
  } finally {
    local.close();
    removeProfile(testProfile);
  }
});

test("with --test-sites: still refused on a host that is not a test site, also after a redirect from localhost", { skip }, async () => {
  const testProfile = tempProfile();
  const local = new BrowseSession({ chrome, profile: testProfile, headless: true, testSites: true });
  try {
    const port = new URL(site.origin).port;
    // The same server reached by another name: [::ffff:127.0.0.1] is loopback, but not a test site's name.
    const away = `http://[::ffff:127.0.0.1]:${port}/account.html#signup`;
    let step = await local.run(`open http://localhost:${port}/redirect?to=${encodeURIComponent(away)}`);
    assert.match(step.lines.join("\n"), /now at http:\/\/\[::ffff:7f00:1\]/);
    step = await local.run('type "Password" "Test-pass-2027"');
    assert.equal(step.failed, true);
    assert.match(step.lines.join("\n"), /will not type into f\d+: it is a password field/);
    assert.doesNotMatch(step.lines.join("\n"), /Test-pass/);
    // On localhost itself it types.
    await local.run(`open http://localhost:${port}/account.html#signup`);
    step = await local.run('type "Password" "Test-pass-2027"');
    assert.equal(step.failed, false, step.lines.join("\n"));
  } finally {
    local.close();
    removeProfile(testProfile);
  }
});

test("read right after a step reads the part that changed (a cart drawer), not the whole page", { skip }, async () => {
  await run(`open ${site.origin}/shop.html`);
  const { said } = await run('click "Cart"; read');
  assert.match(said, /the part that changed:\n## Your cart\nYour cart is empty\./);
  assert.doesNotMatch(said, /Lumo Arc desk lamp/);
  assert.ok(said.length < 400, said);
  // A read on its own still reads the main part.
  assert.match(text((await session.run("read")).lines), /the main part:/);
});

test("form steps the way agents write them: the row at the end, a handle in quotes, a count in a name", { skip }, async () => {
  await run(`open ${site.origin}/shop.html`);
  let step = await run('type "Search" "desk lamp"; press Enter; type "Quantity" "2" in "Lumo Clip"; click "Add to cart" in "Lumo Clip"');
  assert.equal(step.failed, false, step.said);
  step = await run('click "Cart (2)"');
  assert.equal(step.failed, false, step.said);
  assert.match(step.said, /2 × Lumo Clip desk lamp/);
  const found = (await run('find "Quantity"')).said;
  const handle = /\b(s\d+) in "Lumo Arc/.exec(found)?.[1];
  assert.ok(handle, found);
  step = await run(`select "${handle}" "3"`);
  assert.equal(step.failed, false, step.said);
});

test("with --test-sites: after \"Account created\" the log in link in the new words is named with its handle", { skip }, async () => {
  const own = tempProfile();
  const tester = new BrowseSession({ chrome, profile: own, headless: true, testSites: true });
  try {
    site.reset();
    await tester.run(`open ${site.origin}/account.html#signup`);
    const step = await tester.run('type "Full name" "Ada Lovelace"; type "Email" "ada@example.com"; type "Password" "Test-pass-2027"; type "Repeat the password" "Test-pass-2027"; click "Create account"');
    const said = text(step.lines);
    const handle = /Your account is ready\. Log in \[(l\d+)\] to start\./.exec(said)?.[1];
    assert.ok(handle, said);
    const next = await tester.run(`click ${handle}`);
    assert.match(text(next.lines), /"Password"/);
  } finally {
    tester.close();
    removeProfile(own);
  }
});

test("an opened address the site does not have is said plainly", { skip }, async () => {
  await run(`open ${site.origin}/shop.html`);
  const step = await run(`open ${site.origin}/cart.html`);
  assert.match(step.said, /no page at .*cart\.html: it answered 404; this site has no such address/);
  const page = text(await session.open(`${site.origin}/nowhere`));
  assert.match(page, /no page at .*nowhere: it answered 404/);
  assert.doesNotMatch((await run(`open ${site.origin}/shop.html`)).said, /no page at/);
});

test("repetitive work: load more until a book is there; archive a row by its words", { skip }, async () => {
  await run(`open ${site.origin}/catalog.html`);
  let step = await run('click "Load more"; click "Load more"; click "Load more"; click "Load more"; wait for "The Quiet Orchard"; click "Add to wishlist" in "The Quiet Orchard"');
  assert.equal(step.failed, false, step.said);
  assert.equal(last("wish").fields.title, "The Quiet Orchard");
  await run(`open ${site.origin}/inbox.html`);
  step = await run('click "Archive" in "Renew the domain"');
  assert.equal(step.failed, false, step.said);
  assert.equal(last("archive").fields.id, 4);
});

test("a form swapped in place names its buttons too, old handles and all", { skip }, async () => {
  await run(`open ${site.origin}/quote.html`);
  let step = await run('type "Full name" "Ada Lovelace"; type "Email address" "ada@example.com"; type "Date of birth" "10/12/1985"; click "Continue"');
  assert.match(step.said, /appeared: .*"Registration number".* b\d+ "Continue"/);
  step = await run('type "Registration number" "KD19 XYZ"; select "Make" "Toyota"; type "Year it was made" "2019"; type "Miles you drive a year" "12500"; click "Continue"');
  assert.match(step.said, /appeared: c\d+ "Comprehensive".* b\d+ "Back" b\d+ "Continue"|appeared: c\d+ "Comprehensive".* b\d+ "Continue" b\d+ "Back"/);
  // A field that only shows up, or a value that changes, adds no buttons.
  step = await run('type "Cover start date" "01/01/2027"');
  assert.doesNotMatch(step.said, /Continue/);
});
