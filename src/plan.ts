// D-63: a plan. The same steps, with a few plain-word blocks closed by `end`,
// run here without a model call between them. No code and no expressions:
// what a page says can choose among the plan's branches, never add a step.

import { quote, splitSteps, splitWords, type Snapshot } from "./describe.js";

export type Condition =
  | { readonly kind: "says"; readonly words: string; readonly not: boolean }
  | { readonly kind: "there"; readonly name: string }
  | { readonly kind: "invalid"; readonly field: string }
  | { readonly kind: "row"; readonly words: string };

export type Value =
  | { readonly kind: "text" | "value" | "count"; readonly words: string }
  | { readonly kind: "row" }
  | { readonly kind: "name"; readonly name: string };

export type Node =
  | { readonly kind: "step"; readonly line: string }
  | { readonly kind: "if"; readonly line: string; readonly condition: Condition; readonly then: Node[]; readonly otherwise: Node[] }
  | { readonly kind: "repeat"; readonly line: string; readonly condition: Condition; readonly max: number; readonly body: Node[] }
  | { readonly kind: "each"; readonly line: string; readonly words: string; readonly body: Node[] }
  | { readonly kind: "remember"; readonly line: string; readonly name: string; readonly value: Value }
  | { readonly kind: "return"; readonly line: string; readonly values: Value[] };

export const LIMITS = { steps: 100, rounds: 20, defaultRounds: 10, depth: 2, ms: 60_000, value: 200, values: 2000, look: 600 } as const;

export const FORMS = `forms, each part its own ;-separated step: if CONDITION; …; otherwise; …; end | repeat until CONDITION [at most N times]; …; end | for each row "words"; click "Name" in this row; end | remember NAME as VALUE | return VALUE or NAME, …. CONDITION: says "words", does not say "words", there is "Name", "Field" is invalid, this row says "words". VALUE: text "words", value of "Field", count "words", this row. Use a remembered value as {NAME}`;

const CONTROL = /^(if\s|repeat\s+until\s|for\s+each\s|remember\s|return\s|otherwise\b|else\b|end$)/i;

/** True when the steps hold any of the plan's forms. */
export function isPlan(text: string): boolean {
  return splitSteps(text).some((step) => CONTROL.test(step));
}

const QUOTED = String.raw`"((?:[^"\\]|\\.)*)"`;
const plain = (text: string): string => text.replace(/\\(.)/g, "$1");

function takeCondition(text: string): { condition: Condition; rest: string } | null {
  const forms: [RegExp, (match: RegExpExecArray) => Condition][] = [
    [new RegExp(String.raw`^(?:this\s+)?row\s+says\s+${QUOTED}`, "i"), (m) => ({ kind: "row", words: plain(m[1]!) })],
    [new RegExp(String.raw`^(?:(?:the\s+)?page\s+)?says\s+${QUOTED}`, "i"), (m) => ({ kind: "says", words: plain(m[1]!), not: false })],
    [new RegExp(String.raw`^(?:(?:the\s+)?page\s+)?(?:does\s+not|doesn't)\s+say\s+${QUOTED}`, "i"), (m) => ({ kind: "says", words: plain(m[1]!), not: true })],
    [new RegExp(String.raw`^there\s+is\s+${QUOTED}`, "i"), (m) => ({ kind: "there", name: plain(m[1]!) })],
    [new RegExp(String.raw`^${QUOTED}\s+is\s+invalid`, "i"), (m) => ({ kind: "invalid", field: plain(m[1]!) })],
  ];
  for (const [pattern, make] of forms) {
    const match = pattern.exec(text);
    if (match !== null) return { condition: make(match), rest: text.slice(match[0].length).trim() };
  }
  return null;
}

function takeValue(text: string, names: boolean): { value: Value; rest: string } | null {
  let match = new RegExp(String.raw`^(text|count|value\s+of)\s+${QUOTED}`, "i").exec(text);
  if (match !== null) {
    const kind = /^value/i.test(match[1]!) ? "value" : (match[1]!.toLowerCase() as "text" | "count");
    return { value: { kind, words: plain(match[2]!) }, rest: text.slice(match[0].length).trim() };
  }
  match = /^this\s+row\b/i.exec(text);
  if (match !== null) return { value: { kind: "row" }, rest: text.slice(match[0].length).trim() };
  if (!names) return null;
  match = /^\{?([A-Za-z_]\w*)\}?/.exec(text);
  return match === null ? null : { value: { kind: "name", name: match[1]! }, rest: text.slice(match[0].length).trim() };
}

/** The plan as a tree, or why it cannot be read. Nothing runs unless all of it can. */
export function parsePlan(text: string): Node[] | { error: string } {
  const root: Node[] = [];
  const open: { node: Extract<Node, { kind: "if" | "repeat" | "each" }>; into: Node[]; turned: boolean }[] = [];
  const queue = splitSteps(text);
  const into = (): Node[] => (open.length === 0 ? root : open.at(-1)!.into);
  const bad = (line: string, why: string): { error: string } => ({ error: `cannot read the plan at ${quote(line)}: ${why}. Nothing was run; ${FORMS}` });
  const enter = (node: Extract<Node, { kind: "if" | "repeat" | "each" }>): boolean => {
    into().push(node);
    open.push({ node, into: node.kind === "if" ? node.then : node.body, turned: false });
    return open.length <= LIMITS.depth;
  };
  /** Words after a block's first line ("if says "x" then click "y"") are its first step. */
  const after = (rest: string): void => { const next = rest.replace(/^(?::|then\b|do\b)\s*/i, "").trim(); if (next !== "") queue.unshift(next); };
  while (queue.length > 0) {
    const line = queue.shift()!.trim();
    if (/^end$/i.test(line)) {
      if (open.pop() === undefined) return bad(line, "there is no block to end");
      continue;
    }
    const other = /^(?:otherwise|else)\b/i.exec(line);
    if (other !== null) {
      const block = open.at(-1);
      if (block === undefined || block.node.kind !== "if" || block.turned) return bad(line, "otherwise belongs inside one if");
      block.turned = true;
      block.into = block.node.otherwise;
      after(line.slice(other[0].length).trim());
      continue;
    }
    let match = /^if\s+/i.exec(line);
    if (match !== null) {
      const found = takeCondition(line.slice(match[0].length));
      if (found === null) return bad(line, "the condition is not one of the forms");
      if (!enter({ kind: "if", line, condition: found.condition, then: [], otherwise: [] })) return bad(line, `blocks go ${LIMITS.depth} deep at most`);
      after(found.rest);
      continue;
    }
    match = /^repeat\s+until\s+/i.exec(line);
    if (match !== null) {
      const found = takeCondition(line.slice(match[0].length));
      if (found === null) return bad(line, "the condition is not one of the forms");
      const times = /^,?\s*(?:at\s+most|up\s+to)\s+(\d+)(?:\s+times)?/i.exec(found.rest);
      const max = Math.min(Math.max(1, times === null ? LIMITS.defaultRounds : Number(times[1])), LIMITS.rounds);
      if (!enter({ kind: "repeat", line, condition: found.condition, max, body: [] })) return bad(line, `blocks go ${LIMITS.depth} deep at most`);
      after(times === null ? found.rest : found.rest.slice(times[0].length).trim());
      continue;
    }
    match = new RegExp(String.raw`^for\s+each\s+row\s+(?:that\s+says\s+|with\s+|saying\s+)?${QUOTED}`, "i").exec(line);
    if (match !== null) {
      if (!enter({ kind: "each", line, words: plain(match[1]!), body: [] })) return bad(line, `blocks go ${LIMITS.depth} deep at most`);
      after(line.slice(match[0].length).trim());
      continue;
    }
    if (/^for\s+each\b/i.test(line)) return bad(line, 'it is written for each row "words"');
    match = /^remember\s+\{?([A-Za-z_]\w*)\}?\s*(?:as\s+|=\s*)/i.exec(line);
    if (match !== null) {
      const found = takeValue(line.slice(match[0].length), false);
      if (found === null || found.rest !== "") return bad(line, "the value is not one of the forms");
      into().push({ kind: "remember", line, name: match[1]!, value: found.value });
      continue;
    }
    if (/^remember\b/i.test(line)) return bad(line, "it is written remember NAME as VALUE");
    match = /^return\s+/i.exec(line);
    if (match !== null) {
      const values: Value[] = [];
      let rest = line.slice(match[0].length).trim();
      while (rest !== "") {
        const found = takeValue(rest, true);
        if (found === null) return bad(line, "a value is not one of the forms");
        values.push(found.value);
        const next = /^(?:,\s*(?:and\s+)?|and\s+)/i.exec(found.rest);
        if (next === null && found.rest !== "") return bad(line, "values are separated by commas");
        rest = next === null ? "" : found.rest.slice(next[0].length);
      }
      into().push({ kind: "return", line, values });
      continue;
    }
    into().push({ kind: "step", line });
  }
  if (open.length > 0) return bad(open.at(-1)!.node.line, "the block has no end");
  return root;
}

export function hasReturn(nodes: readonly Node[]): boolean {
  return nodes.some((node) => node.kind === "return"
    || (node.kind === "if" && (hasReturn(node.then) || hasReturn(node.otherwise)))
    || ((node.kind === "repeat" || node.kind === "each") && hasReturn(node.body)));
}

/** Buttons whose names say they commit: besides being named, each written click of one happens once (once a row in for each). */
const COMMITS = /\b(pay|buy|purchase|order|check ?out|book|reserve|send|delete|remove|subscribe|unsubscribe|confirm|submit|publish|post|transfer|donate|withdraw|accept|agree|sign|apply|place|cancel)\b/i;

const squash = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Checkboxes, fields, selects and sliders: clicking one commits to nothing. */
const SAFE = /^[cfsr]\d/;

/** What a click in a plan is about to act on. */
export interface Target {
  /** Its handle; null for a place in a picture. */
  readonly handle: string | null;
  /** Its name on the page. */
  readonly name: string;
}

export interface Clicked {
  readonly target: Target;
  /** The words the step named it by, when they were written in the plan (not a handle, not a remembered value). */
  readonly named: string | null;
}

/**
 * The agreed rule: a plan stops before every click that may commit to something
 * unless the plan names that exact button. Only checkboxes, fields, selects and
 * links whose names say nothing of the kind are known not to; the rest count.
 * Returns why not, or null.
 */
export function mayClick(click: Clicked): string | null {
  const { handle, name } = click.target;
  if (handle === null && name === "drag") return "will not drag inside a plan: where it drops may commit to something; do it as its own step";
  if (handle === null) return name.startsWith("press ")
    ? `will not ${name} inside a plan: it may send a form; click the button by its name`
    : "will not click a place in a picture inside a plan: it may commit to something; do it as its own step";
  if (SAFE.test(handle) || (/^[lt]\d/.test(handle) && !COMMITS.test(name))) return null;
  if (click.named !== null && (squash(click.named) === squash(name) || (name.endsWith("…") && squash(click.named).startsWith(squash(name.slice(0, -1)))))) return null;
  return `will not click ${handle} ${quote(name)} inside a plan unless the plan names it exactly: it may commit to something; click ${quote(name)}`;
}

export const commits = (target: Target): boolean => COMMITS.test(target.name);

// The blocks are not in the tool description: they are taught by one line, only where the work repeats.

/** A button name worth a hint: one that can be written in a step, and that commits to nothing by its words. */
export const hintable = (name: string): boolean => name !== "" && name.length <= 40 && !/["\n{}…]/.test(name) && !COMMITS.test(name);

export const repeatHint = (name: string): string => `hint: "${name}" twice; one call can repeat it: repeat until says "words you want"; click "${name}"; end`;

export const rowsHint = (name: string, rows: number): string => `hint: ${rows} rows each have "${name}"; one call can do those you want: for each row "words they say"; click "${name}" in this row; end`;

export interface StepOutcome {
  readonly lines: string[];
  readonly failed: string | null;
  readonly captcha: boolean;
  readonly url: string;
}

export interface Row { readonly key: string; readonly head: string; readonly text: string }

/** What the plan needs of the browser. */
export interface PlanHost {
  /** Runs one step as today; `guard` is asked before anything is clicked or Enter pressed. */
  step(line: string, last: boolean, guard: (click: Target) => string | null): Promise<StepOutcome>;
  url(): Promise<string>;
  says(words: string): Promise<boolean>;
  /** The things on the page whose names are or hold these words. */
  match(words: string): Promise<{ handle: string; name: string; value: string; states: string }[]>;
  /** The line or sentence that says the words, or null. */
  line(words: string): Promise<string | null>;
  rows(words: string): Promise<Row[]>;
  /** One of those rows, found again: what it says now and, for `name`, its things so named. Null when it is gone or changed. */
  row(index: number, row: Row, name: string | null): Promise<{ text: string; things: { handle: string; name: string }[] } | null>;
  /** The page as it is, to tell whether a loop round changed anything. */
  signature(): Promise<string>;
  /** A short look at the page, with handles the next call can use. */
  look(): Promise<string[]>;
  mask(text: string): string;
}

class Stop extends Error {
  constructor(readonly at: string, readonly why: string, readonly seen: string[] = []) { super(why); }
}
class Done extends Error {}

const origin = (url: string): string => {
  if (url.startsWith("file:")) return "file:";
  try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? parsed.origin : ""; } catch { return ""; }
};

/** Notes a step's answer must not lose when the plan's answer is only what it returns. */
const NOTE = /^(the page showed an alert|the page asked|a download of|captcha:)/;

export async function runPlan(plan: readonly Node[], host: PlanHost): Promise<{ lines: string[]; failed: boolean }> {
  const quiet = hasReturn(plan);
  const started = Date.now();
  const said: string[] = [];
  const notes: string[] = [];
  const clicked: string[] = [];
  const values: { label: string; value: string }[] = [];
  const kept = new Map<string, { value: string; origin: string }>();
  const done = new Set<string>();
  const rows: { index: number; row: Row }[] = [];
  const rounds: string[] = [];
  const sites = new Set<string>();
  const start = origin(await host.url());
  if (start !== "") sites.add(start);
  let steps = 0;
  let skipped = 0;
  let ids = 0;
  const idOf = new Map<Node, number>();

  const say = (line: string): void => { if (!quiet) said.push(line); };
  const inTime = (line: string): void => { if (Date.now() - started > LIMITS.ms) throw new Stop(line, `the plan has run for ${LIMITS.ms / 1000} seconds`); };

  /** `{name}` in a step, put in as one quoted word's text: a value never becomes more words or another step. */
  const fill = async (line: string): Promise<string> => {
    if (!/\{[A-Za-z_]\w*\}/.test(line)) return line;
    const words = splitWords(line);
    const verb = (words[0]?.text ?? "").toLowerCase();
    const looks = /^(wait|find|read)$/.test(verb);
    if (/^(open|go|new|upload)$/.test(verb)) throw new Stop(line, `will not put a remembered value into ${verb}: a page's words stay out of addresses and files`);
    const here = origin(await host.url());
    return words.map((word) => {
      let used = false;
      const text = word.text.replace(/\{([A-Za-z_]\w*)\}/g, (_whole, name: string) => {
        const value = kept.get(name);
        if (value === undefined) throw new Stop(line, `nothing is remembered as ${name}`);
        if (!looks && value.origin !== here) throw new Stop(line, `will not use ${name} here: it was read from ${value.origin}, and a value is used only on the site it came from`);
        used = true;
        return value.value;
      });
      return word.quoted || used ? `"${text.replace(/[\\"]/g, "\\$&")}"` : text;
    }).join(" ");
  };

  const found = async (line: string, name: string | null): Promise<NonNullable<Awaited<ReturnType<PlanHost["row"]>>>> => {
    const current = rows.at(-1);
    if (current === undefined) throw new Stop(line, "this row is only inside for each row");
    const row = await host.row(current.index, current.row, name);
    if (row === null) throw new Stop(line, `the row ${quote(current.row.head)} is no longer on the page`);
    return row;
  };

  const step = async (node: Extract<Node, { kind: "step" }>, last: boolean): Promise<void> => {
    inTime(node.line);
    if (++steps > LIMITS.steps) throw new Stop(node.line, `a plan runs ${LIMITS.steps} steps at most`);
    let line = await fill(node.line);
    /** The thing's name as the plan wrote it. */
    const written = splitWords(node.line);
    const verb = (written[0]?.text ?? "").toLowerCase();
    const quoted = written.slice(1).filter((word) => word.quoted);
    // The words that can name what gets clicked: a click's or check's target; a dropdown and its option. A remembered value names nothing.
    const named = (/^(click|double|right|check|uncheck)$/.test(verb) ? quoted.slice(0, 1) : verb === "select" ? quoted : [])
      .map((word) => word.text).filter((text) => !/\{[A-Za-z_]\w*\}/.test(text));
    // click "Archive" in this row: the thing so named inside the row, by its handle.
    const here = /\s+in\s+this\s+row$/i.exec(line);
    if (here !== null) {
      const words = splitWords(line.slice(0, here.index));
      const at = words.findIndex((word, index) => index > 0 && word.quoted);
      if (at === -1) throw new Stop(node.line, 'in this row needs the thing in quotes: click "Name" in this row');
      const name = words[at]!.text;
      const row = await found(node.line, name);
      const kind = /^type/i.test(words[0]!.text) ? /^f/ : /^select/i.test(words[0]!.text) ? /^[sf]/ : /^(un)?check/i.test(words[0]!.text) ? /^c/ : null;
      const fitting = kind === null || row.things.length < 2 ? row.things : row.things.filter((thing) => kind.test(thing.handle));
      if (fitting.length !== 1) throw new Stop(node.line, fitting.length === 0 ? `nothing in the row ${quote(row.text.slice(0, 60))} says ${quote(name)}` : `several things in the row ${quote(row.text.slice(0, 60))} say ${quote(name)}`);
      line = words.map((word, index) => (index === at ? fitting[0]!.handle : word.quoted ? `"${word.text.replace(/[\\"]/g, "\\$&")}"` : word.text)).join(" ");
    }
    if (!idOf.has(node)) idOf.set(node, ++ids);
    let acted: Target | null = null;
    const guard = (click: Target): string | null => {
      const answers = (named.length === 0 ? [null] : named).map((words) => mayClick({ target: click, named: words }));
      if (!answers.includes(null)) return answers[0]!;
      if (click.handle !== null && !SAFE.test(click.handle) && commits(click)) {
        const key = `${idOf.get(node)}/${rows.map((one) => one.index).join("/")}`;
        if (done.has(key)) return `will not click ${quote(click.name)} a second time from the same line: it may commit twice`;
        done.add(key);
      }
      acted = click;
      return null;
    };
    const outcome = await host.step(line, last, guard);
    if (!quiet) said.push(...outcome.lines);
    else notes.push(...outcome.lines.filter((said) => NOTE.test(said)));
    if (outcome.failed !== null) throw new Stop(node.line, outcome.failed, outcome.lines.filter((said) => said !== outcome.failed && !said.startsWith("> ")));
    const click = acted as Target | null;
    if (click !== null) clicked.push(click.name);
    if (outcome.captcha) throw new Stop(node.line, "the page asks for a human check");
    const site = origin(outcome.url);
    if (site === "") return;
    // Where the plan's own open lines lead is the plan's; anywhere else a step wanders to is not.
    if (/^(open|go|new)$/.test(verb)) sites.add(site);
    else if (sites.size === 0) sites.add(site);
    else if (!sites.has(site)) throw new Stop(node.line, `it landed on another site, ${site}; a plan stays on the site it started on and those its open lines name`);
  };

  const holds = async (condition: Condition, line: string): Promise<boolean> => {
    switch (condition.kind) {
      case "says": return (await host.says(condition.words)) !== condition.not;
      case "there": return (await host.match(condition.name)).length > 0;
      case "invalid": {
        const fields = await host.match(condition.field);
        if (fields.length === 0) throw new Stop(line, `nothing here says ${quote(condition.field)}`);
        return fields.some((field) => /\binvalid\b/.test(field.states));
      }
      case "row": return (await found(line, null)).text.toLowerCase().includes(condition.words.toLowerCase());
    }
  };

  const read = async (value: Value, line: string): Promise<{ label: string; value: string }> => {
    switch (value.kind) {
      case "text": {
        const text = await host.line(value.words);
        if (text === null) throw new Stop(line, `nothing on the page says ${quote(value.words)}`);
        return { label: value.words, value: text };
      }
      case "value": {
        const fields = (await host.match(value.words)).filter((thing) => /^[fsc]/.test(thing.handle));
        if (fields.length !== 1) throw new Stop(line, fields.length === 0 ? `no field here says ${quote(value.words)}` : `several fields say ${quote(value.words)}`);
        const field = fields[0]!;
        return { label: value.words, value: field.handle.startsWith("c") ? (/(^| )checked\b/.test(field.states) ? "checked" : "unchecked") : field.value };
      }
      case "count": return { label: `rows that say ${value.words}`, value: String((await host.rows(value.words)).length) };
      case "row": return { label: "row", value: (await found(line, null)).text };
      case "name": {
        const remembered = kept.get(value.name);
        if (remembered === undefined) throw new Stop(line, `nothing is remembered as ${value.name}`);
        return { label: value.name, value: remembered.value };
      }
    }
  };

  const run = async (nodes: readonly Node[], tail: boolean): Promise<void> => {
    for (const [index, node] of nodes.entries()) {
      const last = tail && index === nodes.length - 1;
      inTime(node.line);
      switch (node.kind) {
        case "step": await step(node, last); break;
        case "if": {
          const yes = await holds(node.condition, node.line);
          say(`> ${node.line}: ${yes ? "yes" : "no"}`);
          const body = yes ? node.then : node.otherwise;
          if (body.length === 0) skipped++;
          else await run(body, last);
          break;
        }
        case "repeat": {
          let round = 0;
          while (!(await holds(node.condition, node.line))) {
            if (round === node.max) throw new Stop(node.line, `it still does not hold after ${round} rounds`);
            const before = await host.signature();
            rounds.push(`round ${++round} of ${node.line}`);
            await run(node.body, false);
            if ((await host.signature()) === before && !(await holds(node.condition, node.line))) throw new Stop(node.line, "the last round left the page as it was, so another would too");
            rounds.pop();
          }
          if (round === 0) skipped++;
          say(`> ${node.line}: ${round} ${round === 1 ? "round" : "rounds"}`);
          break;
        }
        case "each": {
          const matched = await host.rows(node.words);
          if (matched.length > LIMITS.rounds) throw new Stop(node.line, `${matched.length} rows say ${quote(node.words)}; a loop takes ${LIMITS.rounds} at most: use words fewer rows say`);
          say(`> ${node.line}: ${matched.length} ${matched.length === 1 ? "row" : "rows"}`);
          if (matched.length === 0) skipped++;
          for (const [at, row] of matched.entries()) {
            rows.push({ index: at, row });
            rounds.push(`row ${at + 1} of ${matched.length}, ${quote(row.head)}`);
            await found(node.line, null);
            await run(node.body, false);
            rounds.pop();
            rows.pop();
          }
          break;
        }
        case "remember": {
          const value = await read(node.value, node.line);
          kept.set(node.name, { value: value.value, origin: origin(await host.url()) });
          say(`${node.name} = ${quote(value.value.slice(0, LIMITS.value))}`);
          break;
        }
        case "return": {
          for (const value of node.values) values.push(await read(value, node.line));
          throw new Done();
        }
      }
    }
  };

  const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const counted = (names: readonly string[]): string => {
    const times = new Map<string, number>();
    for (const name of names) times.set(name, (times.get(name) ?? 0) + 1);
    return [...times].map(([name, count]) => `${quote(clip(name, 40))}${count > 1 ? ` ×${count}` : ""}`).join(", ");
  };
  const summary = (): string => `done: ${steps} ${steps === 1 ? "step" : "steps"} in ${((Date.now() - started) / 1000).toFixed(1)} s${skipped > 0 ? `; ${skipped} ${skipped === 1 ? "block" : "blocks"} skipped` : ""}`;

  try {
    await run(plan, true);
  } catch (error) {
    if (!(error instanceof Done)) {
      const stop = error instanceof Stop ? error : new Stop("a step", `failed: ${error instanceof Error ? error.message : String(error)}`);
      const lines = [...said, ...notes];
      lines.push(`stopped at ${quote(clip(stop.at, 80))}${rounds.length > 0 ? ` (${rounds.join("; ")})` : ""}: ${stop.why}`);
      lines.push(`${steps > 0 ? `${steps} ${steps === 1 ? "step" : "steps"} had started` : "no step had run"}${clicked.length > 0 ? `; already clicked: ${counted(clicked)}` : "; nothing was clicked"}`);
      if (kept.size > 0) lines.push(`remembered: ${clip([...kept].map(([name, one]) => `${name} = ${quote(clip(one.value, 80))}`).join("; "), 400)}`);
      // With the changes already sent step by step, only a quiet plan needs them again.
      const seen = quiet && stop.seen.length > 0 ? stop.seen : [];
      const look = seen.length > 0 ? seen : await host.look();
      lines.push(clip(look.join("\n"), LIMITS.look));
      return { lines: lines.map((line) => host.mask(line)), failed: true };
    }
  }
  if (!quiet) return { lines: [...said, ...(skipped > 0 ? [summary()] : [])].map((line) => host.mask(line)), failed: false };
  let room: number = LIMITS.values;
  const returned = values.map((one) => {
    const text = clip(host.mask(one.value), Math.min(LIMITS.value, Math.max(1, room)));
    room -= text.length;
    return values.length === 1 ? quote(text) : `${one.label}: ${quote(text)}`;
  });
  return { lines: [summary(), ...[...new Set(notes)].map((line) => host.mask(line)), ...returned], failed: false };
}
