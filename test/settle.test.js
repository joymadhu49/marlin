import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Activity, settle, watch, markAction } from '../src/settle.js';

const xhr = (key = 'GET https://app.test/api/save') => ({ type: 'xhr', key });

test('a request started by an action keeps the page busy until it finishes', () => {
  const a = new Activity();
  a.action(1000);
  a.started('save', xhr(), 1050);
  assert.equal(a.busy(1000, 1100), true);
  a.finished('save');
  assert.equal(a.busy(1000, 1200), false);
});

test('requests already in flight before the action are background', () => {
  const a = new Activity();
  a.started('longpoll', xhr('GET https://app.test/events'), 500);
  assert.equal(a.busy(1000, 1100), false);
  // Without an action (a navigation) the same request still counts for a while.
  assert.equal(a.busy(undefined, 1100), true);
});

test('an unanswered API request is treated as a long poll after two seconds', () => {
  const a = new Activity();
  a.started('hang', xhr(), 0);
  assert.equal(a.busy(undefined, 1900), true);
  assert.equal(a.busy(undefined, 2100), false);
});

test('a slow document, script or image is never mistaken for a long poll', () => {
  for (const type of ['document', 'script', 'stylesheet', 'image', 'font']) {
    const a = new Activity();
    a.started('r', { type, key: '' }, 0);
    assert.equal(a.busy(undefined, 5000), true, type);
    assert.equal(a.busy(undefined, 10_500), false, `${type} is forgotten when its end was never reported`);
  }
});

test('a response whose body stays open is a stream, not page work', () => {
  const a = new Activity();
  a.started('stream', { type: 'fetch', key: 'GET https://app.test/stream' }, 0);
  a.responded('stream', 100);
  assert.equal(a.busy(undefined, 900), true);
  assert.equal(a.busy(undefined, 1200), false);
});

test('websockets, event streams and media never hold a page busy', () => {
  for (const type of ['websocket', 'eventsource', 'media', 'ping']) {
    const a = new Activity();
    a.started('r', { type, key: '' }, 0);
    assert.equal(a.busy(undefined, 10), false, type);
  }
});

test('an endpoint the page calls unprompted three times is polling', () => {
  const a = new Activity();
  const poll = xhr('GET https://app.test/poll');
  for (const [i, at] of [5000, 5300, 5600].entries()) { a.started(`p${i}`, poll, at); a.finished(`p${i}`); }
  assert.equal(a.polls(poll.key), true);
  a.action(9000);
  a.started('p4', poll, 9500);
  assert.equal(a.busy(9000, 9550), false);
});

test('a polled endpoint still counts when it fires right after the action', () => {
  const a = new Activity();
  const graphql = xhr('POST https://app.test/graphql');
  for (const [i, at] of [5000, 5300, 5600].entries()) { a.started(`p${i}`, graphql, at); a.finished(`p${i}`); }
  a.action(9000);
  a.started('mutation', graphql, 9100);
  assert.equal(a.busy(9000, 9200), true);
});

test('a burst of calls to one endpoint is not polling', () => {
  const a = new Activity();
  const api = xhr('GET https://app.test/graphql');
  for (const [i, at] of [5000, 5010, 5020, 5030].entries()) a.started(`q${i}`, api, at);
  assert.equal(a.polls(api.key), false);
  assert.equal(a.busy(undefined, 5100), true);
});

test('requests made while the agent acts are not evidence of polling', () => {
  const a = new Activity();
  const save = xhr('POST https://app.test/save');
  for (const [i, at] of [1000, 3000, 5000, 7000].entries()) { a.action(at); a.started(`s${i}`, save, at + 50); a.finished(`s${i}`); }
  assert.equal(a.polls(save.key), false);
  a.action(9000);
  a.started('s5', save, 9600);
  assert.equal(a.busy(9000, 9700), true);
});

// settle() against a scripted page.
function fakePage({ idleMs = 10_000, domIdle = () => 10_000 } = {}) {
  const handlers = {};
  return {
    on: (event, fn) => { handlers[event] = fn; },
    emit: (event, arg) => handlers[event]?.(arg),
    isClosed: () => false,
    waitForNetworkIdle: () => new Promise((resolve) => setTimeout(resolve, idleMs)),
    mainFrame: () => ({ isolatedRealm: () => ({ evaluate: async () => domIdle() }) }),
  };
}
const request = (url, type = 'fetch') => ({ url: () => url, method: () => 'GET', resourceType: () => type });
const timed = async (fn) => { const t = Date.now(); await fn(); return Date.now() - t; };

test('settle returns once the page is calm even though the network never idles', async () => {
  const page = fakePage();
  watch(page);
  page.emit('request', request('https://app.test/events')); // a long poll opened at load
  const since = markAction(page) + 1;
  await new Promise((r) => setTimeout(r, 5));
  const took = await timed(() => settle(page, 2500, { since }));
  assert.ok(took >= 380 && took < 1200, `took ${took}ms`);
});

test('settle waits for a request the action started, then for the DOM to stop changing', async () => {
  let lastChange = Date.now() - 10_000;
  const page = fakePage({ domIdle: () => Date.now() - lastChange });
  const since = markAction(page);
  const save = request('https://app.test/save');
  setTimeout(() => page.emit('request', save), 20);
  setTimeout(() => { page.emit('requestfinished', save); lastChange = Date.now(); }, 600);
  const took = await timed(() => settle(page, 2500, { since }));
  assert.ok(took >= 980 && took < 1800, `took ${took}ms`);
});

test('settle never outlasts its timeout on a page that keeps changing', async () => {
  const page = fakePage({ domIdle: () => 0 });
  const took = await timed(() => settle(page, 700));
  assert.ok(took >= 680 && took < 1000, `took ${took}ms`);
});

test('settle stops at once when a JavaScript dialog opens', async () => {
  const page = fakePage({ domIdle: () => 0 });
  const since = markAction(page);
  setTimeout(() => page.emit('dialog', {}), 60);
  const took = await timed(() => settle(page, 2500, { since }));
  assert.ok(took < 400, `took ${took}ms`);
});

test('settle does not wait on a page a dialog froze before it started', async () => {
  const page = fakePage();
  page.mainFrame = () => ({ isolatedRealm: () => ({ evaluate: () => new Promise(() => {}) }) }); // a frozen page never answers
  const since = markAction(page);
  page.emit('dialog', {});
  const took = await timed(() => settle(page, 2500, { since }));
  assert.ok(took < 200, `took ${took}ms`);
});

test('settle still honours classic network idle', async () => {
  const page = fakePage({ idleMs: 50, domIdle: () => 0 });
  const took = await timed(() => settle(page, 2500));
  assert.ok(took < 300, `took ${took}ms`);
});

test('settle works on a page object without events', async () => {
  const took = await timed(() => settle({ waitForNetworkIdle: async () => {} }, 2500));
  assert.ok(took < 200, `took ${took}ms`);
});
