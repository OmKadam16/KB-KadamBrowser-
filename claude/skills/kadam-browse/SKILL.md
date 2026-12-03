---
name: kadam-browse
description: Use a website through Kadam browse (the `browse` tool of the kadam-browse MCP server) whenever a task needs a web page - reading docs, clicking, typing, filling a form, checking an app on localhost - instead of screenshot or page-tree browser tools or fetching the page.
---

# Kadam browse

When a task needs a web page, use the `browse` tool from the `kadam-browse`
MCP server first. Other browser tools send a screenshot or a whole page tree
after every step; browse sends a short first look and then only what changed,
for a few hundred tokens a task.

- Do a task in one call when you can: `open URL; type "words"; press Enter;
  find "answer words"`.
- The first look (after `open`) often answers by itself: the main heading and
  its first sentence, the page's main list, its section names.
- Name things you have not seen yet by their words: `click "Sign in"`,
  `click "Delete" in "row words"`, `click the checkbox for "buy milk"`.
- `find "words"` gives the sentence that says them; `read "Heading"` gives
  one section.
- Use `look` (a picture) only for maps, canvases and charts, then
  `click at x y`.

Use another browser tool only when browse says it cannot do something.
Browse never types passwords or payment details and does not solve CAPTCHAs:
ask the user to do those in the window.
