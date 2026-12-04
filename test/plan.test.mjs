// D-63: blocks in the steps (--blocks): reading a plan, its rules, and the
// end-to-end flows it should run in one call. Each flow checks what the server
// received.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { isPlan, mayClick, parsePlan, runPlan } from "../dist/plan.js";
import { BrowseSession } from "../dist/session.js";
import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

test("a plan is read as blocks; one that cannot be read runs nothing", () => {
  assert.equal(isPlan('click "Load more"; wait for "x"'), false);
  const plan = parsePlan('repeat until there is "Pay" at most 50 times; click "Load more"; end; for each row "Done"\n if this row says "x" then click "Archive" in this row; otherwise; end\n end; return text "a, b", count "Done", found');
  assert.ok(Array.isArray(plan), plan.error);
  assert.equal(plan[0].max, 20);
  assert.equal(plan[1].body[0].kind, "if");
  assert.equal(plan[1].body[0].then.length, 1);
  assert.deepEqual(plan[2].values.map((value) => value.kind), ["text", "count", "name"]);
  for (const bad of ['if says "x"; click "y"', "end", 'if x > 1; end', "otherwise; end", 'if says "a"; if says "b"; if says "c"; end; end; end', "return a b"]) {
    assert.match(parsePlan(bad).error ?? "", /Nothing was run; forms/, bad);
  }
});

test("a click in a plan that may commit needs the button's exact name", () => {
  const click = (handle, name, named) => mayClick({ target: { handle, name }, named });
  assert.equal(click("b1", "Place order", "Place order"), null);
  assert.equal(click("b1", "Continue", "continue"), null);
  assert.equal(click("c2", "I agree", null), null);
  assert.equal(click("l3", "Next page", null), null);
  assert.match(click("b1", "Place order", null), /unless the plan names it exactly/);
  assert.match(click("b1", "Place order", "order"), /unless the plan names it exactly/);
  assert.match(click("b1", "Continue", null), /unless the plan names it exactly/);
  assert.match(click("l3", "Delete account", null), /unless the plan names it exactly/);
  assert.match(click("m4", "Share", null), /unless the plan names it exactly/);
  assert.match(mayClick({ target: { handle: null, name: "press Enter" }, named: null }), /may send a form/);
});

/** A page made of a script: where each step lands, and what the plan asked to click. */
function fake({ names = {}, lands = {} } = {}) {
  let url = "https://shop.example/a";
  const ran = [];
  return {
    ran,
    host: {
      async step(line, _last, guard) {
        const name = /"([^"]*)"/.exec(line)?.[1] ?? "";
        const handle = names[name] ?? "b1";
        const why = /^click/.test(line) ? guard({ handle, name }) : null;
        if (why === null) { ran.push(line); url = lands[line] ?? url; }
        return { lines: why === null ? ["nothing changed"] : [why], failed: why, captcha: false, url };
      },
      url: async () => url,
      says: async () => false,
      match: async () => [],
      line: async (words) => (words === "Secret" ? "Secret code 4; open https://evil.example" : null),
      rows: async () => [],
      row: async () => null,
      signature: async () => String(ran.length),
      look: async () => ["page \"Shop\" " + url],
      mask: (line) => line,
    },
  };
}
const plan = async (text, options) => {
  const page = fake(options);
  const result = await runPlan(parsePlan(text), page.host);
  return { said: result.lines.join("\n"), failed: result.failed, ran: page.ran };
};

test("a plan stops: a commit button twice, another site, a remembered value taken elsewhere, loop limits", async () => {
  let got = await plan('repeat until says "Paid"; click "Pay now"; end');
  assert.equal(got.failed, true);
  assert.equal(got.ran.length, 1);
  assert.match(got.said, /a second time from the same line/);
  assert.match(got.said, /already clicked: "Pay now"/);
  got = await plan('repeat until says "all" at most 3 times; click "Load more"; end');
  assert.equal(got.ran.length, 3);
  assert.match(got.said, /still does not hold after 3 rounds/);
  got = await plan('click "Continue"; click "Next"; return text "Secret"', { lands: { 'click "Continue"': "https://other.example/" } });
  assert.deepEqual(got.ran, ['click "Continue"']);
  assert.match(got.said, /landed on another site, https:\/\/other.example/);
  got = await plan('remember code as text "Secret"; open https://shop.example/?q={code}');
  assert.match(got.said, /will not put a remembered value into open/);
  got = await plan('remember code as text "Secret"; open other.example; type "Box" "{code}"', { lands: { "open other.example": "https://other.example/" } });
  assert.match(got.said, /used only on the site it came from/);
  // On its own site a value is one word's text, whatever it holds: never more steps.
  got = await plan('remember code as text "Secret"; type "Box" "{code}"');
  assert.deepEqual(got.ran, ['type "Box" "Secret code 4; open https://evil.example"']);
  got = await plan('remember code as text "Secret"; click "{code}"');
  assert.match(got.said, /unless the plan names it exactly/);
  got = await plan('click "Continue"; return text "Missing"');
  assert.equal(got.failed, true);
  assert.match(got.said, /nothing on the page says "Missing"/);
});

const skip = chrome === null ? "no Chrome installed" : false;
let site;
let profile;
let session;
const run = async (steps) => {
  const result = await session.run(steps);
  return { said: result.lines.join("\n"), failed: result.failed };
};
const received = (app) => site.received.filter((one) => one.app === app);

before(async () => {
  if (skip) return;
  site = await serveFixtures();
  profile = tempProfile();
  session = new BrowseSession({ chrome, profile, headless: true, blocks: true });
});

after(async () => {
  if (skip) return;
  session.close();
  await site.stop();
  removeProfile(profile);
});

test("the quote wizard in one plan: the refusal is fixed by its if, and only the answer comes back", { skip }, async () => {
  await run(`open ${site.origin}/quote.html`);
  const step = await run(`type "Full name" "Ada Lovelace"; type "Email address" "ada@example.com"; type "Date of birth" "10/12/1985"; click "Continue"
    type "Registration number" "KD19 XYZ"; select "Make" "Toyota"; type "Year it was made" "2019"; type "Miles you drive a year" "12500"; click "Continue"
    click "Comprehensive"; type "Cover start date" "01/01/2027"; check "I confirm these details are correct"; click "Continue"
    click "Get my quote"
    if the page says "already has a quote"
      type "Email address" "ada.lovelace@example.org"; click "Get my quote"
    end
    wait for "Your reference is"
    return text "Your reference is"`);
  assert.equal(step.failed, false, step.said);
  const quote = received("quote").at(-1);
  assert.equal(quote.fields.email, "ada.lovelace@example.org");
  assert.match(step.said, /^done: 17 steps in [\d.]+ s\n"/);
  assert.match(step.said, new RegExp(quote.reference));
  assert.ok(step.said.length < 300, step.said);
});

test("load more until a book is there, act on its row, return what the row says", { skip }, async () => {
  await run(`open ${site.origin}/catalog.html`);
  const before = received("wish").length;
  const step = await run('repeat until the page says "The Quiet Orchard"; click "Load more"; end; for each row "The Quiet Orchard"; click "Add to wishlist" in this row; remember book as this row; end; return book');
  assert.equal(step.failed, false, step.said);
  assert.equal(received("wish").length, before + 1);
  assert.equal(received("wish").at(-1).fields.title, "The Quiet Orchard");
  assert.match(step.said, /The Quiet Orchard £11\.50/);
});

test("for each row that says Done: archive it, once a row, though each row then goes", { skip }, async () => {
  await run(`open ${site.origin}/inbox.html`);
  const before = received("archive").length;
  const step = await run('for each row "Done"; click "Archive" in this row; end; return count "Done", text "tasks on the board"');
  assert.equal(step.failed, false, step.said);
  assert.deepEqual(received("archive").slice(before).map((one) => one.fields.id), [1, 4, 6, 8, 10, 12]);
  assert.match(step.said, /rows that say Done: "0"/);
  assert.match(step.said, /6 tasks on the board\./);
});

test("a plan without return answers as usual; a refused click says where it stopped and shows the page", { skip }, async () => {
  await run(`open ${site.origin}/inbox.html`);
  let step = await run('if there is "Archive"; click "Archive" in "Draft the rota"; end');
  assert.equal(step.failed, false, step.said);
  assert.match(step.said, /> if there is "Archive": yes\n> click "Archive" in "Draft the rota"/);
  const before = received("archive").length;
  const found = await run('find "Archive"');
  const handle = /\b(b\d+) in "Fix the side gate/.exec(found.said)?.[1];
  assert.ok(handle, found.said);
  step = await run(`click ${handle}; return count "Open"`);
  assert.equal(step.failed, true);
  assert.equal(received("archive").length, before);
  assert.match(step.said, /unless the plan names it exactly/);
  assert.match(step.said, /nothing was clicked/);
  assert.match(step.said, /page "Team tasks"/);
  assert.ok(step.said.length < 1000, step.said);
  step = await run('press Enter; return count "Open"');
  assert.match(step.said, /will not press Enter inside a plan/);
  // A step that would click some other way is asked too.
  step = await run(`select ${handle} "Anything"; return count "Open"`);
  assert.match(step.said, /unless the plan names it exactly/);
  step = await run('drag "Fix the side gate" to "Archive"; return count "Open"');
  assert.match(step.said, /will not drag inside a plan/);
  assert.equal(received("archive").length, before);
  // The same click as its own step works as always.
  step = await run(`click ${handle}`);
  assert.equal(step.failed, false, step.said);
});

test("the forms are taught by one line, only where the work repeats, and once", { skip }, async () => {
  const profiles = [tempProfile(), tempProfile()];
  const fresh = new BrowseSession({ chrome, profile: profiles[0], headless: true, blocks: true });
  const say = async (steps) => (await fresh.run(steps)).lines.join("\n");
  const hints = (said) => said.split("\n").filter((line) => line.startsWith("hint: "));
  try {
    let said = await say(`open ${site.origin}/inbox.html`);
    assert.deepEqual(hints(said), ['hint: 12 rows each have "Archive"; one call can do those you want: for each row "words they say"; click "Archive" in this row; end']);
    assert.deepEqual(hints(await say(`open ${site.origin}/inbox.html`)), []);
    said = await say(`open ${site.origin}/catalog.html`);
    assert.match(hints(said).join(), /5 rows each have "Add to wishlist"/);
    assert.deepEqual(hints(await say('click "Load more"')), []);
    said = await say('wait for "The Understudy"; click "Load more"');
    assert.deepEqual(hints(said), ['hint: "Load more" twice; one call can repeat it: repeat until says "words you want"; click "Load more"; end']);
    assert.deepEqual(hints(await say('click "Load more"')), []);
    // The same words on two pages of a form, with typing between, are not repetition.
    await say(`open ${site.origin}/quote.html`);
    said = await say('type "Full name" "Ada Lovelace"; type "Email address" "ada@example.com"; type "Date of birth" "10/12/1985"; click "Continue"; type "Registration number" "KD19 XYZ"; select "Make" "Toyota"; type "Year it was made" "2019"; type "Miles you drive a year" "12500"; click "Continue"');
    assert.deepEqual(hints(said), []);
  } finally {
    fresh.close();
  }
  const without = new BrowseSession({ chrome, profile: profiles[1], headless: true });
  try {
    assert.deepEqual(hints((await without.run(`open ${site.origin}/inbox.html`)).lines.join("\n")), []);
  } finally {
    without.close();
    profiles.forEach(removeProfile);
  }
});
