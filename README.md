# Kadam browse

Use any website from a coding agent for a few tokens a step.

Kadam browse is an MCP server. It drives a Chrome window and talks to the
agent in short text: an outline of the page with a handle for each thing you
can use (`b3 "Sign in"`, `f1 "Email"`), and after each step only what
changed. No screenshot or full accessibility tree after every step.

It does what Playwright's MCP does (open, click, type, fill and send forms,
upload a file, drag, dialogs, tabs, console, requests): see
[the table](#everything-playwrights-mcp-does).

On five whole tasks done end to end on local test apps (book an appointment,
a four-page quote form with errors to fix, sign up and log in, search and pay
with a test card, a ticket app with a modal and suggestion boxes), three runs
each with real Claude and the server checking what was sent: 15 of 15 right
for browse and for Playwright's MCP. With the same short system prompt, browse
used **6.9× fewer tokens and 3.1× fewer dollars**, 19 s a task against 24, and
7.5 turns against 17; its tokens varied 6% from run to run on average, against
20%. With Claude Code's own system prompt, 4.3× fewer tokens and 2.3× fewer
dollars. Details in [bench/CLAUDE-AB.md](bench/CLAUDE-AB.md).

With real Claude on ten tasks (seven sites and three forms, the forms checked
on the server), two runs each, against Claude with Playwright's MCP: 20 of 20
right on both. With Claude Code's own system prompt, browse used **4.6× fewer
tokens and 1.8× fewer dollars**; with the same short system prompt for both,
**8.5× fewer tokens and 2.6× fewer dollars**, and the tokens the tool itself
adds are 13.8× fewer. Earlier runs on the seven sites: against Claude working
the way Claude in Chrome does (screenshots and clicks by position), 5.3× fewer
tokens and 1.8× fewer dollars; against WebFetch alone, 2.4× fewer tokens. On
14 scripted tasks (38 actions), browse used 5,264 tokens, a screenshot after
every action 54,827 (10.4× more) and an accessibility tree after every action
215,918 (41× more). Details in
[bench/BROWSE-RESULTS.md](bench/BROWSE-RESULTS.md),
[bench/CLAUDE-AB.md](bench/CLAUDE-AB.md) and [bench/notes.md](bench/notes.md).

It needs Node 22.18 or later and Chrome, Chromium, Edge or Brave. It has no
npm dependencies.

## Build

```bash
git clone https://github.com/OmKadam16/KB-KadamBrowser-.git kadam-browse
cd kadam-browse
npm install
npm run build
```

## Set it up in Claude Code

```bash
claude mcp add kadam-browse -- node /full/path/to/kadam-browse/dist/cli.js
```

Then ask Claude to use a site, for example "open the Python docs and find
what json.dumps does with sort_keys".

### Make Claude choose it

The server already tells Claude to use `browse` before other browser tools.
To make that stronger when several browser tools are installed, add one of
these yourself:

- the skill: copy `claude/skills/kadam-browse` into `~/.claude/skills/` (or a
  project's `.claude/skills/`);
- or the few lines in `claude/CLAUDE-snippet.md` to your `CLAUDE.md`.

## Set it up in Codex

Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.kadam-browse]
command = "node"
args = ["/full/path/to/kadam-browse/dist/cli.js"]
```

## Other options

- `--headless`: no window (for tests and CI). `KADAM_BROWSE_HEADLESS=1` does
  the same.
- `--profile <folder>`: use another profile folder.
- `--no-warm` (or `KADAM_BROWSE_WARM=0`): start Chrome at the first call. By
  default Chrome starts as soon as the server does, while the model is still
  writing its first call, so that call does not wait 0.5–2.5 seconds for it.
  With a window, Chrome starts with no window; the first call opens one. It
  closes with the server, as before.
- `KADAM_CHROME=<path>`: the browser to use, when it is not in a usual place.
- `KADAM_BROWSE_TRACE=<file>`: add a line to the file for each call, with its
  milliseconds and where they went (`chrome`, `navigate`, `settle`,
  `outline`, `snapshot`) and the characters of its answer. The benchmark uses it.

Try it once from a shell, without an agent:

```bash
node dist/cli.js try https://en.wikipedia.org 'type "Search Wikipedia" "Ada Lovelace"; press Enter'
```

## The tool

Kadam browse has one tool, `browse`, that takes steps, one per line or
split with `;`. Each step answers with only what changed. A step that fails
stops the rest. An agent can do a whole task in one call:

```text
open en.wikipedia.org; type "Search Wikipedia" "Grace Hopper"; press Enter; find "retired"
```

| Steps | What they do |
|---|---|
| `open URL` | Opens the page and answers with a short first look: the search box and fields, the main heading and its first sentence, the first things to use, the page's main list (stories, results, products), the names of its sections, and its menus as names and counts. Short things with a number in their name (`"Open 639"`) are kept in the first look. |
| `click b3`, `type f1 "words"`, `press Enter`, `select s1 "Option"`, `check c2`, `uncheck c2`, `hover l2`, `scroll down` | Use the page. Targets are handles or words in quotes: `click "Sign in"`. `type` replaces what the field held, and only fields count for it (a Search button beside the Search box is not a match). Among several things with one name, the row or heading picks: `click "Add to cart" in "Lumo Clip"`, `select "Quantity" in "Lumo Clip" "2"` (or `type "Quantity" "2" in "Lumo Clip"`). A field whose hint names a key (`Add a label, then press Enter`) says so after `type`. |
| `double click b3`, `right click "Row"`, `drag "Card" to "Done"` | Other mouse actions. `drag` works for pages that follow the mouse and for HTML drag and drop, and finds a card by its words when it has no handle. |
| `upload "/Users/me/cv.pdf"`, `upload b4 "/Users/me/cv.pdf"` | Puts a file the user named in a file field. It needs the whole path, and refuses keys, secrets and hidden files (`id_rsa`, `.env`, `*.pem`, anything with "password" or "token" in its name). |
| `back`, `forward`, `reload`, `wait 2`, `wait for "words"`, `wait for "words" gone`, `accept`, `accept "text"` | Move around and wait. `wait for "words"` waits up to 30 seconds (`wait for "words" 60` for longer) and, if the words never come, says what the page says instead. `accept` says yes to the next "Are you sure?" box; `accept "text"` answers the next question box with the text. |
| `console`, `requests`, `resize 375 812`, `resize` | The page's console messages (errors first), its last 30 page and data requests with their status, and a window size (`resize` alone puts it back). |
| `read`, `read "Heading"`, `read l3`, `read page`, `read nav "Site"` | The text of the main part, one section, one thing, the whole page, or every thing in a menu with handles. The main part skips its menus and puts boxes floated beside the text (a Wikipedia infobox) last. Long text comes in parts of 2,000 characters: `read "Heading" from 2000`. A `read` right after another step in the same call reads only the part around what that step made appear (a cart drawer, a new form). |
| `find "words"` | The handles whose names say the words, and the sentences on the page that say them, each with the heading it is under. A label in a table comes with its value (`Price (excl. tax) | £53.74`). A word matches its plural or singular. Things with the same name are listed on one line with where each one is. |
| `outline` | Everything on the page with handles, with menus and repeats folded. |
| `look`, `look b3` | A small picture of the window or of one thing, when words are not enough. |
| `click at 320 200` | A place in the last picture of the window, for maps, canvases and games. |
| `tabs`, `tab 2`, `new tab URL`, `close tab 2`, `tab "words"` | Tabs. `tab "words"` takes one of your own tabs, with `--attach`. |

Handles are a letter for the kind and a number: `l` link, `b` button, `f`
field, `s` select, `c` checkbox or radio, `t` tab, `m` menu item, `o` option,
`r` slider, `d` dialog, `x` other clickable thing. A thing keeps its handle
while it is on the page, and on the next page of the same site a thing with
the same role and name gets the same handle again.

Frames are used like the page: a frame from the same site is listed in place,
and a frame from another site (a cookie banner, an embedded form) is entered
and its things get handles too (`frame "SP Consent Message" from
cdn.privacy-mgmt.com: b10 "Accept and Continue"`).

A step's answer comes once the page's text is there: the document parsed,
its scripts, styles and requests for data done, and nothing changing for a
third of a second. Pictures and fonts still loading are not waited for.

Text a page changes by itself (a clock, a counter, a live price) is learned
when the page keeps changing after it has loaded, and is then left out of what
a step says changed.

### Blocks (`--blocks`, off by default)

Started with `--blocks`, the same `steps` can also decide things, so one
call can run what would take several (D-63). It is off because measuring did
not show a gain: Claude rarely wrote a block, and naming the forms costs about
78 tokens a request (`bench/notes.md`). Each part is its own step, and a
block ends with `end`:

```text
repeat until the page says "The Quiet Orchard"; click "Load more"; end
for each row "The Quiet Orchard"; click "Add to wishlist" in this row; remember book as this row; end
return book
```

| Form | Meaning |
|---|---|
| `if CONDITION` … `otherwise` … `end` | one of two sets of steps |
| `repeat until CONDITION [at most N times]` … `end` | again, until it holds (10 rounds, 20 at most) |
| `for each row "words"` … `end` | once for each list item or table row that says the words; `in this row` acts inside it |
| `remember NAME as VALUE`, then `{NAME}` | keeps a value; used only on the site it was read from, never in an address |
| `return VALUE or NAME, …` | only a `done:` line and these come back |

`CONDITION`: `says "words"`, `does not say "words"`, `there is "Name"`,
`"Field" is invalid`, `this row says "words"`. `VALUE`: `text "words"`,
`value of "Field"`, `count "words"`, `this row`.

Inside a plan a click that may commit to something (any button, and a link
whose name says so) happens only when the plan names that exact button, not by
handle; a button whose name says pay, buy, delete, send and the like happens
once for each line that names it (once a row in `for each row`); Enter is
refused outside a search box, as are `drag` and `click at x y`; and a step that lands on a site the plan did not
name stops it. A plan also stops after 100 steps, 60 seconds, or a loop round
that changes nothing. It then says the line, what was already clicked, and
shows the page.

## The browser window and your sign-ins

Kadam browse opens its own Chrome window with its own profile, by default in
`~/Kadam/browse-profile`. It never touches your everyday Chrome or its
profile. Sign in to sites in that window yourself; you stay signed in there
next time. To forget everything, close the window and delete the folder.

If the window is already open (another agent session is using it), browse
uses the same window.

## Use your own Chrome instead (`--attach`)

To use the Chrome you already have open, with your sign-ins, start browse with
`--attach`:

```bash
claude mcp add kadam-browse -- node /full/path/to/kadam-browse/dist/cli.js --attach
```

What you do, once:

1. In your Chrome (version 144 or later), open
   `chrome://inspect/#remote-debugging` and turn on remote debugging.
2. The first time browse connects, Chrome asks you: click **Allow**. It asks
   again each time browse starts. Browse waits up to 60 seconds for it.

While browse is connected, Chrome shows a banner.

In your Chrome, browse opens a tab of its own and works there (and in the tabs
it opens). It uses one of your other tabs only when you name it:
`tab "words"` takes the tab whose title or address says them; it never closes
a tab of yours. It refuses downloads in its tabs only: your own downloads in
your own tabs still work while it is connected. When it stops, your Chrome and
its tabs stay open. Its rules are the same as below.

If Chrome cannot be reached (the switch is off, or Chrome is not running),
browse says so and which switch to turn on; it does not open another browser
instead. If you do not click Allow in time, it says to click Allow. For
another browser or profile, give its profile folder:
`--attach "/path/to/profile folder"`.

`--attach` is tested against a separate Chrome with its own profile, not yet
on a real signed-in one. What is still to check on your own Chrome: that the
Allow box and the banner appear, that browse finds your Chrome's profile
folder, that a site you are signed in to opens signed in, and that a download
in browse's tab is refused while one in your own tab still works.

To turn it off again, turn off the switch at `chrome://inspect/#remote-debugging`.

## Everything Playwright's MCP does

Each of Playwright MCP's actions (version 0.0.86) and the browse step that
does it. `test/parity.test.mjs` runs one test per row on local pages and,
where a form is sent, checks what the server received.

| Playwright MCP | browse |
|---|---|
| `browser_navigate` | `open URL` |
| `browser_navigate_back` | `back` (and `forward`, `reload`) |
| `browser_snapshot` | `outline`; `open` and every step also answer with what changed |
| `browser_find` | `find "words"` |
| `browser_click` | `click b3`, `click "words"`, `double click`, `right click`, `click at x y` |
| `browser_type` | `type f1 "text"`, `type "text"` (then `press Enter` to send) |
| `browser_fill_form` | several `type`, `select`, `check` steps in one call |
| `browser_select_option` | `select s1 "Option"` |
| `browser_press_key` | `press Enter`, `press Control+A` |
| `browser_hover` | `hover l2` |
| `browser_drag` | `drag b3 to b7`, `drag "Card" to "Done"` |
| `browser_file_upload` | `upload "/whole/path"`: only files the user named, never keys or secrets |
| `browser_handle_dialog` | `accept`, `accept "text"`; boxes are cancelled otherwise |
| `browser_wait_for` | `wait 2`, `wait for "words"`, `wait for "words" gone` |
| `browser_take_screenshot` | `look`, `look b3` |
| `browser_console_messages` | `console` |
| `browser_network_requests` | `requests` |
| `browser_resize` | `resize 375 812`, `resize` |
| `browser_tabs` | `tabs`, `tab 2`, `new tab URL`, `close tab 2` |
| `browser_close` | not needed: the browser closes with the server, and `close tab 2` closes a tab |
| `browser_network_request` (one request's body) | missing: bodies cost many tokens; `requests` gives the address and status |
| `browser_drop` (files dropped on a zone with no file field) | missing: `upload` covers zones that have a file field, which most do |
| `browser_emulate_media` | missing: rarely needed for a task |
| `browser_evaluate`, `browser_run_code_unsafe` | left out on purpose: running the page's own code would get around the refusals below |

## What it will not do

- It never types into password fields or payment fields (card number,
  security code, expiry, IBAN, account numbers). It says so, and the agent
  asks you to fill them in the window.
  The one exception is for testing your own app: started with `--test-sites`,
  it types test passwords and test cards on pages whose address is exactly
  `localhost`, `127.0.0.1`, `[::1]`, `*.localhost` or `*.test`. The address
  is checked at every step. What it typed there never comes back in an
  answer or a trace (it shows as `•••`).
- It does not solve CAPTCHAs or other human checks. It says one is there.
- It refuses downloads and says so; you can download in the window.
- It uploads only a file the user named by its whole path, and never keys,
  secrets or hidden files.
- It cancels "Are you sure?" boxes unless the step before is `accept`.
- It opens only `http`, `https` and `file` addresses.

## Where it is weak

- Canvas apps (maps, design tools, games): their content has no names, so
  the agent has to `look` and then `click at x y`. That costs a picture.
- Frames from another site inside a frame from another site are not entered.
- A page that blocks headless or automated browsers shows its block page
  (the agent sees that, and the user can use the visible window instead).
- Controls made of plain `div`s are found when they listen for clicks, can be
  focused or show a pointer cursor; a page that handles every click in one
  place (and is not React) can still hide some.

## Tests and the benchmark

```bash
npm test          # pure tests, plus a headless Chrome on local pages
npm run bench     # real public sites; writes bench/BROWSE-RESULTS.md
node bench/claude-ab.mjs --only browse,playwright,none --prompt both --reps 2
                  # real Claude; writes bench/CLAUDE-AB.md
```

`claude-ab` runs each arm with Claude Code's own system prompt (as users run
it) and, with `--prompt lean`, with the same short system prompt for every
arm, where what is left is mostly the browser tool. Its `none` arm has no
tools, so "tool adds" (an arm's tokens minus `none`'s on the same task) is
what the browser tool itself costs.

Three of its ten tasks fill in forms with test data: a contact form and a
three-step signup with a file upload, served from `test/fixtures` on this
machine, and the upload page of the-internet.herokuapp.com. For the local
forms an answer counts as right only if the server received the right fields
and file.

`--suite e2e` runs the seven whole tasks instead (`--suite all` runs both).
Their apps are in `test/fixtures` with the server in `test/apps.mjs`; each run
starts from a fresh app state, and a run counts as right only if the server
got the right booking, quote, account, order, ticket, wishlist entry or
archived tasks, and the answer has the number or price asked for. Two flows
("Load more", "Archive done") are repeated work. Two of them type a test password and a test card, so
browse needs `--browse-args "--test-sites"` (D-61). The consistency table
gives each task's mean ± standard deviation, range and coefficient of
variation.

The Chrome tests are skipped when no Chrome is installed. The benchmark needs
the network and uses Playwright (a dev dependency) only to measure the
accessibility tree it compares against.
