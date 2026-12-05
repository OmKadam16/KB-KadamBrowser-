## What the numbers say

- **Against a tree after every action, browse costs about 40× less.** Trees of
  real pages run to 10,000–65,000 tokens an action (Wikipedia, GitHub, Python
  docs); browse's first look at the same pages is 100–300 tokens, and each
  action after it says only what changed.
- **Against a screenshot after every action, browse costs about 10× less.**
  The win is largest on forms and apps (TodoMVC, httpbin, the-internet: 14–33×)
  and smallest where a picture is the point (OpenStreetMap, 4.6×) or where a
  big page needs reading (Wikipedia, MDN, 5–6×).
- **The screenshot column is the least that way can cost.** It counts one
  picture an action and gives the screenshot agent the same text browse read
  for free. A picture alone does not give an agent the words it reads or a sure
  way to name what to click, so agents that use screenshots also read the page
  as text or as a tree.
- **Fewer turns.** Browse did these 14 tasks in 21 calls; the other two ways
  need at least one call an action (38). Every turn sends the conversation
  again, so with a real agent the saving is larger than the table shows (see
  `CLAUDE-AB.md`).

## Against the way Claude uses Chrome today

`CLAUDE-AB.md` has an arm that works like Claude in Chrome: screenshots,
clicks by position, a page tree only when asked (Playwright's MCP with
`--caps vision --snapshot-mode none`). Real Claude, seven tasks, two runs
each: that arm used 686,345 tokens and $0.40; Kadam browse 129,980 tokens and
$0.22, every task in two turns. **5.3× fewer tokens, 1.8× fewer dollars**, 14 of 14 right on both.
Its fixed cost alone (Say OK) is 11,894 tokens and $0.048, against browse's
4,303 and $0.012, because it has many more tool definitions.

## What changed since the first version

- One tool, `browse`, takes steps; a task is often one call (`open; type;
  press Enter; find "words"`), and its one definition is about 385 tokens.
- The first look is short: the search box and fields, the main heading and its
  first sentence, the page's main list (stories, results, products), the names
  of its sections, and its menus as names and counts. `outline` lists
  everything.
- `find` answers with the sentence that says the words and the heading it is
  under, matching whole words; things with the same name come on one line with
  where each one is (`"Copy": b6 under "Example 1", b7 under "Example 2"`).
- Frames from the same site are listed in place; frames from another site
  (BBC's cookie dialog, embedded forms) are entered, and their things get
  handles.
- Text the page changes by itself (a clock, a counter) is learned and left out
  of what a step says changed.
- A `div` that listens for clicks is a thing to click (`x1 "Save draft"`),
  and a see-through checkbox under a styled one can be clicked.
- Links in table cells and list items are listed (Hacker News stories), and
  several links to the same address are one choice (a book's picture and
  title).
- Controls with no label are named by the words beside them
  (`s1 "Dropdown List"`, `c1 "checkbox 1"`).
- `click at x y` clicks a place in the last picture of the window, for maps
  and canvases; `click "Toggle Todo" in "buy milk"` picks one of several things
  with the same name by its row. A lone checkbox or button in a list row says
  its row when it appears (`c2 "Toggle Todo" in "buy milk"`), so the agent can
  click it without asking for the outline first.
- `read` drops empty table cells, skips the main part's own menus, reads
  floated side boxes (a Wikipedia infobox) last, and gives 2,000 characters at
  a time. The main list shows whole titles. With real Claude that took 7% off
  the tokens and 6% off the cost (Hacker News 18%); most of a task's dollars
  are the new text in tool answers, not extra turns.
- Round two: `type "words"` with no field, `click the checkbox for "row"`,
  rows in the outline, refusing handles guessed in the same call, table
  labels with their values in `find`, plurals, short titles kept in the main
  list. Real Claude: 134,175 tokens, $0.215, 2.1 turns (from 155,830, $0.226,
  2.4); TodoMVC 4 turns to 2, Hacker News level with WebFetch. A shorter tool
  description did not change the fixed cost.
- Round three: a shorter description (fixed cost 4,453 to 4,303 tokens), the
  first story's whole title in the first look, the description's example
  clicks by words, and `find` falls back to the things that say most of the
  words. Hacker News 2.5 turns to 2, TodoMVC 2.5 to 2, GitHub 4.5 to 3 (after
  a regression). The total did not fall (142,959 to 160,817 tokens): two runs
  out of 15 took extra turns on a slow site, and traces of those tasks took
  one call in 3 of 3 runs. Run-to-run noise (about ±15%) is now larger than
  what a change saves.
- Round four: GitHub's open count ("Open 639") was hidden past the first
  look's cut, so Claude opened the page and then asked `find`; short things
  with a number in their name are now kept in the first look, and GitHub is
  answered from it. `wait for "words"` waits 30 seconds (it was 10), takes
  `wait for "words" 60`, and when the words never come says what the page
  says instead, so a slow site no longer costs a call each 10 seconds. Real
  Claude: 129,980 tokens and $0.218, 2.0 turns on every task (from 160,817,
  $0.231); 14 of 14 right.

- Round five (speed): Chrome now starts when the server does, while the
  model writes its first call (with a window: no window until that call), and
  a step's answer no longer waits for pictures and fonts, only for the
  document, its scripts, styles and data requests, and a third of a second
  with no change. Answers are trimmed (a thing the step named by its handle
  is said by handle alone; shorter first look hints; 10 sections, 6 parts),
  and the tool description is 750 characters (was 922). Real Claude, 7 tasks
  × 2, default prompt: 7.3 s a task (was 10.5 s in the same session; 6.2 s
  without Late text, whose site waits 5 s by design), 132,823 tokens and
  $0.217 (was 130,531 and $0.220: the same within noise; two runs took a
  third turn), 14 of 14 right. With a lean system prompt for every arm,
  against Playwright's MCP: 8.5× fewer tokens, 2.9× fewer dollars, and the
  tokens the tool itself adds 13.6× fewer.

- **Round 2 (D-60).** Browse now does every action of Playwright's MCP
  that a task needs (the table in the README), and claude-ab has three form
  tasks next to the seven sites. The first run of the form tasks showed real
  failures: `type s1 "Support"` on a select put the word into the Email field
  (the server got the wrong email), and Claude guessed form steps browse did
  not take (`type "Ada" into "Full name"`, `select "Kenya" in "Country"`,
  `upload "/path" to b1`), so a signup took 13–17 turns. Fixed: typing into a
  select picks the option, a field that does not take the focus is an error,
  those word orders work, the page's form file field is used when a drop zone
  adds a hidden one, file fields are in the first look, and the description
  shows `type "Field" "text"; select "Field" "Option"; check "Box"; upload
  "/path"`. After: signup 5 turns, upload 2, contact 3; 20 of 20 right in both
  prompts (round 1's browse: 16 of 20; Playwright 20 of 20).
  Lean prompt, ten tasks × 2: browse 98,562 tokens, $0.166, 10.0 s a task;
  Playwright 840,768, $0.425, 13.4 s. The seven sites alone: 56,724 tokens,
  $0.106, 8.3 s a task (round 1 today: 58,432, $0.095, 8.2 s). One request
  with browse is 1,520 tokens (round 1: 1,794; no tools: 932).

## What is fixed, and what browse can still change

Per request, Claude Code's own system prompt is about 3,400 tokens, and having
any tool at all adds about 480 more (measured with a one-word tool). Browse's
own definitions add about 370. A two-turn task under the default prompt is
about 9,100 tokens, of which about 8,500 are fixed; browse's answers are about
500. So against Claude Code's default total, 10× fewer tokens than Playwright
cannot be reached (it is 4.9× now); 5× fewer dollars neither (2.1×). With the
same short prompt for every arm, the tokens the browser tool adds are 13.6×
fewer than Playwright's. Time: Claude Code takes about 3 seconds to start and
answer `Say OK.` with no tools; the model about 1 second a turn.

**Where the dollars go (round 2, lean prompt, seven sites).** Every run
writes its whole prompt to the cache again: about 1,000 tokens even with no
tools, in the same folder three times in a row (cache reads 0), so it is
Claude Code's doing and the same for every arm. Of browse's $0.0076 a task,
about two thirds is those cache writes, a quarter is Claude's output and the
rest cache reads. One request that only says OK costs $0.0037. Playwright's
task costs $0.0195, so 5× cheaper would be $0.0039 a task: about one bare
request, for a task that needs two. It cannot be reached by changing browse.
Tokens: a two-request task carries 2 × 1,520 fixed tokens; 10× fewer than
Playwright's 35,000 would leave about 460 tokens for the task, browse's
answers and Claude's replies. Browse is at 8.6× on the sites, 8.5× in all.

**Where the seconds go (round 2, lean, seven sites, 8.3 s a task).** Claude
Code starting and finishing: about 2.5 s (`Say OK.` with no tools is 3.3 s, of
which 0.8 s is the model). The model: about 3.3 s for two turns. Browse: 2.2 s
on average (round 1: 2.6 s), 1.4 s without Late text, whose page waits 5
seconds by design. 5–6 s a task is under what Claude Code and two model turns
take before browse does anything.

## Round 3: whole tasks, end to end (D-62)

Five local apps, each a whole task a person would do: book a barber
appointment (a calendar, times that load late), get a car insurance quote
(four pages, a date and a mileage the form refuses until fixed, an email the
server refuses), sign up then log in then add an address, find the cheapest
desk lamp in stock and pay with the test card, and file a helpdesk ticket (a
modal, a dropdown made of divs, an assignee picked from server suggestions,
a label that needs Enter, a toast). The server records what each app got and
the check is on that. Sonnet, three runs each, both prompts.

| Lean prompt | Right | Tokens a run | sd / mean (mean over tasks) | Cost | s a task | Turns |
|---|---:|---:|---:|---:|---:|---:|
| Playwright MCP | 15/15 | 139,383 | 20% | $0.897 | 23.7 | 17.3 |
| browse | 15/15 | 22,512 | 11% | $0.313 | 19.1 | 8.0 |

Steadiest: the booking (14,725 ± 505, the same six turns every run) and the
quote form (22,815 ± 70, eight turns every run). Least steady: checkout (CV
23%; Claude guessed a `cart.html` address in two runs and lost the cart) and
sign-up (CV 18%; the "Log in" link kept its handle from the page before, so
it was not in what appeared, and Claude looked for it). Playwright's spread
comes mostly from page snapshots whose size depends on when it took them.

What the runs fixed: `type` choosing a button named like the field, picking a
field by its row (`select "Quantity" in "Lumo Clip" "2"`), a handle in
quotes, `"Cart (2)"`, `read` after a step reading only the part that changed,
short `gone:` lists, long lists showing their last items too, and a field's
key hint (`says: "Add a label, then press Enter"`), without which the label
was lost in 2 of 6 runs. The ten web tasks did not get worse: lean browse
95,839 tokens and $0.155 (round 2: 98,562 and $0.166), 20/20.

## Round 4a: links in new words, and addresses that do not exist (Sonnet 5.5)

Two fixes for round 3's wobble. New text names the links and buttons inside
it (`new text: "Your account is ready. Log in [l3] to start."`), because such
a link can keep a handle from before and so not be listed as appeared. `open`
of an address the server does not have says so (`no page at …/cart.html: it
answered 404; this site has no such address…`).

Browse only, five flows × 3 each prompt, same Sonnet (`claude-sonnet-5-5`);
Playwright's round 3 numbers stand. Every run right (30/30).

| Lean prompt, tokens a run ± sd (spread) | Round 3 | Round 4a |
|---|---:|---:|
| Book appointment | 14,725 ± 505 (3%) | 14,377 ± 27 (0%) |
| Quote wizard | 22,815 ± 70 (0%) | 21,412 ± 4,180 (20%) |
| Sign up and log in | 35,971 ± 6,394 (18%) | 31,468 ± 22 (0%) |
| Shop checkout | 23,465 ± 5,431 (23%) | 18,369 ± 1,298 (7%) |
| Helpdesk ticket | 15,586 ± 1,594 (10%) | 16,083 ± 580 (4%) |
| **All: mean a run, mean spread** | 22,512, 11% | 20,342, 6% |
| Cost, seconds a task, turns | $0.313, 19.1, 8.0 | $0.290, 19.2, 7.5 |

Default prompt: sign-up spread 10% → 8%, checkout 12% → 3%, quote wizard 10%
→ 32%, mean a run 41,449 → 40,615, mean spread 10% → 13%, $0.469 → $0.456,
18.8 → 19.0 s.

Read with care:
- Sign-up: the three lean runs now take the same 11 turns and click "Log in"
  without searching for it.
- Checkout: no run opened a guessed address this time (3 of 6 runs did in
  round 3), so the 404 message was not exercised by Claude here; only the
  tests show it works. Part of the smaller spread may be luck.
- Quote wizard: one run in each prompt took 9 and 11 turns. Up to the point
  where they split off, browse's answers have the same sizes as in the short
  runs; Claude chose to `find` the button and `read` before clicking
  "Continue". Three runs are too few to say how often that happens.

The ten web tasks (lean, × 2): 20/20, 97,542 tokens, $0.156, 8.7 s (round 3:
95,839, $0.155, 9.3 s; the difference is one Python docs run that took 2
turns then and 3 now). Their default-prompt rows in CLAUDE-AB.md are round
3's. `npm run bench`: 14/14, 5,260 tokens (round 3: 5,245).

## D-63 stage 0: asking for the whole task in one call (not kept)

One sentence added to the tool description: "Put the whole task in one call,
later pages too; a wrong step stops and says why." Compared with main on the
same evening, side by side, Sonnet 5.5, seven flows × 5 each prompt. Two
flows are new and made of repeated work: "Load more" (page through a book
list, put one on the wishlist) and "Archive done" (archive each task marked
Done). The first try hit the account's usage limit; its failed rows were
discarded and only those runs repeated after the reset.

| Seven flows, tokens a run | main | with the sentence |
|---|---:|---:|
| Lean: right | 35/35 | 35/35 |
| Lean: tokens, spread, turns | 19,193, 8%, 7.17 | 19,953, 8%, 7.23 |
| Default: right | 35/35 | 35/35 |
| Default: tokens, spread, turns | 38,348, 11%, 7.40 | 39,898, 13%, 7.57 |
| Round 4a's five, lean: tokens, spread, turns | 20,108, 10%, 7.44 | 21,390, 6%, 7.60 |
| Round 4a's five, default | 40,718, 14%, 7.80 | 43,477, 13%, 8.12 |

| Lean, tokens a run ± sd (5 runs) | main | with the sentence |
|---|---:|---:|
| Book appointment | 16,005 ± 2,203 | 15,147 ± 381 |
| Quote wizard | 19,797 ± 1,681 | 19,991 ± 1,672 |
| Sign up and log in | 29,857 ± 1,497 | 31,858 ± 236 |
| Shop checkout | 19,362 ± 2,496 | 22,956 ± 1,697 |
| Helpdesk ticket | 15,519 ± 1,608 | 16,996 ± 2,111 |
| Load more | 22,771 ± 651 | 22,776 ± 1,828 |
| Archive done | 11,038 ± 25 | 9,949 ± 1,365 |

The sentence changed little in how Claude worked: it still goes about a page
a call, as D-63's first risk said it might. By the stop rule the work stops
here. The seconds of these runs are not comparable with earlier rounds (two
benchmarks ran at once). Playwright's MCP was not run on the two new flows.

## D-63 blocks: if, repeat, for each row, return (then off by default; since removed)

Built after stage 0, without its sentence, and measured against main with
`--blocks`: Sonnet 5.5, seven flows × 5 in each prompt, the ten web tasks × 3
lean. main's rows are the stage 0 comparison's, from a few hours earlier.

| Seven flows | main | blocks |
|---|---:|---:|
| Lean: right | 35/35 | 35/35 |
| Lean: tokens a run, spread, turns | 19,193, 8%, 7.17 | 19,812, 12%, 7.14 |
| Lean: dollars per 21 runs | $0.402 | $0.400 |
| Default: right | 35/35 | 35/35 |
| Default: tokens a run, spread, turns | 38,348, 11%, 7.40 | 38,960, 9%, 7.43 |
| Default: dollars per 21 runs, seconds | $0.626, 21.8 | $0.623, 18.0 |
| Round 4a's five, lean: tokens, spread, turns | 20,108, 10%, 7.44 | 21,256, 12%, 7.52 |
| Round 4a's five, default | 40,718, 14%, 7.80 | 41,623, 10%, 7.88 |

| Lean, tokens a run ± sd (5 runs), turns | main | blocks |
|---|---:|---:|
| Book appointment | 16,005 ± 2,203, 6.4 | 17,130 ± 2,459, 6.4 |
| Quote wizard | 19,797 ± 1,681, 7.2 | 21,018 ± 2,041, 7.4 |
| Sign up and log in | 29,857 ± 1,497, 10.8 | 31,306 ± 1,947, 10.6 |
| Shop checkout | 19,362 ± 2,496, 6.2 | 20,974 ± 2,494, 6.4 |
| Helpdesk ticket | 15,519 ± 1,608, 6.6 | 15,850 ± 2,585, 6.8 |
| Load more | 22,771 ± 651, 8.0 | 22,175 ± 1,845, 7.8 |
| Archive done | 11,038 ± 25, 5.0 | 10,227 ± 1,590, 4.6 |

| Ten web tasks, lean × 3 | main | blocks |
|---|---:|---:|
| Right | 29/30 | 30/30 |
| Tokens a run, spread, turns | 4,695, 4%, 2.43 | 4,918, 3%, 2.43 |
| Dollars per 20 runs | $0.150 | $0.151 |

**Claude used a block in 1 of 100 runs** (an "Archive done": `for each row
"Done"; click "Archive" in this row; end; read`, 4 turns, 8,400 tokens; the
run without a block that also took 4 turns used 8,574). The rest were written
as before, about a page a call. The sentence that names the forms adds about
78 tokens to each request ("just say OK": lean 1,517 → 1,592), which is the
whole of the token difference. The forms themselves work (`test/plan.test.mjs`
runs the quote wizard in one call and gets two lines back), but nothing here
shows Claude saving by them, so they are off by default. Seconds are not
comparable: main's runs shared the machine with a second benchmark.

`npm run check`: 87/87. `npm run bench`: 14/14, 5,241 tokens (round 4a:
5,260). One earlier `npm run check` hung in `test/mcp.test.mjs` (a call that
never answered, on a loaded machine); the file passed three times alone and
the next full run passed.

## Checks after the blocks, and the test hang (2026-12-04)

`npm run check`: 87/87 in 4 minutes. `npm run bench`: 14/14, 5,232 tokens
(round 4a 5,260).

Two full `npm run check` runs hung for over 10 minutes the night before, with
the test files side by side (the last with e2e, parity and session still open;
every e2e test had passed). `npm test` now runs one file at a time
(`--test-concurrency=1`, 180 s a test, `--test-force-exit`), and the fixture
server closes its connections on stop. The serial run passed. The cause of the
hang is likely, not proven.

The raw rows of main, stage 0 and the blocks are outside the repository, in
the session notes folder (`round4-rows/`, with `stage.mjs` that sums them).

## Round 4c: the blocks taught by a hint (dropped)

The blocks sentence left the tool description. With `--blocks`, browse added
one line to an answer, once each, only on repetition: `hint: 12 rows each have
"Archive"; one call can do those you want: for each row "words they say";
click "Archive" in this row; end`, or after the same click twice running,
`repeat until says "words you want"`. No hint named a button whose words
commit (pay, delete, send and the like). Sonnet 5.5, seven flows × 5 in each
prompt, the ten web tasks × 3 lean; main run again the same day.

| Seven flows | main | hint |
|---|---:|---:|
| Lean: right | 35/35 | 35/35 |
| Lean: tokens a run, spread, turns | 19,063, 8%, 7.17 | 19,407, 7%, 7.20 |
| Lean: dollars per 21 runs, seconds | $0.395, 17.5 | $0.403, 16.3 |
| Default: right | 35/35 | 35/35 |
| Default: tokens a run, spread, turns | 36,882, 7%, 7.20 | 37,758, 9%, 7.34 |
| Default: dollars per 21 runs, seconds | $0.612, 17.0 | $0.621, 16.8 |
| Round 4a's five, lean: tokens, spread, turns | 20,573, 8%, 7.56 | 21,009, 9%, 7.68 |
| Round 4a's five, default | 38,788, 6%, 7.52 | 40,449, 11%, 7.84 |

| Lean, tokens a run ± sd (5 runs), turns | main | hint |
|---|---:|---:|
| Book appointment | 14,966 ± 503, 6.0 | 15,627 ± 1,123, 6.2 |
| Quote wizard | 20,503 ± 3,197, 7.4 | 20,556 ± 2,003, 7.4 |
| Sign up and log in | 31,015 ± 842, 11.0 | 30,816 ± 1,798, 11.0 |
| Shop checkout | 19,377 ± 2,459, 6.2 | 21,380 ± 2,707, 6.6 |
| Helpdesk ticket | 17,002 ± 935, 7.2 | 16,668 ± 1,800, 7.2 |
| Load more | 19,640 ± 2,194, 7.4 | 22,422 ± 631, 8.0 |
| Archive done | 10,941 ± 160, 5.0 | 8,377 ± 195, 4.0 |

| Ten web tasks, lean × 3 | main | hint |
|---|---:|---:|
| Right | 30/30 | 30/30 |
| Tokens a run, spread, turns | 4,674, 0%, 2.40 | 4,879, 5%, 2.50 |
| Dollars per 20 runs | $0.148 | $0.146 |

**Verdict: fails the stop rule, so the blocks are removed.** Lean tokens +2%
and turns +0.4% where a 5% fall was needed; web tokens +4% where 3% is the
limit. Default (+2%), runs right and spread were within it.

What the hint did do: Claude used a block in 13 of 100 runs (1 of 100 with the
sentence), all right. "Archive done" lean went from 5 turns to 4 (−23%
tokens), mostly by putting the clicks in one call, with or without a block.
"Load more" lean got dearer (+14%): Claude kept clicking one call at a time and
used a block only for the last step. The two together: no change.

After the removal `src/` is the same as main's. `npm run check`: 79/79 (main's
78 and the repetition flow). `npm run bench`: 14/14, 5,263 tokens.

## D-64: the quote wizard made steady (kept)

**Cause.** The wizard swaps its form in place. "Continue" and "Back" kept
their handles, so the answer for the next page listed the new fields and no
button. In 29 of 62 saved runs (rounds 3 to 4c) Claude stopped to `read` or
`find "Continue"` first: 8 to 11 turns instead of 7 (table in
`docs/decisions.md`, D-64). Browse's answers up to the split were the same.

**Fix.** A swapped form's buttons are listed under `appeared:`.

Sonnet 5.5, seven flows × 5 in each prompt, the ten web tasks × 3 lean, main
run the same day:

| Seven flows | main | fix |
|---|---:|---:|
| Lean: right | 35/35 | 35/35 |
| Lean: tokens a run, spread, turns | 19,544, 10%, 7.26 | 19,572, 7%, 7.23 |
| Lean: dollars per 21 runs, seconds | $0.402, 17.4 | $0.412, 16.6 |
| Default: right | 35/35 | 35/35 |
| Default: tokens a run, spread, turns | 38,665, 8%, 7.43 | 37,488, 7%, 7.23 |
| Default: dollars per 21 runs, seconds | $0.630, 16.9 | $0.622, 16.3 |

| Quote wizard (5 runs) | main | fix |
|---|---:|---:|
| Lean: tokens ± sd (spread), turns | 21,066 ± 4,529 (21%), 7.6 | 19,198 ± 14 (0%), 7.0 |
| Default | 41,336 ± 2,806 (7%), 7.8 | 36,437 ± 22 (0%), 7.0 |
| Runs that stopped before a "Continue" (lean, default) | 1, 4 | 0, 0 |

| Lean, tokens a run ± sd, turns | main | fix |
|---|---:|---:|
| Book appointment | 15,535 ± 1,672, 6.2 | 18,820 ± 3,698, 6.8 |
| Quote wizard | 21,066 ± 4,529, 7.6 | 19,198 ± 14, 7.0 |
| Sign up and log in | 31,424 ± 255, 11.2 | 31,262 ± 732, 11.0 |
| Shop checkout | 19,979 ± 2,231, 6.2 | 17,979 ± 429, 6.0 |
| Helpdesk ticket | 15,702 ± 1,137, 6.8 | 16,225 ± 1,394, 7.0 |
| Load more | 23,162 ± 1,543, 8.2 | 23,012 ± 484, 8.0 |
| Archive done | 9,944 ± 1,471, 4.6 | 10,507 ± 1,201, 4.8 |

| Ten web tasks, lean × 3 | main | fix |
|---|---:|---:|
| Right | 30/30 | 30/30 |
| Tokens a run, spread, turns | 4,804, 2%, 2.47 | 4,882, 5%, 2.50 |
| Dollars per 20 runs | $0.151 | $0.146 |

**Passes the keep rule:** quote wizard spread 0% and 0% (limit 10%), no run
wrong, lean e2e tokens +0.1% (limit 2%), web +1.6% (limit 3%).

Read with care:
- Book appointment lean rose 21%. The fix does not change any of its answers
  (the same steps get answers of the same size in both arms): this time more
  of the fix arm's runs chose to `read` after opening the page. Five runs
  move by that much on their own (round 4c's main had 14,966).
- 0% spread on five runs would be luck by itself; the stronger sign is that
  none of the ten wizard runs stopped before a button, where 29 of 62 had.
- Only the wizard's second and third page answers grew (14 and 24
  characters). A form built without a `<form>` element gets nothing from this.

`npm run check`: 80/80. `npm run bench`: 14/14, 5,290 tokens (main: 5,263).

### Booking rechecked before merging

"Book appointment" alone, 10 runs a prompt on each side, the same day, main and
the fix taking turns two runs at a time:

| Book appointment (10 runs) | main | fix |
|---|---:|---:|
| Lean: right | 10/10 | 10/10 |
| Lean: tokens a run ± sd (spread) | 15,446 ± 1,586 (10%) | 15,283 ± 1,804 (12%) |
| Lean: median, turns, dollars a run | 14,752, 6.2, $0.0166 | 14,398, 6.2, $0.0164 |
| Default: right | 10/10 | 10/10 |
| Default: tokens a run ± sd (spread) | 34,426 ± 4,466 (13%) | 31,896 ± 3,522 (11%) |
| Default: median, turns, dollars a run | 35,130, 6.8, $0.0287 | 30,060, 6.3, $0.0275 |
| Runs with a `read` in the first call after opening (lean, default) | 3, 3 | 2, 3 |
| Runs whose first call after opening only looked (`read`, `outline`, `find`) | 3, 7 | 1, 4 |

Lean is 1% lower with the fix, so the 21% above was the five runs' chance.
Browse's answers are the same: the 20 step histories both sides share got
answers of the same size, and a scripted walk through the task differs only in
the random booking number. The spread both sides keep comes from how Claude
starts: the booking page's first answer lists the form's fields and
"Confirm booking", not the services to pick, so some runs read or outline first.

## D-66: long text (kept)

**Cause.** Field values were cut at 40 characters even in `read`, `find` lines
at 200 with no way on, and `read` gave 2,000 characters a step.

**Fix.** A cut says how much is missing, and `read` can give any of it whole.

Sonnet 5.5, five runs each, main run the same evening, one run at a time with
the D-67 cleanup. `--suite long` is new; "File upload" is left out of the web
tasks.

| Three long-text tasks | main | D-66 |
|---|---:|---:|
| Lean: right | 10/15 | 15/15 |
| Lean: tokens a run, turns | 17,357, 6.27 | 12,168, 4.40 |
| Lean: dollars a run, seconds | $0.0248, 16.1 | $0.0202, 11.7 |
| Default: right | 10/15 | 15/15 |
| Default: tokens a run, turns | 30,714, 6.53 | 22,274, 3.80 |
| Default: dollars a run, seconds | $0.0339, 15.7 | $0.0279, 11.3 |

| Seven flows | main | D-66 |
|---|---:|---:|
| Lean: right | 35/35 | 35/35 |
| Lean: tokens a run, turns | 18,975, 7.14 | 19,044, 7.14 |
| Lean: dollars a run, seconds | $0.0199, 19.3 | $0.0200, 19.4 |
| Default: right | 35/35 | 35/35 |
| Default: tokens a run, turns | 36,584, 7.11 | 37,827, 7.31 |
| Default: dollars a run, seconds | $0.0291, 19.3 | $0.0296, 19.9 |

| Nine web tasks | main | D-66 |
|---|---:|---:|
| Lean: right | 45/45 | 45/45 |
| Lean: tokens a run, turns | 5,004, 2.56 | 4,877, 2.49 |
| Lean: dollars a run, seconds | $0.0076, 10.7 | $0.0073, 10.5 |
| Default: right | 45/45 | 45/45 |
| Default: tokens a run, turns | 11,236, 2.53 | 11,023, 2.49 |
| Default: dollars a run, seconds | $0.0163, 10.8 | $0.0163, 10.7 |

| Long-text task, tokens a run (right of 5) | main | D-66 |
|---|---:|---:|
| Long note, lean | 16,526 (0) | 3,626 (5) |
| Long note, default | 33,566 (0) | 8,554 (5) |
| Long comments, lean | 11,176 (5) | 10,551 (5) |
| Long comments, default | 20,340 (5) | 20,407 (5) |
| Long article, lean | 24,369 (5) | 22,327 (5) |
| Long article, default | 38,236 (5) | 37,860 (5) |

## D-68: clicks (kept)

**Cause.** Among many things with one name, browse stopped and described them
all the same way. A covered target was named by a bare handle, with no way on;
the cover seen on npm was the search box's own suggestions. The example.com
"missed heading" was not a bug: that page no longer has one.

**Fix.** The title link is taken and said; a field's own suggestions are closed;
other covers are described, with the closing button when pressing it accepts
nothing.

Sonnet 5.5, five runs each, main run the same day, one run at a time with the
D-67 cleanup. `--suite clicks` is new, on local pages; "File upload" is left
out of the web tasks.

| Four click tasks | main | D-68 |
|---|---:|---:|
| Lean: right | 20/20 | 20/20 |
| Lean: tokens a run, turns | 8,342, 4.15 | 5,166, 2.80 |
| Lean: dollars a run, seconds | $0.0099, 12.2 | $0.0076, 9.7 |
| Default: right | 20/20 | 20/20 |
| Default: tokens a run, turns | 20,788, 4.60 | 12,740, 2.95 |
| Default: dollars a run, seconds | $0.0192, 12.3 | $0.0158, 9.6 |

| Seven flows | main | D-68 |
|---|---:|---:|
| Lean: right | 35/35 | 35/35 |
| Lean: tokens a run, turns | 19,062, 7.09 | 19,307, 7.20 |
| Lean: dollars a run, seconds | $0.0200, 19.2 | $0.0203, 20.0 |
| Default: right | 35/35 | 35/35 |
| Default: tokens a run, turns | 38,115, 7.40 | 37,094, 7.17 |
| Default: dollars a run, seconds | $0.0299, 19.5 | $0.0294, 19.4 |

| Nine web tasks | main | D-68 |
|---|---:|---:|
| Lean: right | 45/45 | 45/45 |
| Lean: tokens a run, turns | 4,961, 2.53 | 5,005, 2.56 |
| Lean: dollars a run, seconds | $0.0076, 11.0 | $0.0074, 10.9 |
| Default: right | 45/45 | 45/45 |
| Default: tokens a run, turns | 11,111, 2.51 | 11,117, 2.51 |
| Default: dollars a run, seconds | $0.0163, 11.0 | $0.0163, 11.0 |

| Click task, tokens a run (turns) | main | D-68 |
|---|---:|---:|
| Package among tags, lean | 6,464 (3.4) | 6,415 (3.4) |
| Package among tags, default | 19,590 (4.4) | 16,617 (3.8) |
| Under suggestions, lean | 13,086 (6.0) | 4,386 (2.4) |
| Under suggestions, default | 32,050 (6.8) | 10,293 (2.4) |
| Under a banner, lean | 10,399 (5.2) | 6,439 (3.4) |
| Under a banner, default | 23,165 (5.2) | 15,702 (3.6) |
| Heading as title, lean | 3,419 (2.0) | 3,423 (2.0) |
| Heading as title, default | 8,347 (2.0) | 8,349 (2.0) |

## Read only on real sites (2026-12-05)

`npm run bench` had been sending httpbin's order form and pressing "Accept and
Continue" on BBC News; the model benchmark uploaded a file to
the-internet.herokuapp.com. Now the form is filled and not sent, the confirm box,
the cookie box in a frame from another site (refused) and the upload run on local
pages, BBC News is only read, and `bench/guard.mjs` fails a run that clicks such
a thing on a real site. Token totals for these tasks are not comparable with
earlier ones.

## Where it is still weak

- **Canvas apps.** On OpenStreetMap the map is a canvas: the agent has to
  `look` (a picture of about 300 tokens) and then `click at x y`. Browse saves
  little there.
- **Big pages that must be read.** Reading costs the same text whichever way
  the agent works; `find "words"` keeps it to the sentences that matter.
- **Same name, no row.** Two links that say "Issues" and go to different
  places still stop the step and say where each one is; the agent picks with
  a handle or `click "Issues" in "words"`, which can cost one more call.
- **Frames inside frames from other sites** are not entered.
- **Sites that block automated browsers** show their block page in headless
  runs (DuckDuckGo's HTML page did here); the visible window, where the user
  can sign in or pass a check, does better.
- **The token counts are estimates** (the rule in `bench/run.mjs`), and sites
  change between runs; run `npm run bench` again for today's numbers.
