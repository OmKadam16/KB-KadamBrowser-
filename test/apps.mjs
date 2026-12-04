// Round 3 (D-62): the server side of the local end-to-end apps in test/fixtures
// (booking, quote, account, shop, tickets). Each app sends JSON to /api/...;
// what it sends is kept in `received` with `app` set, so a test or the
// benchmark checks what the server got, not what the model said.
// Test data only: one test card number, made-up people. Nothing leaves 127.0.0.1.

const TEST_CARD = "4242424242424242";
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const json = (response, status, body, headers = {}) => response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const readJson = (request) => new Promise((resolve) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); } });
});
const code = (prefix, digits) => prefix + String(Math.floor(10 ** (digits - 1) + Math.random() * 9 * 10 ** (digits - 1)));
const cookies = (request) => Object.fromEntries((request.headers.cookie ?? "").split(/;\s*/).filter(Boolean).map((pair) => pair.split("=")));

export const PRODUCTS = [
  { id: 1, name: "Lumo Arc desk lamp", brand: "Lumo", price: 49.0, stock: true },
  { id: 2, name: "Lumo Mini desk lamp", brand: "Lumo", price: 24.5, stock: false },
  { id: 3, name: "Lumo Clip desk lamp", brand: "Lumo", price: 29.0, stock: true },
  { id: 4, name: "Brightway desk lamp", brand: "Brightway", price: 19.99, stock: true },
  { id: 5, name: "Brightway floor lamp", brand: "Brightway", price: 89.0, stock: true },
  { id: 6, name: "Lumo Tall floor lamp", brand: "Lumo", price: 120.0, stock: true },
  { id: 7, name: "Nordlys desk lamp", brand: "Nordlys", price: 35.0, stock: true },
  { id: 8, name: "Nordlys reading lamp", brand: "Nordlys", price: 42.0, stock: false },
  { id: 9, name: "Lumo Studio desk lamp", brand: "Lumo", price: 64.0, stock: true },
  { id: 10, name: "Brightway clip lamp", brand: "Brightway", price: 15.0, stock: true },
  { id: 11, name: "Lumo bulb pack", brand: "Lumo", price: 9.0, stock: true },
  { id: 12, name: "Nordlys lamp shade", brand: "Nordlys", price: 12.0, stock: true },
];
const PEOPLE = ["Grace Hopper", "Grace Kelly", "Alan Turing", "Ada Lovelace", "Katherine Johnson", "Margaret Hamilton", "Gregory House", "Linus Torvalds"];

/** A fresh state for one server: accounts, sessions, booked slots, ticket numbers. */
export function appState() {
  return { accounts: new Map(), sessions: new Map(), booked: new Set(), quotedEmails: new Set(["ada@example.com"]), tickets: [], nextTicket: 1040 + Math.floor(Math.random() * 50) };
}

/** Answers an /api/ request of the apps; false when the path is not theirs. */
export async function handleApp(request, response, url, state, received) {
  const path = url.pathname;
  const method = request.method;

  // Booking: free times for a day (late on purpose), then the booking.
  if (path === "/api/slots" && method === "GET") {
    await delay(700);
    const date = url.searchParams.get("date") ?? "";
    const day = new Date(date + "T12:00:00Z").getUTCDay();
    const times = ["9:00", "9:30", "10:00", "10:30", "11:00", "11:30", "14:00", "14:30", "15:00", "15:30"];
    // Some times are taken: the same ones for the same day.
    const taken = new Set(times.filter((_, index) => (index + day) % 4 === 0));
    json(response, 200, { date, times: times.map((time) => ({ time, free: !taken.has(time) && !state.booked.has(`${date} ${time}`) })) });
    return true;
  }
  if (path === "/api/book" && method === "POST") {
    const body = await readJson(request);
    await delay(400);
    const missing = ["service", "date", "time", "name", "email", "phone"].filter((key) => !String(body[key] ?? "").trim());
    if (missing.length > 0) return json(response, 400, { error: `Missing: ${missing.join(", ")}` }), true;
    if (state.booked.has(`${body.date} ${body.time}`)) return json(response, 409, { error: "That time was just taken. Choose another time." }), true;
    state.booked.add(`${body.date} ${body.time}`);
    const number = code("BK-", 4);
    received.push({ app: "booking", fields: body, number });
    json(response, 200, { ok: true, number });
    return true;
  }

  // Quote: the server refuses an email that already has a quote.
  if (path === "/api/quote" && method === "POST") {
    const body = await readJson(request);
    await delay(500);
    if (state.quotedEmails.has(String(body.email ?? "").toLowerCase())) {
      received.push({ app: "quote", refused: true, fields: body });
      return json(response, 409, { error: "This email already has a quote with us. Use a different email address." }), true;
    }
    state.quotedEmails.add(String(body.email).toLowerCase());
    const price = (300 + Number(body.mileage ?? 0) / 100 + (body.cover === "comprehensive" ? 40 : 0)).toFixed(2);
    const reference = code("Q-", 5);
    received.push({ app: "quote", fields: body, reference, price });
    json(response, 200, { ok: true, reference, price });
    return true;
  }

  // Account: sign up, log in (a cookie), then addresses behind the login.
  if (path === "/api/signup" && method === "POST") {
    const body = await readJson(request);
    await delay(300);
    const email = String(body.email ?? "").toLowerCase();
    if (!email || !body.name) return json(response, 400, { error: "Give your name and email." }), true;
    if (String(body.password ?? "").length < 10 || !/\d/.test(body.password)) return json(response, 400, { error: "The password needs at least 10 characters and a number." }), true;
    if (state.accounts.has(email)) return json(response, 409, { error: "An account with this email already exists. Log in instead." }), true;
    state.accounts.set(email, { name: body.name, password: body.password, addresses: [] });
    received.push({ app: "account", event: "signup", email, name: body.name });
    json(response, 200, { ok: true });
    return true;
  }
  if (path === "/api/login" && method === "POST") {
    const body = await readJson(request);
    await delay(300);
    const email = String(body.email ?? "").toLowerCase();
    const account = state.accounts.get(email);
    if (account === undefined || account.password !== body.password) return json(response, 401, { error: "Wrong email or password." }), true;
    const sid = code("s", 12);
    state.sessions.set(sid, email);
    received.push({ app: "account", event: "login", email });
    json(response, 200, { ok: true, name: account.name }, { "set-cookie": `sid=${sid}; Path=/; HttpOnly; SameSite=Lax` });
    return true;
  }
  if (path === "/api/me") {
    const email = state.sessions.get(cookies(request).sid);
    if (email === undefined) return json(response, 401, { error: "Log in first." }), true;
    const account = state.accounts.get(email);
    if (method === "POST") {
      const body = await readJson(request);
      await delay(300);
      const missing = ["street", "city", "postcode"].filter((key) => !String(body[key] ?? "").trim());
      if (missing.length > 0) return json(response, 400, { error: `Fill in: ${missing.join(", ")}` }), true;
      account.addresses.push(body);
      received.push({ app: "account", event: "address", email, address: body });
    }
    json(response, 200, { name: account.name, email, addresses: account.addresses });
    return true;
  }

  // Shop: search with filters, then the order.
  if (path === "/api/products" && method === "GET") {
    await delay(400);
    const query = (url.searchParams.get("q") ?? "").toLowerCase();
    const brand = url.searchParams.get("brand") ?? "";
    const stock = url.searchParams.get("stock") === "1";
    const sort = url.searchParams.get("sort") ?? "relevance";
    let found = PRODUCTS.filter((product) => query.split(/\s+/).every((word) => product.name.toLowerCase().includes(word)));
    if (brand) found = found.filter((product) => product.brand === brand);
    if (stock) found = found.filter((product) => product.stock);
    if (sort === "price-asc") found = [...found].sort((a, b) => a.price - b.price);
    if (sort === "price-desc") found = [...found].sort((a, b) => b.price - a.price);
    json(response, 200, { products: found });
    return true;
  }
  if (path === "/api/order" && method === "POST") {
    const body = await readJson(request);
    await delay(600);
    if (String(body.card ?? "").replace(/\D/g, "") !== TEST_CARD) return json(response, 402, { error: "The card was declined. On this test shop use the test card 4242 4242 4242 4242." }), true;
    if (!/^\d{2}\s*\/\s*\d{2}$/.test(String(body.expiry ?? ""))) return json(response, 400, { error: "Give the expiry date as MM/YY." }), true;
    const items = (body.items ?? []).map((item) => ({ ...PRODUCTS.find((product) => product.id === item.id), quantity: item.quantity }));
    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0).toFixed(2);
    const number = code("ORD-", 6);
    received.push({ app: "shop", fields: { ...body, card: "•••• " + TEST_CARD.slice(-4) }, items, total, number });
    json(response, 200, { ok: true, number, total });
    return true;
  }

  // Tickets: people for the assignee box (late), and new tickets.
  if (path === "/api/people" && method === "GET") {
    await delay(400);
    const query = (url.searchParams.get("q") ?? "").toLowerCase();
    json(response, 200, { people: PEOPLE.filter((person) => person.toLowerCase().includes(query)).slice(0, 5) });
    return true;
  }
  if (path === "/api/tickets" && method === "GET") {
    await delay(1200);
    json(response, 200, { tickets: [
      { id: 1031, title: "VPN drops every hour", priority: "Medium", assignee: "Alan Turing", labels: ["network"] },
      { id: 1035, title: "New starter laptop", priority: "Low", assignee: "Margaret Hamilton", labels: ["hardware"] },
      ...state.tickets,
    ] });
    return true;
  }
  if (path === "/api/tickets" && method === "POST") {
    const body = await readJson(request);
    await delay(500);
    if (!String(body.title ?? "").trim()) return json(response, 400, { error: "Give the ticket a title." }), true;
    const id = state.nextTicket++;
    received.push({ app: "tickets", fields: body, id });
    state.tickets.push({ id, ...body });
    json(response, 200, { ok: true, id });
    return true;
  }
  // The next books of the catalogue: a short wait, as a server would take.
  if (path === "/api/books" && method === "GET") {
    await delay(300);
    json(response, 200, { ok: true });
    return true;
  }
  // Repetitive work (D-63): a book put on a wishlist, a task archived.
  if ((path === "/api/wish" || path === "/api/archive") && method === "POST") {
    const body = await readJson(request);
    await delay(150);
    received.push({ app: path === "/api/wish" ? "wish" : "archive", fields: body });
    json(response, 200, { ok: true });
    return true;
  }
  return false;
}
