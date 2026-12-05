// D-57: the script Kadam browse puts in every page it visits.
//
// It finds what a person could use on any page (links, buttons, fields,
// selects, checkboxes, tabs, dialogs) by role and accessible name, gives each
// a short handle (`b3`, `f1`), and builds the short outline, the snapshots
// that steps are compared with, the page text and word searches.
//
// Handles: within one document a thing keeps its handle while it lives (a
// WeakMap); a new document reuses the handle of the thing with the same kind,
// name and place among things with that name, from the state the server keeps.

export const PAGE_SCRIPT = String.raw`(() => {
if (window.__kadamBrowse) return;
const K = { doc: Math.random().toString(36).slice(2), mutations: 0 };
Object.defineProperty(window, "__kadamBrowse", { value: K, configurable: true, enumerable: false });
const watch = () => {
  try { new MutationObserver((list) => { K.mutations += list.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (error) {}
};
watch();

// Things the page listens to clicks on: a div used as a button often has no role.
const listened = new WeakSet();
try {
  const CLICKS = new Set(["click", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart"]);
  const original = EventTarget.prototype.addEventListener;
  const hooked = { addEventListener(type, listener, options) {
    if (CLICKS.has(type) && this instanceof Element) listened.add(this);
    return original.call(this, type, listener, options);
  } }.addEventListener;
  Object.defineProperty(hooked, "toString", { value: () => original.toString(), configurable: true });
  EventTarget.prototype.addEventListener = hooked;
} catch (error) {}
/** A click handler on the element itself: addEventListener, onclick, or React's props. */
function clickable(el) {
  if (listened.has(el) || typeof el.onclick === "function") return true;
  for (const key of Object.keys(el)) if (key.startsWith("__reactProps") && el[key] && typeof el[key].onClick === "function") return true;
  return false;
}

const handleOf = new WeakMap();
const byHandle = new Map();
const clean = (text) => (text || "").replace(/\s+/g, " ").trim();
const clip = (text, size) => text.length > size ? text.slice(0, size - 1).trimEnd() + "…" : text;
const quote = (text) => '"' + text.replace(/"/g, "'") + '"';
/** Cut text that says how much is missing: "Ring the bell…+23" (D-66). */
const cut = (text, size) => {
  if (text.length <= size) return text;
  const kept = text.slice(0, size - 1).trimEnd();
  return kept + "…+" + (text.length - kept.length);
};
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "IFRAME", "OBJECT", "EMBED", "CANVAS", "VIDEO", "AUDIO", "MAP", "svg", "SVG", "math"]);
const BUTTON_INPUTS = new Set(["button", "submit", "reset", "image", "file", "color"]);
const CONTAINERS = new Set(["listbox", "menu", "menubar", "tablist", "radiogroup", "tree", "grid", "list", "table", "rowgroup"]);
const POINTER_TAGS = new Set(["DIV", "SPAN", "LI", "IMG", "TD", "I", "P", "SECTION", "ARTICLE"]);
let pointerBudget = 0;

const roleOf = (el) => (el.getAttribute("role") || "").trim().split(/\s+/)[0];

function kindOf(el) {
  const role = roleOf(el);
  const tag = el.tagName;
  switch (role) {
    case "link": return "l";
    case "button": return "b";
    case "menuitem": case "menuitemcheckbox": case "menuitemradio": return "m";
    case "tab": return "t";
    case "option": case "treeitem": return "o";
    case "checkbox": case "radio": case "switch": return "c";
    case "textbox": case "searchbox": return "f";
    case "combobox": return tag === "INPUT" || tag === "TEXTAREA" ? "f" : "s";
    case "slider": case "spinbutton": return "r";
    default: break;
  }
  if (tag === "A" || tag === "AREA") return el.hasAttribute("href") ? "l" : null;
  if (tag === "BUTTON") return "b";
  if (tag === "INPUT") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (type === "hidden") return null;
    if (BUTTON_INPUTS.has(type)) return "b";
    if (type === "checkbox" || type === "radio") return "c";
    if (type === "range") return "r";
    return "f";
  }
  if (tag === "TEXTAREA") return "f";
  if (tag === "SELECT") return "s";
  if (tag === "SUMMARY") return "b";
  const editable = el.getAttribute("contenteditable");
  if (editable !== null && editable !== "false" && !(el.parentElement && el.parentElement.isContentEditable)) return "f";
  if (el.hasAttribute("onclick")) return "x";
  if (el.hasAttribute("tabindex") && el.tabIndex >= 0 && !el.querySelector("a[href], button, input, select, textarea") && clean(el.textContent).length <= 60 && clean(el.textContent) !== "") return "x";
  return null;
}

/** A thing with the pointer cursor and words, where nothing inside it is a control: a div used as a button. */
function pointerItem(el) {
  if (!POINTER_TAGS.has(el.tagName) || pointerBudget <= 0) return false;
  pointerBudget--;
  if (clickable(el)) return true;
  if (getComputedStyle(el).cursor !== "pointer") return false;
  const parent = el.parentElement;
  return !parent || getComputedStyle(parent).cursor !== "pointer";
}

function rootOf(el) { const root = el.getRootNode(); return root && root.getElementById ? root : document; }

function labelledBy(el) {
  const ids = el.getAttribute("aria-labelledby");
  if (!ids) return "";
  return ids.split(/\s+/).map((id) => { const target = rootOf(el).getElementById(id) || document.getElementById(id); return target ? flatText(target) : ""; }).join(" ");
}

/** Text with slots filled in from the light DOM, as it is shown. */
function flatText(node) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1 || SKIP.has(node.tagName)) return "";
  if (node.tagName === "SLOT") {
    const assigned = node.assignedNodes({ flatten: true });
    return (assigned.length > 0 ? assigned : [...node.childNodes]).map(flatText).join(" ");
  }
  return [...(node.shadowRoot ? node.shadowRoot.childNodes : node.childNodes)].map(flatText).join(" ");
}

/** A label's words, without the words of the field inside it. */
function labelText(label) {
  let out = "";
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.nodeValue + " ";
      else if (child.nodeType === 1 && !/^(INPUT|SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(child.tagName)) walk(child);
    }
  };
  walk(label);
  return out;
}

function ownText(el) {
  let text = clean(el.innerText || el.textContent);
  if (text === "") {
    const image = el.querySelector("img[alt], [aria-label], svg title, [title]");
    if (image) text = clean(image.getAttribute("alt") || image.getAttribute("aria-label") || image.getAttribute("title") || image.textContent);
  }
  return text;
}

/** A nameless icon button: a hint from an icon class, like "icon ellipsis" from "oo-ui-icon-ellipsis". */
function iconHint(el) {
  const tokens = [];
  for (const node of [el, ...el.querySelectorAll("[class], use")]) {
    tokens.push(...(node.getAttribute("class") || "").split(/\s+/));
    const href = node.getAttribute("href") || node.getAttribute("xlink:href");
    if (node.tagName.toLowerCase() === "use" && href) tokens.push("icon-" + href.split("#").pop());
  }
  for (const token of tokens) {
    const match = /(?:^|[-_])icons?[-_]+([a-z][a-z0-9-]*)$/i.exec(token) || /^([a-z][a-z0-9]*)[-_]icon$/i.exec(token);
    if (match && !/^(element|wrapper|only|button|small|large)/i.test(match[1])) return "icon " + match[1].replace(/[-_]+/g, " ").toLowerCase();
  }
  if (el.id) return "icon " + el.id.replace(/[-_]+/g, " ").toLowerCase().slice(0, 30);
  // A web component's own class, like <mdn-button class="close">.
  const host = el.getRootNode().host;
  const word = host && (host.getAttribute("class") || "").split(/\s+/).find((token) => /^[a-z]{3,14}$/.test(token));
  if (word) return "icon " + word;
  if (host) return host.tagName.toLowerCase().replace(/^[a-z]+-/, "").replace(/-/g, " ");
  return "";
}

/** Short words next to a control with no label: the text after it, or before it, or its section's heading. */
function besideText(el, after) {
  const words = (node) => node ? clean(node.nodeType === 3 ? node.nodeValue : node.matches("input, select, textarea, button") ? "" : node.textContent) : "";
  const near = (node, next) => {
    for (let at = next ? node.nextSibling : node.previousSibling, steps = 0; at && steps < 3; at = next ? at.nextSibling : at.previousSibling, steps++) {
      if (at.nodeType === 1 && at.matches("input, select, textarea, button, br + br")) break;
      const text = words(at);
      if (text) return text;
    }
    return "";
  };
  let text = after ? near(el, true) || near(el, false) : near(el, false) || near(el, true);
  if (!text && el.parentElement && el.parentElement.children.length === 1) text = after ? near(el.parentElement, true) || near(el.parentElement, false) : near(el.parentElement, false);
  if (!text) {
    // The heading of the part it is in, when that part holds only this control.
    const box = el.closest("div, section, form, fieldset");
    const heading = box && box.querySelectorAll("input, select, textarea").length === 1 ? box.querySelector("h1, h2, h3, h4, h5, h6, legend") : null;
    if (heading) text = clean(heading.textContent);
  }
  return text.length <= 60 ? text : "";
}

function nameOf(el, kind) {
  let name = clean(labelledBy(el));
  if (!name) name = clean(el.getAttribute("aria-label"));
  const field = kind === "f" || kind === "s" || kind === "c" || kind === "r";
  if (!name && el.labels && el.labels.length > 0) name = clean([...el.labels].map(labelText).join(" "));
  if (!name && field && kind !== "c") name = clean(el.getAttribute("placeholder") || el.getAttribute("title") || "");
  if (!name && field && kind !== "c") name = besideText(el, false) || clean(el.getAttribute("name") || "");
  if (!name && el.tagName === "INPUT") {
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "image") name = clean(el.getAttribute("alt"));
    else if (BUTTON_INPUTS.has(type)) name = clean(el.value) || (type === "submit" ? "Submit" : type === "file" ? "Choose file" : "");
  }
  if (!name && !field) name = ownText(el);
  if (!name) name = clean(el.getAttribute("title"));
  if (!name && kind === "l" && el.querySelector("img")) {
    const file = decodeURIComponent((el.getAttribute("href") || "").split(/[?#]/)[0].split("/").pop() || "").replace(/^File:/, "").replace(/[_-]+/g, " ");
    name = "image " + file;
  }
  if (!name && kind === "l") {
    const href = el.getAttribute("href") || "";
    name = href.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40);
  }
  // No label: the words right next to it, as a person reads them (after a checkbox, before a field).
  if (!name && field) name = besideText(el, kind === "c");
  if (!name && kind === "c" && el.parentElement) name = clean(el.parentElement.textContent);
  const host = el.getRootNode().host;
  if (!name && host) name = clean(host.getAttribute("aria-label") || host.getAttribute("title") || "");
  if (!name) name = iconHint(el);
  return clip(name, 40);
}

function shown(el) {
  if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = el.getBoundingClientRect();
  return box.width > 2 && box.height > 2;
}

function clearButThere(el) {
  if (!el.checkVisibility({ visibilityProperty: true })) return false;
  const box = el.getBoundingClientRect();
  return box.width > 2 && box.height > 2;
}

/** A field hidden behind its own styled label is used through the label. */
function proxyOf(el) {
  if (!el.labels) return null;
  for (const label of el.labels) if (shown(label)) return label;
  return null;
}

function regionOf(el) {
  const role = roleOf(el);
  const tag = el.tagName;
  const named = (word) => {
    let name = clip(clean(el.getAttribute("aria-label") || labelledBy(el)), 30);
    // A nameless menu or side column is named by its heading, or its first link.
    if (!name && (word === "nav" || word === "aside")) {
      const inner = el.querySelector("h1, h2, h3, h4, h5, h6, [role=heading]") || el.querySelector("a[href], button");
      name = inner ? clip(clean(inner.textContent), 24) : "";
      if (name.length < 3 || /^\d+$/.test(name)) name = "";
    }
    return name ? word + " " + quote(name) : word;
  };
  const sectioned = () => !!(el.parentElement && el.parentElement.closest("article, section, aside, main, nav"));
  if (role === "dialog" || role === "alertdialog" || (tag === "DIALOG" && el.open)) return "dialog";
  if (role === "navigation" || tag === "NAV") return named("nav");
  if (role === "search" || tag === "SEARCH") return named("search");
  if (role === "banner" || (tag === "HEADER" && !role && !sectioned())) return "header";
  if (role === "contentinfo" || (tag === "FOOTER" && !role && !sectioned())) return "footer";
  if (role === "complementary" || tag === "ASIDE") return named("aside");
  if (role === "main" || tag === "MAIN") return "main";
  if ((role === "form" || tag === "FORM") && (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby"))) return named("form");
  return null;
}

function childrenOf(el) {
  if (el.shadowRoot) return [...el.shadowRoot.children];
  if (el.tagName === "SLOT") { const assigned = el.assignedElements({ flatten: true }); return assigned.length > 0 ? assigned : [...el.children]; }
  return [...el.children];
}

/** A link inside running text: counted in the outline, not listed. */
function inProse(el) {
  const block = el.parentElement && el.parentElement.closest("p, dd, blockquote, figcaption, td, sup, cite, li, span.reference");
  if (!block) return false;
  if (block.tagName === "SUP" || block.tagName === "CITE") return true;
  const whole = clean(block.textContent).length;
  if (block.tagName === "TD" || block.tagName === "LI") {
    // A cell or list item is a list of things unless it is mostly words around its links.
    let linked = 0;
    for (const link of block.querySelectorAll("a[href]")) linked += clean(link.textContent).length;
    return whole - linked > 80 && whole - linked > linked;
  }
  return whole > clean(el.textContent).length + 25;
}

const ADS = /doubleclick|googlesyndication|googleads|adservice|amazon-adsystem|adnxs|criteo|taboola|outbrain|moatads|\/ads?[\/?]/i;
const CAPTCHAS = /recaptcha|hcaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha|captcha/i;

/** A frame from another site, said in one line with where to open it. */
function frameLine(event) {
  let where = event.url;
  try { const url = new URL(event.url); where = clip(url.origin + url.pathname, 70); } catch (error) {}
  return "frame" + (event.title ? " " + quote(event.title) : "") + " from another site: open " + where + " to use it";
}

/** This document and the frames from the same site inside it. */
function documents() {
  const out = [document];
  for (let i = 0; i < out.length && out.length < 20; i++) {
    for (const frame of out[i].querySelectorAll("iframe, frame")) {
      try { const inner = frame.contentDocument; if (inner && inner.body && shown(frame)) out.push(inner); } catch (error) {}
    }
  }
  return out;
}

/** Where a thing in a frame is, in the page's own window. */
function frameOffset(el) {
  let x = 0;
  let y = 0;
  let win = el.ownerDocument.defaultView;
  while (win && win !== window && win.frameElement) {
    const frame = win.frameElement;
    const box = frame.getBoundingClientRect();
    x += box.left + frame.clientLeft;
    y += box.top + frame.clientTop;
    win = frame.ownerDocument.defaultView;
  }
  return { x, y };
}

/** The element above this one: its parent, the host of its shadow root, or the frame it is in. */
function above(at) {
  if (at.parentElement) return at.parentElement;
  const root = at.getRootNode();
  if (root && root.host) return root.host;
  if (root && root.defaultView && root.defaultView !== window) return root.defaultView.frameElement;
  return null;
}

/** Everything the outline and the snapshots need, in page order. */
function collect(ignoreHidden) {
  const events = [];
  let regions = 0;
  let h1 = false;
  let lede = false;
  pointerBudget = 6000;
  const visit = (el, region, group, heading) => {
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      if (!shown(el)) return;
      let inner = null;
      try { inner = el.contentDocument; } catch (error) {}
      const title = clip(clean(el.getAttribute("title") || el.getAttribute("aria-label") || el.getAttribute("name") || ""), 30);
      if (inner && inner.body && inner.body.childElementCount > 0) {
        // A frame from the same site: its things are listed like the page's own.
        const mine = { label: "frame" + (title ? " " + quote(title) : ""), id: ++regions, el, dialog: false, parent: region };
        events.push({ type: "region", region: mine, el });
        visit(inner.body, mine, group, heading);
      } else if (/^https?:/.test(el.src) && !ADS.test(el.src) && !CAPTCHAS.test(el.src)) {
        const box = el.getBoundingClientRect();
        if (box.width * box.height >= 10000) events.push({ type: "frame", el, region, title, url: el.src });
      }
      return;
    }
    if (SKIP.has(el.tagName)) return;
    // display: contents has no box, so checkVisibility says no; its children may show.
    if (!el.checkVisibility() && getComputedStyle(el).display !== "contents") return;
    if (!ignoreHidden && (el.getAttribute("aria-hidden") === "true" || el.inert) && el !== document.body) return;
    const label = regionOf(el);
    let mine = region;
    if (label !== null) {
      mine = { label, id: ++regions, el, dialog: label === "dialog", parent: region };
      if (mine.dialog && !shown(el)) return;
      events.push({ type: "region", region: mine, el });
    }
    const tag = el.tagName;
    let myHeading = heading;
    if (/^H[1-6]$/.test(tag) || roleOf(el) === "heading") {
      const level = tag.length === 2 && tag[0] === "H" ? Number(tag[1]) : Number(el.getAttribute("aria-level") || 2);
      // Without the anchor mark many docs put after a heading (¶, #).
      const text = clip(clean(el.textContent).replace(/\s*[¶§#]$/, ""), 70);
      if (text !== "" && shown(el)) {
        const event = { type: "heading", level, text, region: mine, group, el };
        events.push(event);
        myHeading = event;
        if (level === 1) h1 = true;
      }
    }
    // The first sentence under the main heading, not the copyright line of a footer.
    if (!lede && h1 && tag === "P" && shown(el) && sideOf(mine) === null) {
      const text = clean(el.textContent);
      if (text.length > 30) { lede = true; events.push({ type: "text", text: clip(text, 110), region: mine, group, el }); }
    }
    const kind = kindOf(el);
    if (kind !== null) {
      // A checkbox made see-through so a styled one can be drawn over it is still the one to click.
      const visible = shown(el) || (kind === "c" && clearButThere(el));
      const proxy = visible ? null : (kind === "c" || kind === "f" || kind === "b") ? proxyOf(el) : null;
      if (visible || proxy !== null) {
        events.push({ type: "item", el, kind, region: mine, group, heading: myHeading, proxy, inline: kind === "l" && inProse(el) });
        return;
      }
      if (kind !== "x") return;
    }
    const role = roleOf(el);
    const myGroup = CONTAINERS.has(role) || /^(UL|OL|TABLE|TBODY|DL|MENU)$/.test(tag) ? el : group;
    const before = events.length;
    const pointer = pointerItem(el);
    for (const child of childrenOf(el)) visit(child, mine, myGroup, myHeading);
    if (pointer && events.length === before && shown(el)) {
      const name = ownText(el);
      if (name !== "" && name.length <= 60) events.push({ type: "item", el, kind: "x", region: mine, group, heading: myHeading, proxy: null });
    }
  };
  if (document.body) visit(document.body, null, null, null);
  if (!ignoreHidden && !events.some((event) => event.type === "item")) return collect(true);
  return events;
}

function states(el, kind) {
  const out = [];
  const tag = el.tagName;
  const type = tag === "INPUT" ? (el.getAttribute("type") || "text").toLowerCase() : "";
  if (kind === "f" && /^(email|password|search|number|date|url|tel|time|month|week|datetime-local)$/.test(type)) out.push(type);
  if (kind === "f" && tag === "TEXTAREA") out.push("long");
  if (kind === "f" && roleOf(el) === "combobox") out.push("combobox");
  if (kind === "b" && type === "file") out.push("file");
  if (kind === "c" && (type === "radio" || roleOf(el) === "radio")) out.push("radio");
  if (kind === "c" && roleOf(el) === "switch") out.push("switch");
  const checked = tag === "INPUT" ? el.checked : el.getAttribute("aria-checked") === "true";
  if (checked) out.push("checked");
  const expanded = tag === "SUMMARY" && el.parentElement && el.parentElement.tagName === "DETAILS" ? String(el.parentElement.open) : el.getAttribute("aria-expanded");
  if (expanded === "true") out.push("open"); else if (expanded === "false") out.push("closed");
  if (el.getAttribute("aria-selected") === "true") out.push("selected");
  if (el.getAttribute("aria-pressed") === "true") out.push("pressed");
  const current = el.getAttribute("aria-current");
  if (current && current !== "false") out.push("current");
  if (el.disabled || el.getAttribute("aria-disabled") === "true") out.push("disabled");
  if (el.required || el.getAttribute("aria-required") === "true") out.push("required");
  if (el.getAttribute("aria-invalid") === "true" || (el.matches && el.matches(":user-invalid"))) out.push("invalid");
  return out;
}

function valueOf(el, kind, size = 40) {
  if (kind === "s" && el.tagName === "SELECT") { const option = el.selectedOptions[0]; return option ? clip(clean(option.textContent), 30) : ""; }
  if (kind === "r") return String(el.value !== undefined && el.tagName === "INPUT" ? el.value : el.getAttribute("aria-valuenow") || "");
  if (kind !== "f") return undefined;
  // Passwords, sign-in codes and payment fields are never read back (D-61: also when browse typed a test value there).
  if (sensitive(el) !== null) return el.value ? "•••" : "";
  const value = el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? el.value : el.textContent;
  return cut(clean(value), size);
}

/** Handles for this list of items and dialogs, reusing the server's state across documents. */
function assign(items, state) {
  const seen = Object.create(null);
  const taken = new Set();
  for (const item of items) {
    // A frame from another site keeps its own keys, so its "Accept" is not the page's.
    const base = (K.scope || "") + item.kind + "|" + item.name;
    const nth = seen[base] = (seen[base] || 0) + 1;
    const key = base + "|" + nth;
    let handle = handleOf.get(item.el);
    if (handle === undefined || taken.has(handle)) {
      handle = state.keys[key];
      const owner = handle === undefined ? undefined : byHandle.get(handle);
      if (handle === undefined || taken.has(handle) || (owner !== undefined && owner !== item.el && owner.isConnected && handleOf.get(owner) === handle)) {
        state.next[item.kind] = (state.next[item.kind] || 0) + 1;
        handle = item.kind + state.next[item.kind];
      }
      handleOf.set(item.el, handle);
    }
    if (state.keys[key] === undefined) state.keys[key] = handle;
    taken.add(handle);
    byHandle.set(handle, item.el);
    item.h = handle;
  }
}

function scan(state) {
  const events = collect(false);
  const things = [];
  for (const event of events) {
    if (event.type === "item") { event.name = nameOf(event.el, event.kind); things.push(event); }
    if (event.type === "region" && event.region.dialog) {
      const name = clip(clean(event.el.getAttribute("aria-label") || labelledBy(event.el) || (event.el.querySelector("h1, h2, h3, h4, [role=heading]") || { textContent: "" }).textContent), 40);
      event.kind = "d"; event.name = name; event.region.item = event; things.push(event);
    }
  }
  assign(things, state);
  const modal = events.filter((event) => event.type === "region" && event.region.dialog && (event.el.getAttribute("aria-modal") === "true" || (event.el.tagName === "DIALOG" && event.el.matches(":modal")))).pop();
  return { events, things, modal: modal ? modal.region : null };
}

const within = (region, ancestor) => { for (let at = region; at; at = at.parent) if (at === ancestor) return true; return false; };
const dialogOf = (region) => { for (let at = region; at; at = at.parent) if (at.dialog) return at; return null; };

/** In the outline, the row of each of a few buttons or checkboxes that share a name (two "Toggle Todo" boxes). */
let rowOf = new Map();
const rowWords = (el, name, rows) => {
  const row = el.closest(rows);
  return row ? clip(clean(row.innerText || row.textContent).replace(name, "").replace(/\s+/g, " ").trim(), 30) : "";
};

function token(item) {
  const flags = states(item.el, item.kind);
  const value = valueOf(item.el, item.kind);
  const row = rowOf.get(item);
  return item.h + " " + quote(item.name) + (row ? " in " + quote(row) : "") + (flags.length > 0 ? " [" + flags.join(" ") + "]" : "") + (value ? "=" + quote(value) : "");
}

/** Items on one line: runs of more than five of a kind in one list are folded. */
let proseLinks = 0;
/** True while one part is listed in full (read nav "Site"). */
let listAll = false;
/** The first look: few links per block, the things you fill in or press all shown. */
let compact = false;
/** Things the outline left out, said once at the end. */
let hiddenItems = 0;
const LINKS = 3;
const OTHERS = 6;
function itemLine(all) {
  const out = [];
  const items = all.filter((item) => !item.inline);
  const prose = all.length - items.length;
  for (let i = 0; i < items.length;) {
    let j = i;
    while (j < items.length && items[j].kind === items[i].kind && items[j].group === items[i].group && items[i].group !== null) j++;
    if (!listAll && j - i > 5) {
      for (let k = i; k < i + 3; k++) out.push(token(items[k]));
      out.push("+" + (j - i - 3) + " more like it");
      i = j;
    } else {
      out.push(token(items[i]));
      i++;
    }
  }
  proseLinks += prose;
  if (compact) {
    // Kept in page order: up to three links and six other things.
    const kept = [];
    let links = 0;
    let others = 0;
    let left = 0;
    for (const item of items) {
      const isLink = item.kind === "l";
      if (isLink ? links < LINKS : others < OTHERS) { kept.push(token(item)); if (isLink) links++; else others++; } else left++;
    }
    hiddenItems += left;
    return kept.join(" ") + (left > 0 ? " +" + left : "");
  }
  const shown = !listAll && out.length > 14 ? out.slice(0, 12).concat(["+" + (out.length - 12) + " more"]) : out;
  return shown.join(" ");
}

/** Menus, side columns and footers: on the first look only their first few things. */
const SIDE = 4;
function sideOf(region) {
  for (let at = region; at; at = at.parent) {
    if (at.dialog) return null;
    if (/^(nav|aside|footer)\b/.test(at.label)) return at;
  }
  return null;
}
const wanted = (region, only) => {
  for (let at = region; at; at = at.parent) if (!at.dialog && (at.label === only || at.label.startsWith(only + " "))) return true;
  return false;
};

/**
 * The first look at a page, in a few lines: the search box and fields in full,
 * the main heading and its first sentence, the first things to use, the names
 * of the sections, and the menus as names and counts. Everything else is still
 * there: click "words" reaches it, find shows handles, read a section.
 */
function glance(events, max) {
  const lines = [];
  const items = events.filter((event) => event.type === "item");
  const sideItem = (event) => sideOf(event.region) !== null && !inSearch(event);
  const inSearch = (event) => { for (let at = event.region; at; at = at.parent) if (/^search\b/.test(at.label)) return true; return false; };
  const used = new Set();
  const list = (picked, limit) => {
    const shown = picked.slice(0, limit);
    for (const event of shown) used.add(event);
    return shown.map(token).join(" ") + (picked.length > limit ? " +" + (picked.length - limit) : "");
  };
  // A second search box with the same name (one for small screens) is the same thing.
  const searchNames = new Set();
  const search = items.filter((event) => inSearch(event) && !searchNames.has(event.kind + event.name) && searchNames.add(event.kind + event.name));
  for (const event of items) if (inSearch(event)) used.add(event);
  if (search.length > 0) lines.push("search: " + list(search, 6));
  // Fields to fill in, and the buttons of their forms.
  const isFile = (event) => event.kind === "b" && event.el.matches && event.el.matches("input[type=file]");
  const fields = items.filter((event) => (/^[fscr]$/.test(event.kind) || isFile(event)) && !used.has(event) && !sideItem(event));
  const forms = new Set(fields.map((event) => event.el.closest("form")).filter(Boolean));
  const formItems = items.filter((event) => !used.has(event) && !sideItem(event) && (fields.includes(event) || (event.kind === "b" && forms.has(event.el.closest("form")))));
  if (formItems.length > 0) lines.push("fields: " + list(formItems, 10));
  const heads = events.filter((event) => event.type === "heading" && sideOf(event.region) === null);
  const h1 = heads.find((event) => event.level === 1);
  if (h1) lines.push("# " + h1.text);
  const lede = events.find((event) => event.type === "text");
  if (lede) lines.push("  " + quote(lede.text));
  // The first things in the content, before its first section.
  const below = heads.filter((event) => event !== h1 && (!h1 || event.level > 1));
  const level = below.length > 0 ? Math.min(...below.map((event) => event.level)) : 0;
  const sections = below.filter((event) => event.level === level);
  const firstSection = sections[0] ? events.indexOf(sections[0]) : events.length;
  // Names said many times (upvote, edit, Reply) and skip links are not worth a place here.
  const times = new Map();
  for (const event of items) times.set(event.name, (times.get(event.name) || 0) + 1);
  // The page's main list (stories, results, products): links made the same way, with longer names.
  const shapes = new Map();
  for (const event of items) {
    if (event.kind !== "l" || used.has(event) || sideItem(event) || event.inline || times.get(event.name) >= 3) continue;
    const parent = event.el.parentElement;
    const shape = event.el.className + "|" + (parent ? parent.tagName + "." + parent.className : "") + "|" + (event.el.closest("tr, li, article") || { tagName: "" }).tagName;
    if (!shapes.has(shape)) shapes.set(shape, []);
    shapes.get(shape).push(event);
  }
  // Longer names as a group (a short title like "GPU Canvas" stays in its list, in its place); menus have short ones.
  const median = (group) => group.map((event) => event.name.length).sort((a, b) => a - b)[Math.floor(group.length / 2)];
  const main = [...shapes.values()].filter((group) => median(group) >= 15).sort((a, b) => b.length - a.length)[0];
  let listLine = null;
  // An article (a lede and sections) has no main list; neither does a page whose sections are the list.
  const inHeads = main ? main.filter((event) => sections.some((head) => head.el.contains(event.el))).length : 0;
  if (main && main.length >= 6 && !(lede && sections.length >= 3) && sections.length < 6 && inHeads < main.length / 2) listLine = "list (" + main.length + "): " + main.slice(0, 5).map((event, at) => event.h + " " + quote(event.name.endsWith("…") ? clip(clean(event.el.innerText || event.el.textContent), at === 0 ? 120 : 70) : event.name)).join(" ");
  const top = items.filter((event) => !used.has(event) && !sideItem(event) && !event.inline && events.indexOf(event) < firstSection && times.get(event.name) < 5 && !/^skip to /i.test(event.name));
  if (top.length > 0) {
    const limit = listLine !== null ? 5 : sections.length > 0 ? 6 : 10;
    // Short names with a count ("Open 639", "Cart 2") often answer a question by themselves: keep up to three past the cut.
    const counts = top.slice(limit).filter((event) => event.kind !== "f" && /\d/.test(event.name) && event.name.length <= 30).slice(0, 3);
    for (const event of counts) used.add(event);
    lines.push("top: " + list(top.filter((event, at) => at < limit), limit) + (counts.length > 0 ? " " + counts.map(token).join(" ") : "") + (top.length > limit + counts.length ? " +" + (top.length - limit - counts.length) : ""));
  }
  if (listLine !== null) lines.push(listLine);
  if (sections.length > 0) {
    const names = sections.slice(0, 10).map((event) => {
      const link = items.find((item) => event.el.contains(item.el) && item.kind === "l");
      return link ? token(link) : quote(clip(event.text, 32));
    });
    lines.push("#".repeat(level) + " " + names.join(" ") + (sections.length > 10 ? " +" + (sections.length - 10) : ""));
  }
  // Menus, side columns and footers: names and how many things each has.
  const parts = new Map();
  for (const event of items) { const part = sideOf(event.region); if (part !== null && !used.has(event)) parts.set(part.label, (parts.get(part.label) || 0) + 1); }
  if (parts.size > 0) {
    const named = [...parts].map(([label, count]) => label + " " + count);
    lines.push("parts: " + named.slice(0, 6).join(", ") + (named.length > 6 ? " +" + (named.length - 6) : ""));
  }
  for (const event of events.filter((event) => event.type === "frame").slice(0, 2)) lines.push(frameLine(event));
  const left = items.length - used.size;
  if (left > 0) lines.push("(" + left + " more: find \"words\" or outline)");
  return lines.slice(0, max);
}

K.outline = (state, max, only, full) => {
  rowOf = new Map();
  proseLinks = 0;
  hiddenItems = 0;
  listAll = !!only;
  compact = !only && !full;
  const side = compact ? 3 : SIDE;
  const { events, modal } = scan(state);
  if (compact && !modal) return { state, lines: glance(events, max), captcha: captcha() };
  if (modal) compact = false;
  const lines = [];
  let shownEvents = only ? events.filter((event) => event.region && wanted(event.region, only)) : events;
  // Folded parts: per side region, how many things were left out, and its note.
  const folded = new Map();
  // A name said again and again (edit, Copy, Reply): its first two, then one count at the end.
  const times = new Map();
  for (const event of shownEvents) if (event.type === "item" && !event.inline) times.set(event.name, (times.get(event.name) || 0) + 1);
  rowOf = new Map();
  for (const event of shownEvents) {
    if (event.type !== "item" || event.inline || !/^[cbx]$/.test(event.kind) || !(times.get(event.name) >= 2 && times.get(event.name) <= 8)) continue;
    const words = rowWords(event.el, event.name, "li, tr, article, [role=row], [role=listitem]");
    if (words !== "") rowOf.set(event, words);
  }
  const repeats = new Map();
  // On the first look of a long page, only the top levels of headings.
  let deepest = 6;
  if (compact) {
    const heads = shownEvents.filter((event) => event.type === "heading" && sideOf(event.region) === null);
    if (heads.length > 10) deepest = heads.filter((event) => event.level <= 2).length >= 3 ? 2 : 3;
  }
  if (modal) {
    const behind = events.filter((event) => event.type === "item" && !within(event.region, modal)).length;
    shownEvents = events.filter((event) => within(event.region, modal));
    lines.push("(a dialog covers the page; " + behind + " things behind it cannot be used until it closes)");
  }
  const blocks = [];
  let block = null;
  const printed = new Set();
  let region = undefined;
  const flush = () => { if (block !== null && (block.head !== null || block.items.length > 0)) blocks.push(block); block = null; };
  const open = (head, event) => { flush(); block = { head, items: [], group: event.group, prefix: "" }; };
  for (const event of shownEvents) {
    if (event.type === "region") continue;
    if (event.type === "frame") { flush(); blocks.push({ head: null, items: [], group: null, prefix: "", text: frameLine(event) }); continue; }
    if (!only && event.type === "item" && times.get(event.name) >= 5 && !event.inline) {
      const seen = (repeats.get(event.name) || 0) + 1;
      repeats.set(event.name, seen);
      if (seen > 2) continue;
    }
    if (event.type === "heading" && event.level > deepest && sideOf(event.region) === null) continue;
    const part = only ? null : sideOf(event.region);
    if (part !== null && (event.type === "item" || event.type === "heading")) {
      const fold = folded.get(part) || { shown: 0, hidden: 0, note: null };
      folded.set(part, fold);
      if (event.type === "heading" ? compact || fold.shown > 0 || fold.hidden > 0 : fold.shown >= side) {
        if (event.type === "item") {
          fold.hidden++;
          if (fold.note === null) {
            fold.note = { head: null, items: [], group: null, prefix: "", fold, label: part.label };
            if (block !== null) { const keep = block; block = null; blocks.push(keep); }
            blocks.push(fold.note);
          }
        }
        continue;
      }
      if (event.type === "item") fold.shown++;
    }
    if (event.region !== region) {
      region = event.region;
      flush();
      if (region !== null && !printed.has(region)) {
        printed.add(region);
        const label = region.dialog ? "dialog " + region.item.h + (region.item.name ? " " + quote(region.item.name) : "") : region.label;
        block = { head: null, items: [], group: null, prefix: label + ":" };
      }
    }
    if (event.type === "heading") { open(event, event); continue; }
    if (event.type === "text") { flush(); blocks.push({ head: null, items: [], group: null, prefix: "", text: "  " + quote(event.text) }); continue; }
    if (block === null) block = { head: null, items: [], group: event.group, prefix: "" };
    block.items.push(event);
  }
  flush();
  const render = (b) => {
    if (b.text) return [b.text];
    if (b.fold) return [compact ? "  +" + b.fold.hidden + " more in " + b.label : "  +" + b.fold.hidden + " more in " + b.label + "; read " + b.label + " lists them"];
    const out = [];
    let items = b.items;
    if (b.head !== null) {
      const marks = "#".repeat(Math.min(b.head.level, 6));
      // A heading that is a link: "### l12 "Title"", not the title twice.
      const inside = items.filter((item) => b.head.el.contains(item.el));
      if (inside.length === 1 && inside[0].name.toLowerCase() === b.head.text.toLowerCase().slice(0, 40).replace(/…$/, "")) {
        out.push((b.prefix ? b.prefix + " " : "") + marks + " " + token(inside[0]));
        items = items.filter((item) => item !== inside[0]);
      } else out.push((b.prefix ? b.prefix + " " : "") + marks + " " + b.head.text);
      const line = items.length > 0 ? itemLine(items) : "";
      if (line !== "") out.push("  " + line);
    } else {
      const line = itemLine(items);
      if (line !== "" || b.prefix) out.push((b.prefix ? b.prefix + " " : "") + line);
    }
    return out;
  };
  const shape = (b) => (b.head ? "h" + b.head.level : "") + "|" + b.items.map((item) => item.kind).join("");
  for (let i = 0; i < blocks.length;) {
    let j = i;
    const group = blocks[i].group;
    while (j < blocks.length && group !== null && blocks[j].group === group && shape(blocks[j]) === shape(blocks[i])) j++;
    if (j - i > 4) {
      for (let k = i; k < i + 2; k++) lines.push(...render(blocks[k]));
      lines.push("  +" + (j - i - 2) + " more like it");
      i = j;
    } else {
      lines.push(...render(blocks[i]));
      i++;
    }
  }
  const again = [...repeats].filter(([, count]) => count > 2).map(([name, count]) => quote(name) + " ×" + (count - 2));
  const all = lines.filter((line) => line.trim() !== "");
  const cut = all.length > max ? all.slice(0, max) : all;
  if (compact) {
    // One line for everything left out: folded parts, repeats, links in running text, cut lines.
    let left = hiddenItems + proseLinks + [...repeats.values()].reduce((sum, count) => sum + Math.max(0, count - 2), 0);
    for (const fold of folded.values()) left += fold.hidden;
    if (all.length > max) left += all.slice(max).join(" ").split(/ (?=[a-z]\d+ ")/).length;
    if (left > 0) cut.push("(" + left + " more things not listed: click \"words\" works on any; find \"words\"; read \"Heading\"; outline lists all)");
    return { state, lines: cut, captcha: captcha() };
  }
  if (all.length > max) cut.push("... " + (all.length - max) + " more lines; find \"words\" or read");
  if (again.length > 0) cut.push("(also " + again.slice(0, 4).join(", ") + (again.length > 4 ? " and " + (again.length - 4) + " more names" : "") + " further down; find \"words\" lists them)");
  if (proseLinks > 0) cut.push("(" + proseLinks + (proseLinks === 1 ? " link" : " links") + " in running text " + (proseLinks === 1 ? "is" : "are") + " not listed; find \"words\" finds them)");
  return { state, lines: cut, captcha: captcha() };
};

function captcha() {
  for (const frame of document.querySelectorAll("iframe")) {
    if (CAPTCHAS.test(frame.src || "") && shown(frame)) return true;
  }
  if (/^just a moment/i.test(document.title)) return true;
  const text = (document.body && document.body.innerText || "").slice(0, 4000);
  return /verify (that )?you are (a )?human|i'?m not a robot|are you a robot|complete the security check/i.test(text);
}

const BLOCK = "p,li,td,th,dd,dt,h1,h2,h3,h4,h5,h6,blockquote,pre,figcaption,caption,label,legend,summary,button,a,option";
function textBlocks(known, inside) {
  const out = [];
  if (!document.body) return out;
  const seen = new Set();
  for (const doc of documents()) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null && out.length < 4000; node = walker.nextNode()) {
    if (node.nodeValue.trim() === "") continue;
    const parent = node.parentElement;
    if (!parent || SKIP.has(parent.tagName)) continue;
    const block = parent.closest(BLOCK) || parent;
    if (seen.has(block)) continue;
    seen.add(block);
    if (!block.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const text = clip(clean(block.textContent), 100);
    if (text.length > 1) {
      out.push(text);
      // The links and buttons inside these words (at most three), so new words can name them.
      if (inside && !block.matches("a,button")) {
        const handles = [...block.querySelectorAll("a,button,[role=link],[role=button]")].map((el) => handleOf.get(el)).filter((handle) => handle !== undefined && known[handle] !== undefined);
        if (handles.length > 0) inside[text] = handles.slice(0, 3);
      }
    }
  }
  }
  return out;
}

function deepActive() {
  let active = document.activeElement;
  for (;;) {
    if (active && active.shadowRoot && active.shadowRoot.activeElement) { active = active.shadowRoot.activeElement; continue; }
    let inner = null;
    try { inner = active && (active.tagName === "IFRAME" || active.tagName === "FRAME") ? active.contentDocument : null; } catch (error) {}
    if (inner && inner.activeElement && inner.activeElement !== inner.body) { active = inner.activeElement; continue; }
    return active;
  }
}

function describeElement(el) {
  for (let at = el; at; at = above(at)) {
    const handle = handleOf.get(at);
    if (handle !== undefined && byHandle.get(handle) === at) return handle;
  }
  const text = clip(clean(el.textContent), 30);
  return el.tagName.toLowerCase() + (text ? " " + quote(text) : "");
}

/** A frame from another site, seen from the page: its things on one line. */
K.frameItems = (state, max) => {
  const { things } = scan(state);
  const items = things.filter((thing) => thing.kind !== "d");
  const line = items.slice(0, max).map(token).join(" ") + (items.length > max ? " +" + (items.length - max) : "");
  return { state, line, text: clip(clean(document.body ? document.body.innerText : ""), 160) };
};

K.observe = (state) => {
  const { things, modal } = scan(state);
  const out = {};
  const times = new Map();
  for (const thing of things) times.set(thing.name, (times.get(thing.name) || 0) + 1);
  const forms = new Map();
  for (const thing of things) {
    const entry = { n: thing.name };
    // The form a field or button is in: when a form's fields are swapped, its buttons are said too (D-64).
    const form = /^[bfscr]$/.test(thing.kind) ? thing.el.form || thing.el.closest("form") : null;
    if (form) {
      if (!forms.has(form)) forms.set(form, (K.scope || "") + (forms.size + 1));
      entry.m = forms.get(form);
    }
    // Several things say the same (two "Toggle Todo" boxes): the words of each one's row tell them apart.
    const repeats = times.get(thing.name);
    // A lone checkbox or button in a list row ("Toggle Todo", "Delete") says its row too: the next row will share its name.
    const lone = repeats === 1 && /^[cbx]$/.test(thing.kind) && thing.name.length <= 20;
    if ((repeats >= 2 && repeats <= 8) || lone) {
      const row = thing.el.closest(lone ? "li, tr, [role=row], [role=listitem]" : "li, tr, article, [role=row], [role=listitem]");
      const words = row ? clean(row.innerText || row.textContent).replace(thing.name, "").replace(/\s+/g, " ").trim() : "";
      if (words !== "") entry.r = clip(words, 30);
    }
    if (thing.kind !== "d") {
      const flags = states(thing.el, thing.kind);
      if (flags.length > 0) entry.s = flags.join(" ");
      const value = valueOf(thing.el, thing.kind);
      if (value !== undefined) entry.v = value;
      const dialog = dialogOf(thing.region);
      if (dialog && dialog.item) entry.d = dialog.item.h;
    }
    out[thing.h] = entry;
  }
  const active = deepActive();
  const alerts = [...document.querySelectorAll("[role=alert], [role=status], [aria-live=assertive], [aria-live=polite], output")]
    .filter((node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map((node) => clip(clean(node.innerText || node.textContent), 160)).filter((text) => text !== "");
  const inside = {};
  const blocks = textBlocks(out, inside);
  return {
    state,
    snapshot: {
      url: location.href, title: document.title, doc: K.doc, things: out,
      dialogs: things.filter((thing) => thing.kind === "d").map((thing) => thing.h),
      modal: modal && modal.item ? modal.item.h : null,
      focus: active && active !== document.body && active !== document.documentElement ? describeElement(active) : null,
      alerts, blocks, inside, captcha: captcha(),
      y: Math.round(scrollY), height: document.documentElement.scrollHeight,
    },
  };
};

/** The thing a handle names, if it is still on the page. */
function element(handle) {
  const el = byHandle.get(handle);
  return el && el.isConnected && handleOf.get(el) === handle ? el : null;
}

function deepPoint(x, y) {
  let at = document.elementFromPoint(x, y);
  for (;;) {
    if (at && at.shadowRoot) { const inner = at.shadowRoot.elementFromPoint(x, y); if (!inner || inner === at) break; at = inner; continue; }
    let doc = null;
    try { doc = at && (at.tagName === "IFRAME" || at.tagName === "FRAME") ? at.contentDocument : null; } catch (error) {}
    if (!doc) break;
    const box = at.getBoundingClientRect();
    x -= box.left + at.clientLeft;
    y -= box.top + at.clientTop;
    const inner = doc.elementFromPoint(x, y);
    if (!inner) break;
    at = inner;
  }
  return at;
}

function contains(outer, inner) {
  for (let at = inner; at; at = above(at)) if (at === outer) return true;
  return false;
}

/** The name of what a handle is about to click, for the benchmark's read-only check. */
K.nameFor = (handle) => {
  const el = element(handle);
  return el === null ? "gone" : String(nameOf(el, handle[0]) || "");
};

/** The same for a click at a place in the window: the button or link there, or nothing (a map, a canvas). */
K.nameAt = (x, y) => {
  for (let at = deepPoint(x, y); at; at = above(at)) {
    const kind = kindOf(at);
    if (kind) return String(nameOf(at, kind) || "");
  }
  return "";
};

/** Scrolls it into view; the middle of its box, or why it cannot be used. */
K.point = (handle) => {
  let el = element(handle);
  if (el === null) return "gone";
  if (!shown(el) && !(kindOf(el) === "c" && clearButThere(el))) { const proxy = proxyOf(el); if (proxy === null) return "it is hidden"; el = proxy; }
  const frame = el.ownerDocument.defaultView.frameElement;
  if (el.ownerDocument !== document && frame) frame.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = el.getBoundingClientRect();
  const offset = frameOffset(el);
  const x = Math.min(Math.max(offset.x + box.left + Math.min(box.width / 2, 200), 1), innerWidth - 1);
  const y = Math.min(Math.max(offset.y + box.top + box.height / 2, 1), innerHeight - 1);
  const top = deepPoint(x, y);
  // A label over its own field is the field.
  const label = (hit) => hit.tagName === "LABEL" && hit.control === el;
  if (!top || contains(el, top) || contains(top, el) || label(top)) return { x, y };
  // The middle is covered: another part of the same thing may not be (D-68).
  for (const rect of el.getClientRects()) {
    const across = rect.left + rect.width / 2, down = rect.top + rect.height / 2;
    for (const [left, high] of [[across, down], [rect.left + 4, down], [rect.right - 4, down], [across, rect.top + 3], [across, rect.bottom - 3]]) {
      const px = offset.x + left, py = offset.y + high;
      if (px < 1 || py < 1 || px > innerWidth - 1 || py > innerHeight - 1) continue;
      const hit = deepPoint(px, py);
      if (hit && (contains(el, hit) || label(hit))) return { x: px, y: py };
    }
  }
  if (suggestionsOver(top)) return { suggestions: true };
  return coveredBy(top);
};

/** The list of suggestions of the field in focus, open over something else. Leaving the field closes it. */
function suggestionsOver(top) {
  const field = deepActive();
  if (!field || !textField(field)) return false;
  let list = null;
  for (let at = top; at; at = above(at)) if (roleOf(at) === "listbox" || roleOf(at) === "option") list = at;
  if (!list) return false;
  const named = ((field.getAttribute("aria-controls") || "") + " " + (field.getAttribute("aria-owns") || "")).split(/\s+/).map((id) => id && field.ownerDocument.getElementById(id)).filter(Boolean);
  return roleOf(field) === "combobox" || field.hasAttribute("aria-autocomplete") || !!(field.closest("[role=combobox]")) || named.some((node) => contains(node, list) || contains(list, node));
}

K.leaveField = (handle) => {
  const el = element(handle);
  const field = deepActive();
  if (field && field !== el && field.blur) field.blur();
  return "ok";
};

const HUMAN = /verify (that )?you are (a )?human|i'?m not a robot|are you a robot|security check/i;
const CONSENT = /cookie|consent|gdpr|privacy|personal data|terms (of|and|&)|\bi agree\b|accept all/i;
// Buttons that refuse. Nothing that says accept, agree, allow, OK or "got it" is ever named.
const REFUSE = /^(reject|decline|deny|refuse)( all)?( (optional |non-essential )?cookies)?$|^(use )?(only )?(strictly )?(necessary|essential|required)( cookies)?( only)?$|^continue without (accepting|agreeing)$/i;
const CLOSE = /^(close|dismiss)( .{0,30})?$|^(not now|no,? thanks|maybe later|skip|×|✕|x)$/i;

/** What covers a thing, in words, and the button that closes it when one may be named (D-68). */
function coveredBy(top) {
  let box = null, kind = "";
  for (let at = top; at && at !== document.body && at !== document.documentElement; at = above(at)) {
    const role = roleOf(at);
    const dialog = at.tagName === "DIALOG" || role === "dialog" || role === "alertdialog" || at.getAttribute("aria-modal") === "true";
    const position = getComputedStyle(at).position;
    if (dialog) { box = at; kind = "a dialog"; }
    else if (role === "listbox" || role === "menu") { box = at; kind = "an open menu"; }
    else if (position === "fixed" || position === "sticky") { box = at; if (kind !== "a dialog") kind = "a banner"; }
  }
  if (!box) {
    const handle = describeElement(top);
    const known = byHandle.get(handle);
    return "it is covered by " + handle + (known ? " " + quote(nameOf(known, handle[0])) : "");
  }
  const frame = top.tagName === "IFRAME" ? clean((top.getAttribute("title") || "") + " " + (top.getAttribute("src") || "")) : "";
  const words = clean(box.innerText || box.getAttribute("aria-label") || "");
  const all = clean((box.getAttribute("aria-label") || "") + " " + words + " " + frame).slice(0, 1500);
  const said = words !== "" ? " " + quote(clip(words, 50)) : "";
  if (HUMAN.test(all) || CAPTCHAS.test(frame)) return "it is covered by a human check" + said + "; Kadam browse does not solve or go around them: ask the user";
  const buttons = [...box.querySelectorAll("button, [role=button], a[href], input[type=button], input[type=submit]")].filter((el) => shown(el));
  const find = (pattern) => buttons.find((el) => pattern.test(nameOf(el, "b")));
  const call = (el) => { const handle = handleOf.get(el); return (handle !== undefined && byHandle.get(handle) === el ? handle + " " : "click ") + quote(nameOf(el, "b")); };
  if (CONSENT.test(all)) {
    const refuse = find(REFUSE);
    return "it is covered by a cookie or consent box" + said + (refuse ? "; " + call(refuse) + " closes it without accepting" : "; Kadam browse does not accept terms or consent: ask the user to choose");
  }
  const close = find(CLOSE);
  return "it is covered by " + kind + said + (close ? "; " + call(close) + " closes it" : frame !== "" ? " (a frame; outline lists what is in it)" : kind === "a banner" ? "" : "; press Escape may close it");
}

/** The middle of the smallest shown thing whose words are these, for drag cards with no handle; "none" or "several". */
K.textPoint = (words) => {
  const want = clean(words).toLowerCase();
  const hits = [];
  for (const el of document.body.querySelectorAll("*")) {
    if (!shown(el) || clean(el.innerText || "").toLowerCase() !== want) continue;
    if ([...el.children].some((child) => clean(child.innerText || "").toLowerCase() === want)) continue;
    hits.push(el);
  }
  if (hits.length === 0) return "none";
  const dragged = hits.map((el) => el.closest("[draggable=true]") || el);
  const unique = [...new Set(dragged)];
  if (unique.length > 1) return "several";
  const el = unique[0];
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = el.getBoundingClientRect();
  return { x: box.left + Math.min(box.width / 2, 200), y: box.top + box.height / 2 };
};

K.box = (handle) => {
  const el = handle === null ? null : element(handle);
  if (handle !== null && el === null) return null;
  if (el === null) return { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
  el.scrollIntoView({ block: "center", behavior: "instant" });
  const box = el.getBoundingClientRect();
  const offset = frameOffset(el);
  return { x: offset.x + box.left + scrollX, y: offset.y + box.top + scrollY, width: box.width, height: box.height };
};

/** Why the agent must not type here, or null. */
function sensitive(el) {
  const type = (el.getAttribute("type") || "").toLowerCase();
  const auto = (el.getAttribute("autocomplete") || "").toLowerCase();
  if (type === "password" || /password/.test(auto)) return "a password field";
  if (/one-time-code/.test(auto)) return "a sign-in code field";
  if (/cc-|card/.test(auto)) return "a payment field";
  const words = [el.getAttribute("name"), el.id, el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.labels ? [...el.labels].map(labelText).join(" ") : ""].join(" ");
  if (/card.?(number|no\b)|credit.?card|debit.?card|cc-?(num|csc|exp)|\bcvc\b|\bcvv\b|\bcsc\b|security.?code|expir(y|ation)|\biban\b|routing.?number|sort.?code|account.?number|\bssn\b|social.?security/i.test(words)) return "a payment or identity field";
  return null;
}

const TEXTLESS = new Set(["checkbox", "radio", "file", "range", "color", "hidden"]);
const textField = (el) => el.matches("textarea, [contenteditable=''], [contenteditable=true]") || (el.tagName === "INPUT" && !BUTTON_INPUTS.has((el.getAttribute("type") || "").toLowerCase()) && !TEXTLESS.has((el.getAttribute("type") || "").toLowerCase()));

/** type "words" with no field: the focused field, else the only text field on the page. */
function fieldToType() {
  const active = deepActive();
  if (active && textField(active)) return active;
  const fields = [...document.querySelectorAll("input, textarea, [contenteditable]")].filter((el) => textField(el) && !el.disabled && el.checkVisibility());
  if (fields.length === 1) return fields[0];
  if (fields.length === 0) return null;
  return "several fields; say which: " + fields.slice(0, 6).map((el) => (handleOf.get(el) || "field") + " " + quote(nameOf(el, "f"))).join(", ");
}

// upload: the file field a handle names (or the one on the page), kept for the session to set its files.
K.fileInput = (handle) => {
  const all = documents().flatMap((doc) => [...doc.querySelectorAll("input[type=file]")]);
  let el = handle === null ? null : element(handle);
  if (handle !== null && !el) return "gone";
  if (el && !(el.matches && el.matches("input[type=file]"))) {
    // A label, a button or a drop zone that holds (or names) the file field.
    el = el.querySelector("input[type=file]") || (el.control && el.control.matches("input[type=file]") ? el.control : null)
      || (el.closest("label") && el.closest("label").querySelector("input[type=file]")) || (el.closest("form, section, div") && el.closest("form, section, div").querySelector("input[type=file]"));
    if (!el) return "not a file field";
  }
  if (!el && all.length > 1) {
    // A drop zone's hidden field beside the form's own: the one in a form, or the one shown.
    const inForm = all.filter((input) => input.closest("form"));
    const seen = all.filter((input) => shown(input));
    if (inForm.length === 1) el = inForm[0];
    else if (seen.length === 1) el = seen[0];
  }
  if (!el) {
    if (all.length === 0) return "no file field here";
    if (all.length > 1) return "several file fields; say which: " + all.slice(0, 5).map((input) => quote(nameOf(input) || input.name || "file")).join(", ");
    el = all[0];
  }
  if (el.disabled) return "it is disabled";
  window.__kadamUpload = el;
  return "ok";
};

// check / uncheck: whether a checkbox, radio or switch is on.
K.checked = (handle) => {
  const el = element(handle);
  if (!el) return "gone";
  const box = el.matches("input[type=checkbox], input[type=radio]") ? el : el.querySelector("input[type=checkbox], input[type=radio]");
  if (box) return box.checked;
  const aria = el.getAttribute("aria-checked") || el.getAttribute("aria-pressed");
  if (aria === "true" || aria === "false") return aria === "true";
  return "not a checkbox";
};

/** D-61: a local development host, where --test-sites lets browse type test passwords and cards. Exact names only. */
const TEST_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$|\.(localhost|test)$/;
const onTestSite = () => /^https?:$/.test(location.protocol) && TEST_HOST.test(location.hostname);

K.focusField = (handle, allowSecret = false) => {
  const el = handle === null ? fieldToType() : element(handle);
  if (!el) return "gone";
  if (typeof el === "string") return el;
  const control = el.matches("input, textarea, select, [contenteditable]") ? el : el.querySelector("input, textarea, [contenteditable]");
  if (!control || (control.tagName === "INPUT" && BUTTON_INPUTS.has((control.getAttribute("type") || "").toLowerCase()))) return "not a field";
  const why = sensitive(control);
  // The field's own page must be a test site too (a frame from a real site inside a local page is refused).
  const secret = why !== null && allowSecret && onTestSite();
  if (why !== null && !secret) return "sensitive: " + why;
  if (control.disabled) return "it is disabled";
  // Typing into a select picks the option: the caller selects instead.
  if (control.tagName === "SELECT") return "select";
  control.scrollIntoView({ block: "center", behavior: "instant" });
  control.focus();
  const active = control.ownerDocument.activeElement;
  if (active !== control && !control.contains(active)) return "it did not take the focus";
  if (control.select && control.tagName !== "SELECT") control.select();
  else if (control.isContentEditable) { const range = control.ownerDocument.createRange(); range.selectNodeContents(control); const selection = control.ownerDocument.defaultView.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
  return secret ? "ok-secret" : "ok";
};

/** A field's hint (placeholder or described-by text) when it says which key to press, like "Add a label, then press Enter"; else "". */
K.keyHint = (handle) => {
  const el = element(handle);
  if (!el) return "";
  const described = (el.getAttribute("aria-describedby") || "").split(/\s+/).map((id) => id && el.ownerDocument.getElementById(id)).filter(Boolean).map((node) => node.textContent).join(" ");
  const hint = clean([el.getAttribute("placeholder") || "", described].join(" "));
  return /\b(press|hit)\b.*\b(enter|return|tab|comma|space)\b/i.test(hint) ? clip(hint, 80) : "";
};

K.choose = (handle, wanted) => {
  const el = element(handle);
  if (!el) return "gone";
  const want = clean(wanted).toLowerCase();
  if (el.tagName !== "SELECT") return "custom";
  const options = [...el.options];
  const option = options.find((o) => clean(o.textContent).toLowerCase() === want) || options.find((o) => o.value.toLowerCase() === want) || options.find((o) => clean(o.textContent).toLowerCase().includes(want));
  if (!option) return "no option " + quote(wanted) + "; options: " + options.slice(0, 12).map((o) => quote(clean(o.textContent))).join(" ");
  el.focus();
  el.value = option.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return "ok";
};

/** Handles whose names match these words, shown ones first. */
K.match = (state, words, exact) => {
  const { things } = scan(state);
  const want = clean(words).toLowerCase();
  const equal = things.filter((thing) => thing.name.toLowerCase() === want);
  if (exact || equal.length > 0) return equal.map((thing) => thing.h);
  return things.filter((thing) => thing.name.toLowerCase().includes(want)).map((thing) => thing.h);
};

/** True when these handles are links that all go to the same address (a picture and a title, say). */
K.sameLink = (handles) => {
  const hrefs = new Set(handles.map((handle) => { const el = element(handle); return el && el.tagName === "A" && el.href ? el.href.split("#")[0] : null; }));
  return hrefs.size === 1 && !hrefs.has(null);
};

/**
 * The title link among several things with one name (D-68): the matches that are a heading (a link in or around
 * one that says just the name) all go to one address, and the rest are links or suggestions. Else null.
 */
K.titleLink = (handles) => {
  if (!handles.every((handle) => /^[lo]/.test(handle) && element(handle))) return null;
  const titles = handles.filter((handle) => {
    if (handle[0] !== "l") return false;
    const el = element(handle);
    const heading = el.closest("h1, h2, h3, h4, h5, h6, [role=heading]") || el.querySelector("h1, h2, h3, h4, h5, h6, [role=heading]");
    return !!heading && clean(heading.textContent).toLowerCase() === nameOf(el, "l").toLowerCase();
  });
  return titles.length > 0 && K.sameLink(titles) ? titles[0] : null;
};

/** A link's address, short: without the site when it is this one. */
function address(el) {
  if (el.tagName !== "A" || !el.href) return "";
  try { const url = new URL(el.href); return clip(url.origin === location.origin ? url.pathname + url.search + url.hash : url.host + url.pathname + url.search, 40); } catch (error) { return ""; }
}

/** Where each thing is: "under" the heading before it, or "in" its region. */
function whereAll(state, things, events) {
  const under = new Map();
  let last = null;
  for (const event of events) {
    if (event.type === "heading") last = event;
    else if (event.type === "item") under.set(event, last);
  }
  return (thing) => {
    // In a row of a list or table, the row's own words say best which one it is.
    const row = thing.el.closest("li, tr, article, [role=row], [role=listitem]");
    if (row) {
      const words = clean(row.innerText || row.textContent).replace(thing.name, "").replace(/\s+/g, " ").trim();
      if (words !== "") return "in " + quote(clip(words, 30));
    }
    const region = thing.region && !thing.region.dialog ? thing.region.label : thing.region ? "dialog" : "";
    const near = under.get(thing) || thing.heading;
    const heading = near && (!thing.region || !near.region || within(thing.region, near.region) || near.region === thing.region) ? clip(near.text, 30) : "";
    return heading ? "under " + quote(heading) : region ? "in " + region : "";
  };
}

/** click the checkbox for "buy milk": things of one kind whose row says the words. */
K.byRow = (state, kind, words) => {
  const want = clean(words).toLowerCase();
  return scan(state).things.filter((thing) => thing.kind === kind && rowWords(thing.el, thing.name, "li, tr, article, [role=row], [role=listitem]").toLowerCase().includes(want)).map((thing) => thing.h + " " + quote(thing.name));
};

K.places = (state, words) => {
  const { things, events } = scan(state);
  const where = whereAll(state, things, events);
  const want = clean(words).toLowerCase();
  let hits = things.filter((thing) => thing.name.toLowerCase() === want);
  if (hits.length === 0) hits = things.filter((thing) => thing.name.toLowerCase().includes(want));
  const places = hits.map(where);
  // Links the words around them cannot tell apart are told apart by where they go (D-68).
  return hits.map((thing, at) => {
    const alike = places.filter((place) => place === places[at]).length > 1;
    const to = alike ? address(thing.el) : "";
    return thing.h + (places[at] ? " " + places[at] : "") + (to ? " → " + to : "");
  });
};

/**
 * Handles whose names match, and the sentences on the page that say the words
 * (every word, in any order), each with the heading it is under.
 */
K.find = (state, words) => {
  const { things, events } = scan(state);
  const where = whereAll(state, things, events);
  const want = clean(words).toLowerCase();
  const parts = want.split(/\s+/).filter(Boolean);
  // Whole words: "open" finds "Open 637", not "opened".
  const escape = (text) => text.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  const edge = (char) => /[\p{L}\p{N}]/u.test(char);
  // A word of three letters or more matches its plural or singular: "items left" finds "1 item left", "stories" finds "story".
  const plural = (text) => text.split(" ").map((piece) => !/^\p{L}{3,}$/u.test(piece) ? escape(piece) : /ies$/i.test(piece) ? piece.slice(0, -3) + "(y|ies)" : /[^aeiou]y$/i.test(piece) ? piece.slice(0, -1) + "(y|ies)" : (/s$/i.test(piece) ? piece.slice(0, -1) : piece) + "s?").join(" ");
  const word = (text) => new RegExp((edge(text[0] || "") ? "(^|[^\\p{L}\\p{N}])" : "") + plural(text) + (edge(text.slice(-1)) ? "($|[^\\p{L}\\p{N}])" : ""), "iu");
  const whole = [word(want), ...parts.map(word)];
  const says = (text) => whole[0].test(text) || whole.slice(1).every((pattern) => pattern.test(text));
  let hits = things.filter((thing) => says(thing.name) || (thing.kind === "f" && says(thing.el.getAttribute("placeholder") || "")));
  // No thing says all the words ("open issues"): the few that say most of them ("Open 639"), best first.
  if (hits.length === 0 && whole.length > 2) {
    const count = (thing) => whole.slice(1).filter((pattern) => pattern.test(thing.name)).length;
    hits = things.filter((thing) => count(thing) > 0).sort((a, b) => count(b) - count(a)).slice(0, 5);
  }
  const docs = documents();
  const headings = docs.flatMap((doc) => [...doc.querySelectorAll("h1, h2, h3, h4, h5, h6, [role=heading]")]).filter((node) => node.checkVisibility());
  const texts = [];
  const names = new Set(hits.map((thing) => thing.name.toLowerCase()));
  const seen = new Set();
  const said = new Set();
  for (const doc of docs) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null && texts.length < 4; node = walker.nextNode()) {
    const value = node.nodeValue.toLowerCase();
    if (!parts.some((part) => value.includes(part))) continue;
    const parent = node.parentElement;
    if (!parent || SKIP.has(parent.tagName)) continue;
    const block = parent.closest("p, li, td, th, dd, dt, blockquote, pre, figcaption, caption, summary, h1, h2, h3, h4, h5, h6, [role=heading]") || parent;
    if (seen.has(block) || !block.checkVisibility()) continue;
    seen.add(block);
    // Lines as shown, then sentences: the ones that say it, not the whole block.
    const sentences = (block.innerText || block.textContent).split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9"'(])/).map(clean).filter(Boolean);
    const picked = sentences.filter(says);
    if (picked.length === 0) continue;
    // A label in a table or a term list comes with its value: "Price (excl. tax) | £53.74".
    const cell = block.closest("td, th");
    const term = block.closest("dt");
    const pair = cell && cell.parentElement && cell.parentElement.tagName === "TR" ? [...cell.parentElement.cells].map((one) => clean(one.textContent)).filter(Boolean).join(" | ")
      : term && term.nextElementSibling && term.nextElementSibling.tagName === "DD" ? clean(term.textContent) + " | " + clean(term.nextElementSibling.textContent) : "";
    const chosen = pair || picked[0];
    // A cut line says how much of its block is missing; read with a few of its words gives it all.
    const full = pair || clean(block.innerText || block.textContent);
    const line = chosen.length <= 200 ? chosen : chosen.slice(0, 199).trimEnd() + "…+" + (full.length - chosen.slice(0, 199).trimEnd().length);
    // A word or two that only repeats a matching thing's name says nothing new.
    if (said.has(line) || names.has(line.toLowerCase().slice(0, 40)) || (hits.length > 0 && line.length < 16)) continue;
    said.add(line);
    const under = headings.filter((heading) => !heading.contains(block) && heading !== block && heading.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
    const sameDoc = under && under.ownerDocument === block.ownerDocument;
    texts.push("text " + quote(line) + (sameDoc ? " under " + quote(clip(clean(under.textContent).replace(/\s*[¶§#]$/, ""), 40)) : ""));
  }
  }
  const limit = texts.length > 0 ? 5 : 15;
  // Things with the same name go on one line, each with where it is.
  const lines = [];
  const groups = new Map();
  for (const thing of hits.slice(0, limit * 2)) {
    const key = thing.name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(thing);
  }
  for (const group of [...groups.values()].slice(0, limit)) {
    if (group.length === 1) { const at = where(group[0]); lines.push(token(group[0]) + (at ? " " + at : "")); continue; }
    lines.push(quote(group[0].name) + ": " + group.map((thing) => { const at = where(thing); return thing.h + (at ? " " + at : ""); }).join(", "));
  }
  if (hits.length > limit * 2) lines.push("+" + (hits.length - limit * 2) + " more things say it; use more words");
  lines.push(...texts);
  return lines.length > 0 ? lines : ["nothing here says " + quote(words)];
};

const BLOCKS = /^(P|DIV|LI|UL|OL|H[1-6]|TR|TABLE|SECTION|ARTICLE|HEADER|FOOTER|NAV|MAIN|ASIDE|FORM|FIELDSET|DL|DT|DD|FIGURE|FIGCAPTION|BLOCKQUOTE|PRE|BR|HR|DETAILS|SUMMARY|DIALOG)$/;

/** The page's text as plain lines: the main part, the whole page, one handle, or the section under a heading. */
/** A side box, not a layout column: text that is not floated runs beside it, and it holds no page title. */
const sideBox = (el) => !el.querySelector("h1") && !!el.parentElement && [...el.parentElement.children].some((other) => other !== el && getComputedStyle(other).float === "none" && (other.textContent || "").length > 200);

/** The blocks of text that say these words, as find shows them (D-66). */
const TEXT_BLOCKS = "p, li, td, th, dd, dt, blockquote, pre, figcaption, caption, summary";
function blocksSaying(words) {
  // Quote marks of any kind match each other; a cut mark copied from find is dropped.
  const plain = (text) => clean(text).replace(/[\u0022\u0027\u2018\u2019\u201c\u201d]/g, "\u0027").toLowerCase();
  const want = plain(words.replace(/…(\+\d+)?$/, ""));
  const out = [];
  if (want.length < 3) return out;
  const seen = new Set();
  for (const doc of documents()) {
    if (!doc.body) continue;
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null && out.length < 20; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || SKIP.has(parent.tagName)) continue;
      const block = parent.closest(TEXT_BLOCKS) || parent;
      if (seen.has(block)) continue;
      seen.add(block);
      if (block === doc.body || !block.checkVisibility()) continue;
      if (plain(block.innerText || block.textContent || "").includes(want)) out.push(block);
    }
  }
  return out;
}

K.read = (target, withHandles, from, max) => {
  let root = null;
  let start = null;
  let label = "";
  if (target === null || target === "main") {
    root = document.querySelector("main, [role=main]") || document.querySelector("article") || document.body;
    label = root === document.body ? "the page" : "the main part";
  } else if (target === "page") { root = document.body; label = "the page"; }
  else if (target.startsWith("@")) {
    // The part of the page around things that just appeared: their nearest shared region.
    const els = target.slice(1).split(",").map(element).filter(Boolean);
    if (els.length === 0) return { error: "nothing here changed" };
    let common = els[0];
    while (common && !els.every((el) => common.contains(el))) common = common.parentElement;
    const region = common && common.closest("dialog, [role=dialog], [role=alertdialog], form, section, aside, article, [role=region], main, [role=main], nav, header, footer, li, tr");
    if (!region || region === document.body) return { error: "nothing here changed in one part" };
    root = region;
    label = "the part that changed";
  }
  else if (/^[a-z]\d+$/.test(target)) {
    root = element(target);
    if (root === null) return { error: "nothing here is called " + target };
    // A text field on its own: its whole value, line breaks kept, in parts like any long text.
    if (/^(INPUT|TEXTAREA)$/.test(root.tagName) && kindOf(root) === "f") {
      const value = sensitive(root) !== null ? valueOf(root, "f") : String(root.value);
      return { label: target + " " + quote(nameOf(root, "f")), text: value.slice(from, from + max), total: value.length };
    }
    if (root.matches("a, button, summary") && root.parentElement) root = root.closest("li, tr, article, section, p, div") || root;
    label = target;
  } else {
    const want = clean(target).toLowerCase();
    const headings = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6, [role=heading]")].filter((node) => node.checkVisibility());
    start = headings.find((node) => clean(node.textContent).toLowerCase() === want) || headings.find((node) => clean(node.textContent).toLowerCase().includes(want)) || null;
    const said = start === null ? blocksSaying(target) : [];
    if (said.length > 0) {
      const text = (said[0].innerText || said[0].textContent || "").replace(/[ \t]+/g, " ").replace(/ ?\n[ \n]*/g, "\n").trim();
      return { label: "the text that says " + quote(clip(clean(target), 40)) + (said.length > 1 ? " (the first of " + said.length + " places)" : ""), text: text.slice(from, from + max), total: text.length };
    }
    if (start === null) return { error: "no heading says " + quote(target) + "; headings: " + headings.slice(0, 12).map((node) => quote(clip(clean(node.textContent), 30))).join(" ") };
    root = document.body;
    label = "the section " + quote(clip(clean(start.textContent), 40));
  }
  const level = start === null ? 0 : Number(start.tagName[1] || start.getAttribute("aria-level") || 2);
  let active = start === null;
  let done = false;
  let out = "";
  // Boxes floated beside the text (a Wikipedia infobox, a side note) are read after it, so the text comes first.
  const later = [];
  let deferring = true;
  const mainRead = (target === null || target === "main") && root !== document.body;
  const wide = root.getBoundingClientRect().width;
  const newline = () => { if (out !== "" && !out.endsWith("\n")) out += "\n"; };
  const visit = (node) => {
    if (done) return;
    if (node.nodeType === 3) {
      if (!active) return;
      const text = node.nodeValue.replace(/\s+/g, " ");
      if (text.trim() === "") { if (out !== "" && !/[\s|]$/.test(out)) out += " "; return; }
      out += out === "" || out.endsWith("\n") ? text.trimStart() : text;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node;
    if (SKIP.has(el.tagName) || (!el.checkVisibility() && getComputedStyle(el).display !== "contents")) return;
    if (start !== null) {
      if (el === start) active = true;
      else if (active && /^H[1-6]$/.test(el.tagName) && Number(el.tagName[1]) <= level) { done = true; return; }
    }
    if (!active) { for (const child of el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes) visit(child); return; }
    // Menus inside the main part are left to read nav "Name"; the main read is for the text.
    if (mainRead && el !== root && (el.tagName === "NAV" || el.getAttribute("role") === "navigation")) return;
    if (deferring && start === null && el !== root && getComputedStyle(el).float !== "none" && el.getBoundingClientRect().width < wide * 0.6 && (el.textContent || "").length > 200 && sideBox(el)) { later.push(el); return; }
    const tag = el.tagName;
    if (tag === "IMG") { const alt = clean(el.getAttribute("alt")); if (alt) out += "[image: " + clip(alt, 60) + "]"; return; }
    const handle = handleOf.get(el);
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag)) {
      const kind = kindOf(el);
      const value = kind === null ? "" : valueOf(el, kind, 500);
      if (kind !== null) out += "[" + (handle || "field") + " " + quote(nameOf(el, kind)) + (value ? "=" + quote(value) : "") + "]";
      return;
    }
    const block = BLOCKS.test(tag);
    if (block) newline();
    if (/^H[1-6]$/.test(tag)) out += "#".repeat(Number(tag[1])) + " ";
    if (tag === "LI") out += "- ";
    if ((tag === "TD" || tag === "TH") && out !== "" && !out.endsWith("\n")) out += " | ";
    if (withHandles && handle !== undefined) out += "[" + handle + "] ";
    for (const child of el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes) visit(child);
    if (block) newline();
  };
  visit(root);
  deferring = false;
  const beside = later.splice(0);
  for (const el of beside) { newline(); out += "(beside the text:)\n"; visit(el); }
  const text = out.replace(/(?:[ \t]*\|)+[ \t]*(?=\n|$)/g, "").replace(/^[ \t]*(?:\|[ \t]*)+/gm, "").replace(/[ \t]*\|(?:[ \t]*\|)+/g, " |").replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").replace(/^(\d+\.)\n/gm, "$1 ").trim();
  return { label, text: text.slice(from, from + max), total: text.length };
};

K.scroll = (where) => {
  let scroller = document.scrollingElement || document.documentElement;
  if (scroller.scrollHeight <= innerHeight + 10) {
    const middle = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    for (let at = middle; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (/(auto|scroll)/.test(style.overflowY) && at.scrollHeight > at.clientHeight + 10) { scroller = at; break; }
    }
  }
  const page = scroller === document.scrollingElement || scroller === document.documentElement;
  const view = page ? innerHeight : scroller.clientHeight;
  if (where === "down") scroller.scrollBy({ top: view * 0.85, behavior: "instant" });
  else if (where === "up") scroller.scrollBy({ top: -view * 0.85, behavior: "instant" });
  else if (where === "top") scroller.scrollTo({ top: 0, behavior: "instant" });
  else if (where === "bottom") scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
  else { const el = element(where); if (!el) return null; el.scrollIntoView({ block: "center", behavior: "instant" }); }
  return { y: Math.round(scroller.scrollTop), height: scroller.scrollHeight, view: Math.round(view) };
};

K.says = (words) => documents().map((doc) => doc.body ? doc.body.innerText : "").join("\n").toLowerCase().includes(clean(words).toLowerCase());
})()`;
