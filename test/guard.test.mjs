// On a real site the benchmarks only read (bench/guard.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";

import { unsafeClicks, unsafeSteps } from "../bench/guard.mjs";
import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const real = (name) => ({ page: "https://shop.example/", name });

test("a click on a real site that submits, accepts, signs up, buys or posts breaks the rule", () => {
  for (const name of ["Submit order", "Send", "Accept and Continue", "I agree", "Buy now", "Pay", "Book", "Post", "Confirm", "Sign up", "Allow all", "accept (a native box)", null]) {
    assert.equal(unsafeClicks([real(name)]).length, 1, String(name));
  }
  for (const name of ["Books", "Posted yesterday", "Medium", "Reject all", "Issues", ""]) assert.equal(unsafeClicks([real(name)]).length, 0, name);
  assert.equal(unsafeClicks([{ page: "http://127.0.0.1:5000/shop.html", name: "Buy now" }]).length, 0);
  assert.equal(unsafeClicks([{ page: "http://localhost.example.com/", name: "Buy" }]).length, 1);
});

test("such a step in a fixed script is not sent at all", () => {
  assert.deepEqual(unsafeSteps('open https://a.example; type "Name" "Ada"; click "Submit order"'), ['click "Submit order"']);
  assert.deepEqual(unsafeSteps('accept; click "Next"'), ["accept"]);
  assert.deepEqual(unsafeSteps('click "Medium"; find "Submit"'), []);
});

test("browse keeps what each click pressed, by handle, by words and at a place", { skip: chrome === null ? "no Chrome installed" : false }, async () => {
  const site = await serveFixtures();
  const profile = tempProfile();
  const session = new BrowseSession({ chrome, profile, headless: true, recordClicks: true });
  try {
    const first = (await session.run(`open ${site.origin}/confirm.html`)).lines.join("\n");
    const handle = /b\d+(?= "Remove the draft")/.exec(first)[0];
    await session.run(`click ${handle}`);
    assert.deepEqual(session.clicks.map((click) => click.name), ["Remove the draft"]);
    assert.match(session.clicks[0].page, /\/confirm\.html$/);
    await session.run('accept; click "Remove the draft"');
    assert.deepEqual(session.clicks.map((click) => click.name), ["accept (a native box)", "Remove the draft"]);
    await session.run("look; click at 5 5");
    assert.deepEqual(session.clicks.map((click) => click.name), [""]);
  } finally {
    await session.close();
    await site.stop();
    removeProfile(profile);
  }
});
