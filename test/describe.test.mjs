// D-57: the pure parts: what changed between two snapshots, and step parsing.
import { test } from "node:test";
import assert from "node:assert/strict";

import { describeChange, isNewPage, normalizeUrl, splitSteps, splitWords, token } from "../dist/describe.js";

const snap = (over = {}) => ({
  url: "https://a.test/", title: "A", doc: "d1", things: {}, dialogs: [], modal: null, focus: null,
  alerts: [], blocks: [], captcha: false, y: 0, height: 1000, ...over,
});

test("nothing changed", () => {
  assert.deepEqual(describeChange(snap(), snap()), ["nothing changed"]);
});

test("a thing that appeared, went, and changed", () => {
  const before = snap({ things: { b1: { n: "Save" }, c1: { n: "Dark", s: "checkbox" }, l1: { n: "Old" } } });
  const after = snap({ things: { b1: { n: "Saved", s: "disabled" }, c1: { n: "Dark", s: "checkbox checked" }, l2: { n: "New" } }, blocks: ["Saved"] });
  const lines = describeChange(before, after);
  assert.ok(lines.includes('appeared: l2 "New"'), lines.join("\n"));
  assert.ok(lines.includes('gone: l1 "Old"'), lines.join("\n"));
  assert.ok(lines.includes('b1 "Saved": now says "Saved", disabled'), lines.join("\n"));
  assert.ok(lines.includes('c1 "Dark": checked'), lines.join("\n"));
  // The new name is not repeated as new text.
  assert.ok(!lines.some((line) => line.startsWith("new text")), lines.join("\n"));
});

test("a flag that went away says its opposite", () => {
  const lines = describeChange(snap({ things: { c1: { n: "A", s: "checked" }, m1: { n: "Menu", s: "open" } } }),
    snap({ things: { c1: { n: "A" }, m1: { n: "Menu", s: "closed" } } }));
  assert.deepEqual(lines, ['c1 "A": unchecked', 'm1 "Menu": closed']);
});

test("a dialog that opened lists what is in it, once", () => {
  const after = snap({ dialogs: ["d1"], modal: "d1", things: { d1: { n: "Settings" }, c1: { n: "Dark", d: "d1" }, b1: { n: "Done", d: "d1" } } });
  const lines = describeChange(snap(), after);
  assert.deepEqual(lines, ['dialog d1 "Settings" opened (it covers the page): c1 "Dark" b1 "Done"']);
  assert.deepEqual(describeChange(after, snap()), ["dialog d1 closed"]);
});

test("new text, alerts, focus and captcha", () => {
  const lines = describeChange(snap({ blocks: ["a"] }), snap({ blocks: ["a", "Hello there"], alerts: ["Saved"], focus: "f1", captcha: true }));
  assert.ok(lines.includes("focus: f1"));
  assert.ok(lines.includes('says: "Saved"'));
  assert.ok(lines.includes('new text: "Hello there"'));
  assert.ok(lines.some((line) => line.startsWith("captcha:")));
});

test("many appeared things are cut short", () => {
  const things = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`l${i + 1}`, { n: `Item ${i + 1}` }]));
  const [line] = describeChange(snap(), snap({ things }));
  // The first eight, then the last two (a calendar's last day says its month).
  assert.match(line, /^appeared: l1 "Item 1" .* l8 "Item 8" … \+5 more … l14 "Item 14" l15 "Item 15"$/);
});

test("a new page is another document or another path", () => {
  assert.equal(isNewPage(snap(), snap({ doc: "d2" })), true);
  assert.equal(isNewPage(snap(), snap({ url: "https://a.test/b" })), true);
  assert.equal(isNewPage(snap(), snap({ url: "https://a.test/#top" })), false);
});

test("token quotes the name and shows states and values", () => {
  assert.equal(token("f1", { n: 'Say "hi"', s: "required", v: "x" }), `f1 "Say 'hi'" [required]="x"`);
});

test("steps split on ; and new lines, not inside quotes", () => {
  assert.deepEqual(splitSteps('click b1; type f1 "a; b"\npress Enter'), ["click b1", 'type f1 "a; b"', "press Enter"]);
  assert.deepEqual(splitSteps('type f1 "say \\"x; y\\""; click b2'), ['type f1 "say \\"x; y\\""', "click b2"]);
});

test("words keep whether they were quoted", () => {
  assert.deepEqual(splitWords('type f1 "me@x.com"'), [
    { text: "type", quoted: false }, { text: "f1", quoted: false }, { text: "me@x.com", quoted: true },
  ]);
  assert.deepEqual(splitWords('type "A \\"B\\""'), [{ text: "type", quoted: false }, { text: 'A "B"', quoted: true }]);
});

test("URLs get a scheme; other schemes are refused", () => {
  assert.equal(normalizeUrl("example.com"), "https://example.com");
  assert.equal(normalizeUrl("localhost:3000/x"), "http://localhost:3000/x");
  assert.equal(normalizeUrl("127.0.0.1"), "http://127.0.0.1");
  assert.equal(normalizeUrl("http://a.test"), "http://a.test");
  assert.equal(normalizeUrl("javascript:alert(1)"), null);
  assert.equal(normalizeUrl("chrome://settings"), null);
  assert.equal(normalizeUrl("  "), null);
});

test("live text: a template with its numbers taken out is left out", async () => {
  const { describeChange, template } = await import("../dist/describe.js");
  const base = { url: "u", title: "t", doc: "d", things: {}, dialogs: [], modal: null, focus: null, alerts: [], captcha: false, y: 0, height: 0 };
  const before = { ...base, blocks: ["Ticks: 4", "Cart: 1"] };
  const after = { ...base, blocks: ["Ticks: 19", "Cart: 2"] };
  assert.equal(template("Ticks: 1,204"), "Ticks: #");
  assert.deepEqual(describeChange(before, after, new Set([template("Ticks: 4")])), ['new text: "Cart: 2"']);
});

test("a thing that shares its name says its row", () => {
  assert.equal(token("c2", { n: "Toggle", r: "buy milk", s: "checked" }), `c2 "Toggle" in "buy milk" [checked]`);
});

test("a link inside new text is named with its handle, also when it kept its handle from before", () => {
  const thing = (n) => ({ n });
  const before = snap({ things: { l5: thing("Log in") }, blocks: ["Already have an account? Log in"] });
  const after = snap({ things: { l5: thing("Log in") }, blocks: ["Your account is ready. Log in to start.", "Log in"], inside: { "Your account is ready. Log in to start.": ["l5"] } });
  assert.ok(describeChange(before, after).includes('new text: "Your account is ready. Log in [l5] to start."'));
  const fresh = snap({ things: { l5: thing("Log in"), l6: thing("Help") }, blocks: ["Read this first"], inside: { "Read this first": ["l6", "l5"] } });
  // l6 appeared (it is listed there already); l5's words are not in the block, so they are said with the handle.
  assert.ok(describeChange(before, fresh).includes("new text: \"Read this first [l5 'Log in']\""));
});
