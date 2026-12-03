// Deciding when a page has finished reacting to a navigation or an action.
//
// Chromium's "network idle" never arrives on apps that poll or hold a request
// open (mail, chat, dashboards, YouTube Studio), so every click there cost the
// full timeout. settle() also finishes when nothing the action could have
// caused is still loading and the DOM has stopped changing.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CALM = 400;          // quiet time that counts as settled; the classic network idle window
const CAUSED = 300;        // a request this soon after an action is treated as caused by it
const ACTION_WINDOW = 1000; // requests this soon after an action are not evidence of polling
const LONG_POLL = 2000;    // an unanswered API request this old is a long poll, not page work
const STREAM = 1000;       // headers arrived this long ago and the body is still open: a stream
const FORGET = 10_000;     // a request whose end was never reported
const PERIODIC = 3;        // unprompted requests to one endpoint before it counts as polling
const LONG_LIVED = new Set(['eventsource', 'websocket', 'ping', 'media', 'texttrack']);
const API = new Set(['xhr', 'fetch', 'other', 'preflight']);

/** The requests one page has in flight, and which endpoints it polls on its own. */
export class Activity {
  constructor() {
    this.inflight = new Map(); // request -> { at, type, key, responded }
    this.endpoints = new Map(); // key -> { count, last }
    this.lastAction = 0;
    this.dialogAt = 0;
  }

  /** The agent is about to do something to the page. */
  action(now = Date.now()) { this.lastAction = now; }

  started(id, { type, key }, now = Date.now()) {
    this.inflight.set(id, { at: now, type, key, responded: 0 });
    // Unprompted, repeated and spread out in time: the page polls this endpoint.
    if (API.has(type) && key && now - this.lastAction > ACTION_WINDOW) {
      const seen = this.endpoints.get(key) || { count: 0, last: 0 };
      if (now - seen.last >= 200) { seen.count++; seen.last = now; }
      this.endpoints.set(key, seen);
      if (this.endpoints.size > 400) this.endpoints.delete(this.endpoints.keys().next().value);
    }
    if (this.inflight.size > 400) {
      for (const [request, entry] of this.inflight) if (now - entry.at > 60_000) this.inflight.delete(request);
    }
  }

  responded(id, now = Date.now()) {
    const entry = this.inflight.get(id);
    if (entry && !entry.responded) entry.responded = now;
  }

  finished(id) { this.inflight.delete(id); }

  polls(key) { return (this.endpoints.get(key)?.count || 0) >= PERIODIC; }

  /**
   * Is the page still loading something that matters? With `since` (the moment
   * an action began) requests already in flight are background by definition.
   */
  busy(since, now = Date.now()) {
    for (const entry of this.inflight.values()) {
      if (LONG_LIVED.has(entry.type)) continue;
      if (since && entry.at < since) continue;
      const age = now - entry.at;
      if (age > FORGET) continue;
      if (entry.responded && now - entry.responded > STREAM) continue;
      if (API.has(entry.type)) {
        if (age > LONG_POLL) continue;
        const caused = since && entry.at - since <= CAUSED;
        if (!caused && this.polls(entry.key)) continue;
      }
      return true;
    }
    return false;
  }
}

const watched = new WeakMap();

function endpoint(request) {
  try {
    const url = new URL(request.url());
    return /^https?:$/.test(url.protocol) ? `${request.method()} ${url.origin}${url.pathname}` : '';
  } catch { return ''; }
}

/** Starts tracking a page's requests and dialogs. Safe to call repeatedly. */
export function watch(page) {
  if (typeof page?.on !== 'function') return null;
  let activity = watched.get(page);
  if (activity) return activity;
  activity = new Activity();
  watched.set(page, activity);
  page.on('request', (request) => activity.started(request, { type: request.resourceType(), key: endpoint(request) }));
  page.on('response', (response) => activity.responded(response.request()));
  page.on('requestfinished', (request) => activity.finished(request));
  page.on('requestfailed', (request) => activity.finished(request));
  page.on('dialog', () => { activity.dialogAt = Date.now(); });
  return activity;
}

/** Call just before clicking, typing or pressing a key on the page. */
export function markAction(page) {
  watch(page)?.action();
  return Date.now();
}

// Runs in the page's isolated world. Milliseconds since the DOM last changed.
function domIdleInPage() {
  let state = window.__marlinDom;
  if (!state) {
    state = window.__marlinDom = { last: performance.now() };
    new MutationObserver(() => { state.last = performance.now(); })
      .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  return performance.now() - state.last;
}

function timer(ms) {
  let id;
  const promise = new Promise((resolve) => { id = setTimeout(resolve, ms, null); });
  return { promise, clear: () => clearTimeout(id) };
}

/** null: no answer in time (a dialog blocks the page). -1: no document to ask right now. */
async function domIdle(page, budget) {
  const cap = timer(Math.max(0, budget));
  try {
    return await Promise.race([
      page.mainFrame().isolatedRealm().evaluate(domIdleInPage).catch(() => -1),
      cap.promise,
    ]);
  } finally { cap.clear(); }
}

async function calm(page, activity, ms, since, stopped) {
  const start = Date.now();
  const deadline = start + ms;
  let calmSince = start;
  // An open JavaScript dialog freezes the page: nothing more will happen, and it cannot be asked.
  const frozen = () => activity.dialogAt >= (since ?? start);
  if (frozen()) return;
  // Start watching the DOM now, so quiet time is counted from here.
  if (await domIdle(page, ms) === null) return;
  for (;;) {
    const now = Date.now();
    if (stopped() || now >= deadline || page.isClosed?.() || frozen()) return;
    if (activity.busy(since, now)) calmSince = now;
    else if (now - calmSince >= CALM) {
      const idle = await domIdle(page, deadline - now);
      if (idle === null) return;
      if (idle >= CALM) return;
      // The DOM changed (or the document is being replaced): count from that moment.
      calmSince = Date.now() - Math.max(idle, 0);
    }
    await sleep(40);
  }
}

/**
 * Waits briefly for the page to calm down, without hard failing. Pass `since`
 * (from markAction) after an action so requests that were already running do
 * not hold it up.
 */
export async function settle(page, ms = 4000, { since } = {}) {
  let done = false;
  const cap = timer(ms);
  const waits = [page.waitForNetworkIdle({ idleTime: CALM, timeout: ms }).catch(() => {}), cap.promise];
  const activity = watch(page);
  if (activity && typeof page.mainFrame === 'function') waits.push(calm(page, activity, ms, since, () => done).catch(() => {}));
  try { await Promise.race(waits); }
  finally { done = true; cap.clear(); }
}
