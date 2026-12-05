// D-57: what changed between two snapshots of one page, in a few short lines.
// Pure functions, so they are tested without a browser.

export interface Thing {
  /** Name. */
  readonly n: string;
  /** States, space-separated: checked, open, closed, selected, disabled ... */
  readonly s?: string;
  /** Value of a field, select or slider. */
  readonly v?: string;
  /** The dialog it is in. */
  readonly d?: string;
  /** Its row's words, when other things say the same. */
  readonly r?: string;
  /** The form it is in, for a field or button. */
  readonly m?: string;
}

export interface Snapshot {
  readonly url: string;
  readonly title: string;
  readonly doc: string;
  readonly things: Readonly<Record<string, Thing>>;
  readonly dialogs: readonly string[];
  readonly modal: string | null;
  readonly focus: string | null;
  readonly alerts: readonly string[];
  readonly blocks: readonly string[];
  /** Links and buttons inside a text block, by the block's words. */
  readonly inside?: Readonly<Record<string, readonly string[]>>;
  readonly captcha: boolean;
  readonly y: number;
  readonly height: number;
}

export const quote = (text: string): string => `"${text.replace(/"/g, "'")}"`;

/** `b3 "Sign in" [disabled]="x"`. */
export function token(handle: string, thing: Thing): string {
  return `${handle} ${quote(thing.n)}${thing.r ? ` in ${quote(thing.r)}` : ""}${thing.s ? ` [${thing.s}]` : ""}${thing.v ? `=${quote(thing.v)}` : ""}`;
}

/** The first things, and for a long list its last two too (a calendar's last day says its month), with the count left out. */
function list(handles: readonly string[], things: Readonly<Record<string, Thing>>, max: number): string {
  if (handles.length <= max) return handles.map((handle) => token(handle, things[handle]!)).join(" ");
  const head = handles.slice(0, max - 2).map((handle) => token(handle, things[handle]!));
  const tail = handles.slice(-2).map((handle) => token(handle, things[handle]!));
  return `${head.join(" ")} … +${handles.length - max} more … ${tail.join(" ")}`;
}

const FIELD = /^[fscr]\d/;

/**
 * D-64: a form swapped in place (fields gone, new ones there): its buttons that kept their handles
 * ("Continue" on every page of a wizard), so the answer says how to go on. None for a form with more
 * than four of them: that is a page wrapped in one form.
 */
function formButtons(appeared: readonly string[], gone: readonly string[], before: Snapshot, after: Snapshot): string[] {
  if (!gone.some((handle) => FIELD.test(handle) && before.things[handle]!.m !== undefined)) return [];
  const forms = new Set(appeared.filter((handle) => FIELD.test(handle)).map((handle) => after.things[handle]!.m).filter((form): form is string => form !== undefined));
  const kept = Object.keys(after.things).filter((handle) => /^b\d/.test(handle) && !appeared.includes(handle) && forms.has(after.things[handle]!.m ?? ""));
  return kept.length <= 4 ? kept : [];
}

const OPPOSITE: Readonly<Record<string, string>> = {
  checked: "unchecked", open: "closed", closed: "open", selected: "not selected", pressed: "not pressed",
  current: "not current", disabled: "enabled", invalid: "valid", required: "not required",
};

/** A new page (another document, or another path or query in the same one). */
export function isNewPage(before: Snapshot, after: Snapshot): boolean {
  if (before.doc !== after.doc) return true;
  const strip = (url: string): string => url.split("#")[0]!;
  return strip(before.url) !== strip(after.url);
}

/** A line of text with its numbers taken out: "Ticks: 45" and "Ticks: 58" are one template. */
export const template = (text: string): string => text.replace(/\d[\d,.:]*/g, "#");

/** Text lines that are in `after` and not in `before`, as templates. */
export function changedTemplates(before: Snapshot, after: Snapshot): string[] {
  const old = new Set(before.blocks);
  return after.blocks.filter((block) => !old.has(block)).map(template);
}

/**
 * What changed on the same page; "nothing changed" when nothing did. Text in
 * `live` (templates of text the page changes by itself, like a clock) is left out.
 */
export function describeChange(before: Snapshot, after: Snapshot, live: ReadonlySet<string> = new Set()): string[] {
  const lines: string[] = [];
  if (before.url !== after.url) lines.push(`now at ${after.url}`);
  else if (before.title !== after.title && after.title !== "") lines.push(`the title is now ${quote(after.title)}`);
  const opened = after.dialogs.filter((handle) => !before.dialogs.includes(handle));
  const closed = before.dialogs.filter((handle) => !after.dialogs.includes(handle));
  for (const dialog of opened) {
    const inside = Object.keys(after.things).filter((handle) => after.things[handle]!.d === dialog);
    const name = after.things[dialog]?.n ?? "";
    lines.push(`dialog ${dialog}${name ? ` ${quote(name)}` : ""} opened${after.modal === dialog ? " (it covers the page)" : ""}${inside.length > 0 ? `: ${list(inside, after.things, 12)}` : ""}`);
  }
  for (const dialog of closed) lines.push(`dialog ${dialog} closed`);
  const appeared = Object.keys(after.things).filter((handle) => before.things[handle] === undefined && !after.dialogs.includes(handle) && !opened.includes(after.things[handle]!.d ?? ""));
  const gone = Object.keys(before.things).filter((handle) => after.things[handle] === undefined && !before.dialogs.includes(handle) && !closed.includes(before.things[handle]!.d ?? ""));
  if (appeared.length > 0) lines.push(`appeared: ${list([...appeared, ...formButtons(appeared, gone, before, after)], after.things, 10)}`);
  // What went is said short (handle and name), and only the first few: the agent cannot act on it any more.
  if (gone.length > 0) lines.push(`gone: ${gone.slice(0, 4).map((handle) => `${handle} ${quote(before.things[handle]!.n.length > 30 ? before.things[handle]!.n.slice(0, 29) + "…" : before.things[handle]!.n)}`).join(" ")}${gone.length > 4 ? ` +${gone.length - 4} more` : ""}`);
  for (const [handle, now] of Object.entries(after.things)) {
    const was = before.things[handle];
    if (was === undefined || after.dialogs.includes(handle)) continue;
    const changes: string[] = [];
    if (quote(was.n) !== quote(now.n) && was.n.replace(/[\s\u00a0\u200b-\u200f\u2060\ufeff]/g, "") !== now.n.replace(/[\s\u00a0\u200b-\u200f\u2060\ufeff]/g, "")) changes.push(`now says ${quote(now.n)}`);
    const old = new Set((was.s ?? "").split(" ").filter(Boolean));
    const fresh = new Set((now.s ?? "").split(" ").filter(Boolean));
    for (const flag of fresh) if (!old.has(flag)) changes.push(flag);
    for (const flag of old) if (!fresh.has(flag) && !(flag === "open" && fresh.has("closed")) && !(flag === "closed" && fresh.has("open"))) changes.push(OPPOSITE[flag] ?? `not ${flag}`);
    if ((was.v ?? "") !== (now.v ?? "")) changes.push(`=${quote(now.v ?? "")}`);
    if (changes.length > 0) lines.push(`${handle} ${quote(now.n)}${now.r ? ` in ${quote(now.r)}` : ""}: ${changes.join(", ")}`);
  }
  if (after.focus !== before.focus && after.focus !== null) lines.push(`focus: ${after.focus}`);
  for (const alert of after.alerts) if (!before.alerts.includes(alert)) lines.push(`says: ${quote(alert)}`);
  // New words on the page, apart from the names of things that appeared and alerts already said.
  const names = new Set(Object.values(after.things).map((thing) => thing.n));
  // Compared without spaces: a name is read as shown, a text block may run words together.
  const squash = (text: string): string => text.replace(/\s+/g, "");
  const starts = appeared.map((handle) => squash(after.things[handle]!.n.replace(/…$/, ""))).filter((name) => name.length >= 4);
  // The row of a thing that appeared is already said with it (c3 "Toggle" in "walk the dog").
  const rows = new Set(appeared.map((handle) => after.things[handle]!.r).filter((row): row is string => row !== undefined));
  const count = new Map<string, number>();
  for (const block of before.blocks) if (!live.has(template(block))) count.set(block, (count.get(block) ?? 0) + 1);
  const added: string[] = [];
  for (const block of after.blocks) {
    if (live.has(template(block))) continue;
    const left = count.get(block) ?? 0;
    if (left > 0) count.set(block, left - 1);
    else if (!names.has(block) && !rows.has(block) && !after.alerts.some((alert) => alert.includes(block)) && !starts.some((name) => squash(block).startsWith(name))) added.push(block);
  }
  // Old names of things that were renamed are already said ("now says ...").
  for (const [handle, was] of Object.entries(before.things)) {
    const now = after.things[handle];
    if (now !== undefined && now.n !== was.n && (count.get(was.n) ?? 0) > 0) count.set(was.n, count.get(was.n)! - 1);
  }
  const removed = [...count.values()].reduce((sum, value) => sum + value, 0);
  // A link or button inside new words is named with them: it may have kept a handle from before, so "appeared" does not list it.
  const marked = (block: string): string => {
    let text = block;
    for (const handle of after.inside?.[block] ?? []) {
      const name = after.things[handle]?.n;
      if (name === undefined || appeared.includes(handle)) continue;
      const at = text.indexOf(name);
      text = at < 0 ? `${text} [${handle} ${quote(name)}]` : `${text.slice(0, at + name.length)} [${handle}]${text.slice(at + name.length)}`;
    }
    return text;
  };
  if (added.length > 0) lines.push(`new text: ${added.slice(0, 4).map(marked).map(quote).join(" | ")}${added.length > 4 ? ` +${added.length - 4} more` : ""}`);
  if (removed > 0 && added.length === 0 && gone.length === 0 && closed.length === 0) lines.push(`${removed} ${removed === 1 ? "line" : "lines"} of text went away`);
  if (after.captcha && !before.captcha) lines.push(CAPTCHA);
  return lines.length === 0 ? ["nothing changed"] : lines;
}

export const CAPTCHA = "captcha: this page asks for a human check; Kadam browse does not solve them. Ask the user to complete it in the browser window, then go on.";

/** Steps, one per line or separated by `;` outside quotes. */
export function splitSteps(text: string): string[] {
  const steps: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\\" && quoted && i + 1 < text.length) { current += char + text[++i]; continue; }
    if (char === "\"") quoted = !quoted;
    if (!quoted && (char === ";" || char === "\n")) {
      if (current.trim() !== "") steps.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim() !== "") steps.push(current.trim());
  return steps;
}

export interface Word {
  readonly text: string;
  readonly quoted: boolean;
}

/** `type f1 "me@x.com"` into words, saying which were in quotes. */
export function splitWords(line: string): Word[] {
  const out: Word[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (let match = pattern.exec(line); match !== null; match = pattern.exec(line)) {
    out.push(match[1] !== undefined ? { text: match[1].replace(/\\(.)/g, "$1"), quoted: true } : { text: match[2]!, quoted: false });
  }
  return out;
}

/** A URL to open: a scheme is added when there is none; only http, https and file. */
export function normalizeUrl(given: string): string | null {
  const text = given.trim();
  if (text === "") return null;
  if (/^(https?|file):/i.test(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^localhost:\d/i.test(text)) return null;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}
