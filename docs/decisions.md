# Kadam browse decisions

These records began in the Kadam language repository (github.com/OmKadam16/Kadam, `docs/decisions.md`) and moved here with the code.

### D-57 — Kadam browse: any website, for a few tokens a step

**Status:** accepted 2026-12-01 (the user asked for it: any website, very low
token cost, a strong point to enter the market).

**Problem.** `kadam drive` (D-53) makes checking a Kadam site cheap: about
150 tokens a step, against 2,300 to 4,000 for an accessibility tree and about
1,400 for a screenshot. But agents spend most of their browser tokens on
sites that are not Kadam sites: docs, dashboards, admin pages, the user's own
apps built with anything. Tools like the Claude in Chrome extension or
Playwright's MCP send a whole accessibility tree or a screenshot after every
step. The same idea as drive (short handles, and only what changed) works on
any page, because every page has roles, names and a DOM.

**Decision.** `kadam-browse`, an MCP server over stdio with one tool,
`browse`, that takes steps (one per line or split with `;`). It is its own
package in `browse/`, with no dependencies and no code from the Kadam
compiler, so it can ship on its own; the `kadam` command does not include it.
The tool's definition is about 385 tokens. A task is often one call:
`open en.wikipedia.org; type "Search Wikipedia" "Grace Hopper"; press Enter;
find "retired"`. A step that fails stops the rest.

- `open URL` answers with a short first look: the search box and fields, the
  main heading and its first sentence, the first things to use, the page's
  main list (stories, results, products), the names of its sections, and its
  menus as names and counts. `outline` lists everything with handles.
- `click`, `type`, `press`, `select`, `hover`, `scroll`, `back`, `forward`,
  `reload`, `wait for "words"`, `accept`: each answers with only what changed
  (a new page, dialogs, things that appeared or went, values, focus, new
  text).
- `read`, `read "Heading"`, `read l3`, `read page`, `read nav "Site"` give
  text; `find "words"` gives matching handles and the sentence that says the
  words, with the heading it is under; `look` gives a small picture;
  `click at x y` clicks a place in that picture (maps, canvases); `tabs`.
- Several things with one name are told apart by their row or heading:
  `click "Toggle Todo" in "buy milk"`, `click "Copy" under "Example 2"`.

Handles are a letter for the kind and a number. Within one page a thing keeps
its handle while it lives; across pages a thing with the same role and name
gets the same handle again, so a site's header keeps `l1`, `l2` on every page.
Nothing depends on ids or classes.

Beyond roles and names: frames from the same site are listed in place, and
frames from another site (BBC's cookie dialog, embedded forms) are entered
over the DevTools protocol and their things get handles; a `div` that listens
for clicks is a thing to click (`x1 "Save draft"`); a see-through checkbox
under a styled one can be clicked; controls with no label are named by the
words beside them; text a page changes by itself (a clock, a counter) is
learned and left out of what a step says changed.

**The browser: option 1.** A real, visible Chrome window with its own
persistent Kadam profile, `~/Kadam/browse-profile` by default (a folder the
user can see and delete; the path is said when the window opens). The user
signs in to sites there once and stays signed in. The user's everyday Chrome
and its profile are never touched. If the window is already open (another
agent session), browse attaches to it. `--headless` runs it hidden, for tests
and the benchmark.

**Later: option 2.** Driving the user's everyday Chrome through a locally
loaded extension, so the agent can use tabs the user already has open. Not
built now: it needs an extension and a native-messaging bridge, and acting in
the user's own signed-in browser needs more care.

**Safety, in the tool.** It never types into password fields or payment
fields (card number, security code, expiry, IBAN): the user signs in and pays
in the window. It does not try to get past CAPTCHAs; it says one is there and
asks the user. Downloads are refused and reported. Native confirm and prompt
boxes are cancelled and reported unless the step before says `accept`. Drive
stays as it is: it still never leaves a Kadam site.

**Weak spots, said plainly.** Canvas apps (maps, design tools, games) have no
names, so the agent has to `look` (about 300 tokens) and `click at x y`.
Frames from another site inside a frame from another site are not entered.
Sites that block automated browsers show their block page in headless runs.
Two things with one name and no row or heading to tell them apart can cost
one more call. A page that handles every click in one place (and is not
React) can still hide some controls.

**Measured.** `browse/bench/browse.mjs` runs 14 tasks on public sites
(Wikipedia, MDN, Python docs, Hacker News, GitHub, Books to Scrape, TodoMVC,
httpbin, four the-internet pages, BBC News, OpenStreetMap) with browse, with
an accessibility tree after every action (Playwright's `ariaSnapshot`) and
with a screenshot after every action; results in
`browse/bench/BROWSE-RESULTS.md`. Run of 2026-12-02 (38 actions): browse
5,526 tokens in 21 calls, all 14 tasks done; a tree after every action
219,305 (40× more, 97% less with browse); a screenshot after every action
54,827 (9.9× more, 90% less). The screenshot column is the least that way
can cost: one picture an action, plus the same text browse read.

The first version (six tools, 2026-12-01) was only 1.9× under screenshots,
because a big page's first outline cost about as much as a picture. The short
first look, `find` with sentences, one tool with many steps a call, and the
fixes above (frames, div controls, live text) made the difference.

With real Claude (`browse/bench/claude-ab.mjs`, Sonnet, seven tasks, two runs
each): Kadam browse 134,175 tokens, $0.21, 14 of 14 right, 2.1 turns a task;
Claude with Playwright's MCP 641,773 tokens, $0.46, 14 of 14; Claude alone
with WebFetch 307,872 tokens, $0.23, 12 of 14. So browse used 79% fewer
tokens than Playwright (54% less cost) and 56% fewer than WebFetch (8% less
cost, since WebFetch has a cheap model read the page; it cannot
click, type or sign in). Results: `browse/bench/CLAUDE-AB.md`.

Tracing real Claude showed where the dollars go: with prompt caching, most of
a task's cost is the new text in tool answers, not extra turns. So: a lone
checkbox or button in a list row says its row (`c2 "Toggle Todo" in "buy
milk"`), and so does each of a few things with one name; the main list shows
whole titles; `read` drops empty table cells, skips the main part's own menus,
puts floated side boxes (a Wikipedia infobox) last, and gives 2,000 characters
at a time instead of 4,000. Against the run before (167,884 tokens, $0.24,
2.5 turns): 7% fewer tokens and 6% less cost; Hacker News 18% less, Books to
Scrape 3 turns to 2. TodoMVC stays at 4 turns: open, act, click, answer.

A second round, from traces of each call: almost every task is now one call
and an answer. `type "words"` goes into the focused or only text field, so
a task can start before the agent has seen any handle; `click the checkbox
for "buy milk"` picks a kind of thing by its row; the outline says the row of
things that share a name. A handle first given out in the same call is
refused when several things of its kind are there (Claude had guessed `click
c1` and ticked "Mark all as complete"), and the answer lists them. `find`
gives a table label with its value and matches plurals ("items left" finds
"1 item left"). The main list keeps short titles in their place (a 10-letter
Hacker News title had been dropped, so the first look showed the second story
first), and the description says the first look often answers, so Claude no
longer adds `read` after `open`. Floated side boxes are read last only when
text runs beside them (Bootstrap's floated columns had pushed a book's title
to the end). Against round one (155,830 tokens, $0.226, 2.4 turns): 134,175
tokens, $0.215, 2.1 turns, 14 of 14 right; TodoMVC 4 turns to 2 ($0.0195 to
$0.0161), Hacker News $0.0180 to $0.0149 (level with WebFetch's $0.0149),
Python docs 2.5 turns to 2. GitHub went from 2 to 2.5 turns: in one run
Claude checked the tab's count (640) against the page's (638). Shortening the
tool description did not move the fixed cost of a run (about 4,330 tokens).

Round three: the comparison that matters is Claude working the way Claude in
Chrome does. `claude-ab.mjs` has a fourth arm for it, Playwright's MCP in
screenshot mode (`--caps vision --snapshot-mode none`: pictures, clicks by
position, a page tree only when asked), so the user's own Chrome is not
driven. Results (Sonnet, seven tasks, two runs each): screenshots 686,345
tokens, $0.40, 4.4 turns, 14 of 14; Kadam browse 142,959 tokens, $0.22, 2.1
turns, 14 of 14. So browse uses 4.8× fewer tokens and 1.8× fewer dollars
(prompt caching makes repeated tokens cheap, so dollars fall less than
tokens). Playwright's tree arm: 4.5× and 2.1×; WebFetch alone: 2.2× and 1.1×.
The server now tells Claude to use browse before other browser tools and a
fetch tool, and `browse/claude/` has a skill and a CLAUDE.md snippet the user
can install. With both browse and Playwright's MCP installed, Claude picked
browse in 8 of 8 runs (three tasks, with and without the snippet, and with
Playwright listed first); there was no run with the old wording to compare.
The longer instructions cost about 120 tokens a request (browse rose from
134,175 to 142,959 tokens; one Hacker News and one TodoMVC run took a third
turn).

Round four: of the 8,784-token rise in round three, about 3,700 came from the
longer wording and the rest from two extra turns. Browse adds about 830 tokens
to a bare request; its own description and instructions are about 330 of
them, now 1,078 and 240 characters, and Claude Code wraps the rest. Traces
found two causes, both fixed for every site: the first look cut the first
story's title short (Hacker News read it again), and the example in the
description used a handle not yet shown (TodoMVC guessed `c1`, was refused,
and called again); the example now clicks by words. GitHub then took 4.5
turns, because `find "open issues"` matched nothing whole; `find` now falls
back to the things that say most of the words (`"Open 639"`). With both
browse and Playwright's MCP installed, Claude still picked browse in 8 of 8
runs. Results: Hacker News 2.5 turns to 2, TodoMVC 2.5 to 2, a bare request
4,453 to 4,303 tokens, but the web tasks rose from 142,959 to 160,817 tokens and
from $0.220 to $0.231, because one Late text run and one Python docs run took
extra turns on a slow site. Traces of those two tasks took one call in 3 of 3
runs. Against Claude in Chrome's way: 4.3× fewer tokens and 1.7× fewer
dollars, 14 of 14 right.

Round five: GitHub's two runs both took three turns, so that was a change,
not noise. The count Claude needs ("Open 639") was past the cut of the first
look's `top:` line, as it was in round three; round three's Claude had asked
`open; find` in one call, round four's opened first and asked `find` next
(most likely the new wording). Short things with a number in their name are
now kept past the cut (up to three), so the first look answers it. The slow
Late text run had waited 10 seconds at a time on a server waking up; `wait
for "words"` now waits 30 seconds, takes `wait for "words" 60`, and when the
words never come says what the page says instead. Results: every task in two
turns (open and act in one call, then the answer), web tasks 160,817 to
129,980 tokens (−19%) and $0.231 to $0.218 (−6%); against round three,
−9% and −1%. Against Claude in Chrome's way: 5.3× fewer tokens, 1.8× fewer
dollars; Playwright's tree 4.9× and 2.1×; WebFetch alone 2.4× and 1.1×; 14 of
14 right. Two turns is the least a task with one browse call can take, and a
bare request already costs 4,297 tokens, so the next round would save little.


### D-59 — Kadam browse in the user's own Chrome

**Status:** approved by the user 2026-12-02 (option 1, `kadam-browse --attach`,
opt-in; the own profile stays the default). Built and tested against a
separate Chrome 2026-12-03; waiting on one real-profile test on the user's
machine (see "Left" at the end).

**Problem.** Kadam browse opens its own Chrome with its own profile
(`~/Kadam/browse-profile`, D-57), so the user must sign in to sites again
there. Claude in Chrome works in the user's real, signed-in Chrome. To be the
one browser tool Claude goes through, browse should be able to do that too,
at its own low token cost.

**What Chrome allows today.** From Chrome 136, `--remote-debugging-port` is
ignored on the default profile; it needs a separate `--user-data-dir`
(Chrome blog, "Changes to remote debugging switches to improve security").
So browse cannot simply attach to the user's everyday profile with a flag.
From Chrome 144 there is a sanctioned way: the user turns on remote debugging
at `chrome://inspect/#remote-debugging`; each connection then asks the user in
a Chrome dialog, and a banner shows while it is controlled (Chrome DevTools
"auto-connect" docs; Chrome DevTools MCP uses it with `--autoConnect`). The
user's Chrome here is 158. How a client finds the browser is not documented
there; it needs checking in Chrome DevTools MCP's source before building.

**Options.**

1. **Chrome's own toggle (recommended).** Browse gets `--attach`: it finds the
   running Chrome that allowed remote debugging and connects over the same
   DevTools protocol it already speaks. Setup: one toggle in Chrome, one click
   on Allow per session. Safety: Chrome asks the user every time and shows a
   banner; browse keeps its own rules (no passwords, no payments, no CAPTCHAs,
   downloads refused). Reliability: high, since it is Chrome's supported path
   and the code is the same as today's. Limits: Chrome 144+; the agent sees
   the whole profile (all tabs and cookies), so browse should open its own tab
   and only touch tabs the user names.
2. **A small extension plus native messaging.** The extension uses
   `chrome.debugger` and talks to browse through a native host. Setup: load an
   extension, install a host manifest. Safety: as good, with a per-tab grant.
   Reliability: more moving parts (the extension's service worker sleeps;
   `chrome.debugger` has its own limits on frames from other sites). More work
   for the same result as option 1 on current Chrome.
3. **Keep its own profile (today).** No setup, fully separate from the user's
   data, but no existing sign-ins. Stays the default; options 1 and 2 are
   opt-in.

**Proposal.** Build option 1 as `kadam-browse --attach` (opt-in), keep the
own profile as the default, and keep option 2 for later only if the toggle
turns out to be unreliable. Before building: check how auto-connect finds the
browser, and test that the dialog and banner appear.

**How auto-connect finds Chrome** (read in Chrome DevTools MCP 1.14.0, already
in the npm cache here: `BrowserManager.js` and the Puppeteer it bundles). With
`--autoConnect`, it works out the profile folder of the chosen channel (on a
Mac, `~/Library/Application Support/Google/Chrome` for stable) or takes
`--user-data-dir`, and reads the file `DevToolsActivePort` there: the first
line is a port, the second a path (`/devtools/browser/<id>`). It connects to
`ws://localhost:<port><path>` directly. It does not use the HTTP `/json` pages,
which a Chrome with the switch on does not serve. When the file is missing it
says "Check if Chrome is running and remote debugging is enabled by going to
chrome://inspect/#remote-debugging". Chrome writes that file when the switch is
on, and asks the user to Allow each connection.

**Built (2026-12-02).** `kadam-browse --attach` does the same: it reads
`DevToolsActivePort` in the everyday Chrome's profile folder (`--attach
<folder>` for another browser or profile), and connects to that one browser
socket. Then it:
- drives its tabs as flat sessions on that socket (`Target.attachToTarget`),
  because there is no socket per tab;
- opens its own tab at the start, and lists and uses only its own tabs and the
  tabs those open;
- uses one of the user's tabs only when named: `tab "words"` matches the title
  or address;
- refuses downloads in its own tabs only, not in the whole browser, so the
  user's own downloads are untouched (see 2026-12-03 below for how);
- leaves Chrome and every tab open when it stops.

The rules stay the same: no passwords, no payment details, no CAPTCHAs.

If Chrome is not reachable, it says which switch to turn on, and that nothing
else was used instead; there is no silent fallback to its own window. It
waits up to 60 seconds for the user to click Allow.

It was tested against a separate Chrome started with its own
`--user-data-dir` and `--remote-debugging-port=0`, which writes the same file
(`test/attach.test.mjs`), not against the user's Chrome. Not tested here: the
Allow dialog and the banner, which appear only in a Chrome whose user turned
the switch on.

**Reviewed and finished (2026-12-03, cloud session).** Checked against the
decision: it connects only through `DevToolsActivePort`, opens its own tab,
lists and closes only its own tabs, and keeps the refusals. Fixed:
- **Downloads were refused in the whole browser.** `Page.setDownloadBehavior`
  on browse's tab applies to the browser's whole profile, not the tab: a
  download the user started in their own tab was silently dropped while browse
  was attached (seen in a test Chrome; it came back when browse let go). Now
  browse sets no download behavior in the user's Chrome; each download that
  begins in one of its tabs (`Page.downloadWillBegin`) is cancelled at once
  (`Browser.cancelDownload`). Network, `download`-attribute and `data:`
  downloads were all stopped before a file was written. A test checks both
  sides: nothing saved from browse's tab, and the user's own download saved
  while browse is attached.
- **Waiting for Allow.** It is not documented whether Chrome holds the
  socket's handshake or its first answer while its Allow box is open. Both now
  share one 60-second wait that ends with "click Allow"; a refused connection
  (Chrome closed, stale `DevToolsActivePort`) fails at once with the switch to
  turn on. Before, a held handshake gave up after 10 seconds and wrongly said
  Chrome was not listening.
- **A tab the user named is used, never closed.** `close tab N` on it says it
  is the user's tab; browse closes only tabs it opened.

Tests (`test/attach.test.mjs`, 10, all against a separate Chrome with its
own `--user-data-dir` and its own `HOME`): no file, a stale file and a
malformed file each name the switch and use nothing else, also through the
MCP server; a socket that never answers gives "click Allow"; its own tab; the
password and payment refusals; downloads as above; a link with
`target=_blank` from browse's tab is followed and the new tab is browse's; a
CAPTCHA is reported; a named tab is used but not closed; Chrome and its tabs
stay open when browse stops. `npm run check`: 42 tests pass.

`npm run bench` was not run again: the cloud session's network allows none of
the bench's sites. The default path did not change, so the 2026-12-02 numbers
in `bench/BROWSE-RESULTS.md` stand.

**Left: one test on the user's own Chrome.** What the user does once:
1. In Chrome (144 or later), open `chrome://inspect/#remote-debugging` and
   turn on remote debugging.
2. Start browse with `--attach` (`claude mcp add kadam-browse -- node
   <path>/dist/cli.js --attach`) and ask for any page.
3. Click **Allow** in the box Chrome shows.

What to check then, since it cannot be checked here:
- the Allow box and the banner appear, and browse waits for Allow (and says
  "click Allow" if it is not clicked within 60 seconds);
- browse finds `DevToolsActivePort` in the everyday profile folder on that
  machine (on a Mac, `~/Library/Application Support/Google/Chrome`);
- a site the user is signed in to opens signed in, in browse's own tab;
- a download in browse's tab is refused, and one the user starts in their own
  tab still works (with "Ask where to save" on too, if they use it);
- `tab "words"` takes the named tab, and stopping browse leaves Chrome and
  every tab open.

Still open, not blocking: whether the MCP instructions should mention
`tab "words"` when `--attach` is on (the first answer says it today).

### D-60 — Round 2: faster steps, a shorter definition, and everything Playwright's MCP does

**Asked.** 5–6 s a task; 10× fewer tokens and 5× fewer dollars than
Playwright's MCP on the lean benchmark; and browse must do what Playwright
does (click, type, fill and send forms, upload, drag), with a correct answer
before any saving.

**Done.**
- Speed: a step with more steps after it in the same call waits for 150 ms of
  quiet (was 350), the last step for 300 ms; settle polls every 30 ms;
  `wait for` polls every 100 ms. TodoMVC's steps: 2.3 s (were 5.7 s).
- Tokens: the server's instructions are gone and the description is two
  lines; one request with browse is 1,520 tokens (was 1,794). A step's echo
  (`> type ...`) is only sent when a call has several steps.
- New steps: `check`/`uncheck`, `double click`, `right click`, `drag X to Y`
  (mouse moves and HTML drag and drop; a card with no handle is found by its
  words), `upload "/whole/path"`, `accept "text"` for question boxes,
  `wait for "words" gone`, `console`, `requests`, `resize W H` / `resize`.
- Uploads take only a whole path, never keys, secrets or hidden files
  (`id_rsa`, `.env`, `*.pem`, names with password, token, secret or
  credential). Downloads, passwords, payment fields and CAPTCHAs are refused
  as before.
- Forms, from the first benchmark run: typing into a select picks the option
  (it had typed into the Email field: wrong data reached the server); a field
  that does not take the focus is an error; `type "text" into "Field"` and
  `select "Option" in "Field"` work; `upload` takes the path quoted or not,
  with `to "Field"`; a drop zone's hidden file field beside the form's own is
  not counted; file fields are in the first look.
- The README has a table of every Playwright MCP action and its browse step.
  Missing on purpose: running page code (`browser_evaluate`,
  `browser_run_code_unsafe`: it would get around the refusals). Missing as
  rare or costly: one request's body, media emulation, dropping files on a
  zone with no file field. `test/parity.test.mjs` (17 tests) runs one test per
  row on local pages, with a contact form and a three-step signup whose
  received fields and file are checked.
- claude-ab has three form tasks (contact form and signup served locally and
  checked on the server; the-internet's upload page).

**Numbers** (`bench/CLAUDE-AB.md`, 2026-12-03, ten tasks × 2, Sonnet):

| Lean prompt | Right | Tokens | Cost | s a task |
|---|---:|---:|---:|---:|
| Playwright MCP | 20/20 | 840,768 | $0.425 | 13.4 |
| browse, round 1 | 16/20 | 151,441 | $0.188 | 12.1 |
| browse, round 2 | 20/20 | 98,562 | $0.166 | 10.0 |

8.5× fewer tokens and 2.6× fewer dollars than Playwright (the tool's own part
13.8× fewer); default prompt 4.6× and 1.8×. Site bench: 5,264 tokens, 14/14.
`npm run check`: 63 tests pass.

**Not reached, and why.** 5× cheaper: every run writes its prompt to the
cache again (about 1,000 tokens with no tools at all, also in a fixed folder),
which is two thirds of browse's cost; 5× would be about one bare request's
price for a two-request task. 10× fewer tokens: two requests carry 3,040 fixed
tokens, leaving about 460 for the task at 10×. 5–6 s: Claude Code's start
(about 2.5 s) and two model turns (about 3.3 s) come first; browse's own part
is 2.2 s a task (1.4 s without Late text). Details in `bench/notes.md`.

### D-61 — Test passwords and test cards on local pages (`--test-sites`)

**Status.** Approved by the user on 2026-12-03 (option A below); built in round 3.

**Problem.** Round 3's end-to-end tasks include signing up and logging in
with test credentials (task c) and checking out with a fake test card
(task d), on local fixture apps. browse refuses on purpose to type into
password, sign-in code and payment fields (D-57), so it cannot finish those
two tasks; Playwright's MCP types anything.

**Proposal.** A launch option, `--test-sites`, off by default. With it, browse
types into password and payment fields only when the page's own address is a
local development host: exactly `localhost`, `127.0.0.1` or `[::1]`, or a name
ending in `.localhost` or `.test`. Everywhere else the refusal stays as it is,
with or without the option. Typed secrets are never repeated in answers (a
password field already reads back as `•••`; a card field would too). CAPTCHAs
and downloads stay refused. The tests and the benchmark turn the option on;
users never need it.

**Other choices.** (B) Build nothing: report that browse finishes 3 of 5 task
kinds and Playwright 5 of 5. (C) Always allow on loopback, with no option:
simpler, but a page on localhost can be a proxy for a real site.

**Built.** `kadam-browse --test-sites` (`testSites` in the session options).
The host is checked at every `type` step, from the page's address at that
moment, so a local page that redirects to another host is refused; the
field's own frame must be on a test site too. The names are matched exactly:
`localhost.evil.com`, `127.0.0.2` and `[::ffff:127.0.0.1]` are not test sites.
A test secret typed (or refused) in a session is replaced by `•••` in every
answer, in the echo of the step, and in the `KADAM_BROWSE_TRACE` line, so it
is in no benchmark row either; password, sign-in code and payment fields read
back as `•••` everywhere. Tests: `test/e2e.test.mjs` (refusal with the option
off, allowed and refused host names, a redirect from localhost to another
host, sign-up and login, checkout) and `test/mcp.test.mjs` (the trace).

### D-62 — Round 3: real multi-step tasks end to end, with steady tokens

**Asked.** Finish real multi-step tasks the way Playwright's MCP does
(appointments, wizards, login, checkout, app-like pages), with token use that
stays low and steady from run to run; consistency is a headline number.

**Built.**
- Five local apps in `test/fixtures` with their server in `test/apps.mjs`
  (test data only, nothing leaves 127.0.0.1): `booking.html` (service, a
  calendar with a next-month button, time slots that load late, details,
  a confirmation number from the server); `quote.html` (a four-step wizard
  whose date and mileage checks must be noticed and fixed, and a server that
  refuses the first email); `account.html` (sign up, log in with a cookie,
  add an address behind the login); `shop.html` (search, filters, a quantity
  per product card, a cart drawer, checkout with the test card); and
  `tickets.html` (a modal, a dropdown made of divs, an assignee box filled
  from the server as you type, label chips that need Enter, a toast that
  lasts 3 s). The server records what each app sent; every check is on that,
  plus the number the server gave appearing in the answer. Each benchmark run
  starts from a fresh app state.
- `test/e2e.test.mjs`: one browse test per flow, plus D-61's tests.
- `claude-ab`: `--suite web|e2e|all`, `--browse-args`, server-checked
  `check(answer, got)`, and a token-consistency table per task (mean ±
  standard deviation, min–max, coefficient of variation) with each arm's
  mean and worst CV.
- D-61, `--test-sites`, for tasks (c) and (d).

**Fixed, from the flows and the runs.**
- `type "Search" "x"` failed when a Search button sat beside the box: `type`
  now prefers fields, `select` selects and `check` checkboxes.
- A field picked by its row: `select "Quantity" in "Lumo Clip" "2"` (the
  error message already suggested it, and it was refused), `type "Quantity"
  "2" in "Lumo Clip"`; a handle in quotes (`"s4"`) is the handle; `"Cart (2)"`
  finds a button named "Cart".
- `read` right after a step in the same call reads the part around what that
  step made appear (the cart drawer: 221 characters instead of 1,148 of
  product cards). Claude adds `read` after most steps on these flows.
- `gone:` says only handles and names, at most four. Long lists show their
  first and last two things (a calendar's last day says its month; Claude had
  clicked "Next month" twice). The `focus:` line is dropped when the focus is
  on the thing the step acted on. Alerts keep the spaces between their parts.
- After `type`, a field whose hint names a key says so (`f8 says: "Add a
  label, then press Enter"`): without it the label was never added in 2 of 6
  helpdesk runs.
- The description says many steps go in one call and each answer says what
  changed (472 characters of definitions, under the 500 the test allows).

**Numbers** (`bench/CLAUDE-AB.md`, 2026-12-03, Sonnet; the five flows × 3,
the ten web tasks × 2; Playwright's web rows are round 2's from the same day):

| Five flows, lean | Right | Tokens a run (mean) | Cost | s a task | Turns | Mean CV |
|---|---:|---:|---:|---:|---:|---:|
| Playwright MCP | 15/15 | 139,383 | $0.897 | 23.7 | 17.3 | 20% |
| browse | 15/15 | 22,512 | $0.313 | 19.1 | 8.0 | 11% |

Default prompt: Playwright 173,425 a run, $1.063, 27.2 s, 15/15; browse
41,449, $0.469, 18.8 s, 15/15 (CV 8% and 10%). So on the flows browse uses
6.2× fewer tokens and 2.9× fewer dollars (lean), 4.2× and 2.3× (default).
Web tasks, lean: browse 20/20, 95,839 tokens, $0.155, 9.3 s (round 2:
98,562, $0.166, 10.0 s); default 211,516, $0.319, 8.8 s (round 2: 227,878,
$0.333, 10.2 s). No regression.

**Still wobbling.** Shop checkout (lean CV 23%): in 2 of 3 runs Claude guessed
a `cart.html` address, lost the cart and added it again (8 turns against 6).
Sign up and log in (CV 18%, 10–13 turns): after "Account created" the
page's "Log in" link keeps its handle from the page before, so it is not in
what appeared and Claude spends a `find` and a `read`. Next fix: links and
buttons inside new text are named with it (`new text: "Your account is
ready. Log in [l5] to start."`).

**Round 4a (2026-12-03).** The next fix is built: links and buttons inside
new text are named with their handles (at most three a block), and `open` of
an address the server answers with 400 or more says so, adding that this site
has no such address when it is a 404 on the same site. Rerun on Sonnet 5.5:
30/30 flows right; lean spread 6% (was 11%), checkout 7% (was 23%), sign-up
0% (was 18%). Numbers and cautions in `bench/notes.md`.

### D-63 — Code mode for browse: a plan with logic, run without the model

**Status.** **Dropped (2026-12-04): measured three ways, none passed the
stop rule, and the code is removed.** This record is what is left. Approved in
stages by the user on 2026-12-03 (relayed from the main session's question
card): stage 0 (a sentence) failed; the user then chose to build the control
blocks, which Claude hardly used; a last try taught them by a hint instead,
on the user's "if it works we keep, if not drop".

**Decided on the open questions.** A plan stops before every click that
commits to something (buy, pay, book, submit, delete, send, and anything that
may be one: when in doubt it counts) unless that exact button is named in the
plan.

**Stop rule, written before measuring.** A stage goes on only if, against the
stage before and in the lean prompt, e2e mean tokens a run or mean turns fall
by at least 5%; the default prompt does not rise by more than 5%; no fewer
runs are right; mean spread is at most 2 points higher; and the web tasks use
at most 3% more tokens. Otherwise work stops and is reported.

**Stage 0 result: stopped here (2026-12-03).** The sentence "Put the whole
task in one call, later pages too; a wrong step stops and says why." did not
pass: lean e2e tokens a run rose 4% (19,193 → 19,953) and turns did not fall
(7.17 → 7.23); default tokens rose 4%. Every run was right on both. The
sentence is not kept. Numbers in `bench/notes.md`.

**Blocks result: off by default (2026-12-04).** All forms below were built
(`src/plan.ts`, behind `--blocks`), without the stage 0 sentence, and compared with main: lean
e2e tokens a run rose 3% (19,193 → 19,812), turns did not fall (7.17 →
7.14), mean spread went from 8% to 12%, and the web tasks used 5% more
tokens. Every run was right. The reason is plain: **Claude used a block in 1
of the 100 runs**. What changed is the fixed cost of the added sentence,
about 78 tokens a request.

**Round 4c, the blocks taught by a hint: dropped (2026-12-04).** The sentence
left the tool description; browse added one `hint:` line, once each, when four
or more rows of a page had the same button, or the same button was clicked
twice running. Claude then used a block in 13 of 100 runs (all of them right),
but the runs did not get cheaper: against main run the same day, lean e2e
tokens a run rose 2% (19,063 → 19,407) and turns did not fall (7.17 → 7.20);
the web tasks used 4% more tokens, over the 3% allowed. The rule needed a 5%
fall. All blocks code is removed; its last state is commit d00d3d4 in pull
request 6. What stays: the two repetition flows in the e2e suite, with their
fixtures, and the numbers in `bench/notes.md`.

**Built differently from the draft below** (code since removed).
- The agreed commit rule is stricter than the draft's word list: inside a
  plan every click needs the button's exact name, written in the plan, unless
  it plainly commits to nothing (a checkbox or radio, field, select, slider,
  or a link or tab whose name has no commit word). The word list now only
  decides which named buttons also happen once for each written line.
- Enter and Space are refused inside a plan outside a search box, and `click
  at x y` and `drag` are refused: none can name a button. The clicks that
  `check` and a made-up `select` make follow the same rule.
- The sentence tried in the tool description was: "Whole task at once: if says "x";
  …; otherwise; …; end. repeat until says "x"; …; end. for each row "x";
  click "y" in this row; end. return text "x"."

**Problem.** Each browse call is a model round trip. In round 4a's end-to-end
runs (Sonnet 5.5) a task took 7.5 turns (lean prompt) and 6.5 browse calls;
the quote wizard's good runs took 6 calls, about one a page. Each turn sends
the whole conversation again. A call can already hold many steps, but it cannot
decide anything: "if the form says this, fix that", "do this for each row",
"click Load more until the item is there" all need the model.

Others let the model write code that runs beside the tool: Cloudflare's [Code
Mode](https://blog.cloudflare.com/code-mode/) (TypeScript in a sandbox, only
the results come back), Playwright MCP's `browser_run_code_unsafe` and
browser-use's `browser_exec`. Anthropic's [code execution with
MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) reports
150,000 → 2,000 tokens, but most of that is not loading every tool's
definition; browse has one tool, so that number is not our target.

**Proposal.** The same `browse` tool and the same `steps` string. A few
control forms in plain words, each block closed by `end`. No JavaScript, no
expressions, no arithmetic.

| Form | Meaning |
|---|---|
| `if CONDITION` … `otherwise` … `end` | one of two sets of steps |
| `repeat until CONDITION [at most N times]` … `end` | again, until it holds |
| `for each row "words"` … `end` | once for each list item or table row that says the words; inside, `in this row` |
| `remember NAME as VALUE` | keeps a value |
| `return VALUE or NAME, …` | what comes back |

CONDITION is one of: `the page says "words"`, `the page does not say "words"`,
`there is "Name"`, `"Field" is invalid`, `this row says "words"`.
VALUE is one of: `text "words"` (the line or sentence that says them),
`value of "Field"`, `count "words"` (rows that say them), and inside `for
each`, `this row`.

A remembered value is used as `{name}` in a step. It may be typed only on a
page of the same origin it was read from, never into an `open` address: a
page's text cannot be carried to another site.

**Example: the quote wizard**, written after `open …/quote.html`:

```
type "Full name" "Ada Lovelace"; type "Email address" "ada@example.com"; type "Date of birth" "10/12/1985"; click "Continue"
type "Registration number" "KD19 XYZ"; select "Make" "Toyota"; type "Year it was made" "2019"; type "Miles you drive a year" "12500"; click "Continue"
click "Comprehensive"; type "Cover start date" "01/01/2027"; check "I confirm these details are correct"; click "Continue"
click "Get my quote"
if the page says "already has a quote"
  type "Email address" "ada.lovelace@example.org"; click "Get my quote"
end
wait for "Your reference is"
return text "Your reference is"
```

It should come back as two lines:

```
done: 15 steps in 5.8 s
"Your quote is £465.00 a year. Your reference is Q-48213. …"
```

A loop, for work that repeats:

```
repeat until the page says "Nordlys reading lamp" at most 10 times
  click "Load more"
end
for each row "desk lamp"
  if this row says "In stock"
    remember found as this row
  end
end
return found
```

"Fix the field the error names" is written as one `if` for each fix the model
foresees (`if the page says "digits only"` … `end`). browse does not guess a
fix: an error the plan did not foresee stops it, and the model decides.

**What comes back.**
- A plan with `return`: one outcome line and the values (200 characters each,
  2,000 in all; secrets masked). The per-step changes are not sent.
- Without `return`, and any call with no control forms: as today.
- On failure: the line that failed and why; which round of a loop; the clicks
  that already happened (so nothing is sent twice); values kept so far; and a
  short look at the page (what changed at that step, else its outline, at most
  about 600 characters) with live handles, so the next call can go on.

**Limits.** 100 steps run, 20 rounds a loop (10 if not said), blocks 2 deep,
60 seconds. A loop round that leaves the page as it was stops the plan
(stuck). A parse error runs nothing and answers with the forms.

**Safety.** All of today's rules apply to every step: no password or payment
typing except D-61's test sites, checked at each `type`; no CAPTCHA solving;
downloads refused; confirm boxes cancelled unless the plan says `accept`. In
addition, inside a plan:
- A step that lands on another site than the plan's start or its own `open`
  lines stops the plan.
- A button whose name says it commits (pay, buy, order, book, send, delete,
  subscribe, confirm, submit) is clicked only when the plan names it in
  words, matched exactly (no handle, no looser retry), and at most once
  unless it is inside `for each row`, where it is once a row. This is a word
  list in English: it lowers the risk and does not prove a click is harmless.
- Page text can only choose among branches the model wrote. It cannot add a
  step.

**How Claude learns it.** One sentence added to the tool description:
"Whole task at once: if says "x" … otherwise … end; repeat until says "x" …
end; for each row "x" … end; return text "x"." (so `says "x"` is accepted as
short for `the page says "x"`). That is 118 characters, about 30 tokens a
request: the tool list goes from 472 to 601 characters, so the 500-character
test limit would rise to 620. Over 7.5 turns it is about 225 tokens a task,
near 1% of a lean task; the saved turns have to pay for it. The full forms
are sent only on a parse error.

**Risks.**
- **A plan written blind.** After the first look the model has seen one page.
  It must guess the field names of the next ones. Today it could already chain
  those steps in one call and mostly does not, so new forms alone may change
  little. Mitigations: failure is cheap and says what is there; the added
  sentence asks for the whole task; stage 0 below measures that first.
- **Wrong branch, quietly.** A condition that is never true skips a fix. The
  outcome line counts skipped blocks, and `return` fails if its words are not
  there.
- **Repeated actions.** Loops can click many times. The once-only rule, the
  stuck check and the limits hold it.
- **Wider spread.** Runs may split into "plan worked" and "plan failed".
- **More to maintain:** a block parser and a runner beside the step runner.

**Other choices.** (A) This proposal. (B) A JavaScript sandbox: more power,
but page text and raw code in one place, and Playwright and browser-use have
it already. (C) A second tool for plans: its definition would cost every
request, used or not. (D) No new forms: only ask for longer calls and make
failures say more (stage 0). (E) Recorded recipes replayed later: no help on
a first visit.

**Build in stages, if approved.**
0. Only the description asking for whole tasks, measured. Keep what it gains.
1. `if`, `repeat until`, `return`, the failure answer, limits and safety.
2. `for each row`, `remember`, `{name}`.
Stop after any stage that does not beat the one before.

**Measurement plan.** Sonnet 5.5, e2e suite and the ten web tasks, lean and
default prompts, 3 reps (5 for the e2e suite if spread is to be judged: three
runs cannot). Arms: browse as on main, rerun the same day (`--browse-cli`);
browse with code mode; Playwright's round 3 numbers. Add two tasks with real
repetition (page through a list to find items; act on each matching row), or
code mode has little to show. Report right, turns, tokens ± sd, dollars,
seconds, and how often a plan ran through at first try.

| Target (lean) | Now (4a) | Aim |
|---|---:|---:|
| Right, e2e and web | 15/15, 20/20 | all |
| Quote wizard turns | 7–9 | 3–4 (1–3 only if page names are guessed right) |
| Quote wizard tokens | 21,412 | under 12,000 |
| e2e turns, mean | 7.5 | under 5 |
| e2e tokens a run | 20,342 | under 14,000 |
| Spread, mean | 6% | 6% or lower |
| Web tasks tokens | 97,542 | at most 3% more |

The aims are estimates from the turn counts, not measurements.

**Open questions for the user.** Is a word list for committing buttons enough,
or should a plan stop before every such click? Should stage 0 alone be tried
before approving the forms?

### D-64 — A form swapped in place: name its buttons too

**Status.** **Kept (2026-12-04): it passed the keep rule below.** Proposed
before building; the task (make the quote wizard steady) was approved by the
user, relayed from the main session.

**Cause.** The quote wizard changes its form in place, at one address. Browse
answers with what changed: the new fields appeared, the old ones are gone. A
button with the same name as the one before ("Continue", "Back") keeps its
handle, so it is neither, and the answer for the next page does not say it
has a button at all:

```text
> click "Continue"
appeared: c1 "Comprehensive" [radio] c2 "Third party only" [radio] f7 "Cover start date" c3 "I confirm these details are correct"
gone: f4 "Registration number" s1 "Make" f5 "Year it was made" f6 "Miles you drive a year"
```

Of 62 saved quote wizard runs (rounds 3 to 4c, every arm), 33 clicked
"Continue" on the new page without looking and took 7 turns (one took 8). The
other 29 stopped first, to `read` or `find "Continue"`:

| The run stopped before "Continue" on | Runs | Turns, mean | Tokens a run: lean, default |
|---|---:|---:|---:|
| neither page | 33 | 7.0 | 19,334, 36,332 |
| the cover page | 21 | 8.2, 8.4 | 23,599, 44,803 |
| the car and cover pages | 8 (all default) | 10.4 | –, 56,948 |

That is the whole spread: up to the split, browse's answers are the same in
the long and short runs, and no step failed or was misread.

**Fix.** When a step both takes fields away and brings new ones, the buttons
of the form the new fields are in are listed with them, under `appeared:`,
even if their handles are old:

```text
appeared: c1 "Comprehensive" [radio] … c3 "I confirm these details are correct" b2 "Back" b1 "Continue"
```

Only fields and buttons inside a `<form>` count, and nothing is added when
the form has more than 4 such buttons (a page wrapped in one big form). A
field that merely shows up (nothing gone) adds nothing. About 8 tokens on
each such answer; nothing on any other, and nothing in the tool description.

**Not chosen.** A sentence in the tool description (costs every request, and
asks Claude to guess a button). The new page's whole outline (hundreds of
tokens each time). Marking every re-made button on the page (noisy on pages
that redraw themselves).

**Keep rule, written before measuring.** Against main run the same day,
Sonnet 5.5, the seven e2e flows × 5 in each prompt and the ten web tasks × 3
lean: the quote wizard's spread is 10% or less in each prompt; no task has
fewer runs right; lean e2e tokens rise at most 2%; web tokens rise at most
3%. Otherwise the fix is dropped and this record stays. Five runs are few for
a spread, so the count of runs that stop before a button is reported too.

**Result.** Against main run the same day, every run right in both (65 each):
the quote wizard's spread went from 21% to 0% lean and from 7% to 0% default,
all ten runs took 7 turns, and none stopped before a "Continue" (main: 1 of 5
lean, 4 of 5 default). Lean e2e tokens a run 19,544 → 19,572 (+0.1%); web
tasks 4,804 → 4,882 (+1.6%). Only the wizard's second and third page answers
grew, by 14 and 24 characters. Numbers in `bench/notes.md`.

### D-65 — Kadam router: other MCP servers behind one small entry (dropped at step 0)

**Status:** approved 2026-12-04 (the user: "Approve all of D-65"), then dropped
the same day at step 0, as the rule below says. Nothing was built. The record is
kept; the result is at the end.

**Problem.** Measured with `claude -p "Reply with just OK."` (Sonnet), input tokens a turn: full setup 71,129; no MCP servers 39,130; no skills 71,602; everything off 30,157; no built-in tools either 3,281. So MCP servers cost about 32,000 tokens every turn, even with deferred tools (names and server instructions still load). One real browse run on Opus: about 586k tokens and $0.87 with that setup, 8k and $0.013 with only browse.

**How it works.**
- The user moves a server: `kadam-router add <name> -- <command>` (or `--url`) writes it to `~/.kadam/router.json`; the user then removes it from Claude Code. A router cannot hide servers Claude connects to directly. It never edits Claude's settings itself.
- At start Claude sees one tool, `find(words)`, and one line naming the moved servers.
- `find` searches names and descriptions (by words, no model), then adds the few best matching tools as real tools of the router (`gmail__search_threads`, full schema) and sends `tools/list_changed`, which Claude Code honours, also in `-p`. They are marked to load upfront, so no second search step.
- Claude calls the real tool; the router forwards arguments and result unchanged. A downstream server starts on first need.
- Not chosen: one generic `call(server, tool, args)`. Claude's permissions go by tool name, so one "always allow" would allow every tool of every server.
- First version: tools only, stdio and HTTP with a key from the environment. No OAuth, resources or prompts.
- Cannot move: claude.ai connectors (claude.ai holds their sign-in) and servers an app supplies itself. Moving a connector means adding the vendor's own server, if it has one we can sign in to.

**Cost per turn (estimate, not measured).**
- Router at rest: about 300–500 tokens instead of up to 32,000. Ceiling about 31,500 of 71,129 (−44%), only if every server moves.
- After `find`: plus the loaded schemas, roughly 0.5–3k.
- Lookup: today a deferred tool already needs a search turn, and `find` takes its place, so no extra turn is expected. If one is needed, it costs a whole turn (about 40k): a 2-turn task would then save only about 16%.
- To reach −30% about 21,000 of the 32,000 must be movable. Unknown today.
- Changing the tool list mid-session may drop the prompt cache for one turn (to measure, in dollars).

**Risks and rules.**
- *Secrets:* the config stores names of environment variables, never values. The router passes each server only its own variables and logs no arguments, results, headers or environment.
- *Approvals:* every real tool keeps its own name and its annotations, so each asks the user as before. But old rules and hooks on `mcp__<server>__…`, deny rules included, stop matching; `add` says so and shows the new names. The router never calls a tool by itself, never retries a call, never approves anything.
- *Errors, timeouts:* a time limit per call; the downstream error is returned with the server's name; a dead server fails only its own tools. A timed-out call may have happened: say so, no retry.
- *Name clashes:* always prefix with the server name; refuse duplicate server names; shorten names so the full name stays within 128 characters.
- *Untrusted text:* downstream instructions are not forwarded. Descriptions and results are data: cut to a size limit, labelled with their server, never placed in the router's own instructions. If a tool's description or schema changes after `add`, hold it until the user accepts. Downstream requests for input or model calls are refused in version one.
- *Missed tool:* Claude may not think to call `find`. The server line and the measurement cover this.

**Measuring, with the stop rules written now.**
0. Before any code: measure how much of the 32,000 belongs to servers that can move (temporary `--strict-mcp-config` lists, the user's settings untouched). **Stop if under 21,000.**
1. Local fake servers only (no real accounts): N servers with realistic tool lists; tasks that use 1 of N; direct against router, same day, 5 runs each, lean and default prompts, Sonnet.
- **Keep only if** all hold: tokens per turn fall at least 30%; tokens per task also fall; cost per task is not higher; every run is right; every call that asked for approval directly still asks through the router (checked with a deny-by-default run: nothing gets through).
- Otherwise drop it and keep this record.

**Apart from browse.** Same repository, but its own server and entry, off unless the user adds it with its config file. `browse` gets no new tool, flag text or instructions: a test checks its definition is byte for byte the same, and `npm run bench` must not rise.

**Cheaper alternative to weigh first.** Turning off unused servers per project (`/mcp`, or `--strict-mcp-config` with a short list) needs no code and saves the same tokens. The router only wins if which server is needed changes from task to task.

**Source.** Tool search, `list_changed`, load-upfront marking and permission names: https://code.claude.com/docs/en/mcp (read 2026-12-04). Not yet tried by us.

**Result of step 0 (2026-12-04, Claude Code 2.1.328, Sonnet).** The same
one-line prompt, three runs of each set, in two ways: from an empty folder
waiting for every server to connect, and from a project folder without waiting.
The sets: everything; no MCP (`--strict-mcp-config`); claude.ai connectors off
for that run only (`ENABLE_CLAUDEAI_MCP_SERVERS=false`). No setting or config
file was changed or read by us; only token counts, server names and states and
tool names were kept, outside the repository.

| input tokens a turn (mean of 3) | waiting for all | not waiting |
|---|---:|---:|
| everything | 101,754 | 66,939 |
| without claude.ai connectors | 28,681 | 29,370 |
| no MCP | 25,675 | 26,207 |
| **MCP in all** | 76,078 | 40,732 |
| claude.ai connectors | 73,073 (96%) | 37,569 (92%) |
| **everything else, browse included: the most that could move** | **3,006** | **3,163** |

The most that could move is about 3,000 tokens, against the 21,000 needed, so
the router would save at most 3–5% of a turn where it had to save 30%.
**Dropped.** The totals differ from the first figures (71,129 and 39,130)
because they depend on how many servers have connected when the first prompt is
built; the movable part was about the same in both ways.

What would save the tokens is turning off unused claude.ai connectors. That
needs no code and is the user's choice (`/mcp` per project in the terminal, or
`ENABLE_CLAUDEAI_MCP_SERVERS=false` for one run). The desktop app delivers its
connectors itself, so there they are turned off in the app.

**Look again if** a user's MCP tokens come mostly from servers they configure
themselves, or if a router that signs in to remote servers (OAuth) and replaces
connectors is wanted. That is a much larger design and needs its own record.

### D-66 — Long text: say what was cut, and give all of it when asked

**Status:** built; the keep rule was met on 2026-12-04. Asked for by the user after three real runs.

**Problem.** Seen in those runs (Sonnet, only browse):

1. A long "delivery instructions" value on a form read back as `"Ring the bell
   twice and leave it at the…"`. Field values are cut at 40 characters
   everywhere, `read` included, so no step could confirm the whole value.
2. Hacker News comments, read with `find`, were cut at 200 characters. The
   line gave no way to get the rest.
3. A 22,785-character article was read to about 2,000. `read` gives 2,000
   characters a part (D-57, to keep answers cheap), and the only way on was
   `read from 2000`, one part a step: eleven parts.

The limits exist to keep default answers short, and they stay.

**Decision.**

- **Say how much is missing.** A cut field value ends `…+23` (23 more
  characters), and so does a cut `find` line.
- **`read` shows field values whole**, up to 500 characters. `read f5` on a
  field gives its whole value, line breaks kept, in parts like any long text.
  Outlines and change lines stay at 40. Passwords, codes and payment fields
  stay `•••`.
- **`read "a few words"`** gives the whole block of text that says them (a
  comment, a paragraph, a cell) when no heading says them.
- **`read all`** (`read page all`, `read "Heading" all`, `read all from 2000`)
  gives up to 40,000 characters at once. The line under a cut read names it.
- The tool description and instructions do not change.

**Not done:** longer `find` lines or values by default (every answer would pay);
a new step for "the rest"; names of links and buttons, which stay short.

**Keep rule, written before measuring.** Against main run the same day, Sonnet
5.5, five runs each, lean and default prompts: three new local tasks (a long
textarea, long comments, a long article) get the full text in every run; no
task has fewer runs right; lean tokens on the existing end-to-end tasks rise at
most 3%; tokens on the ten web tasks rise at most 3%. Otherwise the change is
dropped and this record stays.

**Result.** Against main run the same evening, one run at a time, 440 runs, none
failed. The web set was nine tasks, not ten: "File upload" sends a file to an
outside site and was left out. The long note was right 0 of 10 times on main and
10 of 10 with the change; the long comments and article were right every time in
both. No task had fewer runs right. Lean end-to-end tokens a run 18,975 →
19,044 (+0.4%); web tasks −2.5% lean and −1.9% default. All four conditions met.

Outside the rule: default end-to-end tokens rose 3.4% (36,584 → 37,827),
mostly "Helpdesk ticket" (+18%, 7.4 turns against 6.4), where Claude chose
different steps at the "Assign to" list. Nothing on that page is cut, and main
also took 7 turns in 2 of its 5 runs. Without that task the rise is 1.4%.
Numbers in `bench/notes.md`.

### D-67 — browse's Chrome does not stay open, and the benchmark is gentle

**Cause.** A laptop with 8 GB of memory stalled while two benchmarks ran side
by side. A server also kept its Chrome open for as long as it ran, used or not,
and could leave it behind when it was killed or its client went away.

**browse.** Its own Chrome now closes when the client disconnects, when the
server gets SIGINT, SIGTERM or SIGHUP, and after a quiet spell
(`--idle-minutes`: 10 headless, 30 with a window, 0 never). The next call
opens a new window and says that earlier pages are gone. A window several
sessions use closes when the last one leaves. A window left by a killed server
is taken over by the next one and closed when that one leaves. Chrome you use
with `--attach`, and a window browse did not start, are never closed.

**Costs.** Cookies that last only for a browser session are lost on close. With
a window, if tabs changed during the quiet spell (someone is using it by hand),
it waits another spell; work that changes no tab is not seen.

**Benchmark.** One at a time (a lock), lower priority, headless, 3 seconds
between runs. Each run gets its own process group and folder; after it, and
when the bench is stopped, everything in either is ended and checked to be gone.
A small watchdog does the same if the bench is killed outright, and the next
bench or `node bench/clean.mjs` clears what is left. Only processes of the
run's group or naming its folder are ended, never your own Chrome.

**Not chosen.** Ending Chrome by name (would reach yours). No idle limit with a
window (the case that stays open longest).

### D-68 — Clicks: the title link among many, and what to do about a cover

**Status:** built; the keep rule was met on 2026-12-05. Asked for by the user after the day's runs.

**Problems and causes.**

1. On npm's search page for "zod", `click "zod"` stopped: 17 things are
   exactly "zod" (the package's title link and the keyword tags of other
   results). browse picks by itself only when all go to one address, and its
   list said every one was `under "1000+ packages found"`, which does not help
   choose. Claude opened the address itself.
2. After `type "Search packages" "zod"; press Enter`, the search suggestions
   stayed open over the results and the click said `covered by o4`. browse tries
   only the middle of the thing, names the cover by a bare handle and never says
   how to get past it.
3. example.com's heading "missed": the live page no longer has any heading, and
   browse does not drop a heading that matches the title. Nothing to fix; a test
   keeps it that way.

**Decision.**

- **The title link wins.** For `click` and `hover`, when several things match
  and the ones that are headings (a link in or around a heading) all go to one
  address, and every other match is a link or a suggestion, browse takes that
  link and says so in one line. Never for buttons, fields or checkboxes.
- **Otherwise say where each goes.** In the "several things say" list, links the
  words around them cannot tell apart also show their address.
- **A cover.** First another visible part of the same thing is tried. If the
  cover is the open suggestion list of the field in focus, browse leaves the
  field (then Escape if needed), clicks and says so. Anything else is not
  touched: the error says what covers it and, for a popup with a close button,
  which one closes it.
- **Consent, terms, human checks.** browse never accepts. For a box that talks of
  cookies, consent or terms it names only a button that refuses ("Reject all",
  "Only necessary"); with none it says the choice is the user's. It names no way
  past a human check.

**Not chosen.** Clicking through the cover from script (would act under a box the
user must answer, and some pages ignore it). Closing popups by itself (a close
button is not always harmless). Picking the first of equal matches without a
sign which is meant.

**Keep rule, written before measuring.** Against main run the same day, Sonnet
5.5, five runs each, lean and default prompts, the end-to-end and web tasks plus
new local tasks (many matching links, a covering banner, a heading that matches
the title): the new fixtures pass (tests, and every run of the new tasks right);
no task has fewer runs right; tokens a run rise at most 3% in each prompt, for
the end-to-end tasks and for the web tasks. Otherwise the change is dropped and
this record stays.

**Result.** Against main run the same day, one run at a time, 400 task runs,
none failed, every one right in both builds. The web set was nine tasks, not
ten: "File upload" sends a file to an outside site and was left out. The new
click tasks were already right on main, after more steps: with the change they
cost 38% fewer tokens in each prompt (under the suggestions −67%, under the
banner about −35%). End-to-end tokens a run: lean +1.3%, default −2.7%. Web
tasks: lean +0.9%, default +0.1%. All conditions met.

One task each rose more than 3% by itself in the lean prompt: "Shop checkout"
(+7.7%; in two runs Claude opened the cart's address, saw it empty and added
the lamp again) and "Python docs" (+8.1%; one run took an extra page). Numbers
in `bench/notes.md`.

On npm's live search page, read only (hover): `took l12, the title link of 17
that say "zod"`. npm then showed a human check, and the look stopped there.
