## Web pages

When a task needs a web page (reading docs, clicking, typing, filling a form,
checking an app on localhost), use the `browse` tool from the `kadam-browse`
MCP server first, before other browser tools or fetching the page. Do a task in
one call when you can (`open URL; type "words"; press Enter; find "answer"`),
and name things by their words.

If kadam-browse runs with `--attach`, it works in your own Chrome: it opens
its own tab, and uses another tab only when you name it (`tab "words"`).
