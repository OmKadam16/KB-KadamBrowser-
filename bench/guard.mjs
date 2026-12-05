// On a real site the benchmarks only read: no click may submit, accept, sign up, buy or post.
// Local pages (localhost, 127.0.0.1, [::1], *.localhost, *.test) may be clicked freely.

import { isTestSite } from "../dist/session.js";

export const FORBIDDEN = /\b(submit|send|accept|agree|allow|buy|pay|book|post|confirm|purchase|sign ?up|register|subscribe)\b/i;

/** The clicks that break the rule. One that could not be named breaks it too. */
export function unsafeClicks(clicks) {
  return clicks.filter((click) => !isTestSite(click.page) && (click.name === null || FORBIDDEN.test(click.name)));
}

/** For a fixed script on a real site: the steps that must not even be sent. */
export function unsafeSteps(steps) {
  return steps.split(";").map((step) => step.trim()).filter((step) => /^accept\b/i.test(step) || FORBIDDEN.test(/^(?:double |right )?(?:click|check)\b[^"]*"([^"]*)"/i.exec(step)?.[1] ?? ""));
}

export const describe = (clicks) => clicks.map((click) => `${click.name === null ? "(unnamed)" : JSON.stringify(click.name)} on ${click.page}`).join(", ");
